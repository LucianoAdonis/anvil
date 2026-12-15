//! Multi-agent parallelism test: N simulated coding agents talk to one engine at the same time.
//!
//! Each agent runs a scripted conversation shaped like a coding agent's: a system prompt of a few
//! thousand tokens (tool descriptions and a repository map), then turns that alternate short
//! tool-call replies (JSON, under 100 tokens) with occasional long ones (a patch). The history
//! grows every turn. The assistant turns in the history are the script's, not the model's, so
//! every engine sees the same prompts for a given seed, and a prompt cache can reuse each agent's
//! prefix from one turn to the next. Each level's system prompt starts with a fresh session tag,
//! so a level never reads the prompts of an earlier level (or an earlier run) from the cache.
//!
//! Measured per level (1, 2, 4, 8 agents by default): total output tokens per second, per-turn
//! latency p50/p95, time to finish the whole scenario, fairness (slowest agent's total time over
//! the fastest's), errors and timeouts, and prompt-cache reuse when the engine reports it
//! (llama.cpp `timings.cache_n`, OpenAI `prompt_tokens_details.cached_tokens`). How to read it:
//! `docs/MULTI-AGENT.md`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::metrics::{self, percentile, RequestMetrics};
use super::runner::{self, Progress, RunConfig, RunOptions};
use super::{BenchResult, ScenarioResult, Validity};
use crate::Result;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AgentConfig {
    /// Agent counts to run, one level after another.
    pub levels: Vec<u32>,
    /// Turns per agent.
    pub turns: u32,
    /// Approximate system prompt size (4 characters per token).
    pub system_tokens: u32,
    pub seed: u64,
    /// A turn slower than this counts as a timeout.
    pub turn_timeout_s: u64,
}

impl Default for AgentConfig {
    fn default() -> Self {
        AgentConfig { levels: vec![1, 2, 4, 8], turns: 8, system_tokens: 3000, seed: 7, turn_timeout_s: 300 }
    }
}

impl AgentConfig {
    /// Clean the levels: drop zeros, cap at 32, sort, dedupe; fall back to the default.
    pub fn normalized(mut self) -> Self {
        self.levels.retain(|&n| (1..=32).contains(&n));
        self.levels.sort_unstable();
        self.levels.dedup();
        if self.levels.is_empty() {
            self.levels = AgentConfig::default().levels;
        }
        self.turns = self.turns.clamp(1, 40);
        self.system_tokens = self.system_tokens.clamp(200, 32_000);
        self.turn_timeout_s = self.turn_timeout_s.max(1);
        self
    }
}

/// splitmix64: small, deterministic, the same on every platform.
#[derive(Clone)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed)
    }
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
    fn pick<'a>(&mut self, xs: &[&'a str]) -> &'a str {
        xs[self.below(xs.len() as u64) as usize]
    }
}

const MODULES: &[&str] = &["parser", "lexer", "cache", "router", "store", "config", "metrics", "auth", "queue", "render", "export", "shell"];
const VERBS: &[&str] = &["load", "save", "parse", "check", "merge", "split", "render", "flush", "resolve", "index"];
const NOUNS: &[&str] = &["entry", "token", "frame", "batch", "record", "header", "route", "slot", "chunk", "window"];
const TOOLS: &[&str] = &["read_file", "search", "list_dir", "run_tests"];

fn ident(r: &mut Rng) -> String {
    format!("{}_{}", r.pick(VERBS), r.pick(NOUNS))
}

/// The shared system prompt: tool descriptions, rules and a repository map, about `tokens` long.
pub fn system_prompt(tokens: u32, seed: u64) -> String {
    let mut r = Rng::new(seed);
    let mut s = String::from(
        "You are a coding agent working in a Rust repository. Work in small steps.\n\
Tools (reply with exactly one JSON object {\"tool\": name, \"args\": {...}} to call one):\n\
- read_file {\"path\": string}: returns the file's text.\n\
- search {\"pattern\": string}: returns matching lines with file and line number.\n\
- list_dir {\"path\": string}: returns the entries of a directory.\n\
- run_tests {\"filter\": string}: runs the matching tests and returns the summary.\n\
- write_patch {\"path\": string, \"code\": string}: replaces a function in a file.\n\
Rules: call one tool per turn; keep explanations out of tool calls; when asked for a patch, write the whole function.\n\n\
Repository map:\n",
    );
    let target = tokens as usize * 4;
    let mut i = 0;
    while s.len() < target {
        let m = MODULES[i % MODULES.len()];
        s.push_str(&format!("src/{m}/mod_{i}.rs: fn {}(), fn {}(), struct {}{}\n", ident(&mut r), ident(&mut r), r.pick(NOUNS), i));
        i += 1;
    }
    s.truncate(target);
    s
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Turn {
    /// "tool" (short JSON reply) or "long" (a patch).
    pub kind: String,
    pub user: String,
    /// What the history records as the assistant's reply (the script's, for determinism).
    pub reply: String,
    pub max_tokens: u32,
}

fn tool_result(r: &mut Rng, tool: &str) -> String {
    let lines = 12 + r.below(40);
    let mut body = String::new();
    for l in 0..lines {
        body.push_str(&format!("{:>4} | let {} = {}(&{}, {});\n", l + 1, r.pick(NOUNS), ident(r), r.pick(NOUNS), r.below(1000)));
    }
    json!({"tool": tool, "ok": true, "output": body}).to_string()
}

/// One agent's script. Every fourth turn asks for a long reply; the rest are tool calls.
pub fn script(agent: u32, cfg: &AgentConfig) -> Vec<Turn> {
    let mut r = Rng::new(cfg.seed ^ (0xA5A5_0000 + agent as u64 * 7919));
    let task_mod = MODULES[(agent as usize) % MODULES.len()];
    let task = format!("Agent {agent}: the {task_mod} module drops the last {} when the input ends without a newline. Find the cause and fix it.", r.pick(NOUNS));
    let mut turns = Vec::new();
    for k in 0..cfg.turns {
        let long = k % 4 == 3;
        let tool = r.pick(TOOLS);
        let user = if k == 0 {
            format!("{task}\nStart by calling a tool.")
        } else if long {
            format!("Tool result:\n{}\nNow write the complete fixed function {} as a write_patch call.", tool_result(&mut r, tool), ident(&mut r))
        } else {
            format!("Tool result:\n{}\nReply with the next tool call only.", tool_result(&mut r, tool))
        };
        let reply = if long {
            let f = ident(&mut r);
            let mut code = format!("fn {f}(input: &str) -> Vec<String> {{\n    let mut out = Vec::new();\n");
            for i in 0..12 {
                code.push_str(&format!("    // step {i}: keep the trailing {}\n    out.push(input.lines().nth({i}).unwrap_or(\"\").to_string());\n", r.pick(NOUNS)));
            }
            code.push_str("    out\n}");
            json!({"tool": "write_patch", "args": {"path": format!("src/{task_mod}/mod.rs"), "code": code}}).to_string()
        } else {
            json!({"tool": tool, "args": {"path": format!("src/{task_mod}/mod_{}.rs", r.below(40))}}).to_string()
        };
        turns.push(Turn { kind: if long { "long".into() } else { "tool".into() }, user, reply, max_tokens: if long { 512 } else { 96 } });
    }
    turns
}

/// The messages for turn `k`: system, every earlier exchange from the script, then turn k's user.
pub fn messages(system: &str, turns: &[Turn], k: usize) -> Value {
    let mut m = vec![json!({"role": "system", "content": system})];
    for t in &turns[..k] {
        m.push(json!({"role": "user", "content": t.user}));
        m.push(json!({"role": "assistant", "content": t.reply}));
    }
    m.push(json!({"role": "user", "content": turns[k].user}));
    Value::Array(m)
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct TurnRecord {
    pub agent: u32,
    pub turn: u32,
    pub kind: String,
    pub ok: bool,
    pub error: Option<String>,
    pub timed_out: bool,
    /// Seconds from the level's start to this turn's start.
    pub start_s: f64,
    pub ttft_s: f64,
    pub latency_s: f64,
    pub prompt_tokens: u64,
    pub output_tokens: u64,
    pub cached_tokens: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct AgentSummary {
    pub agent: u32,
    pub turns_ok: u32,
    pub errors: u32,
    pub timeouts: u32,
    /// Seconds from the level's start until this agent's last turn ended.
    pub total_s: f64,
    pub latency_p50_s: f64,
    pub latency_p95_s: f64,
    pub output_tokens: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct AgentLevel {
    pub agents: u32,
    /// Time to complete the whole scenario (every agent's every turn).
    pub wall_s: f64,
    pub output_tokens: u64,
    /// All output tokens over the wall time.
    pub aggregate_tps: f64,
    /// Over all successful turns of all agents.
    pub latency_p50_s: f64,
    pub latency_p95_s: f64,
    pub ttft_p50_s: f64,
    /// Slowest agent's total time over the fastest's (1.0 = perfectly fair).
    pub fairness: f64,
    pub errors: u32,
    pub timeouts: u32,
    /// Cached prompt tokens over prompt tokens, for turns where the engine reported a cache count.
    pub cache_reuse_pct: Option<f64>,
    pub per_agent: Vec<AgentSummary>,
    pub turns: Vec<TurnRecord>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct MultiAgentReport {
    pub config: Option<AgentConfig>,
    /// The session tag that started each level's system prompt, in level order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub session_tags: Vec<String>,
    pub levels: Vec<AgentLevel>,
    pub notes: Vec<String>,
}

/// Summarize one level from its turn records.
pub fn summarize_level(agents: u32, wall_s: f64, turns: Vec<TurnRecord>) -> AgentLevel {
    let ok: Vec<&TurnRecord> = turns.iter().filter(|t| t.ok).collect();
    let lat: Vec<f64> = ok.iter().map(|t| t.latency_s).collect();
    let output_tokens: u64 = ok.iter().map(|t| t.output_tokens).sum();
    let mut per_agent = Vec::new();
    for a in 0..agents {
        let mine: Vec<&TurnRecord> = turns.iter().filter(|t| t.agent == a).collect();
        let l: Vec<f64> = mine.iter().filter(|t| t.ok).map(|t| t.latency_s).collect();
        per_agent.push(AgentSummary {
            agent: a,
            turns_ok: mine.iter().filter(|t| t.ok).count() as u32,
            errors: mine.iter().filter(|t| !t.ok && !t.timed_out).count() as u32,
            timeouts: mine.iter().filter(|t| t.timed_out).count() as u32,
            total_s: mine.iter().map(|t| t.start_s + t.latency_s).fold(0.0, f64::max),
            latency_p50_s: percentile(&l, 50.0),
            latency_p95_s: percentile(&l, 95.0),
            output_tokens: mine.iter().filter(|t| t.ok).map(|t| t.output_tokens).sum(),
        });
    }
    let totals: Vec<f64> = per_agent.iter().map(|a| a.total_s).filter(|t| *t > 0.0).collect();
    let fairness = match (totals.iter().cloned().fold(f64::NAN, f64::min), totals.iter().cloned().fold(f64::NAN, f64::max)) {
        (lo, hi) if lo > 0.0 && hi.is_finite() => hi / lo,
        _ => 0.0,
    };
    let reported: Vec<&&TurnRecord> = ok.iter().filter(|t| t.cached_tokens.is_some() && t.prompt_tokens > 0).collect();
    let cache_reuse_pct = if reported.is_empty() {
        None
    } else {
        let cached: u64 = reported.iter().map(|t| t.cached_tokens.unwrap_or(0)).sum();
        let prompt: u64 = reported.iter().map(|t| t.prompt_tokens).sum();
        Some(100.0 * cached as f64 / prompt as f64)
    };
    AgentLevel {
        agents,
        wall_s,
        output_tokens,
        aggregate_tps: if wall_s > 0.0 { output_tokens as f64 / wall_s } else { 0.0 },
        latency_p50_s: percentile(&lat, 50.0),
        latency_p95_s: percentile(&lat, 95.0),
        ttft_p50_s: percentile(&ok.iter().map(|t| t.ttft_s).collect::<Vec<_>>(), 50.0),
        fairness,
        errors: turns.iter().filter(|t| !t.ok && !t.timed_out).count() as u32,
        timeouts: turns.iter().filter(|t| t.timed_out).count() as u32,
        cache_reuse_pct,
        per_agent,
        turns,
    }
}

/// Plain-language findings across levels.
pub fn notes(levels: &[AgentLevel]) -> Vec<String> {
    let mut n = Vec::new();
    let Some(first) = levels.first() else { return n };
    if let Some(best) = levels.iter().max_by(|a, b| a.aggregate_tps.total_cmp(&b.aggregate_tps)) {
        if first.aggregate_tps > 0.0 {
            n.push(format!(
                "best total throughput at {} agents: {:.0} tok/s, {:.2} times {} agent{}",
                best.agents,
                best.aggregate_tps,
                best.aggregate_tps / first.aggregate_tps,
                first.agents,
                if first.agents == 1 { "" } else { "s" }
            ));
        }
        if let Some(last) = levels.last() {
            if last.agents > best.agents {
                n.push(format!("more than {} agents did not add throughput on this engine and setting", best.agents));
            }
        }
    }
    for l in levels {
        if l.fairness > 1.5 {
            n.push(format!("{} agents: the slowest agent took {:.1} times as long as the fastest (unfair scheduling)", l.agents, l.fairness));
        }
        if l.errors + l.timeouts > 0 {
            n.push(format!("{} agents: {} errors and {} timeouts", l.agents, l.errors, l.timeouts));
        }
    }
    if levels.iter().all(|l| l.cache_reuse_pct.is_none()) {
        n.push("the engine did not report prompt-cache reuse".into());
    }
    n
}

fn turn_metrics(rec: &TurnRecord, trace: &metrics::RequestTrace) -> RequestMetrics {
    let mut m = metrics::request_metrics(trace);
    m.cached_tokens = rec.cached_tokens;
    m
}

/// A scenario per level so the result also reads as a normal result (export, thinking, sharing).
fn level_scenario(l: &AgentLevel, requests: Vec<RequestMetrics>, max_tokens: u32) -> ScenarioResult {
    let col = |f: fn(&RequestMetrics) -> f64| requests.iter().map(f).collect::<Vec<_>>();
    ScenarioResult {
        id: format!("agents-{}", l.agents),
        description: format!("{} simulated coding agents at once", l.agents),
        concurrency: l.agents,
        prompt_tokens_target: 0,
        max_tokens,
        ttft_s: metrics::summarize(&col(|m| m.ttft_s)),
        prefill_tps: metrics::summarize(&col(|m| m.prefill_tps)),
        decode_tps: metrics::summarize(&col(|m| m.decode_tps)),
        aggregate_tps: l.aggregate_tps,
        output_tokens: metrics::summarize(&col(|m| m.output_tokens as f64)),
        prompt_tokens: metrics::summarize(&col(|m| m.prompt_tokens as f64)),
        requests,
        errors: l.turns.iter().filter_map(|t| t.error.clone()).collect(),
        ..Default::default()
    }
}

/// The system prompt of one level: a fresh tag first, so no level (or repeat run) replays the
/// exact prompts of another from the cache, while every turn of the level keeps one prefix.
pub fn level_system(system: &str, tag: &str, agents: u32) -> String {
    format!("[session {tag}-L{agents}] {system}")
}

/// Run every level. `cfg.suite` is ignored.
pub async fn run(
    cfg: RunConfig,
    agents: AgentConfig,
    opts: RunOptions,
    cancel: Arc<AtomicBool>,
    on_progress: Arc<dyn Fn(Progress) + Send + Sync>,
) -> Result<BenchResult> {
    let agents = agents.normalized();
    let client = runner::http_client()?;
    let target = cfg.target();
    let system = system_prompt(agents.system_tokens, agents.seed);
    let sampler = runner::start_gpu(opts.gpu_sampling, &on_progress);
    if cfg.warmup {
        on_progress(Progress::Warmup);
        if let Err(e) = runner::warm_up(&client, &cfg).await {
            runner::finish_gpu(sampler);
            return Err(crate::Error::Http(format!("warm-up request failed: {e}")));
        }
    }
    let mut levels = Vec::new();
    let mut scenarios = Vec::new();
    let mut session_tags = Vec::new();
    for (li, &n) in agents.levels.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        on_progress(Progress::Phase { index: li, total: agents.levels.len(), label: format!("{n} agents") });
        let tag = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
        let system = level_system(&system, &tag, n);
        session_tags.push(tag);
        let level_start = Instant::now();
        let futs = (0..n).map(|a| {
            let (client, target, system, cancel, on_progress) = (&client, &target, &system, &cancel, &on_progress);
            let turns = script(a, &agents);
            let timeout = Duration::from_secs(agents.turn_timeout_s);
            async move {
                let mut out = Vec::new();
                for (k, t) in turns.iter().enumerate() {
                    if cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    let msgs = messages(system, &turns, k);
                    let start_s = level_start.elapsed().as_secs_f64();
                    let res = tokio::time::timeout(timeout, runner::stream_chat(client, target, &msgs, t.max_tokens)).await;
                    let mut rec = TurnRecord { agent: a, turn: k as u32, kind: t.kind.clone(), start_s, ..Default::default() };
                    let mut trace = None;
                    match res {
                        Err(_) => {
                            rec.timed_out = true;
                            rec.latency_s = timeout.as_secs_f64();
                            rec.error = Some(format!("turn timed out after {} s", timeout.as_secs()));
                        }
                        Ok(Err(e)) => {
                            rec.latency_s = level_start.elapsed().as_secs_f64() - start_s;
                            rec.error = Some(e.to_string());
                        }
                        Ok(Ok(tr)) => {
                            let m = metrics::request_metrics(&tr);
                            rec.ok = true;
                            rec.ttft_s = m.ttft_s;
                            rec.latency_s = m.e2e_s;
                            rec.prompt_tokens = m.prompt_tokens;
                            rec.output_tokens = m.output_tokens;
                            rec.cached_tokens = m.cached_tokens;
                            trace = Some(tr);
                        }
                    }
                    on_progress(Progress::AgentTurn { agents: n, agent: a, turn: k as u32 + 1, turns: turns.len() as u32, latency_s: rec.latency_s, error: rec.error.clone() });
                    let m = trace.as_ref().map(|tr| turn_metrics(&rec, tr));
                    out.push((rec, m));
                }
                out
            }
        });
        let results: Vec<(TurnRecord, Option<RequestMetrics>)> = futures_util::future::join_all(futs).await.into_iter().flatten().collect();
        let wall = level_start.elapsed().as_secs_f64();
        let requests: Vec<RequestMetrics> = results.iter().filter_map(|(_, m)| m.clone()).collect();
        let level = summarize_level(n, wall, results.into_iter().map(|(r, _)| r).collect());
        scenarios.push(level_scenario(&level, requests, 512));
        levels.push(level);
    }
    let gpu = runner::finish_gpu(sampler);
    on_progress(Progress::Finished);
    let mut r = runner::result_shell(&cfg, &RunOptions { run_type: Some("multi-agent".into()), ..opts });
    r.engine_state = runner::engine_snapshot(&client, &cfg).await;
    r.suite = "multi-agent".into();
    let notes = notes(&levels);
    let errors: u32 = levels.iter().map(|l| l.errors + l.timeouts).sum();
    let turns: u32 = levels.iter().map(|l| l.turns.len() as u32).sum();
    if turns > 0 && errors == turns {
        r.validity = Validity::Invalid;
        r.validity_notes.push("no turn succeeded".into());
    } else if errors > 0 {
        r.validity = Validity::Noisy;
        r.validity_notes.push(format!("{errors} of {turns} turns failed or timed out"));
    }
    if cancel.load(Ordering::Relaxed) {
        r.validity = Validity::Invalid;
        r.validity_notes.push("the run was cancelled before it finished".into());
    }
    if let Some(g) = &gpu {
        r.validity_notes.extend(g.notes.iter().cloned());
    }
    r.gpu = gpu;
    r.scenarios = scenarios;
    r.agents = Some(MultiAgentReport { config: Some(agents), session_tags, levels, notes });
    r.observe_thinking();
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::testserver;

    #[test]
    fn scripts_are_deterministic_and_shaped() {
        let cfg = AgentConfig::default();
        assert_eq!(script(0, &cfg), script(0, &cfg));
        assert_ne!(script(0, &cfg), script(1, &cfg));
        let s = script(2, &cfg);
        assert_eq!(s.len(), 8);
        assert_eq!(s.iter().filter(|t| t.kind == "long").count(), 2);
        assert!(s.iter().filter(|t| t.kind == "tool").all(|t| t.max_tokens < 100 && serde_json::from_str::<Value>(&t.reply).is_ok()));
        let sys = system_prompt(3000, 7);
        assert_eq!(sys.len(), 12000);
        assert_eq!(sys, system_prompt(3000, 7));
        assert_ne!(sys, system_prompt(3000, 8));
    }

    #[test]
    fn history_grows_and_shares_a_prefix() {
        let cfg = AgentConfig::default();
        let s = script(0, &cfg);
        let sys = system_prompt(500, 1);
        let m3 = messages(&sys, &s, 3);
        let m4 = messages(&sys, &s, 4);
        assert_eq!(m3.as_array().unwrap().len(), 1 + 3 * 2 + 1);
        assert_eq!(m4.as_array().unwrap().len(), m3.as_array().unwrap().len() + 2);
        // Turn 4's prompt starts with turn 3's prompt: a prefix cache can reuse it.
        assert_eq!(m4.as_array().unwrap()[..7], m3.as_array().unwrap()[..7]);
    }

    #[test]
    fn config_is_normalized() {
        let c = AgentConfig { levels: vec![8, 0, 2, 2, 100], turns: 0, ..Default::default() }.normalized();
        assert_eq!(c.levels, vec![2, 8]);
        assert_eq!(c.turns, 1);
        assert_eq!(AgentConfig { levels: vec![], ..Default::default() }.normalized().levels, vec![1, 2, 4, 8]);
    }

    fn rec(agent: u32, turn: u32, start: f64, lat: f64, out: u64, cached: Option<u64>) -> TurnRecord {
        TurnRecord { agent, turn, ok: true, start_s: start, latency_s: lat, ttft_s: 0.1, prompt_tokens: 1000, output_tokens: out, cached_tokens: cached, ..Default::default() }
    }

    #[test]
    fn level_summary() {
        let mut turns = vec![rec(0, 0, 0.0, 1.0, 50, Some(900)), rec(0, 1, 1.0, 1.0, 50, Some(800)), rec(1, 0, 0.0, 2.0, 100, None), rec(1, 1, 2.0, 2.0, 100, None)];
        turns.push(TurnRecord { agent: 1, turn: 2, timed_out: true, error: Some("t".into()), ..Default::default() });
        turns.push(TurnRecord { agent: 0, turn: 2, error: Some("HTTP 500".into()), ..Default::default() });
        let l = summarize_level(2, 4.0, turns);
        assert_eq!(l.output_tokens, 300);
        assert!((l.aggregate_tps - 75.0).abs() < 1e-9);
        assert_eq!((l.errors, l.timeouts), (1, 1));
        assert!((l.fairness - 2.0).abs() < 1e-9, "agent 1 ended at 4 s, agent 0 at 2 s");
        assert!((l.cache_reuse_pct.unwrap() - 85.0).abs() < 1e-9);
        assert!((l.latency_p50_s - 1.5).abs() < 1e-9);
        assert_eq!(l.per_agent[0].turns_ok, 2);
        assert_eq!(l.per_agent[1].timeouts, 1);
        assert!((l.per_agent[1].latency_p95_s - 2.0).abs() < 1e-9);
        let none = summarize_level(1, 1.0, vec![rec(0, 0, 0.0, 1.0, 5, None)]);
        assert_eq!(none.cache_reuse_pct, None);
        assert_eq!(none.fairness, 1.0);
    }

    #[test]
    fn level_notes() {
        let l = |n: u32, tps: f64, fair: f64| AgentLevel { agents: n, aggregate_tps: tps, fairness: fair, ..Default::default() };
        let n = notes(&[l(1, 200.0, 1.0), l(2, 340.0, 1.1), l(4, 380.0, 1.2), l(8, 370.0, 2.0)]);
        assert!(n[0].contains("4 agents") && n[0].contains("1.90 times"), "{n:?}");
        assert!(n.iter().any(|x| x.contains("more than 4 agents did not add")));
        assert!(n.iter().any(|x| x.contains("8 agents: the slowest")));
        assert!(n.iter().any(|x| x.contains("did not report prompt-cache")));
        assert!(notes(&[]).is_empty());
    }

    #[tokio::test]
    async fn runs_levels_against_a_mock_engine() {
        // A llama.cpp-like server that reports cache_n: everything but the last user message is cached.
        let url = testserver::serve(|body| {
            let msgs = body["messages"].as_array().unwrap();
            let total: usize = msgs.iter().map(|m| m["content"].as_str().unwrap_or("").len() / 4).sum();
            let last = msgs.last().unwrap()["content"].as_str().unwrap_or("").len() / 4;
            let cached = if msgs.len() > 2 { total - last } else { 0 };
            let body = format!(
                "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
                json!({"choices":[{"delta":{"content":"{\"tool\":\"read_file\"}"}}]}),
                json!({"choices":[],"usage":{"prompt_tokens":total,"completion_tokens":6},"timings":{"prompt_n":total-cached,"prompt_ms":5.0,"predicted_n":6,"predicted_ms":30.0,"cache_n":cached}})
            );
            (200, "text/event-stream", body)
        });
        let cfg = crate::bench::runner::tests::cfg(&url, "off", crate::bench::suite::suite("quick").unwrap());
        let ac = AgentConfig { levels: vec![1, 3], turns: 4, system_tokens: 400, seed: 3, turn_timeout_s: 30 };
        let r = run(cfg, ac, RunOptions::default(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        let rep = r.agents.as_ref().unwrap();
        assert_eq!(rep.levels.len(), 2);
        assert_eq!(rep.levels[1].turns.len(), 12);
        assert_eq!(rep.levels[1].per_agent.len(), 3);
        assert_eq!(rep.levels[1].errors, 0);
        assert!(rep.levels[1].cache_reuse_pct.unwrap() > 50.0);
        assert_eq!(r.run_type, "multi-agent");
        assert_eq!(r.scenarios.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["agents-1", "agents-3"]);
        assert_eq!(r.thinking_observed.as_ref().unwrap().state, "off");
        assert_eq!(r.validity, Validity::Valid);
    }

    #[tokio::test]
    async fn levels_never_replay_each_others_prompts() {
        use std::sync::Mutex;
        let seen: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        let url = testserver::serve(move |body| {
            if body["messages"].is_array() {
                log.lock().unwrap().push(body["messages"].clone());
            }
            (200, "text/event-stream", testserver::sse("", &["{", "}"], 2, 5))
        });
        let mut cfg = crate::bench::runner::tests::cfg(&url, "off", crate::bench::suite::suite("quick").unwrap());
        cfg.warmup = false;
        let ac = AgentConfig { levels: vec![1, 2], turns: 2, system_tokens: 200, seed: 3, turn_timeout_s: 30 };
        let r = run(cfg, ac, RunOptions::default(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        let bodies = seen.lock().unwrap().clone();
        assert_eq!(bodies.len(), 2 + 4);
        let (l1, l2) = bodies.split_at(2);
        let system = |m: &Value| m[0]["content"].as_str().unwrap().to_string();
        // Agent 0 runs the same script at both levels, but the system prompt (the first thing in
        // every request) differs, so no level-2 request is a prefix match of a level-1 one.
        for b in l2 {
            assert!(l1.iter().all(|a| a != b && system(a) != system(b)));
        }
        // Within a level every turn keeps one system prompt, so the agent's own prefix is reused.
        assert_eq!(system(&l1[0]), system(&l1[1]));
        assert_eq!(r.agents.as_ref().unwrap().session_tags.len(), 2);
    }

    #[tokio::test]
    async fn warm_up_goes_first_and_is_not_measured() {
        use std::sync::atomic::AtomicUsize;
        let calls = Arc::new(AtomicUsize::new(0));
        let n = calls.clone();
        let url = testserver::serve(move |b| {
            if b["messages"].is_array() {
                n.fetch_add(1, Ordering::SeqCst);
            }
            (200, "text/event-stream", testserver::sse("", &["{", "}"], 2, 5))
        });
        let cfg = crate::bench::runner::tests::cfg(&url, "off", crate::bench::suite::suite("quick").unwrap());
        let ac = AgentConfig { levels: vec![1], turns: 2, system_tokens: 200, seed: 3, turn_timeout_s: 30 };
        let r = run(cfg, ac, RunOptions::default(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 3, "one warm-up and two turns");
        assert_eq!(r.agents.as_ref().unwrap().levels[0].turns.len(), 2);
    }

    #[tokio::test]
    async fn slow_turns_time_out() {
        let url = testserver::serve(|_| {
            std::thread::sleep(Duration::from_millis(1500));
            (200, "text/event-stream", testserver::sse("", &["x"], 1, 5))
        });
        let mut cfg = crate::bench::runner::tests::cfg(&url, "off", crate::bench::suite::suite("quick").unwrap());
        cfg.warmup = false;
        let ac = AgentConfig { levels: vec![2], turns: 1, system_tokens: 200, seed: 1, turn_timeout_s: 1 };
        let r = run(cfg, ac, RunOptions::default(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert_eq!(r.agents.as_ref().unwrap().levels[0].timeouts, 2);
        assert_eq!(r.validity, Validity::Invalid);
    }
}

//! Rebuild a measured workload from the result, never from today's defaults or a
//! same-named profile. Live targets are transient and must be checked again at launch.
use super::{
    BenchResult, agents::AgentConfig, codecheck, modes::TypedRequest, quality, runner, snapshot::EngineSnapshot, suite, toolcheck,
};
use crate::engines::{EngineKind, EngineStatus, detect, is_cloud_tag};
use crate::{Error, Result};
use serde::{Deserialize, Serialize};

/// A live model identity, including the full ID needed by its server. Never serialize
/// this into a result, a profile, an export or the community feed.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Target {
    pub base_url: String,
    pub model: String,
    pub engine: EngineKind,
    pub version: Option<String>,
    pub endpoint: String,
    pub context: Option<u64>,
    pub quant: Option<String>,
    pub slots: Option<u32>,
    pub kv_type: Option<String>,
    pub flash_attention: Option<bool>,
}

impl Target {
    pub fn observe(&mut self, s: EngineSnapshot) {
        self.context = s.reported_context().or(self.context);
        self.slots = s.reported_parallel();
        self.quant = s.quant.or(self.quant.take());
        self.kv_type = s.kv_type;
        self.flash_attention = s.flash_attention;
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Recipe {
    pub workload: String,
    pub context_needed: Option<u32>,
    pub levels: Option<Vec<u32>>,
    pub agent_turns: Option<u32>,
    pub passes: Option<u32>,
}

#[derive(Serialize)]
pub struct Preview {
    pub recipe: Recipe,
    pub targets: Vec<Target>,
}

fn unavailable(reason: &str) -> Error {
    Error::Invalid(reason.into())
}

/// Require a complete, supported local recipe. Never guess missing controls from defaults.
pub fn recipe(r: &BenchResult) -> Result<Recipe> {
    if r.schema != super::RESULT_SCHEMA {
        return Err(unavailable("This saved result uses an unsupported format. Start a new benchmark."));
    }
    if r.source.as_deref().is_some_and(|s| s != "anvil") || r.run_type == "imported" {
        return Err(unavailable("Imported results use a different workload. Run a local benchmark to create a baseline."));
    }
    if r.endpoint != "loopback" && !r.endpoint.strip_prefix("loopback:").is_some_and(|port| port.parse::<u16>().is_ok()) {
        return Err(unavailable("Only local benchmarks can be repeated. Start a new test for a hosted or network endpoint."));
    }
    if r.model.is_empty() || is_cloud_tag(&r.model) || r.id.is_empty() || r.id.contains(['/', '\\', ':']) {
        return Err(unavailable("This result has no usable local model or result ID."));
    }
    if !matches!(r.thinking.as_str(), "on" | "off" | "default")
        || (r.run_type == "thinking-pair" && r.thinking == "default")
        || (!r.thinking_requested.is_empty() && r.thinking_requested != r.thinking)
        || r.profile.as_ref().is_some_and(|p| super::modes::thinking_name(&p.thinking) != r.thinking)
    {
        return Err(unavailable("The saved thinking settings are missing or inconsistent. Start a new benchmark."));
    }
    let mut plan = Recipe { workload: String::new(), context_needed: None, levels: None, agent_turns: None, passes: None };
    let missing = || unavailable("The original workload is incomplete or has changed. Run a new benchmark to establish a baseline.");
    plan.workload = match r.run_type.as_str() {
        "suite" | "thinking-pair" | "parallel-sweep" => {
            let s = if r.run_type == "parallel-sweep" {
                let levels: Vec<_> = r.scenarios.iter().map(|sc| sc.concurrency).collect();
                plan.levels = Some(levels.clone());
                suite::parallel_sweep(&levels)
            } else {
                suite::suite(&r.suite).ok_or_else(missing)?
            };
            if r.suite != s.id
                || r.scenarios.len() != s.scenarios.len()
                || !r.scenarios.iter().zip(&s.scenarios).all(|(old, new)| {
                    let successes = if old.requests.is_empty() { old.output_tokens.n.max(old.decode_tps.n) } else { old.requests.len() };
                    old.id == new.id
                        && old.prompt_tokens_target == new.prompt_tokens
                        && old.max_tokens == new.max_tokens
                        && old.concurrency == new.concurrency
                        && successes.saturating_add(old.errors.len()) == (new.concurrency * new.repeats) as usize
                        && old.ignore_eos == (new.fixed_output && suite::honours_ignore_eos(r.engine))
                        && old.warmed == (new.prompt_tokens >= runner::WARM_EACH_FROM)
                })
            {
                return Err(missing());
            }
            plan.context_needed = Some(suite::context_needed(&s));
            match &plan.levels {
                Some(levels) => format!("Parallel sweep · {} requests at once", format_levels(levels)),
                None if r.run_type == "thinking-pair" => format!("{} · both thinking settings", s.name),
                None => format!("{} · {} scenarios", s.name, s.scenarios.len()),
            }
        }
        "multi-agent" => {
            let a = r.agents.as_ref().and_then(|report| report.config.as_ref()).ok_or_else(missing)?;
            // TypedRequest exposes only levels and turns. Refuse a custom seed or protocol.
            let expected = AgentConfig { levels: a.levels.clone(), turns: a.turns, ..Default::default() }.normalized();
            if *a != expected {
                return Err(missing());
            }
            plan.levels = Some(a.levels.clone());
            plan.agent_turns = Some(a.turns);
            format!("{} agents · {} turns each", format_levels(&a.levels), a.turns)
        }
        "code-check" => {
            let c = r
                .code_check
                .as_ref()
                .filter(|c| c.version == codecheck::CODECHECK_VERSION && (1..=5).contains(&c.passes))
                .ok_or_else(missing)?;
            plan.passes = Some(c.passes);
            format!("Code check · {} {}", c.passes, if c.passes == 1 { "pass" } else { "passes" })
        }
        "quality" if r.quality.as_ref().is_some_and(|q| q.version == quality::QUALITY_VERSION) => "Quality check".into(),
        "tool-check" if r.tool_check.as_ref().is_some_and(|t| t.version == toolcheck::TOOLCHECK_VERSION) => {
            "Tool check · both modes".into()
        }
        _ => return Err(missing()),
    };
    Ok(plan)
}

fn format_levels(levels: &[u32]) -> String {
    levels.iter().map(u32::to_string).collect::<Vec<_>>().join(", ")
}

/// No fuzzy file matching, unloaded models, alternate engines or cloud-backed chat.
pub fn targets(r: &BenchResult, engines: &[EngineStatus]) -> Vec<Target> {
    let mut found = Vec::new();
    for e in engines.iter().filter(|e| e.running && e.kind == r.engine && detect::is_loopback(&e.base_url)) {
        for m in &e.models {
            if !m.loaded || m.embedding || m.remote || is_cloud_tag(&m.id) || runner::public_model_id(&m.id) != r.model {
                continue;
            }
            found.push(Target {
                base_url: e.base_url.clone(),
                endpoint: runner::endpoint_class(&e.base_url),
                engine: e.kind,
                model: m.id.clone(),
                version: e.version.clone(),
                context: m.context_length,
                quant: m.quantization.clone(),
                slots: None,
                kv_type: None,
                flash_attention: None,
            });
        }
    }
    found
}

/// Resolve against a second live scan. The submitted target itself is never executed.
pub fn request(r: &BenchResult, selected: &Target, refreshed: &[Target]) -> Result<TypedRequest> {
    let plan = recipe(r)?;
    let mut matches = refreshed.iter().filter(|t| *t == selected);
    let target = matches
        .next()
        .filter(|_| matches.next().is_none())
        .ok_or_else(|| unavailable("The loaded model or engine settings changed. Refresh and review the setup again."))?;
    if matches!((target.context, plan.context_needed), (Some(have), Some(need)) if have < u64::from(need)) {
        return Err(unavailable("The loaded context is too short. Reload with more context and refresh the setup."));
    }
    Ok(TypedRequest {
        run_type: r.run_type.clone(),
        base_url: target.base_url.clone(),
        engine: target.engine,
        engine_version: target.version.clone(),
        model: target.model.clone(),
        api_key: None,
        profile: r.profile.clone(),
        thinking: Some(r.thinking.clone()),
        suite: matches!(r.run_type.as_str(), "suite" | "thinking-pair").then(|| r.suite.clone()),
        levels: plan.levels,
        agent_turns: plan.agent_turns,
        passes: plan.passes,
        spend: Default::default(),
        label: r.label.clone(),
        gpu_sampling: Some(true),
    })
}

/// A thinking pair saves two results. Only the corresponding half gets the link.
pub fn link(baseline: &BenchResult, results: &mut [BenchResult]) {
    for result in results {
        if result.thinking == baseline.thinking && result.run_type == baseline.run_type && result.model == baseline.model {
            result.repeat_of = Some(baseline.id.clone());
        }
    }
}

/// A direction is about one measured quantity, never an overall engine ranking.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Trend {
    Improved,
    Regressed,
    Unchanged,
    WithinNoise,
    Review,
}

impl Trend {
    pub fn label(self) -> &'static str {
        match self {
            Self::Improved => "Improved",
            Self::Regressed => "Regressed",
            Self::Unchanged => "Unchanged",
            Self::WithinNoise => "Within noise",
            Self::Review => "Review",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Measure {
    pub metric: String,
    pub before: String,
    pub after: String,
    pub delta: String,
    pub trend: Trend,
    /// Why a direction was withheld, or the sampling rule applied to this measurement.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Review {
    pub measures: Vec<Measure>,
    pub notes: Vec<String>,
}

impl Review {
    fn add(&mut self, metric: &str, unit: &str, (a, b): (f64, f64), blocked: Option<&str>, noise: bool, evidence: &str) {
        if !a.is_finite() || !b.is_finite() || a < 0.0 || b < 0.0 {
            return;
        }
        let present = |v: f64| match unit {
            "s" if v < 1.0 => format!("{:.0} ms", v * 1000.0),
            "s" => format!("{v:.2} s"),
            "%" => format!("{v:.1}%"),
            "tasks" => format!("{v:.0}"),
            _ => format!("{v:.1} {unit}"),
        };
        let blocked = blocked.or_else(|| {
            (matches!(unit, "s" | "tok/s") && (a == 0.0 || b == 0.0)).then_some("One reading has no measurable time or rate.")
        });
        let trend = if blocked.is_some() {
            Trend::Review
        } else if present(a) == present(b) {
            Trend::Unchanged
        } else if noise {
            Trend::WithinNoise
        } else if (b > a) != (unit == "s") {
            Trend::Improved
        } else {
            Trend::Regressed
        };
        let delta = match trend {
            Trend::Review | Trend::WithinNoise | Trend::Unchanged => String::new(),
            _ if unit == "%" => format!("{:+.1} pp", b - a),
            _ if unit == "tasks" => format!("{:+.0}", b - a),
            _ if a > 0.0 => format!("{:+.1}%", (b / a - 1.0) * 100.0),
            _ => String::new(),
        };
        let detail = blocked.unwrap_or(evidence).to_string();
        self.measures.push(Measure { metric: metric.into(), before: present(a), after: present(b), delta, trend, detail });
    }

    fn sampled(&mut self, name: &str, unit: &str, a: &super::metrics::Stats, b: &super::metrics::Stats, blocked: Option<&str>) {
        if a.n == 0 || b.n == 0 || a.median <= 0.0 || b.median <= 0.0 {
            return;
        }
        let min = runner::NOISE_MIN_RUNS;
        let few = format!("{} and {} samples. Each run needs at least {min} to check for noise.", a.n, b.n);
        let blocked = blocked.or((a.n.min(b.n) < min).then_some(few.as_str()));
        let cutoff = 2.0 * a.cv.max(b.cv);
        let noise = (b.median / a.median - 1.0).abs() < cutoff;
        let evidence = format!(
            "{} and {} samples. The noise threshold is {:.1}% of the baseline median, twice the larger coefficient of variation.",
            a.n, b.n, 100.0 * cutoff
        );
        self.add(name, unit, (a.median, b.median), blocked, noise, &evidence);
    }
}

/// Plans may account for this one note when slots are the intended change.
/// Keep every other caution, including unconfirmed slots and signal warnings.
pub(super) fn slot_advisory(x: u32, y: u32) -> String {
    format!("Parallel slots changed from {x} to {y}. This measures the combined configuration change.")
}

/// Only called after the existing comparison guard accepts both thinking states.
/// Time is lower-is-better. Rates and counts are higher-is-better. Keep uncertainty
/// visible instead of turning every percent change into a win.
pub(super) fn review(
    a: &BenchResult,
    b: &BenchResult,
    comparison: &super::report::Comparison,
    reliable_runs: bool,
    flagged_scenarios: &[&str],
) -> Review {
    let mut out = Review::default();
    let observed = |r: &BenchResult| r.thinking_observed.as_ref().is_some_and(|o| matches!(o.state.as_str(), "off" | "on"));
    if !observed(a) || !observed(b) {
        out.notes.push("Thinking was not observed consistently in both tests. Check the responses before drawing conclusions.".into());
    }
    let slots = |r: &BenchResult| r.engine_state.as_ref().and_then(EngineSnapshot::reported_parallel);
    match (slots(a), slots(b)) {
        (Some(x), Some(y)) if x != y => {
            out.notes.push(slot_advisory(x, y))
        }
        (None, _) | (_, None) => out.notes.push(
            "The server did not confirm parallel slots in both tests. Verify the setup before attributing changes to a build.".into(),
        ),
        _ => {}
    }
    let common = if !observed(a) || !observed(b) {
        Some("Both runs need consistent observed thinking.")
    } else if a.engine != b.engine || a.model != b.model || a.suite != b.suite {
        Some("The engine, model or suite changed.")
    } else if a.settings_not_verified || b.settings_not_verified {
        Some("The engine contradicted a saved profile. Verify the settings.")
    } else if !comparison.comparable || !reliable_runs {
        Some("A run has a comparison warning. Check the warnings below.")
    } else {
        None
    };
    let failed = "At least one request failed.";
    let changed = "The check version or number of tasks changed, or the set is empty.";
    match a.run_type.as_str() {
        "suite" | "thinking-pair" | "parallel-sweep" => {
            for x in &a.scenarios {
                let Some(y) = b.scenarios.iter().find(|y| y.id == x.id) else { continue };
                let blocked = if x.ended_early > 0 || y.ended_early > 0 {
                    Some("At least one request ended early.")
                } else if !x.errors.is_empty() || !y.errors.is_empty() {
                    Some(failed)
                } else if x.concurrency != y.concurrency || x.max_tokens != y.max_tokens || x.prompt_tokens_target != y.prompt_tokens_target {
                    Some("The request count at once, prompt size or output limits changed.")
                } else if flagged_scenarios.contains(&x.id.as_str()) {
                    Some("Prompt sizing or answer lengths differed. Check the warnings below.")
                } else {
                    common
                };
                let name = match x.id.as_str() {
                    "chat" => "Short chat",
                    "prefill-4k" => "4K prompt",
                    "prefill-16k" => "16K prompt",
                    "long-output" => "Long reply",
                    id => id,
                };
                if x.concurrency > 1 || a.run_type == "parallel-sweep" {
                    out.sampled(&format!("{name} · total throughput"), "tok/s", &x.round_tps, &y.round_tps, blocked);
                } else {
                    out.sampled(&format!("{name} · first token"), "s", &x.ttft_s, &y.ttft_s, blocked);
                    out.sampled(&format!("{name} · writing"), "tok/s", &x.decode_tps, &y.decode_tps, blocked);
                    if x.prompt_tokens_target >= 1024 {
                        out.sampled(&format!("{name} · prompt processing"), "tok/s", &x.prefill_tps, &y.prefill_tps, blocked);
                    }
                }
            }
        }
        "multi-agent" => {
            if let (Some(x), Some(y)) = (&a.agents, &b.agents) {
                for l in &x.levels {
                    let Some(r) = y.levels.iter().find(|v| v.agents == l.agents) else { continue };
                    let blocked = if x.config.is_none() || x.config != y.config {
                        Some("Agent settings differ or were not recorded.")
                    } else if [l, r].iter().any(|v| v.errors > 0 || v.timeouts > 0) {
                        Some("At least one turn failed or timed out at this level.")
                    } else {
                        common
                    };
                    let name = format!("{} agent{}", l.agents, if l.agents == 1 { "" } else { "s" });
                    out.add(&format!("{name} · total throughput"), "tok/s", (l.aggregate_tps, r.aggregate_tps), blocked, false, "One throughput reading per run.");
                    out.add(&format!("{name} · turn p95"), "s", (l.latency_p95_s, r.latency_p95_s), blocked, false, "95th percentile of turn times in each run.");
                }
            }
        }
        "quality" => {
            if let (Some(x), Some(y), Some(q)) = (&a.quality, &b.quality, &comparison.quality) {
                let blocked = if x.version != y.version || x.questions == 0 || x.questions != y.questions {
                    Some(changed)
                } else if x.errors > 0 || y.errors > 0 {
                    Some(failed)
                } else {
                    common
                };
                let missing = (x.accuracy_high <= 0.0 || y.accuracy_high <= 0.0).then_some("A 95% accuracy interval is missing.");
                out.add(
                    "Accuracy",
                    "%",
                    (100.0 * x.accuracy, 100.0 * y.accuracy),
                    blocked.or(missing),
                    q.within_noise,
                    "Overlapping 95% intervals put a difference within noise. Changes are in percentage points.",
                );
                out.add("Total time", "s", (x.total_s, y.total_s), blocked, false, "Wall time for the whole check.");
            }
        }
        "code-check" => {
            if let (Some(x), Some(y)) = (&a.code_check, &b.code_check) {
                let blocked = if x.passes != y.passes || x.passes == 0 {
                    Some("The number of attempts per task differs or is missing.")
                } else if x.version != y.version || x.tasks == 0 || x.tasks != y.tasks {
                    Some(changed)
                } else if x.errors > 0 || y.errors > 0 {
                    Some(failed)
                } else {
                    common
                };
                out.add("Tasks solved", "tasks", (x.solved.into(), y.solved.into()), blocked, false, "A task counts only if every attempt solved it.");
                out.add("Total time", "s", (x.total_s, y.total_s), blocked, false, "Wall time for the whole check.");
            }
        }
        "tool-check" => {
            if let (Some(x), Some(y)) = (&a.tool_check, &b.tool_check) {
                let blocked = if x.version != y.version || x.modes.is_empty() || x.modes.len() != y.modes.len()
                    || x.modes.iter().any(|l| l.total == 0 || !y.modes.iter().any(|r| r.mode == l.mode && r.total == l.total))
                {
                    Some("The tool modes, check version or number of tasks differ or are missing.")
                } else if x.errors > 0 || y.errors > 0 {
                    Some(failed)
                } else {
                    common
                };
                for l in &x.modes {
                    if let Some(r) = y.modes.iter().find(|m| m.mode == l.mode) {
                        out.add(&format!("{} · tasks passed", l.mode), "tasks", (l.passed.into(), r.passed.into()), blocked, false, "Tasks passed in this mode only.");
                    }
                }
                out.add("Total time", "s", (x.total_s, y.total_s), blocked, false, "Wall time for the whole check.");
            }
        }
        _ => {}
    }
    if out.measures.iter().any(|m| m.trend == Trend::Review) {
        out.notes.push("Review marks a warning, missing evidence or too few samples. Check the setup and repeat before deciding.".into());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::{ScenarioResult, Validity, agents, metrics::summarize, modes, report, thinking::ThinkingObserved};
    use crate::engines::EngineModel;
    use crate::profiles::Profile;

    fn speed(suite: suite::Suite) -> BenchResult {
        BenchResult {
            id: "baseline".into(),
            engine: EngineKind::LlamaCpp,
            engine_version: Some("old".into()),
            endpoint: "loopback:8080".into(),
            model: "local.gguf".into(),
            suite: suite.id,
            thinking_observed: Some(ThinkingObserved { state: "off".into(), requests: 5, ..Default::default() }),
            scenarios: suite
                .scenarios
                .iter()
                .map(|s| ScenarioResult {
                    id: s.id.clone(),
                    concurrency: s.concurrency,
                    max_tokens: s.max_tokens,
                    prompt_tokens_target: s.prompt_tokens,
                    requests: vec![Default::default(); (s.repeats * s.concurrency) as usize],
                    ignore_eos: s.fixed_output,
                    warmed: s.prompt_tokens >= runner::WARM_EACH_FROM,
                    ttft_s: summarize(&[0.2; 5]),
                    decode_tps: summarize(&[100.; 5]),
                    prefill_tps: summarize(&[900.; 5]),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }
    }

    fn quick() -> BenchResult {
        speed(suite::suite("quick").unwrap())
    }

    fn engine() -> EngineStatus {
        EngineStatus {
            kind: EngineKind::LlamaCpp,
            running: true,
            version: Some("new".into()),
            base_url: "http://127.0.0.1:9000".into(),
            note: None,
            models: vec![EngineModel {
                id: "/private/weights/local.gguf".into(),
                loaded: true,
                context_length: Some(8192),
                ..Default::default()
            }],
        }
    }

    #[test]
    fn matches_only_loaded_local_chat_and_requires_the_reviewed_identity_and_setup() {
        let r = quick();
        let mut e = engine();
        let live = targets(&r, &[e.clone()]);
        assert_eq!(live.len(), 1);
        let old = &live[0];
        assert!(request(&r, old, &[]).is_err());
        assert!(request(&r, old, &[old.clone(), old.clone()]).is_err());
        e.version = Some("yet another build".into());
        assert!(request(&r, old, &targets(&r, &[e.clone()])).is_err());
        e.models[0].context_length = Some(4096);
        let short = targets(&r, &[e.clone()]);
        assert!(request(&r, &short[0], &short).is_err());
        for i in 0..6 {
            let mut e = engine();
            match i {
                0 => e.models[0].loaded = false,
                1 => e.models[0].remote = true,
                2 => e.models[0].embedding = true,
                3 => e.base_url = "https://example.org".into(),
                4 => e.kind = EngineKind::Ollama,
                _ => e.models[0].id = "other.gguf".into(),
            }
            assert!(targets(&r, &[e]).is_empty());
        }
    }

    #[test]
    fn restores_profile_and_uses_current_build_without_persisting_live_addresses() {
        let mut r = quick();
        r.profile = Some(
            Profile::from_toml("name='old'\nengine='llamacpp'\nmodel='local.gguf'\nparallel=4\nthinking='off'\ntemperature=0.2").unwrap(),
        );
        let live = targets(&r, &[engine()]);
        let req = request(&r, &live[0], &live).unwrap();
        let c = modes::base_config(&req, None).unwrap();
        assert_eq!(c.engine_version.as_deref(), Some("new"));
        assert_eq!(c.profile, r.profile);
        assert_eq!(c.thinking, "off");
        assert_eq!(c.suite.id, "quick");
        assert_eq!(c.model, "/private/weights/local.gguf");
        assert!(req.api_key.is_none());
        let mut c = c;
        let p = c.profile.as_mut().unwrap();
        p.draft_model = Some("/private/draft.gguf".into());
        p.mmproj = Some("/private/projector.gguf".into());
        p.args.push("http://127.0.0.1:9000".into());
        p.env.insert("API_KEY".into(), "private-key".into());
        p.extra.insert("directory".into(), "/private/".into());
        let overrides = p.request_overrides();
        let mut new = runner::result_shell(&c, &Default::default());
        let saved = new.profile.as_ref().unwrap();
        assert_eq!(saved.request_overrides(), overrides);
        assert_eq!(saved.draft_model.as_deref(), Some("draft.gguf"));
        link(&r, std::slice::from_mut(&mut new));
        assert_eq!(new.repeat_of.as_deref(), Some("baseline"));
        let json = serde_json::to_string(&new).unwrap();
        assert!(!json.contains("/private") && !json.contains("127.0.0.1") && !json.contains("private-key"));
        let dir = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(dir.path()).unwrap();
        store.save_result(&r).unwrap();
        store.save_result(&new).unwrap();
        assert_eq!(store.result(&new.id).unwrap(), new);
        assert_eq!(store.result(&r.id).unwrap(), r);
        assert!(store.result("../bad").is_err());
        assert!(!serde_json::to_string(&r).unwrap().contains("repeat_of"));
    }

    #[tokio::test]
    async fn recorded_quick_run_repeats_through_the_native_runner() {
        use crate::bench::testserver;
        use std::sync::{Arc, atomic::AtomicBool};

        let url = testserver::serve(|body| {
            let reasoning = if testserver::asks_off(body) { "" } else { "thinking" };
            (200, "text/event-stream", testserver::sse(reasoning, &["hello", " world"], 12, 20))
        });
        let cfg = runner::tests::cfg(&url, "off", suite::suite("quick").unwrap());
        let mut e = engine();
        e.kind = cfg.engine;
        e.base_url = url;
        e.models[0].id = cfg.model.clone();
        let opts = runner::RunOptions { gpu_sampling: false, ..Default::default() };
        let baseline = runner::run_with(cfg, opts, Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(dir.path()).unwrap();
        store.save_result(&baseline).unwrap();
        let original = store.result(&baseline.id).unwrap();
        let live = targets(&original, &[e]);
        let selected = serde_json::from_str(&serde_json::to_string(&live[0]).unwrap()).unwrap();
        let mut req = request(&original, &selected, &live).unwrap();
        req.gpu_sampling = Some(false);
        let mut results = modes::run_typed(req, None, Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        link(&original, &mut results);
        store.save_result(&results[0]).unwrap();
        let new = store.result(&results[0].id).unwrap();
        assert_ne!(new.id, original.id);
        assert_eq!(new.model, "m.gguf");
        assert_eq!(new.thinking_observed.as_ref().unwrap().state, "off");
        assert_eq!(recipe(&new).unwrap(), recipe(&original).unwrap());
        assert_eq!(store.results().unwrap().len(), 2);
        assert!(report::compare(&original, &new).repeat.is_some());
    }

    #[test]
    fn rejects_imported_hosted_unknown_and_changed_workloads() {
        for i in 0..9 {
            let mut r = quick();
            match i {
                0 => r.source = Some("llmbench".into()),
                1 => r.endpoint = "remote:443".into(),
                2 => r.model = "test:cloud".into(),
                3 => r.scenarios[0].max_tokens += 1,
                4 => r.thinking_requested = "on".into(),
                5 => r.scenarios[0].requests.truncate(2),
                6 => r.scenarios[0].ignore_eos = true,
                7 => r.schema = "unknown".into(),
                _ => r.run_type = "unknown".into(),
            }
            assert!(recipe(&r).is_err());
        }
    }

    #[test]
    fn repeated_pair_links_only_the_matching_half() {
        let mut a = quick();
        a.run_type = "thinking-pair".into();
        a.thinking = "on".into();
        a.thinking_requested = "on".into();
        assert!(recipe(&a).is_ok());
        let mut results = [a.clone(), a.clone()];
        results[0].thinking = "off".into();
        link(&a, &mut results);
        assert!(results[0].repeat_of.is_none());
        assert_eq!(results[1].repeat_of.as_deref(), Some("baseline"));
    }

    #[test]
    fn retains_sweep_levels_agent_turns_and_code_passes() {
        let mut r = speed(suite::parallel_sweep(&[1, 3, 6]));
        r.run_type = "parallel-sweep".into();
        let live = targets(&r, &[engine()]);
        let req = request(&r, &live[0], &live).unwrap();
        assert_eq!(req.levels, Some(vec![1, 3, 6]));
        assert_eq!(modes::base_config(&req, None).unwrap().suite.id, "parallel-sweep");
        r.run_type = "multi-agent".into();
        assert!(recipe(&r).is_err());
        r.agents = Some(agents::MultiAgentReport {
            config: Some(AgentConfig { levels: vec![1, 3], turns: 9, ..Default::default() }),
            ..Default::default()
        });
        let req = request(&r, &live[0], &live).unwrap();
        assert_eq!((req.levels, req.agent_turns), (Some(vec![1, 3]), Some(9)));
        r.agents.as_mut().unwrap().config.as_mut().unwrap().seed = 13;
        assert!(recipe(&r).is_err());
        r.run_type = "code-check".into();
        r.code_check = Some(codecheck::CodeCheckReport { version: codecheck::CODECHECK_VERSION.into(), passes: 3, ..Default::default() });
        assert_eq!(request(&r, &live[0], &live).unwrap().passes, Some(3));
    }

    fn comparison(a: &BenchResult, b: &BenchResult) -> Review {
        report::compare(a, b).repeat.unwrap()
    }

    #[test]
    fn shows_tradeoffs_in_baseline_order_with_independent_noise_for_wait_and_speed() {
        let a = quick();
        let mut b = a.clone();
        b.id = "again".into();
        b.repeat_of = Some(a.id.clone());
        b.scenarios[0].ttft_s = summarize(&[0.3; 5]);
        b.scenarios[0].decode_tps = summarize(&[120.; 5]);
        b.scenarios[1].ttft_s = summarize(&[0.18, 0.21, 0.23]);
        let review = comparison(&a, &b);
        assert_eq!(review.measures[0].trend, Trend::Regressed);
        assert_eq!(review.measures[0].delta, "+50.0%");
        assert_eq!(review.measures[1].trend, Trend::Improved);
        assert_eq!(review.measures[2].trend, Trend::WithinNoise);
        assert_eq!(review.measures[3].trend, Trend::Unchanged);
        assert!(report::compare_markdown(&a, &b).contains("Regressed"));
        assert!(report::compare(&b, &a).repeat.is_none());
        b.scenarios[0].ttft_s = summarize(&[0.1; 5]);
        assert_eq!(comparison(&a, &b).measures[0].trend, Trend::Improved);
    }

    #[test]
    fn explains_each_noise_cutoff_and_reasons_for_review_without_exposing_a_change() {
        let a = quick();
        let mut b = a.clone();
        b.repeat_of = Some(a.id.clone());
        b.scenarios[0].ttft_s = summarize(&[0.18, 0.21, 0.23]);
        b.scenarios[0].decode_tps = summarize(&[180., 195.]);
        b.scenarios[1].errors.push("private detail".into());
        let review = comparison(&a, &b);
        assert_eq!(review.measures[0].trend, Trend::WithinNoise);
        let cutoff = 200.0 * b.scenarios[0].ttft_s.cv;
        assert!(review.measures[0].detail.contains(&format!("{cutoff:.1}%")));
        assert!(review.measures[0].detail.contains("5 and 3"));
        assert!(review.measures[1].detail.contains("5 and 2"));
        assert!(review.measures[1].detail.contains("at least 3"));
        assert!(review.measures[2].detail.contains("failed"));
        assert!(review.measures.iter().all(|m| m.delta.is_empty() && !m.detail.contains("private")));
        b.scenarios[0].max_tokens *= 2;
        assert!(comparison(&a, &b).measures[0].detail.contains("limits"));
    }

    #[test]
    fn a_length_warning_only_masks_the_affected_scenario() {
        let a = quick();
        let mut b = a.clone();
        b.repeat_of = Some(a.id.clone());
        b.scenarios[0].ended_early = 1;
        b.scenarios[1].decode_tps = summarize(&[150.; 5]);
        let review = comparison(&a, &b);
        assert_eq!(review.measures[1].trend, Trend::Review);
        assert!(review.measures[1].detail.contains("ended early"));
        assert_eq!(review.measures[3].trend, Trend::Improved);
        let markdown = report::compare_markdown(&a, &b);
        assert!(markdown.contains("Review") && !markdown.contains("Decode A"));
    }

    #[test]
    fn quality_intervals_limit_accuracy_claims_but_time_is_independent() {
        let mut a = quick();
        a.run_type = "quality".into();
        a.scenarios.clear();
        a.quality = Some(quality::QualityReport {
            version: quality::QUALITY_VERSION.into(),
            questions: 40,
            accuracy: 0.6,
            accuracy_low: 0.45,
            accuracy_high: 0.74,
            total_s: 15.,
            ..Default::default()
        });
        assert!(recipe(&a).is_ok());
        let mut b = a.clone();
        b.repeat_of = Some(a.id.clone());
        let q = b.quality.as_mut().unwrap();
        q.total_s = 12.;
        q.accuracy = 0.65;
        let review = comparison(&a, &b);
        assert_eq!(review.measures[0].trend, Trend::WithinNoise);
        assert!(review.measures[0].detail.contains("95%"));
        assert_eq!(review.measures[1].trend, Trend::Improved);
        let q = b.quality.as_mut().unwrap();
        q.accuracy = 0.95;
        q.accuracy_low = 0.84;
        q.accuracy_high = 0.99;
        assert_eq!(comparison(&a, &b).measures[0].delta, "+35.0 pp");
        b.quality.as_mut().unwrap().version = "unknown".into();
        assert!(recipe(&b).is_err());
    }

    #[test]
    fn counts_from_zero_are_real_but_incomplete_checks_are_not_wins() {
        let mut a = quick();
        a.scenarios.clear();
        a.run_type = "code-check".into();
        a.code_check = Some(codecheck::CodeCheckReport {
            version: codecheck::CODECHECK_VERSION.into(),
            passes: 1,
            tasks: 10,
            solved: 0,
            total_s: 20.,
            ..Default::default()
        });
        let mut b = a.clone();
        b.repeat_of = Some(a.id.clone());
        b.code_check.as_mut().unwrap().solved = 3;
        let review = comparison(&a, &b);
        assert_eq!(review.measures[0].trend, Trend::Improved);
        assert_eq!(review.measures[0].delta, "+3");
        b.code_check.as_mut().unwrap().errors = 1;
        assert!(comparison(&a, &b).measures.iter().all(|m| m.trend == Trend::Review && m.detail.contains("failed")));
        a.code_check = None;
        a.run_type = "tool-check".into();
        a.tool_check = Some(toolcheck::ToolCheckReport {
            version: toolcheck::TOOLCHECK_VERSION.into(),
            total_s: 10.,
            modes: vec![toolcheck::ModeScore { mode: "full".into(), passed: 5, total: 7, ..Default::default() }],
            ..Default::default()
        });
        assert!(recipe(&a).is_ok());
        let mut b = a.clone();
        b.repeat_of = Some(a.id.clone());
        b.tool_check.as_mut().unwrap().modes[0].passed = 4;
        assert_eq!(comparison(&a, &b).measures[0].trend, Trend::Regressed);
        b.tool_check.as_mut().unwrap().modes[0].total = 6;
        assert!(comparison(&a, &b).measures.iter().all(|m| m.trend == Trend::Review));
    }

    #[test]
    fn agent_throughput_can_improve_while_turn_wait_gets_worse() {
        let mut a = quick();
        a.scenarios.clear();
        a.run_type = "multi-agent".into();
        a.agents = Some(agents::MultiAgentReport {
            config: Some(AgentConfig::default()),
            levels: vec![agents::AgentLevel { agents: 2, aggregate_tps: 100., latency_p95_s: 1., ..Default::default() }],
            ..Default::default()
        });
        let mut b = a.clone();
        b.repeat_of = Some(a.id.clone());
        let l = &mut b.agents.as_mut().unwrap().levels[0];
        l.aggregate_tps = 130.;
        l.latency_p95_s = 1.5;
        let review = comparison(&a, &b);
        assert_eq!(review.measures[0].trend, Trend::Improved);
        assert_eq!(review.measures[1].trend, Trend::Regressed);
        b.agents.as_mut().unwrap().levels[0].timeouts = 1;
        assert!(comparison(&a, &b).measures.iter().all(|m| m.trend == Trend::Review && m.detail.contains("timed out")));
    }

    #[test]
    fn refuses_mismatched_thinking_and_withholds_unreliable_wins() {
        let a = quick();
        for i in 0..7 {
            let mut b = a.clone();
            b.repeat_of = Some(a.id.clone());
            b.scenarios[0].decode_tps = summarize(&[200.; 5]);
            match i {
                0 => b.thinking = "on".into(),
                1 => b.thinking_observed.as_mut().unwrap().state = "on".into(),
                2 => b.validity = Validity::Noisy,
                3 => b.scenarios[0].ended_early = 1,
                4 => b.thinking_observed = None,
                5 => b.settings_not_verified = true,
                _ => b.scenarios[0].decode_tps.n = 1,
            }
            let c = report::compare(&a, &b);
            if i < 2 {
                assert!(!c.comparable && c.repeat.is_none());
            } else {
                assert_eq!(c.repeat.unwrap().measures[1].trend, Trend::Review);
            }
        }
    }
}

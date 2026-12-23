//! The setup optimizer: from a goal, the hardware, the engine and the model (its GGUF header and
//! the fit estimate), concrete settings with the reason for each one.
//!
//! Every recommendation says where it comes from (`Evidence`):
//! - `Measured`: on the author's PC (Ryzen 9 9950X3D, RTX 5090 32 GB, 128 GB RAM), never on the
//!   user's: each reason says "Measured on the author's RTX 5090 PC, <date>, n=<count>", and
//!   "measured here" is kept for the user's own runs. The runs of 2026-11-28
//!   (`local-llm-benchmarks`, results/2026-11-28, Qwen3.6 35B A3B, three runs per scenario and
//!   two rounds of four parallel requests): LM Studio wrote 1.7 times more in total with 4 slots
//!   and held JSON schemas 3 of 3 times; Strata 0.2.21 gained nothing from parallel slots and
//!   held 0 of 3 schemas. A real 20-page JSON job on the same day, run once per setting:
//!   thinking off made it 4.2 times faster (57 against 13.5 minutes), 16K context lost the
//!   longest documents where 32K did not, and the drive changed load time only (14.0 s against
//!   11.8 s, same tok/s). And from `docs/RESULTS-exia.md` (2026-11-30, llama.cpp b11541, one run
//!   per level with 8 turns per agent; 16K prompts run twice): a 27B fully on the GPU with 4
//!   slots served four agents at 74.8 tok/s in total against 50.4 for one, and eight agents on
//!   four slots queued (59.4); with a MoE model's experts in RAM, `-b 4096 -ub 4096` read
//!   prompts 5.5 times faster than the default batch, and four agents shared about the
//!   throughput of one (17.8 against 15.3 tok/s, turn p95 41 s).
//! - `Estimate`: computed from the GGUF header with `library::fit` (weights, KV cache, overhead).
//! - `RuleOfThumb`: common practice that was not measured on the author's PC.
//! - `EngineDefault`: the engine's own default, kept on purpose.
//!
//! Pure: no disk, no network. The Tauri command reads the header and the hardware and calls
//! `recommend`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::engines::EngineKind;
use crate::integrations::{self, Endpoint, GeneratedFile, Integration, Tool};
use crate::library::fit::{self, FitEstimate, MemoryBudget, Verdict, GIB};
use crate::library::gguf::GgufInfo;
use crate::profiles::{CpuMoe, GpuLayers, Profile, Thinking};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Goal {
    /// Several subagents sharing one model (one engine, N concurrent requests).
    Subagents,
    /// One coding agent (Claude Code, OpenCode) driving the model.
    CodingAgent,
    /// Many short JSON jobs.
    Extraction,
    LongDocuments,
    Chat,
}

impl Goal {
    pub fn label(self) -> &'static str {
        match self {
            Goal::Subagents => "Several subagents on one model",
            Goal::CodingAgent => "Coding agent (Claude Code, OpenCode)",
            Goal::Extraction => "Batch JSON extraction",
            Goal::LongDocuments => "Long documents",
            Goal::Chat => "Plain chat",
        }
    }

    fn slug(self) -> &'static str {
        match self {
            Goal::Subagents => "subagents",
            Goal::CodingAgent => "coding",
            Goal::Extraction => "extraction",
            Goal::LongDocuments => "longdocs",
            Goal::Chat => "chat",
        }
    }

    /// Context per slot to aim for.
    fn target_context(self) -> u64 {
        match self {
            Goal::Subagents => 32_768,
            Goal::CodingAgent => 65_536,
            Goal::Extraction => 32_768,
            Goal::LongDocuments => 131_072,
            Goal::Chat => 32_768,
        }
    }

    /// The smallest context per slot worth shrinking to before offloading instead.
    fn min_context(self) -> u64 {
        match self {
            Goal::Subagents => 16_384,
            Goal::CodingAgent => 32_768,
            Goal::Extraction => 32_768,
            Goal::LongDocuments => 32_768,
            Goal::Chat => 8_192,
        }
    }
}

pub const ALL_GOALS: [Goal; 5] = [Goal::Subagents, Goal::CodingAgent, Goal::Extraction, Goal::LongDocuments, Goal::Chat];

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Evidence {
    Measured,
    Estimate,
    RuleOfThumb,
    EngineDefault,
}

/// What the optimizer needs to know about the model file.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ModelFacts {
    pub info: GgufInfo,
    pub weights_bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct OptimizeInput {
    pub goal: Goal,
    pub engine: EngineKind,
    /// The engine's model id (what `/v1/models` lists), used in client configs.
    pub model: String,
    /// The GGUF file, for llama.cpp profiles. Never put into client configs.
    #[serde(default)]
    pub model_path: Option<String>,
    /// Concurrent agents or requests wanted (subagents and extraction). `None` = goal default.
    #[serde(default)]
    pub agents: Option<u32>,
    /// Context per slot wanted. `None` = goal default.
    #[serde(default)]
    pub context: Option<u64>,
    pub budget: MemoryBudget,
    #[serde(default)]
    pub model_facts: Option<ModelFacts>,
    /// A smaller draft model file for speculative decoding, when the user has one.
    #[serde(default)]
    pub draft_model: Option<String>,
    /// Server root to point clients at. `None` = 127.0.0.1 and the engine's default port.
    #[serde(default)]
    pub base_url: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Advice {
    /// `slots`, `context`, `kv_cache`, `flash_attention`, `offload`, `batch`, `speculative`,
    /// `thinking`, `structured_output`, `temperature`.
    pub id: String,
    pub label: String,
    pub value: String,
    pub why: String,
    pub evidence: Evidence,
    /// How to set it in this engine when the profile cannot (LM Studio's load dialog, an
    /// environment variable).
    #[serde(default)]
    pub apply: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TradeOff {
    pub title: String,
    pub text: String,
    pub evidence: Evidence,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Recommendation {
    pub goal: Goal,
    pub engine: EngineKind,
    /// Ready to save as-is.
    pub profile: Profile,
    pub slots: u32,
    pub context_per_slot: u64,
    pub total_context: u64,
    /// The KV cache type the estimate assumes (`f16` when the engine default is kept).
    pub kv_cache: String,
    /// Memory estimate for the whole setup; `None` without a GGUF header.
    pub fit: Option<FitEstimate>,
    pub kv_per_slot_bytes: Option<u64>,
    pub advice: Vec<Advice>,
    pub tradeoffs: Vec<TradeOff>,
    pub warnings: Vec<String>,
    /// Command lines or environment lines that start the engine with these settings.
    pub launch: Vec<String>,
    /// Agent counts for the multi-agent benchmark that checks this setup.
    pub verify_levels: Vec<u32>,
    /// Client setups for the same endpoint (subagents and coding goals only).
    pub clients: Vec<Integration>,
}

/// Share of VRAM a setup may plan to use (the rest is for the desktop and driver). Rule of thumb.
const VRAM_TARGET: f64 = 0.95;
/// In sparse mixture-of-experts models the experts hold most of the weights. Rule of thumb.
const MOE_EXPERT_SHARE: f64 = 0.9;
/// Why drafting stays off for llama.cpp when part of the model sits in system RAM.
pub(crate) const SPLIT_DRAFT_WARNING: &str = "With part of the model in system RAM, drafting can backfire badly on llama.cpp: MTP drafting made Mistral 5 Nano 95B 2.5 times slower (63 against 25 tok/s; 2026-12-19, n=2 runs), and a DSpark draft model made DeepSeek V4.1 Flash 1214 about 9 times slower (20 against 2 tok/s; 2026-12-22, n=1 run, stopped early). Measured on the author's RTX 5090 PC with llama.cpp b13525. Keep drafting off unless the whole model fits the GPU.";
/// Extra VRAM left free when a model is split between GPU and RAM. The fit estimate ran about
/// 1.6 GB short there: `--n-cpu-moe 19` planned for 95% of a 32 GB card filled it to 32.0 GB
/// (Mistral 5 Nano 95B, llama.cpp b13525; Measured on the author's RTX 5090 PC, 2026-12-19, n=2
/// runs), and a full card leaves the Windows driver nothing before it pages GPU memory.
const OFFLOAD_RESERVE: f64 = 1.5 * GIB as f64;

fn default_port(engine: EngineKind) -> u16 {
    engine.default_ports().first().copied().unwrap_or(8080)
}

/// Slots for a goal on an engine, and whether Strata's measured lack of gain forced it to 1.
fn slots_for(goal: Goal, engine: EngineKind, agents: Option<u32>) -> (u32, bool) {
    let wanted = match goal {
        Goal::Subagents => agents.unwrap_or(4),
        Goal::Extraction => agents.unwrap_or(4),
        Goal::CodingAgent | Goal::LongDocuments | Goal::Chat => 1,
    }
    .clamp(1, 16);
    if engine == EngineKind::Strata && wanted > 1 {
        return (1, true);
    }
    (wanted, false)
}

/// The file carries multi-token-prediction layers (`<arch>.nextn_predict_layers` above zero).
pub fn has_mtp(info: &GgufInfo) -> bool {
    info.metadata
        .iter()
        .any(|(k, v)| k.ends_with("nextn_predict_layers") && v.trim().parse::<u64>().is_ok_and(|n| n > 0))
}

pub fn is_moe(info: &GgufInfo) -> bool {
    info.expert_count.is_some_and(|n| n > 1)
}

fn kv_choices(engine: EngineKind) -> &'static [&'static str] {
    match engine {
        // Strata sets its cache in its own run config.
        EngineKind::Strata => &["f16"],
        _ => &["f16", "q8_0"],
    }
}

fn estimate_for(facts: &ModelFacts, budget: &MemoryBudget, ctx: u64, slots: u32, kv: &str) -> Option<FitEstimate> {
    let input = fit::input_for_budget(&facts.info, facts.weights_bytes, ctx.saturating_mul(slots as u64), kv, budget, slots as u64)?;
    Some(fit::estimate(&input))
}

fn fits(est: &FitEstimate, budget: &MemoryBudget) -> bool {
    est.total_bytes as f64 <= budget.vram_bytes as f64 * VRAM_TARGET
}

fn gib(b: u64) -> String {
    format!("{:.1} GiB", b as f64 / GIB as f64)
}

fn ctx_text(c: u64) -> String {
    if c % 1024 == 0 {
        format!("{}K", c / 1024)
    } else {
        c.to_string()
    }
}

/// `-ot` pattern that keeps the experts of the first `k` layers in system RAM.
pub fn expert_override(k: u64, total: u64) -> String {
    if k >= total {
        return r"\.ffn_.*_exps\.=CPU".to_string();
    }
    let ids: Vec<String> = (0..k).map(|i| i.to_string()).collect();
    format!(r"blk\.({})\.ffn_.*_exps\.=CPU", ids.join("|"))
}

/// Subagent roles used for generated client configs, in order.
const ROLES: &[(&str, &str, &str)] = &[
    ("explorer", "Reads the codebase and reports where things are. Use for searches across many files.", "You explore a codebase and report file paths, symbols and short excerpts. Do not edit files."),
    ("implementer", "Makes a scoped code change from a clear spec.", "You implement one well-specified change, keep the diff small and run the tests named in the task."),
    ("reviewer", "Reviews a diff for bugs and missed cases.", "You review a diff. List concrete problems with file and line, most serious first. Do not rewrite the code."),
    ("tester", "Writes and runs tests for a change.", "You write focused tests for the described behaviour and run them. Report what passed and what failed."),
    ("documenter", "Updates docs and comments for a change.", "You update documentation to match the code. Be brief and accurate."),
    ("refactorer", "Simplifies code without changing behaviour.", "You simplify code without changing behaviour and keep the tests passing."),
    ("researcher", "Answers a question about libraries or APIs from local docs.", "You answer questions about libraries from the documentation available locally. Say when you are unsure."),
    ("planner", "Breaks a task into steps.", "You break a task into small, ordered steps with a done-check for each."),
];

fn role(i: usize) -> (String, String, String) {
    match ROLES.get(i) {
        Some((n, d, p)) => (n.to_string(), d.to_string(), p.to_string()),
        None => (format!("worker-{}", i + 1), "A general helper for parallel work.".into(), "You complete the task you are given and report the result briefly.".into()),
    }
}

/// Claude Code: the standard local setup plus one subagent file per agent, all on one endpoint.
pub fn claude_code_subagents(ep: &Endpoint, agents: u32) -> Integration {
    let mut it = integrations::render(Tool::ClaudeCode, ep);
    for i in 0..agents.max(1) as usize {
        let (name, desc, prompt) = role(i);
        it.files.push(GeneratedFile {
            path_hint: format!(".claude/agents/{name}.md"),
            language: "markdown".into(),
            content: format!("---\nname: {name}\ndescription: {desc}\nmodel: inherit\n---\n\n{prompt}\n"),
            merge: false,
        });
    }
    it.title = format!("Claude Code with {agents} subagents on {}", ep.engine.display_name());
    it.notes.insert(
        0,
        format!(
            "Every subagent uses the same local model (model: inherit, and CLAUDE_CODE_SUBAGENT_MODEL points at it). The engine serves {agents} at once; more than that queue."
        ),
    );
    it
}

/// OpenCode: the standard local provider plus one subagent entry per agent in `agent`.
pub fn opencode_subagents(ep: &Endpoint, agents: u32) -> Integration {
    let mut it = integrations::render(Tool::OpenCode, ep);
    if let Some(file) = it.files.first_mut() {
        if let Ok(mut cfg) = serde_json::from_str::<Value>(&file.content) {
            let model = cfg.get("model").cloned().unwrap_or(Value::Null);
            let mut map = serde_json::Map::new();
            for i in 0..agents.max(1) as usize {
                let (name, desc, prompt) = role(i);
                map.insert(
                    name,
                    serde_json::json!({ "description": desc, "mode": "subagent", "model": model, "prompt": prompt }),
                );
            }
            cfg["agent"] = Value::Object(map);
            file.content = serde_json::to_string_pretty(&cfg).unwrap_or_default();
        }
    }
    it.title = format!("OpenCode with {agents} subagents on {}", ep.engine.display_name());
    it.notes.insert(0, format!("Each entry under \"agent\" is a subagent on the same provider and model; the engine serves {agents} at once."));
    it
}

/// The model id a client should send: the engine's id, or the file name without `.gguf` for
/// llama-server when only a path was given (never the path itself).
fn client_model_id(input: &OptimizeInput) -> String {
    let m = input.model.trim();
    let base = m.rsplit(['/', '\\']).next().unwrap_or(m);
    if m.contains('/') && m.to_ascii_lowercase().ends_with(".gguf") || m.contains('\\') {
        return base.trim_end_matches(".gguf").to_string();
    }
    m.to_string()
}

pub fn recommend(input: &OptimizeInput) -> Recommendation {
    let goal = input.goal;
    let engine = input.engine;
    let budget = &input.budget;
    let mut advice: Vec<Advice> = Vec::new();
    let mut tradeoffs: Vec<TradeOff> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    // Typed performance fields the plan sets (llama-server only).
    let mut cpu_moe: Option<CpuMoe> = None;
    let mut batch: Option<(u32, u32)> = None;
    let mut draft_model: Option<String> = None;

    // 1. Slots.
    let (slots, strata_forced) = slots_for(goal, engine, input.agents);
    let wanted_agents = match goal {
        Goal::Subagents | Goal::Extraction => input.agents.unwrap_or(4).clamp(1, 16),
        _ => 1,
    };
    let (slot_why, slot_ev) = match (goal, engine) {
        (_, EngineKind::Strata) if strata_forced => (
            "Strata 0.2.21 gained nothing from parallel slots, and 4 slots made single requests slower. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests. Requests beyond one queue.".to_string(),
            Evidence::Measured,
        ),
        (Goal::Subagents | Goal::Extraction, EngineKind::LmStudio) => (
            "One slot per concurrent agent. LM Studio wrote 1.7 times more in total with 4 slots at 4 requests; each request got slower. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests.".to_string(),
            Evidence::Measured,
        ),
        (Goal::Subagents | Goal::Extraction, EngineKind::LlamaCpp) => (
            "One slot per concurrent agent. llama-server with 4 slots served four agents at 74.8 tok/s in total against 50.4 for one (a 27B fully on the GPU); eight agents on four slots queued and fell to 59.4, so match slots to agents. Measured on the author's RTX 5090 PC, 2026-11-30, n=8 turns per agent.".to_string(),
            Evidence::Measured,
        ),
        (Goal::Subagents | Goal::Extraction, _) => (
            "One slot per concurrent request. llama.cpp-based servers gain total throughput with parallel slots: LM Studio 1.7 times and llama-server 1.5 times at four (Measured on the author's RTX 5090 PC, 2026-11-28 and 2026-11-30, n=2 rounds and 8 turns per agent). This engine was not measured.".to_string(),
            Evidence::RuleOfThumb,
        ),
        _ => ("An agent or a person sends one request at a time, so the whole context goes to one slot.".to_string(), Evidence::RuleOfThumb),
    };
    advice.push(Advice {
        id: "slots".into(),
        label: "Parallel slots".into(),
        value: slots.to_string(),
        why: slot_why,
        evidence: slot_ev,
        apply: match engine {
            EngineKind::Ollama => Some(format!("OLLAMA_NUM_PARALLEL={slots}")),
            EngineKind::Strata => Some("one slot is Strata's default run config".into()),
            _ => None,
        },
    });
    if strata_forced {
        warnings.push(format!(
            "{wanted_agents} agents on Strata will take turns: it serves one request at a time well. For concurrent agents use LM Studio or llama.cpp with {wanted_agents} slots."
        ));
    }

    // 2. Context target, capped at the trained context.
    let trained = input.model_facts.as_ref().and_then(|f| f.info.context_length);
    let mut target = input.context.filter(|c| *c >= 512).unwrap_or_else(|| goal.target_context());
    if let Some(t) = trained.filter(|t| *t > 0 && *t < target) {
        warnings.push(format!("The model was trained for {} tokens; context per slot capped there.", ctx_text(t)));
        target = t;
    }
    let min_ctx = goal.min_context().min(target);

    // 3. Search: largest context (down to the goal's minimum), cheapest-loss cache, that fits.
    let mut chosen: Option<(u64, String, FitEstimate)> = None;
    let mut offload: Option<(u64, String, FitEstimate)> = None;
    if let Some(facts) = &input.model_facts {
        let mut ctx = target;
        'search: loop {
            for kv in kv_choices(engine) {
                if let Some(est) = estimate_for(facts, budget, ctx, slots, kv) {
                    if fits(&est, budget) {
                        chosen = Some((ctx, kv.to_string(), est));
                        break 'search;
                    }
                }
            }
            let next = ctx / 2;
            if next < min_ctx || next < 512 {
                break;
            }
            ctx = next;
        }
        if chosen.is_none() {
            // Does not fit at the minimum context: keep the target context and offload weights.
            let kv = kv_choices(engine).last().copied().unwrap_or("f16");
            if let Some(est) = estimate_for(facts, budget, target, slots, kv) {
                offload = Some((target, kv.to_string(), est));
            }
        }
    }
    let (ctx, kv, est) = match (&chosen, &offload) {
        (Some(c), _) => (c.0, c.1.clone(), Some(c.2.clone())),
        (None, Some(o)) => (o.0, o.1.clone(), Some(o.2.clone())),
        (None, None) => {
            // No header: a rule-of-thumb cache type from the total context.
            let kv = if engine != EngineKind::Strata && (target * slots as u64) >= 65_536 { "q8_0" } else { "f16" };
            (target, kv.to_string(), None)
        }
    };
    if ctx < target {
        warnings.push(format!(
            "Context per slot reduced from {} to {} so {} slot{} fit in VRAM.",
            ctx_text(target),
            ctx_text(ctx),
            slots,
            if slots == 1 { "" } else { "s" }
        ));
    }

    let ctx_ev = match goal {
        Goal::Extraction => Evidence::Measured,
        _ => Evidence::RuleOfThumb,
    };
    let ctx_why = match goal {
        Goal::Subagents => "Each agent's history grows every turn; below about 16K the multi-agent test starts timing out. The engine divides its total context among the slots.",
        Goal::CodingAgent => "Claude Code sends a long system prompt with many tools; LM Studio's guide asks for more than 25K and Ollama's for 64K or more.",
        Goal::Extraction => "16K lost the longest documents and was slower through retries on a real job; 32K did not. Measured on the author's RTX 5090 PC, 2026-11-28, n=1 job of 20 pages.",
        Goal::LongDocuments => "One slot with as much context as fits: the KV cache grows with every token.",
        Goal::Chat => "32K keeps a long conversation without spending memory on slots nobody uses.",
    };
    advice.push(Advice {
        id: "context".into(),
        label: "Context per slot".into(),
        value: format!("{} ({} total)", ctx_text(ctx), ctx_text(ctx * slots as u64)),
        why: ctx_why.into(),
        evidence: ctx_ev,
        apply: match engine {
            EngineKind::Ollama => Some(format!("OLLAMA_CONTEXT_LENGTH={ctx} (Ollama multiplies it by OLLAMA_NUM_PARALLEL)")),
            EngineKind::Strata => Some("pick a Strata run config made for this context".into()),
            _ => None,
        },
    });

    // 4. KV cache.
    let kv_quant = kv != "f16";
    let kv_per_slot = est.as_ref().map(|e| e.kv_cache_bytes / slots.max(1) as u64);
    advice.push(Advice {
        id: "kv_cache".into(),
        label: "KV cache type".into(),
        value: kv.clone(),
        why: match (kv_quant, &est) {
            (true, Some(e)) => format!(
                "q8_0 stores the cache at about half the memory of f16 ({} in all, {} per slot) with a quality loss that is hard to measure.",
                gib(e.kv_cache_bytes),
                gib(e.kv_cache_bytes / slots.max(1) as u64)
            ),
            (true, None) => "The total context is large; q8_0 halves the cache memory with a quality loss that is hard to measure.".into(),
            (false, Some(e)) => format!("f16 fits ({} of cache), so there is no reason to trade precision.", gib(e.kv_cache_bytes)),
            (false, None) => "f16, the engine default.".into(),
        },
        evidence: if est.is_some() { Evidence::Estimate } else if kv_quant { Evidence::RuleOfThumb } else { Evidence::EngineDefault },
        apply: match engine {
            EngineKind::LmStudio if kv_quant => Some("LM Studio load settings: K Cache and V Cache Quantization Type = Q8_0 (needs Flash Attention)".into()),
            EngineKind::Ollama if kv_quant => Some("OLLAMA_KV_CACHE_TYPE=q8_0 (needs OLLAMA_FLASH_ATTENTION=1)".into()),
            EngineKind::Strata => Some("set by the Strata run config".into()),
            _ => None,
        },
    });
    if kv_quant {
        tradeoffs.push(TradeOff {
            title: "q8_0 cache against f16".into(),
            text: "Half the cache memory, so more slots or more context fit. The quality cost is small for q8_0; q4_0 saves more and costs more, which is why it is not suggested.".into(),
            evidence: Evidence::RuleOfThumb,
        });
    }

    // 5. Flash attention.
    let fa = match engine {
        EngineKind::LlamaCpp => Some(true),
        _ => None,
    };
    if engine != EngineKind::Strata {
        advice.push(Advice {
            id: "flash_attention".into(),
            label: "Flash attention".into(),
            value: "on".into(),
            why: format!(
                "Less memory for attention at long context, usually as fast or faster on current GPUs.{}",
                if kv_quant { " A quantized V cache needs it." } else { "" }
            ),
            evidence: Evidence::RuleOfThumb,
            apply: match engine {
                EngineKind::LmStudio => Some("LM Studio load settings: Flash Attention on".into()),
                EngineKind::Ollama => Some("OLLAMA_FLASH_ATTENTION=1".into()),
                _ => None,
            },
        });
    }

    // 6. GPU offload.
    let mut gpu_layers = GpuLayers::Max;
    let mut moe_offloaded = false;
    if let (Some((_, _, e)), Some(facts)) = (&offload, &input.model_facts) {
        let blocks = facts.info.block_count.unwrap_or(1).max(1);
        let target_vram = (budget.vram_bytes as f64 * VRAM_TARGET - OFFLOAD_RESERVE).max(0.0);
        let overflow = (e.total_bytes as f64 - target_vram).max(0.0);
        if is_moe(&facts.info) && engine == EngineKind::LlamaCpp {
            let per_layer = facts.weights_bytes as f64 * MOE_EXPERT_SHARE / blocks as f64;
            let k = ((overflow / per_layer.max(1.0)).ceil() as u64).clamp(1, blocks);
            cpu_moe = Some(CpuMoe::Layers(k as u32));
            moe_offloaded = true;
            if slots > 1 {
                warnings.push(format!(
                    "With experts in RAM the CPU sets the pace: four agents shared about the throughput of one (17.8 against 15.3 tok/s, turn p95 41 s; Measured on the author's RTX 5090 PC, 2026-11-30, n=8 turns per agent). {slots} slots will mostly queue; a model that fits the GPU serves agents far better."
                ));
            }
            advice.push(Advice {
                id: "offload".into(),
                label: "MoE expert offload".into(),
                value: format!("--n-cpu-moe {k} (of {blocks} layers)"),
                why: format!(
                    "The setup needs about {} more than the GPU holds, with {} left free because the estimate runs short when a model is split. Keeping the experts of {k} layers in system RAM keeps attention and the KV cache on the GPU, which costs far less speed than offloading whole layers. Same thing as -ot \"{}\". Builds with `--fit on` pick a split themselves; on the author's RTX 5090 PC it was within 3% of this rule (Mistral 5 Nano 95B, 2026-12-19, n=2 runs).",
                    gib(overflow as u64),
                    gib(OFFLOAD_RESERVE as u64),
                    expert_override(k, blocks)
                ),
                evidence: Evidence::RuleOfThumb,
                apply: None,
            });
        } else {
            let fixed = e.total_bytes.saturating_sub(facts.weights_bytes) as f64;
            let room = (target_vram - fixed).max(0.0);
            let layers = ((room / facts.weights_bytes.max(1) as f64) * blocks as f64).floor() as u32;
            gpu_layers = GpuLayers::Count(layers.min(blocks as u32));
            advice.push(Advice {
                id: "offload".into(),
                label: "GPU layers".into(),
                value: format!("{layers} of {blocks}"),
                why: format!(
                    "The weights do not all fit next to the cache: about {} must sit in system RAM. Writing speed drops a lot with every layer on the CPU.{}",
                    gib(overflow as u64),
                    if is_moe(&facts.info) { " This is a mixture-of-experts model: llama.cpp can keep only the experts in RAM (--n-cpu-moe), which is much faster than moving whole layers." } else { "" }
                ),
                evidence: Evidence::Estimate,
                apply: match engine {
                    EngineKind::LmStudio => Some(format!("LM Studio load settings: GPU Offload = {layers} layers")),
                    EngineKind::Ollama => Some(format!("num_gpu {layers} in the Modelfile or request options")),
                    _ => None,
                },
            });
        }
        if e.verdict == Verdict::DoesNotFit {
            warnings.push("Even with offload this does not fit in VRAM plus 80% of RAM. Use fewer agents, less context or a smaller quant.".into());
        }
        tradeoffs.push(TradeOff {
            title: "Offload against a smaller setup".into(),
            text: "Offloading keeps the context and slots but writes more slowly. A smaller quant or fewer slots keeps everything on the GPU.".into(),
            evidence: Evidence::RuleOfThumb,
        });
    } else if est.is_some() {
        advice.push(Advice {
            id: "offload".into(),
            label: "GPU layers".into(),
            value: "all".into(),
            why: "Weights, cache and overhead fit in VRAM, so nothing goes to the CPU.".into(),
            evidence: Evidence::Estimate,
            apply: None,
        });
    }

    // 7. Batch sizes (llama-server only).
    if engine == EngineKind::LlamaCpp {
        let headroom = est.as_ref().map(|e| budget.vram_bytes as f64 * VRAM_TARGET - e.total_bytes as f64).unwrap_or(0.0);
        let prompt_heavy = matches!(goal, Goal::Extraction | Goal::LongDocuments);
        if moe_offloaded {
            batch = Some((4096, 4096));
            advice.push(Advice {
                id: "batch".into(),
                label: "Batch sizes".into(),
                value: "-b 4096 -ub 4096".into(),
                why: "With experts in RAM, prompt reading is CPU-bound at the default -ub 512. -b 4096 -ub 4096 read prompts 5.5 times faster (239 to 1,306 tok/s; a 16K prompt waited 11 s instead of 61 s). Measured on the author's RTX 5090 PC, 2026-11-30, n=2 runs of a 16K prompt each way.".into(),
                evidence: Evidence::Measured,
                apply: None,
            });
        } else if prompt_heavy && headroom >= 1.5 * GIB as f64 {
            batch = Some((4096, 1024));
            advice.push(Advice {
                id: "batch".into(),
                label: "Batch sizes".into(),
                value: "-b 4096 -ub 1024".into(),
                why: "Larger batches read long prompts faster; they need a bigger compute buffer, and there is room for it.".into(),
                evidence: Evidence::RuleOfThumb,
                apply: None,
            });
        } else {
            advice.push(Advice {
                id: "batch".into(),
                label: "Batch sizes".into(),
                value: "-b 2048 -ub 512 (default)".into(),
                why: if prompt_heavy {
                    "Larger batches would read prompts faster, but there is too little VRAM left for the bigger buffer.".into()
                } else {
                    "Agent and chat turns are short; the defaults are fine.".into()
                },
                evidence: Evidence::EngineDefault,
                apply: None,
            });
        }
    }

    // 8. Speculative decoding / MTP.
    let mtp = input.model_facts.as_ref().is_some_and(|f| has_mtp(&f.info));
    let single_stream = slots <= 2;
    let draft = input.draft_model.as_deref().map(str::trim).filter(|d| !d.is_empty());
    // Part of the model in system RAM: llama.cpp then runs the draft and its checks partly on the
    // CPU, and drafting costs more than it saves.
    let split = moe_offloaded || matches!(gpu_layers, GpuLayers::Count(_));
    if split && engine == EngineKind::LlamaCpp && (mtp || draft.is_some()) {
        warnings.push(SPLIT_DRAFT_WARNING.into());
    }
    let (spec_value, spec_why, spec_ev) = match engine {
        EngineKind::Strata => (
            "MTP drafting from the run config".to_string(),
            "Strata, drafting 2 tokens with MTP, wrote short answers 35% faster than LM Studio on the same file; the gap was gone at 16K prompts. Measured on the author's RTX 5090 PC, 2026-11-28, n=3 runs per engine.".to_string(),
            Evidence::Measured,
        ),
        _ if !single_stream => (
            "off".to_string(),
            format!("With {slots} slots busy the GPU has little idle time left for drafting, and every slot needs draft memory too."),
            Evidence::RuleOfThumb,
        ),
        EngineKind::LlamaCpp if split && (mtp || draft.is_some()) => (
            "off".to_string(),
            format!("{SPLIT_DRAFT_WARNING} Prompt reading also runs on the CPU then, so long prompts wait much longer."),
            Evidence::Measured,
        ),
        EngineKind::LlamaCpp if draft.is_some() => {
            draft_model = draft.map(str::to_string);
            (
                "draft model (-md)".to_string(),
                "One request at a time leaves the GPU idle between tokens; a small draft model of the same family can fill it. The gain depends on how often drafts are accepted, so measure it.".to_string(),
                Evidence::RuleOfThumb,
            )
        }
        _ if mtp => (
            "MTP layers present".to_string(),
            format!(
                "This file carries multi-token-prediction layers. {} Drafting helps single requests most; check it with the benchmark.",
                match engine {
                    EngineKind::LlamaCpp => "Builds that support MTP drafting can use them; check `llama-server --help` for the option in your build.",
                    EngineKind::LmStudio => "Use them where your LM Studio version offers speculative decoding for this file.",
                    _ => "Use them if your engine supports MTP drafting.",
                }
            ),
            Evidence::RuleOfThumb,
        ),
        _ => (
            "off".to_string(),
            "No draft model given and no MTP layers in the file.".to_string(),
            Evidence::EngineDefault,
        ),
    };
    advice.push(Advice { id: "speculative".into(), label: "Speculative decoding".into(), value: spec_value, why: spec_why, evidence: spec_ev, apply: None });

    // 9. Thinking.
    advice.push(Advice {
        id: "thinking".into(),
        label: "Thinking".into(),
        value: "off".into(),
        why: match goal {
            Goal::Extraction => "A 20-page extraction job ran 4.2 times faster with thinking off, at similar accuracy. Measured on the author's RTX 5090 PC, 2026-11-28, n=1 job each way.".into(),
            Goal::Chat => "Off answers sooner: a 20-page extraction job ran 4.2 times faster with it off (Measured on the author's RTX 5090 PC, 2026-11-28, n=1 job each way). Switch it on for hard reasoning questions.".into(),
            _ => "Off: a 20-page extraction job ran 4.2 times faster with it off at similar accuracy (Measured on the author's RTX 5090 PC, 2026-11-28, n=1 job each way; for agents it is a starting point). Switch it on for hard planning steps.".into(),
        },
        evidence: Evidence::Measured,
        apply: match engine {
            EngineKind::LmStudio if matches!(goal, Goal::Subagents | Goal::CodingAgent) => {
                Some("Claude Code cannot switch it per request: turn thinking off in the model's settings in LM Studio".into())
            }
            _ => None,
        },
    });

    // 10. Structured output and temperature.
    let temperature = match goal {
        Goal::Extraction => Some(0.0),
        Goal::Chat => Some(0.7),
        Goal::LongDocuments => Some(0.3),
        _ => None,
    };
    if goal == Goal::Extraction {
        let (v, why, ev) = match engine {
            EngineKind::LmStudio => ("response_format json_schema", "LM Studio enforces JSON schemas by grammar: 3 of 3 answers held the schema on the first try. Measured on the author's RTX 5090 PC, 2026-11-28, n=3.", Evidence::Measured),
            EngineKind::Strata => ("validate and retry", "Strata 0.2.21 does not enforce JSON schemas: 0 of 3 answers held the schema on the first try. Measured on the author's RTX 5090 PC, 2026-11-28, n=3.", Evidence::Measured),
            EngineKind::LlamaCpp => ("response_format json_schema", "llama-server turns a JSON schema into a grammar, as LM Studio does; not measured on the author's PC.", Evidence::RuleOfThumb),
            EngineKind::Ollama => ("format: <schema>", "Ollama constrains output to a schema passed in `format`; not measured on the author's PC.", Evidence::RuleOfThumb),
            EngineKind::Llamafile | EngineKind::LlamaSwap => ("response_format json_schema", "llama-server underneath turns a JSON schema into a grammar; not measured on the author's PC.", Evidence::RuleOfThumb),
            EngineKind::OpenAiCompatible => ("validate and retry", "Unknown server: validate every answer.", Evidence::RuleOfThumb),
            _ => ("validate and retry", "Schema support not measured for this engine: validate every answer.", Evidence::RuleOfThumb),
        };
        advice.push(Advice { id: "structured_output".into(), label: "Structured output".into(), value: v.into(), why: why.into(), evidence: ev, apply: None });
    }
    if let Some(t) = temperature {
        advice.push(Advice {
            id: "temperature".into(),
            label: "Temperature".into(),
            value: format!("{t}"),
            why: if t == 0.0 { "Repeatable answers for jobs that are checked automatically.".into() } else { "A little variety for conversation.".into() },
            evidence: Evidence::RuleOfThumb,
            apply: None,
        });
    }

    // Trade-offs that hold for every setup.
    if slots > 1 {
        tradeoffs.push(TradeOff {
            title: "More slots against faster turns".into(),
            text: format!(
                "{slots} slots raise total output but every turn takes longer, and the context is split {slots} ways. Watch turn p95 in the multi-agent test: past the point where total tok/s flattens, more agents only wait."
            ),
            evidence: if engine == EngineKind::LmStudio { Evidence::Measured } else { Evidence::RuleOfThumb },
        });
    }
    tradeoffs.push(TradeOff {
        title: "Drive speed".into(),
        text: "A faster drive only shortens loading: the chipset-attached drive loaded in 14.0 s against 11.8 s and wrote at the same speed once loaded. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 or more loads per drive.".into(),
        evidence: Evidence::Measured,
    });
    if input.model_facts.is_none() {
        warnings.push("No GGUF header: pick the model file to estimate memory. Values below are starting points.".into());
    }

    // The profile.
    let port = input
        .base_url
        .as_deref()
        .and_then(|u| u.trim_end_matches('/').rsplit(':').next().and_then(|p| p.trim_end_matches("/v1").parse::<u16>().ok()))
        .unwrap_or_else(|| default_port(engine));
    let profile_model = match (engine, &input.model_path) {
        (EngineKind::LlamaCpp, Some(p)) if !p.trim().is_empty() => p.trim().to_string(),
        _ => input.model.trim().to_string(),
    };
    let profile = Profile {
        name: format!("opt-{}-{}", goal.slug(), engine_slug(engine)),
        engine,
        model: profile_model,
        context: Some(ctx),
        parallel: Some(slots),
        gpu_layers,
        kv_cache: (engine == EngineKind::LlamaCpp && kv_quant).then(|| kv.clone()),
        flash_attention: fa,
        thinking: Thinking::Off,
        port: Some(port),
        temperature,
        cpu_moe: cpu_moe.filter(|_| engine == EngineKind::LlamaCpp),
        batch: batch.filter(|_| engine == EngineKind::LlamaCpp).map(|b| b.0),
        ubatch: batch.filter(|_| engine == EngineKind::LlamaCpp).map(|b| b.1),
        draft_model: draft_model.filter(|_| engine == EngineKind::LlamaCpp),
        ..Profile::default()
    };

    let launch = match engine {
        EngineKind::LlamaCpp => {
            let path = input.model_path.clone().filter(|p| !p.trim().is_empty()).unwrap_or_else(|| "<model.gguf>".into());
            vec![format!("llama-server {}", profile.llama_server_args(&path).join(" "))]
        }
        EngineKind::LmStudio => vec![format!("lms {}", profile.lms_load_args().join(" "))],
        EngineKind::Ollama => {
            let mut v = vec![format!("OLLAMA_NUM_PARALLEL={slots}"), format!("OLLAMA_CONTEXT_LENGTH={ctx}"), "OLLAMA_FLASH_ATTENTION=1".to_string()];
            if kv_quant {
                v.push(format!("OLLAMA_KV_CACHE_TYPE={kv}"));
            }
            v.push("ollama serve".into());
            v
        }
        EngineKind::Strata => vec!["strata serve (with a run config for this model and context)".into()],
        kind if crate::engines::launch::uses_launch_args(kind) => {
            let (exe, placeholder) = match kind {
                EngineKind::KoboldCpp => ("koboldcpp", "<model.gguf>"),
                EngineKind::Llamafile => ("llamafile", "<model.gguf>"),
                EngineKind::MlxLm => ("mlx_lm.server", "<model id or folder>"),
                _ => ("llama-swap", "<config.yaml>"),
            };
            let path = input.model_path.clone().filter(|p| !p.trim().is_empty()).unwrap_or_else(|| placeholder.into());
            crate::engines::launch::launch_args(kind, &profile, &path)
                .map(|a| vec![format!("{exe} {}", a.command_line().join(" "))])
                .unwrap_or_default()
        }
        _ => vec![],
    };

    let verify_n = if strata_forced { wanted_agents } else { slots };
    let mut verify_levels = vec![1, (verify_n / 2).max(1), verify_n];
    verify_levels.sort_unstable();
    verify_levels.dedup();

    let clients = match goal {
        Goal::Subagents | Goal::CodingAgent => {
            let ep = Endpoint {
                engine,
                base_url: input.base_url.clone().filter(|u| !u.trim().is_empty()).unwrap_or_else(|| format!("http://127.0.0.1:{port}")),
                model: client_model_id(input),
                api_key: None,
                context: Some(ctx),
                max_output: None,
                thinking: Thinking::Off,
            };
            let n = if goal == Goal::Subagents { wanted_agents } else { 1 };
            if goal == Goal::Subagents {
                vec![claude_code_subagents(&ep, n), opencode_subagents(&ep, n)]
            } else {
                vec![integrations::render(Tool::ClaudeCode, &ep), integrations::render(Tool::OpenCode, &ep)]
            }
        }
        _ => vec![],
    };

    Recommendation {
        goal,
        engine,
        slots,
        context_per_slot: ctx,
        total_context: ctx * slots as u64,
        kv_cache: kv,
        kv_per_slot_bytes: kv_per_slot,
        fit: est,
        advice,
        tradeoffs,
        warnings,
        launch,
        verify_levels,
        clients,
        profile,
    }
}

fn engine_slug(e: EngineKind) -> &'static str {
    match e {
        EngineKind::Strata => "strata",
        EngineKind::LmStudio => "lmstudio",
        EngineKind::LlamaCpp => "llamacpp",
        EngineKind::Ollama => "ollama",
        EngineKind::OpenAiCompatible => "openai",
        EngineKind::KoboldCpp => "koboldcpp",
        EngineKind::Llamafile => "llamafile",
        EngineKind::LlamaSwap => "llamaswap",
        EngineKind::Vllm => "vllm",
        EngineKind::Sglang => "sglang",
        EngineKind::TabbyApi => "tabbyapi",
        EngineKind::TextGen => "textgen",
        EngineKind::Jan => "jan",
        EngineKind::LocalAi => "localai",
        EngineKind::Gpt4All => "gpt4all",
        EngineKind::Msty => "msty",
        EngineKind::Lemonade => "lemonade",
        EngineKind::MlxLm => "mlxlm",
        EngineKind::Basalt => "basalt",
        EngineKind::MistralRs => "mistralrs",
        EngineKind::DockerModelRunner => "dmr",
        EngineKind::Magnitude => "magnitude",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Qwen3.6 35B A3B as its header describes it: 48 layers, hybrid (every 4th layer keeps a
    /// KV cache), 2 KV heads of 256, 128 experts.
    fn qwen_moe() -> ModelFacts {
        let mut info = GgufInfo {
            version: 3,
            architecture: Some("qwen35moe".into()),
            block_count: Some(48),
            context_length: Some(262_144),
            embedding_length: Some(2048),
            head_count: Some(16),
            head_count_kv: Some(2),
            key_length: Some(256),
            value_length: Some(256),
            expert_count: Some(256),
            full_attention_interval: Some(4),
            ..Default::default()
        };
        info.metadata.insert("qwen35moe.nextn_predict_layers".into(), "1".into());
        ModelFacts { info, weights_bytes: 22_850_000_000 }
    }

    /// A plain dense 8B: 32 layers, 8 KV heads of 128, all layers keep a cache.
    fn dense8b() -> ModelFacts {
        ModelFacts {
            info: GgufInfo {
                version: 3,
                architecture: Some("llama".into()),
                block_count: Some(32),
                context_length: Some(131_072),
                embedding_length: Some(4096),
                head_count: Some(32),
                head_count_kv: Some(8),
                key_length: Some(128),
                value_length: Some(128),
                ..Default::default()
            },
            weights_bytes: 4_900_000_000,
        }
    }

    fn budget(vram_gb: u64, ram_gb: u64) -> MemoryBudget {
        MemoryBudget { vram_bytes: vram_gb * GIB, ram_bytes: ram_gb * GIB, unified: false, gpu_share: 1.0 }
    }

    fn input(goal: Goal, engine: EngineKind, facts: Option<ModelFacts>, vram: u64) -> OptimizeInput {
        OptimizeInput {
            goal,
            engine,
            model: "qwen3.6-35b-a3b".into(),
            model_path: Some("C:/models/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf".into()),
            agents: None,
            context: None,
            budget: budget(vram, 128),
            model_facts: facts,
            draft_model: None,
            base_url: None,
        }
    }

    fn adv<'a>(r: &'a Recommendation, id: &str) -> &'a Advice {
        r.advice.iter().find(|a| a.id == id).unwrap_or_else(|| panic!("no advice {id}"))
    }

    #[test]
    fn subagents_on_lmstudio_get_one_slot_per_agent_and_fit_a_5090() {
        let mut i = input(Goal::Subagents, EngineKind::LmStudio, Some(qwen_moe()), 32);
        i.agents = Some(4);
        let r = recommend(&i);
        assert_eq!(r.slots, 4);
        assert_eq!(r.profile.parallel, Some(4));
        assert_eq!(r.context_per_slot, 32_768);
        assert_eq!(r.total_context, 131_072);
        assert_eq!(r.profile.total_context(), Some(131_072));
        assert_eq!(adv(&r, "slots").evidence, Evidence::Measured);
        assert_eq!(r.fit.as_ref().unwrap().verdict, Verdict::FitsVram);
        assert_eq!(r.kv_cache, "f16");
        assert_eq!(r.kv_per_slot_bytes.unwrap() * 4, r.fit.as_ref().unwrap().kv_cache_bytes);
        assert_eq!(r.verify_levels, vec![1, 2, 4]);
        assert_eq!(r.profile.thinking, Thinking::Off);
        assert_eq!(r.profile.port, Some(1234));
        assert!(r.profile.validate().is_empty());
        assert!(r.launch[0].starts_with("lms load qwen3.6-35b-a3b --context-length 131072 --parallel 4"));
        assert_eq!(r.clients.len(), 2);
        assert!(r.warnings.is_empty(), "{:?}", r.warnings);
    }

    #[test]
    fn subagent_clients_share_one_endpoint_and_never_carry_the_path() {
        let mut i = input(Goal::Subagents, EngineKind::LlamaCpp, Some(qwen_moe()), 32);
        i.agents = Some(3);
        i.model = "C:/Users/me/models/Qwen3.6-UD-Q4_K_XL.gguf".into();
        let r = recommend(&i);
        let cc = &r.clients[0];
        assert_eq!(cc.tool, Tool::ClaudeCode);
        let agents: Vec<_> = cc.files.iter().filter(|f| f.path_hint.starts_with(".claude/agents/")).collect();
        assert_eq!(agents.len(), 3);
        assert!(agents[0].content.contains("model: inherit"));
        assert!(cc.env.iter().any(|e| e.name == "ANTHROPIC_BASE_URL" && e.value == "http://127.0.0.1:8080"));
        assert!(cc.env.iter().any(|e| e.name == "ANTHROPIC_MODEL" && e.value == "Qwen3.6-UD-Q4_K_XL"));
        let oc = &r.clients[1];
        let cfg: Value = serde_json::from_str(&oc.files[0].content).unwrap();
        let ag = cfg["agent"].as_object().unwrap();
        assert_eq!(ag.len(), 3);
        assert_eq!(ag["reviewer"]["mode"], "subagent");
        assert_eq!(ag["reviewer"]["model"], cfg["model"]);
        for c in &r.clients {
            for f in &c.files {
                assert!(!f.content.contains("C:/Users"), "{}", f.content);
            }
        }
    }

    #[test]
    fn strata_keeps_one_slot_and_says_why() {
        let mut i = input(Goal::Subagents, EngineKind::Strata, Some(qwen_moe()), 32);
        i.agents = Some(4);
        let r = recommend(&i);
        assert_eq!(r.slots, 1);
        assert_eq!(adv(&r, "slots").evidence, Evidence::Measured);
        assert!(r.warnings.iter().any(|w| w.contains("take turns")));
        // The benchmark still checks four agents, to show the queue.
        assert_eq!(r.verify_levels, vec![1, 2, 4]);
        assert_eq!(adv(&r, "speculative").evidence, Evidence::Measured);
        // Strata's clients carry four subagents (they queue).
        let n = r.clients[0].files.iter().filter(|f| f.path_hint.starts_with(".claude/agents/")).count();
        assert_eq!(n, 4);
    }

    #[test]
    fn many_agents_on_a_small_gpu_quantize_the_cache_then_shrink_context() {
        // 8B dense at 32K x 8 slots: f16 cache = 32 GiB, q8_0 = 17 GiB, neither fits 20 GiB with
        // the weights, so context halves to 16K, where q8_0 (8.5 GiB) fits.
        let mut i = input(Goal::Subagents, EngineKind::LlamaCpp, Some(dense8b()), 20);
        i.agents = Some(8);
        let r = recommend(&i);
        assert_eq!(r.slots, 8);
        assert_eq!(r.context_per_slot, 16_384);
        assert!(r.warnings.iter().any(|w| w.contains("reduced from 32K to 16K")));
        assert_eq!(r.fit.as_ref().unwrap().verdict, Verdict::FitsVram);
        assert_eq!(r.profile.flash_attention, Some(true));
        assert_eq!(adv(&r, "speculative").value, "off");
        let est = r.fit.unwrap();
        assert!(est.total_bytes as f64 <= 20.0 * GIB as f64 * VRAM_TARGET);
        assert_eq!(r.kv_cache, "q8_0");
    }

    #[test]
    fn q8_cache_chosen_before_shrinking() {
        // 8B dense, 4 slots x 32K: f16 cache 16 GiB + 4.9 GB + 1 GiB > 0.95 x 20 GiB, q8_0 fits.
        let mut i = input(Goal::Subagents, EngineKind::LlamaCpp, Some(dense8b()), 20);
        i.agents = Some(4);
        let r = recommend(&i);
        assert_eq!(r.context_per_slot, 32_768);
        assert_eq!(r.kv_cache, "q8_0");
        assert_eq!(r.profile.kv_cache.as_deref(), Some("q8_0"));
        assert!(r.profile.llama_server_args("m.gguf").windows(2).any(|w| w == ["-ctk", "q8_0"]));
        assert!(r.tradeoffs.iter().any(|t| t.title.contains("q8_0")));
    }

    #[test]
    fn moe_that_does_not_fit_offloads_experts_on_llamacpp() {
        let i = input(Goal::CodingAgent, EngineKind::LlamaCpp, Some(qwen_moe()), 16);
        let r = recommend(&i);
        let k = match r.profile.cpu_moe { Some(CpuMoe::Layers(k)) => k as i64, other => panic!("n-cpu-moe: {other:?}") };
        assert!(k >= 1 && k <= 48, "{k}");
        assert_eq!(r.profile.gpu_layers, GpuLayers::Max);
        assert!(adv(&r, "offload").why.contains("-ot"));
        assert!(r.launch[0].contains("--n-cpu-moe"));
        assert_eq!(r.context_per_slot, 65_536);
        assert_eq!(adv(&r, "batch").value, "-b 4096 -ub 4096");
        assert_eq!(adv(&r, "batch").evidence, Evidence::Measured);
        assert!(r.launch[0].contains("--ubatch-size 4096"));
        // Several agents on an offloaded MoE: warned, with the measurement.
        let mut i = input(Goal::Subagents, EngineKind::LlamaCpp, Some(qwen_moe()), 16);
        i.agents = Some(4);
        let r = recommend(&i);
        assert!(r.warnings.iter().any(|w| w.contains("17.8 against 15.3")));
        assert_eq!(adv(&r, "slots").evidence, Evidence::Measured);
        assert_eq!(r.context_per_slot, 32_768);
    }

    #[test]
    fn split_model_keeps_vram_free_and_drafting_off() {
        // qwen_moe carries MTP layers; on 16 GiB its experts go partly to RAM.
        let i = input(Goal::CodingAgent, EngineKind::LlamaCpp, Some(qwen_moe()), 16);
        let r = recommend(&i);
        let k = match r.profile.cpu_moe { Some(CpuMoe::Layers(k)) => k, other => panic!("n-cpu-moe: {other:?}") };
        // Planning for the full 95% would move fewer expert layers to RAM.
        let facts = qwen_moe();
        let blocks = facts.info.block_count.unwrap() as f64;
        let per_layer = facts.weights_bytes as f64 * MOE_EXPERT_SHARE / blocks;
        let est = r.fit.clone().unwrap();
        let without_reserve = ((est.total_bytes as f64 - 16.0 * GIB as f64 * VRAM_TARGET).max(0.0) / per_layer).ceil() as u32;
        assert!(k > without_reserve, "{k} vs {without_reserve}");
        assert!(adv(&r, "offload").why.contains("left free"));
        let spec = adv(&r, "speculative");
        assert_eq!(spec.value, "off");
        assert_eq!(spec.evidence, Evidence::Measured);
        assert!(r.warnings.iter().any(|w| w.contains("2.5 times slower")));
        // A draft model is not kept either.
        let mut d = input(Goal::CodingAgent, EngineKind::LlamaCpp, Some(qwen_moe()), 16);
        d.draft_model = Some("small.gguf".into());
        let r = recommend(&d);
        assert_eq!(r.profile.draft_model, None);
        assert_eq!(adv(&r, "speculative").value, "off");
        // When it all fits, MTP is still offered.
        let fits = recommend(&input(Goal::CodingAgent, EngineKind::LlamaCpp, Some(qwen_moe()), 48));
        assert_eq!(adv(&fits, "speculative").value, "MTP layers present");
        assert!(!fits.warnings.iter().any(|w| w.contains("2.5 times slower")));
    }

    #[test]
    fn dense_that_does_not_fit_gets_a_layer_count() {
        let mut facts = dense8b();
        facts.weights_bytes = 40 * GIB;
        let i = input(Goal::Chat, EngineKind::LmStudio, Some(facts), 24);
        let r = recommend(&i);
        match r.profile.gpu_layers {
            GpuLayers::Count(n) => assert!(n > 10 && n < 32, "{n}"),
            other => panic!("{other:?}"),
        }
        assert!(adv(&r, "offload").apply.as_deref().unwrap().contains("GPU Offload"));
    }

    #[test]
    fn context_is_capped_at_the_trained_length() {
        let mut facts = dense8b();
        facts.info.context_length = Some(8192);
        let r = recommend(&input(Goal::LongDocuments, EngineKind::LlamaCpp, Some(facts), 24));
        assert_eq!(r.context_per_slot, 8192);
        assert!(r.warnings.iter().any(|w| w.contains("trained for 8K")));
    }

    #[test]
    fn extraction_advice_is_measured_where_it_was_measured() {
        let r = recommend(&input(Goal::Extraction, EngineKind::LmStudio, Some(qwen_moe()), 32));
        assert_eq!(r.slots, 4);
        assert_eq!(adv(&r, "structured_output").evidence, Evidence::Measured);
        assert_eq!(adv(&r, "thinking").evidence, Evidence::Measured);
        assert_eq!(adv(&r, "context").evidence, Evidence::Measured);
        assert_eq!(r.profile.temperature, Some(0.0));
        assert!(r.clients.is_empty());
        let l = recommend(&input(Goal::Extraction, EngineKind::LlamaCpp, Some(qwen_moe()), 32));
        assert_eq!(adv(&l, "structured_output").evidence, Evidence::RuleOfThumb);
        assert_eq!(adv(&l, "batch").value, "-b 4096 -ub 1024");
        assert_eq!(l.profile.ubatch, Some(1024));
    }

    #[test]
    fn speculative_follows_slots_and_file() {
        // One slot, MTP layers in the file.
        let r = recommend(&input(Goal::CodingAgent, EngineKind::LmStudio, Some(qwen_moe()), 32));
        assert_eq!(adv(&r, "speculative").value, "MTP layers present");
        // Draft model on llama.cpp.
        let mut i = input(Goal::Chat, EngineKind::LlamaCpp, Some(dense8b()), 24);
        i.draft_model = Some("D:/m/draft-0.6b.gguf".into());
        let r = recommend(&i);
        assert_eq!(r.profile.draft_model.as_deref(), Some("D:/m/draft-0.6b.gguf"));
        assert!(r.profile.llama_server_args("m.gguf").windows(2).any(|w| w == ["--spec-draft-model", "D:/m/draft-0.6b.gguf"]), "current llama.cpp spelling");
        // Nothing to draft with.
        let r = recommend(&input(Goal::Chat, EngineKind::LlamaCpp, Some(dense8b()), 24));
        assert_eq!(adv(&r, "speculative").evidence, Evidence::EngineDefault);
    }

    #[test]
    fn without_a_header_it_still_recommends_and_says_so() {
        let mut i = input(Goal::Subagents, EngineKind::Ollama, None, 24);
        i.agents = Some(4);
        let r = recommend(&i);
        assert!(r.fit.is_none());
        assert_eq!(r.kv_cache, "q8_0");
        assert!(r.launch.contains(&"OLLAMA_NUM_PARALLEL=4".to_string()));
        assert!(r.launch.contains(&"OLLAMA_KV_CACHE_TYPE=q8_0".to_string()));
        assert!(r.warnings.iter().any(|w| w.contains("No GGUF header")));
        assert_eq!(adv(&r, "kv_cache").evidence, Evidence::RuleOfThumb);
    }

    #[test]
    fn base_url_sets_the_port() {
        let mut i = input(Goal::CodingAgent, EngineKind::LmStudio, None, 24);
        i.base_url = Some("http://127.0.0.1:1235/v1".into());
        let r = recommend(&i);
        assert_eq!(r.profile.port, Some(1235));
        assert!(r.clients[0].env.iter().any(|e| e.name == "ANTHROPIC_BASE_URL" && e.value == "http://127.0.0.1:1235"));
    }

    #[test]
    fn mtp_and_moe_detection() {
        assert!(has_mtp(&qwen_moe().info));
        assert!(!has_mtp(&dense8b().info));
        assert!(is_moe(&qwen_moe().info));
        assert_eq!(expert_override(3, 48), r"blk\.(0|1|2)\.ffn_.*_exps\.=CPU");
        assert_eq!(expert_override(48, 48), r"\.ffn_.*_exps\.=CPU");
    }

    #[test]
    fn every_goal_gives_a_valid_profile_on_every_engine() {
        for g in ALL_GOALS {
            for e in [EngineKind::LmStudio, EngineKind::LlamaCpp, EngineKind::Ollama, EngineKind::Strata] {
                let r = recommend(&input(g, e, Some(qwen_moe()), 32));
                assert!(r.profile.validate().is_empty(), "{g:?} {e:?}: {:?}", r.profile.validate());
                for a in &r.advice {
                    assert!(!a.why.contains('\u{2014}'), "em dash in {}", a.id);
                }
            }
        }
    }
}

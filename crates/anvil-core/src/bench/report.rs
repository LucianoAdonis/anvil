//! Human-readable reports for benchmark results.

use serde::{Deserialize, Serialize};

use super::{BenchResult, Validity};
use crate::engines::EngineKind;

fn f1(x: f64) -> String {
    format!("{x:.1}")
}

/// "52.1 ± 1.2": the median with the standard deviation across runs (just the median for one run).
pub fn spread(st: &super::metrics::Stats) -> String {
    if st.n >= 2 {
        format!("{:.1} ± {:.1}", st.median, st.stdev)
    } else {
        f1(st.median)
    }
}

/// One setting of a result for the report: its value and where it came from.
pub fn setting_lines(r: &BenchResult) -> Vec<(String, String, String)> {
    use super::snapshot::{label, Provenance, SETTINGS};
    let Some(e) = &r.engine_state else { return Vec::new() };
    if e.provenance.is_empty() {
        return Vec::new();
    }
    let observed = r.thinking_observed.as_ref().map(|o| o.state.clone());
    SETTINGS
        .iter()
        .map(|k| {
            let p = e.provenance_of(k).unwrap_or(Provenance::Unknown);
            let (engine, assumed) = match *k {
                "model" => (e.model.clone(), e.assumed.model.clone()),
                "quant" => (e.quant.clone(), e.assumed.quant.clone()),
                "context" => (e.context.map(|c| c.to_string()), e.assumed.context.map(|c| c.to_string())),
                "slots" => (e.parallel.map(|c| c.to_string()), e.assumed.parallel.map(|c| c.to_string())),
                "kv_type" => (e.kv_type.clone(), e.assumed.kv_type.clone()),
                "flash_attention" => (e.flash_attention.map(|b| if b { "on".into() } else { "off".into() }), e.assumed.flash_attention.map(|b| if b { "on".into() } else { "off".into() })),
                _ => (observed.clone(), e.assumed.thinking.clone()),
            };
            let (value, source) = match p {
                Provenance::Engine => (engine.unwrap_or_default(), if *k == "thinking" { "seen in the responses".to_string() } else { format!("engine ({})", e.source) }),
                Provenance::Profile => (assumed.unwrap_or_default(), "profile, assumed, not verified".to_string()),
                Provenance::Unknown => ("unknown".to_string(), "not reported".to_string()),
            };
            (label(k).to_string(), value, source)
        })
        .collect()
}

/// A Markdown report: header facts, one table row per scenario, then validity notes.
pub fn to_markdown(r: &BenchResult) -> String {
    let mut s = String::new();
    s.push_str(&format!("# Anvil benchmark: {}\n\n", r.model));
    s.push_str(&format!("- Engine: {}{}\n", r.engine.display_name(), r.engine_version.as_ref().map(|v| format!(" {v}")).unwrap_or_default()));
    s.push_str(&format!("- Suite: {}\n", r.suite));
    s.push_str(&format!("- Thinking: requested {}, observed {}\n", r.thinking, observed_label(r)));
    if r.thinking_forced {
        s.push_str("- **Thinking forced by engine**: the request asked for no thinking and the model thought anyway\n");
    }
    if let Some(p) = &r.profile {
        let shown = |v: Option<u64>| v.map(|n| n.to_string()).unwrap_or_else(|| "auto".into());
        s.push_str(&format!("- Profile: {} (context {} x {} slots)\n", p.name, shown(p.context), shown(p.parallel.map(u64::from))));
    }
    if r.settings_not_verified {
        s.push_str(&format!(
            "- **Settings not verified**: the engine does not run what the profile says ({})\n",
            r.settings_mismatch.iter().map(|m| m.text()).collect::<Vec<_>>().join("; ")
        ));
    }
    if let Some(e) = &r.engine_state {
        if e.provenance.is_empty() {
            // Recorded before 0.5.1: values may have come from the profile.
            let mut parts = Vec::new();
            if let Some(q) = &e.quant { parts.push(format!("quant {q}")); }
            if let Some(c) = e.context { parts.push(format!("context {c}")); }
            if let Some(k) = &e.kv_type { parts.push(format!("KV {k}")); }
            if let Some(p) = e.parallel { parts.push(format!("{p} slots")); }
            if !parts.is_empty() {
                s.push_str(&format!("- Loaded as: {} (from {}; source of each value not recorded)\n", parts.join(", "), e.source));
            }
        }
    }
    if let Some(h) = &r.hardware {
        s.push_str(&format!("- Machine: {}, {} GiB RAM, {} ({} GiB VRAM), {}\n", h.cpu, h.ram_gb, h.gpus.join(" + "), h.vram_gb, h.os));
    }
    if let Some(p) = r.gpu.as_ref().and_then(|g| g.power.as_ref()) {
        let coverage = if p.partial { ", gaps excluded" } else { "" };
        s.push_str(&format!(
            "- Local GPU (one device, all workloads): {:.1} W mean, estimated {:.3} Wh over {:.1} s sampled{coverage}. Excludes CPU and other components.\n",
            p.mean_w, p.energy_wh, p.seconds
        ));
    }
    s.push_str(&format!("- Date: {}\n", r.created_at));
    let verdict = match r.validity {
        Validity::Valid => "valid",
        Validity::Noisy => "noisy",
        Validity::Invalid => "invalid",
    };
    s.push_str(&format!("- Verdict: **{verdict}**\n\n"));
    let settings = setting_lines(r);
    if !settings.is_empty() {
        s.push_str("| Setting | Value | Source |\n|---|---|---|\n");
        for (k, v, src) in &settings {
            s.push_str(&format!("| {k} | {v} | {src} |\n"));
        }
        s.push('\n');
    }
    // Quality, tool and code checks have no speed scenarios: no empty table.
    if !r.scenarios.is_empty() {
        s.push_str("| Scenario | Parallel | Prompt tok | Output tok | Runs | TTFT s (median) | Prefill tok/s | Decode tok/s (median ± sd) | Total tok/s | Errors |\n");
        s.push_str("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n");
    }
    for sc in &r.scenarios {
        let prompt = if sc.prompt_tokens.n > 0 { format!("{:.0}", sc.prompt_tokens.median) } else { sc.prompt_tokens_target.to_string() };
        let output = if sc.output_tokens.n > 0 { format!("{:.0} of {}", sc.output_tokens.median, sc.max_tokens) } else { format!("up to {}", sc.max_tokens) };
        let total = if sc.round_tps.n >= 2 { format!("{} ± {:.1}", f1(sc.aggregate_tps), sc.round_tps.stdev) } else { f1(sc.aggregate_tps) };
        s.push_str(&format!(
            "| {}{} | {} | {} | {} | {} | {:.2} | {} | {} | {} | {} |\n",
            sc.id,
            if sc.ended_early > 0 { " (ended early)" } else { "" },
            sc.concurrency,
            prompt,
            output,
            sc.requests.len(),
            sc.ttft_s.median,
            spread(&sc.prefill_tps),
            spread(&sc.decode_tps),
            total,
            sc.errors.len()
        ));
    }
    if let Some(t) = &r.tool_check {
        s.push_str(&format!("\n## Tool check: {}\n\n| Tools sent | Passed | Tool tokens per step | Bad calls | Calls as text | Per task |\n|---|---|---|---|---|---|\n", t.verdict));
        for m in &t.modes {
            s.push_str(&format!("| {} | {} of {} | {} | {} | {} | {:.1} s |\n", m.mode, m.passed, m.total, m.tool_tokens, m.invalid_calls, m.text_tool_calls, m.mean_seconds));
        }
        for i in t.items.iter().filter(|i| !i.passed) {
            s.push_str(&format!("\n- missed {} ({}): {}", i.task, i.mode, i.problem.clone().unwrap_or_default()));
        }
        s.push('\n');
    }
    if let Some(c) = &r.code_check {
        s.push_str(&format!("\n## Code check: solved {} of {}\n\n", c.solved, c.tasks));
        s.push_str(&format!("{:.0} s per task (middle value), {} tool calls, {} failed", c.median_seconds, c.tool_calls, c.failed_calls));
        if let Some(wh) = c.gpu_wh_per_solved {
            s.push_str(&format!(", {wh:.2} Wh per solved {} (GPU only)", if c.passes > 1 { "attempt" } else { "task" }));
        }
        s.push_str(&format!(", {:.0} s in all", c.total_s));
        if let Some(usd) = c.cost_usd {
            s.push_str(&format!(", about ${usd:.2}"));
        }
        if c.passes > 1 {
            s.push_str(&format!(". A task counts when all {} passes solved it; {} were solved only sometimes", c.passes, c.sometimes));
        }
        s.push_str(".\n\n| Task | Pass | Solved | Hidden tests | Steps | Time |\n|---|---:|---|---:|---:|---:|\n");
        for i in &c.items {
            s.push_str(&format!("| {} | {} | {} | {} of {} | {} | {:.0} s |\n", i.title, i.pass, if i.solved { "yes" } else { "no" }, i.hidden_passed, i.hidden_total, i.steps, i.seconds));
        }
        for i in c.items.iter().filter(|i| !i.solved) {
            s.push_str(&format!("\n- not solved, {} (pass {}): {}", i.title, i.pass, i.problem.clone().unwrap_or_default().replace('\n', " ")));
        }
        s.push('\n');
    }
    if !r.validity_notes.is_empty() {
        s.push_str("\n## Notes\n\n");
        for n in &r.validity_notes {
            s.push_str(&format!("- {n}\n"));
        }
    }
    s.push_str("\nPrefill is measured from the client (prompt tokens over time to first token), so it includes queueing and network time. Prompt and output tokens are medians per request, as the server counted them.\n");
    s
}

/// "off", "on (3 of 3 requests)", "mixed (1 of 4 requests)" or "unknown".
pub fn observed_label(r: &BenchResult) -> String {
    match &r.thinking_observed {
        Some(o) if o.state == "off" => "off".into(),
        Some(o) => format!("{} ({} of {} requests)", o.state, o.thinking_requests, o.requests),
        None => "unknown".into(),
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct CompareRow {
    pub scenario: String,
    pub concurrency: u32,
    pub a_decode: f64,
    pub b_decode: f64,
    /// B against A, percent; None when A is zero.
    pub change_pct: Option<f64>,
    pub a_ttft: f64,
    pub b_ttft: f64,
    pub a_aggregate: f64,
    pub b_aggregate: f64,
    /// A fixed-length scenario ended early on either side: lengths differ, so no change is given.
    #[serde(default)]
    pub ended_early: bool,
    /// The number the scenario is read for ("decode speed", "prefill speed", "total
    /// throughput"; see `runner::primary`), its medians, and whether the change between them is
    /// within the runs' own spread (then `change_pct` is None).
    #[serde(default)]
    pub metric: String,
    #[serde(default)]
    pub a_primary: f64,
    #[serde(default)]
    pub b_primary: f64,
    #[serde(default)]
    pub within_noise: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Comparison {
    pub a: String,
    pub b: String,
    /// False when the pair must not be read as an engine comparison at all.
    pub comparable: bool,
    /// Why it was refused.
    pub refused: Vec<String>,
    /// Differences to keep in mind when it is compared.
    pub warnings: Vec<String>,
    pub rows: Vec<CompareRow>,
    /// Descriptive outcomes for complete checks of the same version and task set.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub checks: Vec<super::evidence::CheckRow>,
    /// A local, previewable report without identifiers, free text or raw responses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private_markdown: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<super::repeat::Review>,
    /// Quality accuracy and time, when both are quality runs.
    #[serde(default)]
    pub quality: Option<QualityCompare>,
    /// Both sides of two Code checks of the same tasks and number of runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<CodeCompare>,
    /// Multi-agent levels present in both.
    #[serde(default)]
    pub agents: Vec<AgentCompareRow>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct QualityCompare {
    pub a_accuracy: f64,
    pub b_accuracy: f64,
    /// The two 95% intervals overlap: the accuracy difference is within sampling noise.
    #[serde(default)]
    pub within_noise: bool,
    pub a_total_s: f64,
    pub b_total_s: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct CodeCompare {
    pub a: CodeSide,
    pub b: CodeSide,
}

/// What a Code check took on one side.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct CodeSide {
    /// Ran on a provider's servers, not on this PC or network.
    pub hosted: bool,
    pub solved: u32,
    pub tasks: u32,
    pub passes: u32,
    pub total_s: f64,
    pub median_seconds: f64,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    /// Estimated from the reported tokens and the prices the user typed.
    pub cost_usd: Option<f64>,
    /// GPU energy of the whole run, where it was measured. The GPU only, not the PC.
    pub gpu_wh: Option<f64>,
}

/// A result from a hosted API: an unnamed OpenAI-style server outside this PC and network.
pub fn is_hosted_result(r: &BenchResult) -> bool {
    r.engine == EngineKind::OpenAiCompatible && r.endpoint.starts_with("remote")
}

/// The same Code check on a local model and on a hosted one. This asks which gets the work done,
/// for what time and cost, so a thinking difference is stated and not refused: a provider decides
/// how much its model thinks. It is never an engine comparison.
fn is_local_vs_hosted(a: &BenchResult, b: &BenchResult) -> bool {
    a.run_type == "code-check" && b.run_type == "code-check" && is_hosted_result(a) != is_hosted_result(b)
}

fn code_side(r: &BenchResult) -> Option<CodeSide> {
    let c = r.code_check.as_ref()?;
    let counted = c.usage.filter(|u| u.unreported == 0);
    Some(CodeSide {
        hosted: is_hosted_result(r),
        solved: c.solved,
        tasks: c.tasks,
        passes: c.passes,
        total_s: c.total_s,
        median_seconds: c.median_seconds,
        input_tokens: counted.map(|u| u.input_tokens),
        output_tokens: counted.map(|u| u.output_tokens),
        cost_usd: c.cost_usd,
        gpu_wh: r.gpu.as_ref().and_then(|g| g.power.as_ref()).filter(|p| !p.partial).map(|p| p.energy_wh),
    })
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct AgentCompareRow {
    pub agents: u32,
    pub a_tps: f64,
    pub b_tps: f64,
    pub a_p95_s: f64,
    pub b_p95_s: f64,
    pub a_wall_s: f64,
    pub b_wall_s: f64,
}

fn change(a: f64, b: f64) -> Option<f64> {
    if a > 0.0 { Some((b / a - 1.0) * 100.0) } else { None }
}

/// Decide whether two results may be compared, and line them up when they may.
///
/// Refused: different requested thinking, different observed thinking (a forced-thinking run
/// against a real thinking-off run is the classic mistake), or different run types. Warned:
/// different models, suites, or both sides forced into thinking.
pub fn compare(a: &BenchResult, b: &BenchResult) -> Comparison {
    compare_pair(a, b, false)
}

/// Apply the same measurement guards inside an explicit trial study. This does
/// not create a repeat link or imply that an unlinked pair was run as a repeat.
pub(super) fn compare_pair(a: &BenchResult, b: &BenchResult, study: bool) -> Comparison {
    let mut c = Comparison { a: a.id.clone(), b: b.id.clone(), ..Default::default() };
    let versus = is_local_vs_hosted(a, b);
    if versus {
        c.warnings.push(format!(
            "a local model against a hosted one: read tasks solved, time and cost, not engine speed. Thinking was {} in A and {} in B",
            observed_label(a),
            observed_label(b)
        ));
    } else if a.thinking != b.thinking {
        c.refused.push(format!(
            "THINKING DIFFERS (requested {} vs {}): this is not an engine comparison. Thinking changes how long a job takes more than the engine does",
            a.thinking, b.thinking
        ));
    } else if [a, b].iter().any(|r| !r.thinking_requested.is_empty() && r.thinking_requested != r.thinking) {
        c.refused.push("THINKING DIFFERS inside a saved result. Repeat both runs with consistent requested thinking.".into());
    }
    let (ea, eb) = (a.effective_thinking(), b.effective_thinking());
    if ea != eb && !versus {
        c.refused.push(format!(
            "THINKING DIFFERS (observed {} vs {}){}: the responses show different thinking, so this is not an engine comparison",
            observed_label(a),
            observed_label(b),
            match (a.thinking_forced, b.thinking_forced) {
                (true, false) => format!("; thinking was forced by the engine in {}", a.id),
                (false, true) => format!("; thinking was forced by the engine in {}", b.id),
                _ => String::new(),
            }
        ));
    }
    if a.run_type != b.run_type {
        c.refused.push(format!("different run types ({} vs {})", a.run_type, b.run_type));
    }
    if a.thinking_forced && b.thinking_forced {
        c.warnings.push("thinking was forced by the engine in both runs: this compares thinking runs, not thinking-off runs".into());
    }
    if a.model != b.model {
        c.warnings.push(format!("different models ({} vs {})", a.model, b.model));
    }
    if a.suite != b.suite {
        c.warnings.push(format!("different suites ({} vs {})", a.suite, b.suite));
    }
    let quant = |r: &BenchResult| r.engine_state.as_ref().filter(|e| e.provenance_of("quant") != Some(super::snapshot::Provenance::Profile)).and_then(|e| e.quant.clone());
    if let (Some(qa), Some(qb)) = (quant(a), quant(b)) {
        if !qa.eq_ignore_ascii_case(&qb) {
            c.warnings.push(format!("different quants ({qa} vs {qb})"));
        }
    }
    for r in [a, b] {
        if r.settings_not_verified {
            c.warnings.push(format!(
                "settings not verified in {}: the engine does not run what its profile says ({})",
                r.id,
                r.settings_mismatch.iter().map(|m| m.text()).collect::<Vec<_>>().join("; ")
            ));
        }
    }
    for r in [a, b] {
        if r.validity != Validity::Valid {
            c.warnings.push(format!("{} is {}: read its numbers with its notes", r.id, format!("{:?}", r.validity).to_lowercase()));
        }
    }
    if let (Some(ha), Some(hb)) = (&a.hardware, &b.hardware) {
        if ha.gpus != hb.gpus || ha.cpu != hb.cpu {
            c.warnings.push("different hardware: this compares machines as well as engines".into());
        }
    }
    let samplers = |r: &BenchResult| r.profile.as_ref().map(|p| (p.temperature, p.top_k, p.top_p, p.min_p, p.repeat_penalty)).unwrap_or_default();
    if samplers(a) != samplers(b) {
        c.warnings.push("different sampler settings (temperature, top_k, top_p, min_p or repeat penalty): sampling changes decode speed and answers".into());
    }
    c.comparable = c.refused.is_empty();
    if !c.comparable {
        return c;
    }
    let checks = super::evidence::checks(a, b);
    let matching_checks = checks.is_ok();
    match checks {
        Ok(rows) => c.checks = rows,
        Err(reason) => c.warnings.push(reason.into()),
    }
    // A length warning in one scenario should not mask the other measurements.
    let reliable_runs = c.warnings.is_empty();
    let mut flagged_scenarios = Vec::new();
    for sa in &a.scenarios {
        let warnings_before = c.warnings.len();
        if let Some(sb) = b.scenarios.iter().find(|x| x.id == sa.id) {
            // The same ID can name different work, including decode vs aggregate throughput.
            if sa.concurrency != sb.concurrency || sa.prompt_tokens_target != sb.prompt_tokens_target || sa.max_tokens != sb.max_tokens {
                c.warnings.push(format!("{} workload differs in concurrency, prompt size or output limit. Skipping this scenario.", sa.id));
                flagged_scenarios.push(sa.id.as_str());
                continue;
            }
            let early = sa.ended_early > 0 || sb.ended_early > 0;
            if early {
                c.warnings.push(format!("{} ended early in {}: its lengths differ, so it is not compared as a full-length run", sa.id, if sa.ended_early > 0 { &a.id } else { &b.id }));
            }
            if sa.prompt_tokens_target >= 1024 {
                if !sa.prompt_sizing.is_empty() && !sb.prompt_sizing.is_empty() && sa.prompt_sizing != sb.prompt_sizing {
                    c.warnings.push(format!("{}: prompts were sized differently ({} vs {})", sa.id, sa.prompt_sizing, sb.prompt_sizing));
                }
                let (pa, pb) = (sa.prompt_tokens.median, sb.prompt_tokens.median);
                if pa > 0.0 && pb > 0.0 && (pa - pb).abs() / pa.max(pb) > 0.05 {
                    c.warnings.push(format!("{}: the prompts differ in length ({pa:.0} vs {pb:.0} tokens as each server counted them), so time to first token is not comparable", sa.id));
                }
            }
            let (oa, ob) = (sa.output_tokens.median, sb.output_tokens.median);
            if !early && oa > 0.0 && ob > 0.0 && (oa - ob).abs() / oa.max(ob) > 0.20 {
                c.warnings.push(format!("{}: the answers differ in length ({oa:.0} vs {ob:.0} tokens), so decode speeds are over different runs", sa.id));
            }
            if c.warnings.len() != warnings_before {
                flagged_scenarios.push(sa.id.as_str());
            }
            let (metric, pa) = super::runner::primary(sa);
            let (_, pb) = super::runner::primary(sb);
            let raw = if early { None } else { change(pa.median, pb.median) };
            let noise = 2.0 * pa.cv.max(pb.cv) * 100.0;
            let within_noise = raw.is_some_and(|x| noise > 0.0 && x.abs() < noise);
            c.rows.push(CompareRow {
                scenario: sa.id.clone(),
                concurrency: sa.concurrency,
                a_decode: sa.decode_tps.median,
                b_decode: sb.decode_tps.median,
                change_pct: if within_noise { None } else { raw },
                a_ttft: sa.ttft_s.median,
                b_ttft: sb.ttft_s.median,
                a_aggregate: sa.aggregate_tps,
                b_aggregate: sb.aggregate_tps,
                ended_early: early,
                metric: metric.into(),
                a_primary: pa.median,
                b_primary: pb.median,
                within_noise,
            });
        }
    }
    if let (Some(qa), Some(qb)) = (&a.quality, &b.quality) {
        let overlap = matching_checks && qa.accuracy_high > 0.0 && qb.accuracy_high > 0.0 && qa.accuracy_low <= qb.accuracy_high && qb.accuracy_low <= qa.accuracy_high;
        c.quality = Some(QualityCompare { a_accuracy: qa.accuracy, b_accuracy: qb.accuracy, within_noise: overlap, a_total_s: qa.total_s, b_total_s: qb.total_s });
    }
    if let (Some(x), Some(y)) = (code_side(a), code_side(b)) {
        if a.suite == b.suite && x.tasks == y.tasks && x.passes == y.passes {
            c.code = Some(CodeCompare { a: x, b: y });
        }
    }
    if let (Some(aa), Some(ab)) = (&a.agents, &b.agents) {
        for la in &aa.levels {
            if let Some(lb) = ab.levels.iter().find(|l| l.agents == la.agents) {
                c.agents.push(AgentCompareRow {
                    agents: la.agents,
                    a_tps: la.aggregate_tps,
                    b_tps: lb.aggregate_tps,
                    a_p95_s: la.latency_p95_s,
                    b_p95_s: lb.latency_p95_s,
                    a_wall_s: la.wall_s,
                    b_wall_s: lb.wall_s,
                });
            }
        }
    }
    if study || b.repeat_of.as_deref() == Some(a.id.as_str()) {
        c.repeat = Some(super::repeat::review(a, b, &c, reliable_runs, &flagged_scenarios));
    }
    if !study {
        c.private_markdown = super::evidence::private_markdown(a, b, &c);
    }
    c
}

/// Compare two results scenario by scenario, as Markdown. Refuses (no table) when thinking differs,
/// requested or observed, because that changes the numbers more than the engine does.
pub fn compare_markdown(a: &BenchResult, b: &BenchResult) -> String {
    let c = compare(a, b);
    let mut s = format!("# {} vs {}\n\n", a.id, b.id);
    if !c.comparable {
        s.push_str("**Not compared.**\n\n");
        for r in &c.refused {
            s.push_str(&format!("- {r}\n"));
        }
        s.push_str("\nRun both with the same thinking setting, and check that the observed thinking matches, before reading them as an engine comparison.\n");
        return s;
    }
    for w in &c.warnings {
        s.push_str(&format!("> **Warning:** {w}\n\n"));
    }
    if let Some(review) = &c.repeat {
        s.push_str("## Repeat this test\n\n");
        for (name, r) in [("Baseline", a), ("Repeat", b)] {
            let slots = r.engine_state.as_ref().and_then(|e| e.reported_parallel()).map(|n| n.to_string()).unwrap_or_else(|| "unknown".into());
            s.push_str(&format!("- {name} · {} · {} {} · thinking requested {} · observed {} · slots {}\n",
                r.model, r.engine.display_name(), r.engine_version.as_deref().unwrap_or("(build unknown)"), r.thinking, observed_label(r), slots));
        }
        s.push_str("\n| Measure | Baseline | Repeat | Change | Result |\n|---|---:|---:|---:|---|\n");
        for m in &review.measures {
            s.push_str(&format!("| {} | {} | {} | {} | {} |\n", m.metric, m.before, m.after, m.delta, m.trend.label()));
        }
        s.push('\n');
        for note in &review.notes {
            s.push_str(&format!("> {note}\n\n"));
        }
        return s;
    }
    if let Some(code) = &c.code {
        s.push_str("| | Solved | Total time | Per task | Tokens in / out | Cost | GPU energy |\n|---|---:|---:|---:|---:|---:|---:|\n");
        for (name, x) in [("A", &code.a), ("B", &code.b)] {
            let tokens = x.input_tokens.zip(x.output_tokens).map(|(i, o)| format!("{i} / {o}")).unwrap_or_else(|| "not reported".into());
            s.push_str(&format!(
                "| {name} ({}) | {} of {} | {:.0} s | {:.0} s | {tokens} | {} | {} |\n",
                if x.hosted { "hosted" } else { "local" },
                x.solved,
                x.tasks,
                x.total_s,
                x.median_seconds,
                x.cost_usd.map(|v| format!("about ${v:.2}")).unwrap_or_else(|| "not known".into()),
                x.gpu_wh.map(|v| format!("{v:.1} Wh")).unwrap_or_else(|| "not measured".into()),
            ));
        }
        s.push('\n');
    }
    if !c.rows.is_empty() {
        s.push_str("| Scenario | Read for | A | B | Change | Decode A | Decode B | TTFT A | TTFT B |\n|---|---|---:|---:|---:|---:|---:|---:|---:|\n");
        for r in &c.rows {
            s.push_str(&format!(
                "| {} | {} | {} | {} | {} | {} | {} | {:.2} | {:.2} |\n",
                r.scenario,
                r.metric,
                f1(r.a_primary),
                f1(r.b_primary),
                if r.ended_early {
                    "ended early".to_string()
                } else if r.within_noise {
                    "within noise".to_string()
                } else {
                    r.change_pct.map(|x| format!("{x:+.0}%")).unwrap_or_else(|| "n/a".into())
                },
                f1(r.a_decode),
                f1(r.b_decode),
                r.a_ttft,
                r.b_ttft
            ));
        }
    }
    if let Some(q) = &c.quality {
        s.push_str(&format!(
            "\nQuality accuracy: {:.0}% vs {:.0}%{}\n",
            q.a_accuracy * 100.0,
            q.b_accuracy * 100.0,
            if q.within_noise { " (difference within noise: the 95% intervals overlap)" } else { "" }
        ));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::metrics::Stats;
    use crate::bench::{ScenarioResult, RESULT_SCHEMA};
    use crate::bench::thinking::ThinkingObserved;
    use crate::engines::EngineKind;

    fn result(id: &str, thinking: &str, decode: f64) -> BenchResult {
        BenchResult {
            schema: RESULT_SCHEMA.into(),
            id: id.into(),
            created_at: "2026-11-28T12:00:00Z".into(),
            anvil_version: "0.1.0".into(),
            engine: EngineKind::LmStudio,
            engine_version: None,
            endpoint: "loopback:1234".into(),
            model: "qwen".into(),
            suite: "quick".into(),
            thinking: thinking.into(),
            profile: None,
            hardware: None,
            scenarios: vec![ScenarioResult {
                id: "chat".into(),
                description: "".into(),
                concurrency: 1,
                prompt_tokens_target: 64,
                max_tokens: 256,
                requests: vec![],
                ttft_s: Stats { median: 0.1, ..Default::default() },
                prefill_tps: Stats::default(),
                decode_tps: Stats { median: decode, ..Default::default() },
                aggregate_tps: decode,
                errors: vec![],
                ..Default::default()
            }],
            validity: Validity::Valid,
            validity_notes: vec![],
            ..Default::default()
        }
    }

    #[test]
    fn markdown_has_table() {
        let md = to_markdown(&result("a", "off", 200.0));
        assert!(md.contains("| chat | 1 | 64 | up to 256 | 0 | 0.10 |"), "{md}");
        assert!(md.contains("**valid**"));
    }

    #[test]
    fn markdown_shows_output_tokens_spread_and_provenance() {
        use crate::bench::snapshot;
        let mut r = result("a", "off", 200.0);
        let sc = &mut r.scenarios[0];
        sc.output_tokens = Stats { n: 5, median: 612.0, ..Default::default() };
        sc.max_tokens = 1024;
        sc.ended_early = 4;
        sc.decode_tps = Stats { n: 5, median: 52.1, stdev: 1.24, ..Default::default() };
        let p = crate::profiles::Profile::from_toml("name='p'\nengine='llamacpp'\nmodel='/m/x-Q4_K_M.gguf'\nparallel=4\nkv_cache='q8_0'\n").unwrap();
        r.engine_state = Some(snapshot::with_provenance(snapshot::parse_llamacpp_props(&serde_json::json!({"total_slots": 1, "model_path": "/m/x-Q4_K_M.gguf"})), Some(&p)));
        r.profile = Some(p);
        r.check_engine_state();
        let md = to_markdown(&r);
        assert!(md.contains("| chat (ended early) | 1 | 64 | 612 of 1024 |"), "{md}");
        assert!(md.contains("52.1 ± 1.2"), "{md}");
        assert!(md.contains("| KV cache | q8_0 | profile, assumed, not verified |"), "{md}");
        assert!(md.contains("| slots | 1 | engine (llamacpp-props) |"), "{md}");
        assert!(md.contains("**Settings not verified**") && md.contains("slots: profile 4, engine 1"), "{md}");
    }

    #[test]
    fn compare_checks_the_repeat_penalty_even_when_the_other_samplers_match() {
        let a = result("a", "off", 200.);
        let mut b = result("b", "off", 210.);
        b.profile = Some(crate::profiles::Profile::from_toml("name='p'\nengine='lmstudio'\nmodel='qwen'\nrepeat_penalty=1.2").unwrap());
        assert!(compare(&a, &b).warnings.iter().any(|w| w.contains("different sampler settings")));
    }

    #[test]
    fn compare_flags_ended_early_and_unverified_settings() {
        let a = result("a", "off", 200.0);
        let mut b = result("b", "off", 100.0);
        b.scenarios[0].ended_early = 2;
        b.settings_not_verified = true;
        b.settings_mismatch = vec![crate::bench::snapshot::SettingMismatch { setting: "slots".into(), profile: "4".into(), engine: "1".into() }];
        let c = compare(&a, &b);
        assert!(c.comparable);
        assert!(c.rows[0].ended_early && c.rows[0].change_pct.is_none());
        assert!(c.warnings.iter().any(|w| w.contains("ended early in b")));
        assert!(c.warnings.iter().any(|w| w.contains("settings not verified in b") && w.contains("slots: profile 4, engine 1")));
        assert!(compare_markdown(&a, &b).contains("| chat | decode speed | 200.0 | 100.0 | ended early |"), "{}", compare_markdown(&a, &b));
    }

    #[test]
    fn compare_refuses_requested_thinking_difference() {
        let md = compare_markdown(&result("a", "off", 200.0), &result("b", "default", 100.0));
        assert!(md.contains("THINKING DIFFERS"));
        assert!(!md.contains("-50%"), "no table when refused");
        let ok = compare_markdown(&result("a", "off", 200.0), &result("b", "off", 100.0));
        assert!(ok.contains("-50%"));
        assert!(!ok.contains("Warning"));
    }

    fn observed(state: &str, n: u32, t: u32) -> ThinkingObserved {
        ThinkingObserved { state: state.into(), requests: n, thinking_requests: t, ..Default::default() }
    }

    #[test]
    fn compare_refuses_observed_thinking_difference() {
        // Both asked for off; B's engine forced thinking (the Bionic case).
        let a = result("a", "off", 200.0);
        let mut b = result("b", "off", 100.0);
        b.set_observed(observed("on", 3, 3));
        assert!(b.thinking_forced);
        let c = compare(&a, &b);
        assert!(!c.comparable);
        assert!(c.refused.iter().any(|r| r.contains("observed")), "{:?}", c.refused);
        assert!(c.rows.is_empty());
        let md = compare_markdown(&a, &b);
        assert!(md.contains("forced"));

        // Mixed against off is also refused.
        let mut m = result("m", "off", 100.0);
        m.set_observed(observed("mixed", 4, 1));
        assert!(!compare(&a, &m).comparable);

        // Same observation on both sides compares.
        let mut a2 = result("a2", "off", 200.0);
        a2.set_observed(observed("off", 3, 0));
        let c = compare(&a2, &a);
        assert!(c.comparable);
        assert_eq!(c.rows.len(), 1);
        assert_eq!(c.rows[0].change_pct.map(|x| x.round()), Some(0.0));
    }

    #[test]
    fn compare_warns_on_forced_pairs_and_other_differences() {
        let mut a = result("a", "off", 200.0);
        a.set_observed(observed("on", 3, 3));
        let mut b = result("b", "off", 100.0);
        b.set_observed(observed("on", 3, 3));
        b.model = "other".into();
        let c = compare(&a, &b);
        assert!(c.comparable);
        assert!(c.warnings.iter().any(|w| w.contains("forced")));
        assert!(c.warnings.iter().any(|w| w.contains("different models")));
        let mut q = result("q", "off", 1.0);
        q.run_type = "quality".into();
        assert!(!compare(&result("s", "off", 1.0), &q).comparable);
    }

    #[test]
    fn compare_quality_and_agents() {
        use crate::bench::agents::{AgentLevel, MultiAgentReport};
        use crate::bench::quality::QualityReport;
        let mut a = result("a", "off", 1.0);
        let mut b = result("b", "off", 1.0);
        a.run_type = "quality".into();
        b.run_type = "quality".into();
        b.model = "frontier-x".into();
        a.quality = Some(QualityReport { accuracy: 0.8, total_s: 40.0, ..Default::default() });
        b.quality = Some(QualityReport { accuracy: 0.95, total_s: 90.0, ..Default::default() });
        let c = compare(&a, &b);
        assert!(c.comparable);
        assert_eq!(c.quality.as_ref().unwrap().b_accuracy, 0.95);
        let lvl = |n: u32, t: f64| AgentLevel { agents: n, aggregate_tps: t, ..Default::default() };
        a.run_type = "multi-agent".into();
        b.run_type = "multi-agent".into();
        a.agents = Some(MultiAgentReport { levels: vec![lvl(1, 200.0), lvl(4, 380.0)], ..Default::default() });
        b.agents = Some(MultiAgentReport { levels: vec![lvl(1, 300.0), lvl(2, 290.0), lvl(4, 300.0)], ..Default::default() });
        let c = compare(&a, &b);
        assert_eq!(c.agents.iter().map(|r| r.agents).collect::<Vec<_>>(), [1, 4]);
        assert_eq!(c.agents[1].b_tps, 300.0);
    }

    #[test]
    fn a_code_check_on_a_hosted_model_is_read_for_the_outcome() {
        use crate::bench::codecheck::CodeCheckReport;
        use crate::bench::cost::TokenUsage;
        let side = |id: &str, thinking: &str, solved: u32, total_s: f64| {
            let mut r = result(id, thinking, 1.0);
            r.scenarios.clear();
            r.run_type = "code-check".into();
            r.suite = "anvil-codecheck/1".into();
            r.code_check = Some(CodeCheckReport { version: r.suite.clone(), passes: 1, tasks: 10, solved, total_s, ..Default::default() });
            r
        };
        let local = side("a", "off", 6, 240.0);
        let mut hosted = side("b", "default", 9, 120.0);
        hosted.engine = EngineKind::OpenAiCompatible;
        hosted.endpoint = "remote".into();
        hosted.set_observed(observed("on", 10, 10));
        let c = hosted.code_check.as_mut().unwrap();
        c.usage = Some(TokenUsage { replies: 40, input_tokens: 200_000, output_tokens: 9_000, ..Default::default() });
        c.cost_usd = Some(0.415);

        let c = compare(&local, &hosted);
        assert!(c.comparable, "{:?}", c.refused);
        assert!(c.warnings.iter().any(|w| w.contains("not engine speed") && w.contains("on (10 of 10 requests) in B")), "{:?}", c.warnings);
        let code = c.code.unwrap();
        assert!(!code.a.hosted && code.b.hosted);
        assert_eq!((code.a.solved, code.b.solved, code.b.input_tokens), (6, 9, Some(200_000)));
        let md = compare_markdown(&local, &hosted);
        assert!(md.contains("| B (hosted) | 9 of 10 | 120 s |") && md.contains("about $0.4"), "{md}");

        // Two local runs that think differently are still refused, and so are two hosted ones.
        assert!(!compare(&local, &side("c", "default", 9, 100.0)).comparable);
        let mut other = hosted.clone();
        other.set_observed(observed("off", 10, 0));
        assert!(!compare(&hosted, &other).comparable);
        // A run cut short did not do the same work.
        hosted.code_check.as_mut().unwrap().tasks = 4;
        assert!(compare(&local, &hosted).code.is_none());
    }

    #[test]
    fn matching_names_do_not_pair_unlike_request_shapes() {
        let a = result("a", "off", 100.);
        for case in 0..3 {
            let mut b = result("b", "off", 200.);
            match case {
                0 => b.scenarios[0].concurrency = 4,
                1 => b.scenarios[0].prompt_tokens_target = 4096,
                _ => b.scenarios[0].max_tokens = 2048,
            }
            let c = compare(&a, &b);
            assert!(c.rows.is_empty() && c.private_markdown.is_none());
            assert!(c.warnings.iter().any(|w| w.contains("workload differs")));
            assert!(!compare_markdown(&a, &b).contains("decode speed"));
        }
    }

    #[test]
    fn compare_reads_each_scenario_for_its_own_number_and_warns_on_shape_differences() {
        let st = |median: f64, cv: f64| Stats { n: 5, median, mean: median, cv, ..Default::default() };
        let pre = |prefill: f64, prompt: f64, sizing: &str, cv: f64| ScenarioResult {
            id: "prefill-4k".into(),
            concurrency: 1,
            prompt_tokens_target: 4096,
            max_tokens: 128,
            prefill_tps: st(prefill, cv),
            decode_tps: st(50.0, 0.0),
            prompt_tokens: st(prompt, 0.0),
            output_tokens: st(128.0, 0.0),
            prompt_sizing: sizing.into(),
            ..Default::default()
        };
        let mut a = result("a", "off", 1.0);
        let mut b = result("b", "off", 1.0);
        a.scenarios = vec![pre(1000.0, 4096.0, "tokenize", 0.01)];
        b.scenarios = vec![pre(1500.0, 3100.0, "estimate", 0.01)];
        let c = compare(&a, &b);
        let r = &c.rows[0];
        assert_eq!((r.metric.as_str(), r.a_primary, r.b_primary), ("prefill speed", 1000.0, 1500.0));
        assert_eq!(r.change_pct.map(|x| x.round()), Some(50.0));
        assert!(c.warnings.iter().any(|w| w.contains("sized differently")), "{:?}", c.warnings);
        assert!(c.warnings.iter().any(|w| w.contains("differ in length (4096 vs 3100")), "{:?}", c.warnings);
        // A 5% change between runs that each vary by 10% is noise.
        a.scenarios = vec![pre(1000.0, 4096.0, "tokenize", 0.10)];
        b.scenarios = vec![pre(1050.0, 4096.0, "tokenize", 0.05)];
        let c = compare(&a, &b);
        assert!(c.rows[0].within_noise && c.rows[0].change_pct.is_none());
        assert!(compare_markdown(&a, &b).contains("within noise"));
        // Short answers on one side and a noisy result are said.
        let mut chat_b = result("b", "off", 100.0);
        chat_b.scenarios[0].output_tokens = st(60.0, 0.0);
        chat_b.validity = Validity::Noisy;
        let mut chat_a = result("a", "off", 100.0);
        chat_a.scenarios[0].output_tokens = st(256.0, 0.0);
        let c = compare(&chat_a, &chat_b);
        assert!(c.warnings.iter().any(|w| w.contains("answers differ in length")), "{:?}", c.warnings);
        assert!(c.warnings.iter().any(|w| w.contains("b is noisy")), "{:?}", c.warnings);
    }

    #[test]
    fn markdown_shows_forced_thinking() {
        let mut r = result("a", "off", 200.0);
        r.set_observed(observed("on", 3, 3));
        let md = to_markdown(&r);
        assert!(md.contains("requested off, observed on"));
        assert!(md.contains("Thinking forced by engine"));
    }
}

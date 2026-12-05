//! Human-readable reports for benchmark results.

use serde::{Deserialize, Serialize};

use super::{BenchResult, Validity};

fn f1(x: f64) -> String {
    format!("{x:.1}")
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
        s.push_str(&format!("- Profile: {} (context {} x {} slots)\n", p.name, p.context, p.parallel));
    }
    if let Some(e) = &r.engine_state {
        let mut parts = Vec::new();
        if let Some(q) = &e.quant { parts.push(format!("quant {q}")); }
        if let Some(c) = e.context { parts.push(format!("context {c}")); }
        if let Some(k) = &e.kv_type { parts.push(format!("KV {k}")); }
        if let Some(p) = e.parallel { parts.push(format!("{p} slots")); }
        if !parts.is_empty() {
            s.push_str(&format!("- Loaded as: {} (from {})\n", parts.join(", "), e.source));
        }
    }
    if let Some(h) = &r.hardware {
        s.push_str(&format!("- Machine: {}, {} GB RAM, {} ({} GB VRAM), {}\n", h.cpu, h.ram_gb, h.gpus.join(" + "), h.vram_gb, h.os));
    }
    s.push_str(&format!("- Date: {}\n", r.created_at));
    let verdict = match r.validity {
        Validity::Valid => "valid",
        Validity::Noisy => "noisy",
        Validity::Invalid => "invalid",
    };
    s.push_str(&format!("- Verdict: **{verdict}**\n\n"));
    s.push_str("| Scenario | Parallel | Prompt tok | TTFT s (median) | Prefill tok/s | Decode tok/s (median) | Decode spread | Total tok/s | Errors |\n");
    s.push_str("|---|---:|---:|---:|---:|---:|---:|---:|---:|\n");
    for sc in &r.scenarios {
        s.push_str(&format!(
            "| {} | {} | {} | {:.2} | {} | {} | {:.0}% | {} | {} |\n",
            sc.id,
            sc.concurrency,
            sc.prompt_tokens_target,
            sc.ttft_s.median,
            f1(sc.prefill_tps.median),
            f1(sc.decode_tps.median),
            sc.decode_tps.cv * 100.0,
            f1(sc.aggregate_tps),
            sc.errors.len()
        ));
    }
    if !r.validity_notes.is_empty() {
        s.push_str("\n## Notes\n\n");
        for n in &r.validity_notes {
            s.push_str(&format!("- {n}\n"));
        }
    }
    s.push_str("\nPrefill is measured from the client (prompt tokens over time to first token), so it includes queueing and network time.\n");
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
    /// Quality accuracy and time, when both are quality runs.
    #[serde(default)]
    pub quality: Option<QualityCompare>,
    /// Multi-agent levels present in both.
    #[serde(default)]
    pub agents: Vec<AgentCompareRow>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct QualityCompare {
    pub a_accuracy: f64,
    pub b_accuracy: f64,
    pub a_total_s: f64,
    pub b_total_s: f64,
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
    let mut c = Comparison { a: a.id.clone(), b: b.id.clone(), ..Default::default() };
    if a.thinking != b.thinking {
        c.refused.push(format!(
            "THINKING DIFFERS (requested {} vs {}): this is not an engine comparison. Thinking changes how long a job takes more than the engine does",
            a.thinking, b.thinking
        ));
    }
    let (ea, eb) = (a.effective_thinking(), b.effective_thinking());
    if ea != eb {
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
    c.comparable = c.refused.is_empty();
    if !c.comparable {
        return c;
    }
    for sa in &a.scenarios {
        if let Some(sb) = b.scenarios.iter().find(|x| x.id == sa.id) {
            c.rows.push(CompareRow {
                scenario: sa.id.clone(),
                concurrency: sa.concurrency,
                a_decode: sa.decode_tps.median,
                b_decode: sb.decode_tps.median,
                change_pct: change(sa.decode_tps.median, sb.decode_tps.median),
                a_ttft: sa.ttft_s.median,
                b_ttft: sb.ttft_s.median,
                a_aggregate: sa.aggregate_tps,
                b_aggregate: sb.aggregate_tps,
            });
        }
    }
    if let (Some(qa), Some(qb)) = (&a.quality, &b.quality) {
        c.quality = Some(QualityCompare { a_accuracy: qa.accuracy, b_accuracy: qb.accuracy, a_total_s: qa.total_s, b_total_s: qb.total_s });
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
    s.push_str("| Scenario | Decode A | Decode B | Change | TTFT A | TTFT B |\n|---|---:|---:|---:|---:|---:|\n");
    for r in &c.rows {
        s.push_str(&format!(
            "| {} | {} | {} | {} | {:.2} | {:.2} |\n",
            r.scenario,
            f1(r.a_decode),
            f1(r.b_decode),
            r.change_pct.map(|x| format!("{x:+.0}%")).unwrap_or_else(|| "n/a".into()),
            r.a_ttft,
            r.b_ttft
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
            }],
            validity: Validity::Valid,
            validity_notes: vec![],
            ..Default::default()
        }
    }

    #[test]
    fn markdown_has_table() {
        let md = to_markdown(&result("a", "off", 200.0));
        assert!(md.contains("| chat | 1 | 64 | 0.10 |"));
        assert!(md.contains("**valid**"));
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
    fn markdown_shows_forced_thinking() {
        let mut r = result("a", "off", 200.0);
        r.set_observed(observed("on", 3, 3));
        let md = to_markdown(&r);
        assert!(md.contains("requested off, observed on"));
        assert!(md.contains("Thinking forced by engine"));
    }
}

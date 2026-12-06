//! Human-readable reports for benchmark results.

use serde::{Deserialize, Serialize};

use super::{BenchResult, Validity};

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
    s.push_str("| Scenario | Parallel | Prompt tok | Output tok | Runs | TTFT s (median) | Prefill tok/s | Decode tok/s (median ± sd) | Total tok/s | Errors |\n");
    s.push_str("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n");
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
    c.comparable = c.refused.is_empty();
    if !c.comparable {
        return c;
    }
    for sa in &a.scenarios {
        if let Some(sb) = b.scenarios.iter().find(|x| x.id == sa.id) {
            let early = sa.ended_early > 0 || sb.ended_early > 0;
            if early {
                c.warnings.push(format!("{} ended early in {}: its lengths differ, so it is not compared as a full-length run", sa.id, if sa.ended_early > 0 { &a.id } else { &b.id }));
            }
            c.rows.push(CompareRow {
                scenario: sa.id.clone(),
                concurrency: sa.concurrency,
                a_decode: sa.decode_tps.median,
                b_decode: sb.decode_tps.median,
                change_pct: if early { None } else { change(sa.decode_tps.median, sb.decode_tps.median) },
                a_ttft: sa.ttft_s.median,
                b_ttft: sb.ttft_s.median,
                a_aggregate: sa.aggregate_tps,
                b_aggregate: sb.aggregate_tps,
                ended_early: early,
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
            if r.ended_early { "ended early".to_string() } else { r.change_pct.map(|x| format!("{x:+.0}%")).unwrap_or_else(|| "n/a".into()) },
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
        assert!(compare_markdown(&a, &b).contains("| chat | 200.0 | 100.0 | ended early |"));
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

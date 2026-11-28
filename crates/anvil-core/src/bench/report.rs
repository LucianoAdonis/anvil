//! Human-readable reports for benchmark results.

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
    s.push_str(&format!("- Thinking: {}\n", r.thinking));
    if let Some(p) = &r.profile {
        s.push_str(&format!("- Profile: {} (context {} x {} slots)\n", p.name, p.context, p.parallel));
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

/// Compare two results scenario by scenario. Refuses to name a winner when the thinking state,
/// model or suite differ, because those change the numbers more than the engine does.
pub fn compare_markdown(a: &BenchResult, b: &BenchResult) -> String {
    let mut s = format!("# {} vs {}\n\n", a.id, b.id);
    let mut warnings = Vec::new();
    if a.thinking != b.thinking {
        warnings.push(format!("THINKING DIFFERS ({} vs {}): this is not an engine comparison", a.thinking, b.thinking));
    }
    if a.model != b.model {
        warnings.push(format!("different models ({} vs {})", a.model, b.model));
    }
    if a.suite != b.suite {
        warnings.push(format!("different suites ({} vs {})", a.suite, b.suite));
    }
    for w in &warnings {
        s.push_str(&format!("> **Warning:** {w}\n\n"));
    }
    s.push_str("| Scenario | Decode A | Decode B | Change | TTFT A | TTFT B |\n|---|---:|---:|---:|---:|---:|\n");
    for sa in &a.scenarios {
        if let Some(sb) = b.scenarios.iter().find(|x| x.id == sa.id) {
            let change = if sa.decode_tps.median > 0.0 {
                format!("{:+.0}%", (sb.decode_tps.median / sa.decode_tps.median - 1.0) * 100.0)
            } else {
                "n/a".into()
            };
            s.push_str(&format!(
                "| {} | {} | {} | {} | {:.2} | {:.2} |\n",
                sa.id,
                f1(sa.decode_tps.median),
                f1(sb.decode_tps.median),
                change,
                sa.ttft_s.median,
                sb.ttft_s.median
            ));
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::metrics::Stats;
    use crate::bench::{ScenarioResult, RESULT_SCHEMA};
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
        }
    }

    #[test]
    fn markdown_has_table() {
        let md = to_markdown(&result("a", "off", 200.0));
        assert!(md.contains("| chat | 1 | 64 | 0.10 |"));
        assert!(md.contains("**valid**"));
    }

    #[test]
    fn compare_warns_on_thinking() {
        let md = compare_markdown(&result("a", "off", 200.0), &result("b", "default", 100.0));
        assert!(md.contains("THINKING DIFFERS"));
        assert!(md.contains("-50%"));
        assert!(!compare_markdown(&result("a", "off", 1.0), &result("b", "off", 1.0)).contains("Warning"));
    }
}

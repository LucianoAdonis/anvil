//! Per-question and per-task evidence for an accepted comparison. The counts are
//! descriptive. They never replace the accuracy intervals or the repeat verdict.
use super::{BenchResult, report::Comparison};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CheckRow {
    pub task: String,
    /// Quality category, code task kind, or tool mode. The same tool task runs twice.
    pub group: String,
    /// Identical on both sides. Code tasks count as solved only at this many passes.
    pub attempts: u32,
    pub a_passed: u32,
    pub b_passed: u32,
    pub a_seconds: f64,
    pub b_seconds: f64,
}

const MISSING: &str = "Task comparison requires a complete set of unique question or task records in both runs.";
const FAILED: &str = "Task comparison skipped because at least one request failed.";
const MISMATCH: &str = "Task comparison requires the same check version, task set, categories, modes and attempt counts.";

#[derive(Default)]
struct Score {
    seen: BTreeSet<u32>,
    passed: u32,
    seconds: f64,
}

struct CheckSet<'a> {
    version: &'a str,
    attempts: u32,
    totals: BTreeMap<&'a str, u32>,
    scores: BTreeMap<(&'a str, &'a str), Score>,
}

impl<'a> CheckSet<'a> {
    fn record(&mut self, task: &'a str, group: &'a str, pass: u32, passed: bool, seconds: f64) -> Result<(), &'static str> {
        let entry = self.scores.entry((group, task)).or_default();
        if task.is_empty() || pass == 0 || pass > self.attempts || !entry.seen.insert(pass) || !seconds.is_finite() || seconds < 0.0 {
            return Err(MISSING);
        }
        entry.passed += passed as u32;
        entry.seconds += seconds;
        Ok(())
    }

    /// Verify the saved totals too. Never mistake a missing or duplicate attempt for a failure.
    fn read(r: &'a BenchResult) -> Result<Self, &'static str> {
        let mut set = Self { version: "", attempts: 1, totals: BTreeMap::new(), scores: BTreeMap::new() };
        let (tasks, solved) = match r.run_type.as_str() {
            "quality" => {
                let q = r.quality.as_ref().ok_or(MISSING)?;
                if q.errors > 0 {
                    return Err(FAILED);
                }
                set.version = &q.version;
                for i in &q.items {
                    set.record(&i.id, &i.category, 1, i.passed, i.latency_s)?;
                }
                (q.questions, q.passed)
            }
            "tool-check" => {
                let t = r.tool_check.as_ref().ok_or(MISSING)?;
                if t.errors > 0 {
                    return Err(FAILED);
                }
                set.version = &t.version;
                for i in &t.items {
                    set.record(&i.task, &i.mode, 1, i.passed, i.seconds)?;
                }
                for m in &t.modes {
                    if m.total == 0 || m.passed > m.total || set.totals.insert(&m.mode, m.total).is_some() {
                        return Err(MISSING);
                    }
                    let items = t.items.iter().filter(|i| i.mode == m.mode);
                    if !t.items.is_empty() && (items.clone().count() != m.total as usize || items.filter(|i| i.passed).count() != m.passed as usize) {
                        return Err(MISSING);
                    }
                }
                if t.modes.is_empty() || t.items.iter().any(|i| !set.totals.contains_key(i.mode.as_str())) {
                    return Err(MISSING);
                }
                return Ok(set);
            }
            "code-check" => {
                let c = r.code_check.as_ref().ok_or(MISSING)?;
                if c.errors > 0 || c.items.iter().any(|i| i.request_failed) {
                    return Err(FAILED);
                }
                set.version = &c.version;
                set.attempts = c.passes;
                for i in &c.items {
                    set.record(&i.task, &i.kind, i.pass, i.solved, i.seconds)?;
                }
                (c.tasks, c.solved)
            }
            _ => return Ok(set),
        };
        if tasks == 0 || solved > tasks || set.attempts == 0 {
            return Err(MISSING);
        }
        set.totals.insert("", tasks);
        if !set.scores.is_empty() {
            let ids = set.scores.keys().map(|(_, task)| task).collect::<BTreeSet<_>>();
            if set.scores.len() != tasks as usize
                || ids.len() != set.scores.len()
                || set.scores.values().any(|s| s.seen.len() != set.attempts as usize)
                || set.scores.values().filter(|s| s.passed == set.attempts).count() != solved as usize
            {
                return Err(MISSING);
            }
        }
        Ok(set)
    }
}

/// Match complete task sets only. The caller must already have checked thinking
/// and run type. An empty set on both sides allows comparisons of legacy totals.
pub(super) fn checks(a: &BenchResult, b: &BenchResult) -> Result<Vec<CheckRow>, &'static str> {
    if !matches!(a.run_type.as_str(), "quality" | "tool-check" | "code-check") {
        return Ok(vec![]);
    }
    let (a, b) = (CheckSet::read(a)?, CheckSet::read(b)?);
    if a.version.is_empty() || a.version != b.version || a.attempts != b.attempts || a.totals != b.totals || a.scores.keys().ne(b.scores.keys()) {
        return Err(MISMATCH);
    }
    Ok(a.scores
        .iter()
        .zip(b.scores.values())
        .map(|((&(group, task), x), y)| CheckRow {
            task: task.into(),
            group: group.into(),
            attempts: a.attempts,
            a_passed: x.passed,
            b_passed: y.passed,
            a_seconds: x.seconds,
            b_seconds: y.seconds,
        })
        .collect())
}

fn slots(r: &BenchResult) -> String {
    if let Some(n) = r.engine_state.as_ref().and_then(|s| s.reported_parallel()).filter(|n| *n > 0) {
        return format!("{n} (reported)");
    }
    let assumed = r
        .engine_state
        .as_ref()
        .and_then(|s| s.assumed.parallel.or_else(|| (s.source == "profile").then_some(s.parallel).flatten()))
        .or_else(|| r.profile.as_ref().and_then(|p| p.parallel));
    match assumed.filter(|n| *n > 0) {
        Some(n) => format!("{n} (assumed)"),
        None => "unknown".into(),
    }
}

fn run_line(r: &BenchResult, side: &str) -> String {
    let requested = match r.thinking.as_str() {
        "on" | "off" | "default" => &r.thinking,
        _ => "unknown",
    };
    let seen = match r.thinking_observed.as_ref().map(|o| o.state.as_str()) {
        Some(v @ ("off" | "on" | "mixed")) => v,
        _ => "unknown",
    };
    let forced = if r.thinking_forced { " (forced)" } else { "" };
    let flag = if r.settings_not_verified { ", settings unverified" } else { "" };
    let engine = r.engine.display_name();
    format!("- {side} · {engine} · thinking requested {requested} · observed {seen}{forced} · slots {} · {:?}{flag}\n", slots(r), r.validity)
}

// Scenario names and tool modes can originate in a saved file. No arbitrary label
// can become a Markdown link, tracking pixel, file name or other identifying text.
fn safe_name(name: &str, i: usize) -> String {
    match name {
        "Short chat" | "chat" | "Long reply" | "long-output" | "4K prompt" | "16K prompt" | "prefill-4k" | "prefill-16k" | "prefill-32k" | "all"
        | "loadout" | "Accuracy" | "Total time" | "Tasks solved" => name.to_owned(),
        _ => {
            if let Some(n) = name.strip_prefix("parallel-").and_then(|n| n.parse::<u8>().ok()) {
                return format!("parallel-{n}");
            }
            if let Some(n) = name.strip_suffix(" agents").or_else(|| name.strip_suffix(" agent")).and_then(|n| n.parse::<u8>().ok()) {
                return format!("{n} agent{}", if n == 1 { "" } else { "s" });
            }
            format!("Item {}", i + 1)
        }
    }
}

fn metric(name: &str, i: usize) -> String {
    match name.rsplit_once(" · ") {
        Some((prefix, detail @ ("total throughput" | "first token" | "writing" | "prompt processing" | "turn p95" | "tasks passed"))) => {
            format!("{} · {detail}", safe_name(prefix, i))
        }
        _ => safe_name(name, i),
    }
}

/// Project only safe labels and readings. Never serialize a whole comparison or run here.
pub(super) fn private_markdown(a: &BenchResult, b: &BenchResult, c: &Comparison) -> Option<String> {
    let repeat = c.repeat.as_ref();
    if !c.comparable
        || (c.rows.is_empty() && c.quality.is_none() && c.agents.is_empty() && c.checks.is_empty() && repeat.is_none_or(|r| r.measures.is_empty()))
    {
        return None;
    }
    let mut s = String::from("# Anvil comparison\n\n");
    s.push_str(&run_line(a, if repeat.is_some() { "A (baseline)" } else { "A" }));
    s.push_str(&run_line(b, if repeat.is_some() { "B (repeat)" } else { "B" }));
    if let (Some(x), Some(y)) =
        (a.engine_state.as_ref().and_then(|r| r.reported_parallel()), b.engine_state.as_ref().and_then(|r| r.reported_parallel()))
    {
        if x != y {
            s.push_str("\nParallel slots changed. Interpret results as a combined configuration change.\n");
        }
    } else {
        s.push_str("\nVerify parallel slots before attributing differences to an engine.\n");
    }
    if a.model != b.model {
        s.push_str("\nThe runs used different models.\n");
    }
    if a.suite != b.suite {
        s.push_str("\nThe runs used different workloads.\n");
    }
    let warnings = c.warnings.len() + repeat.map_or(0, |r| r.notes.len());
    if warnings > 0 {
        s.push_str(&format!(
            "\n**Comparison warnings and notes ({warnings})**. Check them in Anvil before drawing conclusions. Their text is omitted.\n"
        ));
    }
    s.push_str("\nInterpret each measure separately. Only a linked repeat gives a directional verdict.\n");
    if let Some(review) = repeat {
        if !review.measures.is_empty() {
            s.push_str("\n| Measure | A | B | Change | Result |\n|---|---:|---:|---:|---|\n");
            for (i, m) in review.measures.iter().enumerate() {
                // Values and changes are formatted from numbers in repeat::Review::add.
                s.push_str(&format!("| {} | {} | {} | {} | {} |\n", metric(&m.metric, i), m.before, m.after, m.delta, m.trend.label()));
            }
        } else {
            s.push_str("\nNo shared measurements eligible for repeat review.\n");
        }
    } else if !c.agents.is_empty() {
        s.push_str("\n| Agents | A tok/s | B tok/s | A turn p95 | B turn p95 |\n|---:|---:|---:|---:|---:|\n");
        for l in &c.agents {
            s.push_str(&format!("| {} | {:.1} | {:.1} | {:.2} s | {:.2} s |\n", l.agents, l.a_tps, l.b_tps, l.a_p95_s, l.b_p95_s));
        }
    } else if !c.rows.is_empty() {
        s.push_str("\n| Scenario | At once | Metric | A tok/s | B tok/s | Status |\n|---|---:|---|---:|---:|---|\n");
        for (i, row) in c.rows.iter().enumerate() {
            let status = if row.ended_early {
                "Ended early"
            } else if row.within_noise {
                "Within noise"
            } else {
                "Observed only"
            };
            // runner::primary supplies the metric from a closed set.
            s.push_str(&format!(
                "| {} | {} | {} | {:.1} | {:.1} | {status} |\n",
                safe_name(&row.scenario, i),
                row.concurrency,
                row.metric,
                row.a_primary,
                row.b_primary
            ));
        }
    }
    if let Some(q) = &c.quality {
        if repeat.is_none() {
            s.push_str(&format!(
                "\nAccuracy (A, B) {:.1}%, {:.1}%. Total time {:.2} s, {:.2} s.\n",
                100. * q.a_accuracy,
                100. * q.b_accuracy,
                q.a_total_s,
                q.b_total_s
            ));
        }
        if q.within_noise {
            s.push_str("\nThe 95% intervals overlap. Treat the accuracy difference as within noise.\n");
        }
    }
    if !c.checks.is_empty() {
        let total = c.checks.len();
        let passed_a = c.checks.iter().filter(|x| x.a_passed == x.attempts).count();
        let passed_b = c.checks.iter().filter(|x| x.b_passed == x.attempts).count();
        let changed = c.checks.iter().filter(|x| x.a_passed != x.b_passed).count();
        s.push_str(&format!(
            "\nPassed on every attempt · A {passed_a} of {total} · B {passed_b} of {total}. Pass counts changed on {changed} matched items.\n"
        ));
        if a.run_type == "tool-check" {
            s.push_str("Each tool mode counts separately.\n");
        }
    }
    Some(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::{codecheck, quality, report::compare, thinking::ThinkingObserved, toolcheck};

    fn result(kind: &str) -> BenchResult {
        BenchResult {
            id: "A".into(),
            run_type: kind.into(),
            thinking_observed: Some(ThinkingObserved { state: "off".into(), requests: 3, ..Default::default() }),
            ..Default::default()
        }
    }

    fn quality_run() -> BenchResult {
        let item = |id: &str, passed| quality::QualityItem {
            id: id.into(),
            category: "math".into(),
            passed,
            latency_s: 2.0,
            answer: "private answer".into(),
            problem: Some("private problem".into()),
            ..Default::default()
        };
        let mut a = result("quality");
        a.quality = Some(quality::summarize(vec![item("q1", true), item("q2", false)], 4.));
        a
    }

    #[test]
    fn quality_matches_ids_instead_of_positions_and_keeps_uncertainty() {
        let a = quality_run();
        let mut b = a.clone();
        let q = b.quality.as_mut().unwrap();
        q.items.reverse();
        q.items[0].passed = true;
        q.items[1].passed = false;
        let c = compare(&a, &b);
        let first = &c.checks[0];
        assert_eq!((&*first.task, first.a_passed, first.b_passed), ("q1", 1, 0));
        assert_eq!(c.checks[1].b_passed, 1);
        assert!(c.quality.unwrap().within_noise);
        assert!(!serde_json::to_string(&c.checks).unwrap().contains("private"));
    }

    #[test]
    fn rejects_incomplete_ambiguous_or_different_checks_before_grading() {
        let a = quality_run();
        for case in 0..7 {
            let mut b = a.clone();
            b.repeat_of = Some(a.id.clone());
            let q = b.quality.as_mut().unwrap();
            match case {
                0 => q.items[0].id = "q2".into(),
                1 => q.items[0].id = "other".into(),
                2 => q.items[0].category = "other".into(),
                3 => q.items.truncate(1),
                4 => q.version.push('2'),
                5 => q.errors = 1,
                _ => q.items.clear(),
            }
            let c = compare(&a, &b);
            assert!(c.checks.is_empty() && !c.warnings.is_empty(), "case {case}");
            assert!(c.repeat.unwrap().measures.iter().all(|m| m.trend == super::super::repeat::Trend::Review));
        }
    }

    #[test]
    fn thinking_mismatches_never_get_an_outcome_breakdown() {
        let a = quality_run();
        for case in 0..3 {
            let mut b = a.clone();
            match case {
                0 => b.thinking_requested = "on".into(),
                1 => b.thinking = "on".into(),
                _ => b.thinking_observed.as_mut().unwrap().state = "on".into(),
            }
            let c = compare(&a, &b);
            assert!(!c.comparable && c.checks.is_empty() && c.private_markdown.is_none());
        }
    }

    #[test]
    fn tool_checks_count_each_mode_separately() {
        let mut a = result("tool-check");
        let task =
            |mode: &str, passed| toolcheck::ToolCheckItem { task: "chain".into(), mode: mode.into(), passed, seconds: 1., ..Default::default() };
        a.tool_check = Some(toolcheck::summarize(vec![task("all", false), task("loadout", true)], 2.));
        let mut b = a.clone();
        b.tool_check = Some(toolcheck::summarize(vec![task("loadout", false), task("all", true)], 2.));
        let rows = compare(&a, &b).checks;
        assert_eq!(rows.len(), 2);
        assert_eq!((&*rows[0].group, rows[0].a_passed, rows[0].b_passed), ("all", 0, 1));
        assert_eq!((&*rows[1].group, rows[1].a_passed, rows[1].b_passed), ("loadout", 1, 0));
        b.tool_check.as_mut().unwrap().modes[0].total = 2;
        assert!(compare(&a, &b).checks.is_empty());
    }

    #[test]
    fn code_groups_by_task_and_requires_exactly_one_record_for_each_attempt() {
        let attempt = |pass, solved| codecheck::CodeCheckItem { task: "pager".into(), pass, solved, seconds: pass as f64, ..Default::default() };
        let mut a = result("code-check");
        a.code_check = Some(codecheck::summarize(vec![attempt(1, true), attempt(2, true)], 2, 3.));
        let mut b = a.clone();
        b.code_check = Some(codecheck::summarize(vec![attempt(2, false), attempt(1, true)], 2, 3.));
        let rows = compare(&a, &b).checks;
        assert_eq!(rows.len(), 1);
        let r = &rows[0];
        assert_eq!((r.attempts, r.a_passed, r.b_passed, r.b_seconds), (2, 2, 1, 3.));
        for case in 0..5 {
            let mut b = b.clone();
            let c = b.code_check.as_mut().unwrap();
            match case {
                0 => c.items[0].pass = 1,
                1 => c.items[0].pass = 3,
                2 => c.items[0].request_failed = true,
                3 => c.passes = 1,
                _ => c.tasks = 2,
            }
            assert!(compare(&a, &b).checks.is_empty(), "case {case}");
        }
    }
    #[test]
    fn legacy_quality_totals_need_matching_version_and_question_count_for_interval_claims() {
        let mut a = quality_run();
        a.quality.as_mut().unwrap().items.clear();
        assert!(compare(&a, &a).quality.unwrap().within_noise);
        for case in 0..3 {
            let mut b = a.clone();
            let q = b.quality.as_mut().unwrap();
            match case {
                0 => q.questions += 1,
                1 => q.version.clear(),
                _ => q.version.push('2'),
            }
            let c = compare(&a, &b);
            assert!(!c.warnings.is_empty() && !c.quality.unwrap().within_noise);
            assert!(!c.private_markdown.unwrap().contains("intervals overlap"));
        }
    }

    #[test]
    fn private_export_omits_identifiers_and_untrusted_text_even_when_warnings_contain_them() {
        use crate::bench::snapshot::EngineSnapshot;
        let mut a = quality_run();
        a.id = "private-id".into();
        a.label = Some("private-label".into());
        a.model = "/private/model.gguf".into();
        a.engine_version = Some("private-build".into());
        a.endpoint = "http://private".into();
        a.validity_notes.push("private-note".into());
        a.quality.as_mut().unwrap().items[0].id = "private-question".into();
        a.engine_state = Some(EngineSnapshot { parallel: Some(4), source: "profile".into(), ..Default::default() });
        let mut b = a.clone();
        b.model = "private-other".into();
        b.engine_state.as_mut().unwrap().source = "llamacpp-props".into();
        let c = compare(&a, &b);
        assert!(c.warnings.iter().any(|w| w.contains("private")));
        let text = c.private_markdown.unwrap();
        assert!(!text.contains("private") && !text.contains("http"), "{text}");
        for phrase in ["requested off", "observed off", "slots 4 (assumed)", "slots 4 (reported)", "warning", "95% intervals overlap"] {
            assert!(text.contains(phrase), "missing {phrase} in {text}");
        }
    }

    #[test]
    fn private_report_keeps_review_and_noise_guards_and_rejects_custom_metric_text() {
        use crate::bench::{ScenarioResult, metrics::summarize};
        let mut a = result("suite");
        a.scenarios = vec![ScenarioResult {
            id: "![private](http://secret)".into(),
            concurrency: 1,
            ttft_s: summarize(&[1.; 4]),
            decode_tps: summarize(&[10.; 4]),
            ..Default::default()
        }];
        let mut b = a.clone();
        b.repeat_of = Some(a.id.clone());
        b.scenarios[0].ttft_s = summarize(&[0.8, 1.1, 1.2]);
        b.scenarios[0].decode_tps = summarize(&[100.]);
        let text = compare(&a, &b).private_markdown.unwrap();
        assert!(text.contains("Within noise") && text.contains("Review"), "{text}");
        assert!(!text.contains("secret") && !text.contains("private") && !text.contains("+900"));
        b.repeat_of = None;
        b.scenarios[0].ended_early = 1;
        let text = compare(&a, &b).private_markdown.unwrap();
        assert!(text.contains("Ended early") && !text.contains("+900") && !text.contains("secret"));
    }

    #[test]
    fn no_private_report_without_shared_evidence() {
        let a = result("suite");
        assert!(compare(&a, &a).private_markdown.is_none());
    }
}

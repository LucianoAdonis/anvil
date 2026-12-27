//! Per-question and per-task evidence for an accepted comparison. The counts are
//! descriptive. They never replace the accuracy intervals or the repeat verdict.
use super::BenchResult;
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
        let mut set = Self { version: "", attempts: 1, scores: BTreeMap::new() };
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
                if !t.items.is_empty() {
                    let mut modes = BTreeSet::new();
                    for m in &t.modes {
                        let items = t.items.iter().filter(|i| i.mode == m.mode);
                        if m.total == 0
                            || !modes.insert(&m.mode)
                            || items.clone().count() != m.total as usize
                            || items.filter(|i| i.passed).count() != m.passed as usize
                        {
                            return Err(MISSING);
                        }
                    }
                    if t.items.iter().any(|i| !modes.contains(&i.mode)) {
                        return Err(MISSING);
                    }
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
    let (a, b) = (CheckSet::read(a)?, CheckSet::read(b)?);
    if a.scores.is_empty() && b.scores.is_empty() {
        return Ok(vec![]);
    }
    if a.version.is_empty() || a.version != b.version || a.attempts != b.attempts || a.scores.keys().ne(b.scores.keys()) {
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
            assert!(!c.comparable && c.checks.is_empty());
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
}

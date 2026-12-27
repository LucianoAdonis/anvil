use super::*;
use crate::bench::{codecheck, quality, thinking, toolcheck};

fn base(n: u32, kind: &str, version: &str) -> BenchResult {
    BenchResult {
        id: format!("private-id-{n}"),
        created_at: format!("2026-01-{n:02}T00:00:00Z"),
        run_type: kind.into(),
        suite: version.into(),
        engine_version: Some("private-build".into()),
        endpoint: "loopback:1235".into(),
        model: "private-model".into(),
        validity_notes: vec!["private-notes".into()],
        ..Default::default()
    }
}

fn observe(r: &mut BenchResult, count: usize) {
    r.set_observed(thinking::observe(
        (0..count).map(|_| (&[] as &[String], 0, 0)),
    ));
}

fn quality_run(n: u32, change: impl FnOnce(&mut Vec<quality::QualityItem>)) -> BenchResult {
    let mut r = base(n, "quality", quality::QUALITY_VERSION);
    let mut items = quality::questions()
        .into_iter()
        .map(|q| quality::QualityItem {
            id: q.id,
            category: q.category,
            answer: "private-answer".into(),
            passed: true,
            output_tokens: Some(1),
            ..Default::default()
        })
        .collect();
    change(&mut items);
    observe(
        &mut r,
        items
            .iter()
            .filter(|i| i.output_tokens.is_some() || !i.answer.is_empty())
            .count(),
    );
    r.quality = Some(quality::summarize(items, 1.0));
    r
}

fn quality_example(n: u32) -> BenchResult {
    quality_run(n, |items| {
        items[0].passed = false;
        items[0].problem = Some("private-problem (hit the output cap)".into());
        items[1].passed = n == 2;
        if n == 2 {
            items[2].passed = false;
            items[2].answer.clear();
        }
        if n == 4 {
            items[3].passed = false;
            items[3].output_tokens = None;
            items[3].answer.clear();
            items[3].problem = Some("request failed: /private/api/secret".into());
            items.pop();
        }
    })
}

fn tool_run(n: u32) -> BenchResult {
    let mut r = base(n, "tool-check", toolcheck::TOOLCHECK_VERSION);
    let mut items = vec![];
    for mode in toolcheck::MODES {
        for (i, task) in toolcheck::TASKS.iter().enumerate() {
            let passed = match i {
                0 => mode == "all",
                1 => mode == "loadout",
                2 => false,
                _ => true,
            };
            items.push(toolcheck::ToolCheckItem {
                task: task.id.into(),
                mode: mode.into(),
                answer: "private-answer".into(),
                passed,
                invalid_calls: 2,
                repeated_failures: 3,
                text_tool_call: true,
                ..Default::default()
            });
        }
    }
    observe(&mut r, items.len());
    r.tool_check = Some(toolcheck::summarize(items, 1.0));
    if n == 4 {
        r.validity = Validity::Noisy;
    }
    r
}

fn code_run(n: u32, passes: u32) -> BenchResult {
    let mut r = base(n, "code-check", codecheck::CODECHECK_VERSION);
    let mut items = vec![];
    for (i, task) in codecheck::tasks::tasks().into_iter().enumerate() {
        for pass in 1..=passes {
            let solved = i > 1 || i == 0 && pass == 1;
            items.push(codecheck::CodeCheckItem {
                task: task.id.clone(),
                title: "private-title".into(),
                kind: task.kind.clone(),
                pass,
                solved,
                hidden_total: if i == 1 && n == 4 { 0 } else { 2 },
                hidden_passed: if solved { 2 } else { 0 },
                files_changed: if solved {
                    vec!["private-file".into()]
                } else {
                    vec![]
                },
                tool_calls: 1,
                failed_calls: (!solved) as u32,
                ..Default::default()
            });
        }
    }
    observe(&mut r, items.len());
    r.code_check = Some(codecheck::summarize(items, passes, 1.0));
    r
}

fn analyze(history: &[BenchResult]) -> Study {
    study(history, &history.last().unwrap().id, 5, false).unwrap()
}

#[test]
fn requires_three_trials_and_marks_repeated_misses_separately_from_changes() {
    let runs: Vec<_> = (1..=3).map(quality_example).collect();
    let short = analyze(&runs[..2]);
    assert!(
        short
            .rows
            .iter()
            .all(|r| r.pattern == Pattern::Insufficient)
    );
    let full = analyze(&runs);
    assert_eq!(full.rows[0].pattern, Pattern::Misses);
    assert_eq!(full.rows[0].flags.capped, 3);
    assert_eq!(full.rows[1].pattern, Pattern::Changes);
    assert_eq!(full.rows[1].missed, 2);
    assert_eq!(full.rows[2].pattern, Pattern::Insufficient);
    assert_eq!(full.rows[3].pattern, Pattern::Passes);
    assert_eq!(full.groups.iter().map(|g| g.recurring).sum::<u32>(), 2);
    assert_eq!(full.groups.iter().map(|g| g.unstable).sum::<u32>(), 1);
}

#[test]
fn preserves_missing_failed_and_blank_without_counting_them_as_wrong() {
    let runs: Vec<_> = (1..=4).map(quality_example).collect();
    let full = analyze(&runs);
    assert_eq!(full.counts.failed, 1);
    assert_eq!(full.counts.missing, 1);
    assert_eq!(full.counts.empty, 1);
    assert_eq!(full.counts.wrong, 7);
    assert!(!full.trials[3].clean);
    assert_eq!(full.rows[0].graded, 3);
    assert_eq!(full.rows[3].pattern, Pattern::Passes);
    let clean = study(&runs, &runs[3].id, 3, true).unwrap();
    assert_eq!(clean.trials.len(), 3);
    assert_eq!(clean.skipped[&Reason::Diagnostic], 1);
    assert_eq!(clean.counts.failed, 0);
    assert_eq!(clean.counts.empty, 1);
    assert_eq!(clean.counts.wrong, 5);
    assert!(clean.trials.iter().all(|t| !t.anchor));
}

#[test]
fn handles_complete_and_truncated_whitespace_differently() {
    let r = quality_run(1, |items| {
        items[0].passed = false;
        items[0].answer = " ".repeat(200);
        items[1].passed = false;
        items[1].answer = " \n".into();
    });
    let full = analyze(&[r]);
    assert_eq!(full.counts.empty, 1);
    assert_eq!(full.counts.wrong, 1);
}

#[test]
fn reports_paired_tool_modes_only_on_complete_valid_trials() {
    let runs: Vec<_> = (1..=4).map(tool_run).collect();
    let full = analyze(&runs);
    let pairs = full.tool_pairs.unwrap();
    assert_eq!(
        (pairs.all_only, pairs.loadout_only, pairs.neither),
        (3, 3, 3)
    );
    assert_eq!(pairs.both, (toolcheck::TASKS.len() as u32 - 3) * 3);
    assert_eq!(pairs.excluded, toolcheck::TASKS.len() as u32);
    assert_eq!(full.rows[0].flags.invalid_call, 0);
    let flags = full.rows[1].flags;
    assert_eq!(
        (flags.invalid_call, flags.text_call, flags.repeated_call),
        (4, 4, 4)
    );
}

#[test]
fn code_passes_cannot_inflate_trial_counts_and_skipped_grades_are_separate() {
    let runs: Vec<_> = (1..=4).map(|n| code_run(n, 2)).collect();
    let short = analyze(&runs[..2]);
    assert_eq!(short.rows[0].pattern, Pattern::Insufficient);
    let full = analyze(&runs);
    assert_eq!(full.rows[0].pattern, Pattern::Split);
    assert_eq!((full.rows[0].graded, full.rows[0].split), (3, 3));
    assert_eq!(full.rows[1].pattern, Pattern::Misses);
    assert_eq!(full.counts.ungraded, 2);
    assert_eq!(full.by_pass[1].wrong, 7);
    assert_eq!(full.by_pass[0].wrong, 3);
    assert_eq!(full.by_pass[1].ungraded, 1);
    let flags = full.rows[0].flags;
    assert_eq!(
        (flags.no_edits, flags.no_tests, flags.failed_call),
        (4, 4, 4)
    );
}

#[test]
fn excludes_other_versions_targets_and_recorded_setups() {
    let mut runs: Vec<_> = (1..=9).map(|n| code_run(n, 2)).collect();
    runs[0].engine_version = None;
    runs[1].endpoint = "lan".into();
    runs[2].model = "other".into();
    runs[3].code_check.as_mut().unwrap().context = Some(32768);
    runs[4] = code_run(5, 1);
    runs[5].code_check.as_mut().unwrap().version = "other".into();
    runs[6].settings_not_verified = true;
    runs[7].source = Some("imported".into());
    let full = analyze(&runs);
    assert_eq!(full.trials.len(), 1);
    assert_eq!(full.skipped[&Reason::Version], 2);
    assert_eq!(full.skipped[&Reason::Settings], 3);
    assert_eq!(full.skipped[&Reason::Target], 2);
    assert_eq!(full.skipped[&Reason::Passes], 1);
}

#[test]
fn excludes_forced_mixed_asymmetric_or_unverifiable_thinking() {
    let mut runs: Vec<_> = (1..=7).map(tool_run).collect();
    runs[0].thinking_forced = true;
    runs[1].thinking_requested = "on".into();
    runs[2].thinking_observed = None;
    runs[3].tool_check.as_mut().unwrap().items[0].thinking_signals = vec!["private-signal".into()];
    runs[4].thinking = "default".into();
    runs[5].thinking_observed.as_mut().unwrap().state = "mixed".into();
    let full = analyze(&runs);
    assert_eq!(full.skipped[&Reason::Thinking], 6);
    assert_eq!(full.trials.len(), 1);
    for r in &runs[..6] {
        assert!(study(&runs, &r.id, 3, false).is_err());
    }
}

#[test]
fn keeps_reported_slots_separate_from_profile_assumptions() {
    let mut r = tool_run(1);
    let mut state = snapshot::EngineSnapshot {
        source: "profile".into(),
        parallel: Some(4),
        ..Default::default()
    };
    r.engine_state = Some(state.clone());
    let assumed = analyze(&[r.clone()]);
    assert_eq!(assumed.slots, Some(4));
    assert!(!assumed.reported_slots);
    state.source = "llamacpp-props".into();
    r.engine_state = Some(state);
    let reported = analyze(&[r.clone()]);
    assert!(reported.reported_slots);
    let mut partial = r.clone();
    partial
        .engine_state
        .as_mut()
        .unwrap()
        .provenance
        .insert("context".into(), snapshot::Provenance::Engine);
    assert!(!analyze(&[partial]).reported_slots);
    let mut other = tool_run(2);
    other.engine_state = r.engine_state.clone();
    other.engine_state.as_mut().unwrap().parallel = Some(2);
    assert_eq!(analyze(&[r, other]).skipped[&Reason::Settings], 1);
}

#[test]
fn rejects_noncanonical_duplicate_and_inconsistent_task_data() {
    let mut r = quality_example(1);
    r.quality.as_mut().unwrap().items[0].id = "private-entry".into();
    assert!(study(&[r.clone()], &r.id, 3, false).is_err());
    let duplicate = quality_run(2, |items| items.push(items[0].clone()));
    assert!(study(&[duplicate.clone()], &duplicate.id, 3, false).is_err());
    let mut code = code_run(3, 2);
    code.code_check.as_mut().unwrap().items[0].pass = 0;
    assert!(study(&[code.clone()], &code.id, 3, false).is_err());
    let mut tool = tool_run(1);
    tool.tool_check.as_mut().unwrap().modes[0].invalid_calls += 1;
    assert!(study(&[tool.clone()], &tool.id, 3, false).is_err());
}

#[test]
fn uses_earlier_distinct_times_and_ids_only_and_bounds_window() {
    let mut runs: Vec<_> = (1..=7).map(tool_run).collect();
    runs[2].created_at = runs[3].created_at.clone();
    runs[1].id = runs[0].id.clone();
    assert!(study(&runs, &runs[1].id, 3, false).is_err());
    assert!(study(&runs, &runs[5].id, 4, false).is_err());
    let full = study(&runs, &runs[5].id, 3, false).unwrap();
    assert_eq!(full.trials.len(), 3);
    assert!(full.trials[0].time.starts_with("2026-01-04"));
    assert!(full.trials[2].anchor);
    assert_eq!(full.skipped[&Reason::Duplicate], 3);
}

#[test]
fn projects_only_canonical_item_names_and_counts_without_sensitive_content() {
    for report in [
        analyze(&[quality_example(4)]),
        analyze(&[tool_run(1)]),
        analyze(&[code_run(2, 2)]),
    ] {
        let wire = serde_json::to_string(&report).unwrap();
        for value in ["private", "loopback", "secret"] {
            assert!(!wire.contains(value));
        }
        assert!(!report.markdown.contains("2026-"));
        assert!(!report.markdown.contains(&report.rows[0].task));
        assert!(report.markdown.contains("specific built-in checks"));
    }
}
#[test]
fn malformed_out_of_scope_and_deleted_anchors_have_no_content_fallback() {
    for (endpoint, model) in [
        ("lan", "private-model"),
        ("loopback:0", "private-model"),
        ("loopback:1234", "m:cloud"),
        ("loopback:1234", ""),
    ] {
        let mut run = tool_run(1);
        run.endpoint = endpoint.into();
        run.model = model.into();
        let err = study(&[run.clone()], &run.id, 3, false)
            .unwrap_err()
            .to_string();
        assert!(!err.contains("private"));
    }
    let mut run = tool_run(1);
    run.created_at.clear();
    assert!(study(&[run.clone()], &run.id, 3, false).is_err());
    assert!(study(&[], "private-id", 5, false).is_err());
}

#[test]
fn valid_only_mode_may_have_no_trials() {
    let mut r = tool_run(1);
    r.validity = Validity::Invalid;
    let id = r.id.clone();
    let report = study(&[r], &id, 3, true).unwrap();
    assert!(report.trials.is_empty());
    assert_eq!(report.skipped[&Reason::Diagnostic], 1);
    assert!(
        report
            .rows
            .iter()
            .all(|r| r.pattern == Pattern::Insufficient)
    );
}

#[test]
fn accepts_consistently_reported_thinking_when_requested_or_left_to_engine() {
    for requested in ["on", "default"] {
        let mut r = tool_run(1);
        r.thinking = requested.into();
        r.thinking_requested = requested.into();
        let items = &mut r.tool_check.as_mut().unwrap().items;
        for item in items.iter_mut() {
            item.thinking_signals = vec!["private-signal".into()];
        }
        let obs = thinking::observe(items.iter().map(|x| (x.thinking_signals.as_slice(), 0, 0)));
        r.set_observed(obs);
        let report = analyze(&[r]);
        assert_eq!(report.observed, "on");
        assert_eq!(report.requested, requested);
        assert!(
            !serde_json::to_string(&report)
                .unwrap()
                .contains("private-signal")
        );
    }
}

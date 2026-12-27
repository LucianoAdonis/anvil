use super::{Bank, Counts, Flags, Grid, Group, Kind, Outcome, Pattern, Row, Study, ToolPairs};
use crate::bench::toolcheck;
use std::collections::BTreeMap;
use std::fmt::Write;

impl Flags {
    fn add(&mut self, other: Flags) {
        self.capped += other.capped;
        self.text_call += other.text_call;
        self.invalid_call += other.invalid_call;
        self.repeated_call += other.repeated_call;
        self.no_edits += other.no_edits;
        self.no_tests += other.no_tests;
        self.failed_call += other.failed_call;
    }
}

fn tool_pairs(study: &Study) -> ToolPairs {
    use Outcome::{Passed, Wrong};
    let mut pairs = ToolPairs::default();
    for task in toolcheck::TASKS {
        let mode = |mode: &str| {
            study
                .rows
                .iter()
                .find(|r| r.task == task.id && r.group == mode)
        };
        let (Some(all), Some(loadout)) = (mode("all"), mode("loadout")) else {
            continue;
        };
        for (i, trial) in study.trials.iter().enumerate() {
            let counter = match (trial.clean, all.outcomes[i][0], loadout.outcomes[i][0]) {
                (true, Passed, Passed) => &mut pairs.both,
                (true, Wrong, Wrong) => &mut pairs.neither,
                (true, Passed, Wrong) => &mut pairs.all_only,
                (true, Wrong, Passed) => &mut pairs.loadout_only,
                _ => &mut pairs.excluded,
            };
            *counter += 1;
        }
    }
    pairs
}

pub(super) fn fill(study: &mut Study, bank: &Bank, grids: &[Grid]) {
    use Outcome::{Passed, Wrong};
    let mut groups = BTreeMap::new();
    if bank.kind == Kind::Code {
        study.by_pass = vec![Counts::default(); bank.passes as usize];
    }
    for (i, (group, task)) in bank.keys.iter().enumerate() {
        let totals = groups.entry(group).or_insert_with(|| Group {
            group: group.clone(),
            tasks: 0,
            recurring: 0,
            unstable: 0,
            counts: Counts::default(),
        });
        let mut row = Row {
            task: task.clone(),
            group: group.clone(),
            flags: Flags::default(),
            outcomes: Vec::new(),
            graded: 0,
            missed: 0,
            split: 0,
            pattern: Pattern::Insufficient,
        };
        for (trial, grid) in study.trials.iter().zip(grids) {
            let attempts = &grid[i];
            for (pass, attempt) in attempts.iter().enumerate() {
                study.counts.record(attempt.outcome);
                totals.counts.record(attempt.outcome);
                if let Some(counts) = study.by_pass.get_mut(pass) {
                    counts.record(attempt.outcome);
                }
                if matches!(attempt.outcome, Wrong | Outcome::Empty) {
                    row.flags.add(attempt.flags);
                }
            }
            let outcomes: Vec<_> = attempts.iter().map(|v| v.outcome).collect();
            if trial.clean && outcomes.iter().all(|v| matches!(v, Passed | Wrong)) {
                row.graded += 1;
                row.missed += outcomes.contains(&Wrong) as u32;
                row.split += (outcomes.contains(&Wrong) && outcomes.contains(&Passed)) as u32;
            }
            row.outcomes.push(outcomes);
        }
        totals.tasks += 1;
        if row.graded >= 3 {
            row.pattern = if row.split > 0 {
                Pattern::Split
            } else if row.missed == 0 {
                Pattern::Passes
            } else if row.graded == row.missed {
                Pattern::Misses
            } else {
                Pattern::Changes
            };
            totals.recurring += (row.missed >= 2) as u32;
            totals.unstable += matches!(row.pattern, Pattern::Split | Pattern::Changes) as u32;
        }
        study.rows.push(row);
    }
    study.groups = groups.into_values().collect();
    if bank.kind == Kind::Tool {
        study.tool_pairs = Some(tool_pairs(study));
    }
    study.markdown = markdown(study);
}

// Only fixed descriptions, bank-defined group names and numbers leave the
// local review. No model, machine, timestamp, free text, or stored identifiers.
fn markdown(study: &Study) -> String {
    let kind = match study.kind {
        Kind::Quality => "Quality",
        Kind::Code => "Code",
        Kind::Tool => "Tool",
    };
    let clean = study.trials.iter().filter(|t| t.clean).count();
    let mut out = format!(
        "# Anvil {kind} check study\n\n{} saved trials, {clean} valid and complete. {} pass(es) per item.\n\n",
        study.trials.len(),
        study.passes
    );
    out.push_str("These counts describe specific built-in checks on one recorded setup. Repeated tasks are not independent samples. Actual settings and identical weights cannot be guaranteed.\n\n");
    out.push_str("Attempt counts include diagnostic trials. Recurrence needs a miss in at least two of three or more eligible graded trials per item. Variable items include split code passes. Missing items, request failures, blank quality answers and unchecked tests do not count as wrong.\n\n");
    out.push_str("| Group | Items | Passed | Wrong | Blank | Requests failed | Missing | Ungraded | Recurring | Variable |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n");
    for group in &study.groups {
        let c = group.counts;
        let _ = writeln!(
            out,
            "| {} | {} | {} | {} | {} | {} | {} | {} | {} | {} |",
            group.group,
            group.tasks,
            c.passed,
            c.wrong,
            c.empty,
            c.failed,
            c.missing,
            c.ungraded,
            group.recurring,
            group.unstable
        );
    }
    let insufficient = study
        .rows
        .iter()
        .filter(|r| r.pattern == Pattern::Insufficient)
        .count();
    let _ = writeln!(
        out,
        "\n{insufficient} items lacked three graded trials. Only valid, complete trials contribute to patterns."
    );
    if let Some(p) = &study.tool_pairs {
        let _ = writeln!(
            out,
            "\nPaired tool tasks · {} passed both modes, {} all tools only, {} loadout only, {} neither, {} excluded.",
            p.both, p.all_only, p.loadout_only, p.neither, p.excluded
        );
    }
    out
}

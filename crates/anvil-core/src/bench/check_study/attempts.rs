//! Reconstruct the expected grid from the built-in versioned task banks.
//! No stored prompt, answer, task name or error text is returned to the UI.
use super::{Counts, Flags, Kind, Outcome, Reason};
use crate::bench::{BenchResult, codecheck, quality, thinking, toolcheck};
use std::collections::{BTreeMap, BTreeSet};

pub type Key = (String, String);
pub type Grid = Vec<Vec<Attempt>>;

#[derive(Clone, Copy, Default)]
pub struct Attempt {
    pub outcome: Outcome,
    pub flags: Flags,
}

pub struct Bank {
    pub kind: Kind,
    pub keys: Vec<Key>,
    pub passes: u32,
}

impl Bank {
    pub fn for_result(r: &BenchResult) -> Result<Self, Reason> {
        let kind = match r.run_type.as_str() {
            "quality" => Kind::Quality,
            "tool-check" => Kind::Tool,
            "code-check" => Kind::Code,
            _ => return Err(Reason::Version),
        };
        let mut passes = 1;
        let keys = match kind {
            Kind::Quality => quality::questions()
                .into_iter()
                .map(|q| (q.category, q.id))
                .collect(),
            Kind::Tool => toolcheck::MODES
                .into_iter()
                .flat_map(|m| {
                    toolcheck::TASKS
                        .iter()
                        .map(move |t| (m.into(), t.id.into()))
                })
                .collect(),
            Kind::Code => {
                passes = r.code_check.as_ref().map_or(0, |c| c.passes);
                if !(1..=codecheck::MAX_PASSES).contains(&passes) {
                    return Err(Reason::Passes);
                }
                codecheck::tasks::tasks()
                    .into_iter()
                    .map(|t| (t.kind, t.id))
                    .collect()
            }
        };
        Ok(Self { kind, keys, passes })
    }

    pub fn version(&self) -> &'static str {
        match self.kind {
            Kind::Quality => quality::QUALITY_VERSION,
            Kind::Tool => toolcheck::TOOLCHECK_VERSION,
            Kind::Code => codecheck::CODECHECK_VERSION,
        }
    }

    pub fn read(&self, r: &BenchResult) -> Result<Grid, Reason> {
        use Outcome::{Empty, Failed, Missing, Passed, Ungraded, Wrong};
        if r.suite != self.version()
            || [
                r.quality.is_some(),
                r.code_check.is_some(),
                r.tool_check.is_some(),
            ]
            .into_iter()
            .filter(|v| *v)
            .count()
                != 1
        {
            return Err(Reason::Version);
        }
        let mut grid = vec![vec![Attempt::default(); self.passes as usize]; self.keys.len()];
        let mut record = |group: &str,
                          task: &str,
                          pass: u32,
                          outcome: Outcome,
                          flags: Flags|
         -> Result<(), Reason> {
            let row = self
                .keys
                .iter()
                .position(|(g, t)| group == g && task == t)
                .ok_or(Reason::Items)?;
            if pass == 0 || pass > self.passes {
                return Err(Reason::Items);
            }
            let cell = &mut grid[row][pass as usize - 1];
            if cell.outcome != Missing {
                return Err(Reason::Items);
            }
            *cell = Attempt { outcome, flags };
            Ok(())
        };
        let failed = |p: &Option<String>| {
            p.as_deref()
                .is_some_and(|s| s.starts_with("request failed"))
        };
        let mut observations = Vec::new();
        let error_count;
        match self.kind {
            Kind::Quality => {
                let q = r
                    .quality
                    .as_ref()
                    .filter(|q| q.version == self.version())
                    .ok_or(Reason::Version)?;
                let mut by = BTreeMap::<String, quality::CategoryScore>::new();
                let mut passed = 0;
                for i in &q.items {
                    let request_failed = failed(&i.problem);
                    // Only the first 200 characters survive. A whitespace-only prefix
                    // at that boundary cannot establish that the full answer was blank.
                    let blank = i.answer.trim().is_empty() && i.answer.chars().count() < 200;
                    if i.passed && (request_failed || blank) {
                        return Err(Reason::Items);
                    }
                    let outcome = if request_failed {
                        Failed
                    } else if i.passed {
                        Passed
                    } else if blank {
                        Empty
                    } else {
                        Wrong
                    };
                    let capped = !request_failed
                        && i.problem
                            .as_deref()
                            .is_some_and(|s| s.ends_with("(hit the output cap)"));
                    record(
                        &i.category,
                        &i.id,
                        1,
                        outcome,
                        Flags {
                            capped: capped as u32,
                            ..Default::default()
                        },
                    )?;
                    if i.output_tokens.is_some() || !i.answer.is_empty() {
                        if request_failed {
                            return Err(Reason::Items);
                        }
                        observations.push(i.thinking_signals.as_slice());
                    } else if !i.thinking_signals.is_empty() {
                        return Err(Reason::Thinking);
                    }
                    let category = by.entry(i.category.clone()).or_default();
                    category.total += 1;
                    category.passed += i.passed as u32;
                    passed += i.passed as u32;
                }
                if q.questions as usize != q.items.len()
                    || q.passed != passed
                    || q.by_category != by
                {
                    return Err(Reason::Items);
                }
                error_count = q.errors;
            }
            Kind::Tool => {
                let t = r
                    .tool_check
                    .as_ref()
                    .filter(|t| t.version == self.version())
                    .ok_or(Reason::Version)?;
                for i in &t.items {
                    let request_failed = failed(&i.problem);
                    if i.passed && request_failed {
                        return Err(Reason::Items);
                    }
                    let outcome = if request_failed {
                        Failed
                    } else if i.passed {
                        Passed
                    } else {
                        Wrong
                    };
                    let flags = Flags {
                        invalid_call: (i.invalid_calls > 0) as u32,
                        repeated_call: (i.repeated_failures > 0) as u32,
                        text_call: i.text_tool_call as u32,
                        ..Default::default()
                    };
                    record(&i.mode, &i.task, 1, outcome, flags)?;
                    if !request_failed {
                        observations.push(i.thinking_signals.as_slice());
                    } else if !i.thinking_signals.is_empty() {
                        return Err(Reason::Thinking);
                    }
                }
                if t.modes.len() != toolcheck::MODES.len() {
                    return Err(Reason::Items);
                }
                for mode in toolcheck::MODES {
                    let score = t
                        .modes
                        .iter()
                        .find(|m| m.mode == mode)
                        .ok_or(Reason::Items)?;
                    let rows = t.items.iter().filter(|i| i.mode == mode);
                    if score.total as usize != rows.clone().count()
                        || score.passed as usize != rows.clone().filter(|i| i.passed).count()
                        || score.text_tool_calls as usize
                            != rows.clone().filter(|i| i.text_tool_call).count()
                        || score.invalid_calls as u64
                            != rows.map(|i| i.invalid_calls as u64).sum::<u64>()
                    {
                        return Err(Reason::Items);
                    }
                }
                error_count = t.errors;
            }
            Kind::Code => {
                let c = r
                    .code_check
                    .as_ref()
                    .filter(|c| c.version == self.version())
                    .ok_or(Reason::Version)?;
                if c.passes != self.passes {
                    return Err(Reason::Passes);
                }
                let mut ids = BTreeSet::new();
                for i in &c.items {
                    if i.request_failed != failed(&i.problem)
                        || i.hidden_passed > i.hidden_total
                        || i.solved
                            && (i.request_failed
                                || i.hidden_total == 0
                                || i.hidden_passed != i.hidden_total)
                    {
                        return Err(Reason::Items);
                    }
                    let outcome = if i.request_failed {
                        Failed
                    } else if i.solved {
                        Passed
                    } else if i.hidden_total == 0 {
                        Ungraded
                    } else {
                        Wrong
                    };
                    let flags = Flags {
                        no_edits: i.files_changed.is_empty() as u32,
                        no_tests: (i.test_runs == 0) as u32,
                        failed_call: (i.failed_calls > 0) as u32,
                        ..Default::default()
                    };
                    record(&i.kind, &i.task, i.pass, outcome, flags)?;
                    ids.insert(&i.task);
                    if !i.request_failed {
                        observations.push(i.thinking_signals.as_slice());
                    } else if !i.thinking_signals.is_empty() {
                        return Err(Reason::Thinking);
                    }
                }
                let mut solved = 0;
                let mut sometimes = 0;
                for id in &ids {
                    let rows = c.items.iter().filter(|i| &i.task == *id);
                    let n = rows.clone().count();
                    let good = rows.filter(|i| i.solved).count();
                    solved += (good == n) as u32;
                    sometimes += (good != 0 && good < n) as u32;
                }
                if c.tasks as usize != ids.len()
                    || c.solved != solved
                    || c.sometimes != sometimes
                    || c.tool_calls as u64
                        != c.items.iter().map(|i| i.tool_calls as u64).sum::<u64>()
                    || c.failed_calls as u64
                        != c.items.iter().map(|i| i.failed_calls as u64).sum::<u64>()
                {
                    return Err(Reason::Items);
                }
                error_count = c.errors;
            }
        }
        let counts = Counts::from_grid(&grid);
        if counts.failed != error_count {
            return Err(Reason::Items);
        }
        let observed = thinking::observe(observations.into_iter().map(|s| (s, 0, 0)));
        if !matches!(observed.state.as_str(), "on" | "off")
            || r.thinking_observed.as_ref() != Some(&observed)
            || r.thinking_forced
            || (!r.thinking_requested.is_empty() && r.thinking_requested != r.thinking)
            || (r.thinking != "default" && r.thinking != observed.state)
        {
            return Err(Reason::Thinking);
        }
        Ok(grid)
    }
}

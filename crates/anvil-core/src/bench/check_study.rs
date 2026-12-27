//! Retrospective of built-in local checks. The selected run anchors one
//! recorded setup. A study never compares engines or replays model content.
use super::{BenchResult, RESULT_SCHEMA, Validity, snapshot};
use crate::{Error, Result};
use chrono::{DateTime, Utc};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

mod attempts;
mod summarize;
#[cfg(test)]
mod tests;
use attempts::{Bank, Grid};

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Quality,
    Tool,
    Code,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Duplicate,
    Version,
    Target,
    Settings,
    Passes,
    Thinking,
    Items,
    Diagnostic,
    Older,
}

#[derive(Clone, Copy, Default, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Passed,
    Wrong,
    Empty,
    Failed,
    Ungraded,
    #[default]
    Missing,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Counts {
    pub passed: u32,
    pub wrong: u32,
    pub empty: u32,
    pub failed: u32,
    pub ungraded: u32,
    pub missing: u32,
}

impl Counts {
    fn record(&mut self, outcome: Outcome) {
        let field = match outcome {
            Outcome::Passed => &mut self.passed,
            Outcome::Wrong => &mut self.wrong,
            Outcome::Empty => &mut self.empty,
            Outcome::Failed => &mut self.failed,
            Outcome::Ungraded => &mut self.ungraded,
            Outcome::Missing => &mut self.missing,
        };
        *field += 1;
    }

    fn from_grid(grid: &Grid) -> Self {
        let mut counts = Self::default();
        for value in grid.iter().flatten() {
            counts.record(value.outcome);
        }
        counts
    }
}

/// Flags count affected wrong or blank attempts only. They can overlap.
#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Flags {
    pub capped: u32,
    pub text_call: u32,
    pub invalid_call: u32,
    pub repeated_call: u32,
    pub no_edits: u32,
    pub no_tests: u32,
    pub failed_call: u32,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Pattern {
    Passes,
    Misses,
    Changes,
    Split,
    Insufficient,
}

#[derive(Debug, Serialize)]
pub struct Row {
    /// Identifiers are always copied from the built-in bank, never the saved file.
    pub task: String,
    pub group: String,
    pub flags: Flags,
    /// Distinct clean runs, not the number of passes.
    pub graded: u32,
    pub missed: u32,
    pub split: u32,
    pub pattern: Pattern,
    pub outcomes: Vec<Vec<Outcome>>,
}

#[derive(Debug, Serialize)]
pub struct Group {
    pub group: String,
    pub tasks: u32,
    pub recurring: u32,
    pub unstable: u32,
    pub counts: Counts,
}

#[derive(Debug, Default, Serialize)]
pub struct ToolPairs {
    pub both: u32,
    pub neither: u32,
    pub loadout_only: u32,
    pub all_only: u32,
    pub excluded: u32,
}

#[derive(Debug, Serialize)]
pub struct Trial {
    pub time: String,
    pub validity: Validity,
    pub clean: bool,
    pub anchor: bool,
    pub counts: Counts,
}

#[derive(Debug, Serialize)]
pub struct Study {
    pub kind: Kind,
    pub requested: String,
    pub observed: String,
    pub slots: Option<u32>,
    pub reported_slots: bool,
    pub build_known: bool,
    pub passes: u32,
    pub trials: Vec<Trial>,
    pub skipped: BTreeMap<Reason, u32>,
    pub rows: Vec<Row>,
    pub groups: Vec<Group>,
    pub counts: Counts,
    pub tool_pairs: Option<ToolPairs>,
    pub by_pass: Vec<Counts>,
    /// Counts only. No dates, per-run results, item IDs, machine or model details.
    pub markdown: String,
}

fn invalid(message: &'static str) -> Error {
    Error::Invalid(message.into())
}

fn at(r: &BenchResult) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(&r.created_at)
        .ok()
        .map(|t| t.to_utc())
}

fn eligible(r: &BenchResult, base: &BenchResult) -> std::result::Result<(), Reason> {
    if r.schema != RESULT_SCHEMA
        || r.source.as_deref().is_some_and(|s| s != "anvil")
        || r.run_type != base.run_type
        || r.suite != base.suite
        || r.anvil_version != base.anvil_version
    {
        return Err(Reason::Version);
    }
    let local = r
        .endpoint
        .strip_prefix("loopback:")
        .and_then(|port| port.parse::<u16>().ok())
        .is_some_and(|p| p != 0);
    if !local
        || r.endpoint != base.endpoint
        || r.engine != base.engine
        || r.model != base.model
        || r.model.trim().is_empty()
        || crate::profiles::is_quick_launch(&r.model)
        || crate::engines::is_cloud_tag(&r.model)
    {
        return Err(Reason::Target);
    }
    if r.thinking != base.thinking
        || r.thinking_observed.as_ref().map(|o| &o.state)
            != base.thinking_observed.as_ref().map(|o| &o.state)
    {
        return Err(Reason::Thinking);
    }
    let conflicting =
        r.engine_state
            .as_ref()
            .zip(r.profile.as_ref())
            .is_some_and(|(state, profile)| {
                !snapshot::mismatches(
                    state,
                    profile,
                    r.thinking_observed.as_ref().map(|o| o.state.as_str()),
                )
                .is_empty()
            });
    if conflicting
        || r.settings_not_verified
        || !r.settings_mismatch.is_empty()
        || r.engine_version != base.engine_version
        || r.engine_state != base.engine_state
        || r.profile != base.profile
        || r.hardware != base.hardware
        || r.code_check.as_ref().and_then(|c| c.context)
            != base.code_check.as_ref().and_then(|c| c.context)
    {
        return Err(Reason::Settings);
    }
    Ok(())
}

fn rejected(reason: Reason) -> Error {
    invalid(match reason {
        Reason::Target => "Choose a saved local check with a model identifier and loopback port.",
        Reason::Settings => {
            "This check has conflicting setup information. Choose a verified setup."
        }
        Reason::Thinking => "The recorded thinking request or observation cannot be corroborated.",
        Reason::Items => "The saved task records or totals do not match this check.",
        _ => "Choose a check saved by Anvil with a supported task version and pass count.",
    })
}

/// Include the selected trial and earlier trials through its date, in ascending
/// time order. Repeated IDs or timestamps do not establish separate trials.
pub fn study(history: &[BenchResult], id: &str, limit: usize, clean_only: bool) -> Result<Study> {
    if !matches!(limit, 3 | 5 | 10 | 20) {
        return Err(invalid("Choose 3, 5, 10 or 20 trials."));
    }
    let mut anchors = history.iter().filter(|r| r.id == id);
    let base = anchors
        .next()
        .ok_or_else(|| invalid("This check is no longer available. Reopen the saved results."))?;
    if id.trim().is_empty() || anchors.next().is_some() {
        return Err(invalid("The selected check has no unique ID."));
    }
    let end = at(base).ok_or_else(|| invalid("This check has no reliable date."))?;
    eligible(base, base).map_err(rejected)?;
    let bank = Bank::for_result(base).map_err(rejected)?;
    let mut ids = BTreeMap::new();
    for r in history {
        *ids.entry(&r.id).or_insert(0_u32) += 1;
    }
    let mut candidates: Vec<_> = history
        .iter()
        .filter(|r| r.run_type == base.run_type)
        .filter_map(|r| at(r).filter(|t| t <= &end).map(|t| (t, r)))
        .collect();
    candidates.sort_by_key(|(t, r)| (std::cmp::Reverse(*t), r.id != id));
    let mut dates = BTreeSet::new();
    let mut skipped = BTreeMap::new();
    let mut trials = Vec::new();
    let mut grids = Vec::new();
    for (time, r) in candidates {
        let result = (|| {
            eligible(r, base)?;
            if r.id.trim().is_empty() || ids[&r.id] != 1 || dates.contains(&time) {
                return Err(Reason::Duplicate);
            }
            if trials.len() == limit {
                return Err(Reason::Older);
            }
            let grid = bank.read(r)?;
            let counts = Counts::from_grid(&grid);
            let clean = r.validity == Validity::Valid
                && counts.failed + counts.missing + counts.ungraded == 0;
            if !clean && clean_only {
                return Err(Reason::Diagnostic);
            }
            dates.insert(time);
            trials.push(Trial {
                time: time.to_rfc3339(),
                validity: r.validity,
                clean,
                anchor: r.id == id,
                counts,
            });
            grids.push(grid);
            Ok(())
        })();
        if let Err(reason) = result {
            if r.id == id && reason != Reason::Diagnostic {
                return Err(rejected(reason));
            }
            *skipped.entry(reason).or_default() += 1;
        }
    }
    trials.reverse();
    grids.reverse();
    let reported = base
        .engine_state
        .as_ref()
        .filter(|s| {
            if !s.provenance.is_empty() {
                return s.provenance_of("slots") == Some(snapshot::Provenance::Engine);
            }
            matches!(
                s.source.as_str(),
                "llamacpp-props"
                    | "basalt-props"
                    | "lmstudio-api"
                    | "ollama-ps"
                    | "magnitude-models"
            )
        })
        .and_then(|s| s.reported_parallel())
        .filter(|v| *v > 0);
    let assumed = base
        .engine_state
        .as_ref()
        .and_then(|s| {
            s.assumed
                .parallel
                .or_else(|| (s.source == "profile").then_some(s.parallel).flatten())
        })
        .or_else(|| base.profile.as_ref().and_then(|p| p.parallel))
        .filter(|v| *v > 0);
    let mut study = Study {
        kind: bank.kind,
        passes: bank.passes,
        requested: base.thinking.clone(),
        observed: base
            .thinking_observed
            .as_ref()
            .map(|o| o.state.clone())
            .unwrap_or_default(),
        slots: reported.or(assumed),
        reported_slots: reported.is_some(),
        build_known: base
            .engine_version
            .as_ref()
            .is_some_and(|v| !v.trim().is_empty()),
        trials,
        skipped,
        rows: vec![],
        groups: vec![],
        counts: Counts::default(),
        by_pass: vec![],
        tool_pairs: None,
        markdown: String::new(),
    };
    summarize::fill(&mut study, &bank, &grids);
    Ok(study)
}

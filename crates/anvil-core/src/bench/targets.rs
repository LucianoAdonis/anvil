//! Check absolute service targets on a single recorded workload, independently
//! of a relative comparison. Every enabled limit must hold on the same request.
use super::{BenchResult, ScenarioResult, Validity, repeat};
use crate::{Error, Result, store::Store};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Targets {
    pub first_ms: Option<f64>,
    pub reply_ms: Option<f64>,
    pub min_tps: Option<f64>,
    pub meet: u32,
    pub scenario: Option<String>,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq, Ord, PartialOrd)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Met,
    Missed,
    Review,
}

#[derive(Serialize, Debug)]
pub struct TargetReport {
    pub targets: Targets,
    pub thinking: String,
    pub slots: Option<u32>,
    pub outcome: Outcome,
    pub reasons: Vec<&'static str>,
    pub rows: Vec<ScenarioCheck>,
}

#[derive(Serialize, Debug)]
pub struct ScenarioCheck {
    pub scenario: String,
    pub concurrency: u32,
    pub attempted: usize,
    pub needed: usize,
    pub matched: usize,
    /// One-based positions in the saved successful request trace. Failures are separate.
    pub misses: Vec<usize>,
    pub missing: Vec<usize>,
    pub errors: usize,
    pub early: usize,
    pub late_first: usize,
    pub late_reply: usize,
    pub slow_decode: usize,
    pub first_p95_ms: Option<f64>,
    pub reply_p95_ms: Option<f64>,
    pub outcome: Outcome,
}

fn invalid(msg: &str) -> Error {
    Error::Invalid(msg.into())
}

/// Nearest rank. Avoid presenting the maximum of a handful of replies as a tail percentile.
fn p95(mut values: Vec<f64>) -> Option<f64> {
    if values.len() < 20 {
        return None;
    }
    values.sort_by(f64::total_cmp);
    Some(values[(95 * values.len()).div_ceil(100) - 1])
}

pub(super) fn close(a: f64, b: f64) -> bool {
    a.is_finite() && b.is_finite() && (a - b).abs() <= a.abs().max(b.abs()).max(1.) * 1e-8
}

pub(super) fn measured_decode(q: &super::metrics::RequestMetrics) -> Option<f64> {
    if q.buffered
        || q.token_source != "usage"
        || q.output_tokens < 2
        || !q.ttft_s.is_finite()
        || q.ttft_s <= 0.
        || q.e2e_s <= q.ttft_s
        || q.decode_tps <= 0.
    {
        return None;
    }
    let rate = (q.output_tokens - 1) as f64 / (q.e2e_s - q.ttft_s);
    (rate > 0. && close(rate, q.decode_tps)).then_some(rate)
}

pub(super) fn snapshot(r: &BenchResult) -> Option<&super::snapshot::EngineSnapshot> {
    r.engine_state.as_ref().filter(|s| {
        !matches!(s.source.trim(), "" | "none" | "profile")
            && (s.provenance.is_empty()
                || s.provenance_of("slots") == Some(super::snapshot::Provenance::Engine))
    })
}

pub(super) fn early(
    q: &super::metrics::RequestMetrics,
    spec: Option<&super::suite::Scenario>,
) -> bool {
    q.ended_early || spec.is_some_and(|sc| super::suite::ended_early(sc, q.output_tokens))
}

fn scenario(
    s: &ScenarioResult,
    t: &Targets,
    blocked: bool,
    spec: Option<&super::suite::Scenario>,
) -> ScenarioCheck {
    let attempted = s.requests.len() + s.errors.len();
    let needed = (attempted * t.meet as usize).div_ceil(100);
    let mut row = ScenarioCheck {
        scenario: s.id.clone(),
        concurrency: s.concurrency,
        attempted,
        needed,
        matched: 0,
        misses: vec![],
        missing: vec![],
        errors: s.errors.len(),
        early: (s.ended_early as usize).max(s.requests.iter().filter(|q| early(q, spec)).count()),
        late_first: 0,
        late_reply: 0,
        slow_decode: 0,
        first_p95_ms: None,
        reply_p95_ms: None,
        outcome: Outcome::Review,
    };
    let mut starts = vec![];
    let mut ends = vec![];
    for (i, q) in s.requests.iter().enumerate() {
        let (first, reply) = (q.ttft_s * 1000., q.e2e_s * 1000.);
        let timed = first.is_finite()
            && first > 0.
            && reply.is_finite()
            && reply >= first
            && q.output_tokens > 0;
        if !timed || early(q, spec) {
            row.missing.push(i + 1);
            continue;
        }
        starts.push(first);
        ends.push(reply);
        let rate = measured_decode(q);
        if t.min_tps.is_some() && rate.is_none() {
            row.missing.push(i + 1);
            continue;
        }
        let late = t.first_ms.is_some_and(|limit| q.ttft_s > limit / 1000.);
        let long = t.reply_ms.is_some_and(|limit| q.e2e_s > limit / 1000.);
        let slow = rate
            .zip(t.min_tps)
            .is_some_and(|(measured, floor)| measured < floor && !close(measured, floor));
        row.late_first += usize::from(late);
        row.late_reply += usize::from(long);
        row.slow_decode += usize::from(slow);
        if late || long || slow {
            row.misses.push(i + 1);
        } else {
            row.matched += 1;
        }
    }
    if starts.len() == attempted && row.early == 0 {
        row.first_p95_ms = p95(starts);
        row.reply_p95_ms = p95(ends);
    }
    if !blocked && row.missing.is_empty() && row.errors == 0 && row.early == 0 {
        row.outcome = if row.matched >= needed {
            Outcome::Met
        } else {
            Outcome::Missed
        };
    }
    row
}

pub fn from_store(store: &Store, id: &str, targets: Targets) -> Result<TargetReport> {
    let r = store
        .result(id)
        .map_err(|_| invalid("This saved run is unavailable. Reopen it from history."))?;
    check(&r, targets)
}

/// Restrict names to the supported suite definitions. Free-form labels, filenames,
/// failure messages, local identifiers and server details never enter this report.
pub fn check(r: &BenchResult, targets: Targets) -> Result<TargetReport> {
    let limits = [targets.first_ms, targets.reply_ms, targets.min_tps];
    if limits.iter().all(Option::is_none)
        || limits
            .iter()
            .flatten()
            .any(|v| !v.is_finite() || *v <= 0. || *v > 1e9)
        || !(1..=100).contains(&targets.meet)
    {
        return Err(invalid(
            "Set at least one positive target up to 1 billion and a whole percentage from 1 to 100.",
        ));
    }
    if !matches!(
        r.run_type.as_str(),
        "suite" | "parallel-sweep" | "thinking-pair"
    ) || r.scenarios.is_empty()
    {
        return Err(invalid(
            "Choose a local speed suite, thinking pair result or parallel sweep.",
        ));
    }
    repeat::recipe(r)?;
    if r.scenarios
        .iter()
        .any(|s| s.requests.is_empty() && s.errors.is_empty())
    {
        return Err(invalid(
            "This run lacks the per-request timings. Use a complete local result.",
        ));
    }
    let slots = snapshot(r)
        .and_then(|e| e.reported_parallel())
        .filter(|n| *n > 0);
    let mut reasons = vec![];
    if r.settings_not_verified || !r.settings_mismatch.is_empty() {
        reasons.push("The engine did not use the expected settings.");
    }
    if r.validity != Validity::Valid {
        reasons.push("The saved run is noisy or invalid.");
    }
    if slots.is_none() {
        reasons.push("The engine did not report a parallel slot count.");
    }
    if !confirmed_thinking(r) {
        reasons.push("The requested thinking state was not confirmed for every recorded reply.");
    }
    let suite = super::suite::suite(&r.suite);
    let rows: Vec<_> = r
        .scenarios
        .iter()
        .filter(|s| targets.scenario.as_ref().is_none_or(|name| *name == s.id))
        .map(|s| {
            scenario(
                s,
                &targets,
                !reasons.is_empty(),
                suite
                    .as_ref()
                    .and_then(|suite| suite.scenarios.iter().find(|sc| sc.id == s.id)),
            )
        })
        .collect();
    let outcome = rows
        .iter()
        .map(|row| row.outcome)
        .max()
        .ok_or_else(|| invalid("That scenario is absent from the saved run."))?;
    Ok(TargetReport {
        targets,
        thinking: r.thinking.clone(),
        slots,
        outcome,
        reasons,
        rows,
    })
}

/// Require consistent requested, observed and per-request evidence before
/// interpreting a saved speed workload as a fixed thinking configuration.
pub(super) fn confirmed_thinking(r: &BenchResult) -> bool {
    let requests = r.scenarios.iter().flat_map(|s| s.requests.iter());
    let n = requests.clone().count();
    let thinking = requests
        .clone()
        .filter(|q| !q.thinking_signals.is_empty())
        .count();
    let Some(observed) = &r.thinking_observed else {
        return false;
    };
    let enabled = r.thinking == "on";
    let summary_agrees = enabled
        || (observed.reasoning_tokens == 0
            && observed.reasoning_chars == 0
            && observed.signals.values().all(|&count| count == 0));
    matches!(r.thinking.as_str(), "on" | "off")
        && r.thinking_requested == r.thinking
        && !r.thinking_forced
        && n > 0
        && observed.state == r.thinking
        && observed.requests as usize == n
        && observed.thinking_requests as usize == thinking
        && thinking == if enabled { n } else { 0 }
        && summary_agrees
        && requests
            .clone()
            .all(|q| enabled || (q.reasoning_tokens.unwrap_or(0) == 0 && q.reasoning_chars == 0))
}

#[cfg(test)]
mod tests;

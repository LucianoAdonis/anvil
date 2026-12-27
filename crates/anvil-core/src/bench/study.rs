//! Compare groups of independent saved speed runs. No run is rewritten or relinked.
//! Each pair uses the same metric-specific uncertainty guards as Repeat this test.
use super::{
    BenchResult, Validity, decision,
    repeat::{self, Trend},
    report, targets,
};
use crate::{Error, Result, store::Store};
use serde::Serialize;
use std::collections::HashSet;

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Finding {
    Improved,
    Regressed,
    NoDirection,
    Mixed,
    Review,
}

#[derive(Debug, Serialize)]
pub struct Group {
    pub count: usize,
    pub slots: u32,
    pub context: u64,
}

#[derive(Debug, Serialize)]
pub struct Pair {
    /// One-based positions inside each group. No result IDs appear in the output.
    pub a: usize,
    pub b: usize,
    pub trend: Trend,
    pub delta: String,
}

#[derive(Debug, Serialize)]
pub struct Row {
    pub metric: String,
    pub before: Vec<String>,
    pub after: Vec<String>,
    pub finding: Finding,
    pub pairs: Vec<Pair>,
}

#[derive(Debug, Serialize)]
pub struct Study {
    pub before: Group,
    pub after: Group,
    pub thinking: String,
    pub changes: Vec<&'static str>,
    pub rows: Vec<Row>,
    pub clears: bool,
}

fn invalid(text: &str) -> Error {
    Error::Invalid(text.into())
}

fn sizes(a: usize, b: usize) -> Result<()> {
    if !(2..=8).contains(&a) || !(2..=8).contains(&b) {
        return Err(invalid("Choose two to eight separate runs in each group."));
    }
    Ok(())
}

pub fn from_store(store: &Store, before: &[String], after: &[String]) -> Result<Study> {
    sizes(before.len(), after.len())?;
    let all = before
        .iter()
        .chain(after)
        .map(|id| {
            store
                .result(id)
                .map_err(|_| invalid("One saved run is unavailable. Refresh your selection."))
        })
        .collect::<Result<Vec<_>>>()?;
    let selected = all.iter().collect::<Vec<_>>();
    let (a, b) = selected.split_at(before.len());
    compare_groups(a, b)
}

fn group(runs: &[&BenchResult]) -> Result<Group> {
    let first = runs[0];
    if first
        .engine_version
        .as_deref()
        .is_none_or(|v| v.trim().is_empty())
        || runs.iter().any(|r| {
            r.engine_version != first.engine_version
                || r.engine_state != first.engine_state
                || r.profile != first.profile
        })
    {
        return Err(invalid(
            "Use one confirmed engine build, snapshot and profile within each group. Split changed settings between groups.",
        ));
    }
    let state = targets::snapshot(first);
    let slots = state
        .and_then(|s| s.reported_parallel())
        .filter(|n| *n > 0)
        .ok_or_else(|| invalid("All runs need a confirmed parallel slot count."))?;
    let context = state
        .and_then(|s| s.reported_context())
        .filter(|n| *n > 0)
        .ok_or_else(|| invalid("All runs need a confirmed context size."))?;
    Ok(Group {
        count: runs.len(),
        slots,
        context,
    })
}

fn finding(pairs: &[Pair]) -> Finding {
    if pairs.is_empty() || pairs.iter().any(|p| p.trend == Trend::Review) {
        Finding::Review
    } else if pairs.iter().all(|p| p.trend == Trend::Improved) {
        Finding::Improved
    } else if pairs.iter().all(|p| p.trend == Trend::Regressed) {
        Finding::Regressed
    } else if pairs
        .iter()
        .all(|p| matches!(p.trend, Trend::WithinNoise | Trend::Unchanged))
    {
        Finding::NoDirection
    } else {
        Finding::Mixed
    }
}

pub(super) fn validate(r: &BenchResult, first: &BenchResult) -> Result<()> {
    if !matches!(
        r.run_type.as_str(),
        "suite" | "thinking-pair" | "parallel-sweep"
    ) || r.scenarios.is_empty()
    {
        return Err(invalid(
            "Choose local speed suites, parallel sweeps or a single side of a thinking pair.",
        ));
    }
    repeat::recipe(r)?;
    if !targets::confirmed_thinking(r) || r.thinking != first.thinking {
        return Err(invalid(
            "Select matching requested and observed thinking with complete request traces.",
        ));
    }
    let snapshot_model = |run: &BenchResult| {
        targets::snapshot(run)
            .and_then(|s| s.model.clone())
            .filter(|id| !id.trim().is_empty())
    };
    let model = snapshot_model(r);
    if model != snapshot_model(first)
        || (r.model.ends_with("-quick") && model.as_ref().is_none_or(|id| id.ends_with("-quick")))
    {
        return Err(invalid(
            "The saved snapshots do not confirm the same model. Choose results with matching model identifiers.",
        ));
    }
    if r.engine != first.engine
        || r.model != first.model
        || r.hardware.is_none()
        || r.hardware != first.hardware
        || r.suite != first.suite
        || r.run_type != first.run_type
        || r.anvil_version.is_empty()
        || r.anvil_version != first.anvil_version
        || !r
            .scenarios
            .iter()
            .map(|s| &s.id)
            .eq(first.scenarios.iter().map(|s| &s.id))
    {
        return Err(invalid(
            "Use the same machine, engine family, model, Anvil version and workload across the study.",
        ));
    }
    let suite = super::suite::suite(&r.suite);
    for s in &r.scenarios {
        let spec = suite
            .as_ref()
            .and_then(|suite| suite.scenarios.iter().find(|sc| sc.id == s.id));
        let n = s.requests.len();
        if n == 0
            || !s.errors.is_empty()
            || s.ended_early > 0
            || s.requests.iter().any(|q| {
                targets::early(q, spec)
                    || q.prompt_tokens == 0
                    || targets::measured_decode(q).is_none()
            })
        {
            return Err(invalid(
                "Choose complete successful trials with measured token counts and no buffered or early replies.",
            ));
        }
        let check = |st: &super::metrics::Stats, count: usize| {
            st.n == count
                && st.cv.is_finite()
                && st.cv >= 0.
                && st.median.is_finite()
                && st.median > 0.
        };
        let matches = |st: &super::metrics::Stats,
                       f: fn(&super::metrics::RequestMetrics) -> f64| {
            let raw = super::metrics::summarize(&s.requests.iter().map(f).collect::<Vec<_>>());
            check(st, n) && targets::close(st.median, raw.median) && targets::close(st.cv, raw.cv)
        };
        let ok = if s.concurrency > 1 || r.run_type == "parallel-sweep" {
            check(&s.round_tps, n / s.concurrency as usize)
        } else {
            matches(&s.ttft_s, |q| q.ttft_s)
                && matches(&s.decode_tps, |q| q.decode_tps)
                && (s.prompt_tokens_target < 1024
                    || matches(&s.prefill_tps, |q| {
                        q.prompt_tokens.saturating_sub(q.cached_tokens.unwrap_or(0)) as f64
                            / q.ttft_s
                    }))
        };
        if !ok
            || !matches(&s.output_tokens, |q| q.output_tokens as f64)
            || !matches(&s.prompt_tokens, |q| q.prompt_tokens as f64)
        {
            return Err(invalid(
                "Some trials have incomplete sample statistics or length measurements.",
            ));
        }
    }
    Ok(())
}

fn compare_groups(a: &[&BenchResult], b: &[&BenchResult]) -> Result<Study> {
    sizes(a.len(), b.len())?;
    let mut ids = HashSet::new();
    let mut times = HashSet::new();
    for r in a.iter().chain(b) {
        validate(r, a[0])?;
        let time = chrono::DateTime::parse_from_rfc3339(&r.created_at)
            .map_err(|_| invalid("Every run needs its recorded timestamp."))?;
        if !ids.insert(&r.id) || !times.insert(time) {
            return Err(invalid(
                "Each trial needs a distinct ID and recording time. Remove repeated selections.",
            ));
        }
    }
    let before = group(a)?;
    let after = group(b)?;
    let mut changes = vec![];
    if a[0].engine_version != b[0].engine_version {
        changes.push("Engine build");
    }
    if before.slots != after.slots {
        changes.push("Parallel slots");
    }
    if before.context != after.context {
        changes.push("Context");
    }
    if a[0].profile != b[0].profile {
        changes.push("Profile");
    }
    if a[0].engine_state != b[0].engine_state {
        changes.push("Engine snapshot");
    }
    let mut rows: Vec<Row> = vec![];
    for (i, x) in a.iter().enumerate() {
        for (j, y) in b.iter().enumerate() {
            let c = report::compare_pair(x, y, true);
            if !c.comparable || !decision::complete(x, &c) || !decision::complete(y, &c) {
                return Err(invalid(
                    "The saved evidence cannot support every comparison.",
                ));
            }
            let Some(review) = c.repeat else {
                return Err(invalid("Missing pair evidence."));
            };
            let uncertain = [x, y].iter().any(|r| {
                r.validity != Validity::Valid
                    || r.settings_not_verified
                    || !r.settings_mismatch.is_empty()
            });
            if i == 0 && j == 0 {
                rows = review
                    .measures
                    .iter()
                    .map(|m| Row {
                        metric: m.metric.clone(),
                        before: vec![],
                        after: vec![],
                        finding: Finding::Review,
                        pairs: vec![],
                    })
                    .collect();
            }
            if rows.len() != review.measures.len() {
                return Err(invalid("The runs have different measurements."));
            }
            for (row, m) in rows.iter_mut().zip(review.measures) {
                if row.metric != m.metric {
                    return Err(invalid("The runs do not cover the same measurements."));
                }
                if j == 0 {
                    row.before.push(m.before);
                }
                if i == 0 {
                    row.after.push(m.after);
                }
                row.pairs.push(Pair {
                    a: i + 1,
                    b: j + 1,
                    trend: if uncertain { Trend::Review } else { m.trend },
                    delta: m.delta,
                });
            }
        }
    }
    for row in &mut rows {
        row.finding = finding(&row.pairs);
    }
    let clears = !rows.is_empty()
        && rows
            .iter()
            .all(|r| matches!(r.finding, Finding::Improved | Finding::NoDirection));
    Ok(Study {
        before,
        after,
        thinking: a[0].thinking.clone(),
        changes,
        rows,
        clears,
    })
}

#[cfg(test)]
pub(super) mod tests;

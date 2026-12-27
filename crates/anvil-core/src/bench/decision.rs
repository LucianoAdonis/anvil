//! Offline, baseline-first decisions. Reuse the report verdicts so that a raw
//! percentage or an unobserved thinking state can never turn into a passing check.
use super::{
    BenchResult,
    repeat::Trend,
    report::{self, Comparison},
};
use crate::{Error, Result};
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Regression,
    Inconclusive,
    NoRegressionDetected,
}

/// A regression is actionable even when a different measurement improved. Refuse
/// to give a clean bill of health when a guard withheld judgment or no data exists.
pub fn decision(c: &Comparison) -> Decision {
    let Some(r) = c.repeat.as_ref().filter(|_| c.comparable) else {
        return Decision::Inconclusive;
    };
    if r.measures.iter().any(|m| m.trend == Trend::Regressed) {
        Decision::Regression
    } else if !c.warnings.is_empty()
        || r.measures.is_empty()
        || !r.notes.is_empty()
        || r.measures.iter().any(|m| m.trend == Trend::Review)
    {
        Decision::Inconclusive
    } else {
        Decision::NoRegressionDetected
    }
}

/// Find the selected run's own saved baseline. Reject a dangling or self link.
pub fn original<'a>(r: &BenchResult, all: &'a [BenchResult]) -> Result<&'a BenchResult> {
    let id = r.repeat_of.as_deref().ok_or_else(|| Error::Invalid("This result has no saved baseline.".into()))?;
    let mut matches = all.iter().filter(|a| a.id == id && a.id != r.id);
    matches
        .next()
        .filter(|_| matches.next().is_none())
        .ok_or_else(|| Error::Invalid("The original baseline is missing or ambiguous.".into()))
}

/// Each direct child is compared against the same baseline. Preserve refusals and
/// never accidentally substitute a grandchild, sibling or the next row in history.
pub fn series<'a>(a: &BenchResult, all: &'a [BenchResult]) -> Vec<&'a BenchResult> {
    let mut children: Vec<_> = all.iter().filter(|b| b.id != a.id && b.repeat_of.as_deref() == Some(a.id.as_str())).collect();
    children.sort_by(|x, y| x.created_at.cmp(&y.created_at).then_with(|| x.id.cmp(&y.id)));
    children
}

#[derive(Serialize)]
pub struct Observation {
    pub created_at: String,
    pub engine_version: Option<String>,
    pub slots: Option<u32>,
    pub decision: Decision,
    pub comparison: Comparison,
}

pub fn observation(baseline: &BenchResult, child: &BenchResult) -> Observation {
    let comparison = report::compare(baseline, child);
    Observation {
        created_at: child.created_at.clone(),
        engine_version: child.engine_version.clone(),
        slots: child.engine_state.as_ref().and_then(|s| s.reported_parallel()),
        decision: decision(&comparison),
        comparison,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::{ScenarioResult, metrics::summarize, snapshot::EngineSnapshot, thinking::ThinkingObserved};

    fn fixture(id: &str, parent: Option<&str>, time: &str, speed: f64) -> BenchResult {
        BenchResult {
            id: id.into(),
            repeat_of: parent.map(String::from),
            created_at: time.into(),
            model: "sample".into(),
            suite: "quick".into(),
            engine_state: Some(EngineSnapshot { source: "llamacpp-props".into(), parallel: Some(1), ..Default::default() }),
            thinking_observed: Some(ThinkingObserved { state: "off".into(), requests: 5, ..Default::default() }),
            scenarios: vec![ScenarioResult {
                id: "chat".into(),
                concurrency: 1,
                decode_tps: summarize(&[speed; 5]),
                ttft_s: summarize(&[0.25; 5]),
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    #[test]
    fn direct_repeats_stay_in_order_and_isolated_from_other_histories() {
        let a = fixture("a", None, "1", 100.);
        let all = vec![
            fixture("d", Some("c"), "4", 1.),
            fixture("c", Some("a"), "3", 1.),
            fixture("u", None, "2", 20.),
            fixture("b", Some("a"), "2", 2.),
        ];
        let ids: Vec<_> = series(&a, &all).into_iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["b", "c"]);
        assert_eq!(original(&all[0], &all).unwrap().id, "c");
        assert!(original(&all[3], &all).is_err());
        assert!(original(&a, &all).is_err());
        assert!(original(&all[3], &[a.clone(), a]).is_err());
    }

    #[test]
    fn regression_is_not_hidden_by_improvement_in_another_measure() {
        let a = fixture("a", None, "1", 100.);
        let mut b = fixture("b", Some("a"), "2", 110.);
        assert_eq!(observation(&a, &b).decision, Decision::NoRegressionDetected);
        b.scenarios[0].ttft_s = summarize(&[0.5; 5]);
        assert_eq!(observation(&a, &b).decision, Decision::Regression);
        b.thinking = "on".into();
        let refused = observation(&a, &b);
        assert!(!refused.comparison.comparable);
        assert_eq!(refused.decision, Decision::Inconclusive);
    }

    #[test]
    fn ungraded_data_cannot_pass_a_gate() {
        let a = fixture("a", None, "1", 100.);
        let mut b = fixture("b", Some("a"), "2", 110.);
        b.thinking_observed = None;
        assert_eq!(observation(&a, &b).decision, Decision::Inconclusive);
        b.scenarios.clear();
        assert_eq!(observation(&a, &b).decision, Decision::Inconclusive);
        assert_eq!(decision(&report::compare(&a, &a)), Decision::Inconclusive);
    }
}

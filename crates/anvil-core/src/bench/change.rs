//! Check a change against an explicit intent and the same absolute limits on both sides.
//! The client owns the local plan, including any human decision. This never edits a result.
use super::{
    BenchResult, decision, study,
    targets::{self, Outcome, Targets},
};
use crate::{Error, Result, store::Store};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Copy, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Intent {
    Build,
    Slots,
    Context,
    Cache,
    Control,
}

#[derive(Debug, Serialize)]
pub struct Reading {
    pub stamp: String,
    pub outcome: Outcome,
    pub slots: u32,
    pub context: u64,
    pub thinking: String,
    pub scenarios: Vec<Progress>,
}

#[derive(Debug, Serialize)]
pub struct Progress {
    pub scenario: String,
    pub matched: usize,
    pub attempted: usize,
    pub needed: usize,
    pub outcome: Outcome,
}

#[derive(Debug, Serialize)]
pub struct Check {
    pub before: Reading,
    pub after: Option<Reading>,
    pub intent_met: Option<bool>,
    pub changes: Vec<&'static str>,
    pub relative: Option<decision::Decision>,
    pub reasons: Vec<&'static str>,
}

impl Check {
    /// Pass only on a verified intent, no confounders or regression, and full
    /// coverage of the repeat targets. The baseline is allowed to miss.
    pub fn clears(&self) -> bool {
        self.intent_met == Some(true)
            && self.reasons.is_empty()
            && self.relative == Some(decision::Decision::NoRegressionDetected)
            && self.before.outcome != Outcome::Review
            && self
                .after
                .as_ref()
                .is_some_and(|r| r.outcome == Outcome::Met)
    }
}

fn invalid(msg: &str) -> Error {
    Error::Invalid(msg.into())
}

/// Only equality of recorded evidence matters. Publishing and withdrawing do not
/// alter the measurements. Do not return inputs, result IDs or response text.
fn reading(r: &BenchResult, limits: Targets) -> Result<Reading> {
    let report = targets::check(r, limits)?;
    let slots = report
        .slots
        .ok_or_else(|| invalid("Choose a run with a measured slot count."))?;
    let context = targets::snapshot(r)
        .filter(|s| {
            s.provenance.is_empty()
                || s.provenance_of("context") == Some(super::snapshot::Provenance::Engine)
        })
        .and_then(|s| s.reported_context())
        .filter(|v| *v > 0)
        .ok_or_else(|| invalid("Choose a run with a measured context size."))?;
    let mut data = r.clone();
    data.shared = None;
    let stamp = crate::library::shared::hex(&Sha256::digest(serde_json::to_vec(&data)?));
    Ok(Reading {
        stamp,
        outcome: report.outcome,
        slots,
        context,
        thinking: report.thinking,
        scenarios: report
            .rows
            .into_iter()
            .map(|s| Progress {
                scenario: s.scenario,
                matched: s.matched,
                attempted: s.attempted,
                needed: s.needed,
                outcome: s.outcome,
            })
            .collect(),
    })
}

/// The desktop carries only the fields shown at selection time. Re-read from
/// disk and reject a replacement before attributing evidence to that label.
#[derive(Deserialize)]
pub struct Selection {
    id: String,
    created_at: String,
    engine: crate::engines::EngineKind,
    model: String,
    thinking: String,
    suite: String,
}

impl Selection {
    fn matches(&self, r: &BenchResult) -> bool {
        self.id == r.id
            && self.created_at == r.created_at
            && self.engine == r.engine
            && self.model == r.model
            && self.thinking == r.thinking
            && self.suite == r.suite
    }
}

pub fn from_selection(
    store: &Store,
    baseline: Selection,
    repeat: Option<Selection>,
    intent: Intent,
    limits: Targets,
) -> Result<Check> {
    let load = |selection: Selection| {
        let r = store
            .result(&selection.id)
            .map_err(|_| invalid("A selected run is missing or unreadable. Reopen the plan."))?;
        if !selection.matches(&r) {
            return Err(invalid(
                "A selection changed since loading. Reopen the plan.",
            ));
        }
        Ok(r)
    };
    assess(
        &load(baseline)?,
        repeat.map(load).transpose()?.as_ref(),
        intent,
        limits,
    )
}

pub fn from_store(
    store: &Store,
    baseline: &str,
    repeat: Option<&str>,
    intent: Intent,
    limits: Targets,
) -> Result<Check> {
    let get = |id: &str| {
        store
            .result(id)
            .map_err(|_| invalid("A saved run is missing or unreadable. Refresh history."))
    };
    assess(
        &get(baseline)?,
        repeat.map(get).transpose()?.as_ref(),
        intent,
        limits,
    )
}

fn assess(
    a: &BenchResult,
    child: Option<&BenchResult>,
    intent: Intent,
    limits: Targets,
) -> Result<Check> {
    if limits.scenario.is_some() {
        return Err(invalid("Change plans must cover the entire workload."));
    }
    let when = |r: &BenchResult| {
        chrono::DateTime::parse_from_rfc3339(&r.created_at)
            .map_err(|_| invalid("Every selected run needs its recording time."))
    };
    let start = when(a)?;
    study::validate(a, a)?;
    let before = reading(a, limits.clone())?;
    let version = |r: &BenchResult| r.engine_version.clone().filter(|s| !s.trim().is_empty());
    let cache = |r: &BenchResult| {
        targets::snapshot(r)
            .filter(|s| {
                s.provenance.is_empty()
                    || s.provenance_of("kv_type") == Some(super::snapshot::Provenance::Engine)
            })
            .and_then(|s| s.reported_kv_type())
            .filter(|s| !s.trim().is_empty())
    };
    if (intent == Intent::Build && version(a).is_none())
        || (intent == Intent::Cache && cache(a).is_none())
    {
        return Err(invalid(
            "The baseline lacks the engine build or cache type required for this change.",
        ));
    }
    let mut result = Check {
        before,
        after: None,
        intent_met: None,
        changes: vec![],
        relative: None,
        reasons: vec![],
    };
    if result.before.outcome == Outcome::Review {
        result.reasons.push("Baseline targets need review.");
    }
    let Some(b) = child else {
        return Ok(result);
    };
    if b.id == a.id
        || b.repeat_of.as_deref() != Some(&a.id)
        || a.repeat_of.as_deref() == Some(&b.id)
        || when(b)? <= start
    {
        return Err(invalid("Choose a later direct repeat of this baseline."));
    }
    study::validate(b, a)?;
    let after = reading(b, limits)?;
    let before = &result.before;
    let builds = version(a).zip(version(b));
    let caches = cache(a).zip(cache(b));
    let mut primary = false;
    let mut other = false;
    for (field, label, differs) in [
        (
            Intent::Build,
            "Engine build",
            builds.as_ref().is_some_and(|(x, y)| x != y),
        ),
        (Intent::Slots, "Parallel slots", before.slots != after.slots),
        (Intent::Context, "Context", before.context != after.context),
        (
            Intent::Cache,
            "KV cache",
            caches.as_ref().is_some_and(|(x, y)| x != y),
        ),
    ] {
        if differs {
            result.changes.push(label);
            if field == intent {
                primary = true;
            } else {
                other = true;
            }
        }
    }
    let (sa, sb) = (targets::snapshot(a).unwrap(), targets::snapshot(b).unwrap());
    if a.endpoint != b.endpoint {
        result.changes.push("Local endpoint");
        other = true;
    }
    if version(a).is_some() != version(b).is_some() || cache(a).is_some() != cache(b).is_some() {
        result
            .reasons
            .push("Build or KV cache evidence is available on only one side.");
    }
    if a.profile != b.profile {
        result.changes.push("Profile");
        other = true;
    }
    if sa.quant != sb.quant
        || sa.flash_attention != sb.flash_attention
        || sa.source != sb.source
        || sa.provenance != sb.provenance
        || sa.assumed != sb.assumed
    {
        result.changes.push("Other snapshot fields");
        other = true;
    }
    result.intent_met = if (intent == Intent::Build && version(b).is_none())
        || (intent == Intent::Cache && cache(b).is_none())
    {
        None
    } else if intent == Intent::Control {
        if result.changes.is_empty() && (builds.is_none() || caches.is_none()) {
            result
                .reasons
                .push("A control needs matching engine build and KV cache evidence.");
            None
        } else {
            Some(result.changes.is_empty())
        }
    } else {
        Some(primary)
    };
    if result.intent_met != Some(true) {
        result.reasons.push("The intended setup was not confirmed.");
    }
    if other {
        result
            .reasons
            .push("Additional setup differences require review.");
    }
    if after.outcome == Outcome::Review {
        result.reasons.push("Repeat targets need review.");
    }
    let mut comparison = decision::observation(a, b).comparison;
    if intent == Intent::Slots && primary && !other {
        let expected = super::repeat::slot_advisory(before.slots, after.slots);
        if let Some(review) = &mut comparison.repeat {
            review.notes.retain(|note| *note != expected);
        }
    }
    let relative = decision::decision(&comparison);
    result.relative = Some(relative);
    if relative == decision::Decision::Inconclusive {
        result
            .reasons
            .push("Some relative measurements are inconclusive.");
    }
    result.after = Some(after);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::{Validity, study::tests::run};
    fn limits() -> Targets {
        Targets {
            first_ms: None,
            reply_ms: None,
            min_tps: Some(52.),
            meet: 100,
            scenario: None,
        }
    }
    fn pair() -> (BenchResult, BenchResult) {
        let mut a = run("1", 50.);
        a.engine_state.as_mut().unwrap().kv_type = Some("f16".into());
        let mut b = run("2", 60.);
        b.repeat_of = Some(a.id.clone());
        b.engine_state.as_mut().unwrap().kv_type = Some("f16".into());
        b.engine_state.as_mut().unwrap().parallel = Some(2);
        (a, b)
    }
    #[test]
    fn prepare_then_check_both_against_the_same_rule() {
        let (a, b) = pair();
        let first = assess(&a, None, Intent::Slots, limits()).unwrap();
        assert!(first.after.is_none());
        let c = assess(&a, Some(&b), Intent::Slots, limits()).unwrap();
        assert_eq!(c.before.stamp, first.before.stamp);
        assert_eq!(c.before.outcome, Outcome::Missed);
        assert_eq!(c.after.as_ref().unwrap().outcome, Outcome::Met);
        assert_eq!(c.after.as_ref().unwrap().scenarios[0].matched, 5);
        assert_eq!(c.intent_met, Some(true));
        assert_eq!(c.changes, vec!["Parallel slots"]);
        let out = serde_json::to_string(&c).unwrap();
        for forbidden in ["private", "loopback", "2026-", "8222:"] {
            assert!(!out.contains(forbidden));
        }
    }
    #[test]
    fn unobserved_unplanned_and_unchanged_settings() {
        let (a, mut b) = pair();
        assert!(assess(&run("1", 50.), None, Intent::Cache, limits()).is_err());
        assert_eq!(
            assess(&a, Some(&b), Intent::Control, limits())
                .unwrap()
                .intent_met,
            Some(false)
        );
        b.engine_version = None;
        let c = assess(&a, Some(&b), Intent::Build, limits()).unwrap();
        assert_eq!(c.intent_met, None);
        assert!(c.reasons.len() >= 2);
        b.engine_version = a.engine_version.clone();
        b.engine_state = a.engine_state.clone();
        assert_eq!(
            assess(&a, Some(&b), Intent::Control, limits())
                .unwrap()
                .intent_met,
            Some(true)
        );
    }
    #[test]
    fn refuses_changed_thinking_host_wrong_link_and_older_runs() {
        let (a, b) = pair();
        let bad = |r: &BenchResult| assert!(assess(&a, Some(r), Intent::Slots, limits()).is_err());
        let mut r = b.clone();
        r.thinking = "on".into();
        bad(&r);
        let mut r = b.clone();
        r.hardware = None;
        bad(&r);
        let mut r = b.clone();
        r.repeat_of = None;
        bad(&r);
        let mut r = b.clone();
        r.created_at = a.created_at.clone();
        bad(&r);
        let mut r = b.clone();
        r.model = "other".into();
        bad(&r);
        let mut r = b;
        r.scenarios[0].requests.clear();
        bad(&r);
    }
    #[test]
    fn gate_combines_setup_targets_and_relative_evidence() {
        let (a, b) = pair();
        assert_eq!(
            decision::observation(&a, &b).decision,
            decision::Decision::Inconclusive
        );
        let mut check = assess(&a, Some(&b), Intent::Slots, limits()).unwrap();
        assert!(check.clears(), "{check:?}");
        check.relative = Some(decision::Decision::Regression);
        assert!(!check.clears());
        check.relative = Some(decision::Decision::NoRegressionDetected);
        check.reasons.push("Another variable changed.");
        assert!(!check.clears());
        check.reasons.clear();
        check.intent_met = None;
        assert!(!check.clears());
        check.intent_met = Some(true);
        check.after.as_mut().unwrap().outcome = Outcome::Missed;
        assert!(!check.clears());
    }
    #[test]
    fn control_requires_evidence_and_flags_other_endpoints() {
        let mut a = run("1", 50.);
        let mut b = run("2", 60.);
        b.repeat_of = Some(a.id.clone());
        let check = assess(&a, Some(&b), Intent::Control, limits()).unwrap();
        assert_eq!(check.intent_met, None);
        assert!(!check.clears());
        b.endpoint = "loopback:3434".into();
        let check = assess(&a, Some(&b), Intent::Control, limits()).unwrap();
        assert_eq!(check.intent_met, Some(false));
        assert_eq!(check.changes, ["Local endpoint"]);
        assert!(!serde_json::to_string(&check).unwrap().contains("3434"));
        use super::super::snapshot::Provenance::Engine;
        a.engine_state
            .as_mut()
            .unwrap()
            .provenance
            .insert("slots".into(), Engine);
        assert!(assess(&a, None, Intent::Slots, limits()).is_err());
        a.engine_state
            .as_mut()
            .unwrap()
            .provenance
            .insert("context".into(), Engine);
        a.engine_state.as_mut().unwrap().kv_type = Some("f16".into());
        assert!(assess(&a, None, Intent::Cache, limits()).is_err());
    }

    #[test]
    fn changing_a_selection_invalidates_its_label() {
        let mut a = run("1", 50.);
        let selected: Selection =
            serde_json::from_value(serde_json::to_value(&a).unwrap()).unwrap();
        assert!(selected.matches(&a));
        a.created_at = "2026-12-27T11:20:13Z".into();
        assert!(!selected.matches(&a));
    }

    #[test]
    fn changed_evidence_cannot_inherit_a_decision() {
        let (a, mut b) = pair();
        let check = |r: &BenchResult| {
            assess(&a, Some(r), Intent::Slots, limits())
                .unwrap()
                .after
                .unwrap()
        };
        let valid = check(&b);
        b.validity = Validity::Noisy;
        let noisy = check(&b);
        assert_ne!(valid.stamp, noisy.stamp);
        assert_eq!(noisy.outcome, Outcome::Review);
    }
}

//! How many coding agents met the user's budgets on every selected run?
//! This is an empirical check of measured levels, never an interpolation or forecast.
use super::{
    BenchResult, Validity,
    agents::{AgentConfig, AgentLevel},
    metrics::percentile,
};
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Copy, Serialize, Deserialize, Debug)]
pub struct Limits {
    /// Strict upper bound, in seconds, applied independently to each run.
    pub p95_s: f64,
    pub wall_s: Option<f64>,
    pub fairness: Option<f64>,
    pub min_tps: Option<f64>,
}

#[derive(Serialize, Debug)]
pub struct Trial {
    /// One-based position in the user's selection. Never an ID, address or label.
    pub run: usize,
    pub p95_s: Option<f64>,
    pub wall_s: f64,
    pub fairness: Option<f64>,
    pub tps: f64,
    pub estimated_tps: bool,
    pub errors: usize,
    pub timeouts: usize,
    pub misses: Vec<&'static str>,
}

#[derive(Serialize, Debug)]
pub struct Level {
    pub agents: u32,
    pub clears: bool,
    pub trials: Vec<Trial>,
}

#[derive(Serialize, Debug)]
pub struct Capacity {
    pub limits: Limits,
    pub thinking: String,
    pub slots: Option<u32>,
    pub turns: u32,
    pub highest: Option<u32>,
    pub reasons: Vec<&'static str>,
    pub levels: Vec<Level>,
}

/// Read only the selected files. Their internal IDs must match their filenames.
pub fn from_store(store: &crate::store::Store, ids: &[String], limits: Limits) -> Result<Capacity> {
    if !(1..=20).contains(&ids.len()) {
        return Err(invalid("Select 1 to 20 saved multi-agent runs."));
    }
    let all = ids
        .iter()
        .map(|id| {
            store
                .result(id)
                .map_err(|_| invalid("A selected result is unreadable. Refresh saved results."))
        })
        .collect::<Result<Vec<_>>>()?;
    evaluate(&all, ids, limits)
}

/// Resolve unique selections and require identical setup, script and observed thinking.
/// Withhold a recommendation for incomplete setup information or fewer than three trials.
pub fn evaluate(all: &[BenchResult], ids: &[String], limits: Limits) -> Result<Capacity> {
    let positive = |x: f64| x.is_finite() && x > 0.;
    if !positive(limits.p95_s)
        || [limits.wall_s, limits.min_tps, limits.fairness]
            .into_iter()
            .flatten()
            .any(|x| !positive(x))
        || limits.fairness.is_some_and(|x| x < 1.)
    {
        return Err(invalid("Enter positive limits and a fairness ratio of at least 1."));
    }
    if !(1..=20).contains(&ids.len()) || ids.iter().collect::<BTreeSet<_>>().len() != ids.len() {
        return Err(invalid("Select 1 to 20 distinct saved multi-agent runs."));
    }
    let runs = ids
        .iter()
        .map(|id| {
            let mut matches = all.iter().filter(|r| r.id == *id && !id.is_empty());
            matches
                .next()
                .filter(|_| matches.next().is_none())
                .ok_or_else(|| invalid("A selected run is missing or ambiguous. Refresh history."))
        })
        .collect::<Result<Vec<_>>>()?;
    let a = runs[0];
    let config = workload(a)?;
    let mut reasons = Vec::new();
    if runs.len() < 3 {
        reasons.push("Select at least three runs to check consistency.");
    }
    let slots = a.engine_state.as_ref().and_then(|s| s.reported_parallel()).filter(|&s| s > 0);
    if slots.is_none() {
        reasons.push("The engine did not confirm the slot count.");
    }
    if a.engine_state.as_ref().and_then(|s| s.reported_context()).unwrap_or_default() == 0 {
        reasons.push("The engine did not confirm context size.");
    }
    if a.hardware.is_none() || a.engine_version.as_deref().is_none_or(|s| s.trim().is_empty()) || a.anvil_version.trim().is_empty() {
        reasons.push("Machine or version details are missing.");
    }
    if runs
        .iter()
        .any(|r| r.validity != Validity::Valid || r.settings_not_verified || !r.settings_mismatch.is_empty())
    {
        reasons.push("A selected run is noisy, invalid or has a settings mismatch.");
    }
    let mut tags = BTreeSet::new();
    if runs
        .iter()
        .filter_map(|r| r.agents.as_ref())
        .any(|a| a.session_tags.len() != a.levels.len() || a.session_tags.iter().any(|tag| tag.trim().is_empty() || !tags.insert(tag)))
    {
        reasons.push("Session tags are missing or repeated. Select independent runs.");
    }
    let mut levels: Vec<Level> = config
        .levels
        .iter()
        .map(|&agents| Level {
            agents,
            clears: false,
            trials: vec![],
        })
        .collect();
    for (index, r) in runs.iter().enumerate() {
        if workload(r)? != config
            || a.hardware != r.hardware
            || a.model != r.model
            || a.engine != r.engine
            || a.endpoint != r.endpoint
            || a.engine_version != r.engine_version
            || a.anvil_version != r.anvil_version
            || a.engine_state != r.engine_state
            || a.thinking != r.thinking
            || a.profile != r.profile
        {
            return Err(invalid(
                "Choose the same machine, model, engine build, settings, thinking, Anvil version and agent script.",
            ));
        }
        let report = r.agents.as_ref().ok_or_else(|| invalid(INCOMPLETE))?;
        if report.levels.len() != levels.len() || r.scenarios.len() != levels.len() {
            return Err(invalid(INCOMPLETE));
        }
        let mut successful = 0;
        for ((level, saved), scenario) in levels.iter_mut().zip(&report.levels).zip(&r.scenarios) {
            if saved.agents != level.agents || scenario.id != format!("agents-{}", level.agents) || scenario.concurrency != level.agents {
                return Err(invalid(INCOMPLETE));
            }
            let mut trial = trial(saved, config.turns, limits, index + 1)?;
            let mut requests = scenario.requests.iter();
            for turn in saved.turns.iter().filter(|t| t.ok && !t.timed_out && t.error.is_none()) {
                let req = requests.next().ok_or_else(|| invalid(INCOMPLETE))?;
                if req.output_tokens != turn.output_tokens
                    || !req.e2e_s.is_finite()
                    || (req.e2e_s - turn.latency_s).abs() > 0.001
                    || req.thinking_signals.is_empty() != (r.thinking == "off")
                {
                    return Err(invalid(
                        "The recorded requests disagree with the turn timings, token counts or thinking.",
                    ));
                }
                trial.estimated_tps |= req.token_source != "usage";
            }
            if requests.next().is_some() {
                return Err(invalid(INCOMPLETE));
            }
            if trial.estimated_tps && limits.min_tps.is_some() {
                trial.misses.push("Throughput is estimated");
            }
            if !scenario.errors.is_empty() && !trial.misses.contains(&"Failed turns") {
                trial.misses.push("Failed turns");
            }
            successful += saved.turns.len() - trial.errors - trial.timeouts;
            level.trials.push(trial);
        }
        if !r.thinking_observed.as_ref().is_some_and(|o| o.requests as usize == successful) {
            return Err(invalid("The thinking observation does not cover every successful turn."));
        }
    }
    for level in &mut levels {
        level.clears = reasons.is_empty() && level.trials.iter().all(|t| t.misses.is_empty());
    }
    let highest = levels.iter().filter(|l| l.clears).map(|l| l.agents).max();
    Ok(Capacity {
        limits,
        thinking: a.thinking.clone(),
        slots,
        turns: config.turns,
        highest,
        reasons,
        levels,
    })
}

fn invalid(message: &str) -> Error {
    Error::Invalid(message.into())
}
const INCOMPLETE: &str = "Missing, duplicated or invalid agent levels or turns. Select complete runs.";

fn workload(r: &BenchResult) -> Result<&AgentConfig> {
    if r.run_type != "multi-agent"
        || r.suite != "multi-agent"
        || r.source.as_deref() != Some("anvil")
        || r.endpoint.split(':').next() != Some("loopback")
        || r.model.trim().is_empty()
    {
        return Err(invalid("Select local multi-agent tests recorded by Anvil on this computer."));
    }
    if !matches!(r.thinking.as_str(), "off" | "on")
        || r.thinking != r.thinking_requested
        || r.thinking_forced
        || !r.thinking_observed.as_ref().is_some_and(|o| {
            o.state == r.thinking && o.requests > 0 && o.thinking_requests == if r.thinking == "on" { o.requests } else { 0 }
        })
    {
        return Err(invalid("Use explicit, matching requested and observed thinking on every run."));
    }
    r.agents
        .as_ref()
        .and_then(|a| a.config.as_ref())
        .filter(|cfg| cfg.levels.len() <= 32 && (*cfg).clone().normalized() == **cfg)
        .ok_or_else(|| invalid(INCOMPLETE))
}

/// Use successful turn timings rather than trusting a saved aggregate or pooling runs.
/// An aggregate that omits timeouts can never make a failed level clear a budget.
fn trial(level: &AgentLevel, turns: u32, limits: Limits, run: usize) -> Result<Trial> {
    if level.turns.len() != (level.agents * turns) as usize || !level.wall_s.is_finite() || level.wall_s <= 0. {
        return Err(invalid(INCOMPLETE));
    }
    let mut next_turn = vec![0; level.agents as usize];
    let mut empty = false;
    let mut totals = vec![0f64; level.agents as usize];
    let mut latencies = Vec::new();
    let (mut errors, mut timeouts, mut output) = (0, 0, 0u64);
    for t in &level.turns {
        if t.agent >= level.agents
            || t.turn >= turns
            || next_turn[t.agent as usize] != t.turn
            || t.start_s + 0.001 < totals[t.agent as usize]
            || !t.start_s.is_finite()
            || t.start_s < 0.
            || !t.latency_s.is_finite()
            || t.latency_s < 0.
            || t.start_s + t.latency_s > level.wall_s + 0.001
        {
            return Err(invalid(INCOMPLETE));
        }
        next_turn[t.agent as usize] += 1;
        let total = &mut totals[t.agent as usize];
        *total = total.max(t.start_s + t.latency_s);
        if t.timed_out {
            timeouts += 1;
        } else if !t.ok || t.error.is_some() {
            errors += 1;
        } else {
            if t.latency_s == 0. {
                return Err(invalid(INCOMPLETE));
            }
            empty |= t.output_tokens == 0;
            latencies.push(t.latency_s);
            output = output.checked_add(t.output_tokens).ok_or_else(|| invalid(INCOMPLETE))?;
        }
    }
    let max = totals.iter().copied().fold(0f64, f64::max);
    let min = totals.iter().copied().fold(f64::INFINITY, f64::min);
    let fairness = (min > 0. && (max / min).is_finite()).then(|| max / min);
    let p95_s = (!latencies.is_empty()).then(|| percentile(&latencies, 95.));
    let tps = output as f64 / level.wall_s;
    if !tps.is_finite() {
        return Err(invalid(INCOMPLETE));
    }
    let mut misses = vec![];
    if empty {
        misses.push("Empty output");
    }
    if errors + timeouts > 0 || level.errors > 0 || level.timeouts > 0 {
        misses.push("Failed turns");
    }
    if !p95_s.is_some_and(|x| x < limits.p95_s) {
        misses.push("Turn p95");
    }
    if limits.wall_s.is_some_and(|s| level.wall_s > s) {
        misses.push("Completion time");
    }
    if limits.fairness.is_some_and(|limit| fairness.is_none_or(|x| x > limit)) {
        misses.push("Fairness");
    }
    if tps <= 0. || limits.min_tps.is_some_and(|limit| tps < limit) {
        misses.push("Throughput");
    }
    Ok(Trial {
        run,
        p95_s,
        wall_s: level.wall_s,
        fairness,
        tps,
        estimated_tps: false,
        errors,
        timeouts,
        misses,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::{
        agents::{MultiAgentReport, TurnRecord, summarize_level},
        snapshot::EngineSnapshot,
        thinking::ThinkingObserved,
    };
    use crate::hardware::HardwareSummary;

    fn fixture(i: usize) -> BenchResult {
        let config = AgentConfig {
            levels: vec![1, 2, 4],
            turns: 8,
            ..Default::default()
        };
        let levels: Vec<AgentLevel> = config
            .levels
            .iter()
            .zip([[4.7, 4.8, 5.1], [7.5, 17.8, 7.2], [12.4, 14.3, 13.9]])
            .map(|(&n, seconds)| {
                let latency_s = seconds[i];
                let turns = (0..n)
                    .flat_map(|agent| {
                        (0..8).map(move |turn| TurnRecord {
                            agent,
                            turn,
                            latency_s,
                            ok: true,
                            output_tokens: 100,
                            start_s: f64::from(turn) * latency_s,
                            ..Default::default()
                        })
                    })
                    .collect();
                summarize_level(n, latency_s * 8.0, turns)
            })
            .collect();
        BenchResult {
            id: format!("private-id-{i}"),
            model: "private-name".into(),
            label: Some("private-label".into()),
            endpoint: "loopback:9123".into(),
            source: Some("anvil".into()),
            run_type: "multi-agent".into(),
            suite: "multi-agent".into(),
            engine_version: Some("b123".into()),
            hardware: Some(HardwareSummary {
                os: "test".into(),
                cpu: "private".into(),
                gpus: vec![],
                ram_gb: 32,
                vram_gb: 0,
            }),
            engine_state: Some(EngineSnapshot {
                source: "llamacpp-props".into(),
                parallel: Some(4),
                context: Some(8192),
                ..Default::default()
            }),
            thinking_observed: Some(ThinkingObserved {
                state: "off".into(),
                requests: 56,
                ..Default::default()
            }),
            scenarios: levels
                .iter()
                .map(|l| crate::bench::ScenarioResult {
                    id: format!("agents-{}", l.agents),
                    concurrency: l.agents,
                    requests: l
                        .turns
                        .iter()
                        .map(|t| crate::bench::metrics::RequestMetrics {
                            output_tokens: t.output_tokens,
                            token_source: "usage".into(),
                            e2e_s: t.latency_s,
                            ..Default::default()
                        })
                        .collect(),
                    ..Default::default()
                })
                .collect(),
            agents: Some(MultiAgentReport {
                session_tags: config.levels.iter().map(|n| format!("private-{i}-{n}")).collect(),
                config: Some(config),
                levels,
                ..Default::default()
            }),
            ..Default::default()
        }
    }
    fn series() -> Vec<BenchResult> {
        (0..3).map(fixture).collect()
    }
    fn limits() -> Limits {
        Limits {
            p95_s: 10.,
            wall_s: None,
            fairness: None,
            min_tps: None,
        }
    }
    fn check(all: &[BenchResult], limits: Limits) -> Result<Capacity> {
        evaluate(all, &all.iter().map(|r| r.id.clone()).collect::<Vec<_>>(), limits)
    }

    #[test]
    fn reproduces_the_three_run_example_without_assuming_monotonic_latency() {
        let runs = series();
        let c = check(&runs, limits()).unwrap();
        assert_eq!(c.highest, Some(1));
        assert_eq!(c.levels[1].trials[1].misses, vec!["Turn p95"]);
        assert_eq!(check(&runs, Limits { p95_s: 15., ..limits() }).unwrap().highest, Some(4));
        assert_eq!(check(&runs, Limits { p95_s: 5.1, ..limits() }).unwrap().highest, None);
        assert!(!serde_json::to_string(&c).unwrap().contains("private"));
    }

    #[test]
    fn every_limit_is_independent_and_exact_level_matters() {
        let mut runs = series();
        let c = check(
            &runs,
            Limits {
                p95_s: 30.,
                wall_s: Some(120.0),
                min_tps: Some(20.),
                fairness: Some(1.25),
            },
        )
        .unwrap();
        assert_eq!(c.highest, Some(4));
        assert_eq!(c.levels[0].trials[2].misses, vec!["Throughput"]);
        assert!(c.levels[1].trials[1].misses.contains(&"Completion time"));
        assert!(!c.levels[1].clears);
        for req in &mut runs[1].scenarios[2].requests[..8] {
            req.e2e_s /= 2.;
        }
        let level = &mut runs[1].agents.as_mut().unwrap().levels[2];
        for t in &mut level.turns {
            if t.agent == 0 {
                t.start_s /= 2.;
                t.latency_s /= 2.;
            }
        }
        let c = check(
            &runs,
            Limits {
                p95_s: 30.,
                fairness: Some(1.5),
                ..limits()
            },
        )
        .unwrap();
        assert_eq!(c.highest, Some(2));
        assert_eq!(c.levels[2].trials[1].misses, vec!["Fairness"]);
    }

    #[test]
    fn rejects_mixed_settings_script_and_thinking() {
        for variation in 0..10 {
            let mut all = series();
            let b = &mut all[1];
            match variation {
                0 => b.thinking = "on".into(),
                1 => b.engine_state.as_mut().unwrap().parallel = Some(2),
                2 => b.thinking_observed.as_mut().unwrap().state = "mixed".into(),
                3 => b.hardware.as_mut().unwrap().ram_gb += 1,
                4 => b.agents.as_mut().unwrap().config.as_mut().unwrap().seed += 1,
                5 => b.engine_version = Some("b125".into()),
                6 => b.source = Some("llmbench".into()),
                7 => b.thinking_forced = true,
                8 => b.model = "other".into(),
                _ => b.thinking_requested = "on".into(),
            }
            assert!(check(&all, limits()).is_err(), "case {variation}");
        }
    }

    #[test]
    fn rejects_missing_duplicate_or_nonsensical_records_and_limits() {
        let runs = series();
        for ids in [vec![], vec!["none".into()], vec![runs[0].id.clone(); 3]] {
            assert!(evaluate(&runs, &ids, limits()).is_err());
        }
        for p95_s in [0., -1., f64::NAN, f64::INFINITY] {
            assert!(check(&runs, Limits { p95_s, ..limits() }).is_err());
        }
        assert!(
            check(
                &runs,
                Limits {
                    fairness: Some(0.9),
                    ..limits()
                }
            )
            .is_err()
        );
        for variation in 0..6 {
            let mut rows = series();
            let levels = &mut rows[0].agents.as_mut().unwrap().levels;
            match variation {
                0 => {
                    levels[1].turns.pop();
                }
                1 => levels[1].turns[1].turn = 0,
                2 => levels[1].turns[1].latency_s = f64::NAN,
                3 => {
                    levels.pop();
                }
                4 => levels[1].agents = 1,
                _ => levels[2].wall_s = 0.,
            }
            assert!(check(&rows, limits()).is_err(), "case {variation}");
        }
    }

    #[test]
    fn unknown_slots_and_noisy_or_short_series_are_review_only() {
        assert_eq!(check(&series()[..2], limits()).unwrap().highest, None);
        for variation in 0..5 {
            let mut all = series();
            for r in &mut all {
                match variation {
                    0 => r.engine_state = None,
                    1 => r.engine_state.as_mut().unwrap().source = "profile".into(),
                    2 => r.validity = Validity::Noisy,
                    3 => r.settings_not_verified = true,
                    _ => r.engine_version = None,
                }
            }
            let c = check(&all, limits()).unwrap();
            assert!(!c.reasons.is_empty());
            assert!(c.levels.iter().all(|l| !l.clears));
            assert_eq!(c.highest, None);
        }
    }

    #[test]
    fn recomputes_from_turns_and_includes_failures_even_if_aggregates_are_stale() {
        let mut all = series();
        let level = &mut all[0].agents.as_mut().unwrap().levels[0];
        for t in &mut level.turns {
            t.ok = false;
            t.timed_out = t.turn == 0;
        }
        all[0].scenarios[0].requests.clear();
        all[0].thinking_observed.as_mut().unwrap().requests -= 8;
        let c = check(&all, limits()).unwrap();
        assert_eq!(c.highest, None);
        let t = &c.levels[0].trials[0];
        assert_eq!((t.p95_s, t.errors, t.timeouts), (None, 7, 1));
        assert!(t.misses.contains(&"Failed turns"));
    }

    #[test]
    fn duplicate_or_absent_session_tags_cannot_manufacture_independent_trials() {
        let mut runs = series();
        runs[1].agents.as_mut().unwrap().session_tags = runs[0].agents.as_ref().unwrap().session_tags.clone();
        assert_eq!(check(&runs, limits()).unwrap().highest, None);
        runs[1].agents.as_mut().unwrap().session_tags.clear();
        assert_eq!(check(&runs, limits()).unwrap().highest, None);
    }

    #[test]
    fn empty_replies_and_estimated_usage_do_not_clear_output_budgets() {
        let mut runs = series();
        runs[1].scenarios[0].requests[0].token_source = "estimate".into();
        let trial = &check(&runs, limits()).unwrap().levels[0].trials[1];
        assert!(trial.estimated_tps && trial.misses.is_empty());
        assert_eq!(
            check(
                &runs,
                Limits {
                    min_tps: Some(1.),
                    ..limits()
                }
            )
            .unwrap()
            .highest,
            None
        );
        runs[1].scenarios[0].requests[0].output_tokens = 0;
        runs[1].agents.as_mut().unwrap().levels[0].turns[0].output_tokens = 0;
        assert_eq!(check(&runs, limits()).unwrap().highest, None);
    }

    #[test]
    fn overlapping_turns_and_unmatched_request_evidence_are_rejected() {
        for case in 0..4 {
            let mut runs = series();
            let b = &mut runs[1];
            match case {
                0 => b.agents.as_mut().unwrap().levels[0].turns[1].start_s = 0.,
                1 => b.scenarios[0].requests[0].output_tokens += 1,
                2 => b.scenarios[0].requests[0].thinking_signals.push("think_tags".into()),
                _ => b.scenarios[0].requests.clear(),
            }
            assert!(check(&runs, limits()).is_err());
        }
    }
}

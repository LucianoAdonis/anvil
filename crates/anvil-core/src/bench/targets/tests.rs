use super::*;
use crate::bench::{
    ScenarioResult, metrics::RequestMetrics, runner, snapshot::EngineSnapshot, suite,
    thinking::ThinkingObserved,
};
use crate::engines::EngineKind;

fn example(suite: suite::Suite) -> BenchResult {
    let mut run = BenchResult {
        id: "private-id".into(),
        engine: EngineKind::LlamaCpp,
        endpoint: "loopback:8080".into(),
        model: "private.gguf".into(),
        suite: suite.id.clone(),
        thinking_requested: "off".into(),
        engine_state: Some(EngineSnapshot {
            source: "llamacpp-props".into(),
            parallel: Some(2),
            ..Default::default()
        }),
        ..Default::default()
    };
    let mut count = 0;
    for spec in suite.scenarios {
        let n = spec.repeats * spec.concurrency;
        count += n;
        let q = RequestMetrics {
            ttft_s: 0.25,
            e2e_s: 2.25,
            decode_tps: 15.,
            output_tokens: 31,
            token_source: "usage".into(),
            ..Default::default()
        };
        run.scenarios.push(ScenarioResult {
            id: spec.id,
            concurrency: spec.concurrency,
            max_tokens: spec.max_tokens,
            prompt_tokens_target: spec.prompt_tokens,
            requests: vec![q; n as usize],
            ignore_eos: spec.fixed_output,
            warmed: spec.prompt_tokens >= runner::WARM_EACH_FROM,
            ..Default::default()
        });
    }
    run.thinking_observed = Some(ThinkingObserved {
        state: "off".into(),
        requests: count,
        ..Default::default()
    });
    run
}

fn quick() -> BenchResult {
    example(suite::suite("quick").unwrap())
}
fn limits() -> Targets {
    Targets {
        first_ms: Some(250.),
        reply_ms: Some(2250.),
        min_tps: Some(15.),
        meet: 80,
        scenario: None,
    }
}

#[test]
fn exact_thresholds_are_inclusive_and_output_has_no_local_identifiers() {
    let r = check(&quick(), limits()).unwrap();
    assert_eq!(r.outcome, Outcome::Met);
    assert_eq!(r.rows[0].needed, 4);
    assert_eq!(r.rows[0].matched, 5);
    assert!(r.rows[0].first_p95_ms.is_none());
    let text = serde_json::to_string(&r).unwrap();
    for x in ["private", "loopback", "8080"] {
        assert!(!text.contains(x));
    }
}

#[test]
fn thresholds_apply_together_on_the_same_request_and_within_each_scenario() {
    let mut run = quick();
    run.scenarios[0].requests[1].ttft_s = 0.251;
    run.scenarios[0].requests[4].e2e_s = 2.26;
    for q in &mut run.scenarios[0].requests {
        q.decode_tps = 30. / (q.e2e_s - q.ttft_s);
    }
    let summary = check(&run, limits()).unwrap();
    assert_eq!(summary.outcome, Outcome::Missed);
    assert_eq!(summary.rows[0].misses, vec![2, 5]);
    assert_eq!(summary.rows[0].matched, 3);
    assert_eq!(summary.rows[1].outcome, Outcome::Met);
    assert_eq!(
        check(
            &run,
            Targets {
                scenario: Some(run.scenarios[1].id.clone()),
                ..limits()
            }
        )
        .unwrap()
        .outcome,
        Outcome::Met
    );
}

#[test]
fn reported_estimates_and_buffered_replies_cannot_pass_a_decode_target() {
    for change in ["estimate", "buffer", "bad", "zero"] {
        let mut run = quick();
        let q = &mut run.scenarios[0].requests[0];
        match change {
            "estimate" => q.token_source = "estimate".into(),
            "buffer" => q.buffered = true,
            "bad" => q.decode_tps = f64::NAN,
            _ => q.output_tokens = 0,
        }
        assert_eq!(check(&run, limits()).unwrap().outcome, Outcome::Review);
    }
}

#[test]
fn refusal_for_incomplete_or_unrelated_workloads_and_bad_targets() {
    assert!(check(&quick().slim(), limits()).is_err());
    for t in [
        Targets {
            meet: 0,
            ..limits()
        },
        Targets {
            meet: 101,
            ..limits()
        },
        Targets {
            first_ms: Some(-1.),
            ..limits()
        },
        Targets {
            reply_ms: Some(f64::NAN),
            ..limits()
        },
        Targets {
            first_ms: None,
            reply_ms: None,
            min_tps: None,
            ..limits()
        },
        Targets {
            scenario: Some("absent".into()),
            ..limits()
        },
    ] {
        assert!(check(&quick(), t).is_err());
    }
}

#[test]
fn missing_evidence_and_forced_thinking_block_success() {
    for change in [
        "noisy", "missing", "thinking", "forced", "slots", "failed", "early", "time",
    ] {
        let mut run = quick();
        match change {
            "noisy" => run.validity = Validity::Noisy,
            "missing" => run.thinking_observed = None,
            "thinking" => run.scenarios[0].requests[0]
                .thinking_signals
                .push("tags".into()),
            "forced" => run.thinking_forced = true,
            "slots" => run.engine_state = None,
            "failed" => {
                run.scenarios[0].requests.pop();
                run.scenarios[0].errors.push("private".into());
            }
            "early" => run.scenarios[0].requests[0].ended_early = true,
            _ => run.scenarios[0].requests[0].e2e_s = 0.1,
        }
        assert_eq!(
            check(&run, limits()).unwrap().outcome,
            Outcome::Review,
            "{change}"
        );
    }
}

#[test]
fn rounding_and_tail_timings_use_recorded_samples_only() {
    let mut run = example(suite::parallel_sweep(&[8]));
    run.run_type = "parallel-sweep".into();
    for (i, q) in run.scenarios[0].requests.iter_mut().enumerate() {
        q.ttft_s = (i + 1) as f64 / 1000.;
        q.e2e_s = 2. + q.ttft_s;
    }
    let r = check(&run, limits()).unwrap();
    assert_eq!(r.rows[0].first_p95_ms, Some(23.));
    assert_eq!(r.rows[0].needed, 20);
    assert_eq!(r.rows[0].concurrency, 8);
    assert_eq!(r.slots, Some(2));
}

#[test]
fn checks_timings_fixed_outputs_settings_and_thinking_against_the_trace() {
    for case in ["speed", "settings", "hidden", "unknown"] {
        let mut run = quick();
        match case {
            "speed" => {
                for q in &mut run.scenarios[0].requests {
                    q.decode_tps = 50.;
                }
            }
            "settings" => run.settings_not_verified = true,
            "unknown" => run.engine_state.as_mut().unwrap().source = "none".into(),
            _ => run.thinking_observed.as_mut().unwrap().reasoning_chars = 500,
        }
        assert_eq!(
            check(&run, limits()).unwrap().outcome,
            Outcome::Review,
            "{case}"
        );
    }
    let run = example(suite::suite("standard").unwrap());
    let report = check(&run, limits()).unwrap();
    let long = report
        .rows
        .iter()
        .find(|s| s.scenario == "long-output")
        .unwrap();
    assert!(long.early > 0);
    assert_eq!(long.outcome, Outcome::Review);
}

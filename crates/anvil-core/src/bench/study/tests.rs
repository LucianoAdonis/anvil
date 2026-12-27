use super::*;
use crate::{
    bench::{
        ScenarioResult,
        metrics::{RequestMetrics, summarize},
        snapshot::EngineSnapshot,
        suite,
        thinking::ThinkingObserved,
    },
    engines::EngineKind,
    hardware::HardwareSummary,
};

pub(in crate::bench) fn run(id: &str, speed: f64) -> BenchResult {
    let mut r = BenchResult {
        id: id.into(),
        created_at: format!("2026-12-26T12:00:0{id}Z"),
        model: "private.gguf".into(),
        endpoint: "loopback:8222".into(),
        suite: "quick".into(),
        engine: EngineKind::LlamaCpp,
        engine_version: Some("private-build".into()),
        thinking_requested: "off".into(),
        hardware: Some(HardwareSummary {
            os: "Mac".into(),
            cpu: "private-cpu".into(),
            ram_gb: 32,
            gpus: vec![],
            vram_gb: 0,
        }),
        engine_state: Some(EngineSnapshot {
            source: "llamacpp-props".into(),
            parallel: Some(1),
            context: Some(8192),
            ..Default::default()
        }),
        thinking_observed: Some(ThinkingObserved {
            state: "off".into(),
            requests: 10,
            ..Default::default()
        }),
        ..Default::default()
    };
    for s in suite::suite("quick").unwrap().scenarios {
        let first = if s.id == "chat" { 0.1 } else { 1. };
        let q = RequestMetrics {
            ttft_s: first,
            e2e_s: first + 100. / speed,
            prompt_tokens: s.prompt_tokens as u64,
            output_tokens: 101,
            token_source: "usage".into(),
            decode_tps: speed,
            prefill_tps: s.prompt_tokens as f64 / first,
            ..Default::default()
        };
        r.scenarios.push(ScenarioResult {
            id: s.id,
            concurrency: s.concurrency,
            prompt_tokens_target: s.prompt_tokens,
            max_tokens: s.max_tokens,
            requests: vec![q.clone(); 5],
            ttft_s: summarize(&[first; 5]),
            prefill_tps: summarize(&[q.prefill_tps; 5]),
            decode_tps: summarize(&[speed; 5]),
            output_tokens: summarize(&[101.; 5]),
            prompt_tokens: summarize(&[s.prompt_tokens as f64; 5]),
            ..Default::default()
        });
    }
    r
}

fn study(a: &[BenchResult], b: &[BenchResult]) -> Result<Study> {
    compare_groups(&a.iter().collect::<Vec<_>>(), &b.iter().collect::<Vec<_>>())
}

#[test]
fn requires_all_cross_pairs_and_never_relinks_files() {
    let a = [run("1", 45.), run("2", 50.)];
    let mut b = [run("3", 60.), run("4", 65.), run("5", 70.)];
    for r in &mut b {
        r.engine_version = Some("private-next".into());
    }
    let result = study(&a, &b).unwrap();
    assert_eq!(result.rows.len(), 5);
    let writing = &result.rows[1];
    assert_eq!(writing.pairs.len(), 6);
    assert_eq!(writing.before.len(), 2);
    assert_eq!(writing.after.len(), 3);
    assert_eq!(writing.finding, Finding::Improved);
    assert_eq!(result.rows[0].finding, Finding::NoDirection);
    assert_eq!(result.changes, vec!["Engine build"]);
    assert!(b.iter().all(|r| r.repeat_of.is_none()));
    assert!(super::super::report::compare(&a[0], &b[0]).repeat.is_none());
    let out = serde_json::to_string(&result).unwrap();
    for x in ["private", "loopback", "8222", "2026-12"] {
        assert!(!out.contains(x));
    }
}

#[test]
fn one_counterexample_prevents_a_unanimous_claim() {
    let a = [run("1", 40.), run("2", 55.)];
    let b = [run("3", 50.), run("4", 60.)];
    let r = study(&a, &b).unwrap();
    assert_eq!(r.rows[1].finding, Finding::Mixed);
    assert_eq!(r.rows[1].pairs[2].trend, Trend::Regressed);
    assert!(!r.clears);
    assert_eq!(
        study(&[run("5", 80.), run("6", 90.)], &b).unwrap().rows[1].finding,
        Finding::Regressed
    );
}

#[test]
fn refuses_duplicates_unknown_identity_and_inconsistent_settings() {
    let a = [run("1", 40.), run("2", 41.)];
    assert!(study(&a, &a).is_err());
    assert!(study(&a[..1], &[run("3", 44.), run("4", 47.)]).is_err());
    for case in [
        "config",
        "thinking",
        "samples",
        "host",
        "timestamp",
        "unobserved",
        "scenario",
        "quality",
    ] {
        let mut b = [run("3", 44.), run("4", 47.)];
        match case {
            "config" => b[0].engine_state.as_mut().unwrap().parallel = Some(4),
            "thinking" => b[0].thinking = "on".into(),
            "samples" => {
                b[0].scenarios[0].requests.pop();
            }
            "host" => b[0].hardware = None,
            "timestamp" => b[0].created_at = a[0].created_at.clone(),
            "unobserved" => b[1].thinking_observed = None,
            "scenario" => b[0].scenarios[0].id = "private".into(),
            _ => b[1].run_type = "quality".into(),
        }
        assert!(study(&a, &b).is_err(), "{case}");
    }
}

#[test]
fn noisy_trials_block_a_direction_and_cannot_pass_the_gate() {
    let a = [run("1", 40.), run("2", 45.)];
    let mut b = [run("3", 80.), run("4", 92.)];
    b[0].validity = Validity::Noisy;
    let r = study(&a, &b).unwrap();
    assert!(r.rows.iter().all(|row| row.finding == Finding::Review));
    assert!(!r.clears);
}

#[test]
fn separate_slot_counts_are_visible_as_a_combined_change() {
    let mut b = [run("3", 48.), run("4", 53.)];
    for r in &mut b {
        r.engine_state.as_mut().unwrap().parallel = Some(4);
    }
    let r = study(&[run("1", 38.), run("2", 42.)], &b).unwrap();
    assert_eq!((r.before.slots, r.after.slots), (1, 4));
    assert!(r.changes.contains(&"Parallel slots"));
}

#[test]
fn rejects_aliases_different_snapshot_models_and_inconsistent_raw_samples() {
    for case in ["alias", "different", "ttft", "decode", "summary"] {
        let mut a = [run("1", 45.), run("2", 50.)];
        let mut b = [run("3", 60.), run("4", 65.)];
        match case {
            "alias" => {
                for r in a.iter_mut().chain(b.iter_mut()) {
                    r.model = "lmstudio-quick".into();
                }
            }
            "different" => {
                for r in &mut a {
                    r.engine_state.as_mut().unwrap().model = Some("original".into());
                }
                for r in &mut b {
                    r.engine_state.as_mut().unwrap().model = Some("other".into());
                }
            }
            "ttft" => b[0].scenarios[0].requests[1].ttft_s = 0.,
            "decode" => b[0].scenarios[0].requests[1].decode_tps = f64::NAN,
            _ => b[0].scenarios[0].decode_tps.median = 1000.,
        }
        assert!(study(&a, &b).is_err(), "{case}");
    }
}

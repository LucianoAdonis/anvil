//! Offline command-level checks. Only generated fixtures in an isolated store.
use anvil_core::{
    bench::{BenchResult, ScenarioResult, metrics::summarize, snapshot::EngineSnapshot, suite, thinking::ThinkingObserved},
    engines::EngineKind,
    store::Store,
};
use std::process::Command;

fn fixture(id: &str, parent: Option<&str>, speed: f64) -> BenchResult {
    BenchResult {
        id: id.into(),
        model: "model.gguf".into(),
        endpoint: "loopback:8000".into(),
        engine: EngineKind::LlamaCpp,
        created_at: id.into(),
        repeat_of: parent.map(String::from),
        suite: "quick".into(),
        thinking_observed: Some(ThinkingObserved { state: "off".into(), requests: 10, ..Default::default() }),
        engine_state: Some(EngineSnapshot {
            source: "llamacpp-props".into(),
            parallel: Some(1),
            context: Some(8192),
            ..Default::default()
        }),
        scenarios: suite::suite("quick")
            .unwrap()
            .scenarios
            .into_iter()
            .map(|s| ScenarioResult {
                id: s.id,
                concurrency: s.concurrency,
                prompt_tokens_target: s.prompt_tokens,
                max_tokens: s.max_tokens,
                requests: vec![Default::default(); s.repeats as usize],
                ttft_s: summarize(&[0.1; 5]),
                prefill_tps: summarize(&[500.; 5]),
                decode_tps: summarize(&[speed; 5]),
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    }
}

#[test]
fn saved_workload_history_and_regression_exit_code() {
    let home = std::env::temp_dir().join(format!(
        "anvil-offline-replay-{}-{}",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    ));
    std::fs::create_dir(&home).unwrap();
    let store = Store::open(&home).unwrap();
    for r in [fixture("a", None, 100.), fixture("b", Some("a"), 110.), fixture("c", Some("a"), 80.), fixture("d", Some("c"), 120.)]
    {
        store.save_result(&r).unwrap();
    }
    let mut wrong = fixture("e", Some("a"), 200.);
    wrong.thinking = "on".into();
    store.save_result(&wrong).unwrap();
    let run = |args: &str, ok: bool| {
        let output =
            Command::new(env!("CARGO_BIN_EXE_anvil")).args(args.split_whitespace()).env("ANVIL_HOME", &home).output().unwrap();
        assert_eq!(output.status.success(), ok, "{args}: {}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap()
    };
    let as_json = |s: &str| serde_json::from_str::<serde_json::Value>(s).unwrap();
    let plan = as_json(&run("repeat a --json", true));
    assert_eq!(plan["recipe"]["context_needed"], 4646);
    assert!(plan["loaded"].is_null());
    assert!(run("repeat a", true).contains("Offline plan"));
    for args in [
        "repeat a --yes",
        "repeat a --url http://remote",
        "report a --baseline",
        "report c --baseline --series",
        "report a --vs c --gate",
        "report a --series --vs b",
    ] {
        run(args, false);
    }
    assert_eq!(as_json(&run("report b --baseline --gate --json", true))["decision"], "no_regression_detected");
    assert_eq!(as_json(&run("report c --baseline --gate --json", false))["decision"], "regression");
    assert_eq!(as_json(&run("report e --baseline --gate --json", false))["decision"], "inconclusive");
    assert_eq!(as_json(&run("report a --vs e --json", true))["comparable"], false);
    let series = as_json(&run("report a --series --json", true));
    assert_eq!(series.as_array().unwrap().len(), 3);
    assert_eq!(series[0]["comparison"]["a"], "a");
    assert_eq!(series[0]["comparison"]["b"], "b");
    assert_eq!(series[2]["comparison"]["comparable"], false);
    let md = run("report a --series", true);
    assert!(md.contains("a vs b") && md.contains("a vs c") && md.contains("Not compared") && !md.contains("a vs d"));
    assert_eq!(store.results().unwrap().len(), 5);
    let mut measured = fixture("service", None, 20.);
    measured.thinking_requested = "off".into();
    for s in &mut measured.scenarios {
        for q in &mut s.requests {
            q.ttft_s = if s.id == "chat" { 0.25 } else { 3.0 };
            q.e2e_s = q.ttft_s + 1.;
            q.decode_tps = 20.;
            q.output_tokens = 21;
            q.token_source = "usage".into();
        }
    }
    store.save_result(&measured).unwrap();
    assert_eq!(as_json(&run("targets service --first-ms 300 --gate --json", false))["outcome"], "missed");
    assert_eq!(as_json(&run("targets service --first-ms 300 --scenario chat --gate --json", true))["outcome"], "met");
    assert_eq!(as_json(&run("targets service --min-tps 20 --meet 80 --gate --json", true))["slots"], 1);
    assert_eq!(as_json(&run("targets a --reply-ms 2500 --gate --json", false))["outcome"], "review");
    assert!(run("targets service --first-ms 300", true).contains("Missed"));
    for invalid in ["targets service", "targets service --reply-ms -4", "targets service --min-tps NaN", "targets a b --meet 30"] {
        run(invalid, false);
    }
    for (i, speed) in [20., 22., 29., 31.].into_iter().enumerate() {
        let mut trial = measured.clone();
        trial.id = format!("private-{i}");
        trial.created_at = format!("2026-12-26T10:00:0{i}Z");
        trial.engine_version = Some(if i < 2 { "one".into() } else { "two".into() });
        trial.hardware = Some(anvil_core::hardware::HardwareSummary {
            os: "test".into(), cpu: "example".into(), ram_gb: 16, gpus: vec![], vram_gb: 0,
        });
        for s in &mut trial.scenarios {
            for q in &mut s.requests {
                q.e2e_s = q.ttft_s + 20. / speed;
                q.decode_tps = speed;
                q.prompt_tokens = s.prompt_tokens_target as u64;
                q.prefill_tps = q.prompt_tokens as f64 / q.ttft_s;
            }
            s.ttft_s = summarize(&[s.requests[0].ttft_s; 5]);
            s.prefill_tps = summarize(&[s.requests[0].prefill_tps; 5]);
            s.decode_tps = summarize(&[speed; 5]);
            s.prompt_tokens = summarize(&[s.prompt_tokens_target as f64; 5]);
            s.output_tokens = summarize(&[21.; 5]);
        }
        if i == 2 { trial.repeat_of = Some("private-0".into()); }
        store.save_result(&trial).unwrap();
    }
    run("change private-0 private-2 --intent build --meet 95", false);
    run("targets private-0 --meet 95", false);
    let check = run("change private-0 private-2 --intent build --min-tps 25 --gate --json", true);
    assert_eq!(as_json(&check)["clears"], true);
    assert!(!check.contains("private-") && !check.contains("stamp"));
    assert!(run("change private-0 private-2 --intent build --min-tps 80 --gate", false).contains("did not pass"));
    run("change private-0 private-2 --intent control --min-tps 25 --gate", false);
    run("change private-0 private-2 --intent bogus --min-tps 25", false);
    run("change private-1 private-2 --intent build --min-tps 25", false);
    run("change private-2 private-0 --intent build --min-tps 25", false);
    run("change private-0 private-2 --intent build --first-ms 500 --scenario chat", false);
    let study = run("study private-0 private-1 vs private-2 private-3 --gate --json", true);
    assert!(!study.contains("private-"));
    assert_eq!(as_json(&study)["rows"][1]["finding"], "improved");
    assert!(run("study private-2 private-3 vs private-0 private-1 --gate --pairs", false).contains("Regressed"));
    run("study private-0 private-1 vs private-0 private-1", false);
    run("study private-0 private-1", false);
    std::fs::remove_dir_all(home).unwrap();
}

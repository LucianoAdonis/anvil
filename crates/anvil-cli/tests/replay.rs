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
    std::fs::remove_dir_all(home).unwrap();
}

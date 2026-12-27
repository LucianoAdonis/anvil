//! Exercise the actual CLI in an isolated store. No inference, downloads or discovery.
use anvil_core::{
    bench::{
        BenchResult,
        agents::{AgentConfig, MultiAgentReport, TurnRecord, summarize_level},
        snapshot::EngineSnapshot,
        thinking::ThinkingObserved,
    },
    hardware::HardwareSummary,
    store::Store,
};
use std::process::Command;

#[test]
fn only_the_requested_measured_level_can_satisfy_a_capacity_gate() {
    let home = std::env::temp_dir().join(format!(
        "anvil-capacity-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&home).unwrap();
    let store = Store::open(&home).unwrap();
    for id in ["private-a", "private-b", "private-c"] {
        let levels: Vec<anvil_core::bench::agents::AgentLevel> = [1, 4]
            .into_iter()
            .map(|agents| {
                let seconds = if agents == 4 && id == "private-c" { 12. } else { 5. };
                let turns = (0..agents)
                    .flat_map(|agent| {
                        (0..8).map(move |turn| TurnRecord {
                            agent,
                            turn,
                            latency_s: seconds,
                            start_s: f64::from(turn) * seconds,
                            ok: true,
                            output_tokens: 100,
                            ..Default::default()
                        })
                    })
                    .collect();
                summarize_level(agents, seconds * 8., turns)
            })
            .collect();
        let r = BenchResult {
            id: id.into(),
            model: "private".into(),
            hardware: Some(HardwareSummary {
                os: "test".into(),
                cpu: "test".into(),
                ram_gb: 16,
                gpus: vec![],
                vram_gb: 0,
            }),
            source: Some("anvil".into()),
            engine_version: Some("b111".into()),
            endpoint: "loopback:9132".into(),
            run_type: "multi-agent".into(),
            suite: "multi-agent".into(),
            engine_state: Some(EngineSnapshot {
                source: "llamacpp-props".into(),
                parallel: Some(4),
                context: Some(8192),
                ..Default::default()
            }),
            thinking_observed: Some(ThinkingObserved {
                state: "off".into(),
                requests: 40,
                ..Default::default()
            }),
            scenarios: levels
                .iter()
                .map(|l| anvil_core::bench::ScenarioResult {
                    id: format!("agents-{}", l.agents),
                    concurrency: l.agents,
                    requests: l
                        .turns
                        .iter()
                        .map(|t| anvil_core::bench::metrics::RequestMetrics {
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
                session_tags: levels.iter().map(|l| format!("{id}-{}", l.agents)).collect(),
                levels,
                config: Some(AgentConfig {
                    levels: vec![1, 4],
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        store.save_result(&r).unwrap();
    }
    let run = |args: &str, ok: bool| {
        let output = Command::new(env!("CARGO_BIN_EXE_anvil"))
            .args(["capacity", "private-a", "private-b", "private-c"])
            .args(args.split_whitespace())
            .env("ANVIL_HOME", &home)
            .output()
            .unwrap();
        assert_eq!(output.status.success(), ok, "{args} {}", String::from_utf8_lossy(&output.stderr));
        let stdout = String::from_utf8(output.stdout).unwrap();
        assert!(!stdout.contains("private"));
        stdout
    };
    let result = run("--p95 10 --require-agents 4 --json", false);
    assert_eq!(serde_json::from_str::<serde_json::Value>(&result).unwrap()["highest"], 1);
    assert!(run("--p95 15 --require-agents 4", true).contains("Highest tested count meeting all limits: 4"));
    run("--p95 15 --require-agents 2", false);
    run("--p95 15 --min-tps 80 --require-agents 4", false);
    run("--p95 15 --wall 90 --require-agents 4", false);
    run("--p95 15 --fairness 1.2 --require-agents 1", true);
    for bad in [
        "--p95 NaN",
        "--p95 0",
        "--fairness nope",
        "--p95 xyz",
        "--require-agents 0",
        "--require-agents 999",
    ] {
        run(bad, false);
    }
    let _ = std::fs::remove_dir_all(home);
}

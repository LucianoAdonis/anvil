//! Smoke tests of the built `anvil` binary. Each runs with its own empty ANVIL_HOME and touches
//! no engine and no network.

use std::process::{Command, Output};

fn anvil(args: &[&str]) -> Output {
    let home = std::env::temp_dir().join(format!("anvil-cli-test-{}-{}", std::process::id(), args.join("_").replace(['/', '\\', ' ', '='], "-")));
    std::fs::create_dir_all(&home).unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_anvil")).args(args).env("ANVIL_HOME", &home).output().unwrap();
    let _ = std::fs::remove_dir_all(&home);
    out
}

fn text(o: &Output) -> String {
    format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))
}

#[test]
fn help_and_version() {
    let h = anvil(&["--help"]);
    assert!(h.status.success());
    assert!(text(&h).contains("anvil profiles show <name>"));
    let help = text(&h);
    for command in ["anvil change ", "anvil targets "] {
        let section = help.split_once(command).unwrap().1.split("\n  anvil ").next().unwrap();
        assert!(section.contains("at least one positive target"), "{section}");
        assert!(section.contains("--first-ms") && section.contains("--reply-ms") && section.contains("--min-tps"));
    }
    let v = anvil(&["--version"]);
    assert!(v.status.success());
    assert_eq!(String::from_utf8_lossy(&v.stdout).trim(), format!("anvil {}", env!("CARGO_PKG_VERSION")));
}

#[test]
fn licenses_reproduces_the_published_notices_offline() {
    let result = anvil(&["licenses"]);
    assert!(result.status.success());
    assert!(result.stderr.is_empty());
    let notices = include_bytes!("../../../docs/licensing/THIRD-PARTY-NOTICES.txt");
    assert!(result.stdout.as_slice() == notices, "CLI notices differ from the distribution");
}

#[test]
fn suites_lists_and_prints_json() {
    let o = anvil(&["suites"]);
    assert!(o.status.success(), "{}", text(&o));
    assert!(text(&o).contains("quick"));
    let j = anvil(&["suites", "--json"]);
    let v: serde_json::Value = serde_json::from_slice(&j.stdout).unwrap();
    assert!(v.as_array().unwrap().iter().any(|s| s["id"] == "deep"));
}

#[test]
fn unknown_commands_and_flags_fail() {
    let o = anvil(&["frobnicate"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(text(&o).contains("unknown command: frobnicate"));
    let o = anvil(&["bench", "--suit", "deep"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(text(&o).contains("unknown flag --suit"));
    let o = anvil(&["bench", "--thinking", "bogus"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(text(&o).contains("off, on or default"));
}

#[test]
fn empty_lists_as_json() {
    for cmd in ["results", "profiles"] {
        let o = anvil(&[cmd, "--json"]);
        assert!(o.status.success(), "{}", text(&o));
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&o.stdout).unwrap(), serde_json::json!([]), "{cmd}");
    }
    let o = anvil(&["profiles", "show", "nope"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(text(&o).contains("no profile named nope"));
}

#[test]
fn mcp_answers_a_client_on_stdio_and_ends_with_it() {
    use std::io::Write;
    use std::process::Stdio;
    let home = std::env::temp_dir().join(format!("anvil-cli-mcp-{}", std::process::id()));
    std::fs::create_dir_all(&home).unwrap();
    let mut p = Command::new(env!("CARGO_BIN_EXE_anvil"))
        .args(["mcp", "--read-only"])
        .env("ANVIL_HOME", &home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let init = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}"#;
    // Closing stdin is how a client leaves; the server must end by itself.
    writeln!(p.stdin.take().unwrap(), "{init}").unwrap();
    let out = p.wait_with_output().unwrap();
    let _ = std::fs::remove_dir_all(&home);
    // Every line on stdout is protocol, nothing else.
    let lines: Vec<serde_json::Value> = String::from_utf8_lossy(&out.stdout).lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(lines[0]["result"]["serverInfo"]["name"], "anvil", "{}", text(&out));
}

#[test]
fn mcp_takes_only_its_own_flag() {
    let o = anvil(&["mcp", "serve"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(text(&o).contains("--read-only"));
}

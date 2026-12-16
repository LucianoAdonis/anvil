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
    let v = anvil(&["--version"]);
    assert!(v.status.success());
    assert_eq!(String::from_utf8_lossy(&v.stdout).trim(), format!("anvil {}", env!("CARGO_PKG_VERSION")));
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

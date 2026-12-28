// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::ffi::OsStr;

// Never start a benchmark-capable server because a client misspelled --read-only.
fn mcp_read_only(args: &[impl AsRef<OsStr>]) -> Result<bool, &'static str> {
    match args {
        [] => Ok(false),
        [flag] if flag.as_ref() == "--read-only" => Ok(true),
        _ => Err("Usage: anvil-app mcp [--read-only]"),
    }
}

fn main() {
    // `anvil-app mcp` serves an LLM app over stdin and stdout and opens no window.
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(OsStr::new("mcp")) {
        match mcp_read_only(&args.collect::<Vec<_>>()) {
            Ok(read_only) => anvil_lib::serve_mcp(read_only),
            Err(message) => {
                eprintln!("{message}");
                std::process::exit(2);
            }
        }
    }
    anvil_lib::run()
}

#[test]
fn desktop_mcp_rejects_invalid_options_instead_of_enabling_benchmarks() {
    assert_eq!(mcp_read_only(&[] as &[&str]), Ok(false));
    assert_eq!(mcp_read_only(&["--read-only"]), Ok(true));
    assert!(mcp_read_only(&["--readonly"]).is_err());
    assert!(mcp_read_only(&["--read-only=true"]).is_err());
    assert!(mcp_read_only(&["--read-only", "extra"]).is_err());
}

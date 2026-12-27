// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `anvil-app mcp` serves an LLM app over stdin and stdout and opens no window.
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() == Some("mcp") {
        anvil_lib::serve_mcp(args.any(|a| a == "--read-only"));
    }
    anvil_lib::run()
}

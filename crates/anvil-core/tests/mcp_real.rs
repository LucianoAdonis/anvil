//! Starts real MCP servers from the catalog and lists their tools. Needs Node.js and uv on PATH and
//! downloads the packages on first run, so it is ignored by default:
//!
//! ```text
//! cargo test -p anvil-core --test mcp_real -- --ignored --nocapture
//! ```

use std::time::Duration;

use anvil_core::tools::agent::{bind, run_loop, Approver, CallView, ChatBackend, LoopOptions, SessionRunner};
use anvil_core::tools::catalog;
use anvil_core::tools::config::{launch_spec, ServerSetting};
use anvil_core::tools::mcp::{test_server, McpSession, Sessions};
use serde_json::{json, Value};

fn spec(id: &str, dirs: Vec<String>) -> anvil_core::tools::config::LaunchSpec {
    let s = ServerSetting { id: id.into(), enabled: true, dirs, ..Default::default() };
    launch_spec(&s, &catalog::bundled()).unwrap()
}

#[tokio::test]
#[ignore]
async fn real_servers_list_their_tools() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("hello.txt"), "hello from anvil").unwrap();
    for (id, dirs, expect) in [
        ("time", vec![], "get_current_time"),
        ("everything", vec![], "echo"),
        ("filesystem", vec![dir.path().display().to_string()], "read_text_file"),
        ("fetch", vec![], "fetch"),
    ] {
        let r = test_server(&spec(id, dirs), Duration::from_secs(180)).await;
        println!(
            "{id}: ok={} protocol={:?} server={:?} tools={:?} {:.1}s error={:?}",
            r.ok,
            r.server.as_ref().map(|s| s.protocol.clone()),
            r.server.as_ref().and_then(|s| s.name.clone()),
            r.tools.iter().map(|t| t.name.clone()).collect::<Vec<_>>(),
            r.seconds,
            r.error
        );
        assert!(r.ok, "{id}: {:?} {:?}", r.error, r.stderr);
        assert!(r.tools.iter().any(|t| t.name == expect), "{id} lacks {expect}");
    }
}

struct Scripted(std::sync::Mutex<Vec<Value>>);
impl ChatBackend for Scripted {
    fn complete(&self, _m: &[Value], _t: &[Value]) -> impl std::future::Future<Output = anvil_core::Result<Value>> + Send {
        let r = self.0.lock().unwrap().pop().unwrap();
        async move { Ok(r) }
    }
}
struct Yes;
impl Approver for Yes {
    fn approve(&self, _c: &CallView) -> impl std::future::Future<Output = bool> + Send {
        async { true }
    }
}

/// The tool loop against the real filesystem server: read_text_file runs without asking.
#[tokio::test]
#[ignore]
async fn real_loop_reads_a_file() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("hello.txt");
    std::fs::write(&file, "hello from anvil").unwrap();
    let s = spec("filesystem", vec![dir.path().display().to_string()]);
    let session = McpSession::spawn(&s, Duration::from_secs(180)).await.unwrap();
    let tools = session.list_tools().await.unwrap();
    let bindings = bind(&[(s.id.clone(), s.risk, s.network, vec![], tools)]);
    let mut sessions = Sessions::default();
    sessions.by_id.insert(s.id.clone(), session);
    let args = json!({"path": file.display().to_string()}).to_string();
    let backend = Scripted(std::sync::Mutex::new(vec![
        json!({"content": "It says hello."}),
        json!({"content": "", "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "filesystem__read_text_file", "arguments": args}}]}),
    ]));
    let runner = SessionRunner { sessions: &sessions, timeout: Duration::from_secs(30) };
    let mut events = vec![];
    let out = run_loop(&backend, &runner, &Yes, &bindings, vec![json!({"role": "user", "content": "read it"})], &LoopOptions::default(), &Default::default(), |e| events.push(e)).await.unwrap();
    let result = out.messages.iter().find(|m| m["role"] == "tool").unwrap();
    println!("{}", serde_json::to_string_pretty(&events).unwrap());
    assert!(result["content"].as_str().unwrap().contains("hello from anvil"));
    sessions.close_all().await;
}

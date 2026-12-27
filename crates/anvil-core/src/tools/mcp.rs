//! A thin MCP client over stdio, on top of the official Rust SDK (`rmcp`).
//!
//! `rmcp` does the protocol: it probes with `server/discover` (MCP 2026-07-28) and falls back to
//! the `initialize` handshake for older servers, pages through `tools/list` and correlates
//! requests. This module starts the server process, keeps the last lines of its stderr for the
//! UI, and turns rmcp's types into small serializable ones.

use std::collections::{BTreeMap, VecDeque};
use std::process::Stdio;
use std::sync::{Arc, Mutex, atomic::AtomicBool};
use std::time::{Duration, Instant};

use rmcp::model::{CallToolRequestParams, ClientCapabilities, ClientConfig, Implementation, ProtocolVersion};
use rmcp::service::RunningService;
use rmcp::transport::TokioChildProcess;
use rmcp::{ClientLifecycleMode, ClientServiceExt, RoleClient};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, BufReader};

use super::config::LaunchSpec;
use crate::{Error, Result};

/// Lines of stderr kept per server.
const STDERR_LINES: usize = 200;

/// What a tool says about itself (MCP tool annotations; hints, not guarantees).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ToolHints {
    /// Default false.
    pub read_only: Option<bool>,
    /// Default true (meaningful only when not read-only).
    pub destructive: Option<bool>,
    pub idempotent: Option<bool>,
    /// Default true: the tool reaches outside the PC.
    pub open_world: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct McpTool {
    pub name: String,
    pub title: Option<String>,
    pub description: Option<String>,
    /// JSON Schema of the arguments.
    pub input_schema: Value,
    pub hints: ToolHints,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ServerSummary {
    /// Negotiated MCP version, e.g. `2026-07-28` or `2025-11-25`.
    pub protocol: String,
    pub name: Option<String>,
    pub version: Option<String>,
    pub instructions: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ToolOutput {
    pub is_error: bool,
    /// Text for the model: text blocks joined, other blocks described in one line each.
    pub text: String,
    /// The raw `content` array.
    pub content: Value,
    pub structured: Option<Value>,
}

/// Result of starting a server and listing its tools.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TestReport {
    pub id: String,
    pub command: String,
    pub ok: bool,
    pub server: Option<ServerSummary>,
    pub tools: Vec<McpTool>,
    pub error: Option<String>,
    pub stderr: Vec<String>,
    pub seconds: f64,
}

type Stderr = Arc<Mutex<VecDeque<String>>>;

pub struct McpSession {
    service: RunningService<RoleClient, ClientConfig>,
    stderr: Stderr,
    private: bool,
    pub summary: ServerSummary,
}

fn client_config() -> ClientConfig {
    ClientConfig::new(ClientCapabilities::default(), Implementation::new("anvil", env!("CARGO_PKG_VERSION")))
}

fn lifecycle() -> ClientLifecycleMode {
    ClientLifecycleMode::Auto { preferred_versions: vec![ProtocolVersion::LATEST], legacy_version: None }
}

fn summary_of(service: &RunningService<RoleClient, ClientConfig>) -> ServerSummary {
    match service.peer_info() {
        Some(info) => ServerSummary {
            protocol: info.protocol_version.to_string(),
            name: info.server_info.as_ref().map(|i| i.name.clone()),
            version: info.server_info.as_ref().map(|i| i.version.clone()),
            instructions: info.instructions.clone(),
        },
        None => ServerSummary { protocol: "unknown".into(), name: None, version: None, instructions: None },
    }
}

fn push_line(buf: &Stderr, line: String) {
    let mut b = buf.lock().unwrap_or_else(|e| e.into_inner());
    if b.len() >= STDERR_LINES {
        b.pop_front();
    }
    b.push_back(line);
}

/// The program to start: resolved on `PATH` (so `npx` finds `npx.cmd` on Windows).
fn resolve_program(command: &str) -> std::path::PathBuf {
    crate::engines::install::which(command).unwrap_or_else(|| std::path::PathBuf::from(command))
}

/// Environment variables an MCP server inherits from Anvil: what Node, Python, uv, Docker and a
/// browser need to start (paths, home and temp folders, locale, display, proxies and their
/// certificates, package-manager settings), and nothing else. Names compare case-insensitively
/// (Windows).
pub fn inherited_env(vars: impl IntoIterator<Item = (String, String)>) -> Vec<(String, String)> {
    const NAMES: &[&str] = &[
        "PATH", "PATHEXT", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
        "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "COMMONPROGRAMFILES", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR",
        "COMSPEC", "TEMP", "TMP", "TMPDIR", "USER", "USERNAME", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TERM", "TZ",
        "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY",
        "DBUS_SESSION_BUS_ADDRESS", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "NODE_EXTRA_CA_CERTS",
        "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "NVM_DIR", "NVM_BIN", "VOLTA_HOME", "PNPM_HOME",
        "PLAYWRIGHT_BROWSERS_PATH", "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT",
    ];
    const PREFIXES: &[&str] = &["LC_", "XDG_", "NPM_CONFIG_", "UV_", "PYTHON"];
    vars.into_iter()
        .filter(|(k, _)| {
            let up = k.to_ascii_uppercase();
            NAMES.contains(&up.as_str()) || PREFIXES.iter().any(|p| up.starts_with(p))
        })
        .collect()
}

/// Errors and stderr can echo just one password or query parameter from
/// a configured URL. Do not forward arbitrary diagnostics from a credentialed
/// process to the UI, model, or stored chat.
fn diagnostic(private: bool, operation: &str, message: impl std::fmt::Display) -> Error {
    if private {
        Error::Other(format!("{operation} failed. Server diagnostics are hidden because private settings are in use."))
    } else {
        Error::Other(format!("{operation} failed: {message}"))
    }
}

fn protected_result(private: bool, out: ToolOutput) -> ToolOutput {
    if private && out.is_error {
        ToolOutput {
            text: "The tool failed. Server diagnostics are hidden because private settings are in use.".into(),
            is_error: true,
            content: Value::Array(vec![]),
            structured: None,
        }
    } else {
        out
    }
}

async fn discovery_step<T>(
    cancel: &AtomicBool, timeout: Duration, step: &str, request: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    tokio::select! {
        biased;
        _ = crate::chat::cancelled(cancel) => Err(Error::Other("Tool run stopped.".into())),
        answer = tokio::time::timeout(timeout, request) =>
            answer.map_err(|_| Error::Other(format!("MCP {step} did not answer within {} s", timeout.as_secs())))?,
    }
}

/// Both startup and listing can stall. Drop an interrupted handshake and close
/// an established session on a failed or cancelled list request.
pub async fn discover(spec: &LaunchSpec, timeout: Duration, cancel: &AtomicBool) -> Result<(McpSession, Vec<McpTool>)> {
    let s = discovery_step(cancel, timeout, "startup", McpSession::spawn(spec, timeout)).await?;
    match discovery_step(cancel, timeout, "tools/list", s.list_tools()).await {
        Ok(tools) => Ok((s, tools)),
        Err(e) => {
            s.close().await;
            Err(e)
        }
    }
}

impl McpSession {
    /// Start `spec` as a child process and connect to it over stdio.
    pub async fn spawn(spec: &LaunchSpec, timeout: Duration) -> Result<McpSession> {
        let private = !spec.secret_env.is_empty();
        let mut cmd = tokio::process::Command::new(resolve_program(&spec.command));
        // Only the variables a runtime needs, never the rest of Anvil's environment (API keys and
        // tokens of other tools); the server's own variables come from its setting.
        cmd.args(&spec.args).env_clear().envs(inherited_env(std::env::vars())).envs(&spec.env).kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let (transport, stderr_pipe) = TokioChildProcess::builder(cmd)
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| Error::Other(format!("could not start {}: {e}", spec.command)))?;
        let stderr: Stderr = Arc::default();
        if let Some(pipe) = stderr_pipe {
            let buf = stderr.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(pipe).lines();
                while let Ok(Some(l)) = lines.next_line().await {
                    push_line(&buf, l);
                }
            });
        }
        let connect = client_config().serve_with_lifecycle(transport, lifecycle());
        let service = match tokio::time::timeout(timeout, connect).await {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => return Err(diagnostic(private, "MCP startup", with_stderr(format!("{} did not answer as an MCP server: {e}", spec.name), &stderr))),
            Err(_) => return Err(diagnostic(private, "MCP startup", with_stderr(format!("{} did not answer within {} s", spec.name, timeout.as_secs()), &stderr))),
        };
        let summary = summary_of(&service);
        Ok(McpSession { service, stderr, private, summary })
    }

    /// Connect over any byte stream (tests, or a server started some other way).
    pub async fn connect<R, W>(read: R, write: W) -> Result<McpSession>
    where
        R: AsyncRead + Send + Unpin + 'static,
        W: AsyncWrite + Send + Unpin + 'static,
    {
        let service = client_config().serve_with_lifecycle((read, write), lifecycle()).await.map_err(|e| Error::Other(format!("MCP handshake failed: {e}")))?;
        let summary = summary_of(&service);
        Ok(McpSession { service, stderr: Arc::default(), private: false, summary })
    }

    pub async fn list_tools(&self) -> Result<Vec<McpTool>> {
        let tools = self.service.peer().list_all_tools().await.map_err(|e| diagnostic(self.private, "tools/list", e))?;
        tools.into_iter().map(|t| tool_from_value(serde_json::to_value(t)?)).collect()
    }

    pub async fn call_tool(&self, name: &str, arguments: Value) -> Result<ToolOutput> {
        let mut params = CallToolRequestParams::new(name.to_string());
        match arguments {
            Value::Object(map) => params = params.with_arguments(map),
            Value::Null => {}
            other => return Err(Error::Invalid(format!("tool arguments must be a JSON object, not {other}"))),
        }
        let result = self.service.peer().call_tool(params).await.map_err(|e| diagnostic(self.private, "tools/call", e))?;
        Ok(protected_result(self.private, output_from_value(&serde_json::to_value(result)?)))
    }

    pub fn stderr(&self) -> Vec<String> {
        let lines = self.stderr.lock().unwrap_or_else(|e| e.into_inner());
        if self.private && !lines.is_empty() {
            vec!["Server output hidden because private settings are in use.".into()]
        } else {
            lines.iter().cloned().collect()
        }
    }

    /// Close stdin, give the server a moment, then end it.
    pub async fn close(self) {
        let _ = tokio::time::timeout(Duration::from_secs(3), self.service.cancel()).await;
    }
}

fn with_stderr(msg: String, stderr: &Stderr) -> String {
    let lines: Vec<String> = stderr.lock().unwrap_or_else(|e| e.into_inner()).iter().rev().take(5).rev().cloned().collect();
    if lines.is_empty() { msg } else { format!("{msg}. Last output: {}", lines.join(" | ")) }
}

/// Our view of a tool, from the MCP JSON (`inputSchema`, `annotations`).
pub fn tool_from_value(v: Value) -> Result<McpTool> {
    let name = v["name"].as_str().ok_or_else(|| Error::Parse("tool without a name".into()))?.to_string();
    let a = &v["annotations"];
    Ok(McpTool {
        name,
        title: v["title"].as_str().or_else(|| a["title"].as_str()).map(str::to_string),
        description: v["description"].as_str().map(str::to_string),
        input_schema: v.get("inputSchema").cloned().unwrap_or_else(|| serde_json::json!({"type": "object"})),
        hints: ToolHints {
            read_only: a["readOnlyHint"].as_bool(),
            destructive: a["destructiveHint"].as_bool(),
            idempotent: a["idempotentHint"].as_bool(),
            open_world: a["openWorldHint"].as_bool(),
        },
    })
}

/// Our view of a `tools/call` result.
pub fn output_from_value(v: &Value) -> ToolOutput {
    let content = v.get("content").cloned().unwrap_or(Value::Array(vec![]));
    let mut parts: Vec<String> = vec![];
    for block in content.as_array().into_iter().flatten() {
        match block["type"].as_str() {
            Some("text") => parts.push(block["text"].as_str().unwrap_or("").to_string()),
            Some("image") => parts.push(format!("[image, {}]", block["mimeType"].as_str().unwrap_or("unknown type"))),
            Some("audio") => parts.push(format!("[audio, {}]", block["mimeType"].as_str().unwrap_or("unknown type"))),
            Some("resource_link") => parts.push(format!("[link: {}]", block["uri"].as_str().unwrap_or(""))),
            Some("resource") => {
                let r = &block["resource"];
                match r["text"].as_str() {
                    Some(t) => parts.push(t.to_string()),
                    None => parts.push(format!("[resource: {}]", r["uri"].as_str().unwrap_or(""))),
                }
            }
            _ => parts.push(block.to_string()),
        }
    }
    let structured = v.get("structuredContent").filter(|s| !s.is_null()).cloned();
    if parts.is_empty() {
        if let Some(s) = &structured {
            parts.push(s.to_string());
        }
    }
    ToolOutput { is_error: v["isError"].as_bool().unwrap_or(false), text: parts.join("\n"), content, structured }
}

/// Start a server, list its tools and stop it. Never fails: problems are in the report.
pub async fn test_server(spec: &LaunchSpec, timeout: Duration) -> TestReport {
    let started = Instant::now();
    let mut report = TestReport {
        id: spec.id.clone(),
        command: spec.display_line(),
        ok: false,
        server: None,
        tools: vec![],
        error: None,
        stderr: vec![],
        seconds: 0.0,
    };
    match McpSession::spawn(spec, timeout).await {
        Ok(session) => {
            report.server = Some(session.summary.clone());
            match tokio::time::timeout(timeout, session.list_tools()).await {
                Ok(Ok(tools)) => {
                    report.tools = tools;
                    report.ok = true;
                }
                Ok(Err(e)) => report.error = Some(e.to_string()),
                Err(_) => report.error = Some(format!("tools/list did not answer within {} s", timeout.as_secs())),
            }
            report.stderr = session.stderr().iter().map(|line| spec.mask_output(line)).collect();
            session.close().await;
        }
        Err(e) => report.error = Some(e.to_string()),
    }
    report.error = report.error.map(|message| spec.mask_output(&message));
    report.seconds = started.elapsed().as_secs_f64();
    report
}

/// Several servers at once, by id. Used by the tool loop.
#[derive(Default)]
pub struct Sessions {
    pub by_id: BTreeMap<String, McpSession>,
}

impl Sessions {
    pub async fn close_all(self) {
        futures_util::future::join_all(self.by_id.into_values().map(McpSession::close)).await;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::AsyncWriteExt;

    #[tokio::test]
    async fn discovery_guards_cover_timeout_stop_and_success_without_processes() {
        use std::sync::atomic::Ordering;
        let cancel = AtomicBool::new(false);
        let waiting = || std::future::pending::<Result<()>>();
        let result = discovery_step(&cancel, Duration::from_millis(1), "tools/list", waiting()).await;
        assert!(result.unwrap_err().to_string().contains("tools/list"));
        let stop_during_request = async {
            cancel.store(true, Ordering::Relaxed);
            waiting().await
        };
        let result = discovery_step(&cancel, Duration::from_secs(2), "tools/list", stop_during_request).await;
        assert!(result.unwrap_err().to_string().contains("stopped"));
        let result = discovery_step(&cancel, Duration::from_secs(2), "startup", async { Ok(1u8) }).await;
        assert!(result.unwrap_err().to_string().contains("stopped"));
        cancel.store(false, Ordering::Relaxed);
        assert_eq!(discovery_step(&cancel, Duration::from_secs(2), "startup", async { Ok(42) }).await.unwrap(), 42);
    }

    #[test]
    fn discovery_and_tool_failures_hide_private_diagnostics() {
        for step in ["MCP startup", "tools/list", "tools/call"] {
            assert!(!diagnostic(true, step, "example-fragment").to_string().contains("example-fragment"));
            assert!(diagnostic(false, step, "example-fragment").to_string().contains("example-fragment"));
        }
        let out = ToolOutput {
            is_error: true, text: "example-fragment".into(),
            content: json!([{"text":"example-fragment"}]), structured: Some(json!({"token":"example-fragment"})),
        };
        let safe = protected_result(true, out.clone());
        assert!(safe.is_error);
        assert!(!serde_json::to_string(&safe).unwrap().contains("example-fragment"));
        assert_eq!(protected_result(false, out.clone()), out);
    }

    /// A scripted MCP server on a byte stream. `modern` answers `server/discover`; otherwise it
    /// rejects it like a 2025 server and expects `initialize`.
    pub(crate) fn mock_server(modern: bool) -> (tokio::io::DuplexStream, tokio::task::JoinHandle<Vec<Value>>) {
        let (client_side, server_side) = tokio::io::duplex(1 << 16);
        let handle = tokio::spawn(async move {
            let (r, mut w) = tokio::io::split(server_side);
            let mut lines = BufReader::new(r).lines();
            let mut seen = vec![];
            while let Ok(Some(line)) = lines.next_line().await {
                let msg: Value = match serde_json::from_str(&line) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                seen.push(msg.clone());
                let Some(id) = msg.get("id").cloned() else { continue };
                let method = msg["method"].as_str().unwrap_or("");
                let reply = match method {
                    "server/discover" if modern => json!({"jsonrpc": "2.0", "id": id, "result": {
                        "resultType": "complete",
                        "supportedVersions": ["2026-07-28"],
                        "capabilities": {"tools": {}},
                        "ttlMs": 0,
                        "cacheScope": "private",
                        "_meta": {"io.modelcontextprotocol/serverInfo": {"name": "mock-modern", "version": "2.0.0"}}
                    }}),
                    "server/discover" => json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}}),
                    "initialize" => json!({"jsonrpc": "2.0", "id": id, "result": {
                        "protocolVersion": "2025-11-25",
                        "capabilities": {"tools": {}},
                        "serverInfo": {"name": "mock-legacy", "version": "1.0.0"},
                        "instructions": "Use add for sums."
                    }}),
                    "tools/list" => {
                        let page2 = msg["params"]["cursor"].as_str() == Some("p2");
                        let mut result = if page2 {
                            json!({"tools": [{"name": "write_note", "description": "Write a note", "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}}, "annotations": {"readOnlyHint": false, "destructiveHint": false}}]})
                        } else {
                            json!({"tools": [{"name": "add", "description": "Add two numbers", "inputSchema": {"type": "object", "properties": {"a": {"type": "number"}, "b": {"type": "number"}}, "required": ["a", "b"]}, "annotations": {"readOnlyHint": true, "openWorldHint": false}}], "nextCursor": "p2"})
                        };
                        if modern {
                            result["resultType"] = json!("complete");
                        }
                        json!({"jsonrpc": "2.0", "id": id, "result": result})
                    }
                    "tools/call" => {
                        let args = &msg["params"]["arguments"];
                        let mut result = match msg["params"]["name"].as_str() {
                            Some("add") => {
                                let sum = args["a"].as_f64().unwrap_or(0.0) + args["b"].as_f64().unwrap_or(0.0);
                                json!({"content": [{"type": "text", "text": format!("{sum}")}], "structuredContent": {"sum": sum}})
                            }
                            Some("write_note") => json!({"content": [{"type": "text", "text": "saved"}]}),
                            _ => json!({"content": [{"type": "text", "text": "unknown tool"}], "isError": true}),
                        };
                        if modern {
                            result["resultType"] = json!("complete");
                        }
                        json!({"jsonrpc": "2.0", "id": id, "result": result})
                    }
                    "ping" => json!({"jsonrpc": "2.0", "id": id, "result": {}}),
                    _ => json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}}),
                };
                let mut text = reply.to_string();
                text.push('\n');
                if w.write_all(text.as_bytes()).await.is_err() {
                    break;
                }
            }
            seen
        });
        (client_side, handle)
    }

    async fn connect(modern: bool) -> (McpSession, tokio::task::JoinHandle<Vec<Value>>) {
        let (stream, handle) = mock_server(modern);
        let (r, w) = tokio::io::split(stream);
        (McpSession::connect(r, w).await.unwrap(), handle)
    }

    #[test]
    fn servers_inherit_only_what_runtimes_need() {
        let vars = [("PATH", "/bin"), ("Path", "C:/x"), ("HOME", "/home/me"), ("SystemRoot", "C:/Windows"), ("OPENAI_API_KEY", "sk-1"), ("GITHUB_TOKEN", "t"), ("LC_ALL", "C"), ("HTTPS_PROXY", "http://p")]
            .map(|(k, v)| (k.to_string(), v.to_string()));
        let kept: Vec<String> = inherited_env(vars).into_iter().map(|(k, _)| k).collect();
        assert_eq!(kept, vec!["PATH", "Path", "HOME", "SystemRoot", "LC_ALL", "HTTPS_PROXY"]);
    }

    #[tokio::test]
    async fn legacy_server_falls_back_to_initialize() {
        let (s, handle) = connect(false).await;
        assert_eq!(s.summary.protocol, "2025-11-25");
        assert_eq!(s.summary.name.as_deref(), Some("mock-legacy"));
        assert_eq!(s.summary.instructions.as_deref(), Some("Use add for sums."));
        let tools = s.list_tools().await.unwrap();
        assert_eq!(tools.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), vec!["add", "write_note"], "both pages");
        assert_eq!(tools[0].hints.read_only, Some(true));
        assert_eq!(tools[0].hints.open_world, Some(false));
        let out = s.call_tool("add", json!({"a": 2, "b": 3})).await.unwrap();
        assert_eq!(out.text, "5");
        assert!(!out.is_error);
        assert_eq!(out.structured.unwrap()["sum"], 5.0);
        let bad = s.call_tool("nope", json!({})).await.unwrap();
        assert!(bad.is_error);
        s.close().await;
        let seen = handle.await.unwrap();
        let methods: Vec<&str> = seen.iter().filter_map(|m| m["method"].as_str()).collect();
        assert_eq!(&methods[..3], &["server/discover", "initialize", "notifications/initialized"]);
        let init = seen.iter().find(|m| m["method"] == "initialize").unwrap();
        assert_eq!(init["params"]["clientInfo"]["name"], "anvil");
    }

    #[tokio::test]
    async fn modern_server_uses_discover() {
        let (s, handle) = connect(true).await;
        assert_eq!(s.summary.protocol, "2026-07-28");
        assert_eq!(s.summary.name.as_deref(), Some("mock-modern"));
        let tools = s.list_tools().await.unwrap();
        assert_eq!(tools.len(), 2);
        assert_eq!(s.call_tool("add", json!({"a": 1, "b": 1})).await.unwrap().text, "2");
        s.close().await;
        let seen = handle.await.unwrap();
        assert!(!seen.iter().any(|m| m["method"] == "initialize"));
        let list = seen.iter().find(|m| m["method"] == "tools/list").unwrap();
        assert_eq!(list["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
    }

    #[tokio::test]
    async fn arguments_must_be_an_object() {
        let (s, _h) = connect(false).await;
        assert!(s.call_tool("add", json!([1, 2])).await.is_err());
        s.close().await;
    }

    #[test]
    fn content_blocks_become_text() {
        let out = output_from_value(&json!({"content": [
            {"type": "text", "text": "a"},
            {"type": "image", "data": "...", "mimeType": "image/png"},
            {"type": "resource_link", "uri": "file:///x", "name": "x"},
            {"type": "resource", "resource": {"uri": "file:///y", "text": "inner"}}
        ], "isError": true}));
        assert_eq!(out.text, "a\n[image, image/png]\n[link: file:///x]\ninner");
        assert!(out.is_error);
        let only = output_from_value(&json!({"content": [], "structuredContent": {"n": 1}}));
        assert_eq!(only.text, "{\"n\":1}");
    }

    #[tokio::test]
    async fn missing_program_is_reported() {
        let spec = LaunchSpec {
            id: "ghost".into(),
            name: "Ghost".into(),
            command: "anvil-no-such-program-xyz".into(),
            args: vec![],
            env: BTreeMap::new(),
            secret_env: vec![],
            risk: super::super::catalog::Risk::Read,
            network: super::super::catalog::Network::Local,
            runtime: super::super::catalog::Runtime::Binary,
            auto_approve: vec![],
        };
        let r = test_server(&spec, Duration::from_secs(5)).await;
        assert!(!r.ok);
        assert!(r.error.unwrap().contains("could not start"));
    }
}

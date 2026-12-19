//! A tiny HTTP server for tests: answers every request through a closure, on a loopback port.
//! No engine is ever started; responses are canned SSE or JSON.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Arc;

/// What the closure returns: status code, content type, body.
pub type Response = (u16, &'static str, String);

/// Start the server; returns its base URL (`http://127.0.0.1:<port>`). The thread lives until the
/// test process ends. Each connection is served on its own thread so concurrent requests work.
pub fn serve(handler: impl Fn(&serde_json::Value) -> Response + Send + Sync + 'static) -> String {
    serve_paths(move |_, body| handler(body))
}

/// Like `serve`, with the request target (`/props?model=x`) passed to the closure too.
pub fn serve_paths(handler: impl Fn(&str, &serde_json::Value) -> Response + Send + Sync + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let handler = Arc::new(handler);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let h = handler.clone();
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 8192];
                let (header_end, content_length) = loop {
                    let n = stream.read(&mut tmp).unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&buf[..pos]).to_ascii_lowercase();
                        let len = head
                            .lines()
                            .find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                            .unwrap_or(0);
                        break (pos + 4, len);
                    }
                };
                while buf.len() < header_end + content_length {
                    let n = stream.read(&mut tmp).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let target = String::from_utf8_lossy(&buf[..header_end]).split_whitespace().nth(1).unwrap_or("/").to_string();
                let body: serde_json::Value = serde_json::from_slice(&buf[header_end..]).unwrap_or(serde_json::Value::Null);
                let (status, ctype, text) = h(&target, &body);
                let resp = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
                    text.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            });
        }
    });
    format!("http://{addr}")
}

/// An SSE body: one content delta per piece, an optional reasoning delta first, then usage.
pub fn sse(reasoning: &str, pieces: &[&str], completion_tokens: u64, prompt_tokens: u64) -> String {
    let mut s = String::new();
    if !reasoning.is_empty() {
        s.push_str(&format!("data: {}\n\n", serde_json::json!({"choices":[{"delta":{"reasoning_content": reasoning}}]})));
    }
    for p in pieces {
        s.push_str(&format!("data: {}\n\n", serde_json::json!({"choices":[{"delta":{"content": p}}]})));
    }
    s.push_str(&format!(
        "data: {}\n\ndata: [DONE]\n\n",
        serde_json::json!({"choices":[],"usage":{"prompt_tokens":prompt_tokens,"completion_tokens":completion_tokens}})
    ));
    s
}

/// A non-streamed chat completion body.
pub fn reply(content: &str, reasoning: Option<&str>, completion_tokens: u64) -> String {
    let mut msg = serde_json::json!({"role":"assistant","content":content});
    if let Some(r) = reasoning {
        msg["reasoning_content"] = r.into();
    }
    serde_json::json!({"choices":[{"message":msg,"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":completion_tokens}}).to_string()
}

/// Is this a thinking-off request (as `thinking::overrides("off")` sends it)?
pub fn asks_off(body: &serde_json::Value) -> bool {
    body.pointer("/chat_template_kwargs/enable_thinking") == Some(&serde_json::Value::Bool(false))
}

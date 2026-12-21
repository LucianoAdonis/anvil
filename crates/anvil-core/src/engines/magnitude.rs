//! Magnitude (magnitudedev/magnitude): what differs from a plain OpenAI-compatible server.
//! Checked against a real 0.3.48 server (Linux, CPU, Qwen3.5 0.8B, 2026-12-21).
//!
//! - One port, 10100, serves its web app at the root and the API under `/inference`: OpenAI at
//!   `/inference/v1`, Anthropic at `/inference/anthropic`. An unknown path at the root answers 200
//!   with the web app's HTML, so the root never looks like an LLM server.
//! - Only the root `/health` names it: `{"service":"magnitude-acn","version":"0.3.48",
//!   "state":{"_tag":"Ready"}}`, with 503 and `"_tag":"Starting"` while it starts.
//! - `/inference/v1/models` lists every model that is ready to run, without saying which is
//!   loaded; one loads on its first request.
//! - A request with both `reasoning_effort` and a reasoning switch in `chat_template_kwargs` is
//!   refused with a 400. Anvil sends both to turn thinking off, so [`fit_body`] keeps one.

use serde_json::Value;

use super::identify::{Identity, Reply};
use super::EngineKind;

/// The port of the desktop app and of `magnitude serve` (`network.port` in its config).
pub const PORT: u16 = 10100;

/// Where the API lives on that port.
const API_PATH: &str = "/inference";

fn trimmed(url: &str) -> &str {
    url.trim().trim_end_matches('/').trim_end_matches("/v1").trim_end_matches('/')
}

/// The server root of a base URL under `/inference` (`http://127.0.0.1:10100/inference` gives
/// `http://127.0.0.1:10100`); `None` for any other address.
pub fn origin(base_url: &str) -> Option<&str> {
    trimmed(base_url).strip_suffix(API_PATH).filter(|o| o.contains("://"))
}

/// The base URL to probe for an address someone typed or a port from Settings: Magnitude's port
/// with no path gets `/inference`. Every other address stays as it is, without a trailing `/v1`.
pub fn api_base(url: &str) -> String {
    let base = trimmed(url);
    let bare = base.split_once("://").is_some_and(|(_, host)| !host.contains('/') && host.ends_with(&format!(":{PORT}")));
    if bare { format!("{base}{API_PATH}") } else { base.to_string() }
}

/// The base URL for Anthropic clients (they add `/v1/messages`); `None` when the address is not
/// under `/inference`.
pub fn anthropic_base(base_url: &str) -> Option<String> {
    origin(base_url).map(|o| format!("{o}{API_PATH}/anthropic"))
}

/// Magnitude, from the answer of the root `/health`.
pub fn identify(health: &Reply, needs_key: bool) -> Option<Identity> {
    let v: Value = serde_json::from_str(&health.body).ok()?;
    if v.get("service").and_then(Value::as_str) != Some("magnitude-acn") {
        return None;
    }
    let ready = v.pointer("/state/_tag").and_then(Value::as_str) == Some("Ready");
    let note = if needs_key {
        "Magnitude needs its API key: Settings, Network, in Magnitude"
    } else if ready {
        "Magnitude loads a model on its first request"
    } else {
        "Magnitude is starting"
    };
    Some(Identity {
        kind: EngineKind::Magnitude,
        version: v.get("version").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string),
        note: Some(note.into()),
        context_length: None,
    })
}

/// A chat request as Magnitude accepts it: with `reasoning_effort` set, the thinking switch in
/// `chat_template_kwargs` goes (both say the same). Bodies for other servers are left alone.
pub fn fit_body(base_url: &str, body: &mut Value) {
    if origin(base_url).is_none() {
        return;
    }
    let Some(o) = body.as_object_mut().filter(|o| o.contains_key("reasoning_effort")) else { return };
    let emptied = match o.get_mut("chat_template_kwargs").and_then(Value::as_object_mut) {
        Some(k) => {
            k.remove("enable_thinking");
            k.is_empty()
        }
        None => false,
    };
    if emptied {
        o.remove("chat_template_kwargs");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const HEALTH: &str = include_str!("../../tests/fixtures/engines/magnitude_health.json");
    const STARTING: &str = include_str!("../../tests/fixtures/engines/magnitude_health_starting.json");

    #[test]
    fn addresses() {
        assert_eq!(api_base("http://127.0.0.1:10100"), "http://127.0.0.1:10100/inference");
        assert_eq!(api_base("http://192.168.1.20:10100/"), "http://192.168.1.20:10100/inference");
        assert_eq!(api_base("http://127.0.0.1:10100/inference/v1"), "http://127.0.0.1:10100/inference");
        assert_eq!(api_base("http://127.0.0.1:1234/v1"), "http://127.0.0.1:1234");
        assert_eq!(api_base("http://127.0.0.1:12434/engines"), "http://127.0.0.1:12434/engines");
        assert_eq!(origin("http://127.0.0.1:10100/inference/v1/"), Some("http://127.0.0.1:10100"));
        assert_eq!(origin("http://127.0.0.1:1234"), None);
        assert_eq!(anthropic_base("http://127.0.0.1:10100/inference").as_deref(), Some("http://127.0.0.1:10100/inference/anthropic"));
        assert_eq!(anthropic_base("http://127.0.0.1:1234"), None);
    }

    #[test]
    fn health_names_it() {
        let who = identify(&Reply::new(200, HEALTH), false).unwrap();
        assert_eq!((who.kind, who.version.as_deref()), (EngineKind::Magnitude, Some("0.3.48")));
        assert!(who.note.unwrap().contains("first request"));
        assert_eq!(identify(&Reply::new(503, STARTING), false).unwrap().note.as_deref(), Some("Magnitude is starting"));
        assert!(identify(&Reply::new(200, HEALTH), true).unwrap().note.unwrap().contains("API key"));
        assert!(identify(&Reply::new(200, r#"{"status":"ok"}"#), false).is_none());
        assert!(identify(&Reply::new(200, "<!doctype html>"), false).is_none());
    }

    #[test]
    fn thinking_off_is_sent_one_way_only() {
        let off = crate::bench::thinking::overrides("off");
        let mut b = off.clone();
        fit_body("http://127.0.0.1:10100/inference", &mut b);
        assert_eq!(b, json!({"reasoning_effort": "none"}));
        // Other template fields stay, and so does a switch that comes alone.
        let mut b = json!({"reasoning_effort": "none", "chat_template_kwargs": {"enable_thinking": false, "x": 1}});
        fit_body("http://127.0.0.1:10100/inference/v1", &mut b);
        assert_eq!(b, json!({"reasoning_effort": "none", "chat_template_kwargs": {"x": 1}}));
        let mut on = crate::bench::thinking::overrides("on");
        fit_body("http://127.0.0.1:10100/inference", &mut on);
        assert_eq!(on, crate::bench::thinking::overrides("on"));
        let mut other = off.clone();
        fit_body("http://127.0.0.1:1234", &mut other);
        assert_eq!(other, off, "other engines get both, as before");
    }
}

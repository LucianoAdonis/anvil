//! Read-only endpoint checks shared by previews and file writes. No probe, lookup or key access.
use super::{Endpoint, Tool, docker_host_url, speaks_anthropic};
use crate::{Error, Result};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct Target {
    pub root: String,
    pub openai: String,
    pub anthropic: String,
    pub docker: String,
    pub loopback: bool,
    pub https: bool,
    pub anthropic_supported: bool,
    pub cloud_tag: bool,
    pub max_input: u64,
    pub max_output: u64,
}

fn unsafe_text(value: &str) -> bool {
    value
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

/// Check the literal URL that will end up in scripts. A forgiving parser alone can
/// silently normalize separators or reinterpret misleading numeric hostnames.
pub fn inspect(ep: &Endpoint) -> Result<Target> {
    let address = ep.base_url.trim();
    let bad_address = || Error::Invalid("Use an HTTP or HTTPS server address with a host and a valid port.".into());
    let url = reqwest::Url::parse(address).map_err(|_| bad_address())?;
    let Some((scheme, rest)) = address.split_once("://") else {
        return Err(bad_address());
    };
    let authority = rest.split('/').next().unwrap_or("");
    if !matches!(scheme.to_ascii_lowercase().as_str(), "https" | "http")
        || authority.is_empty()
        || authority.ends_with(':')
        || url.port() == Some(0)
        || url.host_str().is_none()
        || unsafe_text(address)
        || address.contains(char::is_whitespace)
        || address.contains('\\')
    {
        return Err(bad_address());
    }
    if authority.contains('@')
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(Error::Invalid(
            "Remove credentials, query parameters and fragments from the address. Enter a key separately.".into(),
        ));
    }
    let host = url.host_str().unwrap_or("");
    let explicit_host = authority
        .strip_suffix(&format!(":{}", url.port_or_known_default().unwrap_or(0)))
        .unwrap_or(authority);
    if !host.eq_ignore_ascii_case(explicit_host) {
        return Err(Error::Invalid(
            "Use a literal hostname, full IPv4 address or bracketed IPv6 address with an explicit numeric port if needed.".into(),
        ));
    }
    let path = url.path().trim_end_matches('/');
    if ["/chat/completions", "/v1/messages", "/v1/models", "/v1/responses", "/v1/v1"]
        .iter()
        .any(|p| path.ends_with(p))
        || rest.split('/').any(|p| matches!(p, "." | ".."))
    {
        return Err(Error::Invalid(
            "Use the server root or its /v1 base. Remove the request path and relative segments.".into(),
        ));
    }
    if ep.model.trim().is_empty() || unsafe_text(&ep.model) || ep.model.trim() != ep.model || ep.model.starts_with('-') {
        return Err(Error::Invalid(
            "Enter a model ID without control characters, surrounding spaces or a leading dash.".into(),
        ));
    }
    if ep.api_key.as_ref().is_some_and(|k| unsafe_text(k)) {
        return Err(Error::Invalid("Use a single-line API key without control characters.".into()));
    }
    if ep.context.is_some_and(|c| c < 512) {
        return Err(Error::Invalid("Choose a context of at least 512 tokens.".into()));
    }
    if ep.max_output == Some(0) || ep.max_output() >= ep.context() {
        return Err(Error::Invalid(
            "Reserve at least one output token and leave room for input in the selected context.".into(),
        ));
    }
    Ok(Target {
        root: ep.root(),
        openai: ep.openai_url(),
        anthropic: ep.anthropic_url(),
        docker: docker_host_url(&ep.openai_url()),
        loopback: matches!(host, "127.0.0.1" | "localhost" | "[::1]"),
        https: url.scheme() == "https",
        anthropic_supported: speaks_anthropic(ep.engine),
        cloud_tag: crate::engines::is_cloud_tag(&ep.model),
        max_input: ep.max_input(),
        max_output: ep.max_output(),
    })
}

pub fn check_tool(tool: Tool, ep: &Endpoint) -> Result<()> {
    inspect(ep)?;
    if tool == Tool::OpenWebui && (ep.base_url.contains(';') || ep.key().contains(';')) {
        return Err(Error::Invalid(
            "Open WebUI treats a semicolon as another connection. Enter a single address and key.".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{engines::EngineKind, profiles::Thinking};

    fn example() -> Endpoint {
        Endpoint {
            engine: EngineKind::LmStudio,
            base_url: "http://127.0.0.1:1235/v1/".into(),
            model: "writer".into(),
            context: Some(32768),
            max_output: None,
            thinking: Thinking::Off,
            api_key: None,
        }
    }

    #[test]
    fn target_matches_renderer_and_never_echoes_keys() {
        let mut e = example();
        e.api_key = Some("user-entered-secret".into());
        let target = inspect(&e).unwrap();
        assert_eq!(target.root, "http://127.0.0.1:1235");
        assert_eq!(target.anthropic, e.anthropic_url());
        assert_eq!(target.openai, e.openai_url());
        assert!(target.loopback && target.anthropic_supported);
        assert!(!serde_json::to_string(&target).unwrap().contains("user-entered-secret"));
        e.engine = EngineKind::Magnitude;
        e.base_url = "http://[::1]:10100/inference".into();
        assert_eq!(inspect(&e).unwrap().anthropic, "http://[::1]:10100/inference/anthropic");
        e.engine = EngineKind::Gpt4All;
        e.base_url = "https://localhost.example.com:443".into();
        e.model = "local:cloud".into();
        let t = inspect(&e).unwrap();
        assert!(!t.loopback && !t.anthropic_supported && t.cloud_tag && t.https);
    }

    #[test]
    fn malformed_addresses_and_untrusted_control_characters_never_echo_values() {
        for url in [
            "http://secret@localhost/",
            "http://127.0.0.1?token=secret",
            "https://site.example#secret",
            "ftp://secret",
            "http://127.1",
            "http://host:0",
            "http://host:99999",
            "http://secret:pw@localhost/v1",
            "http://host/v1/models",
            "http://host/v1/chat/completions",
            "http://host/../v1",
            "http://host\\secret",
        ] {
            let e = Endpoint {
                base_url: url.into(),
                ..example()
            };
            assert!(!inspect(&e).unwrap_err().to_string().contains("secret"));
        }
        for model in ["", " leading", "--write", "hidden\u{202e}", "one\ntwo"] {
            assert!(
                inspect(&Endpoint {
                    model: model.into(),
                    ..example()
                })
                .is_err()
            );
        }
        let e = Endpoint {
            api_key: Some("secret\nline".into()),
            ..example()
        };
        assert!(!inspect(&e).unwrap_err().to_string().contains("secret"));
        let e = Endpoint {
            api_key: Some("token;second".into()),
            ..example()
        };
        assert!(check_tool(Tool::OpenWebui, &e).is_err());
        assert!(check_tool(Tool::Python, &e).is_ok());
    }

    #[test]
    fn input_and_output_limits_leave_room_for_each_other() {
        let mut e = example();
        assert_eq!(inspect(&e).unwrap().max_input, 24576);
        e.context = Some(512);
        let target = inspect(&e).unwrap();
        assert_eq!(target.max_input + target.max_output, 512);
        assert!(target.max_input > 0);
        e.max_output = Some(72);
        assert_eq!(inspect(&e).unwrap().max_input, 440);
        for n in [0, 512, 1024] {
            e.max_output = Some(n);
            assert!(inspect(&e).is_err());
        }
    }
}

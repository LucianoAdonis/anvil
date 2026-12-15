//! The diagnostics report a user attaches to a bug report: version, machine, engines, settings,
//! run records, log tails and crash notes, with the home folder, install id and remote hosts
//! taken out so it can be posted as is.

use std::path::{Path, PathBuf};

use crate::store::Settings;

/// Replace the user's home folder in `text` with `~` (both slash styles, so Windows paths that
/// went through JSON or a log line are caught too).
pub fn redact_home(text: &str, home: Option<&Path>) -> String {
    let Some(home) = home else { return text.to_string() };
    let h = home.display().to_string();
    let h = h.trim_end_matches(['/', '\\']);
    if h.len() < 2 {
        return text.to_string();
    }
    let mut out = text.to_string();
    let variants = [h.to_string(), h.replace('\\', "/"), h.replace('\\', "\\\\"), h.replace('/', "\\")];
    for v in variants {
        if !v.is_empty() {
            out = out.replace(&v, "~");
        }
    }
    out
}

/// A URL with its host hidden unless it is this machine: `http://<remote>:8080`.
pub fn hide_remote_host(url: &str) -> String {
    let (scheme, rest) = url.split_once("://").unwrap_or(("http", url));
    let hostport = rest.split('/').next().unwrap_or(rest);
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) if p.chars().all(|c| c.is_ascii_digit()) => (h, Some(p)),
        _ => (hostport, None),
    };
    let local = matches!(host, "127.0.0.1" | "localhost" | "[::1]" | "0.0.0.0");
    let host = if local { host } else { "<remote>" };
    match port {
        Some(p) => format!("{scheme}://{host}:{p}"),
        None => format!("{scheme}://{host}"),
    }
}

/// The settings as JSON without the install id and with remote endpoint hosts hidden.
pub fn settings_for_report(s: &Settings) -> serde_json::Value {
    let mut s = s.clone();
    s.install_id = None;
    s.extra_endpoints = s.extra_endpoints.iter().map(|u| hide_remote_host(u)).collect();
    serde_json::to_value(&s).unwrap_or_default()
}

/// Crash notes (`crash-*.txt`) in `logs`, newest first.
pub fn crash_notes(logs: &Path) -> Vec<PathBuf> {
    let mut out: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(logs)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let n = e.file_name().to_string_lossy().to_string();
            n.starts_with("crash-") && n.ends_with(".txt")
        })
        .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH), e.path()))
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    out.into_iter().map(|(_, p)| p).collect()
}

/// Crash notes written after `since` (the previous start), newest first.
pub fn crashes_since(logs: &Path, since: std::time::SystemTime) -> Vec<PathBuf> {
    crash_notes(logs)
        .into_iter()
        .filter(|p| std::fs::metadata(p).and_then(|m| m.modified()).map(|t| t > since).unwrap_or(false))
        .collect()
}

/// One section of the report.
pub struct Section {
    pub title: String,
    pub body: String,
    /// Shown in a code block.
    pub code: bool,
}

impl Section {
    pub fn text(title: impl Into<String>, body: impl Into<String>) -> Section {
        Section { title: title.into(), body: body.into(), code: false }
    }
    pub fn code(title: impl Into<String>, body: impl Into<String>) -> Section {
        Section { title: title.into(), body: body.into(), code: true }
    }
}

/// The report as Markdown, with the home folder redacted everywhere.
pub fn report_markdown(sections: &[Section], home: Option<&Path>) -> String {
    let mut out = String::from("# Anvil diagnostics\n\nReview this file before you share it. The home folder, install id and remote hosts are already removed.\n");
    for s in sections {
        out.push_str(&format!("\n## {}\n\n", s.title));
        let body = if s.body.trim().is_empty() { "(none)".to_string() } else { s.body.trim_end().to_string() };
        if s.code {
            out.push_str("```\n");
            out.push_str(&body.replace("```", "'''"));
            out.push_str("\n```\n");
        } else {
            out.push_str(&body);
            out.push('\n');
        }
    }
    redact_home(&out, home)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn home_is_redacted_in_both_slash_styles() {
        let home = Path::new("C:\\Users\\ana");
        let t = "model C:\\Users\\ana\\Anvil\\x.gguf and C:/Users/ana/Anvil and \"C:\\\\Users\\\\ana\\\\y\"";
        let r = redact_home(t, Some(home));
        assert!(!r.contains("ana"), "{r}");
        let r = redact_home("/home/ana/Anvil/logs", Some(Path::new("/home/ana/")));
        assert_eq!(r, "~/Anvil/logs");
        assert_eq!(redact_home("/x", Some(Path::new("/"))), "/x");
    }

    #[test]
    fn remote_hosts_are_hidden_and_local_ones_kept() {
        assert_eq!(hide_remote_host("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
        assert_eq!(hide_remote_host("http://gpu-box.lan:11434/v1"), "http://<remote>:11434");
        assert_eq!(hide_remote_host("https://api.example.com"), "https://<remote>");
    }

    #[test]
    fn settings_lose_the_install_id_and_hosts() {
        let mut s = Settings::default();
        s.install_id = Some("secret-id".into());
        s.extra_endpoints = vec!["http://10.0.0.5:1234".into()];
        let v = settings_for_report(&s).to_string();
        assert!(!v.contains("secret-id"));
        assert!(!v.contains("10.0.0.5"));
        assert!(v.contains("<remote>:1234"));
    }

    #[test]
    fn crash_notes_newest_first_and_since() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("crash-20260101-000000.txt"), "a").unwrap();
        std::fs::write(d.path().join("anvil.log"), "x").unwrap();
        let before = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        assert_eq!(crash_notes(d.path()).len(), 1);
        assert_eq!(crashes_since(d.path(), before).len(), 1);
        assert!(crashes_since(d.path(), std::time::SystemTime::now() + std::time::Duration::from_secs(3600)).is_empty());
    }

    #[test]
    fn report_has_sections_and_no_home() {
        let md = report_markdown(&[Section::text("App", "Anvil 1.0"), Section::code("Log", "/home/ana/Anvil/logs/anvil.log\n```")], Some(Path::new("/home/ana")));
        assert!(md.contains("## App\n\nAnvil 1.0"));
        assert!(md.contains("~/Anvil/logs/anvil.log"));
        assert!(!md.contains("/home/ana"));
        assert_eq!(md.matches("```").count(), 2);
    }
}

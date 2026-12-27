//! MCP configuration review. No programs, tool calls or server probes are needed.
use super::{
    agent,
    catalog::{Catalog, Network, ServerEntry},
    config::{self, ServerSetting, ToolsConfig},
    mcp::McpTool,
};
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Restriction {
    ClearExceptions,
    PauseNetwork,
}

fn value<'a>(setting: &'a ServerSetting, key: &str) -> Option<&'a str> {
    setting.env.get(key).map(|s| s.trim()).filter(|s| !s.is_empty())
}

/// Some catalog defaults are local only until an external database or daemon
/// is configured. Never include a URI (which may carry a password) in a warning.
pub fn network(setting: &ServerSetting, entry: Option<&ServerEntry>) -> Network {
    let Some(entry) = entry else {
        return setting.custom.as_ref().map_or(Network::Internet, |c| c.network);
    };
    if config::nonlocal_file_option(setting).is_some() {
        return Network::Internet;
    }
    if entry.network != Network::Local {
        return entry.network;
    }
    let address = match setting.id.as_str() {
        "postgres" => value(setting, "DATABASE_URI"),
        "qdrant" => value(setting, "QDRANT_URL"),
        "llm-sandbox" => value(setting, "DOCKER_HOST").filter(|v| !v.starts_with("unix:///")),
        "duckdb" if value(setting, "motherduck_token").is_some() => return Network::Cloud,
        _ => None,
    };
    if let Some(url) = address {
        // Fail closed on opaque DSNs and query options that can override the host.
        if !agent::is_loopback_url(url) || url.contains('?') {
            return Network::Internet;
        }
    }
    Network::Local
}

#[derive(Serialize)]
pub struct Draft {
    pub id: String,
    pub line: Option<String>,
    /// Environment variable names only.
    pub env: Vec<String>,
    pub problems: Vec<String>,
    pub warnings: Vec<String>,
    pub network: Network,
}

pub fn review(setting: &ServerSetting, catalog: &Catalog, home: Option<&Path>) -> Draft {
    let entry = catalog.servers.iter().find(|e| e.id == setting.id);
    let network = network(setting, entry);
    let mut warnings = config::warnings(setting, home);
    if entry.is_some_and(|e| e.network != network) {
        warnings.push("The configured service may send data outside this PC despite the local catalog default.".into());
    }
    if !setting.extra_args.is_empty() {
        warnings.push("Extra arguments can change access. Arguments are visible in commands and exported settings. Keep credentials in the environment.".into());
    }
    if !setting.auto_approve.is_empty() {
        warnings.push("Named tools can skip approval for local models, even when they write files, run code or send data. Cline also receives these exceptions.".into());
    }
    let (line, env, problems) = match config::launch_spec(setting, catalog) {
        Ok(spec) => (Some(spec.display_line()), spec.env.into_keys().collect(), vec![]),
        Err(err) => (None, setting.env.keys().cloned().collect(), vec![err.to_string()]),
    };
    Draft {
        id: setting.id.clone(),
        line,
        env,
        problems,
        warnings,
        network,
    }
}

impl ToolsConfig {
    /// A change to any server, including an environment value, invalidates the old review.
    pub fn revision(&self) -> String {
        let bytes = serde_json::to_vec(self).expect("tools settings serialize as JSON");
        crate::library::shared::hex(&Sha256::digest(bytes))
    }

    pub fn require_current(&self, expected: &str) -> Result<()> {
        if self.revision() != expected {
            return Err(Error::Invalid(
                "Tools settings changed. Reload settings and review the changes again.".into(),
            ));
        }
        if self.schema != config::SCHEMA {
            return Err(Error::Invalid(
                "Unsupported tools.json version. Update Anvil before changing settings.".into(),
            ));
        }
        let mut ids = std::collections::HashSet::new();
        if self.servers.iter().any(|s| !ids.insert(&s.id)) {
            return Err(Error::Invalid(
                "Duplicate server IDs in tools.json. Resolve them before changes.".into(),
            ));
        }
        Ok(())
    }

    pub fn restrict(&mut self, action: Restriction, catalog: &Catalog) {
        for s in &mut self.servers {
            match action {
                Restriction::ClearExceptions => s.auto_approve.clear(),
                Restriction::PauseNetwork => {
                    if network(s, catalog.servers.iter().find(|e| e.id == s.id)) != Network::Local {
                        s.enabled = false;
                    }
                }
            }
        }
    }
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Approval {
    Ask,
    NamedException,
    LocalRead,
}

/// Classify the tools returned by Test using the same rules as a local-model run.
pub fn approval(spec: &config::LaunchSpec, tools: &[McpTool], trusted: bool) -> Vec<Approval> {
    agent::bind(&[(
        spec.id.clone(),
        spec.risk,
        spec.network,
        spec.auto_approve.clone(),
        tools.to_vec(),
    )])
    .into_iter()
    .map(|mut b| {
        b.trust_hints = trusted;
        if agent::needs_approval(&b) {
            Approval::Ask
        } else if b.allowed {
            Approval::NamedException
        } else {
            Approval::LocalRead
        }
    })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::{catalog, config::CustomServer, mcp::ToolHints};

    fn setting(id: &str) -> ServerSetting {
        ServerSetting {
            id: id.into(),
            enabled: true,
            ..Default::default()
        }
    }

    #[test]
    fn revisions_cover_credentials_and_reject_ambiguous_writes() {
        let mut config = ToolsConfig::default();
        config.upsert(setting("time"));
        let revision = config.revision();
        assert!(config.require_current(&revision).is_ok());
        config.servers[0].env.insert("MY_KEY".into(), "private-example".into());
        let err = config.require_current(&revision).unwrap_err().to_string();
        assert!(!err.contains("private-example"));
        assert!(err.contains("Reload"));
        config.servers.push(setting("time"));
        assert!(config.require_current(&config.revision()).is_err());
        config.servers.pop();
        config.schema = "future".into();
        assert!(config.require_current(&config.revision()).is_err());
    }

    #[test]
    fn settings_can_change_local_defaults_without_leaking_addresses() {
        let cat = catalog::bundled();
        for (id, key, val, expected) in [
            (
                "postgres",
                "DATABASE_URI",
                "postgres://private-example@localhost/db",
                Network::Local,
            ),
            (
                "postgres",
                "DATABASE_URI",
                "postgres://localhost/db?host=private-example",
                Network::Internet,
            ),
            ("postgres", "DATABASE_URI", "host=private-example", Network::Internet),
            ("qdrant", "QDRANT_URL", "https://private-example:6333", Network::Internet),
            ("llm-sandbox", "DOCKER_HOST", "tcp://private-example:2375", Network::Internet),
            ("llm-sandbox", "DOCKER_HOST", "unix:///private-example", Network::Local),
            ("duckdb", "motherduck_token", "private-example", Network::Cloud),
        ] {
            let mut s = setting(id);
            s.env.insert(key.into(), val.into());
            let result = review(&s, &cat, None);
            assert_eq!(result.network, expected);
            assert_eq!(config::launch_spec(&s, &cat).unwrap().network, expected);
            assert!(!serde_json::to_string(&result).unwrap().contains("private-example"));
        }
    }

    #[test]
    fn restrictions_leave_credentials_and_unrelated_choices_untouched() {
        let cat = catalog::bundled();
        let mut custom = setting("custom");
        custom.custom = Some(CustomServer {
            name: "Custom".into(),
            command: "mine".into(),
            args: vec![],
            risk: catalog::Risk::Execute,
            network: Network::Cloud,
        });
        let mut db = setting("postgres");
        db.env
            .insert("DATABASE_URI".into(), "postgres://user:secret@db.example".into());
        let mut paused = setting("brave-search");
        paused.enabled = false;
        paused.auto_approve.push("search".into());
        let mut cfg = ToolsConfig::default();
        cfg.servers = vec![setting("time"), setting("fetch"), custom, db, paused];
        cfg.servers[0].auto_approve.push("get_current_time".into());
        let saved = cfg.clone();
        cfg.restrict(Restriction::PauseNetwork, &cat);
        assert_eq!(cfg.enabled().map(|s| s.id.as_str()).collect::<Vec<_>>(), vec!["time"]);
        assert_eq!(cfg.servers[0], saved.servers[0]);
        assert_eq!(cfg.servers[4], saved.servers[4]);
        cfg.restrict(Restriction::ClearExceptions, &cat);
        assert!(cfg.servers.iter().all(|s| s.auto_approve.is_empty()));
        assert_eq!(cfg.servers[3].env, saved.servers[3].env);
        assert_eq!(cfg.servers[2].custom, saved.servers[2].custom);
        assert_eq!(cfg.enabled().count(), 1);
    }

    #[test]
    fn draft_resolves_arguments_and_blocks_missing_values_before_saving() {
        let cat = catalog::bundled();
        let mut s = setting("brave-search");
        let missing = review(&s, &cat, None);
        assert!(missing.line.is_none());
        assert!(missing.problems[0].contains("BRAVE_API_KEY"));
        s.env.insert("BRAVE_API_KEY".into(), "private-example".into());
        s.auto_approve.push("search".into());
        s.extra_args.push("--option".into());
        let ok = review(&s, &cat, None);
        assert!(ok.problems.is_empty());
        assert_eq!(ok.warnings.len(), 2);
        assert_eq!(ok.env, vec!["BRAVE_API_KEY"]);
        assert!(ok.line.as_ref().unwrap().ends_with("--option"));
        assert!(!serde_json::to_string(&ok).unwrap().contains("private-example"));
    }

    #[test]
    fn discovery_explains_exceptions_and_conflicting_hints() {
        let mut s = setting("time");
        s.auto_approve.push("except".into());
        let spec = config::launch_spec(&s, &catalog::bundled()).unwrap();
        let tool = |name: &str| McpTool {
            name: name.into(),
            title: None,
            description: None,
            input_schema: serde_json::json!({}),
            hints: ToolHints::default(),
        };
        let mut site = tool("site");
        site.hints.open_world = Some(true);
        let mut write = tool("write");
        write.hints.destructive = Some(true);
        write.hints.read_only = Some(true);
        let tools = [tool("except"), tool("time"), site, write];
        assert_eq!(
            approval(&spec, &tools, true),
            vec![Approval::NamedException, Approval::LocalRead, Approval::Ask, Approval::Ask]
        );
        assert_eq!(
            approval(&spec, &tools, false),
            vec![Approval::NamedException, Approval::Ask, Approval::Ask, Approval::Ask]
        );
    }
}

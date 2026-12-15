//! MCP settings for other apps, generated from the enabled servers in `tools.json`.
//!
//! The output reuses the Integrations types (`GeneratedFile`) and is saved with
//! `integrations::write_config`, so the same rules hold: the user picks the path, JSON is merged
//! into the existing file, and a replaced file is backed up first.
//!
//! Formats checked on 2026-11-30 (sources in `client_info().docs` and `docs/TOOLS.md`).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::config::LaunchSpec;
use crate::integrations::{GeneratedFile, Tool};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "kebab-case")]
pub enum McpClient {
    LmStudio,
    ClaudeCode,
    #[serde(rename = "opencode")]
    OpenCode,
    Continue,
    Cline,
    Zed,
}

pub const ALL_CLIENTS: [McpClient; 6] = [McpClient::LmStudio, McpClient::ClaudeCode, McpClient::OpenCode, McpClient::Continue, McpClient::Cline, McpClient::Zed];

impl McpClient {
    /// The Integrations tool with the same name, so its page can show the MCP block too.
    pub fn from_tool(tool: Tool) -> Option<McpClient> {
        Some(match tool {
            Tool::ClaudeCode => McpClient::ClaudeCode,
            Tool::OpenCode => McpClient::OpenCode,
            Tool::Continue => McpClient::Continue,
            Tool::Cline => McpClient::Cline,
            Tool::Zed => McpClient::Zed,
            _ => return None,
        })
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ClientInfo {
    pub id: McpClient,
    pub name: String,
    pub docs: Vec<String>,
}

pub fn client_info(c: McpClient) -> ClientInfo {
    let (name, docs): (&str, &[&str]) = match c {
        McpClient::LmStudio => ("LM Studio", &["https://lmstudio.ai/docs/app/mcp", "https://lmstudio.ai/docs/app/plugins/mcp"]),
        McpClient::ClaudeCode => ("Claude Code", &["https://code.claude.com/docs/en/mcp"]),
        McpClient::OpenCode => ("OpenCode", &["https://opencode.ai/docs/mcp-servers/", "https://opencode.ai/docs/config/"]),
        McpClient::Continue => ("Continue", &["https://docs.continue.dev/customize/deep-dives/mcp", "https://docs.continue.dev/reference"]),
        McpClient::Cline => ("Cline", &["https://docs.cline.bot/mcp/configuring-mcp-servers"]),
        McpClient::Zed => ("Zed", &["https://zed.dev/docs/ai/mcp", "https://zed.dev/docs/reference/all-settings"]),
    };
    ClientInfo { id: c, name: name.into(), docs: docs.iter().map(|d| d.to_string()).collect() }
}

pub fn clients() -> Vec<ClientInfo> {
    ALL_CLIENTS.iter().map(|c| client_info(*c)).collect()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ClientConfig {
    pub client: McpClient,
    pub title: String,
    pub files: Vec<GeneratedFile>,
    /// Commands that do the same through the client's own CLI, when it has one.
    pub commands: Vec<String>,
    pub notes: Vec<String>,
    pub servers: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TargetOs {
    Windows,
    Macos,
    Linux,
}

impl TargetOs {
    pub fn current() -> TargetOs {
        if cfg!(windows) {
            TargetOs::Windows
        } else if cfg!(target_os = "macos") {
            TargetOs::Macos
        } else {
            TargetOs::Linux
        }
    }
}

/// Options for rendering.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct RenderOptions {
    pub os: TargetOs,
    /// Write secret values (API keys) into the file. Off: a reference to an environment variable
    /// where the client supports one, otherwise a placeholder to fill in.
    pub include_secrets: bool,
}

/// The command and arguments a client should run. On Windows, `npx` is a `.cmd` shim that some
/// clients cannot start directly, so it goes through `cmd /c`.
fn command_for(spec: &LaunchSpec, os: TargetOs) -> (String, Vec<String>) {
    if os == TargetOs::Windows && matches!(spec.command.as_str(), "npx" | "npm") {
        let mut args = vec!["/c".to_string(), spec.command.clone()];
        args.extend(spec.args.iter().cloned());
        ("cmd".into(), args)
    } else {
        (spec.command.clone(), spec.args.clone())
    }
}

/// Environment for a client file: secrets become `reference(NAME)` (or a placeholder).
fn env_for(spec: &LaunchSpec, opts: RenderOptions, reference: Option<&dyn Fn(&str) -> String>) -> BTreeMap<String, String> {
    spec.env
        .iter()
        .map(|(k, v)| {
            let value = if spec.secret_env.contains(k) && !opts.include_secrets {
                match reference {
                    Some(r) => r(k),
                    None => format!("<your {k}>"),
                }
            } else {
                v.clone()
            };
            (k.clone(), value)
        })
        .collect()
}

fn env_json(env: &BTreeMap<String, String>) -> Value {
    Value::Object(env.iter().map(|(k, v)| (k.clone(), Value::String(v.clone()))).collect())
}

fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(v).unwrap_or_default()
}

fn has_secrets(specs: &[LaunchSpec]) -> bool {
    specs.iter().any(|s| !s.secret_env.is_empty())
}

/// The `mcpServers` object shared by LM Studio, Claude Code and Cline.
fn mcp_servers(specs: &[LaunchSpec], opts: RenderOptions, reference: Option<&dyn Fn(&str) -> String>, extra: impl Fn(&LaunchSpec, &mut Map<String, Value>)) -> Value {
    let mut out = Map::new();
    for s in specs {
        let (command, args) = command_for(s, opts.os);
        let mut entry = Map::new();
        entry.insert("command".into(), json!(command));
        entry.insert("args".into(), json!(args));
        let env = env_for(s, opts, reference);
        if !env.is_empty() {
            entry.insert("env".into(), env_json(&env));
        }
        extra(s, &mut entry);
        out.insert(s.id.clone(), Value::Object(entry));
    }
    Value::Object(out)
}

fn yaml_str(v: &str) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| format!("\"{v}\""))
}

/// Generate the MCP setup for one client from the enabled servers.
pub fn render(client: McpClient, specs: &[LaunchSpec], opts: RenderOptions) -> ClientConfig {
    let mut notes: Vec<String> = vec![];
    let mut commands: Vec<String> = vec![];
    let names: Vec<String> = specs.iter().map(|s| s.id.clone()).collect();
    if opts.os == TargetOs::Windows && specs.iter().any(|s| s.command == "npx") {
        notes.push("On Windows, npx servers start through cmd /c, because npx is a .cmd file that some apps cannot start directly.".into());
    }
    let files = match client {
        McpClient::LmStudio => {
            let v = json!({ "mcpServers": mcp_servers(specs, opts, None, |_, _| {}) });
            let hint = match opts.os {
                TargetOs::Windows => "~/.lmstudio/mcp.json",
                _ => "~/.lmstudio/mcp.json",
            };
            notes.push("In LM Studio: Program tab, Install, Edit mcp.json opens the file LM Studio actually uses; check the path there before saving (LM Studio 0.3.17 or later).".into());
            notes.push("LM Studio asks before each tool call unless you allow the tool in the chat.".into());
            vec![GeneratedFile { path_hint: hint.into(), language: "json".into(), content: pretty(&v), merge: true }]
        }
        McpClient::ClaudeCode => {
            let reference = |k: &str| format!("${{{k}}}");
            let servers = mcp_servers(specs, opts, Some(&reference), |_, e| {
                e.insert("type".into(), json!("stdio"));
            });
            for s in specs {
                let (command, args) = command_for(s, opts.os);
                let mut line = format!("claude mcp add --scope user --transport stdio");
                for (k, v) in env_for(s, opts, Some(&reference)) {
                    line.push_str(&format!(" --env {}", crate::tools::catalog::quote_arg(&format!("{k}={v}"))));
                }
                line.push_str(&format!(" {} -- {}", s.id, crate::tools::catalog::command_line(&command, &args)));
                commands.push(line);
            }
            notes.push("User scope (every project) lives in ~/.claude.json; the claude mcp add commands above are the safest way to change it. The file below is the project scope, .mcp.json in the project root, which is meant to be shared.".into());
            if has_secrets(specs) && !opts.include_secrets {
                notes.push("Keys are written as ${NAME}: Claude Code expands environment variables in command, args and env. Set them in your shell before starting claude.".into());
            }
            vec![GeneratedFile { path_hint: ".mcp.json".into(), language: "json".into(), content: pretty(&json!({ "mcpServers": servers })), merge: true }]
        }
        McpClient::OpenCode => {
            let mut servers = Map::new();
            for s in specs {
                let (command, args) = command_for(s, opts.os);
                let mut cmd = vec![command];
                cmd.extend(args);
                let mut entry = json!({ "type": "local", "command": cmd, "disabled": false });
                let env = env_for(s, opts, Some(&|k: &str| format!("{{env:{k}}}")));
                if !env.is_empty() {
                    entry["environment"] = env_json(&env);
                }
                servers.insert(s.id.clone(), entry);
            }
            notes.push("This is OpenCode's current shape (mcp.servers, with disabled). Older versions read mcp.<name> with enabled; do not mix the two.".into());
            if has_secrets(specs) && !opts.include_secrets {
                notes.push("Keys are written as {env:NAME}, which OpenCode fills from your environment.".into());
            }
            vec![GeneratedFile {
                path_hint: "~/.config/opencode/opencode.json".into(),
                language: "json".into(),
                content: pretty(&json!({ "$schema": "https://opencode.ai/config.json", "mcp": { "servers": servers } })),
                merge: true,
            }]
        }
        McpClient::Continue => {
            let mut y = String::from("name: Anvil tools\nversion: 0.0.1\nschema: v1\nmcpServers:\n");
            for s in specs {
                let (command, args) = command_for(s, opts.os);
                y.push_str(&format!("  - name: {}\n    command: {}\n", yaml_str(&s.id), yaml_str(&command)));
                if !args.is_empty() {
                    y.push_str("    args:\n");
                    for a in &args {
                        y.push_str(&format!("      - {}\n", yaml_str(a)));
                    }
                }
                let env = env_for(s, opts, Some(&|k: &str| format!("${{{{ secrets.{k} }}}}")));
                if !env.is_empty() {
                    y.push_str("    env:\n");
                    for (k, v) in env {
                        y.push_str(&format!("      {}: {}\n", k, yaml_str(&v)));
                    }
                }
            }
            if specs.is_empty() {
                y.push_str("  []\n");
            }
            notes.push("Saved as its own block file, so your config.yaml is not touched. Continue reads every file in ~/.continue/mcpServers/.".into());
            notes.push("Continue uses MCP tools only in agent mode.".into());
            if has_secrets(specs) && !opts.include_secrets {
                notes.push("Keys are written as ${{ secrets.NAME }}; add the secrets in Continue.".into());
            }
            vec![GeneratedFile { path_hint: "~/.continue/mcpServers/anvil-tools.yaml".into(), language: "yaml".into(), content: y, merge: false }]
        }
        McpClient::Cline => {
            let servers = mcp_servers(specs, opts, None, |s, e| {
                e.insert("disabled".into(), json!(false));
                e.insert("autoApprove".into(), json!(s.auto_approve));
            });
            let hint = match opts.os {
                TargetOs::Windows => "~/AppData/Roaming/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
                TargetOs::Macos => "~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
                TargetOs::Linux => "~/.config/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
            };
            notes.push("Cline: MCP Servers, Configure, Configure MCP Servers opens this file. The Cline CLI uses ~/.cline/data/settings/cline_mcp_settings.json instead.".into());
            notes.push("autoApprove carries the tools you allowed in Anvil; every other tool asks first.".into());
            vec![GeneratedFile { path_hint: hint.into(), language: "json".into(), content: pretty(&json!({ "mcpServers": servers })), merge: true }]
        }
        McpClient::Zed => {
            let mut servers = Map::new();
            for s in specs {
                let (command, args) = command_for(s, opts.os);
                let env = env_for(s, opts, None);
                servers.insert(s.id.clone(), json!({ "command": command, "args": args, "env": env_json(&env) }));
            }
            notes.push("Zed asks before each tool call by default (agent.tool_permissions.default is confirm).".into());
            vec![GeneratedFile { path_hint: crate::integrations::zed_settings_hint(opts.os).into(), language: "json".into(), content: pretty(&json!({ "context_servers": servers })), merge: true }]
        }
    };
    if has_secrets(specs) && !opts.include_secrets && matches!(client, McpClient::LmStudio | McpClient::Cline | McpClient::Zed) {
        notes.push("API keys are left out (written as <your NAME>). Replace them after saving, or choose to include keys.".into());
    }
    if specs.is_empty() {
        notes.push("No tools are enabled yet. Enable servers on the Tools page first.".into());
    }
    ClientConfig { client, title: format!("MCP tools for {}", client_info(client).name), files, commands, notes, servers: names }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::catalog::{Network, Risk, Runtime};

    fn spec(id: &str, command: &str, args: &[&str]) -> LaunchSpec {
        LaunchSpec {
            id: id.into(),
            name: id.into(),
            command: command.into(),
            args: args.iter().map(|s| s.to_string()).collect(),
            env: BTreeMap::new(),
            secret_env: vec![],
            risk: Risk::Read,
            network: Network::Local,
            runtime: Runtime::Npx,
            auto_approve: vec![],
        }
    }

    fn keyed() -> LaunchSpec {
        let mut s = spec("brave-search", "npx", &["-y", "@brave/brave-search-mcp-server", "--transport", "stdio"]);
        s.env.insert("BRAVE_API_KEY".into(), "sk-123".into());
        s.secret_env = vec!["BRAVE_API_KEY".into()];
        s
    }

    const LINUX: RenderOptions = RenderOptions { os: TargetOs::Linux, include_secrets: false };
    const WIN: RenderOptions = RenderOptions { os: TargetOs::Windows, include_secrets: false };

    fn json_of(c: &ClientConfig) -> Value {
        serde_json::from_str(&c.files[0].content).unwrap()
    }

    #[test]
    fn lm_studio_uses_mcp_servers_and_hides_keys() {
        let c = render(McpClient::LmStudio, &[spec("time", "uvx", &["mcp-server-time"]), keyed()], LINUX);
        let v = json_of(&c);
        assert_eq!(v["mcpServers"]["time"]["command"], "uvx");
        assert_eq!(v["mcpServers"]["time"]["args"][0], "mcp-server-time");
        assert_eq!(v["mcpServers"]["brave-search"]["env"]["BRAVE_API_KEY"], "<your BRAVE_API_KEY>");
        assert!(!c.files[0].content.contains("sk-123"));
        assert!(c.files[0].merge);
        let with = render(McpClient::LmStudio, &[keyed()], RenderOptions { include_secrets: true, ..LINUX });
        assert!(with.files[0].content.contains("sk-123"));
    }

    #[test]
    fn windows_wraps_npx_in_cmd() {
        let c = render(McpClient::LmStudio, &[spec("everything", "npx", &["-y", "@modelcontextprotocol/server-everything"])], WIN);
        let v = json_of(&c);
        assert_eq!(v["mcpServers"]["everything"]["command"], "cmd");
        assert_eq!(v["mcpServers"]["everything"]["args"], json!(["/c", "npx", "-y", "@modelcontextprotocol/server-everything"]));
        let uv = render(McpClient::LmStudio, &[spec("time", "uvx", &["mcp-server-time"])], WIN);
        assert_eq!(json_of(&uv)["mcpServers"]["time"]["command"], "uvx");
    }

    #[test]
    fn claude_code_project_file_and_cli() {
        let c = render(McpClient::ClaudeCode, &[keyed()], LINUX);
        let v = json_of(&c);
        assert_eq!(v["mcpServers"]["brave-search"]["type"], "stdio");
        assert_eq!(v["mcpServers"]["brave-search"]["env"]["BRAVE_API_KEY"], "${BRAVE_API_KEY}");
        assert_eq!(c.files[0].path_hint, ".mcp.json");
        assert_eq!(
            c.commands[0],
            "claude mcp add --scope user --transport stdio --env \"BRAVE_API_KEY=${BRAVE_API_KEY}\" brave-search -- npx -y @brave/brave-search-mcp-server --transport stdio"
        );
    }

    #[test]
    fn opencode_local_servers() {
        let c = render(McpClient::OpenCode, &[keyed()], LINUX);
        let v = json_of(&c);
        let s = &v["mcp"]["servers"]["brave-search"];
        assert_eq!(s["type"], "local");
        assert_eq!(s["command"][0], "npx");
        assert_eq!(s["disabled"], false);
        assert_eq!(s["environment"]["BRAVE_API_KEY"], "{env:BRAVE_API_KEY}");
    }

    #[test]
    fn continue_block_file() {
        let c = render(McpClient::Continue, &[spec("time", "uvx", &["mcp-server-time", "--local-timezone=Europe/Madrid"]), keyed()], LINUX);
        let y = &c.files[0].content;
        assert!(y.starts_with("name: Anvil tools\nversion: 0.0.1\nschema: v1\nmcpServers:\n"));
        assert!(y.contains("  - name: \"time\"\n    command: \"uvx\"\n    args:\n      - \"mcp-server-time\"\n      - \"--local-timezone=Europe/Madrid\"\n"));
        assert!(y.contains("BRAVE_API_KEY: \"${{ secrets.BRAVE_API_KEY }}\""));
        assert!(!c.files[0].merge);
        assert!(c.files[0].path_hint.ends_with("mcpServers/anvil-tools.yaml"));
    }

    #[test]
    fn cline_carries_auto_approve() {
        let mut s = spec("filesystem", "npx", &["-y", "@modelcontextprotocol/server-filesystem", "/home/me/notes"]);
        s.auto_approve = vec!["read_file".into()];
        let c = render(McpClient::Cline, &[s], LINUX);
        let v = json_of(&c);
        assert_eq!(v["mcpServers"]["filesystem"]["autoApprove"], json!(["read_file"]));
        assert_eq!(v["mcpServers"]["filesystem"]["disabled"], false);
        assert!(c.files[0].path_hint.contains("saoudrizwan.claude-dev"));
    }

    #[test]
    fn zed_context_servers() {
        let c = render(McpClient::Zed, &[spec("time", "uvx", &["mcp-server-time"])], LINUX);
        let v = json_of(&c);
        assert_eq!(v["context_servers"]["time"]["command"], "uvx");
        assert!(v["context_servers"]["time"].get("source").is_none());        assert_eq!(c.files[0].path_hint, "~/.config/zed/settings.json");
        assert_eq!(render(McpClient::Zed, &[spec("time", "uvx", &["mcp-server-time"])], WIN).files[0].path_hint, "~/AppData/Roaming/Zed/settings.json");
    }

    #[test]
    fn nothing_enabled_says_so() {
        for c in ALL_CLIENTS {
            let r = render(c, &[], LINUX);
            assert!(r.notes.iter().any(|n| n.contains("No tools are enabled")), "{c:?}");
        }
    }

    #[test]
    fn integration_tools_map_to_clients() {
        assert_eq!(McpClient::from_tool(Tool::ClaudeCode), Some(McpClient::ClaudeCode));
        assert_eq!(McpClient::from_tool(Tool::Aider), None);
    }
}

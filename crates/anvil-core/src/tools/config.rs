//! The user's tool setup, one file: `<Anvil home>/tools.json`. It is the single source of truth
//! for which MCP servers are enabled, their environment variables, the folders they may touch and
//! which tools run without asking. Client configs (LM Studio, Claude Code, ...) are generated from
//! it, never the other way round.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::catalog::{self, Catalog, Network, Risk, Runtime, ServerEntry};
use crate::{Error, Result};

pub const FILE_NAME: &str = "tools.json";
pub const SCHEMA: &str = "anvil-tools-config/1";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ToolsConfig {
    #[serde(default = "schema")]
    pub schema: String,
    #[serde(default)]
    pub servers: Vec<ServerSetting>,
}

fn schema() -> String {
    SCHEMA.into()
}

impl Default for ToolsConfig {
    fn default() -> Self {
        ToolsConfig { schema: schema(), servers: vec![] }
    }
}

/// A server the user set up: one from the catalog (`id` matches) or their own (`custom`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ServerSetting {
    pub id: String,
    #[serde(default)]
    pub enabled: bool,
    /// Values for the server's environment variables. Secrets live here in plain text, in the
    /// user's own Anvil home; they are masked in the UI and left out of client configs by default.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// Folders the server may use (`{dirs}` / `{dir}` in its arguments).
    #[serde(default)]
    pub dirs: Vec<String>,
    /// File for servers that take one (`{file}`).
    #[serde(default)]
    pub file: Option<String>,
    /// Appended after the catalog arguments (for example `--read-only`).
    #[serde(default)]
    pub extra_args: Vec<String>,
    /// Tool names that run without asking in Anvil's own tool loop.
    #[serde(default)]
    pub auto_approve: Vec<String>,
    #[serde(default)]
    pub custom: Option<CustomServer>,
}

/// A server that is not in the catalog.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CustomServer {
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// Unknown servers are treated as able to do anything until the user says otherwise.
    #[serde(default = "custom_risk")]
    pub risk: Risk,
    #[serde(default = "custom_network")]
    pub network: Network,
}

fn custom_risk() -> Risk {
    Risk::Execute
}
fn custom_network() -> Network {
    Network::Internet
}

/// Everything needed to start one server.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LaunchSpec {
    pub id: String,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    /// Names of `env` entries that hold secrets.
    pub secret_env: Vec<String>,
    pub risk: Risk,
    pub network: Network,
    pub runtime: Runtime,
    pub auto_approve: Vec<String>,
}

impl LaunchSpec {
    /// Mask configured credentials if a server echoes them in a diagnostic.
    pub fn mask_output(&self, text: &str) -> String {
        let mut private = self.secret_env.iter().filter_map(|k| self.env.get(k)).filter(|v| !v.is_empty()).collect::<Vec<_>>();
        private.sort_by_key(|s| std::cmp::Reverse(s.len()));
        private.into_iter().fold(text.to_string(), |line, value| line.replace(value, "[hidden]"))
    }

    /// The command line with secret values hidden, for showing before anything runs.
    pub fn display_line(&self) -> String {
        catalog::command_line(&self.command, &self.args)
    }
}

pub fn path(root: &Path) -> PathBuf {
    root.join(FILE_NAME)
}

/// The config at `path`; missing is empty. A file that does not parse is an error, so a later save
/// never overwrites it with nothing.
pub fn load(path: &Path) -> Result<ToolsConfig> {
    match std::fs::read_to_string(path) {
        Ok(t) => serde_json::from_str(&t).map_err(|e| Error::Invalid(format!("{} is not valid: {e}", path.display()))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(ToolsConfig::default()),
        Err(e) => Err(e.into()),
    }
}

/// Written owner-only (0600 on macOS and Linux): server settings hold API keys.
pub fn save(path: &Path, cfg: &ToolsConfig) -> Result<()> {
    use std::io::Write;
    let tmp = path.with_file_name(format!(".tools-{}.tmp", uuid::Uuid::new_v4()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    let result = (|| -> Result<()> {
        file.write_all((serde_json::to_string_pretty(cfg)? + "\n").as_bytes())?;
        drop(file);
        std::fs::rename(&tmp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

impl ToolsConfig {
    pub fn get(&self, id: &str) -> Option<&ServerSetting> {
        self.servers.iter().find(|s| s.id == id)
    }

    /// Insert or replace one server's setting.
    pub fn upsert(&mut self, s: ServerSetting) {
        match self.servers.iter_mut().find(|x| x.id == s.id) {
            Some(x) => *x = s,
            None => self.servers.push(s),
        }
    }

    pub fn enabled(&self) -> impl Iterator<Item = &ServerSetting> {
        self.servers.iter().filter(|s| s.enabled)
    }
}

fn local_folder(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    if let Some(Component::Prefix(prefix)) = path.components().next() {
        return matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_));
    }
    !matches!(path.as_os_str().as_encoded_bytes(), [b'/' | b'\\', b'/' | b'\\', ..])
}

/// Check local-only file options before resolving a server or presenting it as
/// local. These files may be created on startup, so existence is not required.
/// Reject URI syntax (including SQLite file: URIs), device names, UNC and
/// mixed leading separators without touching any candidate network location.
pub(super) fn nonlocal_file_option(setting: &ServerSetting) -> Option<&'static str> {
    let (key, value) = match setting.id.as_str() {
        "sqlite" => ("Database file", setting.file.as_deref()),
        "qdrant" => ("QDRANT_LOCAL_PATH", setting.env.get("QDRANT_LOCAL_PATH").map(String::as_str)),
        "memory" => ("MEMORY_FILE_PATH", setting.env.get("MEMORY_FILE_PATH").map(String::as_str)),
        "node-sandbox" => ("FILES_DIR", setting.env.get("FILES_DIR").map(String::as_str)),
        _ => return None,
    };
    let text = value?.trim();
    if text.is_empty() || text == ":memory:" { return None; }
    let normalized = text.replace('\\', "/");
    let windows_drive = matches!(normalized.as_bytes(), [b'a'..=b'z' | b'A'..=b'Z', b':', b'/', ..]);
    if normalized.starts_with("//") || normalized.starts_with("/??/") || normalized.starts_with("/Device/")
        || (!windows_drive && normalized.split('/').next().is_some_and(|s| s.contains(':')))
        || !local_folder(Path::new(text))
    {
        return Some(key);
    }
    #[cfg(windows)]
    for ancestor in Path::new(text).ancestors().filter(|p| !p.as_os_str().is_empty()) {
        match ancestor.canonicalize() {
            Ok(actual) => return (!local_folder(&actual)).then_some(key),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Some(key),
        }
    }
    None
}

/// Problems that keep a setting from being saved or started, as sentences.
pub fn problems(setting: &ServerSetting, entry: Option<&ServerEntry>) -> Vec<String> {
    let mut out = vec![];
    if setting.id.trim().is_empty() || !setting.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        out.push("The id may hold only letters, digits, - and _.".into());
    }
    if let Some(key) = nonlocal_file_option(setting) {
        out.push(format!("{key} must be a local path. Network, device and URI paths are unsupported."));
    }
    for d in &setting.dirs {
        let p = Path::new(d);
        if !p.is_absolute() {
            out.push(format!("{d} is not a full path."));
        } else if !local_folder(p) {
            out.push("Allow a local folder instead of a network or device path.".into());
        } else if p.components().any(|c| c == std::path::Component::ParentDir) {
            // Lexical path normalization (Node) and realpath disagree on symlink/..
            // so require a path that names the intended folder directly.
            out.push(format!("{d} contains '..'. Choose a folder directly to avoid exposing a whole drive."));
        } else {
            match p.canonicalize() {
                Ok(r) if r.parent().is_none() => out.push(format!("{d} is a whole drive. Allow a folder inside it instead.")),
                Ok(r) if local_folder(&r) && r.is_dir() => {}
                _ => out.push(format!("{d} is not a folder on this PC.")),
            }
        }
    }
    match (entry, &setting.custom) {
        (Some(e), _) => {
            for v in e.env.iter().filter(|v| v.required) {
                let has = setting.env.get(&v.name).is_some_and(|x| !x.trim().is_empty()) || v.default.is_some();
                if !has {
                    out.push(format!("Set {} ({}).", v.name, v.description));
                }
            }
            if e.args.iter().any(|a| a == "{dirs}" || a == "{dir}") && setting.dirs.is_empty() {
                out.push("Choose at least one folder the server may use.".into());
            }
            if e.args.iter().any(|a| a == "{dir}") && setting.dirs.len() > 1 {
                out.push("This server takes a single folder. Choose one.".into());
            }
            if e.args.iter().any(|a| a == "{dirs}") && !setting.extra_args.is_empty() {
                out.push("Use Allowed folders for every folder. Additional arguments could bypass the folder checks.".into());
            }
            if e.takes_file() && setting.file.as_deref().is_none_or(|f| f.trim().is_empty()) {
                out.push("Choose the file the server opens.".into());
            }
        }
        (None, Some(c)) => {
            if c.command.trim().is_empty() {
                out.push("Give the command that starts the server.".into());
            }
        }
        (None, None) => out.push(format!("{} is not in the catalog and has no command.", setting.id)),
    }
    out
}

/// Folders whose files must never reach a model unasked: keys, cloud credentials, app tokens.
const SECRET_DIRS: [&str; 5] = [".ssh", ".aws", ".gnupg", ".config", ".kube"];

/// Risks that do not block a setting, as sentences: an allowed folder that is the home folder (or
/// holds it), or that holds key and credential folders. Read-only file tools run without asking
/// on a local endpoint, so the model could read those files.
pub fn warnings(setting: &ServerSetting, home: Option<&Path>) -> Vec<String> {
    let mut out = vec![];
    for d in &setting.dirs {
        let raw = Path::new(d);
        if !raw.is_absolute() || !local_folder(raw) { continue; }
        let Ok(resolved) = raw.canonicalize() else { continue; };
        let p = resolved.as_path();
        if !local_folder(p) { continue; }
        if home.is_some_and(|h| h.starts_with(raw) || h.canonicalize().is_ok_and(|r| r.starts_with(p))) {
            out.push(format!("{d} holds your whole home folder, with keys and passwords in it; allow only the folders the model needs."));
            continue;
        }
        let found: Vec<&str> = SECRET_DIRS.iter().copied().filter(|s| {
            p.join(s).is_dir() || p.iter().any(|part| part.eq_ignore_ascii_case(s))
        }).collect();
        if !found.is_empty() {
            out.push(format!("{d} includes or sits inside {}. Choose a folder away from keys and credentials.", found.join(", ")));
        }
    }
    out
}

/// Resolve one setting into a command to run.
pub fn launch_spec(setting: &ServerSetting, catalog: &Catalog) -> Result<LaunchSpec> {
    let entry = catalog.servers.iter().find(|s| s.id == setting.id);
    let issues = problems(setting, entry);
    if !issues.is_empty() {
        return Err(Error::Invalid(issues.join(" ")));
    }
    let mut env = BTreeMap::new();
    let mut secret_env = vec![];
    let spec = match (entry, &setting.custom) {
        (Some(e), _) => {
            for v in &e.env {
                let value = setting.env.get(&v.name).filter(|x| !x.trim().is_empty()).cloned().or_else(|| v.default.clone().filter(|_| v.required));
                if let Some(value) = value {
                    // Public catalog defaults are safe. User-provided service URLs
                    // may contain credentials, so they follow the API key policy.
                    let supplied_secret = v.secret && v.default.as_ref() != Some(&value);
                    env.insert(v.name.clone(), value);
                    if supplied_secret {
                        secret_env.push(v.name.clone());
                    }
                }
            }
            let mut args = catalog::expand_args(&e.args, &setting.dirs, setting.file.as_deref())?;
            if e.runtime == Runtime::Docker && !setting.extra_args.is_empty() {
                // docker run flags must come before the image.
                let image = catalog::package(e);
                let at = image.and_then(|i| args.iter().position(|a| *a == i)).unwrap_or(args.len());
                args.splice(at..at, setting.extra_args.iter().cloned());
            } else {
                args.extend(setting.extra_args.iter().cloned());
            }
            LaunchSpec {
                id: e.id.clone(),
                name: e.name.clone(),
                command: e.command.clone(),
                args,
                env: BTreeMap::new(),
                secret_env: vec![],
                risk: e.risk,
                network: super::access::network(setting, entry),
                runtime: e.runtime,
                auto_approve: setting.auto_approve.clone(),
            }
        }
        (None, Some(c)) => LaunchSpec {
            id: setting.id.clone(),
            name: c.name.clone(),
            command: c.command.clone(),
            args: c.args.iter().chain(setting.extra_args.iter()).cloned().collect(),
            env: BTreeMap::new(),
            secret_env: vec![],
            risk: c.risk,
            network: c.network,
            runtime: Runtime::Binary,
            auto_approve: setting.auto_approve.clone(),
        },
        (None, None) => unreachable!("problems() reports this"),
    };
    // Unknown variables can hold credentials. Pass them to the process, but keep
    // their values out of exported client settings unless requested explicitly.
    for (k, v) in &setting.env {
        if !env.contains_key(k) && !v.trim().is_empty() {
            env.insert(k.clone(), v.clone());
            secret_env.push(k.clone());
        }
    }
    Ok(LaunchSpec { env, secret_env, ..spec })
}

/// Launch specs for every enabled server; ones that cannot start are reported, not dropped silently.
pub fn enabled_specs(cfg: &ToolsConfig, catalog: &Catalog) -> (Vec<LaunchSpec>, Vec<(String, String)>) {
    let mut ok = vec![];
    let mut bad = vec![];
    for s in cfg.enabled() {
        match launch_spec(s, catalog) {
            Ok(spec) => ok.push(spec),
            Err(e) => bad.push((s.id.clone(), e.to_string())),
        }
    }
    (ok, bad)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cat() -> Catalog {
        catalog::bundled()
    }

    #[test]
    fn warns_about_home_and_key_folders() {
        let d = tempfile::tempdir().unwrap();
        let home = d.path().join("me");
        std::fs::create_dir_all(home.join(".ssh")).unwrap();
        std::fs::create_dir_all(home.join("notes")).unwrap();
        let s = |dir: &Path| ServerSetting { id: "filesystem".into(), dirs: vec![dir.display().to_string()], ..Default::default() };
        assert!(warnings(&s(&home), Some(&home))[0].contains("whole home folder"));
        assert!(warnings(&s(d.path()), Some(&home))[0].contains("whole home folder"), "a parent of home holds it too");
        assert!(warnings(&s(&home.join("notes")), Some(&home)).is_empty());
        let other = d.path().join("other");
        std::fs::create_dir_all(other.join(".aws")).unwrap();
        assert!(warnings(&s(&other), Some(&home))[0].contains(".aws"));
    }

    #[test]
    fn missing_file_is_empty_and_round_trips() {
        let d = tempfile::tempdir().unwrap();
        let p = path(d.path());
        assert_eq!(load(&p).unwrap(), ToolsConfig::default());
        let mut c = ToolsConfig::default();
        c.upsert(ServerSetting { id: "time".into(), enabled: true, ..Default::default() });
        save(&p, &c).unwrap();
        assert_eq!(load(&p).unwrap(), c);
        std::fs::write(&p, "{broken").unwrap();
        assert!(load(&p).is_err());
    }

    #[test]
    fn filesystem_needs_real_folders() {
        let d = tempfile::tempdir().unwrap();
        let mut s = ServerSetting { id: "filesystem".into(), enabled: true, ..Default::default() };
        assert!(launch_spec(&s, &cat()).is_err());
        s.dirs = vec!["relative/path".into()];
        assert!(problems(&s, cat().servers.iter().find(|x| x.id == "filesystem")).iter().any(|p| p.contains("full path")));
        let root = if cfg!(windows) { "C:\\" } else { "/" };
        s.dirs = vec![root.into()];
        assert!(launch_spec(&s, &cat()).unwrap_err().to_string().contains("whole drive"));
        let dir = d.path().display().to_string();
        s.dirs = vec![dir.clone()];
        let spec = launch_spec(&s, &cat()).unwrap();
        assert_eq!(spec.command, "npx");
        assert_eq!(spec.args.last().unwrap(), &dir);
        assert_eq!(spec.risk, Risk::Write);
    }

    #[test]
    fn private_env_in_custom_and_extended_servers_stays_out_of_all_exports() {
        use crate::tools::clients::{ALL_CLIENTS, RenderOptions, TargetOs, render};
        let env = BTreeMap::from([("UNKNOWN".to_owned(), "private-fixture-value".to_owned())]);
        let custom = ServerSetting {
            id: "mine".into(), env: env.clone(),
            custom: Some(serde_json::from_value(serde_json::json!({"name":"Mine","command":"mine"})).unwrap()),
            ..Default::default()
        };
        for server in [custom, ServerSetting { id: "time".into(), env, ..Default::default() }] {
            let spec = launch_spec(&server, &cat()).unwrap();
            assert_eq!(spec.env["UNKNOWN"], "private-fixture-value");
            assert_eq!(spec.secret_env, vec!["UNKNOWN"]);
            for client in ALL_CLIENTS {
                let rendered = render(client, std::slice::from_ref(&spec), RenderOptions { os: TargetOs::Macos, include_secrets: false });
                assert!(!serde_json::to_string(&rendered).unwrap().contains("private-fixture-value"), "{client:?}");
            }
        }
    }

    #[test]
    fn refuses_unchecked_filesystem_arguments_and_unreported_extra_folders() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().display().to_string();
        let mut s = ServerSetting { id: "filesystem".into(), dirs: vec![dir.clone()], extra_args: vec!["/".into()], ..Default::default() };
        assert!(launch_spec(&s, &cat()).unwrap_err().to_string().contains("Allowed folders"));
        s.id = "git".into();
        s.extra_args.clear();
        s.dirs.push(dir);
        assert!(launch_spec(&s, &cat()).unwrap_err().to_string().contains("single folder"));
    }

    #[cfg(unix)]
    #[test]
    fn aliases_cannot_hide_a_drive_root_or_a_credentials_directory() {
        let d = tempfile::tempdir().unwrap();
        let private = d.path().join(".ssh").join("keys");
        std::fs::create_dir_all(&private).unwrap();
        let alias = d.path().join("projects");
        std::os::unix::fs::symlink(private, &alias).unwrap();
        let mut s = ServerSetting { id: "filesystem".into(), dirs: vec![alias.display().to_string()], ..Default::default() };
        assert!(warnings(&s, None)[0].contains(".ssh"));
        let alias = d.path().join("another");
        std::os::unix::fs::symlink("/", &alias).unwrap();
        s.dirs = vec![alias.display().to_string()];
        assert!(launch_spec(&s, &cat()).unwrap_err().to_string().contains("whole drive"));
        s.dirs = vec!["/tmp/..".into()];
        assert!(launch_spec(&s, &cat()).unwrap_err().to_string().contains("whole drive"));
    }

    #[test]
    fn saves_leave_unrelated_temporary_files_untouched() {
        let d = tempfile::tempdir().unwrap();
        let other = d.path().join("tools.json.tmp");
        std::fs::write(&other, "different file").unwrap();
        save(&path(d.path()), &ToolsConfig::default()).unwrap();
        assert_eq!(std::fs::read_to_string(&other).unwrap(), "different file");
    }

    #[test]
    fn masks_echoed_credentials_in_diagnostics_before_returning_them() {
        let mut s = ServerSetting { id: "brave-search".into(), ..Default::default() };
        s.env.insert("BRAVE_API_KEY".into(), "secret".into());
        s.env.insert("CUSTOM".into(), "secret-longer".into());
        let spec = launch_spec(&s, &cat()).unwrap();
        assert_eq!(spec.mask_output("stderr secret-longer, secret"), "stderr [hidden], [hidden]");
    }

    #[test]
    fn user_supplied_service_urls_are_private_across_all_exports() {
        use crate::tools::clients::{ALL_CLIENTS, RenderOptions, TargetOs, render};
        for (id, key) in [("searxng", "SEARXNG_URL"), ("qdrant", "QDRANT_URL"), ("llm-sandbox", "DOCKER_HOST")] {
            let mut s = ServerSetting { id: id.into(), ..Default::default() };
            let value = "https://user:example-pw@fixture.invalid/service?token=example-secret";
            s.env.insert(key.into(), value.into());
            let spec = launch_spec(&s, &cat()).unwrap();
            assert!(spec.secret_env.iter().any(|name| name == key));
            assert_eq!(spec.env[key], value);
            assert_eq!(spec.mask_output(value), "[hidden]");
            for client in ALL_CLIENTS {
                let cfg = render(client, std::slice::from_ref(&spec), RenderOptions { os: TargetOs::Linux, include_secrets: false });
                let text = serde_json::to_string(&cfg).unwrap();
                assert!(!text.contains("example-pw") && !text.contains("example-secret"), "{id} {client:?}");
            }
        }
        let defaults = launch_spec(&ServerSetting { id: "searxng".into(), ..Default::default() }, &cat()).unwrap();
        assert!(defaults.secret_env.is_empty());
    }

    #[test]
    fn blocks_unc_device_and_uri_values_in_local_options_and_pauses_them() {
        use crate::tools::access::{self, Restriction};
        let catalog = cat();
        for (id, key) in [("sqlite", ""), ("qdrant", "QDRANT_LOCAL_PATH"), ("memory", "MEMORY_FILE_PATH"), ("node-sandbox", "FILES_DIR")] {
            for bad in [r"\\host\share\db", "//host/share/db", r"\/host\share", r"/\host/share", r"\\?\UNC\host\db", r"\\.\pipe\db", r"\??\C:\db", "file://host/db", "smb://host/db"] {
                let mut s = ServerSetting { id: id.into(), enabled: true, ..Default::default() };
                if key.is_empty() { s.file = Some(bad.into()); } else { s.env.insert(key.into(), bad.into()); }
                assert!(launch_spec(&s, &catalog).is_err(), "{id}: {bad}");
                let draft = access::review(&s, &catalog, None);
                assert_eq!(draft.network, Network::Internet);
                assert!(draft.line.is_none() && !draft.problems[0].contains(bad));
                let mut cfg = ToolsConfig::default();
                cfg.upsert(s);
                cfg.restrict(Restriction::PauseNetwork, &catalog);
                assert_eq!(cfg.enabled().count(), 0);
            }
        }
        let root = tempfile::tempdir().unwrap();
        let local = root.path().join("new.sqlite").display().to_string();
        let s = ServerSetting { id: "sqlite".into(), file: Some(local), ..Default::default() };
        assert_eq!(launch_spec(&s, &catalog).unwrap().network, Network::Local);
    }

    #[test]
    fn required_env_and_secrets() {
        let mut s = ServerSetting { id: "brave-search".into(), enabled: true, ..Default::default() };
        assert!(launch_spec(&s, &cat()).unwrap_err().to_string().contains("BRAVE_API_KEY"));
        s.env.insert("BRAVE_API_KEY".into(), "k".into());
        let spec = launch_spec(&s, &cat()).unwrap();
        assert_eq!(spec.env["BRAVE_API_KEY"], "k");
        assert_eq!(spec.secret_env, vec!["BRAVE_API_KEY"]);
        assert_eq!(spec.network, Network::Cloud);
        // A required variable with a default needs nothing from the user.
        let sx = ServerSetting { id: "searxng".into(), enabled: true, ..Default::default() };
        assert_eq!(launch_spec(&sx, &cat()).unwrap().env["SEARXNG_URL"], "http://localhost:8888");
    }

    #[test]
    fn docker_extra_args_go_before_the_image() {
        let mut s = ServerSetting { id: "github".into(), enabled: true, ..Default::default() };
        s.env.insert("GITHUB_PERSONAL_ACCESS_TOKEN".into(), "t".into());
        s.extra_args = vec!["-e".into(), "GITHUB_READ_ONLY=1".into()];
        let spec = launch_spec(&s, &cat()).unwrap();
        let img = spec.args.iter().position(|a| a == "ghcr.io/github/github-mcp-server").unwrap();
        let ro = spec.args.iter().position(|a| a == "GITHUB_READ_ONLY=1").unwrap();
        assert!(ro < img);
    }

    #[test]
    fn custom_servers_default_to_cautious() {
        let s = ServerSetting {
            id: "mine".into(),
            enabled: true,
            custom: Some(serde_json::from_value(serde_json::json!({"name": "Mine", "command": "my-server"})).unwrap()),
            ..Default::default()
        };
        let spec = launch_spec(&s, &cat()).unwrap();
        assert_eq!((spec.risk, spec.network), (Risk::Execute, Network::Internet));
        let mut cfg = ToolsConfig::default();
        cfg.upsert(s);
        cfg.upsert(ServerSetting { id: "filesystem".into(), enabled: true, ..Default::default() });
        let (ok, bad) = enabled_specs(&cfg, &cat());
        assert_eq!(ok.len(), 1);
        assert_eq!(bad[0].0, "filesystem");
    }

    #[cfg(unix)]
    #[test]
    fn the_config_file_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("tools.json");
        std::fs::write(&path, "{}").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        save(&path, &ToolsConfig::default()).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }

}

//! The curated catalog of MCP servers (`data/tools.json`, documented in `docs/TOOLS.md`).
//!
//! Pure: parsing, argument expansion and the install command for each runtime. Checking that a
//! program exists runs `<program> --version` and is the only process code here.

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

pub const BUNDLED_JSON: &str = include_str!("../../../../data/tools.json");

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Catalog {
    pub schema: String,
    /// Date the entries were checked against their sources.
    pub checked: String,
    pub groups: Vec<Group>,
    pub servers: Vec<ServerEntry>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub description: String,
}

/// How a server is started.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Runtime {
    /// Node.js package run with `npx`.
    Npx,
    /// Python package run with `uvx` (uv).
    Uvx,
    /// A container image run with `docker run -i`.
    Docker,
    Deno,
    /// A program installed beforehand (see `install`).
    Binary,
}

/// Where a server's data goes.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Network {
    /// Nothing leaves the PC.
    Local,
    /// Reaches the sites or hosts the agent asks for, directly.
    Internet,
    /// Sends queries or data to a vendor's service.
    Cloud,
}

/// The most a server's tools can do. Drives the approval default.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Risk {
    Read,
    Write,
    Execute,
    Browse,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Maintained,
    Archived,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EnvSpec {
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub default: Option<String>,
    /// An API key, token or password: never shown in full, never written into a client config
    /// unless the user asks.
    #[serde(default)]
    pub secret: bool,
    #[serde(default)]
    pub required: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ServerEntry {
    pub id: String,
    pub name: String,
    pub group: String,
    pub summary: String,
    pub publisher: String,
    pub license: String,
    pub homepage: String,
    pub sources: Vec<String>,
    pub runtime: Runtime,
    pub command: String,
    /// `{dirs}` expands to one argument per allowed folder, `{dir}` to the first folder and
    /// `{file}` to the chosen file.
    pub args: Vec<String>,
    /// The package version an npx or uvx server is pinned to (`pkg@version` in `args`), bumped
    /// when the catalog is checked again, so a new release never runs unreviewed.
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub env: Vec<EnvSpec>,
    pub needs_api_key: bool,
    pub network: Network,
    pub privacy: String,
    pub risk: Risk,
    pub self_hostable: bool,
    pub status: Status,
    #[serde(default)]
    pub notes: Vec<String>,
    /// Command that installs a `binary` server for the current user.
    #[serde(default)]
    pub install: Option<Vec<String>>,
}

impl ServerEntry {
    pub fn takes_dirs(&self) -> bool {
        self.args.iter().any(|a| a == "{dirs}" || a == "{dir}")
    }
    pub fn takes_file(&self) -> bool {
        self.args.iter().any(|a| a == "{file}")
    }
}

pub fn parse(text: &str) -> Result<Catalog> {
    let c: Catalog = serde_json::from_str(text).map_err(|e| Error::Parse(format!("tools catalog: {e}")))?;
    validate(&c)?;
    Ok(c)
}

/// The catalog shipped with Anvil.
pub fn bundled() -> Catalog {
    parse(BUNDLED_JSON).expect("bundled data/tools.json is valid")
}

fn validate(c: &Catalog) -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    for s in &c.servers {
        if !seen.insert(s.id.as_str()) {
            return Err(Error::Invalid(format!("tools catalog: duplicate id {}", s.id)));
        }
        if !c.groups.iter().any(|g| g.id == s.group) {
            return Err(Error::Invalid(format!("tools catalog: {} has unknown group {}", s.id, s.group)));
        }
        if s.sources.is_empty() {
            return Err(Error::Invalid(format!("tools catalog: {} has no sources", s.id)));
        }
        if matches!(s.runtime, Runtime::Npx | Runtime::Uvx) {
            let pinned = s.version.as_deref().is_some_and(|v| package(s).is_some_and(|p| p.ends_with(&format!("@{v}"))));
            if !pinned {
                return Err(Error::Invalid(format!("tools catalog: {} must pin its package to `version` (pkg@version)", s.id)));
            }
        }
    }
    Ok(())
}

/// Replace the placeholders in `args`. Missing folders or file are an error that names what to set.
pub fn expand_args(args: &[String], dirs: &[String], file: Option<&str>) -> Result<Vec<String>> {
    let mut out = Vec::with_capacity(args.len());
    for a in args {
        match a.as_str() {
            "{dirs}" => {
                if dirs.is_empty() {
                    return Err(Error::Invalid("choose at least one allowed folder".into()));
                }
                out.extend(dirs.iter().cloned());
            }
            "{dir}" => out.push(dirs.first().cloned().ok_or_else(|| Error::Invalid("choose a folder".into()))?),
            "{file}" => out.push(file.filter(|f| !f.trim().is_empty()).map(str::to_string).ok_or_else(|| Error::Invalid("choose a file".into()))?),
            _ => out.push(a.clone()),
        }
    }
    Ok(out)
}

/// The package or image a server runs: the first argument that is not a flag (npx, uvx) or the
/// image after the `docker run` flags.
pub fn package(entry: &ServerEntry) -> Option<String> {
    match entry.runtime {
        Runtime::Npx | Runtime::Uvx | Runtime::Deno => entry.args.iter().find(|a| !a.starts_with('-') && !a.starts_with('{')).cloned(),
        Runtime::Docker => {
            // docker run [flags] IMAGE [args]: flags that take a value are -e, -v, --name, ...
            let mut it = entry.args.iter().skip_while(|a| *a != "run").skip(1);
            while let Some(a) = it.next() {
                if matches!(a.as_str(), "-e" | "-v" | "--name" | "--network" | "-p" | "--env" | "--mount" | "-w") {
                    it.next();
                } else if !a.starts_with('-') {
                    return Some(a.clone());
                }
            }
            None
        }
        Runtime::Binary => None,
    }
}

/// The command that fetches or installs a server for the current user only. Never global, never
/// elevated: npm's cache, uv's per-user tools, a Docker image pull, or the entry's own command.
pub fn install_command(entry: &ServerEntry) -> Option<Vec<String>> {
    if let Some(cmd) = &entry.install {
        return Some(cmd.clone());
    }
    let pkg = package(entry)?;
    Some(match entry.runtime {
        Runtime::Npx => vec!["npm".into(), "cache".into(), "add".into(), pkg],
        Runtime::Uvx => vec!["uv".into(), "tool".into(), "install".into(), pkg],
        Runtime::Docker => vec!["docker".into(), "pull".into(), pkg],
        Runtime::Deno | Runtime::Binary => return None,
    })
}

/// Programs that must be on `PATH` for a server to start.
pub fn required_programs(entry: &ServerEntry) -> Vec<String> {
    match entry.runtime {
        Runtime::Npx => vec!["node".into(), "npx".into()],
        Runtime::Uvx => vec!["uvx".into()],
        Runtime::Docker => vec!["docker".into()],
        Runtime::Deno => vec!["deno".into()],
        Runtime::Binary => vec![entry.command.clone()],
    }
}

/// The runtimes the Tools page checks, with where to get each one (official pages only).
pub const RUNTIMES: [(&str, &str, &str); 5] = [
    ("node", "Node.js (npx)", "https://nodejs.org/en/download"),
    ("uvx", "uv (uvx)", "https://docs.astral.sh/uv/getting-started/installation/"),
    ("docker", "Docker", "https://docs.docker.com/get-started/get-docker/"),
    ("python", "Python", "https://www.python.org/downloads/"),
    ("deno", "Deno", "https://docs.deno.com/runtime/getting_started/installation/"),
];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Prereq {
    pub program: String,
    pub label: String,
    pub found: bool,
    pub path: Option<String>,
    /// First line of `<program> --version`.
    pub version: Option<String>,
    pub install_url: String,
}

/// Quote one argument for display (not for a shell to run).
pub fn quote_arg(a: &str) -> String {
    if !a.is_empty() && a.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:=@\\+,".contains(c)) {
        a.to_string()
    } else {
        format!("\"{}\"", a.replace('"', "\\\""))
    }
}

pub fn command_line(program: &str, args: &[String]) -> String {
    std::iter::once(quote_arg(program)).chain(args.iter().map(|a| quote_arg(a))).collect::<Vec<_>>().join(" ")
}

/// Look a program up and ask it for its version (5 seconds at most).
pub fn check_program(program: &str, label: &str, install_url: &str) -> Prereq {
    let path = crate::engines::install::which(program);
    let version = path.as_deref().and_then(version_of);
    Prereq { program: program.into(), label: label.into(), found: path.is_some(), path: path.map(|p| p.display().to_string()), version, install_url: install_url.into() }
}

fn version_of(path: &Path) -> Option<String> {
    let mut cmd = std::process::Command::new(path);
    cmd.arg("--version").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().ok()?;
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < Duration::from_secs(5) => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                return None;
            }
        }
    }
    let out = child.wait_with_output().ok()?;
    let text = if out.stdout.is_empty() { out.stderr } else { out.stdout };
    String::from_utf8_lossy(&text).lines().map(str::trim).find(|l| !l.is_empty()).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_catalog_parses_and_is_sourced() {
        let c = bundled();
        assert!(c.servers.len() >= 18, "{} servers", c.servers.len());
        for s in &c.servers {
            assert!(!s.sources.is_empty() && s.sources.iter().all(|u| u.starts_with("https://")), "{} sources", s.id);
            assert!(!s.license.is_empty(), "{} license", s.id);
            assert!(!s.privacy.is_empty(), "{} privacy", s.id);
            if s.needs_api_key {
                assert!(s.env.iter().any(|e| e.secret), "{} needs a key but declares no secret env var", s.id);
            }
        }
        for g in &c.groups {
            assert!(c.servers.iter().any(|s| s.group == g.id), "group {} is empty", g.id);
        }
        assert!(!BUNDLED_JSON.contains('\u{2014}'), "no em dashes in data/tools.json");
    }

    #[test]
    fn cloud_servers_are_flagged() {
        let c = bundled();
        for id in ["brave-search", "tavily", "context7", "github"] {
            let s = c.servers.iter().find(|s| s.id == id).unwrap();
            assert_eq!(s.network, Network::Cloud, "{id}");
        }
        let fs = c.servers.iter().find(|s| s.id == "filesystem").unwrap();
        assert_eq!(fs.network, Network::Local);
        assert!(fs.takes_dirs());
    }

    #[test]
    fn npx_and_uvx_packages_are_pinned() {
        let c = bundled();
        assert!(!BUNDLED_JSON.contains("@latest"), "no unpinned @latest packages");
        let mut unpinned = c.clone();
        let fetch = unpinned.servers.iter_mut().find(|s| s.id == "fetch").unwrap();
        fetch.args[0] = "mcp-server-fetch".into();
        assert!(parse(&serde_json::to_string(&unpinned).unwrap()).is_err());
    }

    #[test]
    fn duplicate_ids_are_rejected() {
        let mut c = bundled();
        c.servers.push(c.servers[0].clone());
        assert!(parse(&serde_json::to_string(&c).unwrap()).is_err());
    }

    #[test]
    fn placeholders_expand() {
        let args: Vec<String> = ["-y", "pkg", "{dirs}"].iter().map(|s| s.to_string()).collect();
        let dirs = vec!["C:/a".to_string(), "D:/b c".to_string()];
        assert_eq!(expand_args(&args, &dirs, None).unwrap(), vec!["-y", "pkg", "C:/a", "D:/b c"]);
        assert!(expand_args(&args, &[], None).is_err());
        let git: Vec<String> = ["mcp-server-git", "--repository", "{dir}"].iter().map(|s| s.to_string()).collect();
        assert_eq!(expand_args(&git, &dirs, None).unwrap()[2], "C:/a");
        let f: Vec<String> = ["mcp-sqlite", "{file}"].iter().map(|s| s.to_string()).collect();
        assert_eq!(expand_args(&f, &[], Some("x.db")).unwrap(), vec!["mcp-sqlite", "x.db"]);
        assert!(expand_args(&f, &[], Some(" ")).is_err());
    }

    #[test]
    fn install_commands_are_user_scope() {
        let c = bundled();
        let by = |id: &str| c.servers.iter().find(|s| s.id == id).unwrap().clone();
        let fs = by("filesystem");
        assert_eq!(install_command(&fs).unwrap(), vec!["npm".to_string(), "cache".into(), "add".into(), format!("@modelcontextprotocol/server-filesystem@{}", fs.version.unwrap())]);
        let time = by("time");
        assert_eq!(install_command(&time).unwrap(), vec!["uv".to_string(), "tool".into(), "install".into(), format!("mcp-server-time@{}", time.version.unwrap())]);
        assert_eq!(install_command(&by("github")).unwrap(), vec!["docker", "pull", "ghcr.io/github/github-mcp-server"]);
        assert!(!install_command(&by("playwright")).unwrap()[3].ends_with("@latest"));
        for s in &c.servers {
            if let Some(cmd) = install_command(s) {
                assert!(!cmd.iter().any(|a| a == "-g" || a == "--global" || a == "sudo"), "{} installs globally", s.id);
            }
        }
    }

    #[test]
    fn command_lines_quote_spaces() {
        assert_eq!(command_line("npx", &["-y".into(), "C:/My Files".into()]), "npx -y \"C:/My Files\"");
    }
}

//! MLX-LM (`ml-explore/mlx-lm`) on Apple Silicon: how to install it per user, where it came
//! from, how to read its version and the latest one, and where `mlx_lm.server` keeps its
//! Hugging Face cache. Pure logic; [`probe`], [`read_shebang`] and [`ensure_hf_cache`] are the
//! only calls that touch the system.
//!
//! Facts used here, read on 2026-12-01 from the mlx-lm README, `mlx_lm/server.py` (0.32.2 and
//! main), PyPI (`https://pypi.org/pypi/mlx-lm/json`) and the Homebrew formula:
//! - mlx-lm 0.32.2 (2026-10-16) needs Python 3.11 or later; the `mlx` wheels for macOS are
//!   arm64 only. The macOS `/usr/bin/python3` (Command Line Tools) is 3.9, too old.
//! - `mlx_lm.__version__` exists (`from ._version import __version__`); the server has no
//!   `--version` flag, so the version is read with the Python of its own environment (the
//!   script's shebang line).
//! - Installs: `uv tool install` and `pipx install` (programs in `~/.local/bin`), Homebrew
//!   (`brew install mlx-lm`, formula at 0.32.2 with arm64 bottles) and `pip install --user`
//!   (scripts in `~/Library/Python/3.x/bin` for the python.org Python; Homebrew's Python refuses
//!   `--user` installs as an externally managed environment).
//! - `/v1/models` scans the Hugging Face cache with `scan_cache_dir()`. In 0.32.2 a missing cache
//!   folder made it send headers and then no body (fixed on main), so Anvil creates the cache
//!   folder before it starts the server.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::install::{InstallPlan, Os};
use super::EngineKind;

/// The port Anvil starts `mlx_lm.server` on. Its own default is 8080, which llamafile,
/// llama-swap, Strata and LocalAI also use (and llama-server did until October 2026), so a
/// second engine would fail with "Address already in use".
pub const DEFAULT_PORT: u16 = 8090;

/// The package on PyPI and in Homebrew.
pub const PACKAGE: &str = "mlx-lm";
/// Where the latest released version is read.
pub const PYPI_URL: &str = "https://pypi.org/pypi/mlx-lm/json";
pub const OFFICIAL_URL: &str = "https://github.com/ml-explore/mlx-lm";
/// Oldest Python mlx-lm installs on.
pub const MIN_PYTHON: (u32, u32) = (3, 11);
/// The Python `uv` is asked for (it downloads one when none is installed).
pub const UV_PYTHON: &str = "3.12";

/// A Python interpreter found on this Mac.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PythonFound {
    pub path: String,
    /// `3.12.7`.
    pub version: String,
}

/// What an MLX-LM install can use on this machine.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MlxEnv {
    pub os: Os,
    /// `None` when unknown (not a Mac, or the check failed).
    pub apple_silicon: Option<bool>,
    pub uv: Option<String>,
    pub pipx: Option<String>,
    pub brew: Option<String>,
    /// The newest Python found that is 3.11 or later, if any.
    pub python: Option<PythonFound>,
    /// Pythons found that are too old (shown in the notes).
    pub old_pythons: Vec<PythonFound>,
}

impl MlxEnv {
    /// What a plan assumes without looking: an Apple Silicon Mac with Homebrew. Used by the
    /// pure `install::install_plan`; the app probes with [`probe`].
    pub fn assumed(os: Os) -> MlxEnv {
        let mac = os == Os::Macos;
        MlxEnv { os, apple_silicon: mac.then_some(true), uv: None, pipx: None, brew: mac.then(|| "brew".to_string()), python: None, old_pythons: vec![] }
    }
}

/// `Python 3.12.7` (or `3.12.7`) -> (3, 12, 7).
pub fn parse_python_version(text: &str) -> Option<(u32, u32, u32)> {
    let t = text.trim();
    let t = t.strip_prefix("Python").unwrap_or(t).trim();
    let mut it = t.split(|c: char| !c.is_ascii_digit()).filter(|s| !s.is_empty()).map(|p| p.parse::<u32>().ok());
    let major = it.next()??;
    let minor = it.next()??;
    let patch = it.next().flatten().unwrap_or(0);
    Some((major, minor, patch))
}

/// Whether mlx-lm can be installed with this Python version.
pub fn python_ok(version: &str) -> bool {
    parse_python_version(version).is_some_and(|(a, b, _)| (a, b) >= MIN_PYTHON)
}

/// Pythons to try, newest first: Homebrew (Apple Silicon and Intel prefixes) and the python.org
/// framework builds. `/usr/bin/python3` is left out on purpose: it is 3.9, and on a Mac without
/// the Command Line Tools running it opens an install dialog.
pub fn python_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for minor in ["3.14", "3.13", "3.12", "3.11"] {
        for prefix in ["/opt/homebrew/bin", "/usr/local/bin"] {
            out.push(Path::new(prefix).join(format!("python{minor}")));
        }
        out.push(PathBuf::from(format!("/Library/Frameworks/Python.framework/Versions/{minor}/bin/python{minor}")));
    }
    out.push(PathBuf::from("/opt/homebrew/bin/python3"));
    out.push(PathBuf::from("/usr/local/bin/python3"));
    out
}

fn cmd_line(parts: &[&str]) -> Option<Vec<String>> {
    Some(parts.iter().map(|s| s.to_string()).collect())
}

/// The install plan for MLX-LM on this machine. Preference, all per user and without `sudo`:
/// 1. `uv tool install --python 3.12 mlx-lm` (uv fetches Python 3.12 itself when missing);
/// 2. `pipx install --python <python> mlx-lm` with a Python 3.11 or later;
/// 3. `brew install mlx-lm` (Homebrew's own formula);
/// 4. `<python> -m pip install --user mlx-lm` with a Python 3.11 or later;
/// 5. none of those: no command, and the uv installer as the command to run by hand.
///
/// Intel Macs, Windows and Linux get no command and a reason.
pub fn install_plan(env: &MlxEnv) -> InstallPlan {
    let mut notes = Vec::new();
    let base = |summary: String, command: Option<Vec<String>>, manual: Option<String>, notes: Vec<String>| InstallPlan {
        kind: EngineKind::MlxLm,
        summary,
        official_url: OFFICIAL_URL.into(),
        command,
        managed: false,
        release: None,
        manual,
        notes,
    };
    if env.os != Os::Macos {
        let os = match env.os {
            Os::Windows => "Windows",
            Os::Linux => "Linux",
            Os::Macos => "macOS",
        };
        return base(format!("MLX-LM serves models on Apple Silicon Macs (M1 or later). Anvil does not install it on {os}; use llama.cpp, Ollama or LM Studio here."), None, None, vec![]);
    }
    if env.apple_silicon == Some(false) {
        return base("MLX-LM needs an Apple Silicon Mac (M1 or later); this Mac has an Intel processor. Use llama.cpp, Ollama or LM Studio instead.".into(), None, None, vec![]);
    }
    notes.push(match &env.python {
        Some(p) => format!("Python {} at {}", p.version, p.path),
        None if env.old_pythons.is_empty() => "No Python 3.11 or later found".into(),
        None => format!("Python {} is too old (mlx-lm needs 3.11 or later)", env.old_pythons.iter().map(|p| p.version.as_str()).collect::<Vec<_>>().join(", ")),
    });
    for (name, found) in [("uv", &env.uv), ("pipx", &env.pipx), ("Homebrew", &env.brew)] {
        notes.push(match found {
            Some(p) => format!("{name}: {p}"),
            None => format!("{name}: not found"),
        });
    }
    if let Some(uv) = &env.uv {
        return base(
            format!("Install MLX-LM with uv in its own environment, for this user only (uv downloads Python {UV_PYTHON} if it is missing). mlx_lm.server lands in ~/.local/bin."),
            cmd_line(&[uv, "tool", "install", "--python", UV_PYTHON, PACKAGE]),
            None,
            notes,
        );
    }
    if let (Some(pipx), Some(py)) = (&env.pipx, &env.python) {
        return base(
            format!("Install MLX-LM with pipx in its own environment (Python {}), for this user only. mlx_lm.server lands in ~/.local/bin.", py.version),
            cmd_line(&[pipx, "install", "--python", &py.path, PACKAGE]),
            None,
            notes,
        );
    }
    if let Some(brew) = &env.brew {
        return base("Install MLX-LM with Homebrew's mlx-lm formula (Apple Silicon). It brings its own Python.".into(), cmd_line(&[brew, "install", PACKAGE]), None, notes);
    }
    if let Some(py) = &env.python {
        return base(
            format!("Install MLX-LM into your user site-packages with Python {} (pip --user, no sudo). Scripts land in ~/Library/Python/{}/bin.", py.version, short_version(&py.version)),
            cmd_line(&[&py.path, "-m", "pip", "install", "--user", PACKAGE]),
            None,
            notes,
        );
    }
    base(
        "MLX-LM needs Python 3.11 or later. Install uv (Astral's Python tool manager) with the command below in Terminal, then press Refresh and Install here: uv fetches the right Python itself.".into(),
        None,
        Some("curl -LsSf https://astral.sh/uv/install.sh | sh".into()),
        notes,
    )
}

fn short_version(v: &str) -> String {
    parse_python_version(v).map(|(a, b, _)| format!("{a}.{b}")).unwrap_or_else(|| v.to_string())
}

/// How MLX-LM was installed, judged by the Python its `mlx_lm.server` script runs with.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MlxOrigin {
    Uv,
    Pipx,
    Homebrew,
    /// `pip install` into a Python's user or system site-packages.
    Pip,
    Unknown,
}

/// The interpreter of a `#!` line (`#!/Users/me/.local/share/uv/tools/mlx-lm/bin/python`), or
/// `None`. A `#!/usr/bin/env python3` line gives `python3`.
pub fn shebang_python(first_line: &str) -> Option<String> {
    let rest = first_line.trim().strip_prefix("#!")?.trim();
    let mut parts = rest.split_whitespace();
    let first = parts.next()?;
    if first.ends_with("/env") {
        return parts.find(|p| !p.starts_with('-')).map(str::to_string);
    }
    Some(first.to_string())
}

/// Where an install came from, by its interpreter's path:
/// uv tools live in `.../uv/tools/mlx-lm/`, pipx in `.../pipx/venvs/mlx-lm/`, Homebrew in
/// `.../Cellar/mlx-lm/<version>/libexec/`; any other Python is a pip install.
pub fn origin(python: &str) -> MlxOrigin {
    let p = python.to_ascii_lowercase();
    if p.contains("/uv/tools/") {
        MlxOrigin::Uv
    } else if p.contains("/pipx/venvs/") {
        MlxOrigin::Pipx
    } else if p.contains("/cellar/mlx-lm/") || p.contains("/opt/mlx-lm/") {
        MlxOrigin::Homebrew
    } else if p.contains("python") {
        MlxOrigin::Pip
    } else {
        MlxOrigin::Unknown
    }
}

/// The command that updates an install, by where it came from. `python` is the interpreter of
/// the install (for pip). `None` when Anvil cannot tell or the tool is missing.
pub fn update_command(origin: MlxOrigin, env: &MlxEnv, python: &str) -> Option<Vec<String>> {
    match origin {
        MlxOrigin::Uv => env.uv.as_deref().and_then(|uv| cmd_line(&[uv, "tool", "upgrade", PACKAGE])),
        MlxOrigin::Pipx => env.pipx.as_deref().and_then(|p| cmd_line(&[p, "upgrade", PACKAGE])),
        MlxOrigin::Homebrew => env.brew.as_deref().and_then(|b| cmd_line(&[b, "upgrade", PACKAGE])),
        MlxOrigin::Pip => {
            let user = python.contains("/Library/Frameworks/") || python.contains("/opt/homebrew/") || python.contains("/usr/local/");
            if user {
                cmd_line(&[python, "-m", "pip", "install", "--user", "--upgrade", PACKAGE])
            } else {
                // A virtual environment of the user's: upgrade inside it.
                cmd_line(&[python, "-m", "pip", "install", "--upgrade", PACKAGE])
            }
        }
        MlxOrigin::Unknown => None,
    }
}

/// A version that may follow `mlx-lm==` on a command line: digits and dots only (`0.31.2`), so
/// nothing else can reach the installer's arguments.
pub fn check_version(v: &str) -> Result<(), String> {
    let ok = !v.is_empty() && v.len() <= 20 && v.split('.').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
    if ok { Ok(()) } else { Err(format!("'{v}' is not an mlx-lm version (expected something like 0.31.2)")) }
}

/// The command that installs a chosen mlx-lm version in place of the one installed, or
/// (`version` = `None`) goes back to the latest release and follows updates again.
/// - uv: `uv tool install --python 3.12 mlx-lm==X` replaces the tool and pins it (`uv tool
///   upgrade` then leaves it alone); `mlx-lm@latest` lifts the pin. Checked with uv 0.13.10 on
///   2026-12-04.
/// - pipx: `pipx install --force mlx-lm==X` (or `mlx-lm`).
/// - pip: `pip install [--user] mlx-lm==X` (or `--upgrade mlx-lm`); pip has no pin.
/// - Homebrew keeps one version of the formula, so `None`.
pub fn version_command(origin: MlxOrigin, env: &MlxEnv, python: &str, version: Option<&str>) -> Option<Vec<String>> {
    if let Some(v) = version {
        check_version(v).ok()?;
    }
    let spec = |sep: &str, latest: &str| match version {
        Some(v) => format!("{PACKAGE}{sep}{v}"),
        None => format!("{PACKAGE}{latest}"),
    };
    match origin {
        MlxOrigin::Uv => env.uv.as_deref().and_then(|uv| cmd_line(&[uv, "tool", "install", "--python", UV_PYTHON, &spec("==", "@latest")])),
        MlxOrigin::Pipx => env.pipx.as_deref().and_then(|p| cmd_line(&[p, "install", "--force", &spec("==", "")])),
        MlxOrigin::Homebrew | MlxOrigin::Unknown => None,
        MlxOrigin::Pip => {
            let user = python.contains("/Library/Frameworks/") || python.contains("/opt/homebrew/") || python.contains("/usr/local/");
            let mut v = vec![python, "-m", "pip", "install"];
            if user {
                v.push("--user");
            }
            if version.is_none() {
                v.push("--upgrade");
            }
            let pkg = spec("==", "");
            v.push(&pkg);
            cmd_line(&v)
        }
    }
}

/// The version uv pinned the tool to, from `uv tool list --show-version-specifiers`
/// (`mlx-lm v0.31.2 [required: ==0.31.2]`), or `None` when it follows updates.
pub fn parse_uv_pin(list: &str) -> Option<String> {
    let line = list.lines().find(|l| l.starts_with(&format!("{PACKAGE} v")))?;
    let req = line.split("[required: ==").nth(1)?.split(']').next()?.trim();
    check_version(req).ok().map(|_| req.to_string())
}

/// Released mlx-lm versions on PyPI (`releases` of the package JSON), newest first, at most 30:
/// plain versions only (no pre-releases) with at least one file that was not yanked.
pub fn parse_pypi_versions(body: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else { return Vec::new() };
    let Some(releases) = v["releases"].as_object() else { return Vec::new() };
    let mut out: Vec<(Vec<u64>, String)> = releases
        .iter()
        .filter(|(ver, files)| {
            check_version(ver).is_ok() && files.as_array().is_some_and(|f| f.iter().any(|x| !x["yanked"].as_bool().unwrap_or(false)))
        })
        .map(|(ver, _)| (ver.split('.').map(|p| p.parse().unwrap_or(0)).collect(), ver.clone()))
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.into_iter().take(30).map(|(_, v)| v).collect()
}

/// Arguments for the install's Python that print the installed version.
pub fn version_args() -> Vec<String> {
    vec!["-c".into(), "import mlx_lm; print(mlx_lm.__version__)".into()]
}

/// The version from [`version_args`]' output: the last line that looks like a version
/// (`0.32.2`). Warnings printed before it are skipped.
pub fn parse_version(output: &str) -> Option<String> {
    output
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty() && l.chars().next().is_some_and(|c| c.is_ascii_digit()) && l.contains('.') && !l.contains(' '))
        .map(str::to_string)
}

/// `info.version` of PyPI's JSON for the package.
pub fn parse_pypi_latest(body: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    v.pointer("/info/version").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(str::to_string)
}

/// The Hugging Face hub cache `mlx_lm.server` scans for `/v1/models`, from the environment as
/// `huggingface_hub` reads it: `HF_HUB_CACHE`, else `HF_HOME/hub`, else
/// `XDG_CACHE_HOME/huggingface/hub`, else `~/.cache/huggingface/hub`.
pub fn hf_cache_dir(get: impl Fn(&str) -> Option<String>, home: &Path) -> PathBuf {
    if let Some(c) = get("HF_HUB_CACHE").filter(|s| !s.is_empty()) {
        return PathBuf::from(c);
    }
    if let Some(h) = get("HF_HOME").filter(|s| !s.is_empty()) {
        return PathBuf::from(h).join("hub");
    }
    if let Some(x) = get("XDG_CACHE_HOME").filter(|s| !s.is_empty()) {
        return PathBuf::from(x).join("huggingface").join("hub");
    }
    home.join(".cache").join("huggingface").join("hub")
}

/// Create the Hugging Face cache folder when it is missing (see the module notes). The profile's
/// own environment wins over the process's.
pub fn ensure_hf_cache(profile_env: &std::collections::BTreeMap<String, String>) {
    let Some(home) = dirs::home_dir() else { return };
    let dir = hf_cache_dir(|k| profile_env.get(k).cloned().or_else(|| std::env::var(k).ok()), &home);
    let _ = std::fs::create_dir_all(dir);
}

/// The first line of a script (its `#!`), read without loading the whole file.
pub fn read_shebang(script: &Path) -> Option<String> {
    use std::io::Read;
    let mut f = std::fs::File::open(script).ok()?;
    let mut buf = [0u8; 512];
    let n = f.read(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf[..n]);
    text.lines().next().filter(|l| l.starts_with("#!")).map(str::to_string)
}

fn run_quiet(exe: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = std::process::Command::new(exe);
    cmd.args(args).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().ok()?;
    let mut s = String::from_utf8_lossy(&out.stdout).to_string();
    s.push_str(&String::from_utf8_lossy(&out.stderr));
    Some(s)
}

/// Look at this machine: Apple Silicon or not, and which of uv, pipx, Homebrew and a recent
/// Python exist. Runs `sysctl -n hw.optional.arm64` (1 on Apple Silicon, also under Rosetta)
/// and `<python> --version` for the Pythons that exist. Cheap; never installs anything.
pub fn probe() -> MlxEnv {
    let os = Os::current();
    if os != Os::Macos {
        return MlxEnv { os, apple_silicon: None, uv: None, pipx: None, brew: None, python: None, old_pythons: vec![] };
    }
    let apple_silicon = if cfg!(target_arch = "aarch64") {
        Some(true)
    } else {
        run_quiet(Path::new("/usr/sbin/sysctl"), &["-n", "hw.optional.arm64"]).map(|s| s.trim() == "1")
    };
    let find = |n: &str| super::install::which(n).map(|p| p.display().to_string());
    let mut python = None;
    let mut old = Vec::new();
    let mut seen = Vec::new();
    for c in python_candidates().into_iter().filter(|p| p.is_file()) {
        let real = std::fs::canonicalize(&c).unwrap_or_else(|_| c.clone());
        if seen.contains(&real) {
            continue;
        }
        seen.push(real);
        let Some(out) = run_quiet(&c, &["--version"]) else { continue };
        let Some((a, b, p)) = parse_python_version(&out) else { continue };
        let found = PythonFound { path: c.display().to_string(), version: format!("{a}.{b}.{p}") };
        if python_ok(&found.version) {
            if python.is_none() {
                python = Some(found);
            }
        } else {
            old.push(found);
        }
    }
    MlxEnv { os, apple_silicon, uv: find("uv"), pipx: find("pipx"), brew: find("brew"), python, old_pythons: old }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mac() -> MlxEnv {
        MlxEnv { os: Os::Macos, apple_silicon: Some(true), uv: None, pipx: None, brew: None, python: None, old_pythons: vec![] }
    }

    fn py(v: &str) -> PythonFound {
        PythonFound { path: format!("/opt/homebrew/bin/python{}", short_version(v)), version: v.into() }
    }

    #[test]
    fn python_versions() {
        assert_eq!(parse_python_version("Python 3.12.7\n"), Some((3, 12, 7)));
        assert_eq!(parse_python_version("3.11"), Some((3, 11, 0)));
        assert_eq!(parse_python_version("Python 3.13.0rc1"), Some((3, 13, 0)));
        assert_eq!(parse_python_version("nope"), None);
        assert!(python_ok("3.11.9"));
        assert!(python_ok("3.14.0"));
        assert!(!python_ok("3.9.6"), "the Command Line Tools Python");
        assert!(!python_ok("2.7"));
        assert!(python_candidates().iter().all(|p| p != Path::new("/usr/bin/python3")));
    }

    #[test]
    fn prefers_uv_then_pipx_then_homebrew_then_pip_user() {
        let mut e = mac();
        e.uv = Some("/Users/me/.local/bin/uv".into());
        e.pipx = Some("/opt/homebrew/bin/pipx".into());
        e.brew = Some("/opt/homebrew/bin/brew".into());
        e.python = Some(py("3.12.7"));
        let p = install_plan(&e);
        assert_eq!(p.command.unwrap(), vec!["/Users/me/.local/bin/uv", "tool", "install", "--python", "3.12", "mlx-lm"]);
        assert!(p.notes.iter().any(|n| n == "Python 3.12.7 at /opt/homebrew/bin/python3.12"));

        e.uv = None;
        assert_eq!(install_plan(&e).command.unwrap(), vec!["/opt/homebrew/bin/pipx", "install", "--python", "/opt/homebrew/bin/python3.12", "mlx-lm"]);

        e.pipx = None;
        assert_eq!(install_plan(&e).command.unwrap(), vec!["/opt/homebrew/bin/brew", "install", "mlx-lm"]);

        e.brew = None;
        let p = install_plan(&e);
        assert_eq!(p.command.unwrap(), vec!["/opt/homebrew/bin/python3.12", "-m", "pip", "install", "--user", "mlx-lm"]);
        assert!(p.summary.contains("~/Library/Python/3.12/bin"));
    }

    #[test]
    fn pipx_needs_a_recent_python() {
        let mut e = mac();
        e.pipx = Some("/opt/homebrew/bin/pipx".into());
        e.old_pythons = vec![py("3.9.6")];
        let p = install_plan(&e);
        assert!(p.command.is_none());
        assert_eq!(p.manual.as_deref(), Some("curl -LsSf https://astral.sh/uv/install.sh | sh"));
        assert!(p.notes.iter().any(|n| n.contains("3.9.6 is too old")));
    }

    #[test]
    fn nothing_found_says_how_to_get_uv() {
        let p = install_plan(&mac());
        assert!(p.command.is_none());
        assert!(p.manual.unwrap().contains("astral.sh/uv"));
        assert!(p.notes.contains(&"uv: not found".to_string()));
        assert!(p.notes.contains(&"No Python 3.11 or later found".to_string()));
    }

    #[test]
    fn intel_macs_and_other_systems_get_a_reason_and_no_command() {
        let mut e = mac();
        e.apple_silicon = Some(false);
        e.uv = Some("uv".into());
        let p = install_plan(&e);
        assert!(p.command.is_none() && p.manual.is_none());
        assert!(p.summary.contains("Intel"));
        for os in [Os::Windows, Os::Linux] {
            let p = install_plan(&MlxEnv::assumed(os));
            assert!(p.command.is_none());
            assert!(p.summary.contains("Apple Silicon"));
        }
        assert_eq!(install_plan(&MlxEnv::assumed(Os::Macos)).command.unwrap(), vec!["brew", "install", "mlx-lm"]);
    }

    #[test]
    fn origins_and_update_commands() {
        let uv_py = "/Users/me/.local/share/uv/tools/mlx-lm/bin/python";
        assert_eq!(shebang_python(&format!("#!{uv_py}")).as_deref(), Some(uv_py));
        assert_eq!(shebang_python("#!/usr/bin/env python3").as_deref(), Some("python3"));
        assert_eq!(shebang_python("#!/usr/bin/env -S python3 -u").as_deref(), Some("python3"));
        assert_eq!(shebang_python("import sys"), None);

        assert_eq!(origin(uv_py), MlxOrigin::Uv);
        assert_eq!(origin("/Users/me/.local/pipx/venvs/mlx-lm/bin/python"), MlxOrigin::Pipx);
        assert_eq!(origin("/opt/homebrew/Cellar/mlx-lm/0.32.2/libexec/bin/python"), MlxOrigin::Homebrew);
        assert_eq!(origin("/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12"), MlxOrigin::Pip);
        assert_eq!(origin("/bin/sh"), MlxOrigin::Unknown);

        let mut e = mac();
        e.uv = Some("/u/uv".into());
        e.brew = Some("/opt/homebrew/bin/brew".into());
        assert_eq!(update_command(MlxOrigin::Uv, &e, uv_py).unwrap(), vec!["/u/uv", "tool", "upgrade", "mlx-lm"]);
        assert_eq!(update_command(MlxOrigin::Homebrew, &e, "").unwrap(), vec!["/opt/homebrew/bin/brew", "upgrade", "mlx-lm"]);
        assert_eq!(update_command(MlxOrigin::Pipx, &e, ""), None, "pipx is not installed");
        let fw = "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12";
        assert_eq!(update_command(MlxOrigin::Pip, &e, fw).unwrap(), vec![fw, "-m", "pip", "install", "--user", "--upgrade", "mlx-lm"]);
        assert_eq!(update_command(MlxOrigin::Pip, &e, "/Users/me/venv/bin/python").unwrap(), vec!["/Users/me/venv/bin/python", "-m", "pip", "install", "--upgrade", "mlx-lm"]);
        assert_eq!(update_command(MlxOrigin::Unknown, &e, ""), None);
    }

    #[test]
    fn installs_a_chosen_version_and_lifts_the_pin() {
        let mut e = mac();
        e.uv = Some("/u/uv".into());
        e.pipx = Some("/u/pipx".into());
        let uv_py = "/Users/me/.local/share/uv/tools/mlx-lm/bin/python";
        assert_eq!(version_command(MlxOrigin::Uv, &e, uv_py, Some("0.31.2")).unwrap(), vec!["/u/uv", "tool", "install", "--python", "3.12", "mlx-lm==0.31.2"]);
        assert_eq!(version_command(MlxOrigin::Uv, &e, uv_py, None).unwrap(), vec!["/u/uv", "tool", "install", "--python", "3.12", "mlx-lm@latest"]);
        assert_eq!(version_command(MlxOrigin::Pipx, &e, "", Some("0.31.2")).unwrap(), vec!["/u/pipx", "install", "--force", "mlx-lm==0.31.2"]);
        let fw = "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12";
        assert_eq!(version_command(MlxOrigin::Pip, &e, fw, Some("0.31.2")).unwrap(), vec![fw, "-m", "pip", "install", "--user", "mlx-lm==0.31.2"]);
        assert_eq!(version_command(MlxOrigin::Pip, &e, "/v/bin/python", None).unwrap(), vec!["/v/bin/python", "-m", "pip", "install", "--upgrade", "mlx-lm"]);
        assert_eq!(version_command(MlxOrigin::Homebrew, &e, "", Some("0.31.2")), None, "Homebrew keeps one version");
        for bad in ["", "0.31.2; rm", "latest", "0.31.2rc1", "1..2", "--pre"] {
            assert_eq!(version_command(MlxOrigin::Uv, &e, uv_py, Some(bad)), None, "{bad}");
        }
    }

    #[test]
    fn reads_the_uv_pin_and_pypi_versions() {
        // `uv tool list --show-version-specifiers` from uv 0.13.10.
        let pinned = "llmbench-local v0.2.0 [required: file:///x]\n- llmbench\nmlx-lm v0.31.2 [required: ==0.31.2]\n- mlx_lm\n";
        assert_eq!(parse_uv_pin(pinned).as_deref(), Some("0.31.2"));
        assert_eq!(parse_uv_pin("mlx-lm v0.32.2\n- mlx_lm\n"), None);
        assert_eq!(parse_uv_pin("mlx-lm v0.32.2 [required: >=0.30]\n"), None);
        assert_eq!(parse_uv_pin(""), None);
        let f = |yanked: bool| serde_json::json!([{"filename": "x.whl", "yanked": yanked}]);
        let body = serde_json::json!({"info": {"version": "0.32.2"}, "releases": {
            "0.9.0": f(false), "0.32.2": f(false), "0.31.0": f(false), "0.32.0rc1": f(false), "0.31.1": f(true), "0.30.0": []
        }})
        .to_string();
        assert_eq!(parse_pypi_versions(&body), vec!["0.32.2", "0.31.0", "0.9.0"]);
        assert!(parse_pypi_versions("not json").is_empty());
    }

    #[test]
    fn versions_from_python_and_pypi() {
        assert_eq!(parse_version("0.32.2\n").as_deref(), Some("0.32.2"));
        assert_eq!(parse_version("/x/warnings.py:1: UserWarning: something\n  warn()\n0.31.3\n").as_deref(), Some("0.31.3"));
        assert_eq!(parse_version("Traceback (most recent call last):\nModuleNotFoundError: No module named 'mlx_lm'\n"), None);
        assert_eq!(version_args()[1], "import mlx_lm; print(mlx_lm.__version__)");
        let pypi = include_str!("../../tests/fixtures/mlx/pypi_mlx_lm.json");
        assert_eq!(parse_pypi_latest(pypi).as_deref(), Some("0.32.2"));
        assert_eq!(parse_pypi_latest("{}"), None);
        assert_eq!(super::super::versions::compare(Some("0.31.3"), Some("0.32.2"), true), super::super::versions::UpdateState::UpdateAvailable);
    }

    #[test]
    fn hugging_face_cache_follows_the_environment() {
        let home = Path::new("/Users/me");
        let none = |_: &str| None;
        assert_eq!(hf_cache_dir(none, home), home.join(".cache").join("huggingface").join("hub"));
        let hub = |k: &str| (k == "HF_HUB_CACHE").then(|| "/c/hub".to_string());
        assert_eq!(hf_cache_dir(hub, home), PathBuf::from("/c/hub"));
        let hfhome = |k: &str| (k == "HF_HOME").then(|| "/h".to_string());
        assert_eq!(hf_cache_dir(hfhome, home), PathBuf::from("/h").join("hub"));
        let xdg = |k: &str| (k == "XDG_CACHE_HOME").then(|| "/x".to_string());
        assert_eq!(hf_cache_dir(xdg, home), PathBuf::from("/x").join("huggingface").join("hub"));
    }

    #[test]
    fn reads_only_the_first_line_of_a_script() {
        let tmp = tempfile::tempdir().unwrap();
        let s = tmp.path().join("mlx_lm.server");
        std::fs::write(&s, "#!/Users/me/.local/share/uv/tools/mlx-lm/bin/python\nimport sys\n").unwrap();
        assert_eq!(read_shebang(&s).as_deref(), Some("#!/Users/me/.local/share/uv/tools/mlx-lm/bin/python"));
        std::fs::write(&s, [0x7f, b'E', b'L', b'F']).unwrap();
        assert_eq!(read_shebang(&s), None);
        assert_eq!(read_shebang(&tmp.path().join("missing")), None);
    }
}

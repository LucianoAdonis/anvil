//! Where engines are installed, and how to install them.
//!
//! Anvil never bundles an engine. llama.cpp is installed by downloading the official release
//! zip into the Anvil engines folder; the others go through their own official installers,
//! which the app shows (command and URL) before running anything.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::EngineKind;
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Installation {
    pub kind: EngineKind,
    pub installed: bool,
    /// The engine's main executable or CLI, when found.
    pub path: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct InstallPlan {
    pub kind: EngineKind,
    pub summary: String,
    /// Official page the user can open to check or install by hand.
    pub official_url: String,
    /// Command Anvil runs when the user clicks Install (shown first). `None` means "open the page".
    pub command: Option<Vec<String>>,
    /// True when Anvil can do it end to end (download + extract), without an external installer.
    pub managed: bool,
    /// GitHub repo Anvil downloads the engine's release file from (`release_install`), for
    /// KoboldCpp, llamafile and llama-swap. Those install through `engine_install_release`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release: Option<String>,
    /// A command the user runs themselves; Anvil never runs it (Linux-only servers, git checkouts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manual: Option<String>,
    /// What Anvil checked before choosing the command (MLX-LM: which Python, uv, pipx or
    /// Homebrew it found), shown on the card so a failed install is easy to explain.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

fn v(items: &[&str]) -> Option<Vec<String>> {
    Some(items.iter().map(|s| s.to_string()).collect())
}

/// Flags every winget command Anvil runs ends with. Anvil runs winget without a console, so a
/// package or source agreement prompt cannot be answered and winget fails with 0x8a150042
/// ("Error reading input in prompt"; seen with nomic.gpt4all on 2026-11-30). The command, with
/// these flags, is shown before the user clicks Install.
pub const WINGET_NONINTERACTIVE: [&str; 3] = ["--accept-source-agreements", "--accept-package-agreements", "--disable-interactivity"];

/// `winget install --id <id> -e <extra...>` plus [`WINGET_NONINTERACTIVE`].
fn winget(id: &str, extra: &[&str]) -> Option<Vec<String>> {
    let mut c: Vec<String> = ["winget", "install", "--id", id, "-e"].iter().map(|s| s.to_string()).collect();
    c.extend(extra.iter().chain(WINGET_NONINTERACTIVE.iter()).map(|s| s.to_string()));
    Some(c)
}

fn plan(kind: EngineKind, summary: &str, url: &str, command: Option<Vec<String>>, manual: Option<&str>) -> InstallPlan {
    InstallPlan { kind, summary: summary.into(), official_url: url.into(), command, managed: false, release: None, manual: manual.map(str::to_string), notes: vec![] }
}

fn release_plan(kind: EngineKind, summary: &str, url: &str) -> InstallPlan {
    let repo = super::release_install::release_source(kind).map(|s| s.repo.to_string());
    InstallPlan { kind, summary: summary.into(), official_url: url.into(), command: None, managed: true, release: repo, manual: None, notes: vec![] }
}

/// Install plans for the engines added after the first four. Sources (2026-11-30): winget
/// manifests in microsoft/winget-pkgs (`Jan.Jan` with scope user, `nomic.gpt4all`,
/// `AMD.LemonadeServer`), Homebrew (`mlx-lm` and `localai` formulae; `jan`, `gpt4all`,
/// `lemonade-server` and `mstystudio` casks), and each project's install docs.
fn more_plans(kind: EngineKind, os: Os) -> InstallPlan {
    use EngineKind::*;
    match kind {
        KoboldCpp => release_plan(kind, "Download KoboldCpp's single executable from its latest GitHub release into the Anvil engines folder (the CUDA build for NVIDIA, otherwise the Vulkan/CPU build).", "https://github.com/LostRuins/koboldcpp/releases/latest"),
        Llamafile => release_plan(kind, "Download the llamafile executable from its latest GitHub release into the Anvil engines folder. Models stay separate GGUF files, so the 4 GB limit on Windows executables does not apply.", "https://github.com/mozilla-ai/llamafile/releases/latest"),
        LlamaSwap => release_plan(kind, "Download llama-swap from its latest GitHub release into the Anvil engines folder, checked against the release's SHA-256 sums. It needs a YAML config naming the llama-server commands to run.", "https://github.com/mostlygeek/llama-swap/releases/latest"),
        // Without looking at this Mac (pure): the plan for an Apple Silicon Mac with Homebrew.
        // The app shows `install_plan_here`, which checks for uv, pipx, Homebrew and Python first.
        MlxLm => super::mlx::install_plan(&super::mlx::MlxEnv::assumed(os)),
        Vllm => plan(kind, "vLLM needs Linux with an NVIDIA (CUDA) or AMD (ROCm) GPU. On Windows it runs inside WSL2, as vLLM's docs say; on macOS it is CPU only and built from source. Anvil does not install it: run the command in a Linux or WSL2 Python environment, start it with `vllm serve <model>`, and Anvil finds it on port 8000.", "https://docs.vllm.ai/en/latest/getting_started/installation/gpu.html", None, Some("uv pip install vllm --torch-backend=auto")),
        Sglang => plan(kind, "SGLang documents Linux with NVIDIA GPUs (CUDA 13) and AMD on Linux. It says nothing about Windows; WSL2 is the likely route there, but SGLang does not document it. Anvil does not install it: run the command in a Linux Python environment, start it with `sglang serve <model>`, and Anvil finds it on port 30000.", "https://docs.sglang.ai/get_started/install.html", None, Some("uv pip install --prerelease=allow sglang")),
        TabbyApi => plan(kind, "TabbyAPI is a git checkout whose start script sets up its own Python environment (NVIDIA on Windows and Linux, AMD ROCm on Linux). Clone it, run the start script, and give Anvil the api_key from its api_tokens.yml.", "https://github.com/theroyallab/tabbyAPI", None, Some(if os == Os::Windows { "git clone https://github.com/theroyallab/tabbyAPI && cd tabbyAPI && start.bat" } else { "git clone https://github.com/theroyallab/tabbyAPI && cd tabbyAPI && ./start.sh" })),
        TextGen => plan(kind, "Download a portable build (no install) from the releases page, or use the one-click installer. Start it with --api so Anvil finds it on port 5000.", "https://github.com/oobabooga/textgen/releases/latest", None, Some("python server.py --api")),
        Jan => plan(kind, "Install Jan, then switch on its Local API Server (Settings, Local API Server, Start Server); Anvil finds it on port 1337.", "https://jan.ai/download", match os {
            Os::Windows => winget("Jan.Jan", &["--scope", "user"]),
            Os::Macos => v(&["brew", "install", "--cask", "jan"]),
            Os::Linux => None,
        }, None),
        // The official Windows and Linux installers are scripts fetched and run in one step, with
        // no checksum Anvil could check first, so Anvil shows the command and the user runs it.
        LocalAi => plan(kind, "Install LocalAI with its official script (per user on Windows, into %LOCALAPPDATA%\\LocalAI). Anvil does not run downloaded scripts it cannot check: read the script at the link first if you like, then run the command yourself. Start it with `local-ai run --address 127.0.0.1:8080` (plain `local-ai run` listens on every network interface); Anvil finds it on port 8080. On Windows its gallery's llama-cpp backend had no Windows build on 2026-11-30; `local-ai backends install localai@windows-llama-cpp-development` worked.", "https://localai.io/installation/", match os {
            Os::Macos => v(&["brew", "install", "localai"]),
            _ => None,
        }, match os {
            Os::Windows => Some("irm https://localai.io/install.ps1 | iex"),
            Os::Linux => Some("curl -sSL https://localai.io/install.sh | sh"),
            Os::Macos => None,
        }),
        Gpt4All => plan(kind, "Install GPT4All, then switch on Settings, Application, Advanced, Enable Local API Server; Anvil finds it on port 4891. Its last release was 3.10.0 in February 2025.", "https://www.nomic.ai/gpt4all", match os {
            Os::Windows => winget("nomic.gpt4all", &[]),
            Os::Macos => v(&["brew", "install", "--cask", "gpt4all"]),
            Os::Linux => None,
        }, None),
        Msty => plan(kind, "Install Msty Studio from its site. Its Local AI service speaks Ollama's API on port 11964 (check the port it shows). The winget package CloudStack.Msty is the discontinued 1.x app.", "https://msty.ai", match os {
            Os::Macos => v(&["brew", "install", "--cask", "mstystudio"]),
            _ => None,
        }, None),
        Lemonade => plan(kind, "Install Lemonade Server with its official installer; it starts with the system and Anvil finds it on port 13305.", "https://lemonade-server.ai", match os {
            Os::Windows => winget("AMD.LemonadeServer", &[]),
            Os::Macos => v(&["brew", "install", "--cask", "lemonade-server"]),
            Os::Linux => None,
        }, if os == Os::Linux { Some("sudo snap install lemonade-server") } else { None }),
        // The steps that worked on Windows 11 with Basalt 0.9.0 (2026-12-19). The zip unpacks to
        // a `basalt-vX.Y.Z-windows-x64` folder. Without a CUDA 13 toolkit, `basalt doctor` stops on
        // cublasLt64_13.dll; NVIDIA's `nvidia-cublas` wheel (no admin) puts it in
        // `nvidia\cu13\bin\x86_64`, which then goes on PATH.
        Basalt => plan(kind, "Basalt runs only on NVIDIA Blackwell GPUs (RTX 50 series, DGX Spark) on Windows or Linux, with an R580 or newer driver. Anvil does not install it yet: unpack the archive from its latest release, run `uv sync` and `bin/basalt doctor` in its folder, download a .basalt pack, and start `bin/basalt serve --config basalt_config.json`; Anvil finds it on port 8080. If doctor says cuBLAS 13 did not load and there is no CUDA 13 toolkit, `uv pip install nvidia-cublas` into a separate venv works without admin rights: put its `nvidia/cu13/bin/x86_64` folder on PATH before starting Basalt.", "https://github.com/jesdga95/basalt/releases/latest", None, Some(if os == Os::Windows { "uv sync; .\\bin\\basalt.exe doctor; .\\bin\\basalt.exe serve --config basalt_config.json" } else { "uv sync && bin/basalt doctor && bin/basalt serve --config basalt_config.json" })),
        // Its installers are a download page and a script fetched and run in one step, so Anvil shows
        // the command and the user runs it (see LocalAI).
        Magnitude => plan(kind, "Install the desktop app from its download page, or only the command-line server with the command shown (per user, no admin). Anvil does not run downloaded scripts it cannot check. Open the app, or run `magnitude serve`, and Anvil finds it on port 10100. It can use the GGUF files you already have: add their folder in Magnitude under Settings, Storage, Model locations.", "https://magnitude.dev/download", None, Some(if os == Os::Windows { "irm https://magnitude.dev/install.ps1 | iex" } else { "curl -fsSL https://magnitude.dev/install.sh | sh" })),
        _ => plan(kind, "Any OpenAI-compatible server can be added by URL in Settings.", "https://platform.openai.com/docs/api-reference/chat", None, None),
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Os {
    Windows,
    Macos,
    Linux,
}

impl Os {
    pub fn current() -> Os {
        if cfg!(target_os = "windows") {
            Os::Windows
        } else if cfg!(target_os = "macos") {
            Os::Macos
        } else {
            Os::Linux
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GpuVendor {
    Nvidia,
    Amd,
    Intel,
    Apple,
    None,
}

/// The plan for this machine: like [`install_plan`] with the current OS, except that MLX-LM on a
/// Mac first looks for uv, pipx, Homebrew and a recent Python (`mlx::probe`) and picks the
/// command from what it finds.
pub fn install_plan_here(kind: EngineKind) -> InstallPlan {
    if kind == EngineKind::MlxLm && Os::current() == Os::Macos {
        return super::mlx::install_plan(&super::mlx::probe());
    }
    install_plan(kind, Os::current())
}

pub fn install_plan(kind: EngineKind, os: Os) -> InstallPlan {
    match kind {
        EngineKind::LlamaCpp => InstallPlan {
            kind,
            summary: "Download the official llama.cpp release build for this GPU into the Anvil engines folder.".into(),
            official_url: "https://github.com/ggml-org/llama.cpp/releases/latest".into(),
            command: None,
            managed: true,
            release: None,
            manual: None,
            notes: vec![],
        },
        EngineKind::Ollama => InstallPlan {
            kind,
            summary: "Install Ollama with its official installer.".into(),
            official_url: "https://ollama.com/download".into(),
            command: match os {
                Os::Windows => winget("Ollama.Ollama", &[]),
                Os::Macos => Some(vec!["brew".into(), "install".into(), "--cask".into(), "ollama".into()]),
                Os::Linux => None,
            },
            managed: false,
            release: None,
            manual: None,
            notes: vec![],
        },
        EngineKind::LmStudio => InstallPlan {
            kind,
            summary: "Install LM Studio (desktop app, includes the lms CLI and the llmster headless server).".into(),
            official_url: "https://lmstudio.ai/download".into(),
            command: match os {
                Os::Windows => winget("ElementLabs.LMStudio", &[]),
                Os::Macos => Some(vec!["brew".into(), "install".into(), "--cask".into(), "lm-studio".into()]),
                Os::Linux => None,
            },
            managed: false,
            release: None,
            manual: None,
            notes: vec![],
        },
        EngineKind::Strata => InstallPlan {
            kind,
            summary: "Run Strata's official installer script from its latest release (checked against the release's SHA-256 sums).".into(),
            official_url: "https://github.com/Niko1221/Strata/releases/latest".into(),
            command: Some(match os {
                Os::Windows => vec!["powershell".into(), "-NoProfile".into(), "-ExecutionPolicy".into(), "Bypass".into(), "-File".into(), "install.ps1".into()],
                _ => vec!["bash".into(), "install.sh".into()],
            }),
            managed: true,
            release: None,
            manual: None,
            notes: vec![],
        },
        EngineKind::OpenAiCompatible => InstallPlan {
            kind,
            summary: "Any OpenAI-compatible server can be added by URL in Settings.".into(),
            official_url: "https://platform.openai.com/docs/api-reference/chat".into(),
            command: None,
            managed: false,
            release: None,
            manual: None,
            notes: vec![],
        },
        other => more_plans(other, os),
    }
}

fn exe(name: &str) -> String {
    if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }
}

/// Executable file names to try: on Windows, `.exe` and the `.cmd`/`.bat` shims some installers
/// use (Strata installs `strata.cmd`).
fn candidates(dir: &Path, name: &str) -> Vec<PathBuf> {
    if cfg!(windows) {
        ["exe", "cmd", "bat"].iter().map(|ext| dir.join(format!("{name}.{ext}"))).collect()
    } else {
        vec![dir.join(name)]
    }
}

/// Folders where engines and package managers install, which a desktop app often does not have on
/// `PATH`. On macOS an app opened from Finder or the Dock gets only `/usr/bin:/bin:/usr/sbin:/sbin`,
/// so Homebrew (`brew`, `ollama`, `llama-server`), LM Studio's `lms` and Strata's `strata` would be
/// invisible to it.
pub fn extra_bin_dirs(os: Os, home: &Path) -> Vec<PathBuf> {
    match os {
        Os::Macos => vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/opt/homebrew/sbin"),
            PathBuf::from("/usr/local/bin"),
            home.join(".lmstudio").join("bin"),
            home.join(".strata").join("bin"),
            // uv (its installer and `uv tool install`) and pipx put programs here; MLX-LM's
            // `mlx_lm.server` too when Anvil installs it with uv or pipx.
            home.join(".local").join("bin"),
            // `pip install --user` with the python.org Python (3.11 and later).
            home.join("Library").join("Python").join("3.11").join("bin"),
            home.join("Library").join("Python").join("3.12").join("bin"),
            home.join("Library").join("Python").join("3.13").join("bin"),
            home.join("Library").join("Python").join("3.14").join("bin"),
        ],
        Os::Linux => vec![PathBuf::from("/usr/local/bin"), home.join(".local").join("bin"), home.join(".lmstudio").join("bin")],
        Os::Windows => vec![],
    }
}

/// `current` with every folder of `extra` that is missing appended, or `None` when nothing is
/// missing (or the result cannot be joined).
pub fn path_with(current: Option<&OsStr>, extra: &[PathBuf]) -> Option<OsString> {
    let mut dirs: Vec<PathBuf> = current.map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
    let before = dirs.len();
    for d in extra {
        if !dirs.contains(d) {
            dirs.push(d.clone());
        }
    }
    if dirs.len() == before {
        return None;
    }
    std::env::join_paths(dirs).ok()
}

/// The `PATH` a desktop app should run with on this OS (see [`extra_bin_dirs`]), or `None` when the
/// current one already has everything. The app sets it once at startup, so installers it runs
/// (`brew`, `bash install.sh`) and engines it starts find their tools too.
pub fn augmented_path() -> Option<OsString> {
    let home = dirs::home_dir()?;
    path_with(std::env::var_os("PATH").as_deref(), &extra_bin_dirs(Os::current(), &home))
}

/// A program on `PATH` or in the usual per-user bin folders (`.exe`, `.cmd` and friends on Windows).
pub fn which(name: &str) -> Option<PathBuf> {
    let home = dirs::home_dir().unwrap_or_default();
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain(extra_bin_dirs(Os::current(), &home))
        .flat_map(|d| candidates(&d, name))
        .find(|p| p.is_file())
}

/// Known install locations per engine, checked after `PATH`.
fn known_locations(kind: EngineKind, engines_dir: &Path) -> Vec<PathBuf> {
    let home = dirs::home_dir().unwrap_or_default();
    let local = dirs::data_local_dir().unwrap_or_default();
    match kind {
        EngineKind::Strata => [
            super::kept::strata_terminal_dir().unwrap_or_else(|| local.join("Strata").join("terminal")).join("current").join("bin"),
            home.join(".strata").join("bin"),
        ]
        .iter()
        .flat_map(|d| candidates(d, "strata"))
        .collect(),
        EngineKind::LmStudio => vec![home.join(".lmstudio").join("bin").join(exe("lms"))],
        EngineKind::Ollama => vec![
            local.join("Programs").join("Ollama").join(exe("ollama")),
            PathBuf::from("/usr/local/bin/ollama"),
            PathBuf::from("/Applications/Ollama.app/Contents/Resources/ollama"),
        ],
        EngineKind::LlamaCpp => vec![engines_dir.join("llamacpp").join("current").join(exe("llama-server"))],
        EngineKind::OpenAiCompatible => vec![],
        EngineKind::KoboldCpp | EngineKind::Llamafile | EngineKind::LlamaSwap => {
            super::release_install::installed_path(engines_dir, kind, Os::current()).into_iter().collect()
        }
        // Jan installs its CLI to ~/.local/bin/jan or /usr/local/bin/jan (docs, desktop/cli.mdx).
        // On Windows the winget (user scope) install is %LOCALAPPDATA%\Programs\Jan\Jan-Desktop.exe
        // with no CLI next to it (Jan 0.8.8, installed 2026-11-30).
        EngineKind::Jan => vec![
            home.join(".local").join("bin").join("jan"),
            PathBuf::from("/usr/local/bin/jan"),
            local.join("Programs").join("Jan").join("Jan-Desktop.exe"),
            local.join("Programs").join("Jan").join("Jan.exe"),
        ],
        // LocalAI's install.ps1 puts the binary in %LOCALAPPDATA%\LocalAI\bin.
        EngineKind::LocalAi => vec![local.join("LocalAI").join("bin").join(exe("local-ai"))],
        EngineKind::Gpt4All
        | EngineKind::MlxLm
        | EngineKind::Vllm
        | EngineKind::Sglang
        | EngineKind::TabbyApi
        | EngineKind::TextGen
        | EngineKind::Msty
        | EngineKind::Lemonade
        // Basalt is an unpacked release archive wherever the user put it; Anvil only connects to it.
        | EngineKind::Basalt
        | EngineKind::MistralRs
        | EngineKind::DockerModelRunner => vec![],
        // The CLI-only installer; the desktop app puts `magnitude` on PATH.
        EngineKind::Magnitude => vec![home.join(".magnitude").join("bin").join("magnitude"), local.join("Programs").join("Magnitude CLI").join("magnitude.exe")],
    }
}

fn cli_name(kind: EngineKind) -> Option<&'static str> {
    match kind {
        EngineKind::Strata => Some("strata"),
        EngineKind::LmStudio => Some("lms"),
        EngineKind::Ollama => Some("ollama"),
        EngineKind::LlamaCpp => Some("llama-server"),
        EngineKind::OpenAiCompatible => None,
        EngineKind::KoboldCpp => Some("koboldcpp"),
        EngineKind::Llamafile => Some("llamafile"),
        EngineKind::LlamaSwap => Some("llama-swap"),
        EngineKind::MlxLm => Some("mlx_lm.server"),
        EngineKind::Vllm => Some("vllm"),
        EngineKind::Sglang => Some("sglang"),
        EngineKind::Jan => Some("jan"),
        EngineKind::LocalAi => Some("local-ai"),
        EngineKind::Lemonade => Some("lemonade"),
        EngineKind::Basalt => Some("basalt"),
        EngineKind::MistralRs => Some("mistralrs"),
        EngineKind::DockerModelRunner => Some("docker"),
        EngineKind::Magnitude => Some("magnitude"),
        EngineKind::TabbyApi | EngineKind::TextGen | EngineKind::Gpt4All | EngineKind::Msty => None,
    }
}

/// `found` (from `PATH`) as the engine's own install location when it is a link to one: LM Studio
/// links `~/.local/bin/lms` to `~/.lmstudio/bin/lms`, and the real folder is the one to show. Other
/// links (Homebrew's `bin/llama-server` into a versioned Cellar folder) stay as they are, since
/// the link survives upgrades and the target does not.
pub fn canonical_known(found: PathBuf, known: &[PathBuf]) -> PathBuf {
    let Ok(target) = std::fs::canonicalize(&found) else { return found };
    known
        .iter()
        .find(|k| std::fs::canonicalize(k).map(|c| c == target).unwrap_or(false))
        .cloned()
        .unwrap_or(found)
}

/// Look for an engine's executable on `PATH` and in its usual folders.
pub fn find_installation(kind: EngineKind, engines_dir: &Path) -> Installation {
    // The llama.cpp build picked in Anvil wins over one on PATH (side-by-side builds, #9).
    if kind == EngineKind::LlamaCpp {
        if let Some(p) = super::builds::active_server(engines_dir, &super::builds::build_folders()) {
            return Installation { kind, installed: true, path: Some(p.display().to_string()) };
        }
    }
    // So does the version picked for the engines that keep several.
    let found = super::kept::chosen(engines_dir, kind, Os::current())
        .or_else(|| default_path(kind, engines_dir))
        .or_else(|| super::kept::newest(engines_dir, kind, Os::current()))
        .or_else(|| (kind == EngineKind::LlamaCpp).then(|| super::builds::newest_server(engines_dir, &super::builds::build_folders())).flatten());
    Installation { kind, installed: found.is_some(), path: found.map(|p| p.display().to_string()) }
}

/// The copy that starts when no version is picked: on `PATH`, else in the engine's usual folder.
pub fn default_path(kind: EngineKind, engines_dir: &Path) -> Option<PathBuf> {
    let known = known_locations(kind, engines_dir);
    cli_name(kind).and_then(which).map(|p| canonical_known(p, &known)).or_else(|| known.into_iter().find(|p| p.is_file()))
}

/// Where versions of `kind` live outside Anvil's own folder, on this machine.
pub fn versions_elsewhere(kind: EngineKind, engines_dir: &Path) -> super::kept::Elsewhere {
    super::kept::Elsewhere {
        system: default_path(kind, engines_dir),
        own: (kind == EngineKind::Strata).then(super::kept::strata_terminal_dir).flatten(),
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ReleaseAsset {
    pub name: String,
    pub url: String,
    pub size: u64,
    /// `sha256:<hex>` as GitHub reports it for each release file (API `digest`, also shown on
    /// the release page). Checked after download when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub digest: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Release {
    pub tag: String,
    pub published_at: Option<String>,
    pub notes_url: String,
    pub assets: Vec<ReleaseAsset>,
}

/// The llama.cpp archive(s) to install: the build itself, plus runtime archives it needs
/// (the matching `cudart-...` archive for a CUDA build on Windows and Linux).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LlamaCppAssets {
    pub main: ReleaseAsset,
    pub extra: Vec<ReleaseAsset>,
}

/// Pick the llama.cpp release archive for this OS, GPU and CPU (`std::env::consts::ARCH`).
/// [`choose_llamacpp_asset_for`] with no CUDA limit; `arch` is `aarch64` for an Apple GPU and
/// `x86_64` otherwise (the tests' shorthand).
pub fn choose_llamacpp_asset(assets: &[ReleaseAsset], os: Os, gpu: GpuVendor) -> Option<LlamaCppAssets> {
    let arch = if gpu == GpuVendor::Apple { "aarch64" } else { "x86_64" };
    choose_llamacpp_asset_for(assets, os, gpu, arch, None)
}

/// The newest CUDA major version an NVIDIA card can run, or `None` when nothing rules one out.
/// CUDA 13 needs an R580 or newer driver and dropped Maxwell, Pascal and Volta cards (GTX 900 and
/// 10 series, MX100 to MX300, TITAN X/Xp/V, Quadro M/P/GV, Tesla M/P/V), so those get CUDA 12.
/// `driver` is nvidia-smi's `driver_version` (`566.36`); an unreadable one rules nothing out.
pub fn cuda_major_limit(gpu_name: &str, driver: Option<&str>) -> Option<u32> {
    let old_driver = driver
        .and_then(|d| d.trim().split('.').next()?.parse::<u32>().ok())
        .is_some_and(|major| major < 580);
    let n = gpu_name.to_ascii_uppercase();
    let has = |p: &str| n.contains(p);
    let pre_turing = has("GTX 9")
        || has("GTX 10")
        || has("GT 10")
        || has("GTX TITAN")
        || has("TITAN X")
        || has("TITAN V")
        || ["MX1", "MX2", "MX3"].iter().any(|p| has(p))
        || ["QUADRO M", "QUADRO P", "QUADRO GV", "TESLA M", "TESLA P", "TESLA V"].iter().any(|p| has(p));
    (old_driver || pre_turing).then_some(12)
}

/// The CUDA version in a name like `llama-b1-bin-win-cuda-12.4-x64.zip` (`[12, 4]`).
fn cuda_version_in(name: &str) -> Option<Vec<u32>> {
    let rest = &name[name.find("-cuda-")? + 6..];
    let ver = rest.split('-').next()?;
    let parts: Vec<u32> = ver.split('.').map(|s| s.parse::<u32>().ok()).collect::<Option<_>>()?;
    (!parts.is_empty()).then_some(parts)
}

/// Pick the llama.cpp release archive(s) for this machine. Asset names (llama.cpp b13329,
/// `.github/workflows/release-publish.yml`) look like `llama-<tag>-bin-<os>-<backend>-<arch>`:
/// `win-cpu-{x64,arm64}.zip`, `win-vulkan-{x64,arm64}.zip`, `win-cuda-<ver>-{x64,arm64}.zip`
/// with `cudart-llama-bin-win-cuda-<ver>-<arch>.zip`, `win-rocm-10.0-x64.zip`, `win-sycl-x64.zip`,
/// `win-opencl-adreno-arm64.zip`, `macos-arm64.tar.gz`, `ubuntu-{x64,arm64}.tar.gz`,
/// `ubuntu-vulkan-{x64,arm64}.tar.gz`, `ubuntu-cuda-<ver>-{x64,arm64}.tar.gz` with
/// `cudart-llama-<tag>-bin-ubuntu-cuda-<ver>-<arch>.tar.gz`, `ubuntu-rocm-10.0-x64.tar.gz`.
///
/// Rules (`arch` is `x86_64` or `aarch64`, mapped to `x64` / `arm64`):
/// - NVIDIA on Windows or Linux: the CUDA build for this OS and arch with the highest CUDA
///   version (numerically: 13.5 > 12.10 > 12.4) of at most `max_cuda_major`, plus its `cudart`
///   archive in `extra` when listed; else the Vulkan build.
/// - AMD or Intel GPU: Vulkan (ROCm stays opt-in by hand).
/// - No GPU: the CPU build (`win-cpu-<arch>`, `ubuntu-<arch>`).
/// - macOS: `macos-arm64` on Apple Silicon. Intel Macs get nothing (llama.cpp publishes no
///   Intel Mac build any more; see [`no_llamacpp_build_message`]).
///
/// Only names that start with `llama-`, contain `-bin-` and end with `.zip` or `.tar.gz` count
/// as main builds. Returns `None` when no asset matches.
pub fn choose_llamacpp_asset_for(assets: &[ReleaseAsset], os: Os, gpu: GpuVendor, arch: &str, max_cuda_major: Option<u32>) -> Option<LlamaCppAssets> {
    let a = if super::release_install::is_arm(arch) { "arm64" } else { "x64" };
    let main_candidates: Vec<&ReleaseAsset> = assets
        .iter()
        .filter(|x| x.name.starts_with("llama-") && x.name.contains("-bin-") && is_archive(&x.name))
        .collect();
    // `-bin-<stem>.zip` or `-bin-<stem>.tar.gz`: Windows builds are zips, macOS and Linux moved
    // to tarballs in 2026.
    let find = |stem: &str| {
        main_candidates
            .iter()
            .find(|x| x.name.ends_with(&format!("-bin-{stem}.zip")) || x.name.ends_with(&format!("-bin-{stem}.tar.gz")))
            .map(|x| LlamaCppAssets { main: (*x).clone(), extra: vec![] })
    };
    let os_s = match os {
        Os::Windows => "win",
        Os::Linux => "ubuntu",
        Os::Macos => return if a == "arm64" { find("macos-arm64") } else { None },
    };
    let cuda = || {
        // Only this OS's CUDA builds: releases ship `-bin-ubuntu-cuda-<ver>-x64` next to
        // `-bin-win-cuda-<ver>-x64`, which parse to the same version.
        let best = main_candidates
            .iter()
            .filter(|x| x.name.contains(&format!("-bin-{os_s}-cuda-")) && x.name.contains(&format!("-{a}.")))
            .filter_map(|x| cuda_version_in(&x.name).map(|v| (*x, v)))
            .filter(|(_, v)| max_cuda_major.is_none_or(|m| v[0] <= m))
            .max_by(|l, r| l.1.cmp(&r.1))?;
        let ver = best.1.iter().map(u32::to_string).collect::<Vec<_>>().join(".");
        // Windows: `cudart-llama-bin-win-cuda-13.5-x64.zip`; Linux carries the tag:
        // `cudart-llama-b13329-bin-ubuntu-cuda-13.5-x64.tar.gz`.
        let tail = format!("bin-{os_s}-cuda-{ver}-{a}.");
        let extra = assets
            .iter()
            .filter(|x| x.name.starts_with("cudart-llama-") && x.name.contains(&tail) && is_archive(&x.name))
            .take(1)
            .cloned()
            .collect();
        Some(LlamaCppAssets { main: best.0.clone(), extra })
    };
    match gpu {
        GpuVendor::Nvidia => cuda().or_else(|| find(&format!("{os_s}-vulkan-{a}"))),
        GpuVendor::Amd | GpuVendor::Intel => find(&format!("{os_s}-vulkan-{a}")),
        GpuVendor::None | GpuVendor::Apple => {
            if os == Os::Windows {
                find(&format!("win-cpu-{a}"))
            } else {
                find(&format!("ubuntu-{a}"))
            }
        }
    }
}

/// Why no llama.cpp build fits this machine, for the install error.
pub fn no_llamacpp_build_message(tag: &str, os: Os, arch: &str) -> String {
    if os == Os::Macos && !super::release_install::is_arm(arch) {
        return "llama.cpp publishes no Intel Mac build: install it with Homebrew (`brew install llama.cpp`) and Anvil will find it".into();
    }
    format!("no llama.cpp build in {tag} matches this machine ({os:?}, {arch})")
}

/// Fetch the latest release of a GitHub repo (`owner/name`). When the API refuses (its limit is
/// 60 requests an hour per address without a token, and other tools on the same network count
/// too), the release is read from github.com's own pages instead.
pub async fn latest_github_release(repo: &str) -> Result<Release> {
    match github_get(&format!("https://api.github.com/repos/{repo}/releases/latest")).await {
        Ok(v) => Ok(release_from_json(&v)),
        Err(Error::Http(msg)) if msg.contains("rate limit") => latest_release_from_web(repo).await.map_err(|e| Error::Http(format!("{msg}; the release page also failed: {e}"))),
        Err(e) => Err(e),
    }
}

/// The latest release read from `github.com/<repo>/releases/latest` (a redirect to the tag) and
/// the tag's asset list page. Sizes are not listed exactly there (0), but each file's SHA-256 is.
pub async fn latest_release_from_web(repo: &str) -> Result<Release> {
    let client = reqwest::Client::builder().user_agent("anvil-app").build()?;
    let resp = client.get(format!("https://github.com/{repo}/releases/latest")).send().await?.error_for_status()?;
    let tag = tag_from_release_url(resp.url().as_str()).ok_or_else(|| Error::Other(format!("{repo} has no latest release")))?;
    let html = client.get(format!("https://github.com/{repo}/releases/expanded_assets/{tag}")).send().await?.error_for_status()?.text().await?;
    Ok(Release {
        assets: parse_expanded_assets(&html, repo, &tag),
        notes_url: format!("https://github.com/{repo}/releases/tag/{tag}"),
        published_at: None,
        tag,
    })
}

/// `https://github.com/o/r/releases/tag/v1.2` -> `v1.2`.
pub fn tag_from_release_url(url: &str) -> Option<String> {
    let tag = url.split("/releases/tag/").nth(1)?.split(['?', '#']).next()?;
    (!tag.is_empty()).then(|| tag.to_string())
}

/// Release files listed on GitHub's `expanded_assets/<tag>` page: each download link, with the
/// first `sha256:` digest that follows it. Source archives (`/archive/`) are not release files.
pub fn parse_expanded_assets(html: &str, repo: &str, tag: &str) -> Vec<ReleaseAsset> {
    let marker = format!("href=\"/{repo}/releases/download/{tag}/");
    let mut out: Vec<ReleaseAsset> = Vec::new();
    for part in html.split(marker.as_str()).skip(1) {
        let Some(name) = part.split('"').next().filter(|n| !n.is_empty() && !n.contains('/')) else { continue };
        if out.iter().any(|a| a.name == name) {
            continue;
        }
        let digest = part.find("sha256:").and_then(|i| {
            let hex: String = part[i + 7..].chars().take_while(char::is_ascii_hexdigit).collect();
            (hex.len() == 64).then(|| format!("sha256:{}", hex.to_ascii_lowercase()))
        });
        out.push(ReleaseAsset { name: name.to_string(), url: format!("https://github.com/{repo}/releases/download/{tag}/{name}"), size: 0, digest });
    }
    out
}

/// The SHA-256 hex of a `sha256:<hex>` digest, or `None` for another algorithm or a bad value.
pub fn sha256_of_digest(digest: &str) -> Option<String> {
    let hex = digest.strip_prefix("sha256:")?;
    (hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit())).then(|| hex.to_ascii_lowercase())
}

/// Check a downloaded release file before it is written anywhere: its size against what the
/// release lists (when it lists one), its SHA-256 against GitHub's per-file digest and against
/// the project's own sums file (`sums`, the text of `SHA256SUMS.txt` or `*_checksums.txt`) when
/// either exists. Fails closed: a file with neither a digest nor a sums entry is refused, since
/// Anvil runs what it installs. Returns one line per check that passed, for the job log.
pub fn verify_asset(asset: &ReleaseAsset, bytes: &[u8], sums: Option<(&str, &str)>) -> Result<Vec<String>> {
    use sha2::{Digest, Sha256};
    if asset.size > 0 && bytes.len() as u64 != asset.size {
        return Err(Error::Invalid(format!("{} is {} bytes; the release lists {}", asset.name, bytes.len(), asset.size)));
    }
    let got = crate::library::shared::hex(&Sha256::digest(bytes));
    let mut passed = Vec::new();
    if let Some(expected) = asset.digest.as_deref().and_then(sha256_of_digest) {
        if got != expected {
            return Err(Error::Invalid(format!("{} checksum mismatch: GitHub lists {expected}, got {got}", asset.name)));
        }
        passed.push(format!("SHA-256 matches the digest GitHub lists for {}", asset.name));
    }
    if let Some((sums_name, text)) = sums {
        let expected = checksum_for(text, &asset.name).ok_or_else(|| Error::Other(format!("{} is not listed in {sums_name}", asset.name)))?;
        if got != expected {
            return Err(Error::Invalid(format!("{} checksum mismatch: {sums_name} lists {expected}, got {got}", asset.name)));
        }
        passed.push(format!("SHA-256 matches {sums_name}"));
    }
    if passed.is_empty() {
        return Err(Error::Invalid(format!("{} has no published checksum; Anvil will not install an unverified binary", asset.name)));
    }
    Ok(passed)
}

/// A token for GitHub's API from `GITHUB_TOKEN` or `GH_TOKEN`, when set (raises the limit from
/// 60 to 5,000 requests an hour). Read-only use; it is never stored.
fn github_token() -> Option<String> {
    ["GITHUB_TOKEN", "GH_TOKEN"].iter().filter_map(|k| std::env::var(k).ok()).map(|t| t.trim().to_string()).find(|t| !t.is_empty())
}

/// A readable error for a refused GitHub API call. `remaining` and `reset` are the
/// `x-ratelimit-remaining` and `x-ratelimit-reset` headers (Unix seconds).
pub fn github_refusal(url: &str, status: u16, remaining: Option<&str>, reset: Option<&str>) -> String {
    if (status == 403 || status == 429) && remaining == Some("0") {
        let when = reset
            .and_then(|r| r.parse::<i64>().ok())
            .and_then(|r| chrono::DateTime::from_timestamp(r, 0))
            .map(|t| format!(" until {} UTC", t.format("%H:%M")))
            .unwrap_or_default();
        return format!("GitHub's API rate limit for this network is used up{when} (60 requests an hour without a token; set GITHUB_TOKEN to raise it)");
    }
    format!("{url} returned {status}")
}

/// Which llama.cpp builds Anvil offers. Upstream makes a stable release (`v1.x`, after its API
/// and ABI checks) every few weeks; it holds only `nightly-tag.txt`, which names the `b<number>`
/// release with the binaries. Nightlies (`b<number>`, prereleases) come out several times a day.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LlamaCppChannel {
    #[default]
    Stable,
    Nightly,
}

pub const LLAMACPP_REPO: &str = "ggml-org/llama.cpp";

/// `b13329` and the like: a llama.cpp build tag.
pub fn is_build_tag(tag: &str) -> bool {
    tag.len() > 1 && tag.starts_with('b') && tag[1..].chars().all(|c| c.is_ascii_digit())
}

/// The build tag a stable release's `nightly-tag.txt` names (its first build tag word).
pub fn parse_nightly_tag(text: &str) -> Option<String> {
    text.split_whitespace().find(|w| is_build_tag(w)).map(str::to_string)
}

/// The newest release to install for an engine. For llama.cpp, see [`llamacpp_releases`].
pub async fn latest_engine_release(repo: &str, channel: LlamaCppChannel) -> Result<Release> {
    if repo != LLAMACPP_REPO {
        return latest_github_release(repo).await;
    }
    llamacpp_releases(channel).await?.into_iter().next().ok_or_else(|| Error::Other(format!("no b<number> release with files in {repo}")))
}

/// llama.cpp releases to install from, best first. Stable: the build the newest stable release
/// names (read through github.com's pages when the API is rate limited). Nightly: every
/// `b<number>` release with files from the newest 20, newest first, so an install can skip a
/// release whose files are still uploading; on a rate limit it falls back to the stable build.
pub async fn llamacpp_releases(channel: LlamaCppChannel) -> Result<Vec<Release>> {
    if channel == LlamaCppChannel::Nightly {
        match github_get(&format!("https://api.github.com/repos/{LLAMACPP_REPO}/releases?per_page=20")).await {
            Ok(list) => {
                let builds = build_releases(&list);
                if !builds.is_empty() {
                    return Ok(builds);
                }
            }
            Err(Error::Http(msg)) if msg.contains("rate limit") => {}
            Err(e) => return Err(e),
        }
    }
    Ok(vec![llamacpp_stable_build().await?])
}

/// The `b<number>` release the newest stable llama.cpp release points at.
async fn llamacpp_stable_build() -> Result<Release> {
    let stable = latest_github_release(LLAMACPP_REPO).await?;
    if is_build_tag(&stable.tag) {
        return Ok(stable);
    }
    let file = stable
        .assets
        .iter()
        .find(|a| a.name == "nightly-tag.txt")
        .ok_or_else(|| Error::Other(format!("llama.cpp {} has no nightly-tag.txt", stable.tag)))?;
    let client = reqwest::Client::builder().user_agent("anvil-app").build()?;
    let text = client.get(&file.url).send().await?.error_for_status()?.text().await?;
    let tag = parse_nightly_tag(&text).ok_or_else(|| Error::Other(format!("llama.cpp {}'s nightly-tag.txt names no build", stable.tag)))?;
    release_by_tag(LLAMACPP_REPO, &tag).await
}

/// One release by tag, from the API or, when it is rate limited, from the tag's asset page.
pub async fn release_by_tag(repo: &str, tag: &str) -> Result<Release> {
    match github_get(&format!("https://api.github.com/repos/{repo}/releases/tags/{tag}")).await {
        Ok(v) => Ok(release_from_json(&v)),
        Err(Error::Http(msg)) if msg.contains("rate limit") => {
            let client = reqwest::Client::builder().user_agent("anvil-app").build()?;
            let html = client.get(format!("https://github.com/{repo}/releases/expanded_assets/{tag}")).send().await?.error_for_status()?.text().await?;
            Ok(Release {
                assets: parse_expanded_assets(&html, repo, tag),
                notes_url: format!("https://github.com/{repo}/releases/tag/{tag}"),
                published_at: None,
                tag: tag.to_string(),
            })
        }
        Err(e) => Err(e),
    }
}

/// One release of an engine, as the version picker lists it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ReleaseRow {
    pub tag: String,
    pub published_at: Option<String>,
    pub notes_url: String,
    pub prerelease: bool,
    /// The one Update installs.
    pub recommended: bool,
    /// Download size for this machine; `None` when the release has no build for it.
    pub size: Option<u64>,
}

/// The rows for a GitHub release list, newest first as GitHub gives it. `size_of` is the
/// download for this machine. Drafts are left out, and so is what has no usable tag: for
/// llama.cpp that is the `v1.x` releases, which hold no binaries.
pub fn release_rows(list: &serde_json::Value, builds_only: bool, recommended: Option<&str>, size_of: impl Fn(&Release) -> Option<u64>) -> Vec<ReleaseRow> {
    list.as_array()
        .map(|l| {
            l.iter()
                .filter(|v| !v["draft"].as_bool().unwrap_or(false))
                .map(|v| (release_from_json(v), v["prerelease"].as_bool().unwrap_or(false)))
                .filter(|(r, _)| super::builds::check_tag(&r.tag).is_ok() && (!builds_only || is_build_tag(&r.tag)))
                .map(|(r, prerelease)| ReleaseRow { size: size_of(&r), recommended: recommended == Some(r.tag.as_str()), tag: r.tag, published_at: r.published_at, notes_url: r.notes_url, prerelease })
                .collect()
        })
        .unwrap_or_default()
}

/// The newest 30 releases of a repository, as GitHub's API lists them.
pub async fn release_list(repo: &str) -> Result<serde_json::Value> {
    github_get(&format!("https://api.github.com/repos/{repo}/releases?per_page=30")).await
}

/// Refuse an engine download the disk of the engines folder has no room for: the archive and
/// what it unpacks to, taken as twice its size.
pub fn check_room(engines_dir: &Path, bytes: u64) -> Result<()> {
    use crate::downloads::{check_space, disk_for, DISK_RESERVE};
    let need = bytes.saturating_mul(2);
    let c = check_space(need, disk_for(&crate::hardware::disks(), engines_dir), DISK_RESERVE);
    if c.ok {
        return Ok(());
    }
    let gb = |n: u64| n as f64 / 1e9;
    Err(Error::Invalid(format!(
        "Not enough disk space on {}: this needs about {:.1} GB, {:.1} GB is free, and Anvil keeps {:.1} GB spare.",
        c.mount.as_deref().unwrap_or("the drive"), gb(need), gb(c.available), gb(c.reserve)
    )))
}

/// Download one release file into memory under the app's download speed limit (`throttle`, the
/// one model downloads share). Stops when `cancel` is set. `progress` gets a line per 10%.
pub async fn fetch_asset(asset: &ReleaseAsset, throttle: Option<&crate::downloads::Throttle>, cancel: &std::sync::atomic::AtomicBool, progress: &(impl Fn(String) + ?Sized)) -> Result<Vec<u8>> {
    let mut resp = crate::downloads::download_client()?.get(&asset.url).send().await?.error_for_status()?;
    let total = if asset.size > 0 { asset.size } else { resp.content_length().unwrap_or(0) };
    let mb = |n: u64| n as f64 / 1e6;
    progress(format!("Downloading {} ({:.0} MB)", asset.name, mb(total)));
    let mut bytes = Vec::with_capacity(total.min(4 << 30) as usize);
    let mut said = 0;
    while let Some(chunk) = resp.chunk().await? {
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(Error::Other("cancelled".into()));
        }
        if let Some(t) = throttle {
            t.take(chunk.len() as u64).await;
        }
        bytes.extend_from_slice(&chunk);
        let tenth = (bytes.len() as u64 * 10).checked_div(total).unwrap_or(0).min(10);
        if tenth > said {
            said = tenth;
            progress(format!("Downloading {}: {}% of {:.0} MB", asset.name, tenth * 10, mb(total)));
        }
    }
    Ok(bytes)
}

async fn github_get(url: &str) -> Result<serde_json::Value> {
    let client = reqwest::Client::builder().user_agent("anvil-app").build()?;
    let mut req = client.get(url);
    if let Some(t) = github_token() {
        req = req.bearer_auth(t);
    }
    let resp = req.send().await?;
    if !resp.status().is_success() {
        let h = |n: &str| resp.headers().get(n).and_then(|v| v.to_str().ok()).map(str::to_string);
        let (remaining, reset) = (h("x-ratelimit-remaining"), h("x-ratelimit-reset"));
        return Err(Error::Http(github_refusal(url, resp.status().as_u16(), remaining.as_deref(), reset.as_deref())));
    }
    Ok(resp.json().await?)
}

/// One release object from the GitHub API.
pub fn release_from_json(v: &serde_json::Value) -> Release {
    let assets = v["assets"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|x| {
                    Some(ReleaseAsset {
                        name: x["name"].as_str()?.to_string(),
                        url: x["browser_download_url"].as_str()?.to_string(),
                        size: x["size"].as_u64().unwrap_or(0),
                        digest: x["digest"].as_str().filter(|d| !d.is_empty()).map(str::to_string),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Release {
        tag: v["tag_name"].as_str().unwrap_or_default().to_string(),
        published_at: v["published_at"].as_str().map(str::to_string),
        notes_url: v["html_url"].as_str().unwrap_or_default().to_string(),
        assets,
    }
}

/// From a GitHub release list (newest first), every non-draft `b<number>` release with assets.
pub fn build_releases(list: &serde_json::Value) -> Vec<Release> {
    list.as_array()
        .map(|l| {
            l.iter()
                .filter(|v| !v["draft"].as_bool().unwrap_or(false))
                .map(release_from_json)
                .filter(|r| is_build_tag(&r.tag) && !r.assets.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// The first of [`build_releases`].
pub fn pick_build_release(list: &serde_json::Value) -> Option<Release> {
    build_releases(list).into_iter().next()
}

/// The first release in `releases` with a build for this machine, and that build. Upstream
/// creates a release before it uploads the binaries, so the newest one can be half empty.
pub fn first_installable(releases: &[Release], os: Os, gpu: GpuVendor, arch: &str, max_cuda_major: Option<u32>) -> Option<(Release, LlamaCppAssets)> {
    releases.iter().find_map(|r| choose_llamacpp_asset_for(&r.assets, os, gpu, arch, max_cuda_major).map(|p| (r.clone(), p)))
}

/// The SHA-256 for `file` in a `SHA256SUMS.txt` body (`<hex>  <name>` or `<hex> *<name>` lines).
pub fn checksum_for(sums: &str, file: &str) -> Option<String> {
    sums.lines().find_map(|l| {
        let mut parts = l.split_whitespace();
        let hash = parts.next()?;
        let name = parts.next()?.trim_start_matches('*');
        (name == file && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit())).then(|| hash.to_ascii_lowercase())
    })
}

/// Download Strata's official installer script from its latest GitHub release into `dir`, and
/// check it against the release's SHA256SUMS.txt. Returns the script path and the release tag.
pub async fn fetch_strata_installer(dir: &Path, os: Os) -> Result<(PathBuf, String)> {
    use sha2::{Digest, Sha256};
    let name = if os == Os::Windows { "install.ps1" } else { "install.sh" };
    let release = latest_github_release("Niko1221/Strata").await?;
    let asset = |n: &str| release.assets.iter().find(|a| a.name == n).cloned();
    let script = asset(name).ok_or_else(|| Error::Other(format!("Strata {} has no {name}", release.tag)))?;
    let sums = asset("SHA256SUMS.txt").ok_or_else(|| Error::Other(format!("Strata {} publishes no SHA256SUMS.txt", release.tag)))?;
    let client = reqwest::Client::builder().user_agent("anvil-app").build()?;
    let body = client.get(&script.url).send().await?.error_for_status()?.bytes().await?;
    let sums_text = client.get(&sums.url).send().await?.error_for_status()?.text().await?;
    let expected = checksum_for(&sums_text, name).ok_or_else(|| Error::Other(format!("{name} is not listed in SHA256SUMS.txt")))?;
    let got = crate::library::shared::hex(&Sha256::digest(&body));
    if got != expected {
        return Err(Error::Invalid(format!("{name} checksum mismatch: expected {expected}, got {got}")));
    }
    std::fs::create_dir_all(dir)?;
    let path = dir.join(name);
    std::fs::write(&path, &body)?;
    Ok((path, release.tag))
}

fn is_archive(name: &str) -> bool {
    name.ends_with(".zip") || name.ends_with(".tar.gz")
}

/// Extract a `.zip` or `.tar.gz` into `dest` (created if missing), refusing entries that would
/// escape it. Returns the number of files written.
pub fn extract_archive(path: &Path, dest: &Path) -> Result<usize> {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
        extract_tar_gz(path, dest)
    } else {
        extract_zip(path, dest)
    }
}

/// `tar::Entry::unpack_in` skips entries that would land outside `dest` and keeps permissions
/// and symlinks (the macOS builds link `libllama.dylib` to its versioned file).
fn extract_tar_gz(path: &Path, dest: &Path) -> Result<usize> {
    let file = std::fs::File::open(path)?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(file));
    std::fs::create_dir_all(dest)?;
    let mut count = 0;
    for entry in archive.entries()? {
        let mut entry = entry?;
        let is_file = entry.header().entry_type().is_file();
        if entry.unpack_in(dest)? && is_file {
            count += 1;
        }
    }
    Ok(count)
}

/// The folder holding `exe` (e.g. `llama-server`) under `root`, searched a few levels deep:
/// archives put it at the top, in `build/bin/`, or in a `llama-b1234/` folder.
pub fn find_binary_dir(root: &Path, exe: &str) -> Option<PathBuf> {
    fn walk(dir: &Path, names: &[String], depth: usize) -> Option<PathBuf> {
        if names.iter().any(|n| dir.join(n).is_file()) {
            return Some(dir.to_path_buf());
        }
        if depth == 0 {
            return None;
        }
        let mut subs: Vec<PathBuf> = std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
        subs.sort();
        subs.iter().find_map(|d| walk(d, names, depth - 1))
    }
    let names = vec![exe.to_string(), format!("{exe}.exe")];
    walk(root, &names, 3)
}

/// Move every file under `from` (any depth; links stay links) straight into `to`, then remove
/// `from`. The CUDA runtime archives hold the libraries in a top folder of their own, and the
/// llama.cpp builds load them from the server's folder only.
pub fn move_files_flat(from: &Path, to: &Path) -> Result<usize> {
    fn walk(dir: &Path, to: &Path, count: &mut usize) -> Result<()> {
        for e in std::fs::read_dir(dir)? {
            let e = e?;
            let path = e.path();
            let ft = e.file_type()?;
            if ft.is_dir() {
                walk(&path, to, count)?;
            } else {
                let target = to.join(e.file_name());
                let _ = std::fs::remove_file(&target);
                std::fs::rename(&path, &target)?;
                *count += 1;
            }
        }
        Ok(())
    }
    let mut count = 0;
    walk(from, to, &mut count)?;
    let _ = std::fs::remove_dir_all(from);
    Ok(count)
}

/// Extract a zip into `dest` (created if missing). Rejects entries that would escape `dest`.
pub fn extract_zip(zip_path: &Path, dest: &Path) -> Result<usize> {
    let file = std::fs::File::open(zip_path)?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| Error::Parse(e.to_string()))?;
    std::fs::create_dir_all(dest)?;
    let mut count = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| Error::Parse(e.to_string()))?;
        let Some(rel) = entry.enclosed_name() else {
            return Err(Error::Invalid(format!("unsafe path in zip: {}", String::from_utf8_lossy(entry.name_raw()))));
        };
        let out = dest.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out)?;
            continue;
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut f = std::fs::File::create(&out)?;
        std::io::copy(&mut entry, &mut f)?;
        // Keep the executable bit on macOS and Linux (llama-server, *.dylib).
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&out, std::fs::Permissions::from_mode(mode & 0o777))?;
        }
        count += 1;
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A zip with these entries, as engine releases pack them (deflated, Unix modes kept).
    fn zip_of(dir: &Path, entries: &[(&str, &[u8], u32)]) -> PathBuf {
        use std::io::Write;
        let path = dir.join("engine.zip");
        let mut z = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (name, data, mode) in entries {
            let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).unix_permissions(*mode);
            z.start_file(*name, options).unwrap();
            z.write_all(data).unwrap();
        }
        z.finish().unwrap();
        path
    }

    #[test]
    fn a_zip_unpacks_with_its_folders_and_executable_bit() {
        let d = tempfile::tempdir().unwrap();
        let body = b"llama ".repeat(5000);
        let zip = zip_of(d.path(), &[("build/bin/llama-server", &body, 0o4755), ("LICENSE", b"MIT", 0o644)]);
        let dest = d.path().join("out");
        assert_eq!(extract_zip(&zip, &dest).unwrap(), 2);
        let server = dest.join("build").join("bin").join("llama-server");
        assert_eq!(std::fs::read(&server).unwrap(), body);
        assert_eq!(std::fs::read(dest.join("LICENSE")).unwrap(), b"MIT");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // Executable, but never setuid.
            assert_eq!(std::fs::metadata(&server).unwrap().permissions().mode() & 0o7777, 0o755);
        }
    }

    #[test]
    fn a_zip_entry_that_leaves_the_folder_is_refused() {
        let d = tempfile::tempdir().unwrap();
        let zip = zip_of(d.path(), &[("../escaped.txt", b"x", 0o644)]);
        let err = extract_zip(&zip, &d.path().join("out")).unwrap_err().to_string();
        assert!(err.contains("escaped.txt"), "{err}");
        assert!(!d.path().join("escaped.txt").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_path_link_to_the_engine_folder_shows_the_engine_folder() {
        let d = tempfile::tempdir().unwrap();
        let real = d.path().join(".lmstudio").join("bin");
        std::fs::create_dir_all(&real).unwrap();
        std::fs::write(real.join("lms"), b"x").unwrap();
        let local = d.path().join(".local").join("bin");
        std::fs::create_dir_all(&local).unwrap();
        std::os::unix::fs::symlink(real.join("lms"), local.join("lms")).unwrap();
        let known = vec![real.join("lms")];
        assert_eq!(canonical_known(local.join("lms"), &known), real.join("lms"));
        // A link to somewhere else (Homebrew's Cellar) keeps the link.
        std::fs::write(d.path().join("other"), b"x").unwrap();
        std::os::unix::fs::symlink(d.path().join("other"), local.join("llama-server")).unwrap();
        assert_eq!(canonical_known(local.join("llama-server"), &known), local.join("llama-server"));
    }

    #[test]
    fn picks_the_newest_llamacpp_build_not_the_latest_tag() {
        let list = serde_json::json!([
            {"tag_name": "v1.1.0", "draft": false, "assets": [{"name": "nightly-tag.txt", "browser_download_url": "u", "size": 1}]},
            {"tag_name": "b12860", "draft": true, "assets": [{"name": "x.zip", "browser_download_url": "u", "size": 1}]},
            {"tag_name": "b12859", "draft": false, "prerelease": true, "assets": [{"name": "llama-b12859-bin-macos-arm64.tar.gz", "browser_download_url": "u", "size": 9}]},
            {"tag_name": "b12858", "draft": false, "assets": [{"name": "y.zip", "browser_download_url": "u", "size": 1}]}
        ]);
        let r = pick_build_release(&list).unwrap();
        assert_eq!(r.tag, "b12859");
        assert_eq!(r.assets[0].name, "llama-b12859-bin-macos-arm64.tar.gz");
        assert!(pick_build_release(&serde_json::json!([{"tag_name": "v2", "assets": []}])).is_none());
    }

    #[test]
    fn llamacpp_tar_gz_builds_for_mac_and_linux() {
        let r: Vec<ReleaseAsset> = [
            "llama-b12859-bin-macos-arm64.tar.gz",
            "llama-b12859-bin-macos-x64.tar.gz",
            "llama-b12859-bin-ubuntu-x64.tar.gz",
            "llama-b12859-bin-ubuntu-vulkan-x64.tar.gz",
            "llama-b12859-bin-win-cpu-x64.zip",
            "llama-b12859-ui.tar.gz",
            "llama-b12859-xcframework.zip",
        ]
        .iter()
        .map(|n| a(n))
        .collect();
        let name = |os, gpu| choose_llamacpp_asset(&r, os, gpu).map(|p| p.main.name);
        assert_eq!(name(Os::Macos, GpuVendor::Apple).as_deref(), Some("llama-b12859-bin-macos-arm64.tar.gz"));
        assert_eq!(name(Os::Macos, GpuVendor::None), None, "no Intel Mac builds any more");
        assert_eq!(name(Os::Linux, GpuVendor::None).as_deref(), Some("llama-b12859-bin-ubuntu-x64.tar.gz"));
        assert_eq!(name(Os::Linux, GpuVendor::Nvidia).as_deref(), Some("llama-b12859-bin-ubuntu-vulkan-x64.tar.gz"));
        assert_eq!(name(Os::Windows, GpuVendor::None).as_deref(), Some("llama-b12859-bin-win-cpu-x64.zip"));
    }

    #[test]
    fn extracts_tar_gz_and_finds_the_server_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let archive = tmp.path().join("llama-b1-bin-macos-arm64.tar.gz");
        {
            let gz = flate2::write::GzEncoder::new(std::fs::File::create(&archive).unwrap(), flate2::Compression::fast());
            let mut b = tar::Builder::new(gz);
            for (name, body) in [("llama-b1/llama-server", &b"bin"[..]), ("llama-b1/libllama.dylib", &b"lib"[..])] {
                let mut h = tar::Header::new_gnu();
                h.set_size(body.len() as u64);
                h.set_mode(0o755);
                h.set_cksum();
                b.append_data(&mut h, name, body).unwrap();
            }
            b.into_inner().unwrap().finish().unwrap();
        }
        let dest = tmp.path().join("out");
        assert_eq!(extract_archive(&archive, &dest).unwrap(), 2);
        assert_eq!(find_binary_dir(&dest, "llama-server"), Some(dest.join("llama-b1")));
        assert_eq!(std::fs::read(dest.join("llama-b1").join("llama-server")).unwrap(), b"bin");
        assert_eq!(find_binary_dir(&dest, "nothing-here"), None);
    }

    #[test]
    fn mac_gui_apps_get_homebrew_and_engine_folders() {
        let home = Path::new("/Users/me");
        let dirs = extra_bin_dirs(Os::Macos, home);
        assert!(dirs.contains(&PathBuf::from("/opt/homebrew/bin")));
        assert!(dirs.contains(&PathBuf::from("/usr/local/bin")));
        assert!(dirs.contains(&home.join(".lmstudio").join("bin")));
        assert!(dirs.contains(&home.join(".local").join("bin")), "uv and pipx tools (mlx_lm.server)");
        assert!(dirs.contains(&home.join("Library").join("Python").join("3.12").join("bin")), "pip --user scripts");
        assert!(extra_bin_dirs(Os::Windows, home).is_empty());
    }

    #[test]
    fn path_with_appends_only_missing_folders() {
        let a = PathBuf::from("/usr/bin");
        let b = PathBuf::from("/opt/homebrew/bin");
        let current = std::env::join_paths([&a]).unwrap();
        let out = path_with(Some(&current), &[a.clone(), b.clone()]).unwrap();
        assert_eq!(std::env::split_paths(&out).collect::<Vec<_>>(), vec![a.clone(), b.clone()]);
        let full = std::env::join_paths([&a, &b]).unwrap();
        assert_eq!(path_with(Some(&full), &[b.clone()]), None, "nothing missing, nothing to set");
        assert_eq!(std::env::split_paths(&path_with(None, &[b.clone()]).unwrap()).collect::<Vec<_>>(), vec![b]);
    }

    fn a(name: &str) -> ReleaseAsset {
        ReleaseAsset { name: name.into(), url: format!("https://example.invalid/{name}"), size: 1, digest: None }
    }

    /// The archive names of llama.cpp b13329 (2026-12-15), as `release-publish.yml` lists them.
    fn release() -> Vec<ReleaseAsset> {
        [
            "cudart-llama-bin-win-cuda-12.4-x64.zip",
            "cudart-llama-bin-win-cuda-13.5-x64.zip",
            "cudart-llama-bin-win-cuda-13.5-arm64.zip",
            "cudart-llama-b13329-bin-ubuntu-cuda-12.8-x64.tar.gz",
            "cudart-llama-b13329-bin-ubuntu-cuda-13.5-x64.tar.gz",
            "cudart-llama-b13329-bin-ubuntu-cuda-13.5-arm64.tar.gz",
            "llama-b13329-bin-macos-arm64.tar.gz",
            "llama-b13329-bin-ubuntu-arm64.tar.gz",
            "llama-b13329-bin-ubuntu-cuda-12.8-x64.tar.gz",
            "llama-b13329-bin-ubuntu-cuda-13.5-arm64.tar.gz",
            "llama-b13329-bin-ubuntu-cuda-13.5-x64.tar.gz",
            "llama-b13329-bin-ubuntu-rocm-10.0-x64.tar.gz",
            "llama-b13329-bin-ubuntu-vulkan-arm64.tar.gz",
            "llama-b13329-bin-ubuntu-vulkan-x64.tar.gz",
            "llama-b13329-bin-ubuntu-x64.tar.gz",
            "llama-b13329-bin-win-cpu-arm64.zip",
            "llama-b13329-bin-win-cpu-x64.zip",
            "llama-b13329-bin-win-cuda-12.4-x64.zip",
            "llama-b13329-bin-win-cuda-13.5-arm64.zip",
            "llama-b13329-bin-win-cuda-13.5-x64.zip",
            "llama-b13329-bin-win-opencl-adreno-arm64.zip",
            "llama-b13329-bin-win-rocm-10.0-x64.zip",
            "llama-b13329-bin-win-sycl-x64.zip",
            "llama-b13329-bin-win-vulkan-arm64.zip",
            "llama-b13329-bin-win-vulkan-x64.zip",
            "llama-b13329-xcframework.zip",
        ]
        .iter()
        .map(|n| a(n))
        .collect()
    }

    #[test]
    fn windows_nvidia_takes_newest_cuda_and_its_runtime() {
        let pick = choose_llamacpp_asset(&release(), Os::Windows, GpuVendor::Nvidia).unwrap();
        assert_eq!(pick.main.name, "llama-b13329-bin-win-cuda-13.5-x64.zip");
        assert_eq!(pick.extra.len(), 1);
        assert_eq!(pick.extra[0].name, "cudart-llama-bin-win-cuda-13.5-x64.zip");
    }

    #[test]
    fn windows_nvidia_never_takes_the_ubuntu_cuda_build() {
        // Real releases list the Ubuntu CUDA tarball first with the same CUDA version.
        let assets: Vec<_> = [
            "llama-b7200-bin-ubuntu-cuda-13.5-x64.tar.gz",
            "llama-b7200-bin-win-cuda-13.5-x64.zip",
            "cudart-llama-bin-win-cuda-13.5-x64.zip",
        ]
        .iter()
        .map(|n| a(n))
        .collect();
        let pick = choose_llamacpp_asset(&assets, Os::Windows, GpuVendor::Nvidia).unwrap();
        assert_eq!(pick.main.name, "llama-b7200-bin-win-cuda-13.5-x64.zip");
        assert_eq!(pick.extra[0].name, "cudart-llama-bin-win-cuda-13.5-x64.zip");
        let only_ubuntu = vec![a("llama-b7200-bin-ubuntu-cuda-13.5-x64.tar.gz")];
        assert_eq!(choose_llamacpp_asset(&only_ubuntu, Os::Windows, GpuVendor::Nvidia), None);
    }

    #[test]
    fn older_nvidia_cards_and_drivers_get_cuda_12() {
        assert_eq!(cuda_major_limit("NVIDIA GeForce RTX 5090", Some("581.57")), None);
        assert_eq!(cuda_major_limit("NVIDIA GeForce RTX 3060", Some("566.36")), Some(12), "driver before R580");
        assert_eq!(cuda_major_limit("NVIDIA GeForce GTX 1080 Ti", Some("581.57")), Some(12), "Pascal");
        assert_eq!(cuda_major_limit("NVIDIA GeForce GTX 970", None), Some(12), "Maxwell");
        assert_eq!(cuda_major_limit("NVIDIA GeForce MX250", None), Some(12));
        assert_eq!(cuda_major_limit("Quadro P4000", None), Some(12));
        assert_eq!(cuda_major_limit("NVIDIA GeForce GTX 1660 SUPER", Some("581.57")), None, "Turing runs CUDA 13");
        assert_eq!(cuda_major_limit("NVIDIA GeForce MX450", None), None, "Turing");
        assert_eq!(cuda_major_limit("NVIDIA GeForce RTX 4070", Some("weird")), None);

        let pick = choose_llamacpp_asset_for(&release(), Os::Windows, GpuVendor::Nvidia, "x86_64", Some(12)).unwrap();
        assert_eq!(pick.main.name, "llama-b13329-bin-win-cuda-12.4-x64.zip");
        assert_eq!(pick.extra[0].name, "cudart-llama-bin-win-cuda-12.4-x64.zip");
        let pick = choose_llamacpp_asset_for(&release(), Os::Linux, GpuVendor::Nvidia, "x86_64", Some(12)).unwrap();
        assert_eq!(pick.main.name, "llama-b13329-bin-ubuntu-cuda-12.8-x64.tar.gz");
        assert_eq!(pick.extra[0].name, "cudart-llama-b13329-bin-ubuntu-cuda-12.8-x64.tar.gz");
        let no_12: Vec<_> = release().into_iter().filter(|x| !x.name.contains("cuda-12")).collect();
        let pick = choose_llamacpp_asset_for(&no_12, Os::Windows, GpuVendor::Nvidia, "x86_64", Some(12)).unwrap();
        assert_eq!(pick.main.name, "llama-b13329-bin-win-vulkan-x64.zip");
        assert!(pick.extra.is_empty());
    }

    #[test]
    fn cuda_versions_compare_numerically() {
        let assets: Vec<_> = ["llama-b1-bin-win-cuda-12.4-x64.zip", "llama-b1-bin-win-cuda-12.10-x64.zip"]
            .iter()
            .map(|n| a(n))
            .collect();
        let pick = choose_llamacpp_asset(&assets, Os::Windows, GpuVendor::Nvidia).unwrap();
        assert_eq!(pick.main.name, "llama-b1-bin-win-cuda-12.10-x64.zip");
        assert!(pick.extra.is_empty(), "no cudart zip listed");
    }

    #[test]
    fn other_platforms() {
        let r = release();
        let name = |os, gpu| choose_llamacpp_asset(&r, os, gpu).map(|p| p.main.name);
        assert_eq!(name(Os::Windows, GpuVendor::Amd).as_deref(), Some("llama-b13329-bin-win-vulkan-x64.zip"));
        assert_eq!(name(Os::Windows, GpuVendor::Intel).as_deref(), Some("llama-b13329-bin-win-vulkan-x64.zip"));
        assert_eq!(name(Os::Windows, GpuVendor::None).as_deref(), Some("llama-b13329-bin-win-cpu-x64.zip"));
        assert_eq!(name(Os::Macos, GpuVendor::Apple).as_deref(), Some("llama-b13329-bin-macos-arm64.tar.gz"));
        assert_eq!(name(Os::Macos, GpuVendor::None), None, "no Intel Mac build");
        assert_eq!(name(Os::Linux, GpuVendor::Amd).as_deref(), Some("llama-b13329-bin-ubuntu-vulkan-x64.tar.gz"));
        assert_eq!(name(Os::Linux, GpuVendor::None).as_deref(), Some("llama-b13329-bin-ubuntu-x64.tar.gz"));
        assert!(no_llamacpp_build_message("b1", Os::Macos, "x86_64").contains("brew install llama.cpp"));
        assert!(no_llamacpp_build_message("b1", Os::Linux, "x86_64").contains("b1"));
    }

    #[test]
    fn linux_nvidia_takes_cuda_and_its_runtime() {
        let pick = choose_llamacpp_asset(&release(), Os::Linux, GpuVendor::Nvidia).unwrap();
        assert_eq!(pick.main.name, "llama-b13329-bin-ubuntu-cuda-13.5-x64.tar.gz");
        assert_eq!(pick.extra.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["cudart-llama-b13329-bin-ubuntu-cuda-13.5-x64.tar.gz"]);
        // An older release without Linux CUDA builds: Vulkan.
        let old: Vec<_> = release().into_iter().filter(|x| !x.name.contains("ubuntu-cuda")).collect();
        assert_eq!(choose_llamacpp_asset(&old, Os::Linux, GpuVendor::Nvidia).unwrap().main.name, "llama-b13329-bin-ubuntu-vulkan-x64.tar.gz");
    }

    #[test]
    fn arm_machines_get_arm_builds() {
        let r = release();
        let pick = |os, gpu| choose_llamacpp_asset_for(&r, os, gpu, "aarch64", None).unwrap();
        // DGX Spark / GB10, Jetson, Grace.
        let spark = pick(Os::Linux, GpuVendor::Nvidia);
        assert_eq!(spark.main.name, "llama-b13329-bin-ubuntu-cuda-13.5-arm64.tar.gz");
        assert_eq!(spark.extra[0].name, "cudart-llama-b13329-bin-ubuntu-cuda-13.5-arm64.tar.gz");
        assert_eq!(pick(Os::Linux, GpuVendor::None).main.name, "llama-b13329-bin-ubuntu-arm64.tar.gz");
        assert_eq!(pick(Os::Linux, GpuVendor::Amd).main.name, "llama-b13329-bin-ubuntu-vulkan-arm64.tar.gz");
        // Snapdragon Windows laptops.
        assert_eq!(pick(Os::Windows, GpuVendor::None).main.name, "llama-b13329-bin-win-cpu-arm64.zip");
        assert_eq!(pick(Os::Windows, GpuVendor::Intel).main.name, "llama-b13329-bin-win-vulkan-arm64.zip");
        let nv = pick(Os::Windows, GpuVendor::Nvidia);
        assert_eq!(nv.main.name, "llama-b13329-bin-win-cuda-13.5-arm64.zip");
        assert_eq!(nv.extra[0].name, "cudart-llama-bin-win-cuda-13.5-arm64.zip");
        assert_eq!(pick(Os::Macos, GpuVendor::Apple).main.name, "llama-b13329-bin-macos-arm64.tar.gz");
    }

    #[test]
    fn windows_nvidia_falls_back_to_vulkan() {
        let no_cuda: Vec<_> = release().into_iter().filter(|x| !x.name.contains("cuda")).collect();
        assert_eq!(choose_llamacpp_asset(&no_cuda, Os::Windows, GpuVendor::Nvidia).unwrap().main.name, "llama-b13329-bin-win-vulkan-x64.zip");
    }

    #[test]
    fn verify_asset_checks_size_and_digest_and_fails_closed() {
        use sha2::{Digest, Sha256};
        let body = b"llama";
        let hex = crate::library::shared::hex(&Sha256::digest(body));
        let mut asset = ReleaseAsset { name: "x.zip".into(), url: "u".into(), size: 5, digest: Some(format!("sha256:{hex}")) };
        assert_eq!(verify_asset(&asset, body, None).unwrap(), ["SHA-256 matches the digest GitHub lists for x.zip"]);
        assert!(verify_asset(&asset, b"llamas", None).unwrap_err().to_string().contains("bytes"));
        asset.size = 0;
        assert!(verify_asset(&asset, b"other", None).unwrap_err().to_string().contains("mismatch"));
        let sums = format!("{hex}  x.zip\n");
        assert_eq!(verify_asset(&asset, body, Some(("SUMS", &sums))).unwrap().len(), 2);
        asset.digest = None;
        assert_eq!(verify_asset(&asset, body, Some(("SUMS", &sums))).unwrap(), ["SHA-256 matches SUMS"]);
        assert!(verify_asset(&asset, body, Some(("SUMS", "")))  .is_err(), "not listed");
        let e = verify_asset(&asset, body, None).unwrap_err().to_string();
        assert!(e.contains("no published checksum"), "{e}");
    }

    #[test]
    fn stable_channel_reads_the_build_tag() {
        assert_eq!(parse_nightly_tag("b13329\n").as_deref(), Some("b13329"));
        assert_eq!(parse_nightly_tag("tag: b12 extra").as_deref(), Some("b12"));
        assert_eq!(parse_nightly_tag("v1.1.1"), None);
        assert!(is_build_tag("b1") && !is_build_tag("b") && !is_build_tag("v1.0") && !is_build_tag("llama.cpp"));
        assert_eq!(serde_json::to_string(&LlamaCppChannel::default()).unwrap(), "\"stable\"");
    }

    #[test]
    fn install_skips_a_release_whose_files_are_still_uploading() {
        let list = serde_json::json!([
            {"tag_name": "b13330", "assets": [{"name": "llama-b13330-bin-macos-arm64.tar.gz", "browser_download_url": "u", "size": 1}]},
            {"tag_name": "b13329", "assets": [{"name": "llama-b13329-bin-win-cpu-x64.zip", "browser_download_url": "u", "size": 1}]}
        ]);
        let rs = build_releases(&list);
        assert_eq!(rs.len(), 2);
        let (r, pick) = first_installable(&rs, Os::Windows, GpuVendor::None, "x86_64", None).unwrap();
        assert_eq!((r.tag.as_str(), pick.main.name.as_str()), ("b13329", "llama-b13329-bin-win-cpu-x64.zip"));
        assert!(first_installable(&rs, Os::Linux, GpuVendor::None, "x86_64", None).is_none());
    }

    #[test]
    fn runtime_files_move_next_to_the_server() {
        let d = tempfile::tempdir().unwrap();
        let from = d.path().join("extra-1");
        std::fs::create_dir_all(from.join("cudart-b1").join("lib")).unwrap();
        std::fs::write(from.join("cudart-b1").join("libcudart.so.13"), b"a").unwrap();
        std::fs::write(from.join("cudart-b1").join("lib").join("libcublas.so.13"), b"b").unwrap();
        let to = d.path().join("bin");
        std::fs::create_dir_all(&to).unwrap();
        assert_eq!(move_files_flat(&from, &to).unwrap(), 2);
        assert!(to.join("libcudart.so.13").is_file() && to.join("libcublas.so.13").is_file());
        assert!(!from.exists());
    }

    #[test]
    fn nothing_matches() {
        assert_eq!(choose_llamacpp_asset(&[], Os::Windows, GpuVendor::Nvidia), None);
        let only_mac = vec![a("llama-b1-bin-macos-arm64.zip")];
        assert_eq!(choose_llamacpp_asset(&only_mac, Os::Windows, GpuVendor::None), None);
    }

    #[test]
    fn checksums() {
        let sums = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789ABCDEF  install.ps1
ffff *install.sh
";
        assert_eq!(checksum_for(sums, "install.ps1").unwrap(), "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
        assert_eq!(checksum_for(sums, "install.sh"), None, "too short to be a SHA-256");
        assert_eq!(checksum_for(sums, "other"), None);
    }

    #[test]
    fn release_files_carry_githubs_digest() {
        // Trimmed from the real api.github.com/repos/LostRuins/koboldcpp/releases/latest (2026-11-30).
        let v: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/engines/github_release_koboldcpp.json")).unwrap();
        let r = release_from_json(&v);
        assert_eq!(r.tag, "v1.125.1");
        let exe = r.assets.iter().find(|a| a.name == "koboldcpp.exe").unwrap();
        assert_eq!(exe.size, 659164749);
        let hex = sha256_of_digest(exe.digest.as_deref().unwrap()).unwrap();
        assert_eq!(hex.len(), 64);
        assert_eq!(sha256_of_digest("md5:abc"), None);
        assert_eq!(sha256_of_digest("sha256:xyz"), None);
        let no_digest = release_from_json(&serde_json::json!({"tag_name": "v1", "assets": [{"name": "a", "browser_download_url": "u", "size": 1}]}));
        assert_eq!(no_digest.assets[0].digest, None);
    }

    #[test]
    fn release_page_fallback_lists_files_and_digests() {
        // Trimmed from the real github.com/mostlygeek/llama-swap/releases/expanded_assets/v278.
        let html = include_str!("../../tests/fixtures/engines/github_expanded_assets_llamaswap.html");
        let a = parse_expanded_assets(html, "mostlygeek/llama-swap", "v278");
        let names: Vec<_> = a.iter().map(|x| x.name.as_str()).collect();
        assert!(names.contains(&"llama-swap_278_windows_amd64.zip"), "{names:?}");
        assert!(names.contains(&"llama-swap_278_checksums.txt"));
        assert!(names.iter().all(|n| !n.contains("archive")), "source archives are not release files");
        let mac = a.iter().find(|x| x.name == "llama-swap_278_darwin_amd64.tar.gz").unwrap();
        assert_eq!(mac.digest.as_deref(), Some("sha256:1ffeb693df37da5f5d53bd23f9f7c2a591bc68a1b6d8920fa0c4173afdad7f55"));
        assert_eq!(mac.url, "https://github.com/mostlygeek/llama-swap/releases/download/v278/llama-swap_278_darwin_amd64.tar.gz");
        assert_eq!(mac.size, 0, "the page shows rounded sizes only");
        // The same choice is made from the page as from the API.
        let pick = super::super::release_install::choose_asset(EngineKind::LlamaSwap, &a, Os::Windows, GpuVendor::Nvidia, "x86_64").unwrap();
        assert_eq!(pick.name, "llama-swap_278_windows_amd64.zip");
        assert_eq!(tag_from_release_url("https://github.com/LostRuins/koboldcpp/releases/tag/v1.125.1").as_deref(), Some("v1.125.1"));
        assert_eq!(tag_from_release_url("https://github.com/o/r/releases"), None);
    }

    #[test]
    fn rate_limit_refusals_say_so() {
        let m = github_refusal("https://api.github.com/x", 403, Some("0"), Some("1796078753"));
        assert!(m.contains("rate limit") && m.contains("UTC") && m.contains("GITHUB_TOKEN"), "{m}");
        assert_eq!(github_refusal("https://api.github.com/x", 404, None, None), "https://api.github.com/x returned 404");
        assert!(!github_refusal("u", 403, Some("12"), None).contains("rate limit"), "a 403 with requests left is something else");
    }

    #[test]
    fn plans_point_at_official_sources() {
        for k in [EngineKind::Strata, EngineKind::LmStudio, EngineKind::LlamaCpp, EngineKind::Ollama] {
            let p = install_plan(k, Os::Windows);
            assert!(p.official_url.starts_with("https://"));
        }
        assert!(install_plan(EngineKind::LlamaCpp, Os::Windows).managed);
    }

    #[test]
    fn plans_for_the_added_engines() {
        for k in EngineKind::ALL {
            for os in [Os::Windows, Os::Macos, Os::Linux] {
                let p = install_plan(k, os);
                assert_eq!(p.kind, k);
                assert!(p.official_url.starts_with("https://"), "{k:?}");
                assert!(!p.summary.contains('\u{2014}'), "no em dashes");
                if p.release.is_some() {
                    assert!(p.managed && p.command.is_none());
                }
            }
        }
        for k in [EngineKind::KoboldCpp, EngineKind::Llamafile, EngineKind::LlamaSwap] {
            assert!(install_plan(k, Os::Windows).release.is_some());
        }
        let vllm = install_plan(EngineKind::Vllm, Os::Windows);
        assert!(vllm.command.is_none(), "never run on Windows");
        assert!(vllm.summary.contains("WSL2") && vllm.summary.contains("Linux"));
        assert!(vllm.manual.unwrap().contains("vllm"));
        assert!(install_plan(EngineKind::Sglang, Os::Linux).command.is_none());
        assert_eq!(install_plan(EngineKind::Jan, Os::Windows).command.unwrap()[3], "Jan.Jan");
        assert_eq!(install_plan(EngineKind::Lemonade, Os::Windows).command.unwrap()[3], "AMD.LemonadeServer");
        assert_eq!(install_plan(EngineKind::MlxLm, Os::Macos).command.unwrap(), vec!["brew", "install", "mlx-lm"]);
        assert!(install_plan(EngineKind::MlxLm, Os::Macos).summary.contains("Apple Silicon"));
        assert!(install_plan(EngineKind::MlxLm, Os::Windows).command.is_none());
        assert!(install_plan(EngineKind::Msty, Os::Windows).command.is_none(), "the winget package is the old 1.x app");
        // Remote install scripts are shown, never piped into a shell by Anvil.
        for os in [Os::Windows, Os::Linux] {
            let p = install_plan(EngineKind::LocalAi, os);
            assert!(p.command.is_none() && p.manual.unwrap().contains("localai.io/install"));
        }
    }

    #[test]
    fn winget_commands_never_wait_for_a_prompt() {
        for k in EngineKind::ALL {
            let Some(cmd) = install_plan(k, Os::Windows).command else { continue };
            if cmd[0] != "winget" {
                continue;
            }
            for f in WINGET_NONINTERACTIVE {
                assert!(cmd.iter().any(|c| c == f), "{k:?} is missing {f}");
            }
            assert_eq!(&cmd[..3], ["winget", "install", "--id"]);
        }
        let jan = install_plan(EngineKind::Jan, Os::Windows).command.unwrap();
        assert!(jan.windows(2).any(|w| w == ["--scope", "user"]));
    }

    #[test]
    fn jan_is_found_where_its_windows_installer_puts_it() {
        let local = dirs::data_local_dir().unwrap_or_default();
        assert!(known_locations(EngineKind::Jan, Path::new("/e")).contains(&local.join("Programs").join("Jan").join("Jan-Desktop.exe")));
    }

    #[test]
    fn release_rows_for_the_version_picker() {
        let list = serde_json::json!([
            {"tag_name": "b3", "draft": true, "assets": []},
            {"tag_name": "b2", "prerelease": true, "published_at": "2026-12-22T10:00:00Z", "html_url": "u2", "assets": []},
            {"tag_name": "v1.3", "html_url": "s", "assets": []},
            {"tag_name": "../b9", "assets": []},
            {"tag_name": "b1", "html_url": "u1", "assets": [{"name": "x", "browser_download_url": "d", "size": 7}]},
        ]);
        let size = |r: &Release| r.assets.first().map(|a| a.size);
        let rows = release_rows(&list, true, Some("b1"), size);
        assert_eq!(rows.iter().map(|r| (r.tag.as_str(), r.size, r.recommended)).collect::<Vec<_>>(), vec![("b2", None, false), ("b1", Some(7), true)]);
        assert_eq!(release_rows(&list, false, None, size).len(), 3, "other engines keep v tags; drafts and unsafe tags go");
    }

    #[tokio::test]
    async fn fetches_a_release_file_and_stops_on_cancel() {
        use std::sync::atomic::AtomicBool;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/file", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let _ = sock.read(&mut [0u8; 4096]).await;
                let _ = sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 200000\r\nConnection: close\r\n\r\n").await;
                let _ = sock.write_all(&vec![7u8; 200_000]).await;
            }
        });
        let asset = ReleaseAsset { name: "file".into(), url, size: 200_000, digest: None };
        let lines = std::sync::Mutex::new(Vec::new());
        let bytes = fetch_asset(&asset, None, &AtomicBool::new(false), &|m| lines.lock().unwrap().push(m)).await.unwrap();
        assert_eq!(bytes, vec![7u8; 200_000]);
        assert!(lines.lock().unwrap().last().unwrap().contains("100%"));
        assert!(fetch_asset(&asset, None, &AtomicBool::new(true), &|_| {}).await.is_err());
    }
}

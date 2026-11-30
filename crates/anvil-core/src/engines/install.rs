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
}

fn v(items: &[&str]) -> Option<Vec<String>> {
    Some(items.iter().map(|s| s.to_string()).collect())
}

fn plan(kind: EngineKind, summary: &str, url: &str, command: Option<Vec<String>>, manual: Option<&str>) -> InstallPlan {
    InstallPlan { kind, summary: summary.into(), official_url: url.into(), command, managed: false, release: None, manual: manual.map(str::to_string) }
}

fn release_plan(kind: EngineKind, summary: &str, url: &str) -> InstallPlan {
    let repo = super::release_install::release_source(kind).map(|s| s.repo.to_string());
    InstallPlan { kind, summary: summary.into(), official_url: url.into(), command: None, managed: true, release: repo, manual: None }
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
        MlxLm => match os {
            Os::Macos => plan(kind, "Install MLX-LM with Homebrew (Apple Silicon, macOS 13 or later). `pip install mlx-lm` also works.", "https://github.com/ml-explore/mlx-lm", v(&["brew", "install", "mlx-lm"]), None),
            _ => plan(kind, "MLX-LM runs on Apple Silicon Macs only.", "https://github.com/ml-explore/mlx-lm", None, None),
        },
        Vllm => plan(kind, "vLLM needs Linux with an NVIDIA (CUDA) or AMD (ROCm) GPU. On Windows it runs inside WSL2, as vLLM's docs say; on macOS it is CPU only and built from source. Anvil does not install it: run the command in a Linux or WSL2 Python environment, start it with `vllm serve <model>`, and Anvil finds it on port 8000.", "https://docs.vllm.ai/en/latest/getting_started/installation/gpu.html", None, Some("uv pip install vllm --torch-backend=auto")),
        Sglang => plan(kind, "SGLang documents Linux with NVIDIA GPUs (CUDA 13) and AMD on Linux. It says nothing about Windows; WSL2 is the likely route there, but SGLang does not document it. Anvil does not install it: run the command in a Linux Python environment, start it with `sglang serve <model>`, and Anvil finds it on port 30000.", "https://docs.sglang.ai/get_started/install.html", None, Some("uv pip install --prerelease=allow sglang")),
        TabbyApi => plan(kind, "TabbyAPI is a git checkout whose start script sets up its own Python environment (NVIDIA on Windows and Linux, AMD ROCm on Linux). Clone it, run the start script, and give Anvil the api_key from its api_tokens.yml.", "https://github.com/theroyallab/tabbyAPI", None, Some(if os == Os::Windows { "git clone https://github.com/theroyallab/tabbyAPI && cd tabbyAPI && start.bat" } else { "git clone https://github.com/theroyallab/tabbyAPI && cd tabbyAPI && ./start.sh" })),
        TextGen => plan(kind, "Download a portable build (no install) from the releases page, or use the one-click installer. Start it with --api so Anvil finds it on port 5000.", "https://github.com/oobabooga/textgen/releases/latest", None, Some("python server.py --api")),
        Jan => plan(kind, "Install Jan, then switch on its Local API Server (Settings, Local API Server, Start Server); Anvil finds it on port 1337.", "https://jan.ai/download", match os {
            Os::Windows => v(&["winget", "install", "--id", "Jan.Jan", "-e", "--scope", "user"]),
            Os::Macos => v(&["brew", "install", "--cask", "jan"]),
            Os::Linux => None,
        }, None),
        LocalAi => plan(kind, "Install LocalAI with its official script (per user on Windows, into %LOCALAPPDATA%\\LocalAI). Start it with `local-ai run`; Anvil finds it on port 8080.", "https://localai.io/installation/", match os {
            Os::Windows => v(&["powershell", "-NoProfile", "-Command", "irm https://localai.io/install.ps1 | iex"]),
            Os::Macos => v(&["brew", "install", "localai"]),
            Os::Linux => v(&["sh", "-c", "curl -sSL https://localai.io/install.sh | sh"]),
        }, None),
        Gpt4All => plan(kind, "Install GPT4All, then switch on Settings, Application, Advanced, Enable Local API Server; Anvil finds it on port 4891. Its last release was 3.10.0 in February 2025.", "https://www.nomic.ai/gpt4all", match os {
            Os::Windows => v(&["winget", "install", "--id", "nomic.gpt4all", "-e"]),
            Os::Macos => v(&["brew", "install", "--cask", "gpt4all"]),
            Os::Linux => None,
        }, None),
        Msty => plan(kind, "Install Msty Studio from its site. Its Local AI service speaks Ollama's API on port 11964 (check the port it shows). The winget package CloudStack.Msty is the discontinued 1.x app.", "https://msty.ai", match os {
            Os::Macos => v(&["brew", "install", "--cask", "mstystudio"]),
            _ => None,
        }, None),
        Lemonade => plan(kind, "Install Lemonade Server with its official installer; it starts with the system and Anvil finds it on port 13305.", "https://lemonade-server.ai", match os {
            Os::Windows => v(&["winget", "install", "--id", "AMD.LemonadeServer", "-e"]),
            Os::Macos => v(&["brew", "install", "--cask", "lemonade-server"]),
            Os::Linux => None,
        }, if os == Os::Linux { Some("sudo snap install lemonade-server") } else { None }),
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
        },
        EngineKind::Ollama => InstallPlan {
            kind,
            summary: "Install Ollama with its official installer.".into(),
            official_url: "https://ollama.com/download".into(),
            command: match os {
                Os::Windows => Some(vec!["winget".into(), "install".into(), "--id".into(), "Ollama.Ollama".into(), "-e".into()]),
                Os::Macos => Some(vec!["brew".into(), "install".into(), "--cask".into(), "ollama".into()]),
                Os::Linux => None,
            },
            managed: false,
            release: None,
            manual: None,
        },
        EngineKind::LmStudio => InstallPlan {
            kind,
            summary: "Install LM Studio (desktop app, includes the lms CLI and the llmster headless server).".into(),
            official_url: "https://lmstudio.ai/download".into(),
            command: match os {
                Os::Windows => Some(vec!["winget".into(), "install".into(), "--id".into(), "ElementLabs.LMStudio".into(), "-e".into()]),
                Os::Macos => Some(vec!["brew".into(), "install".into(), "--cask".into(), "lm-studio".into()]),
                Os::Linux => None,
            },
            managed: false,
            release: None,
            manual: None,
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
        },
        EngineKind::OpenAiCompatible => InstallPlan {
            kind,
            summary: "Any OpenAI-compatible server can be added by URL in Settings.".into(),
            official_url: "https://platform.openai.com/docs/api-reference/chat".into(),
            command: None,
            managed: false,
            release: None,
            manual: None,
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
            local.join("Strata").join("terminal").join("current").join("bin"),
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
        EngineKind::LlamaCpp => {
            let mut v = vec![engines_dir.join("llamacpp").join("current").join(exe("llama-server"))];
            v.push(PathBuf::from("C:\\ai\\llama.cpp\\current").join(exe("llama-server")));
            v
        }
        EngineKind::OpenAiCompatible => vec![],
        EngineKind::KoboldCpp | EngineKind::Llamafile | EngineKind::LlamaSwap => {
            super::release_install::installed_path(engines_dir, kind, Os::current()).into_iter().collect()
        }
        // Jan installs its CLI to ~/.local/bin/jan or /usr/local/bin/jan (docs, desktop/cli.mdx).
        EngineKind::Jan => vec![home.join(".local").join("bin").join("jan"), PathBuf::from("/usr/local/bin/jan")],
        // LocalAI's install.ps1 puts the binary in %LOCALAPPDATA%\LocalAI\bin.
        EngineKind::LocalAi => vec![local.join("LocalAI").join("bin").join(exe("local-ai"))],
        EngineKind::Gpt4All
        | EngineKind::MlxLm
        | EngineKind::Vllm
        | EngineKind::Sglang
        | EngineKind::TabbyApi
        | EngineKind::TextGen
        | EngineKind::Msty
        | EngineKind::Lemonade => vec![],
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
        EngineKind::TabbyApi | EngineKind::TextGen | EngineKind::Gpt4All | EngineKind::Msty => None,
    }
}

/// Look for an engine's executable on `PATH` and in its usual folders.
pub fn find_installation(kind: EngineKind, engines_dir: &Path) -> Installation {
    // The llama.cpp build picked in Anvil wins over one on PATH (side-by-side builds, #9).
    if kind == EngineKind::LlamaCpp {
        if let Some(p) = super::builds::active_server(engines_dir, &super::builds::default_external_roots()) {
            return Installation { kind, installed: true, path: Some(p.display().to_string()) };
        }
    }
    let found = cli_name(kind)
        .and_then(which)
        .or_else(|| known_locations(kind, engines_dir).into_iter().find(|p| p.is_file()));
    Installation { kind, installed: found.is_some(), path: found.map(|p| p.display().to_string()) }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ReleaseAsset {
    pub name: String,
    pub url: String,
    pub size: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Release {
    pub tag: String,
    pub published_at: Option<String>,
    pub notes_url: String,
    pub assets: Vec<ReleaseAsset>,
}

/// The llama.cpp zip(s) to install: the build itself, plus runtime zips it needs
/// (the matching `cudart-...` zip for a CUDA build on Windows).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LlamaCppAssets {
    pub main: ReleaseAsset,
    pub extra: Vec<ReleaseAsset>,
}

/// Pick the llama.cpp release zip for this OS and GPU. Asset names look like
/// `llama-b7100-bin-win-cuda-12.4-x64.zip`, `llama-b7100-bin-win-cuda-13.1-x64.zip`,
/// `cudart-llama-bin-win-cuda-12.4-x64.zip`, `llama-b7100-bin-win-vulkan-x64.zip`,
/// `llama-b7100-bin-win-cpu-x64.zip`, `llama-b7100-bin-win-cpu-arm64.zip`,
/// `llama-b7100-bin-win-hip-radeon-x64.zip`, `llama-b7100-bin-win-sycl-x64.zip`,
/// `llama-b7100-bin-macos-arm64.zip`, `llama-b7100-bin-macos-x64.zip`,
/// `llama-b7100-bin-ubuntu-x64.zip`, `llama-b7100-bin-ubuntu-vulkan-x64.zip`.
///
/// Rules (x64 assumed except macOS, where `apple` GPU means arm64):
/// - Windows + Nvidia: the `llama-*-bin-win-cuda-<ver>-x64.zip` with the highest CUDA version
///   (compare versions numerically: 13.1 > 12.10 > 12.4), plus `cudart-llama-bin-win-cuda-<same ver>-x64.zip`
///   in `extra` when present.
/// - Windows + Amd or Intel: `win-vulkan-x64`.
/// - Windows + None: `win-cpu-x64`.
/// - macOS + Apple: `macos-arm64`; macOS otherwise: `macos-x64`.
/// - Linux + Nvidia/Amd/Intel: `ubuntu-vulkan-x64`; Linux + None: `ubuntu-x64`.
///
/// Only names that start with `llama-` and end with `.zip` count as main builds.
/// Returns `None` when no asset matches.
pub fn choose_llamacpp_asset(assets: &[ReleaseAsset], os: Os, gpu: GpuVendor) -> Option<LlamaCppAssets> {
    // Helper to parse CUDA version from a name like "...cuda-12.4-x64..."
    let parse_cuda_version = |name: &str| -> Option<Vec<u32>> {
        if let Some(start) = name.find("cuda-") {
            let rest = &name[start + 5..];
            if let Some(end) = rest.find("-x64") {
                let ver_str = &rest[..end];
                return Some(
                    ver_str
                        .split('.')
                        .filter_map(|s| s.parse::<u32>().ok())
                        .collect(),
                );
            }
        }
        None
    };

    // Main candidates: "llama-...-bin-..." archives. Windows builds are .zip; macOS and Linux
    // moved from .zip to .tar.gz in 2026. A ".zip" suffix below also accepts the .tar.gz twin.
    let main_candidates: Vec<&ReleaseAsset> = assets
        .iter()
        .filter(|a| a.name.starts_with("llama-") && a.name.contains("-bin-") && is_archive(&a.name))
        .collect();
    let find = |suffix: &str| {
        let stem = suffix.trim_end_matches(".zip");
        main_candidates
            .iter()
            .find(|a| a.name.ends_with(suffix) || a.name.ends_with(&format!("{stem}.tar.gz")))
            .map(|a| LlamaCppAssets { main: (*a).clone(), extra: vec![] })
    };

    // Filter extra candidates (cudart zips)
    let cudart_candidates: Vec<&ReleaseAsset> = assets
        .iter()
        .filter(|a| a.name.starts_with("cudart-llama-bin-win-cuda-") && a.name.ends_with("-x64.zip"))
        .collect();

    match os {
        Os::Windows => match gpu {
            GpuVendor::Nvidia => {
                // Find best CUDA version among main candidates
                let mut best: Option<(&ReleaseAsset, Vec<u32>)> = None;
                for asset in &main_candidates {
                    if let Some(ver) = parse_cuda_version(&asset.name) {
                        match &best {
                            Some((_, current_ver)) => {
                                // Compare lexicographically as numbers
                                if ver > *current_ver {
                                    best = Some((asset, ver));
                                }
                            }
                            None => {
                                best = Some((asset, ver));
                            }
                        }
                    }
                }

                if let Some((main_asset, cuda_ver)) = best {
                    // Find matching cudart extra asset
                    let cuda_ver_str = cuda_ver.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(".");
                    let expected_cudart_name = format!("cudart-llama-bin-win-cuda-{cuda_ver_str}-x64.zip");
                    let extra: Vec<ReleaseAsset> = cudart_candidates
                        .iter()
                        .filter(|a| a.name == expected_cudart_name)
                        .map(|a| (**a).clone())
                        .collect();

                    Some(LlamaCppAssets {
                        main: (*main_asset).clone(),
                        extra,
                    })
                } else {
                    None
                }
            }
            GpuVendor::Amd | GpuVendor::Intel => {
                find("-win-vulkan-x64.zip")
            }
            GpuVendor::None => {
                find("-win-cpu-x64.zip")
            }
            _ => None, // Apple GPU on Windows not specified in rules
        },
        Os::Macos => match gpu {
            GpuVendor::Apple => {
                find("-macos-arm64.zip")
            }
            _ => {
                find("-macos-x64.zip")
            }
        },
        Os::Linux => match gpu {
            GpuVendor::Nvidia | GpuVendor::Amd | GpuVendor::Intel => {
                find("-ubuntu-vulkan-x64.zip")
            }
            GpuVendor::None => {
                find("-ubuntu-x64.zip")
            }
            _ => None,
        },
    }
}

/// Fetch the latest release of a GitHub repo (`owner/name`).
pub async fn latest_github_release(repo: &str) -> Result<Release> {
    let v = github_get(&format!("https://api.github.com/repos/{repo}/releases/latest")).await?;
    Ok(release_from_json(&v))
}

/// The newest release to install for an engine. llama.cpp publishes every build (`b12859`) as a
/// prerelease and its "latest" release is not a build at all (2026-11: `v1.1.0`, holding only
/// `nightly-tag.txt`), so for it the newest `b<number>` release with assets wins.
pub async fn latest_engine_release(repo: &str) -> Result<Release> {
    if repo != "ggml-org/llama.cpp" {
        return latest_github_release(repo).await;
    }
    let list = github_get(&format!("https://api.github.com/repos/{repo}/releases?per_page=20")).await?;
    pick_build_release(&list).ok_or_else(|| Error::Other(format!("no b<number> release with files in {repo}")))
}

async fn github_get(url: &str) -> Result<serde_json::Value> {
    let client = reqwest::Client::builder().user_agent("anvil-app").build()?;
    let resp = client.get(url).send().await?;
    if !resp.status().is_success() {
        return Err(Error::Http(format!("{} returned {}", url, resp.status())));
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

/// From a GitHub release list (newest first), the first non-draft `b<number>` release with assets.
pub fn pick_build_release(list: &serde_json::Value) -> Option<Release> {
    list.as_array()?
        .iter()
        .filter(|v| !v["draft"].as_bool().unwrap_or(false))
        .map(release_from_json)
        .find(|r| {
            r.tag.len() > 1 && r.tag.starts_with('b') && r.tag[1..].chars().all(|c| c.is_ascii_digit()) && !r.assets.is_empty()
        })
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
    let got = format!("{:x}", Sha256::digest(&body));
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

/// Extract a zip into `dest` (created if missing). Rejects entries that would escape `dest`.
pub fn extract_zip(zip_path: &Path, dest: &Path) -> Result<usize> {
    let file = std::fs::File::open(zip_path)?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| Error::Parse(e.to_string()))?;
    std::fs::create_dir_all(dest)?;
    let mut count = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| Error::Parse(e.to_string()))?;
        let Some(rel) = entry.enclosed_name() else {
            return Err(Error::Invalid(format!("unsafe path in zip: {}", entry.name())));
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
        assert_eq!(name(Os::Macos, GpuVendor::None).as_deref(), Some("llama-b12859-bin-macos-x64.tar.gz"));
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
        ReleaseAsset { name: name.into(), url: format!("https://example.invalid/{name}"), size: 1 }
    }

    fn release() -> Vec<ReleaseAsset> {
        [
            "cudart-llama-bin-win-cuda-12.4-x64.zip",
            "cudart-llama-bin-win-cuda-13.1-x64.zip",
            "llama-b7100-bin-macos-arm64.zip",
            "llama-b7100-bin-macos-x64.zip",
            "llama-b7100-bin-ubuntu-vulkan-x64.zip",
            "llama-b7100-bin-ubuntu-x64.zip",
            "llama-b7100-bin-win-cpu-arm64.zip",
            "llama-b7100-bin-win-cpu-x64.zip",
            "llama-b7100-bin-win-cuda-12.4-x64.zip",
            "llama-b7100-bin-win-cuda-13.1-x64.zip",
            "llama-b7100-bin-win-hip-radeon-x64.zip",
            "llama-b7100-bin-win-sycl-x64.zip",
            "llama-b7100-bin-win-vulkan-x64.zip",
            "llama-b7100-xcframework.zip.sha256",
        ]
        .iter()
        .map(|n| a(n))
        .collect()
    }

    #[test]
    fn windows_nvidia_takes_newest_cuda_and_its_runtime() {
        let pick = choose_llamacpp_asset(&release(), Os::Windows, GpuVendor::Nvidia).unwrap();
        assert_eq!(pick.main.name, "llama-b7100-bin-win-cuda-13.1-x64.zip");
        assert_eq!(pick.extra.len(), 1);
        assert_eq!(pick.extra[0].name, "cudart-llama-bin-win-cuda-13.1-x64.zip");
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
        assert_eq!(name(Os::Windows, GpuVendor::Amd).as_deref(), Some("llama-b7100-bin-win-vulkan-x64.zip"));
        assert_eq!(name(Os::Windows, GpuVendor::Intel).as_deref(), Some("llama-b7100-bin-win-vulkan-x64.zip"));
        assert_eq!(name(Os::Windows, GpuVendor::None).as_deref(), Some("llama-b7100-bin-win-cpu-x64.zip"));
        assert_eq!(name(Os::Macos, GpuVendor::Apple).as_deref(), Some("llama-b7100-bin-macos-arm64.zip"));
        assert_eq!(name(Os::Macos, GpuVendor::None).as_deref(), Some("llama-b7100-bin-macos-x64.zip"));
        assert_eq!(name(Os::Linux, GpuVendor::Nvidia).as_deref(), Some("llama-b7100-bin-ubuntu-vulkan-x64.zip"));
        assert_eq!(name(Os::Linux, GpuVendor::None).as_deref(), Some("llama-b7100-bin-ubuntu-x64.zip"));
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
        assert!(install_plan(EngineKind::MlxLm, Os::Windows).command.is_none());
        assert!(install_plan(EngineKind::Msty, Os::Windows).command.is_none(), "the winget package is the old 1.x app");
    }
}

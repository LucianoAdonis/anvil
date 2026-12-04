//! MLX-LM on the Tauri side: install or update it (the command is shown first), read its
//! version, list and download MLX model folders, and the curated MLX suggestions. The logic is in
//! `anvil_core::engines::mlx` and `anvil_core::library::mlx`; this file runs processes and
//! network calls on top of it.

use std::path::Path;
use std::time::Duration;

use anvil_core::engines::install;
use anvil_core::engines::mlx::{self, MlxEnv};
use anvil_core::engines::model_ops::EngineLocalModel;
use anvil_core::engines::EngineKind;
use anvil_core::hardware;
use anvil_core::hf;
use anvil_core::library::{catalog::FitLabel, fit, hub, mlx as lib};
use anvil_core::{Error, Result};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::commands::JobProgress;
use crate::AppState;

/// The Python an installed `mlx_lm.server` runs with (its shebang), or `None`.
fn install_python(exe: &str) -> Option<String> {
    let line = mlx::read_shebang(Path::new(exe))?;
    mlx::shebang_python(&line)
}

/// The installed mlx-lm version, read with the install's own Python.
pub fn installed_version(exe: &str) -> Option<String> {
    let py = install_python(exe)?;
    let args = mlx::version_args();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    crate::commands::run_version(&py, &args, Duration::from_secs(30)).and_then(|out| mlx::parse_version(&out))
}

/// The latest mlx-lm on PyPI.
pub async fn latest_version() -> Result<String> {
    let body = reqwest::Client::builder().user_agent("anvil-app").build()?.get(mlx::PYPI_URL).timeout(Duration::from_secs(15)).send().await?.error_for_status()?.text().await?;
    mlx::parse_pypi_latest(&body).ok_or_else(|| Error::Parse("PyPI did not name a version for mlx-lm".into()))
}

/// The command Install (or Update, when it is installed) runs on this Mac, and the plan it
/// comes from. Shown on the card before anything runs.
pub fn command_here(engines_dir: &Path) -> (Option<Vec<String>>, anvil_core::engines::install::InstallPlan, Option<String>) {
    let env: MlxEnv = mlx::probe();
    let plan = mlx::install_plan(&env);
    let inst = install::find_installation(EngineKind::MlxLm, engines_dir);
    if let Some(exe) = inst.path {
        let py = install_python(&exe).unwrap_or_default();
        let cmd = mlx::update_command(mlx::origin(&py), &env, &py);
        return (cmd, plan, Some(exe));
    }
    (plan.command.clone(), plan, None)
}

/// The command that installs a chosen mlx-lm version over the installed one (`latest` lifts a
/// pin and follows updates again), or why there is none.
fn version_command_here(engines_dir: &Path, version: &str) -> Result<Vec<String>> {
    let wanted = if version == "latest" { None } else { Some(version) };
    if let Some(v) = wanted {
        mlx::check_version(v).map_err(Error::Invalid)?;
    }
    let inst = install::find_installation(EngineKind::MlxLm, engines_dir);
    let exe = inst.path.ok_or_else(|| Error::Other("install MLX-LM first; then a version can be picked".into()))?;
    let py = install_python(&exe).unwrap_or_default();
    let origin = mlx::origin(&py);
    mlx::version_command(origin, &mlx::probe(), &py, wanted).ok_or_else(|| {
        Error::Other(match origin {
            mlx::MlxOrigin::Homebrew => "MLX-LM came from Homebrew, which keeps one version of it; install it with uv to pick a version".into(),
            _ => format!("Anvil cannot tell how MLX-LM at {exe} was installed, so it cannot change its version"),
        })
    })
}

/// The version uv pinned mlx-lm to, when it was installed with uv and pinned.
pub fn pinned_version(engines_dir: &Path) -> Option<String> {
    let exe = install::find_installation(EngineKind::MlxLm, engines_dir).path?;
    let py = install_python(&exe)?;
    if mlx::origin(&py) != mlx::MlxOrigin::Uv {
        return None;
    }
    let uv = mlx::probe().uv?;
    let out = std::process::Command::new(uv).args(["tool", "list", "--show-version-specifiers"]).stdin(std::process::Stdio::null()).output().ok()?;
    mlx::parse_uv_pin(&String::from_utf8_lossy(&out.stdout))
}

/// mlx-lm versions on PyPI, newest first, as releases to pick from.
pub async fn releases() -> Result<Vec<install::ReleaseSummary>> {
    let body = reqwest::Client::builder().user_agent("anvil-app").build()?.get(mlx::PYPI_URL).timeout(Duration::from_secs(15)).send().await?.error_for_status()?.text().await?;
    Ok(mlx::parse_pypi_versions(&body)
        .into_iter()
        .map(|v| install::ReleaseSummary { notes_url: format!("https://github.com/ml-explore/mlx-lm/releases/tag/v{v}"), tag: v, published_at: None })
        .collect())
}

#[derive(Serialize)]
pub struct MlxVersionState {
    installed: Option<String>,
    /// The version uv holds it at; `None` when it follows updates (or pip, which cannot pin).
    pinned: Option<String>,
    origin: Option<mlx::MlxOrigin>,
    /// False for Homebrew and unknown installs: Anvil cannot pick their version.
    can_choose: bool,
}

/// The installed mlx-lm version, its pin and whether Anvil can change it.
#[tauri::command]
pub async fn mlx_version_state(state: State<'_, AppState>) -> Result<MlxVersionState> {
    let dir = state.store.engines_dir();
    tokio::task::spawn_blocking(move || {
        let Some(exe) = install::find_installation(EngineKind::MlxLm, &dir).path else {
            return MlxVersionState { installed: None, pinned: None, origin: None, can_choose: false };
        };
        let origin = install_python(&exe).map(|p| mlx::origin(&p));
        MlxVersionState {
            installed: installed_version(&exe),
            pinned: pinned_version(&dir),
            can_choose: matches!(origin, Some(mlx::MlxOrigin::Uv | mlx::MlxOrigin::Pipx | mlx::MlxOrigin::Pip)),
            origin,
        }
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))
}

/// Install or update MLX-LM as a job: run the per-user command, stream its output, then check
/// that `mlx_lm.server` is found and read its version. `version` installs that release over the
/// installed one instead (`latest` goes back to following updates).
pub async fn install(app: &AppHandle, job: u64, engines_dir: std::path::PathBuf, version: Option<String>) -> Result<Option<String>> {
    let progress = |msg: String| {
        let _ = app.emit("job://progress", JobProgress { job, kind: "install", data: msg });
    };
    let dir = engines_dir.clone();
    let (cmd, plan, installed) = match version {
        Some(v) => {
            let dir2 = dir.clone();
            let cmd = tokio::task::spawn_blocking(move || version_command_here(&dir2, &v)).await.map_err(|e| Error::Other(e.to_string()))??;
            let (_, plan, installed) = tokio::task::spawn_blocking(move || command_here(&dir)).await.map_err(|e| Error::Other(e.to_string()))?;
            (Some(cmd), plan, installed)
        }
        None => tokio::task::spawn_blocking(move || command_here(&dir)).await.map_err(|e| Error::Other(e.to_string()))?,
    };
    for n in &plan.notes {
        progress(format!("Checked: {n}"));
    }
    let Some(cmd) = cmd else {
        return Err(Error::Other(match (&installed, &plan.manual) {
            (Some(exe), _) => format!("MLX-LM is installed at {exe}, but Anvil cannot tell how; update it the way you installed it"),
            (None, Some(manual)) => format!("{} Run: {manual}", plan.summary),
            (None, None) => plan.summary.clone(),
        }));
    };
    progress(format!("Running: {}", cmd.join(" ")));
    let out = tokio::task::spawn_blocking(move || {
        let mut c = std::process::Command::new(&cmd[0]);
        c.args(&cmd[1..]).stdin(std::process::Stdio::null());
        c.output().map(|o| (o, cmd))
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
    .map_err(|e| Error::Other(format!("could not start the installer: {e}")))?;
    let (o, cmd) = out;
    let text = format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
    for line in text.lines().filter(|l| !l.trim().is_empty()).rev().take(25).collect::<Vec<_>>().into_iter().rev() {
        progress(line.to_string());
    }
    if !o.status.success() {
        let last = text.lines().filter(|l| !l.trim().is_empty()).last().unwrap_or("").to_string();
        return Err(Error::Other(format!("{} exited with {}: {last}", Path::new(&cmd[0]).file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default(), o.status)));
    }
    let dir = engines_dir.clone();
    let found = tokio::task::spawn_blocking(move || {
        let inst = install::find_installation(EngineKind::MlxLm, &dir);
        inst.path.map(|p| {
            let v = installed_version(&p);
            (p, v)
        })
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?;
    match found {
        Some((path, version)) => {
            let v = version.clone().unwrap_or_else(|| "unknown version".into());
            progress(format!("MLX-LM {v} is ready: {path}"));
            Ok(version)
        }
        None => Err(Error::Other("The installer finished, but mlx_lm.server is not in ~/.local/bin, Homebrew or ~/Library/Python/3.x/bin. Open a new Terminal and run `which mlx_lm.server`, then report the path".into())),
    }
}

/// MLX model folders in the shared models folder, as the engine's Models drawer lists them.
/// Unfinished downloads are left out. A folder counts as loaded when an MLX-LM server Anvil
/// started serves it, or a running server lists it as loaded.
pub async fn local_models(state: &AppState) -> Result<Vec<EngineLocalModel>> {
    let models_dir = state.store.models_dir();
    let found = tokio::task::spawn_blocking(move || lib::scan(&models_dir)).await.map_err(|e| Error::Other(e.to_string()))?;
    let managed: Vec<String> = state.running.records().into_iter().filter(|r| r.alive && r.engine == EngineKind::MlxLm).filter_map(|r| r.profile.map(|p| p.model)).collect();
    let detected = crate::engine_extras::detect_all(state).await.unwrap_or_default();
    let served: Vec<String> = detected.iter().filter(|d| d.kind == EngineKind::MlxLm).flat_map(|d| d.models.iter().filter(|m| m.loaded).map(|m| m.id.clone())).collect();
    Ok(found
        .into_iter()
        .filter(|m| m.complete)
        .map(|m| {
            let loaded = managed.iter().any(|x| x == &m.path || x == &m.repo) || served.iter().any(|x| x == &m.path || x == &m.repo);
            EngineLocalModel {
                id: m.path.clone(),
                name: m.repo.clone(),
                size_bytes: Some(m.bytes),
                loaded,
                loaded_as: None,
                quantization: m.quant.as_ref().map(lib::quant_label),
                context_length: None,
                file_name: None,
                embedding: m.repo.to_ascii_lowercase().contains("embed"),
            }
        })
        .collect())
}

/// What a download of one MLX repo will fetch, shown before it starts.
#[derive(Serialize)]
pub struct MlxDownloadPlan {
    pub repo: String,
    /// The folder the model lands in.
    pub dest: String,
    pub files: usize,
    pub bytes: u64,
    /// Files already there (from an earlier, interrupted download), skipped.
    pub skipped: usize,
    /// From the repo's `config.json`, e.g. `4-bit (4.5 bpw)`.
    pub quantization: Option<String>,
    pub fit: Option<FitLabel>,
    /// Queued download ids (empty for a preview).
    pub queued: Vec<String>,
}

async fn plan_download(state: &AppState, repo: &str) -> Result<(MlxDownloadPlan, Vec<hf::HfFile>)> {
    let repo = repo.trim().to_string();
    let dest = lib::repo_dir(&state.store.models_dir(), &repo)?;
    let all = hf::list_all_files(&repo, None).await?;
    let files = lib::snapshot_files(&all);
    lib::check_listing(&repo, &files)?;
    let config = hf::fetch_text(&repo, "config.json", None).await.ok();
    let quant = config.as_deref().and_then(lib::parse_quant);
    let models_dir = state.store.models_dir();
    let todo: Vec<hf::HfFile> = files
        .iter()
        .filter(|f| lib::dest_for(&models_dir, &repo, &f.path).map(|d| !d.is_file()).unwrap_or(false))
        .cloned()
        .collect();
    let bytes: u64 = files.iter().map(|f| f.size).sum();
    let hw = tokio::task::spawn_blocking(hardware::detect).await.map_err(|e| Error::Other(e.to_string()))?;
    let settings = state.store.settings()?;
    let budget = fit::memory_budget(&hw, settings.unified_gpu_share);
    let plan = MlxDownloadPlan {
        repo,
        dest: dest.display().to_string(),
        files: files.len(),
        bytes,
        skipped: files.len() - todo.len(),
        quantization: quant.as_ref().map(lib::quant_label),
        fit: Some(lib::fit(bytes, budget.vram_bytes, budget.ram_bytes)),
        queued: vec![],
    };
    Ok((plan, todo))
}

/// Preview an MLX download: files, size, quantization and fit, without downloading.
#[tauri::command]
pub async fn mlx_download_plan(state: State<'_, AppState>, repo: String) -> Result<MlxDownloadPlan> {
    Ok(plan_download(&state, &repo).await?.0)
}

/// Download a whole MLX repo into `<models>/mlx/<owner>/<name>/` through the download queue
/// (resumable, shown on the Downloads page). Files already there are skipped.
#[tauri::command]
pub async fn mlx_download(app: AppHandle, state: State<'_, AppState>, repo: String) -> Result<MlxDownloadPlan> {
    queue_download(&app, &state, &repo).await
}

pub async fn queue_download(app: &AppHandle, state: &AppState, repo: &str) -> Result<MlxDownloadPlan> {
    let (mut plan, todo) = plan_download(state, repo).await?;
    for f in todo {
        let item = state.downloads.enqueue(
            app,
            crate::downloads_run::EnqueueRequest { repo: plan.repo.clone(), path: f.path.clone(), sha256: f.sha256.clone(), size: Some(f.size), mlx: true },
        )?;
        plan.queued.push(item.id);
    }
    log::info!("queued {} of {} files of {} ({} bytes)", plan.queued.len(), plan.files, plan.repo, plan.bytes);
    Ok(plan)
}

#[derive(Serialize)]
pub struct MlxSuggestionEntry {
    suggestion: lib::MlxSuggestion,
    fit: FitLabel,
    /// The folder is there and complete.
    downloaded: bool,
    /// The folder is there but a file is missing or unfinished.
    partial: bool,
    path: Option<String>,
}

/// The curated MLX downloads with fit for this Mac and what is already downloaded.
#[tauri::command]
pub async fn mlx_suggestions(state: State<'_, AppState>) -> Result<Vec<MlxSuggestionEntry>> {
    let hw = tokio::task::spawn_blocking(hardware::detect).await.map_err(|e| Error::Other(e.to_string()))?;
    let settings = state.store.settings()?;
    let budget = fit::memory_budget(&hw, settings.unified_gpu_share);
    let models_dir = state.store.models_dir();
    let local = tokio::task::spawn_blocking(move || lib::scan(&models_dir)).await.map_err(|e| Error::Other(e.to_string()))?;
    let data = hub::load(&state.store.root);
    Ok(lib::suggestions(&data)
        .into_iter()
        .map(|s| {
            let here = local.iter().find(|m| m.repo.eq_ignore_ascii_case(&s.repo));
            MlxSuggestionEntry {
                fit: lib::fit(s.bytes, budget.vram_bytes, budget.ram_bytes),
                downloaded: here.is_some_and(|m| m.complete),
                partial: here.is_some_and(|m| !m.complete),
                path: here.map(|m| m.path.clone()),
                suggestion: s,
            }
        })
        .collect())
}

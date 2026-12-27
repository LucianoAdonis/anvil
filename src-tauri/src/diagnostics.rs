//! Logs and crash notes, both kept in `<Anvil home>/logs` so a bug report can attach them.
//!
//! - `anvil.log`: the app log, rotated at 5 MB, keeping the last 5 files.
//! - `crash-<timestamp>.txt`: written by the panic hook. The release profile aborts on panic, so
//!   this note is the only trace a crash leaves.

use std::io::Write;
use std::path::{Path, PathBuf};

use std::sync::OnceLock;

use anvil_core::diagnostics::{self as diag, Section};
use anvil_core::store::StoreProblem;
use anvil_core::{Error, Result};
use serde::Serialize;
use tauri::State;
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

use crate::AppState;

pub const LOG_FILE_STEM: &str = "anvil";
const MAX_LOG_BYTES: u128 = 5 * 1024 * 1024;
const KEEP_LOG_FILES: usize = 5;

pub fn logs_dir(home: &Path) -> PathBuf {
    home.join("logs")
}

/// The log plugin: info and above to the rotating file, and to stdout in debug builds.
pub fn log_plugin<R: tauri::Runtime>(home: &Path) -> tauri::plugin::TauriPlugin<R> {
    let mut b = tauri_plugin_log::Builder::new()
        .clear_targets()
        .target(Target::new(TargetKind::Folder { path: logs_dir(home), file_name: Some(LOG_FILE_STEM.into()) }))
        .max_file_size(MAX_LOG_BYTES)
        .rotation_strategy(RotationStrategy::KeepSome(KEEP_LOG_FILES))
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .level(log::LevelFilter::Info)
        // Dependencies are chatty at info (HTTP pools, webview internals).
        .level_for("reqwest", log::LevelFilter::Warn)
        .level_for("hyper", log::LevelFilter::Warn)
        .level_for("tao", log::LevelFilter::Warn)
        .level_for("wry", log::LevelFilter::Warn);
    if cfg!(debug_assertions) {
        b = b.target(Target::new(TargetKind::Stdout));
    }
    b.build()
}

/// The text of a crash note. Kept free of paths beyond the panic location, so it can be pasted
/// into a public issue as is.
pub fn crash_note(version: &str, when: &str, message: &str, location: Option<&str>, backtrace: &str) -> String {
    format!(
        "Anvil crash note\n\
         version: {version}\n\
         os: {os} {arch}\n\
         time: {when}\n\
         panic: {message}\n\
         at: {location}\n\
         \n\
         Please attach this file (and logs/anvil.log) to an issue: https://github.com/LucianoAdonis/anvil/issues\n\
         \n\
         backtrace:\n{backtrace}\n",
        os = std::env::consts::OS,
        arch = std::env::consts::ARCH,
        location = location.unwrap_or("unknown"),
    )
}

fn panic_message(info: &std::panic::PanicHookInfo<'_>) -> String {
    if let Some(s) = info.payload().downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = info.payload().downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown panic payload".to_string()
    }
}

/// Write a crash note for every panic, then run the default hook (which prints to stderr).
pub fn install_panic_hook(home: &Path) {
    let dir = logs_dir(home);
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let now = chrono::Local::now();
        let message = panic_message(info);
        let location = info.location().map(|l| format!("{}:{}", l.file(), l.line()));
        let backtrace = std::backtrace::Backtrace::force_capture().to_string();
        let note = crash_note(env!("CARGO_PKG_VERSION"), &now.to_rfc3339(), &message, location.as_deref(), &backtrace);
        log::error!("panic: {message} at {}", location.as_deref().unwrap_or("unknown"));
        let _ = std::fs::create_dir_all(&dir);
        let name = format!("crash-{}.txt", now.format("%Y%m%d-%H%M%S"));
        // When logs/ cannot be written (a read-only or locked Anvil folder), use the temp folder.
        let written = std::fs::File::create(dir.join(&name)).and_then(|mut f| f.write_all(note.as_bytes())).is_ok();
        if !written {
            let alt = std::env::temp_dir().join(format!("anvil-{name}"));
            if let Ok(mut f) = std::fs::File::create(&alt) {
                let _ = f.write_all(note.as_bytes());
            }
        }
        default_hook(info);
    }));
}

/// Crash notes written since the previous start, found once at start-up (see `note_start`).
static CRASHES_SINCE_LAST_START: OnceLock<Vec<String>> = OnceLock::new();

/// Record this start (`logs/last-start`) and remember the crash notes written after the
/// previous one, so the UI can say "Anvil closed unexpectedly last time".
pub fn note_start(home: &Path) {
    let dir = logs_dir(home);
    let marker = dir.join("last-start");
    let since = std::fs::metadata(&marker).and_then(|m| m.modified()).ok();
    let crashes = match since {
        Some(t) => diag::crashes_since(&dir, t).into_iter().map(|p| p.display().to_string()).collect(),
        None => vec![],
    };
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(&marker, chrono::Local::now().to_rfc3339());
    let _ = CRASHES_SINCE_LAST_START.set(crashes);
}

#[derive(Serialize)]
pub struct DiagnosticsInfo {
    /// The logs folder and the app log in it (native separators).
    logs_dir: String,
    log_file: String,
    /// Crash notes written since the previous start, newest first.
    recent_crashes: Vec<String>,
    /// Store files that could not be read (a reset settings.json, skipped profiles or results).
    problems: Vec<StoreProblem>,
}

/// Inspect saved local records without repair or exposure of filenames and contents.
#[tauri::command]
pub async fn audit_data(state: State<'_, AppState>) -> Result<anvil_core::store::audit::Audit> {
    let root = state.store.root.clone();
    tokio::task::spawn_blocking(move || anvil_core::store::audit::audit(&root))
        .await
        .map_err(|_| Error::Other("Could not complete the local data check".into()))
}

#[tauri::command]
pub fn diagnostics_info(state: State<'_, AppState>) -> DiagnosticsInfo {
    let dir = state.store.logs_dir();
    DiagnosticsInfo {
        log_file: dir.join(format!("{LOG_FILE_STEM}.log")).display().to_string(),
        logs_dir: dir.display().to_string(),
        recent_crashes: CRASHES_SINCE_LAST_START.get().cloned().unwrap_or_default(),
        problems: state.store.problems(),
    }
}

/// A line from the UI (render errors, unhandled rejections, failed commands) for anvil.log.
#[tauri::command]
pub fn log_frontend(level: String, message: String) {
    let message: String = message.chars().take(4000).collect();
    match level.as_str() {
        "error" => log::error!(target: "ui", "{message}"),
        "warn" => log::warn!(target: "ui", "{message}"),
        _ => log::info!(target: "ui", "{message}"),
    }
}

#[derive(Serialize)]
pub struct DiagnosticsBundle {
    /// The file written under `<home>/exports`.
    path: String,
    /// The same Markdown, for the clipboard.
    text: String,
}

/// Write `exports/anvil-diagnostics-<time>.md`: version, machine, engines, settings, run
/// records, log tails and recent crash notes, with the home folder, install id and remote hosts
/// removed.
#[tauri::command]
pub async fn diagnostics_bundle(state: State<'_, AppState>) -> Result<DiagnosticsBundle> {
    let store = state.store.clone();
    let mut sections = vec![Section::text(
        "App",
        format!("Anvil {} on {} {}", env!("CARGO_PKG_VERSION"), std::env::consts::OS, std::env::consts::ARCH),
    )];
    let hw = tokio::task::spawn_blocking(anvil_core::hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
    let gpus: Vec<String> = hw.gpus.iter().map(|g| serde_json::to_string(g).unwrap_or_default()).collect();
    sections.push(Section::text(
        "Hardware",
        format!(
            "- OS: {} {}\n- CPU: {} ({} cores, {} threads)\n- RAM: {:.1} GB ({:.1} GB free)\n- GPUs: {}",
            hw.os,
            hw.os_version.clone().unwrap_or_default(),
            hw.cpu_brand,
            hw.cpu_cores,
            hw.cpu_threads,
            hw.ram_total_bytes as f64 / 1e9,
            hw.ram_available_bytes as f64 / 1e9,
            if gpus.is_empty() { "none detected".into() } else { gpus.join("; ") }
        ),
    ));
    let detected = crate::engine_extras::sweep(&state).await.unwrap_or_default();
    let engines: Vec<String> = detected
        .iter()
        .map(|e| {
            format!(
                "- {:?} {} at {}{}{}",
                e.kind,
                e.version.clone().unwrap_or_else(|| "(version unknown)".into()),
                diag::hide_remote_host(&e.base_url),
                if e.running { "" } else { " (not running)" },
                e.note.as_ref().map(|n| format!(": {n}")).unwrap_or_default()
            )
        })
        .collect();
    sections.push(Section::text("Engines", engines.join("\n")));
    let active = anvil_core::engines::builds::active_server(&store.engines_dir(), &anvil_core::engines::builds::build_folders());
    sections.push(Section::text("llama.cpp build", active.map(|p| p.display().to_string()).unwrap_or_else(|| "none active".into())));
    let settings = store.settings().unwrap_or_default();
    sections.push(Section::code("Settings", serde_json::to_string_pretty(&diag::settings_for_report(&settings)).unwrap_or_default()));
    let problems = store.problems();
    if !problems.is_empty() {
        let lines: Vec<String> = problems.iter().map(|p| format!("- {}: {}", p.file, p.error)).collect();
        sections.push(Section::text("Unreadable files", lines.join("\n")));
    }
    let runs = crate::commands::runs_from(&state, &detected);
    let runs: Vec<serde_json::Value> = runs
        .iter()
        .map(|r| {
            serde_json::json!({
                "key": r.key, "engine": r.engine, "base_url": diag::hide_remote_host(&r.base_url), "state": r.state,
                "pid": r.pid, "exit_code": r.exit_code, "started_at": r.started_at, "command": r.command,
                "note": r.note, "loaded_models": r.loaded_models, "version": r.version,
            })
        })
        .collect();
    sections.push(Section::code("Engine runs", serde_json::to_string_pretty(&runs).unwrap_or_default()));
    let logs = store.logs_dir();
    sections.push(Section::code("anvil.log (last 200 lines)", anvil_core::store::tail_lines(&logs.join(format!("{LOG_FILE_STEM}.log")), 200).join("\n")));
    let mut engine_logs: Vec<PathBuf> = std::fs::read_dir(&logs)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let n = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            n.ends_with(".log") && !n.starts_with(LOG_FILE_STEM)
        })
        .collect();
    engine_logs.sort();
    for p in engine_logs.iter().take(12) {
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        sections.push(Section::code(format!("{name} (last 60 lines)"), anvil_core::store::tail_lines(p, 60).join("\n")));
    }
    for p in diag::crash_notes(&logs).iter().take(3) {
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        sections.push(Section::code(format!("Crash note {name}"), std::fs::read_to_string(p).unwrap_or_default()));
    }
    let text = diag::report_markdown(&sections, dirs_home().as_deref());
    let dir = store.root.join("exports");
    std::fs::create_dir_all(&dir).map_err(|e| Error::io_at(&dir, e))?;
    let path = dir.join(format!("anvil-diagnostics-{}.md", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    std::fs::write(&path, &text).map_err(|e| Error::io_at(&path, e))?;
    log::info!("wrote diagnostics file {}", path.display());
    Ok(DiagnosticsBundle { path: path.display().to_string(), text })
}

fn dirs_home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).filter(|p| !p.as_os_str().is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crash_note_has_the_essentials() {
        let n = crash_note("0.4.0", "2026-11-30T10:00:00+00:00", "boom", Some("src/x.rs:3"), "frame 0");
        assert!(n.contains("version: 0.4.0"));
        assert!(n.contains("panic: boom"));
        assert!(n.contains("at: src/x.rs:3"));
        assert!(n.contains("frame 0"));
        assert!(n.contains(std::env::consts::OS));
    }

    #[test]
    fn crash_note_without_location() {
        assert!(crash_note("1", "t", "m", None, "").contains("at: unknown"));
    }

    #[test]
    fn logs_live_under_home() {
        assert_eq!(logs_dir(Path::new("/h/Anvil")), Path::new("/h/Anvil").join("logs"));
    }
}

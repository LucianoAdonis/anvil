//! Self-update through the Tauri updater plugin.
//!
//! The UI calls `check_for_updates` at startup, every 6 hours and from Settings > About. A found
//! update is downloaded in the background and kept in memory; `install_update` applies it only
//! when no job (install, download, benchmark, chat) is running, so an update never cuts work off.
//! The signed `latest.json` comes from the GitHub release (see .github/workflows/release.yml).

use std::sync::Mutex;

use anvil_core::{Error, Result};
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::AppState;

#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<(Update, Vec<u8>)>>);

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

fn info(u: &Update) -> UpdateInfo {
    UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    }
}

fn err(e: impl std::fmt::Display) -> Error {
    Error::Other(format!("update: {e}"))
}

/// Check the release feed. Returns the update once it is downloaded and ready to install, or
/// `None` when Anvil is current.
#[tauri::command]
pub async fn check_for_updates(app: AppHandle, pending: State<'_, PendingUpdate>) -> Result<Option<UpdateInfo>> {
    let Some(update) = app.updater().map_err(err)?.check().await.map_err(err)? else {
        log::info!("update check: Anvil {} is current", app.package_info().version);
        return Ok(None);
    };
    if let Some((ready, _)) = pending.0.lock().unwrap().as_ref() {
        if ready.version == update.version {
            return Ok(Some(info(ready)));
        }
    }
    log::info!("update check: {} available, downloading", update.version);
    let bytes = update.download(|_, _| {}, || {}).await.map_err(err)?;
    log::info!("update {} downloaded ({} bytes)", update.version, bytes.len());
    let out = info(&update);
    *pending.0.lock().unwrap() = Some((update, bytes));
    Ok(Some(out))
}

/// How many jobs are running; the UI keeps "Update ready" disabled while this is above zero.
#[tauri::command]
pub fn jobs_active(state: State<'_, AppState>) -> usize {
    state.jobs.active()
}

/// Install the downloaded update. Refuses while a job runs. Engines Anvil started are stopped
/// first, unless Settings keeps them running. On Windows the installer closes and reopens Anvil; on
/// macOS the UI calls `relaunch()` (plugin-process) when this returns.
#[tauri::command]
pub async fn install_update(state: State<'_, AppState>, pending: State<'_, PendingUpdate>) -> Result<()> {
    let active = state.jobs.active();
    if active > 0 {
        return Err(Error::Invalid(format!("{active} job(s) still running; the update waits until they finish")));
    }
    let (update, bytes) = pending.0.lock().unwrap().take().ok_or_else(|| Error::Invalid("no update is ready".into()))?;
    log::info!("installing update {}", update.version);
    state.running.close(false);
    update.install(bytes).map_err(err)?;
    Ok(())
}

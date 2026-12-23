//! Smaller app commands: the macOS GPU memory limit, dismissed tips, and the command preview
//! shown before the Benchmarks page loads a model.

use std::path::Path;

use anvil_core::engines::start_guard::StartDecision;
use anvil_core::engines::{install, model_ops, EngineKind};
use anvil_core::gpu_limit::{self, GpuLimit};
use anvil_core::store::DismissedTip;
use anvil_core::{Error, Result};
use tauri::State;

use crate::AppState;

/// This Mac's GPU memory limit and the suggested raise, or `None` on other systems. Anvil only
/// shows the `sudo sysctl` command; it never runs it.
#[tauri::command]
pub async fn gpu_memory_limit() -> Result<Option<GpuLimit>> {
    tokio::task::spawn_blocking(gpu_limit::detect_here)
    .await
    .map_err(|e| Error::Other(e.to_string()))
}

/// Save a file the user asked for (a result card, exported results) to Downloads, or to Anvil's
/// exports folder when Downloads is not writable. Returns where it went.
#[tauri::command]
pub async fn export_save(state: State<'_, AppState>, name: String, bytes: Vec<u8>) -> Result<String> {
    let fallback = state.store.root.join("exports");
    tokio::task::spawn_blocking(move || anvil_core::exports::save_for_user(&fallback, &name, &bytes))
        .await
        .map_err(|e| Error::Other(e.to_string()))?
        .map(|p| p.display().to_string())
}

#[tauri::command]
pub fn tips_dismissed(state: State<'_, AppState>) -> Result<Vec<DismissedTip>> {
    Ok(state.store.settings()?.dismissed_tips)
}

#[tauri::command]
pub fn tip_dismiss(state: State<'_, AppState>, id: String, title: String) -> Result<Vec<DismissedTip>> {
    Ok(state.store.update_settings(|s| s.dismiss_tip(&id, &title))?.dismissed_tips)
}

/// Bring one dismissed tip back, or all of them when `id` is `None`.
#[tauri::command]
pub fn tips_restore(state: State<'_, AppState>, id: Option<String>) -> Result<Vec<DismissedTip>> {
    Ok(state.store.update_settings(|s| {
        s.restore_tips(id.as_deref());
    })?
    .dismissed_tips)
}

/// What `model_load` will run for this engine, model and context, without running it. For
/// llama.cpp and MLX-LM this is the line the start spawns (`model_ops::spawn_argv`) on the port
/// the start guard would pick (or `port`, after "Use port N"; `replace`, after "Replace");
/// nothing when the model is already served.
#[tauri::command]
pub async fn model_load_preview(state: State<'_, AppState>, kind: EngineKind, model: String, context: Option<u64>, port: Option<u16>, replace: Option<bool>, own_server: Option<bool>) -> Result<Vec<String>> {
    match kind {
        EngineKind::LmStudio | EngineKind::Ollama => model_ops::load_steps(kind, &model, context)
            .ok_or_else(|| Error::Invalid(format!("'{model}' is not a model name {} accepts", kind.display_name()))),
        EngineKind::LlamaCpp | EngineKind::MlxLm => {
            if kind == EngineKind::LlamaCpp && !Path::new(&model).is_file() {
                return Err(Error::Invalid(format!("{model} is not a file in the library")));
            }
            let inst = install::find_installation(kind, &state.store.engines_dir());
            let exe = inst.path.ok_or_else(|| Error::Other(format!("{} is not installed", kind.display_name())))?;
            let mut profile = crate::commands::quick_profile(&state, kind, Some(model), port, context, None);
            // llama.cpp into the router (what model_load does without a port or own_server).
            if kind == EngineKind::LlamaCpp && port.is_none() && !own_server.unwrap_or(false) && !replace.unwrap_or(false) {
                if let Some(plan) = crate::router_run::plan(&state, &profile).await {
                    return Ok(plan.steps);
                }
            }
            let pf = crate::engine_guard::preflight(&state, &profile, replace.unwrap_or(kind == EngineKind::MlxLm)).await?;
            match pf.decision {
                StartDecision::Start { port, .. } | StartDecision::Replace { port, .. } => {
                    profile.port = Some(port);
                    Ok(vec![model_ops::serve_line(&exe, &profile.with_auto_mmproj(None), None)?])
                }
                StartDecision::Reuse { .. } | StartDecision::Load { .. } => Ok(vec![]),
                StartDecision::Refuse { reason, .. } => Err(Error::Other(reason)),
            }
        }
        _ => Err(Error::Invalid(format!("Anvil cannot load models into {} yet", kind.display_name()))),
    }
}

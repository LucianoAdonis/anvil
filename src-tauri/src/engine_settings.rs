//! What a running engine applied, next to the profile Anvil started it with ("What the engine
//! applied" in the engine status panel). The reads are short and best effort: llama.cpp `/props`
//! and `/slots` plus the console Anvil keeps for a run it started, Ollama `/api/ps`, LM Studio
//! `/api/v1/models` (or `/api/v0/models` before LM Studio 0.4). Parsing and the comparison live
//! in `anvil_core::engines::effective`.

use std::path::Path;
use std::time::Duration;

use anvil_core::engines::effective::{self, Applied, Estimate, Reported};
use anvil_core::engines::runstate::{same_endpoint, ManagedRecord};
use anvil_core::engines::{detect, EngineKind};
use anvil_core::library::{fit, gguf, scan};
use anvil_core::profiles::Profile;
use anvil_core::{hardware, Error, Result};
use serde::Deserialize;
use serde_json::Value;
use tauri::State;

use crate::AppState;

/// `GET url` as JSON; `None` for anything but a 2xx JSON answer.
pub(crate) async fn get_json(client: &reqwest::Client, url: &str, key: Option<&str>) -> Option<Value> {
    let mut req = client.get(url);
    if let Some(k) = key {
        req = req.bearer_auth(k);
    }
    let r = req.send().await.ok()?;
    if !r.status().is_success() {
        return None;
    }
    r.json::<Value>().await.ok()
}

/// The GGUF a run serves: the `-m`/`--model` argument it was started with, else the profile's
/// model when that is a file.
fn served_file(record: Option<&ManagedRecord>, profile: Option<&Profile>) -> Option<String> {
    let from_command = record.and_then(|r| r.command.windows(2).find(|w| w[0] == "-m" || w[0] == "--model").map(|w| w[1].clone()));
    from_command.or_else(|| profile.map(|p| p.model.clone())).filter(|m| m.to_ascii_lowercase().ends_with(".gguf") && Path::new(m).is_file())
}

/// Anvil's memory estimate for what the engine reports it set up (its context, KV type and
/// slots, falling back to the profile's), so "estimated" and "allocated" describe the same
/// setup. Only for llama.cpp-style engines with the GGUF on disk and a load log to compare with.
fn estimate_for(share: Option<f64>, file: &str, profile: Option<&Profile>, r: &Reported) -> Option<Estimate> {
    let path = Path::new(file);
    let info = gguf::read_gguf_header(path).ok()?;
    // A split model: the first part carries the size of all of them.
    let size = path
        .parent()
        .map(scan::scan_dir)
        .and_then(|files| files.into_iter().find(|f| Path::new(&f.path) == path).map(|f| f.model_size))
        .or_else(|| std::fs::metadata(path).ok().map(|m| m.len()))?;
    let context = r
        .context_total
        .or_else(|| match (r.context_per_slot, r.slots, r.kv_unified) {
            (Some(c), _, Some(true)) => Some(c),
            (Some(c), Some(s), _) => Some(c * s as u64),
            (Some(c), None, _) => Some(c),
            _ => None,
        })
        .or_else(|| profile.and_then(|p| p.total_context()))?;
    let kv = r.kv_k.clone().or_else(|| profile.and_then(|p| p.kv_cache.clone())).unwrap_or_else(|| "f16".into());
    let slots = r.slots.or_else(|| profile.and_then(|p| p.parallel)).unwrap_or(1);
    let budget = fit::memory_budget(&hardware::detect(), share);
    let input = fit::input_for_budget(&info, size, context, &kv, &budget, slots as u64)?;
    Some(Estimate { total_bytes: fit::estimate(&input).total_bytes })
}

#[derive(Deserialize)]
pub struct EffectiveRequest {
    pub engine: EngineKind,
    /// The server, as the run list shows it.
    pub base_url: String,
    /// The run key when Anvil started it: its profile and console are used. `None` for a server
    /// started elsewhere (only what it reports is listed).
    #[serde(default)]
    pub key: Option<String>,
    /// The loaded model, to pick the right entry on a server that holds several.
    #[serde(default)]
    pub model: Option<String>,
}

/// What the engine at `base_url` applied, row by row against the profile Anvil started it with:
/// match, mismatch, not reported or not applied, plus Anvil's memory estimate against what the
/// engine allocated when its load log has the buffer sizes.
#[tauri::command]
pub async fn engine_effective(state: State<'_, AppState>, req: EffectiveRequest) -> Result<Applied> {
    let base = req.base_url.trim().trim_end_matches('/').trim_end_matches("/v1").to_string();
    if base.is_empty() {
        return Err(Error::Invalid("no server address to read".into()));
    }
    let api_key = crate::engine_extras::key_for(&state, &base);
    let record = req.key.as_deref().and_then(|k| state.running.records().into_iter().find(|r| r.key == k && same_endpoint(&r.base_url, &base)));
    let profile = record.as_ref().and_then(|r| r.profile.clone());
    let client = detect::loopback_client(Duration::from_secs(3));
    let key = api_key.as_deref();
    let mut r = Reported::default();
    match req.engine {
        EngineKind::LlamaCpp | EngineKind::Llamafile | EngineKind::KoboldCpp => {
            if let Some(v) = get_json(&client, &format!("{base}/props"), key).await {
                effective::read_llama_props(&v, &mut r);
            }
            if let Some(v) = get_json(&client, &format!("{base}/slots"), key).await {
                effective::read_llama_slots(&v, &mut r);
            }
            if let Some(rec) = &record {
                effective::read_llama_log(&state.running.logs(&rec.key), &mut r);
            }
        }
        EngineKind::Ollama => {
            if let Some(v) = get_json(&client, &format!("{base}/api/ps"), key).await {
                let model = profile.as_ref().map(|p| p.model.clone()).filter(|m| !m.trim().is_empty()).or(req.model.clone());
                effective::read_ollama_ps(&v, model.as_deref(), &mut r);
            }
        }
        EngineKind::LmStudio => {
            // The instance Anvil loaded (its identifier or the id LM Studio gave it), else the model.
            let id = record.as_ref().and_then(|rec| rec.loaded.last().cloned());
            let model = profile.as_ref().map(|p| p.model.trim().to_string()).filter(|m| !m.is_empty()).or(req.model.clone());
            match get_json(&client, &format!("{base}/api/v1/models"), key).await {
                Some(v) => effective::read_lmstudio_v1(&v, id.as_deref(), model.as_deref(), &mut r),
                None => {
                    if let (Some(m), Some(v)) = (model.as_deref(), get_json(&client, &format!("{base}/api/v0/models"), key).await) {
                        effective::read_lmstudio_v0(&v, m, &mut r);
                    }
                }
            }
        }
        _ => {}
    }
    let engine = req.engine;
    let share = state.store.settings().ok().and_then(|s| s.unified_gpu_share);
    let file = served_file(record.as_ref(), profile.as_ref()).filter(|_| r.memory.is_some() && matches!(engine, EngineKind::LlamaCpp | EngineKind::Llamafile | EngineKind::KoboldCpp));
    tokio::task::spawn_blocking(move || {
        let estimate = file.and_then(|f| estimate_for(share, &f, profile.as_ref(), &r));
        effective::applied(engine, profile.as_ref(), &r, estimate.as_ref())
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))
}

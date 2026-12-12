//! What a running engine applied, next to the profile Anvil started it with ("What the engine
//! applied" in the engine status panel), and LM Studio's "Reload with this profile". The reads
//! are short and best effort: llama.cpp `/props` and `/slots` plus the console Anvil keeps for a
//! run it started, Ollama `/api/ps`, LM Studio `/api/v1/models` (or `/api/v0/models` before LM
//! Studio 0.4). Parsing and the comparison live in `anvil_core::engines::effective`.

use std::path::Path;
use std::time::Duration;

use anvil_core::engines::effective::{self, Applied, Estimate, Reported};
use anvil_core::engines::runstate::{same_endpoint, ManagedRecord};
use anvil_core::engines::{detect, install, model_ops, start_guard, EngineKind};
use anvil_core::library::{fit, gguf, scan};
use anvil_core::profiles::Profile;
use anvil_core::{hardware, Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::engines_run::StartedEngine;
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

/// `<base>/<path>?model=<id>&autoload=false`: a model's own endpoint through the llama.cpp
/// router, without loading a model that is not loaded.
fn router_url(base: &str, path: &str, id: &str) -> String {
    match reqwest::Url::parse_with_params(&format!("{base}/{path}"), &[("model", id), ("autoload", "false")]) {
        Ok(u) => u.to_string(),
        Err(_) => format!("{base}/{path}"),
    }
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
    /// A profile to compare with instead of the run's (the profile editor asking whether LM
    /// Studio holds its model with other settings).
    #[serde(default)]
    pub profile: Option<Profile>,
}

/// What the engine at `base_url` applied, row by row against the profile Anvil started it with:
/// match, mismatch, not reported or not applied, plus Anvil's memory estimate against what the
/// engine allocated when its load log has the buffer sizes.
#[tauri::command]
pub async fn engine_effective(state: State<'_, AppState>, req: EffectiveRequest) -> Result<Applied> {
    let mut base = req.base_url.trim().trim_end_matches('/').trim_end_matches("/v1").to_string();
    if base.is_empty() && matches!(req.engine, EngineKind::LmStudio | EngineKind::Ollama) {
        // One instance per machine: the one that answers.
        base = running_instance(&state, req.engine).await.unwrap_or_default();
    }
    if base.is_empty() {
        return Err(Error::Invalid(format!("{} is not running", req.engine.display_name())));
    }
    let api_key = crate::engine_extras::key_for(&state, &base);
    let record = req.key.as_deref().and_then(|k| state.running.records().into_iter().find(|r| r.key == k && same_endpoint(&r.base_url, &base)));
    let profile = req.profile.clone().or_else(|| record.as_ref().and_then(|r| r.profile.clone()));
    let client = detect::loopback_client(Duration::from_secs(3));
    let key = api_key.as_deref();
    let mut r = Reported::default();
    match req.engine {
        EngineKind::LlamaCpp | EngineKind::Llamafile | EngineKind::KoboldCpp => {
            let props = get_json(&client, &format!("{base}/props"), key).await;
            let router = props.as_ref().is_some_and(|v| v.get("role").and_then(Value::as_str) == Some("router"));
            if router {
                // The llama.cpp router: ask the model's own server, through the router, without
                // loading it (`autoload=false`). Its console is the router's, shared by every
                // model, so the load log is not read.
                let id = record.as_ref().and_then(|rec| rec.loaded.first().cloned()).or(req.model.clone());
                if let Some(id) = id {
                    if let Some(v) = get_json(&client, &router_url(&base, "props", &id), key).await {
                        effective::read_llama_props(&v, &mut r);
                    }
                    if let Some(v) = get_json(&client, &router_url(&base, "slots", &id), key).await {
                        effective::read_llama_slots(&v, &mut r);
                    }
                }
            } else {
                if let Some(v) = &props {
                    effective::read_llama_props(v, &mut r);
                }
                if let Some(v) = get_json(&client, &format!("{base}/slots"), key).await {
                    effective::read_llama_slots(&v, &mut r);
                }
                if let Some(rec) = &record {
                    effective::read_llama_log(&state.running.logs(&rec.key), &mut r);
                }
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

/// The address of the LM Studio or Ollama instance that answers, if one does.
async fn running_instance(state: &AppState, kind: EngineKind) -> Option<String> {
    let found = crate::engine_extras::sweep(state).await.ok()?;
    found.into_iter().find(|s| s.running && s.kind == kind).map(|s| s.base_url.trim_end_matches('/').trim_end_matches("/v1").to_string())
}

/// What LM Studio holds of a profile's model.
#[derive(Serialize)]
pub struct LmStudioLoaded {
    pub base_url: String,
    /// The instance's settings that differ from the profile and that "Reload with this profile"
    /// would change, in plain words; empty when it matches.
    pub differs: Vec<String>,
}

/// For the profile editor: whether the running LM Studio holds the profile's model, and with
/// which other settings. `None` when LM Studio is not running or holds no copy of it.
#[tauri::command]
pub async fn lmstudio_loaded(state: State<'_, AppState>, profile: Profile) -> Result<Option<LmStudioLoaded>> {
    if profile.engine != EngineKind::LmStudio || profile.model.trim().is_empty() {
        return Ok(None);
    }
    let Some(base) = running_instance(&state, EngineKind::LmStudio).await else { return Ok(None) };
    let client = detect::loopback_client(Duration::from_secs(3));
    let key = crate::engine_extras::key_for(&state, &base);
    let Some(models) = get_json(&client, &format!("{base}/api/v1/models"), key.as_deref()).await else { return Ok(None) };
    Ok(effective::lmstudio_differences(&models, &profile).map(|differs| LmStudioLoaded { base_url: base, differs }))
}

#[derive(Deserialize)]
pub struct ReloadRequest {
    /// The run whose profile to apply (the engine panel).
    #[serde(default)]
    pub key: Option<String>,
    /// The profile to apply (the profile editor).
    #[serde(default)]
    pub profile: Option<Profile>,
}

/// "Reload with this profile" for LM Studio: unload every instance of the profile's model (and
/// one named after the profile) through `POST /api/v1/models/unload`, or `lms unload` before LM
/// Studio 0.4, then load it again the way a start does (`commands::lms_run`). The run that
/// results is the profile's, so Stop unloads it.
#[tauri::command]
pub async fn lmstudio_reload(app: AppHandle, state: State<'_, AppState>, req: ReloadRequest) -> Result<StartedEngine> {
    let record = req.key.as_deref().and_then(|k| state.running.live_record(k));
    let profile = req.profile.or_else(|| record.as_ref().and_then(|r| r.profile.clone())).ok_or_else(|| Error::Invalid("there is no profile to reload with".into()))?;
    if profile.engine != EngineKind::LmStudio || profile.model.trim().is_empty() {
        return Err(Error::Invalid("Reload with this profile is for a model in LM Studio".into()));
    }
    let base = match record.as_ref().filter(|r| r.engine == EngineKind::LmStudio) {
        Some(r) => r.base_url.trim_end_matches('/').to_string(),
        None => running_instance(&state, EngineKind::LmStudio).await.ok_or_else(|| Error::Other("LM Studio is not running".into()))?,
    };
    let port = start_guard::port_of(&base).unwrap_or(1234);
    let running = state.running.clone();
    let claim = {
        let _turn = running.start_lock.lock().await;
        running.claim(&crate::commands::lms_claims(&profile))?
    };
    let api_key = crate::engine_extras::key_for(&state, &base);
    let client = detect::loopback_client(Duration::from_secs(120));
    let mut unloaded = Vec::new();
    match get_json(&client, &format!("{base}/api/v1/models"), api_key.as_deref()).await {
        Some(models) => {
            for id in effective::lmstudio_instances_to_unload(&models, &profile) {
                let body = effective::lmstudio_unload_body(&id);
                state.running.note(&app, &profile.name, format!("POST {base}/api/v1/models/unload {body}"));
                let mut post = client.post(format!("{base}/api/v1/models/unload")).json(&body);
                if let Some(k) = &api_key {
                    post = post.bearer_auth(k);
                }
                let answer = post.send().await.map_err(|e| Error::Other(format!("LM Studio did not unload {id}: {e}")))?;
                if !answer.status().is_success() {
                    let status = answer.status().as_u16();
                    let text = answer.text().await.unwrap_or_default();
                    return Err(Error::Other(format!("LM Studio did not unload {id} ({status}: {})", effective::lmstudio_error_text(&text))));
                }
                state.running.forget_loaded(&id);
                unloaded.push(id);
            }
        }
        None => {
            // Before LM Studio 0.4: the names a load gives the model (the profile name, its key).
            let exe = install::find_installation(EngineKind::LmStudio, &state.store.engines_dir()).path.ok_or_else(|| Error::Other("lms is not installed".into()))?;
            for id in [profile.name.clone(), profile.model.trim().to_string()] {
                let (running, app2, exe, key, args) = (state.running.clone(), app.clone(), exe.clone(), profile.name.clone(), model_ops::lms_unload_args(&id));
                let done = tokio::task::spawn_blocking(move || running.run_for(&app2, &key, &exe, &args)).await.map_err(|e| Error::Other(e.to_string()))?;
                if done.is_ok() {
                    state.running.forget_loaded(&id);
                    unloaded.push(id);
                }
            }
        }
    }
    let note = if unloaded.is_empty() {
        "LM Studio held no copy of it, so Anvil loaded it with this profile.".to_string()
    } else {
        format!("Unloaded {} from LM Studio and loaded it again with this profile.", unloaded.join(", "))
    };
    crate::commands::lms_run(&app, &state, profile, port, false, None, Some(note), claim).await
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn router_urls_name_the_model_and_never_load_it() {
        assert_eq!(router_url("http://127.0.0.1:9931", "props", "qwen-32k"), "http://127.0.0.1:9931/props?model=qwen-32k&autoload=false");
        assert_eq!(router_url("http://127.0.0.1:9931", "slots", "ggml-org/gemma:Q4_K_M"), "http://127.0.0.1:9931/slots?model=ggml-org%2Fgemma%3AQ4_K_M&autoload=false");
    }
}

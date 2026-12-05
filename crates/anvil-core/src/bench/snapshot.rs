//! What the engine reports about the loaded model at the start of a run: quant, loaded context,
//! KV cache type and parallel slots. Without it a result only knew these when a profile started
//! the engine, so Community could rank a Q4 and a Q8 run of the same model together.
//!
//! Sources: LM Studio `GET /api/v0/models/<id>`, Ollama `GET /api/ps`, llama.cpp (and servers
//! built on it) `GET /props`. Each read is best effort with a short timeout.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::engines::EngineKind;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct EngineSnapshot {
    /// Where the values came from: "lmstudio-api", "ollama-ps", "llamacpp-props" or "profile".
    pub source: String,
    /// Quantization label (`Q4_K_M`, `UD-Q4_K_XL`, `Q8_0`, `MXFP4`).
    #[serde(default)]
    pub quant: Option<String>,
    /// Context the model is loaded with, in tokens.
    #[serde(default)]
    pub context: Option<u64>,
    /// KV cache type (`f16`, `q8_0`), when the engine or profile says.
    #[serde(default)]
    pub kv_type: Option<String>,
    /// Parallel slots the server was started with.
    #[serde(default)]
    pub parallel: Option<u32>,
}

impl EngineSnapshot {
    fn is_empty(&self) -> bool {
        self.quant.is_none() && self.context.is_none() && self.kv_type.is_none() && self.parallel.is_none()
    }
}

/// LM Studio `/api/v0/models/<id>` (one model) or `/api/v0/models` (a list: the entry for `model`).
pub fn parse_lmstudio(v: &serde_json::Value, model: &str) -> Option<EngineSnapshot> {
    let m = match v.get("data").and_then(|d| d.as_array()) {
        Some(list) => list.iter().find(|m| m.get("id").and_then(|i| i.as_str()) == Some(model))?,
        None => v,
    };
    let s = EngineSnapshot {
        source: "lmstudio-api".into(),
        quant: m.get("quantization").and_then(|q| q.as_str()).map(str::to_string),
        context: m.get("loaded_context_length").and_then(|c| c.as_u64()),
        kv_type: None,
        parallel: None,
    };
    (!s.is_empty()).then_some(s)
}

/// Ollama `/api/ps`: the running entry for `model` (by name or model, `:latest` optional).
pub fn parse_ollama_ps(v: &serde_json::Value, model: &str) -> Option<EngineSnapshot> {
    let norm = |s: &str| s.trim_end_matches(":latest").to_string();
    let want = norm(model);
    let m = v.get("models")?.as_array()?.iter().find(|m| {
        ["name", "model"].iter().any(|k| m.get(*k).and_then(|x| x.as_str()).map(norm).as_deref() == Some(want.as_str()))
    })?;
    let s = EngineSnapshot {
        source: "ollama-ps".into(),
        quant: m.pointer("/details/quantization_level").and_then(|q| q.as_str()).map(str::to_string),
        context: m.get("context_length").and_then(|c| c.as_u64()),
        kv_type: None,
        parallel: None,
    };
    (!s.is_empty()).then_some(s)
}

/// llama.cpp `/props`: context from `default_generation_settings.n_ctx`, slots from
/// `total_slots`, quant from the model file's name (`model_path`).
pub fn parse_llamacpp_props(v: &serde_json::Value) -> Option<EngineSnapshot> {
    let context = v.pointer("/default_generation_settings/n_ctx").and_then(|c| c.as_u64()).filter(|c| *c > 0);
    let parallel = v.get("total_slots").and_then(|c| c.as_u64()).map(|c| c as u32).filter(|c| *c > 0);
    let quant = v
        .get("model_path")
        .and_then(|p| p.as_str())
        .map(|p| p.replace('\\', "/"))
        .and_then(|p| crate::hf::gguf_quant(&p));
    let s = EngineSnapshot { source: "llamacpp-props".into(), quant, context, kv_type: None, parallel };
    (!s.is_empty()).then_some(s)
}

async fn get_json(client: &reqwest::Client, url: &str, api_key: Option<&str>) -> Option<serde_json::Value> {
    let mut req = client.get(url).timeout(Duration::from_secs(3));
    if let Some(k) = api_key {
        req = req.bearer_auth(k);
    }
    let r = req.send().await.ok()?;
    if !r.status().is_success() {
        return None;
    }
    r.json().await.ok()
}

/// Read the engine's state for `model`. `None` when the engine says nothing useful.
pub async fn read(client: &reqwest::Client, base_url: &str, engine: EngineKind, model: &str, api_key: Option<&str>) -> Option<EngineSnapshot> {
    let base = base_url.trim_end_matches('/').trim_end_matches("/v1");
    match engine {
        EngineKind::LmStudio => {
            let one = get_json(client, &format!("{base}/api/v0/models/{model}"), api_key).await;
            match one.as_ref().and_then(|v| parse_lmstudio(v, model)) {
                Some(s) => Some(s),
                None => parse_lmstudio(&get_json(client, &format!("{base}/api/v0/models"), api_key).await?, model),
            }
        }
        EngineKind::Ollama => parse_ollama_ps(&get_json(client, &format!("{base}/api/ps"), api_key).await?, model),
        _ => parse_llamacpp_props(&get_json(client, &format!("{base}/props"), api_key).await?),
    }
}

/// Fill what the engine did not report from the profile that started it.
pub fn with_profile(snap: Option<EngineSnapshot>, profile: Option<&crate::profiles::Profile>) -> Option<EngineSnapshot> {
    let Some(p) = profile else { return snap };
    let mut s = snap.unwrap_or_else(|| EngineSnapshot { source: "profile".into(), ..Default::default() });
    if s.context.is_none() && p.context > 0 {
        s.context = Some(p.context);
    }
    if s.parallel.is_none() && p.parallel > 0 {
        s.parallel = Some(p.parallel);
    }
    if s.kv_type.is_none() {
        s.kv_type = p.kv_cache.clone().filter(|k| !k.is_empty());
    }
    (!s.is_empty()).then_some(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn lmstudio_loaded_model() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/lmstudio_api_v0_models.json")).unwrap();
        let s = parse_lmstudio(&v, "qwen3.6-35b-a3b").unwrap();
        assert_eq!((s.quant.as_deref(), s.context), (Some("Q4_K_M"), Some(32768)));
        let one = json!({"id": "x", "quantization": "Q8_0", "loaded_context_length": 8192});
        assert_eq!(parse_lmstudio(&one, "x").unwrap().quant.as_deref(), Some("Q8_0"));
        assert!(parse_lmstudio(&v, "missing").is_none());
    }

    #[test]
    fn ollama_running_model() {
        let v = json!({"models": [{"name": "qwen3:8b", "model": "qwen3:8b", "details": {"quantization_level": "Q4_K_M"}, "context_length": 4096}]});
        let s = parse_ollama_ps(&v, "qwen3:8b").unwrap();
        assert_eq!((s.quant.as_deref(), s.context), (Some("Q4_K_M"), Some(4096)));
        assert!(parse_ollama_ps(&json!({"models": []}), "qwen3:8b").is_none());
        let latest = json!({"models": [{"name": "llama3:latest", "details": {"quantization_level": "Q8_0"}}]});
        assert!(parse_ollama_ps(&latest, "llama3").is_some());
    }

    #[test]
    fn llamacpp_props() {
        let v = json!({"default_generation_settings": {"n_ctx": 65536}, "total_slots": 4, "model_path": "C:\\ai\\models\\Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf"});
        let s = parse_llamacpp_props(&v).unwrap();
        assert_eq!((s.quant.as_deref(), s.context, s.parallel), (Some("UD-Q4_K_XL"), Some(65536), Some(4)));
        assert!(parse_llamacpp_props(&json!({})).is_none());
    }
}

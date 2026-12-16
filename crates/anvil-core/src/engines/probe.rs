//! Pure parsers for what each engine's HTTP API returns. No network here: `detect.rs` fetches,
//! these functions turn the bodies into `EngineModel`s and versions. Every function takes the
//! raw response body as `&str` and must never panic on unexpected JSON (return `Err` or empty).

use super::EngineModel;
use crate::{Error, Result};

/// True when a model id looks like an embedding or rerank model
/// (case-insensitive match on "embed", "rerank", "bge-", "e5-" or "nomic").
pub fn is_embedding_id(id: &str) -> bool {
    let lower = id.to_lowercase();
    lower.contains("embed")
        || lower.contains("rerank")
        || lower.starts_with("bge-")
        || lower.contains("e5-")
        || lower.contains("nomic")
}

/// Whether a model entry is an embedding (or rerank) model: from its `capabilities` list when the
/// server sends one (Ollama's `/api/tags`, LM Studio's `/api/v0/models`), else by its id
/// ([`is_embedding_id`]).
pub fn is_embedding_entry(item: &serde_json::Value, id: &str) -> bool {
    match item.get("capabilities").and_then(|c| c.as_array()) {
        Some(caps) if !caps.is_empty() => {
            let has = |c: &str| caps.iter().any(|x| x.as_str() == Some(c));
            has("embedding") && !has("completion")
        }
        _ => is_embedding_id(id),
    }
}

/// Ollama `GET /api/ps`: the loaded models by `name` and by `model`, each with its context when
/// reported (older Ollama and Msty's bundled one send none).
pub fn ollama_running(ps_body: Option<&str>) -> std::collections::HashMap<String, Option<u64>> {
    let mut out = std::collections::HashMap::new();
    let ps: serde_json::Value = ps_body.and_then(|p| serde_json::from_str(p).ok()).unwrap_or_default();
    for pm in ps.get("models").and_then(|v| v.as_array()).into_iter().flatten() {
        let ctx = pm.get("context_length").and_then(|v| v.as_u64()).filter(|c| *c > 0);
        for k in ["name", "model"] {
            if let Some(n) = pm.get(k).and_then(|v| v.as_str()).filter(|n| !n.is_empty()) {
                out.insert(n.to_string(), ctx);
            }
        }
    }
    out
}

/// OpenAI `GET /v1/models`: `{"data":[{"id":"..."}]}`.
/// Every listed model is reported with `loaded: true` (an OpenAI server only lists what it serves)
/// unless its `status.value` is `"unloaded"`, `"loading"`, `"downloading"` or `"incomplete"`
/// or it `failed` (llama-swap, KoboldCpp and the llama.cpp router report a status),
/// `embedding` from `is_embedding_id`, and no quantization. Context comes from the first positive
/// integer of `max_model_len` (vLLM, SGLang), `context_length`, `meta.n_ctx` (llama-swap), else
/// none. Entries without a string `id` are skipped. Invalid JSON is `Err(Error::Parse)`.
pub fn parse_openai_models(body: &str) -> Result<Vec<EngineModel>> {
    let value: serde_json::Value = serde_json::from_str(body).map_err(|e| Error::Parse(e.to_string()))?;
    let data = value.get("data").and_then(|v| v.as_array()).ok_or_else(|| Error::Parse("missing or invalid data array".into()))?;
    
    let mut models = Vec::new();
    for item in data {
        if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
            // llama-swap, KoboldCpp and the llama.cpp router report a status; a router model that
            // is loading, downloading or failed is not in memory yet either.
            let status = item.pointer("/status/value").and_then(|v| v.as_str());
            let failed = item.pointer("/status/failed").and_then(|v| v.as_bool()).unwrap_or(false);
            let unloaded = failed || matches!(status, Some("unloaded" | "loading" | "downloading" | "incomplete"));
            // A router model's child command line (`status.args`) holds the context it really
            // runs with; the router's own `context_length` is the trained one.
            let args: Vec<String> = item
                .pointer("/status/args")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let context_length = super::router::args_context(&args).or_else(|| {
                [item.get("max_model_len"), item.get("context_length"), item.pointer("/meta/n_ctx")]
                    .into_iter()
                    .flatten()
                    .find_map(|v| v.as_u64().filter(|n| *n > 0))
            });
            models.push(EngineModel {
                id: id.to_string(),
                loaded: !unloaded,
                context_length,
                quantization: None,
                embedding: is_embedding_id(id),
                // Jan lists its cloud providers' models with `owned_by: "remote"`.
                remote: item.get("owned_by").and_then(|v| v.as_str()) == Some("remote") || super::is_cloud_tag(id),
                status: if failed { Some("failed".into()) } else { status.map(str::to_string) },
                exit_code: item.pointer("/status/exit_code").and_then(|v| v.as_i64()).map(|c| c as i32),
            });
        }
    }
    Ok(models)
}

/// `mlx_lm.server`'s `/v1/models`: the MLX repos in the Hugging Face cache (loaded on demand when
/// a request names them) plus, as an absolute path, the folder the server was started with
/// (`--model`, already in memory). Path entries are marked loaded; cache entries are not, unless
/// the list has only one entry (the server was started with that repo id). An empty or broken
/// body (0.32.2 with no cache folder) gives an empty list.
pub fn parse_mlx_models(body: &str) -> Vec<EngineModel> {
    let mut models = parse_openai_models(body).unwrap_or_default();
    let is_path = |id: &str| id.starts_with('/') || id.contains(":\\");
    let any_path = models.iter().any(|m| is_path(&m.id));
    let single = models.len() == 1;
    for m in models.iter_mut() {
        m.loaded = if any_path { is_path(&m.id) } else { single };
    }
    models
}

/// LM Studio `GET /api/v0/models`: `{"data":[{"id","type","state","quantization",
/// "max_context_length","loaded_context_length", ...}]}`.
/// - `loaded` is `state == "loaded"`.
/// - `context_length` is `loaded_context_length` when present, else `max_context_length`.
/// - `embedding` is `type == "embeddings"` or `type == "embedding"`, or `is_embedding_id(id)`.
///
/// Returns `Err(Error::Parse)` when `data` is missing or not an array.
pub fn parse_lmstudio_models(body: &str) -> Result<Vec<EngineModel>> {
    let value: serde_json::Value = serde_json::from_str(body).map_err(|e| Error::Parse(e.to_string()))?;
    let data = value.get("data").and_then(|v| v.as_array()).ok_or_else(|| Error::Parse("missing or invalid data array".into()))?;
    
    let mut models = Vec::new();
    for item in data {
        let id = match item.get("id").and_then(|v| v.as_str()) {
            Some(id) => id.to_string(),
            None => continue,
        };
        
        let state = item.get("state").and_then(|v| v.as_str()).unwrap_or("");
        let loaded = state == "loaded";
        
        let context_length = match (item.get("loaded_context_length"), item.get("max_context_length")) {
            (Some(lcl), _) if lcl.is_u64() => Some(lcl.as_u64().unwrap()),
            (_, Some(mcl)) if mcl.is_u64() => Some(mcl.as_u64().unwrap()),
            _ => None,
        };
        
        let quantization = item.get("quantization").and_then(|v| v.as_str()).map(String::from);
        
        let model_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let embedding = model_type == "embeddings" || model_type == "embedding" || is_embedding_entry(item, &id);
        
        models.push(EngineModel {
            id,
            loaded,
            context_length,
            quantization,
            embedding,
            remote: false,
            ..Default::default()
        });
    }
    Ok(models)
}

/// Ollama `GET /api/version`: `{"version":"0.12.3"}` -> `"0.12.3"`. Missing version is an error.
pub fn parse_ollama_version(body: &str) -> Result<String> {
    let value: serde_json::Value = serde_json::from_str(body).map_err(|e| Error::Parse(e.to_string()))?;
    let version = value.get("version").and_then(|v| v.as_str()).ok_or_else(|| Error::Parse("missing version".into()))?;
    Ok(version.to_string())
}

/// Ollama `GET /api/tags` (downloaded) and `GET /api/ps` (loaded).
/// tags: `{"models":[{"name":"qwen3:8b","details":{"quantization_level":"Q4_K_M"}}]}`
/// ps:   `{"models":[{"name":"qwen3:8b","context_length":8192}]}`
/// Result: one entry per tag, `loaded` when its name appears in ps, `context_length` from ps
/// when loaded, `quantization` from `details.quantization_level`. `ps_body` may be `None`.
pub fn parse_ollama_models(tags_body: &str, ps_body: Option<&str>) -> Result<Vec<EngineModel>> {
    let tags_value: serde_json::Value = serde_json::from_str(tags_body).map_err(|e| Error::Parse(e.to_string()))?;
    let models_data = tags_value.get("models").and_then(|v| v.as_array()).ok_or_else(|| Error::Parse("missing models in tags".into()))?;
    
    // Loaded models by name or model, with the context when /api/ps reports one.
    let ps_lookup = ollama_running(ps_body);
    
    let mut result = Vec::new();
    for model in models_data {
        let name = match model.get("name").and_then(|v| v.as_str()) {
            Some(n) => n.to_string(),
            None => continue,
        };
        
        let model_field = model.get("model").and_then(|v| v.as_str()).unwrap_or("");
        let run = ps_lookup.get(&name).or_else(|| ps_lookup.get(model_field));
        let loaded = run.is_some();
        let context_length = run.copied().flatten();
        
        let quantization = model
            .get("details")
            .and_then(|d| d.as_object())
            .and_then(|d| d.get("quantization_level"))
            .and_then(|v| v.as_str())
            .map(String::from);
            
        let embedding = is_embedding_entry(model, &name);
        // Ollama cloud models carry `remote_host`/`remote_model` and run on Ollama's servers.
        let has = |k: &str| model.get(k).and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty());
        let remote = has("remote_host") || has("remote_model") || super::is_cloud_tag(&name);

        result.push(EngineModel {
            id: name,
            loaded,
            context_length,
            quantization,
            embedding,
            remote,
            ..Default::default()
        });
    }
    Ok(result)
}

/// What `/props` and `/health` say about a llama.cpp or Strata server.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ServerProps {
    pub is_strata: bool,
    pub version: Option<String>,
    pub context_length: Option<u64>,
    /// File name only (never the full path, which names the user's folders).
    pub model_file: Option<String>,
    pub slots: Option<u64>,
}

/// Parse llama.cpp / Strata `GET /props` and `GET /health` bodies (either may be `None`, and
/// either may be invalid JSON, which counts as absent).
/// - `is_strata`: health `service` equals "strata" (case-insensitive), or props `build_info`
///   starts with "strata" (case-insensitive).
/// - `version`: first non-empty string of props `build_info`, `engine_version`, `version`.
/// - `context_length`: first positive integer of props `default_generation_settings.n_ctx`,
///   props `n_ctx`, health `max_context`.
/// - `model_file`: the last path component of props `model_path` (split on both `/` and `\`).
/// - `slots`: props `total_slots`.
///
/// Returns `None` when the server is neither: not strata, and props has none of the keys
/// `default_generation_settings`, `build_info`, `total_slots`.
pub fn parse_server_props(props_body: Option<&str>, health_body: Option<&str>) -> Option<ServerProps> {
    let mut props: Option<serde_json::Value> = None;
    if let Some(pb) = props_body {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(pb) {
            props = Some(v);
        }
    }
    
    let mut health: Option<serde_json::Value> = None;
    if let Some(hb) = health_body {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(hb) {
            health = Some(v);
        }
    }
    
    // Check if it's strata
    let mut is_strata = false;
    if let Some(ref h) = health {
        if let Some(service) = h.get("service").and_then(|v| v.as_str()) {
            if service.to_lowercase() == "strata" {
                is_strata = true;
            }
        }
    }
    if let Some(ref p) = props {
        if let Some(build_info) = p.get("build_info").and_then(|v| v.as_str()) {
            if build_info.to_lowercase().starts_with("strata") {
                is_strata = true;
            }
        }
    }
    
    // Check if props has any of the relevant keys
    let has_relevant_keys = props.as_ref().map(|p| {
        p.get("default_generation_settings").is_some() 
            || p.get("build_info").is_some() 
            || p.get("total_slots").is_some()
    }).unwrap_or(false);
    
    if !is_strata && !has_relevant_keys {
        return None;
    }
    
    let mut version = None;
    if let Some(ref p) = props {
        for key in &["build_info", "engine_version", "version"] {
            if let Some(v) = p.get(*key).and_then(|val| val.as_str()) {
                if !v.is_empty() {
                    version = Some(v.to_string());
                    break;
                }
            }
        }
    }
    
    let mut context_length = None;
    // Check props first
    if let Some(ref p) = props {
        // default_generation_settings.n_ctx
        if let Some(dgs) = p.get("default_generation_settings").and_then(|v| v.as_object()) {
            if let Some(n_ctx) = dgs.get("n_ctx").and_then(|v| v.as_u64()) {
                if n_ctx > 0 {
                    context_length = Some(n_ctx);
                }
            }
        }
        // props n_ctx
        if context_length.is_none() {
            if let Some(n_ctx) = p.get("n_ctx").and_then(|v| v.as_u64()) {
                if n_ctx > 0 {
                    context_length = Some(n_ctx);
                }
            }
        }
    }
    // Check health max_context
    if context_length.is_none() {
        if let Some(ref h) = health {
            if let Some(max_context) = h.get("max_context").and_then(|v| v.as_u64()) {
                if max_context > 0 {
                    context_length = Some(max_context);
                }
            }
        }
    }
    
    let mut model_file = None;
    if let Some(ref p) = props {
        if let Some(model_path) = p.get("model_path").and_then(|v| v.as_str()) {
            // Split on both / and \, take last component
            let parts: Vec<&str> = model_path.split(['/', '\\']).collect();
            if let Some(last) = parts.last() {
                if !last.is_empty() {
                    model_file = Some(last.to_string());
                }
            }
        }
    }
    
    let mut slots = None;
    if let Some(ref p) = props {
        if let Some(total_slots) = p.get("total_slots").and_then(|v| v.as_u64()) {
            slots = Some(total_slots);
        }
    }
    
    Some(ServerProps {
        is_strata,
        version,
        context_length,
        model_file,
        slots,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const LMSTUDIO: &str = include_str!("../../tests/fixtures/lmstudio_api_v0_models.json");

    #[test]
    fn mlx_lm_lists_the_started_folder_as_loaded() {
        let body = r#"{"object":"list","data":[
            {"id":"mlx-community/Qwen3-4B-4bit","object":"model","created":1796140800},
            {"id":"/Users/me/Anvil/models/mlx/mlx-community/Qwen3-1.7B-4bit","object":"model","created":1796140800}]}"#;
        let m = parse_mlx_models(body);
        assert_eq!(m.len(), 2);
        assert!(!m[0].loaded, "cached repos load on demand");
        assert!(m[1].loaded);
        // Started with a cached repo id: one entry, and it is the model.
        let one = parse_mlx_models(r#"{"object":"list","data":[{"id":"mlx-community/Qwen3-4B-4bit","object":"model","created":1}]}"#);
        assert!(one[0].loaded);
        let two = parse_mlx_models(r#"{"data":[{"id":"a/b"},{"id":"c/d"}]}"#);
        assert!(two.iter().all(|m| !m.loaded));
        // 0.32.2 without a Hugging Face cache folder answers 200 with no body.
        assert!(parse_mlx_models("").is_empty());
        assert!(parse_mlx_models(include_str!("../../tests/fixtures/engines/mlxlm_v1_models.json"))[0].loaded);
    }

    #[test]
    fn embedding_ids() {
        assert!(is_embedding_id("text-embedding-nomic-embed-text-v1.5"));
        assert!(is_embedding_id("BAAI/bge-reranker"));
        assert!(is_embedding_id("Qwen3-Rerank-0.6B"));
        assert!(is_embedding_id("intfloat/e5-large"));
        assert!(!is_embedding_id("qwen3.6-35b-a3b"));
        assert!(!is_embedding_id("local-coder"));
    }

    #[test]
    fn openai_models() {
        let m = parse_openai_models(
            r#"{"object":"list","data":[{"id":"local-coder"},{"id":"local-embed-nomic"},{"nope":1}]}"#,
        )
        .unwrap();
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].id, "local-coder");
        assert!(m[0].loaded);
        assert!(!m[0].embedding);
        assert!(m[1].embedding);
        assert!(matches!(parse_openai_models("not json"), Err(Error::Parse(_))));
        assert_eq!(parse_openai_models(r#"{"data":[]}"#).unwrap().len(), 0);
    }

    #[test]
    fn openai_models_status_and_context() {
        // Real llama-swap v278 answers (2026-11-30), with the model loaded and idle.
        let swap = parse_openai_models(include_str!("../../tests/fixtures/engines/llamaswap_v1_models.json")).unwrap();
        assert!(swap[0].loaded);
        assert_eq!(swap[0].context_length, Some(8192));
        let idle = parse_openai_models(r#"{"data":[{"id":"qwen3.5-4b","object":"model","created":1796079297,"owned_by":"llama-swap","meta":{"llamaswap":{"type":"model"}},"status":{"value":"unloaded"}}],"object":"list"}"#).unwrap();
        assert!(!idle[0].loaded, "status unloaded");
        let vllm = parse_openai_models(include_str!("../../tests/fixtures/engines/vllm_v1_models.json")).unwrap();
        assert_eq!(vllm[0].context_length, Some(40960));
        let local = parse_openai_models(include_str!("../../tests/fixtures/engines/localai_v1_models.json")).unwrap();
        assert_eq!(local.len(), 1);
        assert!(!local[0].embedding);
        assert_eq!(local[0].context_length, None);
        let local = parse_openai_models(r#"{"object":"list","data":[{"id":"qwen3-8b","object":"model"},{"id":"text-embedding-ada-002","object":"model"}]}"#).unwrap();
        assert!(local[1].embedding);
    }

    #[test]
    fn router_models_in_memory_only_once_loaded() {
        let body = r#"{"data":[{"id":"a","status":{"value":"loaded"}},{"id":"b","status":{"value":"loading"}},{"id":"c","status":{"value":"unloaded","failed":true}},{"id":"d","status":{"value":"sleeping"}}]}"#;
        let loaded: Vec<bool> = parse_openai_models(body).unwrap().iter().map(|m| m.loaded).collect();
        assert_eq!(loaded, vec![true, false, false, true]);
    }

    #[test]
    fn lmstudio_models() {
        let m = parse_lmstudio_models(LMSTUDIO).unwrap();
        assert_eq!(m.len(), 4);
        let qwen = &m[0];
        assert_eq!(qwen.id, "qwen3.6-35b-a3b");
        assert!(qwen.loaded);
        assert_eq!(qwen.context_length, Some(32768));
        assert_eq!(qwen.quantization.as_deref(), Some("Q4_K_M"));
        assert!(!qwen.embedding);
        let inkling = &m[1];
        assert!(!inkling.loaded);
        assert_eq!(inkling.context_length, Some(1048576));
        assert_eq!(inkling.quantization, None);
        assert!(m[2].embedding, "type=embeddings");
        assert!(m[3].embedding, "id says embed");
        assert!(matches!(parse_lmstudio_models(r#"{"object":"list"}"#), Err(Error::Parse(_))));
    }

    #[test]
    fn ollama() {
        assert_eq!(parse_ollama_version(r#"{"version":"0.12.3"}"#).unwrap(), "0.12.3");
        assert!(parse_ollama_version(r#"{}"#).is_err());
        let tags = r#"{"models":[{"name":"qwen3:8b","details":{"quantization_level":"Q4_K_M"}},{"name":"nomic-embed-text:latest","details":{}}]}"#;
        let ps = r#"{"models":[{"name":"qwen3:8b","context_length":8192}]}"#;
        let m = parse_ollama_models(tags, Some(ps)).unwrap();
        assert_eq!(m.len(), 2);
        assert!(m[0].loaded);
        assert_eq!(m[0].context_length, Some(8192));
        assert_eq!(m[0].quantization.as_deref(), Some("Q4_K_M"));
        assert!(!m[1].loaded);
        assert!(m[1].embedding);
        let m = parse_ollama_models(tags, None).unwrap();
        assert!(!m[0].loaded);
        assert_eq!(m[0].context_length, None);
        assert!(!m[0].remote && !m[1].remote);
        // Cloud models run on Ollama's servers: marked remote by remote_host or by the tag.
        let cloud = r#"{"models":[{"name":"gpt-oss:120b-cloud","remote_model":"gpt-oss:120b","remote_host":"https://ollama.com:443","details":{}},{"name":"kimi-k2:1t-cloud","details":{}}]}"#;
        let m = parse_ollama_models(cloud, None).unwrap();
        assert!(m.iter().all(|x| x.remote));
        // An Ollama whose /api/ps has no context_length (older builds, Msty's bundled one) still
        // reports what is loaded, matched by name or model.
        let ps_old = r#"{"models":[{"name":"x","model":"qwen3:8b"}]}"#;
        let m = parse_ollama_models(tags, Some(ps_old)).unwrap();
        assert!(m[0].loaded && m[0].context_length.is_none());
        // Embedding by the capabilities Ollama reports, not just the name.
        let caps = r#"{"models":[{"name":"all-minilm:latest","capabilities":["embedding"]},{"name":"nomic-ai-chat","capabilities":["completion"]},{"name":"granite-embedding","details":{}}]}"#;
        let m = parse_ollama_models(caps, None).unwrap();
        assert!(m[0].embedding && !m[1].embedding && m[2].embedding);
    }

    #[test]
    fn llamacpp_props() {
        let props = r#"{"default_generation_settings":{"n_ctx":65536},"total_slots":3,
            "model_path":"C:\\ai\\models\\unsloth\\Qwen\\Qwen3.6-UD-Q4_K_XL.gguf","build_info":"b11541-abc"}"#;
        let p = parse_server_props(Some(props), Some(r#"{"status":"ok"}"#)).unwrap();
        assert!(!p.is_strata);
        assert_eq!(p.version.as_deref(), Some("b11541-abc"));
        assert_eq!(p.context_length, Some(65536));
        assert_eq!(p.model_file.as_deref(), Some("Qwen3.6-UD-Q4_K_XL.gguf"));
        assert_eq!(p.slots, Some(3));
        let p = parse_server_props(Some(r#"{"total_slots":1,"model_path":"/home/u/m/a.gguf"}"#), None).unwrap();
        assert_eq!(p.model_file.as_deref(), Some("a.gguf"));
    }

    #[test]
    fn strata_props() {
        let p = parse_server_props(
            Some(r#"{"n_ctx":32768,"engine_version":"0.1.67"}"#),
            Some(r#"{"service":"Strata","max_context":65536}"#),
        )
        .unwrap();
        assert!(p.is_strata);
        assert_eq!(p.version.as_deref(), Some("0.1.67"));
        assert_eq!(p.context_length, Some(32768));
        let p = parse_server_props(None, Some(r#"{"service":"strata","max_context":65536}"#)).unwrap();
        assert_eq!(p.context_length, Some(65536));
        let p = parse_server_props(Some(r#"{"build_info":"Strata 0.2.21"}"#), None).unwrap();
        assert!(p.is_strata);
        assert_eq!(p.model_file, None);
    }

    #[test]
    fn not_a_llama_server() {
        assert_eq!(parse_server_props(Some(r#"{"hello":1}"#), Some(r#"{"status":"ok"}"#)), None);
        assert_eq!(parse_server_props(None, None), None);
        assert_eq!(parse_server_props(Some("garbage"), Some("<html>")), None);
    }
}

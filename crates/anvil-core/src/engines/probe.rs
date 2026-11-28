//! Pure parsers for what each engine's HTTP API returns. No network here: `detect.rs` fetches,
//! these functions turn the bodies into `EngineModel`s and versions. Every function takes the
//! raw response body as `&str` and must never panic on unexpected JSON (return `Err` or empty).

use super::EngineModel;
use crate::{Error, Result};

/// True when a model id looks like an embedding or rerank model
/// (case-insensitive match on "embed", "rerank", "bge-", "e5-" or "nomic").
pub fn is_embedding_id(id: &str) -> bool {
    todo!("delegated: see tests")
}

/// OpenAI `GET /v1/models`: `{"data":[{"id":"..."}]}`.
/// Every listed model is reported with `loaded: true` (an OpenAI server only lists what it serves),
/// `embedding` from `is_embedding_id`, and no context or quantization. Entries without a string
/// `id` are skipped. Invalid JSON is `Err(Error::Parse)`.
pub fn parse_openai_models(body: &str) -> Result<Vec<EngineModel>> {
    todo!("delegated: see tests")
}

/// LM Studio `GET /api/v0/models`: `{"data":[{"id","type","state","quantization",
/// "max_context_length","loaded_context_length", ...}]}`.
/// - `loaded` is `state == "loaded"`.
/// - `context_length` is `loaded_context_length` when present, else `max_context_length`.
/// - `embedding` is `type == "embeddings"` or `type == "embedding"`, or `is_embedding_id(id)`.
///
/// Returns `Err(Error::Parse)` when `data` is missing or not an array.
pub fn parse_lmstudio_models(body: &str) -> Result<Vec<EngineModel>> {
    todo!("delegated: see tests")
}

/// Ollama `GET /api/version`: `{"version":"0.12.3"}` -> `"0.12.3"`. Missing version is an error.
pub fn parse_ollama_version(body: &str) -> Result<String> {
    todo!("delegated: see tests")
}

/// Ollama `GET /api/tags` (downloaded) and `GET /api/ps` (loaded).
/// tags: `{"models":[{"name":"qwen3:8b","details":{"quantization_level":"Q4_K_M"}}]}`
/// ps:   `{"models":[{"name":"qwen3:8b","context_length":8192}]}`
/// Result: one entry per tag, `loaded` when its name appears in ps, `context_length` from ps
/// when loaded, `quantization` from `details.quantization_level`. `ps_body` may be `None`.
pub fn parse_ollama_models(tags_body: &str, ps_body: Option<&str>) -> Result<Vec<EngineModel>> {
    todo!("delegated: see tests")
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
    todo!("delegated: see tests")
}

#[cfg(test)]
mod tests {
    use super::*;

    const LMSTUDIO: &str = include_str!("../../tests/fixtures/lmstudio_api_v0_models.json");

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

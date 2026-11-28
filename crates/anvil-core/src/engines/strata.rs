//! Strata: list the models it has set up (`strata models list --json`) so Anvil can launch them
//! with `strata serve --profile <config> --port <port>`.

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StrataModel {
    pub id: String,
    pub name: String,
    /// The run config (`--profile` for `strata serve`).
    pub config: String,
    pub context_tokens: Option<u64>,
    /// False when Strata says it cannot run this model (retired, missing files, incompatible).
    pub runnable: bool,
    /// Why it is not runnable, in Strata's words (first sentence of `refusal`, or the
    /// `retired_line`, or "missing: <files>"), else None.
    pub note: Option<String>,
}

/// Parse the JSON printed by `strata models list --json`:
/// `{"ok": true, "models": [{"id","name","source_config","context_tokens","execution_compatibility",
/// "retired", "retired_line", "refusal", "missing": [..], ...}]}`.
///
/// - `ok` must be true and `models` an array, else `Err(Error::Parse)` (include Strata's
///   `error` or `message` field in the text when present).
/// - Entries without a string `id` or `source_config` are skipped. `name` defaults to `id`.
/// - `runnable` is false when `retired` is a non-empty string or true, when
///   `execution_compatibility` is one of "retired", "incompatible", "unsupported", or when
///   `missing` is a non-empty array; otherwise true.
/// - `note` for a model that is not runnable: the text of `refusal` up to and including its first
///   ". " (keep the period, drop the space), else `retired_line`, else "missing: " + the missing
///   items joined with ", ". Runnable models have `note: None`.
/// - `context_tokens` from the integer field of that name.
/// - Result sorted with runnable models first, then by name.
pub fn parse_models_list(json: &str) -> Result<Vec<StrataModel>> {
    todo!("delegated: see tests")
}

/// Arguments for `strata serve`.
pub fn serve_args(config: &str, port: u16, parallel: Option<u32>) -> Vec<String> {
    let mut v = vec!["serve".to_string(), "--profile".into(), config.to_string(), "--host".into(), "127.0.0.1".into(), "--port".into(), port.to_string()];
    if let Some(p) = parallel {
        v.push("--parallel".into());
        v.push(p.to_string());
    }
    v
}

#[allow(dead_code)]
fn _e(_: Error) {}

#[cfg(test)]
mod tests {
    use super::*;

    const LIST: &str = r#"{"schema_version": 1, "ok": true, "scope": "local_run_configs", "models": [
      {"id": "deepseek-v4.1-flash", "name": "DeepSeek-V4.1-Flash 2.00 bpw", "source_config": "C:\\S\\install\\strata-deepseek.json",
       "context_tokens": 8192, "execution_compatibility": "retired", "retired": "deepseek",
       "retired_line": "DeepSeek - no longer supported.", "refusal": "DeepSeek-V4.1-Flash is a DeepSeek model. This version of Strata no longer runs DeepSeek models.", "missing": []},
      {"id": "qwen3.6-35b-a3b", "name": "Qwen3.6 35B A3B", "source_config": "C:\\S\\install\\strata-qwen36.json",
       "context_tokens": 32768, "execution_compatibility": "ok", "retired": null, "missing": []},
      {"id": "inkling", "source_config": "C:\\S\\install\\strata-inkling.json", "context_tokens": 131072,
       "execution_compatibility": "ok", "missing": ["pack SQ-10", "mtp drafter"]},
      {"id": "broken"},
      {"id": "awq", "name": "AWQ test", "source_config": "C:\\S\\install\\awq.json", "execution_compatibility": "unsupported", "retired_line": "AWQ is not supported on this GPU."}
    ]}"#;

    #[test]
    fn lists_runnable_first() {
        let m = parse_models_list(LIST).unwrap();
        assert_eq!(m.len(), 4, "the entry without source_config is skipped");
        assert_eq!(m[0].id, "qwen3.6-35b-a3b");
        assert!(m[0].runnable);
        assert_eq!(m[0].note, None);
        assert_eq!(m[0].context_tokens, Some(32768));
        assert_eq!(m[0].config, "C:\\S\\install\\strata-qwen36.json");
        let names: Vec<_> = m[1..].iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names, vec!["AWQ test", "DeepSeek-V4.1-Flash 2.00 bpw", "inkling"]);
        assert!(m[1..].iter().all(|x| !x.runnable));
    }

    #[test]
    fn notes_explain_why() {
        let m = parse_models_list(LIST).unwrap();
        let by = |id: &str| m.iter().find(|x| x.id == id).unwrap().note.clone().unwrap();
        assert_eq!(by("deepseek-v4.1-flash"), "DeepSeek-V4.1-Flash is a DeepSeek model.");
        assert_eq!(by("awq"), "AWQ is not supported on this GPU.");
        assert_eq!(by("inkling"), "missing: pack SQ-10, mtp drafter");
    }

    #[test]
    fn errors() {
        assert!(matches!(parse_models_list("nope"), Err(Error::Parse(_))));
        let e = parse_models_list(r#"{"ok": false, "error": "install dir not found"}"#).unwrap_err();
        assert!(e.to_string().contains("install dir not found"));
        assert!(parse_models_list(r#"{"ok": true}"#).is_err());
        assert_eq!(parse_models_list(r#"{"ok": true, "models": []}"#).unwrap().len(), 0);
    }

    #[test]
    fn serve_arguments() {
        assert_eq!(serve_args("c.json", 8080, None), vec!["serve", "--profile", "c.json", "--host", "127.0.0.1", "--port", "8080"]);
        assert_eq!(serve_args("c.json", 8090, Some(2)).len(), 9);
    }
}

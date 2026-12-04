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
    #[derive(Deserialize)]
    struct StrataResponse {
        ok: Option<bool>,
        error: Option<String>,
        message: Option<String>,
        models: Option<Vec<StrataModelEntry>>,
    }

    #[derive(Deserialize, Clone)]
    struct StrataModelEntry {
        id: serde_json::Value,
        name: Option<String>,
        source_config: Option<serde_json::Value>,
        context_tokens: Option<u64>,
        execution_compatibility: Option<String>,
        retired: Option<serde_json::Value>,
        retired_line: Option<String>,
        refusal: Option<String>,
        missing: Option<Vec<String>>,
    }

    let response: StrataResponse = serde_json::from_str(json).map_err(|e| Error::Parse(e.to_string()))?;

    if !response.ok.unwrap_or(false) {
        let msg = response.error.or(response.message).unwrap_or_else(|| "unknown error".to_string());
        return Err(Error::Parse(msg));
    }

    let models = response.models.ok_or_else(|| Error::Parse("missing models array".into()))?;

    let mut result: Vec<StrataModel> = Vec::new();

    for entry in models {
        // Skip entries without a string id or source_config
        let id = match &entry.id {
            serde_json::Value::String(s) => s.clone(),
            _ => continue,
        };
        
        let config = match &entry.source_config {
            Some(serde_json::Value::String(s)) => s.clone(),
            _ => continue,
        };

        let name = entry.name.unwrap_or_else(|| id.clone());

        // Determine runnable status
        let retired_is_string = matches!(&entry.retired, Some(serde_json::Value::String(s)) if !s.is_empty());
        let retired_is_bool_true = matches!(&entry.retired, Some(serde_json::Value::Bool(b)) if *b);
        
        let is_retired = retired_is_string || retired_is_bool_true;

        let execution_compatibility = entry.execution_compatibility.as_deref();
        let is_incompatible = matches!(execution_compatibility, Some("retired") | Some("incompatible") | Some("unsupported"));

        let missing_items = entry.missing.as_ref().map(|v| v.as_slice()).unwrap_or_default();
        let has_missing_files = !missing_items.is_empty();

        let runnable = !(is_retired || is_incompatible || has_missing_files);

        // Determine note
        let note = if !runnable {
            let refusal_text = entry.refusal.as_deref().and_then(|s| {
                s.find(". ").map(|i| &s[..i + 1])
            });
            
            let note_str = refusal_text
                .or(entry.retired_line.as_deref())
                .map(String::from)
                .unwrap_or_else(|| format!("missing: {}", missing_items.join(", ")));
                
            Some(note_str)
        } else {
            None
        };

        result.push(StrataModel {
            id,
            name,
            config,
            context_tokens: entry.context_tokens,
            runnable,
            note,
        });
    }

    // Sort: runnable first, then by name
    result.sort_by(|a, b| {
        match (a.runnable, b.runnable) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.cmp(&b.name),
        }
    });

    Ok(result)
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

// ─── Strata's own engine versions ───
//
// Strata keeps every engine version it installs (`<data>/components/engine/<folder>`) and
// switches between them itself: `strata components engines|use|remove --json` (checked against
// Strata 0.2.21, Terminal build 0.1.68, on 2026-12-04). `use <version>` pins that engine until
// `use newest`, which follows updates again. Anvil drives those commands rather than copying
// folders around, so Strata's own checks (does it fit this GPU, is it serving) still apply.

/// One engine version Strata has installed.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StrataEngine {
    /// Engine family (`qwen`); `use` and `remove` take it with the folder.
    pub family: String,
    /// What `use` and `remove` take: `0.1.67-macos-arm64-metal`.
    pub folder: String,
    pub version: String,
    /// `metal`, `cuda`, `hip`, `sycl`, plus the variant (`cuda13`) when there is one.
    pub backend: String,
    pub bytes: u64,
    pub active: bool,
    pub newest: bool,
    /// Picked by hand with `use`: updates leave it alone until `use newest`.
    pub pinned: bool,
    pub running: bool,
    /// False when it cannot run on this computer; `why_not` says why.
    pub fits: bool,
    pub why_not: Option<String>,
    pub can_delete: bool,
    pub delete_blocked: Option<String>,
    /// Built on this computer, not signed.
    pub local: bool,
}

/// Arguments that list Strata's engines.
pub fn engines_args() -> Vec<String> {
    ["components", "engines", "--json"].map(String::from).to_vec()
}

/// Arguments that make `folder` (or `newest`) the engine in use. Refused by Strata while a model
/// is serving.
pub fn use_args(family: &str, folder: &str) -> Result<Vec<String>> {
    check_name(folder)?;
    let mut v: Vec<String> = ["components", "use", folder].map(String::from).to_vec();
    if folder != "newest" && !family.is_empty() {
        check_name(family)?;
        v.extend(["--family".to_string(), family.to_string()]);
    }
    v.push("--json".into());
    Ok(v)
}

/// Arguments that delete an engine Strata is not using.
pub fn remove_args(family: &str, folder: &str) -> Result<Vec<String>> {
    check_name(folder)?;
    if folder == "newest" {
        return Err(Error::Invalid("name the engine version to remove".into()));
    }
    let mut v: Vec<String> = ["components", "remove", folder].map(String::from).to_vec();
    if !family.is_empty() {
        check_name(family)?;
        v.extend(["--family".to_string(), family.to_string()]);
    }
    v.push("--json".into());
    Ok(v)
}

fn check_name(s: &str) -> Result<()> {
    let ok = !s.is_empty() && !s.starts_with('-') && s.len() <= 120 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'));
    if ok { Ok(()) } else { Err(Error::Invalid(format!("'{s}' is not a Strata engine name"))) }
}

/// Strata's refusal in a `{"ok": false, "error": {"message"}}` reply, else `None`.
fn refusal(v: &serde_json::Value) -> Option<String> {
    if v["ok"].as_bool() == Some(false) {
        return Some(v["error"]["message"].as_str().or(v["error"].as_str()).unwrap_or("Strata refused without saying why").to_string());
    }
    None
}

/// Parse `strata components engines --json`: every engine of every family, the active one first
/// within its family as Strata lists them.
pub fn parse_engines(json: &str) -> Result<Vec<StrataEngine>> {
    let v: serde_json::Value = serde_json::from_str(json.trim()).map_err(|e| Error::Parse(format!("strata components engines: {e}")))?;
    if let Some(msg) = refusal(&v) {
        return Err(Error::Other(msg));
    }
    let families = v["families"].as_array().ok_or_else(|| Error::Parse("strata components engines: no families".into()))?;
    let s = |x: &serde_json::Value| x.as_str().filter(|t| !t.is_empty()).map(str::to_string);
    let b = |x: &serde_json::Value| x.as_bool().unwrap_or(false);
    let mut out = Vec::new();
    for f in families {
        for e in f["engines"].as_array().into_iter().flatten() {
            let (Some(folder), Some(version)) = (s(&e["folder"]), s(&e["version"])) else { continue };
            let backend = s(&e["backend"]).unwrap_or_default();
            out.push(StrataEngine {
                family: s(&e["family"]).or_else(|| s(&f["family"])).unwrap_or_default(),
                folder,
                version,
                backend: match s(&e["variant"]) {
                    Some(var) => format!("{backend}-{var}"),
                    None => backend,
                },
                bytes: e["bytes"].as_u64().unwrap_or(0),
                active: b(&e["active"]),
                newest: b(&e["newest"]),
                pinned: b(&e["pinned"]),
                running: b(&e["running"]),
                fits: e["fits"].as_bool().unwrap_or(true),
                why_not: s(&e["why_not"]),
                can_delete: b(&e["can_delete"]),
                delete_blocked: s(&e["delete_blocked"]),
                local: b(&e["local"]),
            });
        }
    }
    Ok(out)
}

/// A one-line summary of `strata components use|remove --json`, or Strata's refusal as an error.
/// Output that is not JSON (an older Strata) is an error carrying its last line.
pub fn parse_action(stdout: &str, stderr: &str) -> Result<String> {
    let line = stdout.lines().rev().find(|l| l.trim_start().starts_with('{'));
    let Some(v) = line.and_then(|l| serde_json::from_str::<serde_json::Value>(l).ok()) else {
        let last = stderr.lines().chain(stdout.lines()).filter(|l| !l.trim().is_empty()).last().unwrap_or("no output");
        return Err(Error::Other(format!("strata: {last}")));
    };
    if let Some(msg) = refusal(&v) {
        return Err(Error::Other(msg));
    }
    let s = |k: &str| v[k].as_str().map(str::to_string);
    Ok(match (s("status").as_deref(), s("to"), s("version")) {
        (Some("already"), Some(to), _) => format!("Strata engine {to} was already in use."),
        (_, Some(to), _) if v["automatic"].as_bool() == Some(true) => format!("Strata engine {to} is in use and follows updates again."),
        (_, Some(to), _) => format!("Strata engine {to} is in use; updates leave it alone until you pick Follow updates."),
        (_, None, Some(ver)) => format!("Strata engine {ver} removed; models and settings were not touched."),
        _ => "Done.".into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // `strata components engines --json` from Strata 0.2.21 (build 0.1.68) on a Mac, 2026-12-04,
    // plus a second engine and a CUDA one to cover the other fields.
    const ENGINES: &str = r#"{"schema_version": 1, "ok": true, "components_dir": "/x/components", "families": [{"family": "qwen", "title": "Qwen and other models", "engines": [
      {"family": "qwen", "folder": "0.1.67-macos-arm64-metal", "version": "0.1.67", "backend": "metal", "platform": "macos-arm64", "variant": "", "bytes": 7107954, "signed": false, "fits": true, "why_not": null, "active": true, "newest": true, "pinned": false, "running": false, "can_delete": false, "delete_blocked": "This is the engine in use. Switch to another one first.", "local": false},
      {"family": "qwen", "folder": "0.1.60-windows-x86_64-cuda-cuda13", "version": "0.1.60", "backend": "cuda", "variant": "cuda13", "bytes": 9, "fits": false, "why_not": "needs an NVIDIA card", "active": false, "newest": false, "pinned": false, "can_delete": true}
    ]}], "total_bytes": 7107963, "serving": false}"#;

    #[test]
    fn parses_strata_engines() {
        let e = parse_engines(ENGINES).unwrap();
        assert_eq!(e.len(), 2);
        assert_eq!((e[0].folder.as_str(), e[0].version.as_str(), e[0].backend.as_str()), ("0.1.67-macos-arm64-metal", "0.1.67", "metal"));
        assert!(e[0].active && e[0].newest && !e[0].pinned && !e[0].can_delete && e[0].fits);
        assert_eq!(e[0].delete_blocked.as_deref(), Some("This is the engine in use. Switch to another one first."));
        assert_eq!(e[1].backend, "cuda-cuda13");
        assert!(!e[1].fits && e[1].can_delete);
        assert_eq!(e[1].why_not.as_deref(), Some("needs an NVIDIA card"));
        let err = parse_engines(r#"{"ok": false, "error": {"code": 2, "message": "no components folder"}}"#).unwrap_err();
        assert!(err.to_string().contains("no components folder"));
        assert!(parse_engines("strata: unknown command").is_err());
    }

    #[test]
    fn strata_engine_commands_and_replies() {
        assert_eq!(use_args("qwen", "0.1.67-macos-arm64-metal").unwrap(), ["components", "use", "0.1.67-macos-arm64-metal", "--family", "qwen", "--json"]);
        assert_eq!(use_args("qwen", "newest").unwrap(), ["components", "use", "newest", "--json"]);
        assert_eq!(remove_args("", "0.1.60").unwrap(), ["components", "remove", "0.1.60", "--json"]);
        assert!(remove_args("qwen", "newest").is_err());
        for bad in ["", "--force", "a b", "../x", "x;y"] {
            assert!(use_args("qwen", bad).is_err(), "{bad}");
        }
        assert_eq!(parse_action(r#"{"schema_version": 1, "ok": true, "status": "switched", "from": "0.1.67", "to": "0.1.60", "automatic": false}"#, "").unwrap(),
            "Strata engine 0.1.60 is in use; updates leave it alone until you pick Follow updates.");
        assert!(parse_action(r#"{"ok": true, "status": "switched", "to": "0.1.67", "automatic": true}"#, "").unwrap().contains("follows updates"));
        assert!(parse_action(r#"{"ok": true, "status": "already", "to": "0.1.67"}"#, "").unwrap().contains("already"));
        assert!(parse_action(r#"{"ok": true, "version": "0.1.60", "freed_bytes": 9}"#, "").unwrap().contains("0.1.60 removed"));
        let err = parse_action(r#"{"schema_version": 1, "ok": false, "error": {"code": 4, "message": "a model is serving"}}"#, "").unwrap_err();
        assert!(err.to_string().contains("a model is serving"));
        assert!(parse_action("", "strata: invalid choice: 'components'").unwrap_err().to_string().contains("invalid choice"));
    }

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

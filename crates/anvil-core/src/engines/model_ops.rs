//! Pull, load, unload and run models from one place: LM Studio (`lms get/load/unload/ls/ps`),
//! Ollama (`/api/pull`, `/api/tags`, `/api/ps`, `keep_alive`), llama.cpp (start
//! `llama-server` with a library file) and MLX-LM (download a whole Hugging Face repo into
//! `<models>/mlx/`, then start `mlx_lm.server` with that folder). Pure parsing and planning; the Tauri side runs the
//! commands and requests.

use serde::{Deserialize, Serialize};

use super::start_guard::{mask_secrets, StartDecision};
use super::EngineKind;
use crate::profiles::Profile;
use crate::{Error, Result};

/// A model one engine has on disk, and whether it is in memory.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct EngineLocalModel {
    /// What the engine calls it: LM Studio model key, Ollama tag, or the GGUF path (llama.cpp).
    pub id: String,
    pub name: String,
    pub size_bytes: Option<u64>,
    pub loaded: bool,
    /// LM Studio: the identifier it is loaded under (needed to unload it).
    pub loaded_as: Option<String>,
    pub quantization: Option<String>,
    pub context_length: Option<u64>,
    /// GGUF file name, for matching against the library.
    pub file_name: Option<String>,
    pub embedding: bool,
}

/// Which engines can pull, load and unload, and how.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ModelOpsSupport {
    pub kind: EngineKind,
    pub can_pull: bool,
    pub can_load: bool,
    /// Example of what to type to pull.
    pub pull_hint: String,
}

pub fn support(kind: EngineKind) -> Option<ModelOpsSupport> {
    Some(match kind {
        EngineKind::LmStudio => ModelOpsSupport { kind, can_pull: true, can_load: true, pull_hint: "A model key or Hugging Face repo, for example qwen/qwen3-4b".into() },
        EngineKind::Ollama => ModelOpsSupport { kind, can_pull: true, can_load: true, pull_hint: "A tag from ollama.com/library, for example qwen3:4b".into() },
        EngineKind::LlamaCpp => ModelOpsSupport { kind, can_pull: false, can_load: true, pull_hint: "Download GGUF files on the Discover page; they appear here".into() },
        EngineKind::MlxLm => ModelOpsSupport { kind, can_pull: true, can_load: true, pull_hint: "A Hugging Face MLX repo, for example mlx-community/Qwen3-1.7B-4bit".into() },
        EngineKind::LlamaSwap => ModelOpsSupport { kind, can_pull: false, can_load: true, pull_hint: "Models come from llama-swap's config file".into() },
        _ => return None,
    })
}

/// llama-swap's models (its `/v1/models`, as detection read it) as the models drawer lists them.
pub fn llamaswap_local(models: &[super::EngineModel]) -> Vec<EngineLocalModel> {
    let mut out: Vec<EngineLocalModel> = models
        .iter()
        .map(|m| EngineLocalModel {
            id: m.id.clone(),
            name: m.id.clone(),
            size_bytes: None,
            loaded: m.loaded,
            loaded_as: m.loaded.then(|| m.id.clone()),
            quantization: None,
            context_length: m.context_length,
            file_name: None,
            embedding: m.embedding,
        })
        .collect();
    out.sort_by(|a, b| b.loaded.cmp(&a.loaded).then(a.name.cmp(&b.name)));
    out
}

/// `<base>/<segments...>` with each segment escaped (llama-swap model ids can hold `/` or `:`).
fn url_with(base: &str, segments: &[&str]) -> String {
    let base = base.trim_end_matches('/').trim_end_matches("/v1");
    match reqwest::Url::parse(base) {
        Ok(mut u) => {
            if let Ok(mut p) = u.path_segments_mut() {
                p.pop_if_empty().extend(segments);
            }
            u.to_string()
        }
        Err(_) => format!("{base}/{}", segments.join("/")),
    }
}

/// llama-swap: a request through `/upstream/<id>/health` starts that model's server and answers
/// once it is up (llama-swap README, read 2026-12-15).
pub fn llamaswap_load_url(base: &str, id: &str) -> String {
    url_with(base, &["upstream", id, "health"])
}

/// llama-swap: `POST /api/models/unload/<id>` stops that model's server.
pub fn llamaswap_unload_url(base: &str, id: &str) -> String {
    url_with(base, &["api", "models", "unload", id])
}

fn val_str(v: &serde_json::Value, k: &str) -> Option<String> {
    v.get(k).and_then(|x| x.as_str()).map(str::to_string)
}

/// `lms ls --json` (on disk) merged with `lms ps --json` (loaded).
pub fn parse_lms_models(ls_json: &str, ps_json: Option<&str>) -> Result<Vec<EngineLocalModel>> {
    let ls: Vec<serde_json::Value> = serde_json::from_str(ls_json.trim()).map_err(|e| Error::Parse(format!("lms ls: {e}")))?;
    let ps: Vec<serde_json::Value> = ps_json.and_then(|p| serde_json::from_str(p.trim()).ok()).unwrap_or_default();
    let mut out = Vec::new();
    for item in &ls {
        let Some(key) = val_str(item, "modelKey") else { continue };
        let loaded_as = ps.iter().find(|p| val_str(p, "modelKey").as_deref() == Some(key.as_str())).and_then(|p| val_str(p, "identifier"));
        let ctx = ps
            .iter()
            .find(|p| val_str(p, "modelKey").as_deref() == Some(key.as_str()))
            .and_then(|p| p.get("contextLength").and_then(|c| c.as_u64()))
            .or_else(|| item.get("maxContextLength").and_then(|c| c.as_u64()));
        let path = val_str(item, "path").unwrap_or_default();
        out.push(EngineLocalModel {
            name: val_str(item, "displayName").unwrap_or_else(|| key.clone()),
            size_bytes: item.get("sizeBytes").and_then(|s| s.as_u64()),
            loaded: loaded_as.is_some(),
            loaded_as,
            quantization: item.pointer("/quantization/name").and_then(|q| q.as_str()).map(str::to_string),
            context_length: ctx,
            file_name: path.rsplit(['/', '\\']).next().filter(|f| f.to_ascii_lowercase().ends_with(".gguf")).map(str::to_string),
            embedding: val_str(item, "type").as_deref() == Some("embedding"),
            id: key,
        });
    }
    out.sort_by(|a, b| b.loaded.cmp(&a.loaded).then(a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase())));
    Ok(out)
}

/// Ollama `GET /api/tags` and `GET /api/ps`.
pub fn parse_ollama_local(tags_json: &str, ps_json: Option<&str>) -> Result<Vec<EngineLocalModel>> {
    let tags: serde_json::Value = serde_json::from_str(tags_json).map_err(|e| Error::Parse(format!("/api/tags: {e}")))?;
    let ps: serde_json::Value = ps_json.and_then(|p| serde_json::from_str(p).ok()).unwrap_or_default();
    let running: Vec<&serde_json::Value> = ps.get("models").and_then(|m| m.as_array()).map(|a| a.iter().collect()).unwrap_or_default();
    let mut out = Vec::new();
    for m in tags.get("models").and_then(|m| m.as_array()).into_iter().flatten() {
        let Some(name) = val_str(m, "name").or_else(|| val_str(m, "model")) else { continue };
        let run = running.iter().find(|r| val_str(r, "name").as_deref() == Some(name.as_str()) || val_str(r, "model").as_deref() == Some(name.as_str()));
        out.push(EngineLocalModel {
            id: name.clone(),
            size_bytes: m.get("size").and_then(|s| s.as_u64()),
            loaded: run.is_some(),
            loaded_as: run.map(|_| name.clone()),
            quantization: m.pointer("/details/quantization_level").and_then(|q| q.as_str()).map(str::to_string),
            context_length: run.and_then(|r| r.get("context_length").and_then(|c| c.as_u64())),
            embedding: super::probe::is_embedding_entry(m, &name),
            file_name: None,
            name,
        });
    }
    out.sort_by(|a, b| b.loaded.cmp(&a.loaded).then(a.name.cmp(&b.name)));
    Ok(out)
}

/// Progress of a pull, from one line of Ollama's `/api/pull` stream or of `lms get` output.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct PullProgress {
    pub status: String,
    pub downloaded: Option<u64>,
    pub total: Option<u64>,
    pub done: bool,
    pub error: Option<String>,
}

/// One JSON line of `POST /api/pull` (`{"status":"pulling sha256:..","total":N,"completed":M}`).
pub fn parse_ollama_pull_line(line: &str) -> Option<PullProgress> {
    let v: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    if let Some(e) = val_str(&v, "error") {
        return Some(PullProgress { status: "error".into(), error: Some(e), ..Default::default() });
    }
    let status = val_str(&v, "status").unwrap_or_default();
    Some(PullProgress {
        done: status == "success",
        downloaded: v.get("completed").and_then(|c| c.as_u64()),
        total: v.get("total").and_then(|c| c.as_u64()),
        status,
        error: None,
    })
}

/// One line of `lms get` output. It draws a bar with a percentage and sizes such as
/// `45.20% | 1.02 GB / 2.26 GB`; any line with a percentage counts. Sizes are turned into bytes
/// when present, otherwise the percentage becomes `downloaded / 1000`.
pub fn parse_lms_get_line(line: &str) -> Option<PullProgress> {
    let clean: String = strip_ansi(line);
    let text = clean.trim();
    if text.is_empty() {
        return None;
    }
    let pct = text.split_whitespace().find_map(|w| w.strip_suffix('%').and_then(|n| n.trim_start_matches(['[', '(']).parse::<f64>().ok()));
    let sizes = parse_sizes(text);
    let lower = text.to_ascii_lowercase();
    let done = lower.contains("download completed") || lower.contains("finished downloading") || lower.contains("already downloaded");
    match (pct, sizes) {
        (_, Some((d, t))) => Some(PullProgress { status: text.to_string(), downloaded: Some(d), total: Some(t), done, error: None }),
        (Some(p), None) => Some(PullProgress { status: text.to_string(), downloaded: Some((p.clamp(0.0, 100.0) * 10.0) as u64), total: Some(1000), done, error: None }),
        (None, None) => Some(PullProgress { status: text.to_string(), done, ..Default::default() }),
    }
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::new();
    let mut esc = false;
    for c in s.chars() {
        if esc {
            if c.is_ascii_alphabetic() {
                esc = false;
            }
            continue;
        }
        if c == '\u{1b}' {
            esc = true;
            continue;
        }
        if c == '\r' {
            continue;
        }
        out.push(c);
    }
    out
}

/// `1.02 GB / 2.26 GB` anywhere in the line.
fn parse_sizes(text: &str) -> Option<(u64, u64)> {
    let words: Vec<&str> = text.split_whitespace().collect();
    let size = |n: &str, u: &str| -> Option<u64> {
        let n: f64 = n.parse().ok()?;
        let mult = match u.trim_end_matches([',', ')']).to_ascii_uppercase().as_str() {
            "B" => 1.0,
            "KB" | "KIB" => 1024.0,
            "MB" | "MIB" => 1024.0 * 1024.0,
            "GB" | "GIB" => 1024.0 * 1024.0 * 1024.0,
            _ => return None,
        };
        Some((n * mult) as u64)
    };
    for i in 0..words.len().saturating_sub(4) {
        if words[i + 2] == "/" {
            if let (Some(a), Some(b)) = (size(words[i], words[i + 1]), size(words[i + 3], words[i + 4])) {
                return Some((a, b));
            }
        }
    }
    None
}

/// `lms get <model> -y`: download without questions.
pub fn lms_get_args(model: &str) -> Vec<String> {
    vec!["get".into(), model.trim().into(), "-y".into()]
}

/// `lms load <key> -y [--context-length ctx]`: what `model_load` runs when LM Studio has no REST
/// load (before 0.4). `--context-length` is the flag lmstudio.ai/docs/cli/local-models/load
/// lists (read on 2026-12-06; it names no `-c`).
pub fn lms_load_args(key: &str, context: Option<u64>) -> Vec<String> {
    let mut v = vec!["load".into(), key.trim().into(), "-y".into()];
    if let Some(c) = context.filter(|c| *c > 0) {
        v.push("--context-length".into());
        v.push(c.to_string());
    }
    v
}

/// The REST load `model_load` sends LM Studio 0.4 and later, as shown before it runs:
/// `POST /api/v1/models/load` with the key and, when given, the context (see
/// `effective::lmstudio_load_body`).
pub fn lms_rest_step(key: &str, context: Option<u64>) -> String {
    let p = crate::profiles::quick_profile(EngineKind::LmStudio, Some(key.trim().to_string()), None, context.filter(|c| *c > 0), None);
    format!("POST /api/v1/models/load {}", crate::engines::effective::lmstudio_load_body(&p).0)
}

/// The JSON body Anvil posts to Ollama's `/api/generate` to load a tag and keep it for 30
/// minutes; with `context`, it is loaded with that context (`options.num_ctx`).
pub fn ollama_load_body(tag: &str, context: Option<u64>) -> serde_json::Value {
    let mut body = serde_json::json!({ "model": tag.trim(), "keep_alive": "30m", "prompt": "" });
    if let Some(c) = context.filter(|c| *c > 0) {
        body["options"] = serde_json::json!({ "num_ctx": c });
    }
    body
}

/// The commands `model_load` runs for LM Studio or Ollama, as shown to the user before it runs.
/// `None` for other engines or a model name that is not safe to pass on.
pub fn load_steps(kind: EngineKind, model: &str, context: Option<u64>) -> Option<Vec<String>> {
    if !valid_model_ref(model) {
        return None;
    }
    match kind {
        EngineKind::LmStudio => Some(vec![
            "lms server start".into(),
            lms_rest_step(model, context),
            format!("lms {} (only when LM Studio is older than 0.4)", lms_load_args(model, context).join(" ")),
        ]),
        EngineKind::Ollama => {
            let mut body = ollama_load_body(model, context);
            body.as_object_mut()?.remove("prompt");
            Some(vec![format!("POST /api/generate {body}")])
        }
        _ => None,
    }
}

/// `lms unload <identifier>`.
pub fn lms_unload_args(identifier: &str) -> Vec<String> {
    vec!["unload".into(), identifier.trim().into()]
}

/// A model name is safe to hand to a CLI or put in a URL: no spaces, quotes or shell characters.
pub fn valid_model_ref(s: &str) -> bool {
    let s = s.trim();
    !s.is_empty() && s.len() <= 300 && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-/:@+".contains(c))
}

/// What "Run this model" will do.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RunPlan {
    pub engine: EngineKind,
    /// What the engine is given: an LM Studio key, an Ollama tag, or a GGUF path.
    pub model: String,
    /// The commands, shown before anything runs. For llama.cpp and MLX-LM this is the exact
    /// command line the start spawns ([`spawn_argv`]), port included.
    pub steps: Vec<String>,
    pub reason: String,
    /// The port the server will listen on, when Anvil starts one.
    #[serde(default)]
    pub port: Option<u16>,
    /// What the start guard decided for this run (start, reuse, refuse with a free port), filled
    /// in by the app before the plan is shown.
    #[serde(default)]
    pub decision: Option<StartDecision>,
}

/// A model to run: a GGUF file from the library, or a name an engine already knows.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RunTarget {
    pub path: Option<String>,
    pub file_name: Option<String>,
    /// An Ollama tag or LM Studio key typed or picked by the user.
    pub name: Option<String>,
    /// Start on this port instead of the engine's default (after "Use port N").
    #[serde(default)]
    pub port: Option<u16>,
    /// Stop the server Anvil started that is in the way first (after "Replace").
    #[serde(default)]
    pub replace: bool,
}

impl RunTarget {
    /// Only a named tag can use Ollama. A library file never needs a server probe.
    pub fn ollama_tag(&self) -> Option<&str> {
        self.name.as_deref().filter(|_| self.path.is_none())
    }
}

/// The arguments Anvil starts an engine process with for `profile`, after the executable.
/// `model_path` is the GGUF file (llama.cpp) or run config (Strata) when it differs from
/// `profile.model`. The start itself, the Run dialog and the load preview all call this, so
/// what is shown is what runs. The port is the profile's (Anvil sets it before starting).
pub fn spawn_argv(profile: &Profile, model_path: Option<&str>) -> Result<Vec<String>> {
    spawn_argv_with(profile, model_path, super::flags::LlamaNames::CURRENT)
}

/// [`spawn_argv`] with llama-server's flags spelled the way the installed build takes them
/// (`names`, from its `--help`); other engines ignore `names`.
pub fn spawn_argv_with(profile: &Profile, model_path: Option<&str>, names: super::flags::LlamaNames) -> Result<Vec<String>> {
    let model = model_path.unwrap_or(&profile.model);
    match profile.engine {
        EngineKind::LlamaCpp => {
            let problems = profile.validate();
            if !problems.is_empty() {
                return Err(Error::Invalid(problems.join("; ")));
            }
            Ok(profile.llama_server_args_with(model, names))
        }
        EngineKind::Strata => {
            if model.trim().is_empty() {
                return Err(Error::Invalid("pick a Strata model to serve".into()));
            }
            let parallel = profile.parallel.filter(|n| *n > 1);
            Ok(super::strata::serve_args(model, profile.port.unwrap_or(8080), parallel))
        }
        EngineKind::Ollama => Ok(vec!["serve".into()]),
        kind if super::launch::uses_launch_args(kind) => Ok(super::launch::launch_args(kind, profile, model)?.command_line()),
        other => Err(Error::Invalid(format!("{} cannot be launched by Anvil", other.display_name()))),
    }
}

/// One pasteable line for `program argv`, quoted where needed, with the value of every
/// secret flag (`--api-key`) shown as `***`.
pub fn command_line(program: &str, argv: &[String]) -> String {
    let shown = mask_secrets(argv).into_iter().zip(argv).map(|(m, a)| {
        if m == *a {
            crate::profiles::quote_arg(a)
        } else if let Some(flag) = m.strip_suffix("=***") {
            format!("{}=***", crate::profiles::quote_arg(flag))
        } else {
            m
        }
    });
    std::iter::once(crate::profiles::quote_arg(program)).chain(shown).collect::<Vec<_>>().join(" ")
}

/// The line a profile's server starts with, as shown before a run: [`command_line`] of
/// [`spawn_argv`].
pub fn serve_line(program: &str, profile: &Profile, model_path: Option<&str>) -> Result<String> {
    Ok(command_line(program, &spawn_argv(profile, model_path)?))
}

/// The command line `mlx_lm.server` runs with for a model folder on `port`, when no installed
/// executable or profile is at hand (the app shows [`serve_line`] instead).
pub fn mlx_serve_step(folder: &str, port: u16) -> String {
    format!("mlx_lm.server --model \"{folder}\" --host 127.0.0.1 --port {port}")
}

/// A path that is an MLX model folder rather than a GGUF file: no `.gguf` extension, and the
/// MLX folder (`/mlx/`) or a folder name with a quantization suffix (`-4bit`, `-8bit`).
pub fn looks_like_mlx_folder(path: &str) -> bool {
    let p = path.replace('\\', "/").to_ascii_lowercase();
    !p.ends_with(".gguf") && (p.contains("/mlx/") || p.trim_end_matches('/').rsplit('/').next().is_some_and(|n| n.ends_with("bit") || n.contains("mxfp")))
}

/// How Anvil would start a process engine for a model: the exact command line and the port
/// (built by the app from the same profile the start uses), or `None` when it cannot say.
pub type ServeFn<'a> = &'a dyn Fn(EngineKind, &str) -> Option<(String, u16)>;

/// Pick an engine for a model. Preference:
/// 1. an engine that already has this exact model (LM Studio key matching the file, an Ollama tag);
/// 2. MLX-LM for an MLX model folder when it is installed;
/// 3. llama.cpp for a GGUF file when it is installed (it loads any file directly);
/// 4. LM Studio for a GGUF when installed (Anvil can link the file into its folder first).
///
/// `serve(kind, model)` gives the command line and port for llama.cpp and MLX-LM.
pub fn plan_run(target: &RunTarget, installed: &[EngineKind], lms_models: &[EngineLocalModel], ollama_models: &[EngineLocalModel], serve: ServeFn<'_>) -> Option<RunPlan> {
    let has = |k: EngineKind| installed.contains(&k);
    if let Some(path) = target.path.as_deref().filter(|p| looks_like_mlx_folder(p)) {
        if !has(EngineKind::MlxLm) {
            return None;
        }
        let (line, port) = serve(EngineKind::MlxLm, path).unwrap_or_else(|| {
            let port = target.port.unwrap_or(super::mlx::DEFAULT_PORT);
            (mlx_serve_step(path, port), port)
        });
        return Some(RunPlan {
            engine: EngineKind::MlxLm,
            model: path.to_string(),
            steps: vec![line],
            reason: "MLX-LM serves MLX model folders on Apple Silicon".into(),
            port: Some(port),
            decision: None,
        });
    }
    let file = target.file_name.clone().or_else(|| target.path.as_deref().and_then(|p| p.rsplit(['/', '\\']).next().map(str::to_string)));
    if has(EngineKind::LmStudio) {
        let hit = lms_models.iter().find(|m| {
            (file.is_some() && m.file_name.as_deref().map(|f| f.eq_ignore_ascii_case(file.as_deref().unwrap())).unwrap_or(false))
                || target.name.as_deref() == Some(m.id.as_str())
        });
        if let Some(m) = hit {
            return Some(RunPlan {
                engine: EngineKind::LmStudio,
                model: m.id.clone(),
                steps: if m.loaded { vec![] } else { vec![lms_rest_step(&m.id, None)] },
                reason: if m.loaded { format!("Already loaded in LM Studio as {}", m.loaded_as.clone().unwrap_or_else(|| m.id.clone())) } else { "LM Studio already has this model in its library".into() },
                port: None,
                decision: None,
            });
        }
    }
    if let Some(name) = target.ollama_tag().filter(|_| has(EngineKind::Ollama)) {
        let known = ollama_models.iter().any(|m| m.id == name || m.id == format!("{name}:latest"));
        return Some(RunPlan {
            engine: EngineKind::Ollama,
            model: name.to_string(),
            steps: if known { vec![format!("POST /api/generate {{\"model\":\"{name}\",\"keep_alive\":\"30m\"}}")] } else { vec![format!("ollama pull {name}"), format!("POST /api/generate {{\"model\":\"{name}\",\"keep_alive\":\"30m\"}}")] },
            reason: if known { "Ollama has this tag".into() } else { "Ollama pulls the tag, then loads it".into() },
            port: None,
            decision: None,
        });
    }
    if let Some(path) = target.path.as_deref() {
        if has(EngineKind::LlamaCpp) {
            let (line, port) = serve(EngineKind::LlamaCpp, path)?;
            return Some(RunPlan {
                engine: EngineKind::LlamaCpp,
                model: path.to_string(),
                steps: vec![line],
                reason: "llama.cpp serves any GGUF file directly".into(),
                port: Some(port),
                decision: None,
            });
        }
        if has(EngineKind::LmStudio) {
            return Some(RunPlan {
                engine: EngineKind::LmStudio,
                model: path.to_string(),
                steps: vec!["link the file into LM Studio's models folder".into(), "POST /api/v1/models/load with the linked model's key".into()],
                reason: "LM Studio is installed; the file is linked into its folder (no copy on the same drive)".into(),
                port: None,
                decision: None,
            });
        }
    }
    None
}

/// Whether LM Studio already has `key` (a model key, or a profile's identifier) loaded as a chat
/// model, judged from what its server reports. A second `lms load` of the same key would load
/// another copy (`key:2`), so a start that finds it loaded only makes sure the server is on.
/// Ids match ignoring case, with or without the publisher (`qwen/qwen3-4b` and `qwen3-4b`) and
/// with LM Studio's copy suffix (`qwen3-4b:2`).
pub fn lms_already_loaded(status: Option<&super::EngineStatus>, key: &str) -> bool {
    let Some(s) = status.filter(|s| s.running) else { return false };
    let norm = |x: &str| {
        let x = x.trim().to_ascii_lowercase();
        let x = match x.rsplit_once(':') {
            Some((head, n)) if !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) => head.to_string(),
            _ => x,
        };
        x.rsplit('/').next().unwrap_or("").to_string()
    };
    let want = norm(key);
    !want.is_empty() && s.models.iter().any(|m| m.loaded && !m.embedding && norm(&m.id) == want)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LS: &str = r#"[{"type":"llm","modelKey":"qwen3.6-35b-a3b","displayName":"Qwen3.6 35B A3B","path":"unsloth/Qwen3.6-GGUF/Qwen3.6-UD-Q4_K_XL.gguf","sizeBytes":22066041088,"quantization":{"name":"Q4_K_M","bits":4},"maxContextLength":262144},
        {"type":"embedding","modelKey":"text-embedding-nomic","displayName":"Nomic Embed","path":"nomic/x.gguf","sizeBytes":84000000,"maxContextLength":2048},
        {"type":"llm","modelKey":"gemma-3-4b","displayName":"Gemma 3 4B","path":"lmstudio-community/gemma/gemma-3-4b-Q4_K_M.gguf","sizeBytes":3000000000,"maxContextLength":131072}]"#;
    const PS: &str = r#"[{"type":"llm","modelKey":"qwen3.6-35b-a3b","identifier":"qwen3.6-35b-a3b:2","contextLength":65536,"status":"idle"}]"#;

    #[test]
    fn load_steps_show_the_context() {
        assert_eq!(
            load_steps(EngineKind::LmStudio, "qwen3-8b", Some(8192)).unwrap(),
            [
                "lms server start",
                r#"POST /api/v1/models/load {"context_length":8192,"echo_load_config":true,"model":"qwen3-8b"}"#,
                "lms load qwen3-8b -y --context-length 8192 (only when LM Studio is older than 0.4)"
            ]
        );
        assert_eq!(load_steps(EngineKind::LmStudio, "qwen3-8b", None).unwrap()[1], r#"POST /api/v1/models/load {"echo_load_config":true,"model":"qwen3-8b"}"#);
        assert_eq!(load_steps(EngineKind::LmStudio, "qwen3-8b", None).unwrap()[2], "lms load qwen3-8b -y (only when LM Studio is older than 0.4)");
        assert_eq!(
            load_steps(EngineKind::Ollama, "qwen3:8b", Some(20480)).unwrap(),
            [r#"POST /api/generate {"keep_alive":"30m","model":"qwen3:8b","options":{"num_ctx":20480}}"#]
        );
        assert!(load_steps(EngineKind::Ollama, "rm -rf /", None).is_none());
        assert!(load_steps(EngineKind::LlamaCpp, "a.gguf", None).is_none());
        let body = ollama_load_body("qwen3:8b", None);
        assert!(body.get("options").is_none());
        assert_eq!(body["keep_alive"], "30m");
    }

    #[test]
    fn lms_ls_and_ps_merge() {
        let m = parse_lms_models(LS, Some(PS)).unwrap();
        assert_eq!(m.len(), 3);
        assert_eq!(m[0].id, "qwen3.6-35b-a3b");
        assert!(m[0].loaded);
        assert_eq!(m[0].loaded_as.as_deref(), Some("qwen3.6-35b-a3b:2"));
        assert_eq!(m[0].context_length, Some(65536));
        assert_eq!(m[0].file_name.as_deref(), Some("Qwen3.6-UD-Q4_K_XL.gguf"));
        assert_eq!(m[0].quantization.as_deref(), Some("Q4_K_M"));
        assert!(!m[1].loaded && m[1].id == "gemma-3-4b");
        assert!(m[2].embedding);
        assert!(parse_lms_models("not json", None).is_err());
        assert_eq!(parse_lms_models(LS, None).unwrap().iter().filter(|m| m.loaded).count(), 0);
    }

    #[test]
    fn ollama_tags_and_ps() {
        let tags = r#"{"models":[{"name":"qwen3:4b","size":2500000000,"details":{"quantization_level":"Q4_K_M"}},{"name":"llama3.2:latest","size":2000000000,"details":{}}]}"#;
        let ps = r#"{"models":[{"name":"qwen3:4b","model":"qwen3:4b","context_length":8192}]}"#;
        let m = parse_ollama_local(tags, Some(ps)).unwrap();
        assert_eq!((m[0].id.as_str(), m[0].loaded, m[0].context_length), ("qwen3:4b", true, Some(8192)));
        assert!(!m[1].loaded);
    }

    #[test]
    fn pull_progress_lines() {
        let p = parse_ollama_pull_line(r#"{"status":"pulling 6a0746a1ec1a","digest":"sha256:6a07","total":2019377376,"completed":241970}"#).unwrap();
        assert_eq!((p.downloaded, p.total, p.done), (Some(241970), Some(2019377376), false));
        assert!(parse_ollama_pull_line(r#"{"status":"success"}"#).unwrap().done);
        assert_eq!(parse_ollama_pull_line(r#"{"error":"pull model manifest: file does not exist"}"#).unwrap().error.as_deref(), Some("pull model manifest: file does not exist"));
        assert!(parse_ollama_pull_line("garbage").is_none());

        let l = parse_lms_get_line("\u{1b}[32m⠋\u{1b}[0m Downloading  45.20% | 1.00 GB / 2.00 GB | 20 MB/s").unwrap();
        assert_eq!((l.downloaded, l.total), (Some(1024 * 1024 * 1024), Some(2 * 1024 * 1024 * 1024)));
        let l = parse_lms_get_line("[####......] 37.5%").unwrap();
        assert_eq!((l.downloaded, l.total), (Some(375), Some(1000)));
        assert!(parse_lms_get_line("Download completed").unwrap().done);
        assert!(parse_lms_get_line("   ").is_none());
    }

    #[test]
    fn lms_commands_and_refs() {
        assert_eq!(lms_get_args("qwen/qwen3-4b"), vec!["get", "qwen/qwen3-4b", "-y"]);
        assert_eq!(lms_load_args("gemma-3-4b", Some(8192)), vec!["load", "gemma-3-4b", "-y", "--context-length", "8192"]);
        assert_eq!(lms_load_args("gemma-3-4b", None), vec!["load", "gemma-3-4b", "-y"]);
        assert_eq!(lms_unload_args("qwen:2"), vec!["unload", "qwen:2"]);
        assert!(valid_model_ref("qwen3:4b"));
        assert!(valid_model_ref("unsloth/Qwen3.6-GGUF@Q4_K_M"));
        assert!(!valid_model_ref("qwen; rm -rf /"));
        assert!(!valid_model_ref("--help"));
        assert!(!valid_model_ref(""));
    }

    /// A quick-launch profile as its TOML file would say it (independent of the struct's fields).
    fn quick(kind: EngineKind, model: &str, port: u16, more: &str) -> Profile {
        let id = serde_json::to_value(kind).unwrap().as_str().unwrap().to_string();
        Profile::from_toml(&format!("name = \"{id}-quick\"\nengine = \"{id}\"\nmodel = '{model}'\nport = {port}\n{more}\n")).unwrap()
    }

    /// What the app passes to `plan_run`: the line `spawn_argv` builds for the quick profile.
    fn real_serve(kind: EngineKind, model: &str) -> Option<(String, u16)> {
        let port = super::super::start_guard::default_start_port(kind);
        let program = crate::profiles::default_program(kind);
        let quick = crate::profiles::quick_profile(kind, Some(model.to_string()), Some(port), None, None);
        serve_line(program, &quick, None).ok().map(|l| (l, port))
    }

    #[test]
    fn library_files_never_need_an_ollama_probe() {
        let mut target = RunTarget { name: Some("qwen3:4b".into()), ..Default::default() };
        assert_eq!(target.ollama_tag(), Some("qwen3:4b"));
        target.path = Some("models/qwen.gguf".into());
        assert_eq!(target.ollama_tag(), None);
        assert!(plan_run(&target, &[EngineKind::Ollama], &[], &[], &real_serve).is_none());
    }

    #[test]
    fn run_plans_prefer_an_engine_that_has_the_model() {
        let lms = parse_lms_models(LS, Some(PS)).unwrap();
        let t = RunTarget { path: Some("D:/models/gemma-3-4b-Q4_K_M.gguf".into()), file_name: Some("gemma-3-4b-Q4_K_M.gguf".into()), ..Default::default() };
        let all = [EngineKind::LmStudio, EngineKind::LlamaCpp, EngineKind::Ollama];
        let p = plan_run(&t, &all, &lms, &[], &real_serve).unwrap();
        assert_eq!((p.engine, p.model.as_str()), (EngineKind::LmStudio, "gemma-3-4b"));
        assert_eq!(p.steps, vec![r#"POST /api/v1/models/load {"echo_load_config":true,"model":"gemma-3-4b"}"#]);

        let loaded = RunTarget { file_name: Some("Qwen3.6-UD-Q4_K_XL.gguf".into()), path: Some("x/Qwen3.6-UD-Q4_K_XL.gguf".into()), ..Default::default() };
        let p = plan_run(&loaded, &all, &lms, &[], &real_serve).unwrap();
        assert!(p.steps.is_empty() && p.reason.contains("Already loaded"));

        // llama.cpp: the step is the exact line the start spawns, on llama-server's own default port.
        let other = RunTarget { path: Some("D:/m/other.gguf".into()), ..Default::default() };
        let p = plan_run(&other, &all, &lms, &[], &real_serve).unwrap();
        assert_eq!((p.engine, p.port), (EngineKind::LlamaCpp, Some(9931)));
        // Auto sizing (llama.cpp's --fit decides) and thinking left to the model: no -c, -np,
        // -ngl or --reasoning-budget; -lv 4 so the load details reach the console.
        assert_eq!(p.steps, vec!["llama-server -m D:/m/other.gguf --host 127.0.0.1 --port 9931 -lv 4 --jinja"]);

        let p = plan_run(&other, &[EngineKind::LmStudio], &lms, &[], &real_serve).unwrap();
        assert_eq!(p.engine, EngineKind::LmStudio);

        let tag = RunTarget { name: Some("qwen3:4b".into()), ..Default::default() };
        let p = plan_run(&tag, &[EngineKind::Ollama], &[], &[], &real_serve).unwrap();
        assert_eq!((p.engine, p.steps.len()), (EngineKind::Ollama, 2));
        assert!(plan_run(&other, &[EngineKind::Ollama], &[], &[], &real_serve).is_none());
    }

    #[test]
    fn mlx_folders_run_with_mlx_lm() {
        let folder = "/Users/me/Anvil/models/mlx/mlx-community/Qwen3-1.7B-4bit";
        assert!(looks_like_mlx_folder(folder));
        assert!(looks_like_mlx_folder("/Volumes/ext/Qwen3-4B-8bit/"));
        assert!(looks_like_mlx_folder("C:\\models\\mlx\\o\\n"));
        assert!(!looks_like_mlx_folder("/Users/me/Anvil/models/unsloth/x/Qwen3-4B-Q4_K_M.gguf"));
        assert!(!looks_like_mlx_folder("/Users/me/models/mlx/odd.gguf"));
        let t = RunTarget { path: Some(folder.into()), ..Default::default() };
        let all = [EngineKind::MlxLm, EngineKind::LlamaCpp, EngineKind::LmStudio];
        // Without a profile at hand the plan still names folder and port.
        let p = plan_run(&t, &all, &[], &[], &|_, _| None).unwrap();
        assert_eq!(p.engine, EngineKind::MlxLm);
        assert_eq!(p.steps, vec![format!("mlx_lm.server --model \"{folder}\" --host 127.0.0.1 --port 8090")]);
        // With it, the line is what `mlx_lm.server` is started with, flags included.
        let p = plan_run(&t, &all, &[], &[], &real_serve).unwrap();
        assert_eq!(p.port, Some(8090));
        assert_eq!(p.steps[0], format!("mlx_lm.server --model {folder} --host 127.0.0.1 --port 8090 --max-tokens 32768"), "no thinking switch: the model decides");
        assert!(plan_run(&t, &[EngineKind::LlamaCpp], &[], &[], &real_serve).is_none(), "llama.cpp cannot load an MLX folder");
        let s = support(EngineKind::MlxLm).unwrap();
        assert!(s.can_pull && s.can_load && s.pull_hint.contains("mlx-community/"));
    }

    #[test]
    fn the_previewed_command_is_the_spawned_command() {
        // Every engine Anvil spawns: the line shown (parsed back) is exactly the argv started.
        let cases = [
            (EngineKind::LlamaCpp, "C:/models/My Models/q.gguf", "context = 16384\nparallel = 2\nkv_cache = \"q8_0\"\nargs = [\"--alias\", \"chat\"]"),
            (EngineKind::KoboldCpp, "/m/q.gguf", ""),
            (EngineKind::Llamafile, "/m/q.gguf", ""),
            (EngineKind::MlxLm, "/m/mlx/o/Qwen3-4B-4bit", "thinking = \"off\""),
            (EngineKind::LlamaSwap, "/etc/llama-swap.yaml", ""),
            (EngineKind::Strata, "C:/S/strata-qwen36.json", "parallel = 4"),
            (EngineKind::Ollama, "", ""),
        ];
        for (kind, model, more) in cases {
            let p = quick(kind, model, 9940, more);
            let program = crate::profiles::default_program(kind);
            let argv = spawn_argv(&p, None).unwrap();
            let line = serve_line(program, &p, None).unwrap();
            let shown = crate::profiles::split_args(&line).unwrap();
            assert_eq!(shown[0], program);
            assert_eq!(shown[1..], argv[..], "{kind:?}: {line}");
            // The profile editor's preview builds the same argv (LM Studio's is `lms load`, not a server).
            assert_eq!(p.command_preview(program, None).args, argv, "{kind:?}");
            if kind != EngineKind::Ollama {
                assert!(line.contains("9940"), "{kind:?} listens on the profile's port: {line}");
            }
        }
        assert!(spawn_argv(&quick(EngineKind::LmStudio, "qwen3-4b", 1234, ""), None).is_err(), "LM Studio's server is not a process Anvil spawns");
        assert!(spawn_argv(&quick(EngineKind::Strata, "", 8080, ""), None).is_err());
    }

    #[test]
    fn a_start_spells_flags_the_way_the_installed_build_takes_them() {
        use super::super::flags::{HelpFlags, LlamaNames};
        let p = quick(EngineKind::LlamaCpp, "/m/q.gguf", 9941, "mlock = true\ndraft_model = \"/m/d.gguf\"\ndraft_max = 8");
        // The current build (its --help fixture) takes the new spellings.
        let help = HelpFlags::parse(include_str!("../../tests/fixtures/engines/llama-server-help.txt"));
        let current = spawn_argv_with(&p, None, LlamaNames::from_help(Some(&help))).unwrap();
        assert_eq!(current, spawn_argv(&p, None).unwrap(), "no help read: current spellings");
        for flag in ["--load-mode", "--spec-draft-model", "--spec-draft-n-max"] {
            assert!(current.contains(&flag.to_string()), "{flag}: {current:?}");
        }
        assert!(!current.contains(&"--mlock".to_string()) && !current.contains(&"--draft-max".to_string()), "{current:?}");
        // A build from before the renames gets the old ones it still takes.
        let old = spawn_argv_with(&p, None, LlamaNames::LEGACY).unwrap();
        for flag in ["--mlock", "--model-draft", "--draft-max"] {
            assert!(old.contains(&flag.to_string()), "{flag}: {old:?}");
        }
        assert!(!old.contains(&"--load-mode".to_string()), "{old:?}");
    }

    #[test]
    fn secrets_never_reach_the_shown_line() {
        let p = quick(EngineKind::LlamaCpp, "/m/q.gguf", 9931, "args = [\"--api-key\", \"sk-secret\", \"--hf-token=hf_abc\"]");
        let argv = spawn_argv(&p, None).unwrap();
        assert!(argv.contains(&"sk-secret".to_string()), "the process still gets the key");
        let line = serve_line("llama-server", &p, None).unwrap();
        assert!(!line.contains("sk-secret") && !line.contains("hf_abc"), "{line}");
        assert!(line.contains("--api-key *** --hf-token=***"), "{line}");
    }

    #[test]
    fn llama_swap_ops() {
        assert!(support(EngineKind::LlamaSwap).is_some_and(|s| s.can_load && !s.can_pull));
        assert_eq!(llamaswap_load_url("http://127.0.0.1:8080/v1", "qwen3:8b"), "http://127.0.0.1:8080/upstream/qwen3:8b/health");
        assert_eq!(llamaswap_unload_url("http://127.0.0.1:8080/", "org/model"), "http://127.0.0.1:8080/api/models/unload/org%2Fmodel");
        let m = |id: &str, loaded: bool| super::super::EngineModel { id: id.into(), loaded, ..Default::default() };
        let l = llamaswap_local(&[m("b", false), m("a", true)]);
        assert_eq!((l[0].id.as_str(), l[0].loaded, l[0].loaded_as.as_deref()), ("a", true, Some("a")));
    }

    #[test]
    fn lms_already_loaded_matches_keys_copies_and_publishers() {
        use super::super::{EngineModel, EngineStatus};
        let m = |id: &str, loaded: bool, embedding: bool| EngineModel { id: id.into(), loaded, context_length: None, quantization: None, embedding, remote: false, ..Default::default() };
        let st = EngineStatus {
            kind: EngineKind::LmStudio,
            base_url: "http://127.0.0.1:1234".into(),
            running: true,
            version: None,
            models: vec![m("qwen/qwen3-4b:2", true, false), m("gemma-3-12b", false, false), m("nomic-embed", true, true)],
            note: None,
        };
        assert!(lms_already_loaded(Some(&st), "qwen3-4b"));
        assert!(lms_already_loaded(Some(&st), "Qwen/Qwen3-4B"));
        assert!(!lms_already_loaded(Some(&st), "gemma-3-12b"), "listed but not loaded");
        assert!(!lms_already_loaded(Some(&st), "nomic-embed"), "embedding models do not count");
        assert!(!lms_already_loaded(Some(&st), ""));
        assert!(!lms_already_loaded(None, "qwen3-4b"));
        let off = EngineStatus { running: false, ..st };
        assert!(!lms_already_loaded(Some(&off), "qwen3-4b"));
    }
}

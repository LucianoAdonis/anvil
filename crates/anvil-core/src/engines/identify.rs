//! Tell engines apart from what their HTTP APIs return. Pure: `detect.rs` fetches every path in
//! [`PROBE_PATHS`] at once (short timeouts), puts the answers in a [`Responses`], and
//! [`identify`] decides which engine it is. Order matters because engines imitate each other:
//!
//! - Basalt (jesdga95/basalt, a Strata fork) is checked before everything else: it answers
//!   KoboldCpp's `/api/extra/version` (`{"result":"KoboldCpp","version":"1.122.1-basalt-raw"}`)
//!   and llama.cpp's `/props`, but `/health` says `"service": "basalt"`, `/props` has
//!   `build_info: "basalt <version>"` and a `basalt` object, and models are `owned_by: "basalt"`.
//!   While it loads, `/health` answers 503 with `{"status":"starting","service":"basalt",...}`,
//!   which is enough. Fixtures are the answers of Basalt 0.9.0 on an RTX 5090 (2026-12-19).
//! - KoboldCpp answers llama.cpp's `/props` and Ollama's `/api/version`, `/api/tags` and
//!   `/api/ps` (its `/api/version` says `0.7.0`, "ollama compatible, NOT the kcpp version"), so it
//!   is checked first, by `/api/extra/version` (`{"result":"KoboldCpp","version":"1.125.1",...}`).
//!   Source: koboldcpp.py on the `concedo` branch (do_GET), read 2026-11-30.
//! - TabbyAPI also has `/props`; its `/.well-known/serviceinfo` (no key needed) names it
//!   (`{"software":{"name":"TabbyAPI",...}}`, endpoints/core/router.py). Everything under `/v1`
//!   needs a key by default.
//! - llama-swap answers `/running` (`{"running":[...]}`), lists models with
//!   `owned_by: "llama-swap"`, answers `/health` with plain `OK`, and 404s a root `/props`
//!   without `?model=` (internal/server/api.go, auth.go). Its `/api/version` has `commit` and
//!   `build_date`, which Ollama's has not.
//! - llama-server and llamafile serve the same `/props` and `/health` (llamafile 0.10 is
//!   llama-server; mozilla-ai/llamafile docs/api.md). llamafile builds set the build number to
//!   the Unix time (`LLAMA_BUILD_NUMBER := $(shell date +%s)` in BUILD.mk), so its `build_info`
//!   reads `b17...-<commit>`; upstream numbers are about five digits (b12864 in November 2026).
//!   That is the only difference in the responses, so a ten-digit build number means llamafile.
//! - vLLM lists models with `owned_by: "vllm"` and answers `/version` (`{"version":"0.34.0"}`,
//!   open even with `--api-key`).
//! - SGLang lists models with `owned_by: "sglang"`; `/server_info` carries `version` and
//!   `"frontend": "python"` (`/get_server_info` is a deprecated alias).
//! - text-generation-webui: `/v1/internal/model/info` is `{"model_name","lora_names","loader"}`.
//! - LocalAI: `/.well-known/localai.json` (with `endpoints`) and `/version`
//!   (`{"version":"v5.1.1 (<commit>)"}`); its `/v1/models` entries have no `owned_by`.
//! - Lemonade: `/v1/health` carries `version` and `all_models_loaded`; `owned_by: "lemonade"`.
//! - Jan: `owned_by` is `llama.cpp`, `mlx` or `remote` with `created: 1` (src-tauri proxy.rs).
//! - GPT4All: `owned_by: "humanity"`.
//! - Msty Studio's Local AI service is Ollama's API on port 11964 (Msty Studio 2.x docs), so an
//!   Ollama answer on that port is reported as Msty.
//! - MLX-LM (`mlx_lm.server`, 0.32.2 and main, read 2026-12-01): `/health` is
//!   `{"status":"ok"}`, there is no `/props`, and its `/v1/models` entries (the Hugging Face cache
//!   plus the folder it was started with) have no `owned_by`. It is Python's `http.server`: the
//!   `Server` header is `BaseHTTP/0.6 Python/3.x.y`, and an unknown path gets a 404 whose body is
//!   the plain text `Not Found` (llama-server answers JSON). With no Hugging Face cache folder,
//!   0.32.2 answers `/v1/models` with 200 and an empty body, and an empty cache gives
//!   `"data": []`. Checked last, after llama.cpp; with the Python header or the plain 404 the
//!   note names it, otherwise it says "probably".

use serde_json::Value;

use super::probe::{self, ServerProps};
use super::EngineKind;

/// The note on a llama-server that runs in router mode.
pub const ROUTER_NOTE: &str = "llama.cpp router: one URL, models load on demand";

/// Paths fetched for every server that answers `/v1/models`, in the order of [`Responses`].
pub const PROBE_PATHS: [&str; 14] = [
    "/api/v0/models",
    "/api/version",
    "/props",
    "/health",
    "/running",
    "/api/extra/version",
    "/version",
    "/server_info",
    "/.well-known/serviceinfo",
    "/v1/internal/model/info",
    "/.well-known/localai.json",
    "/v1/health",
    "/api/v1/health",
    "/v1/system/info",
];

/// One HTTP answer.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Reply {
    pub status: u16,
    pub body: String,
    /// The `Server` response header, when sent.
    pub server: Option<String>,
}

impl Reply {
    pub fn new(status: u16, body: &str) -> Reply {
        Reply { status, body: body.to_string(), server: None }
    }

    pub fn with_server(mut self, server: &str) -> Reply {
        self.server = Some(server.to_string());
        self
    }
}

/// What one base URL answered. `None` means no answer (connection failed or timed out).
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Responses {
    /// The port, used only as a hint (Msty on 11964).
    pub port: Option<u16>,
    pub models: Option<Reply>,
    pub lmstudio_models: Option<Reply>,
    pub api_version: Option<Reply>,
    pub props: Option<Reply>,
    pub health: Option<Reply>,
    pub running: Option<Reply>,
    pub kobold_version: Option<Reply>,
    pub version: Option<Reply>,
    pub server_info: Option<Reply>,
    pub serviceinfo: Option<Reply>,
    pub textgen_info: Option<Reply>,
    pub localai: Option<Reply>,
    pub v1_health: Option<Reply>,
    pub api_v1_health: Option<Reply>,
    /// mistral.rs: `/v1/system/info`.
    pub system_info: Option<Reply>,
}

impl Responses {
    /// Fill the slots from replies to [`PROBE_PATHS`], in that order.
    pub fn from_probes(port: Option<u16>, models: Option<Reply>, probes: Vec<Option<Reply>>) -> Responses {
        let mut it = probes.into_iter();
        let mut next = || it.next().flatten();
        Responses {
            port,
            models,
            lmstudio_models: next(),
            api_version: next(),
            props: next(),
            health: next(),
            running: next(),
            kobold_version: next(),
            version: next(),
            server_info: next(),
            serviceinfo: next(),
            textgen_info: next(),
            localai: next(),
            v1_health: next(),
            api_v1_health: next(),
            system_info: next(),
        }
    }
}

/// Which engine answered, with what the identifying responses said.
#[derive(Clone, Debug, PartialEq)]
pub struct Identity {
    pub kind: EngineKind,
    pub version: Option<String>,
    pub note: Option<String>,
    /// From llama.cpp-style `/props`, applied to models that report none.
    pub context_length: Option<u64>,
}

fn ok(r: &Option<Reply>) -> Option<&str> {
    r.as_ref().filter(|r| r.status == 200).map(|r| r.body.as_str())
}

fn json(r: &Option<Reply>) -> Option<Value> {
    ok(r).and_then(|b| serde_json::from_str::<Value>(b).ok()).filter(Value::is_object)
}

fn str_at<'a>(v: &'a Value, path: &[&str]) -> Option<&'a str> {
    let mut cur = v;
    for p in path {
        cur = cur.get(*p)?;
    }
    cur.as_str().filter(|s| !s.is_empty())
}

/// `owned_by` and `created` of the first model in an OpenAI `/v1/models` body.
pub fn first_owner(models_body: &str) -> (Option<String>, Option<i64>, bool) {
    let Ok(v) = serde_json::from_str::<Value>(models_body) else { return (None, None, false) };
    let Some(data) = v.get("data").and_then(Value::as_array) else { return (None, None, false) };
    let first = data.first();
    let owner = first.and_then(|m| m.get("owned_by")).and_then(Value::as_str).map(str::to_string);
    let created = first.and_then(|m| m.get("created")).and_then(Value::as_i64);
    let none_owned = !data.is_empty() && data.iter().all(|m| m.get("owned_by").is_none());
    (owner, created, none_owned)
}

/// A llama.cpp `build_info` like `b1764512345-abc1234` whose build number is a Unix time
/// (ten digits or more) comes from a llamafile build.
pub fn is_llamafile_build(build_info: &str) -> bool {
    let Some(rest) = build_info.strip_prefix('b') else { return false };
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.len() >= 10
}

fn id(kind: EngineKind, version: Option<String>, note: Option<&str>) -> Identity {
    Identity { kind, version, note: note.map(str::to_string), context_length: None }
}

/// Whether a `/v1/models` answer looks like an LLM server's, so the identifying paths are worth
/// fetching. A 404 (or 405, 410) means the server has no OpenAI API (a web app's dev server on
/// 5000 or 8000), and a 200 with an HTML page is a site's catch-all route; neither fans out to
/// the thirteen identifying requests on every poll. Anything else is worth a look: JSON, an
/// empty body (MLX-LM 0.32.2 without a cache folder), a key request (401, 403), or a server
/// still loading its model (llama-server answers 503).
pub fn worth_identifying(models: &Reply) -> bool {
    if matches!(models.status, 404 | 405 | 410) {
        return false;
    }
    let body = models.body.trim_start();
    !(models.status == 200 && (body.starts_with('<') || body.get(..9).is_some_and(|h| h.eq_ignore_ascii_case("<!doctype"))))
}

/// Correct an identity by the address it was found at: Docker Model Runner serves llama.cpp (or
/// vLLM, SGLang) under `/engines`, so what answers there is Docker Model Runner whatever its
/// replies look like.
pub fn by_address(base_url: &str, who: Identity) -> Identity {
    let path = base_url.trim_end_matches('/').trim_end_matches("/v1");
    if path.ends_with("/engines") || path.contains("/engines/") {
        let inner = (who.kind != EngineKind::OpenAiCompatible).then(|| who.kind.display_name());
        let note = match inner {
            Some(k) => format!("Docker Model Runner ({k} inside)"),
            None => "Docker Model Runner".to_string(),
        };
        return Identity { kind: EngineKind::DockerModelRunner, note: Some(who.note.filter(|n| n.contains("API key")).unwrap_or(note)), ..who };
    }
    who
}

/// KoboldCpp in admin router mode (`/api/extra/version` says `"router": true`): its `/v1/models`
/// lists every `.kcpps` config as loaded, but only the first is the model it serves
/// (koboldcpp.py, read 2026-12-15).
pub fn kobold_router(r: &Responses) -> bool {
    json(&r.kobold_version).is_some_and(|v| v.get("router").and_then(Value::as_bool) == Some(true))
}

/// Basalt, by `/health` `service`, `/props` `build_info` or its `basalt` object, or `owned_by`.
/// Version from `/props` (`basalt.version`, else `build_info` after "basalt "); the version in
/// its KoboldCpp imitation is not Basalt's and is never used.
fn basalt(r: &Responses, owner: Option<&str>, auth_note: Option<&str>) -> Option<Identity> {
    // Any status: a loading Basalt answers 503 with the same `service`.
    let health = r.health.as_ref().and_then(|h| serde_json::from_str::<Value>(&h.body).ok()).filter(Value::is_object);
    let props = json(&r.props);
    let by_health = health.as_ref().and_then(|v| str_at(v, &["service"])).is_some_and(|s| s.eq_ignore_ascii_case("basalt"));
    let build = props.as_ref().and_then(|v| str_at(v, &["build_info"]));
    let by_props = build.is_some_and(|b| b.to_ascii_lowercase().starts_with("basalt")) || props.as_ref().is_some_and(|v| v.get("basalt").is_some_and(Value::is_object));
    if !(by_health || by_props || owner == Some("basalt")) {
        return None;
    }
    let version = props
        .as_ref()
        .and_then(|v| str_at(v, &["basalt", "version"]).map(str::to_string))
        .or_else(|| build.and_then(|b| b.split_once(' ')).map(|(_, v)| v.trim().to_string()))
        .filter(|v| !v.is_empty());
    let context_length = props
        .as_ref()
        .and_then(|v| v.pointer("/default_generation_settings/n_ctx"))
        .or_else(|| health.as_ref().and_then(|v| v.get("max_context")))
        .and_then(Value::as_u64)
        .filter(|c| *c > 0);
    let starting = health.as_ref().and_then(|v| str_at(v, &["status"])).is_some_and(|s| s != "ok");
    let note = auth_note.or(starting.then_some("Basalt is loading its model"));
    let mut i = id(EngineKind::Basalt, version, note);
    i.context_length = context_length;
    Some(i)
}

/// Decide which engine answered. `None` when `/v1/models` got no answer at all (nothing
/// listens). Never panics on unexpected bodies.
pub fn identify(r: &Responses) -> Option<Identity> {
    let models = r.models.as_ref()?;
    let auth = matches!(models.status, 401 | 403);
    let auth_note = auth.then_some("the server needs an API key");
    let (owner, created, none_owned) = if models.status == 200 { first_owner(&models.body) } else { (None, None, false) };
    let owner = owner.as_deref();

    // Basalt first: it imitates KoboldCpp's /api/extra/version and llama.cpp's /props.
    if let Some(i) = basalt(r, owner, auth_note) {
        return Some(i);
    }

    // KoboldCpp next: it imitates llama.cpp's /props and Ollama's /api/*.
    // Its /props carries the context it was started with (`n_ctx`), like llama-server's.
    let kobold_ctx = || probe::parse_server_props(ok(&r.props), None).and_then(|p| p.context_length);
    if let Some(v) = json(&r.kobold_version).filter(|v| str_at(v, &["result"]).is_some_and(|s| s.eq_ignore_ascii_case("koboldcpp"))) {
        let protected = v.get("protected").and_then(Value::as_bool) == Some(true);
        let note = if protected { Some("KoboldCpp is password-protected: add its password as this server's API key") } else if kobold_router(r) { Some("KoboldCpp router mode: it lists every config; the first is the one loaded") } else { auth_note };
        let mut i = id(EngineKind::KoboldCpp, str_at(&v, &["version"]).map(str::to_string), note);
        i.context_length = kobold_ctx();
        return Some(i);
    }
    let service = json(&r.serviceinfo);
    let service_name = service.as_ref().and_then(|v| str_at(v, &["software", "name"]).map(str::to_ascii_lowercase));
    if service_name.as_deref() == Some("koboldcpp") || owner == Some("koboldcpp") {
        let v = service.as_ref().and_then(|v| str_at(v, &["software", "version"]).map(str::to_string));
        let mut i = id(EngineKind::KoboldCpp, v, auth_note);
        i.context_length = kobold_ctx();
        return Some(i);
    }
    if service_name.as_deref() == Some("tabbyapi") || owner == Some("tabbyAPI") {
        let v = service.as_ref().and_then(|v| str_at(v, &["software", "version"]).map(str::to_string));
        let note = if auth { "TabbyAPI needs a key: copy api_key from api_tokens.yml in its folder" } else { "TabbyAPI (ExLlamaV3)" };
        return Some(id(EngineKind::TabbyApi, v, Some(note)));
    }

    // LM Studio's native REST lists every downloaded model with its state.
    if let Some(body) = ok(&r.lmstudio_models) {
        if (body.contains("\"state\"") || body.contains("compatibility_type")) && probe::parse_lmstudio_models(body).is_ok() {
            return Some(id(EngineKind::LmStudio, None, None));
        }
    }

    // mistral.rs: `/v1/system/info`, or its model list (`owned_by: "local"`) with a plain `OK`
    // health (mistralrs-server-core handlers.rs, read 2026-12-15; not yet checked against a
    // running server). It defaults to LM Studio's port 1234, so it comes right after LM Studio.
    let plain_ok = ok(&r.health).is_some_and(|b| b.trim() == "OK");
    if json(&r.system_info).is_some() || (owner == Some("local") && plain_ok) {
        return Some(id(EngineKind::MistralRs, None, Some(auth_note.unwrap_or("mistral.rs support in Anvil is untested"))));
    }

    // llama-swap
    let running_list = json(&r.running).is_some_and(|v| v.get("running").is_some_and(Value::is_array));
    let health_ok_text = ok(&r.health).is_some_and(|b| b.trim() == "OK");
    let swap_version = json(&r.api_version).filter(|v| v.get("commit").is_some() || v.get("build_date").is_some());
    if owner == Some("llama-swap") || running_list || (health_ok_text && swap_version.is_some()) {
        let v = swap_version.as_ref().and_then(|v| str_at(v, &["version"]).map(str::to_string));
        return Some(id(EngineKind::LlamaSwap, v, auth_note.or(Some("llama-swap router: models start on first request"))));
    }

    // LocalAI
    let localai = json(&r.localai).filter(|v| v.get("endpoints").is_some() || v.get("version").is_some());
    let version_json = json(&r.version);
    let version_str = version_json.as_ref().and_then(|v| str_at(v, &["version"]).map(str::to_string));
    let localai_version_shape = version_str.as_deref().is_some_and(|s| s.starts_with('v') && s.contains(" ("));
    if localai.is_some() || localai_version_shape {
        let v = localai.as_ref().and_then(|v| str_at(v, &["version"]).map(str::to_string)).or(version_str.clone());
        return Some(id(EngineKind::LocalAi, v, auth_note));
    }

    // Lemonade
    let lemonade_health = json(&r.v1_health)
        .or_else(|| json(&r.api_v1_health))
        .filter(|v| v.get("all_models_loaded").is_some() || v.get("model_loaded").is_some());
    if lemonade_health.is_some() || owner == Some("lemonade") {
        let v = lemonade_health.as_ref().and_then(|v| str_at(v, &["version"]).map(str::to_string));
        return Some(id(EngineKind::Lemonade, v, auth_note));
    }

    // SGLang
    let server_info = json(&r.server_info).filter(|v| v.get("frontend").is_some() || v.get("model_path").is_some());
    if server_info.is_some() || owner == Some("sglang") {
        let v = server_info.as_ref().and_then(|v| str_at(v, &["version"]).map(str::to_string));
        let mut i = id(EngineKind::Sglang, v, auth_note);
        i.context_length = server_info.as_ref().and_then(|v| v.get("context_length")).and_then(Value::as_u64).filter(|c| *c > 0);
        return Some(i);
    }

    // vLLM: by owner, or by /version when the model list needs a key.
    if owner == Some("vllm") || (auth && version_str.is_some()) {
        return Some(id(EngineKind::Vllm, version_str, auth_note));
    }

    // text-generation-webui
    if let Some(v) = json(&r.textgen_info).filter(|v| v.get("model_name").is_some() && v.get("lora_names").is_some()) {
        let note = str_at(&v, &["loader"]).map(|l| format!("loader: {l}"));
        return Some(Identity { kind: EngineKind::TextGen, version: None, note: note.or(auth_note.map(str::to_string)), context_length: None });
    }

    if owner == Some("humanity") {
        return Some(id(EngineKind::Gpt4All, None, None));
    }
    if matches!(owner, Some("llama.cpp" | "mlx" | "remote")) && created == Some(1) {
        return Some(id(EngineKind::Jan, None, auth_note));
    }

    // Ollama's API (KoboldCpp was ruled out above). Msty Studio serves it on 11964.
    if let Some(body) = ok(&r.api_version) {
        if let Ok(version) = probe::parse_ollama_version(body) {
            if r.port == Some(11964) {
                return Some(id(EngineKind::Msty, Some(version), Some("Msty Studio's Local AI service (Ollama API)")));
            }
            return Some(id(EngineKind::Ollama, Some(version), None));
        }
    }

    // Strata, llama.cpp and llamafile answer /props or /health.
    if let Some(p) = probe::parse_server_props(ok(&r.props), ok(&r.health)) {
        let ServerProps { is_strata, version, context_length, .. } = p;
        let kind = if is_strata {
            EngineKind::Strata
        } else if version.as_deref().is_some_and(is_llamafile_build) {
            EngineKind::Llamafile
        } else {
            EngineKind::LlamaCpp
        };
        // A llama-server in router mode serves many models from one URL (`engines::router`).
        let router = kind == EngineKind::LlamaCpp && ok(&r.props).is_some_and(super::router::is_router_props);
        let note = auth_note.or(router.then_some(ROUTER_NOTE)).map(str::to_string);
        return Some(Identity { kind, version, note, context_length });
    }

    // MLX-LM: a shape, plus Python's http.server fingerprints when present.
    let health_status_ok = json(&r.health).is_some_and(|v| str_at(&v, &["status"]) == Some("ok"));
    if health_status_ok && ok(&r.props).is_none() {
        let python_server = [&r.models, &r.health].iter().any(|x| x.as_ref().and_then(|x| x.server.as_deref()).is_some_and(|s| s.starts_with("BaseHTTP/") && s.contains("Python/")));
        let plain_404 = r.props.as_ref().is_some_and(|p| p.status == 404 && p.body.trim() == "Not Found");
        let empty_list = models.status == 200 && {
            let b = models.body.trim();
            b.is_empty() || serde_json::from_str::<Value>(b).ok().and_then(|v| v.get("data").and_then(Value::as_array).map(Vec::is_empty)).unwrap_or(false)
        };
        if python_server || plain_404 {
            if none_owned || empty_list {
                return Some(id(EngineKind::MlxLm, None, Some("MLX-LM (mlx_lm.server)")));
            }
        } else if none_owned {
            return Some(id(EngineKind::MlxLm, None, Some("probably MLX-LM (mlx_lm.server), judged by the shape of /health and /v1/models")));
        }
    }

    // MLX-LM whose generation thread died answers /health with 503 {"status":"unavailable"}
    // (mlx_lm/server.py `is_healthy`, read 2026-12-15).
    let mlx_down = r.health.as_ref().is_some_and(|h| {
        h.status == 503
            && h.server.as_deref().is_some_and(|s| s.contains("Python/"))
            && serde_json::from_str::<Value>(&h.body).ok().is_some_and(|v| str_at(&v, &["status"]) == Some("unavailable"))
    });
    if mlx_down {
        return Some(id(EngineKind::MlxLm, None, Some("MLX-LM's generation stopped; restart the server")));
    }

    let hint = match r.port {
        Some(1234) | Some(1235) => Some("port 1234 is LM Studio's server (with API tokens on, add the token) and mistral.rs's default"),
        Some(12434) => Some("port 12434 is Docker Model Runner's; its API is under /engines (add http://127.0.0.1:12434/engines)"),
        Some(1337) | Some(6767) => Some("port 1337 is Jan's Local API Server; 6767 is `jan serve`"),
        Some(4891) => Some("port 4891 is GPT4All's server; switch it on in GPT4All's settings"),
        Some(5000) => Some("port 5000 is TabbyAPI's and text-generation-webui's default"),
        _ => None,
    };
    Some(Identity { kind: EngineKind::OpenAiCompatible, version: None, note: auth_note.or(hint).map(str::to_string), context_length: None })
}

#[cfg(test)]
mod tests {
    use super::*;

    const KOBOLD_VERSION: &str = include_str!("../../tests/fixtures/engines/koboldcpp_api_extra_version.json");
    const KOBOLD_MODELS: &str = include_str!("../../tests/fixtures/engines/koboldcpp_v1_models.json");
    const KOBOLD_PROPS: &str = include_str!("../../tests/fixtures/engines/koboldcpp_props.json");
    const SWAP_RUNNING: &str = include_str!("../../tests/fixtures/engines/llamaswap_running.json");
    const SWAP_MODELS: &str = include_str!("../../tests/fixtures/engines/llamaswap_v1_models.json");
    const SWAP_VERSION: &str = include_str!("../../tests/fixtures/engines/llamaswap_api_version.json");
    const LLAMA_PROPS: &str = include_str!("../../tests/fixtures/engines/llamacpp_props.json");
    const LLAMA_MODELS: &str = include_str!("../../tests/fixtures/engines/llamacpp_v1_models.json");
    const LLAMAFILE_PROPS: &str = include_str!("../../tests/fixtures/engines/llamafile_props.json");
    const VLLM_MODELS: &str = include_str!("../../tests/fixtures/engines/vllm_v1_models.json");
    const SGLANG_INFO: &str = include_str!("../../tests/fixtures/engines/sglang_server_info.json");
    const SGLANG_MODELS: &str = include_str!("../../tests/fixtures/engines/sglang_v1_models.json");
    const TABBY_SERVICE: &str = include_str!("../../tests/fixtures/engines/tabbyapi_serviceinfo.json");
    const TEXTGEN_INFO: &str = include_str!("../../tests/fixtures/engines/textgen_model_info.json");
    const TEXTGEN_MODELS: &str = include_str!("../../tests/fixtures/engines/textgen_v1_models.json");
    const LOCALAI_JSON: &str = include_str!("../../tests/fixtures/engines/localai_well_known.json");
    const LOCALAI_MODELS: &str = include_str!("../../tests/fixtures/engines/localai_v1_models.json");
    const LEMONADE_HEALTH: &str = include_str!("../../tests/fixtures/engines/lemonade_health.json");
    const LEMONADE_MODELS: &str = include_str!("../../tests/fixtures/engines/lemonade_v1_models.json");
    const JAN_MODELS: &str = include_str!("../../tests/fixtures/engines/jan_v1_models.json");
    const GPT4ALL_MODELS: &str = include_str!("../../tests/fixtures/engines/gpt4all_v1_models.json");
    const MLX_MODELS: &str = include_str!("../../tests/fixtures/engines/mlxlm_v1_models.json");

    fn ok(body: &str) -> Option<Reply> {
        Some(Reply::new(200, body))
    }
    fn not_found() -> Option<Reply> {
        Some(Reply::new(404, "Not Found"))
    }
    fn base(port: u16, models: &str) -> Responses {
        Responses { port: Some(port), models: ok(models), ..Default::default() }
    }
    fn kind(r: &Responses) -> EngineKind {
        identify(r).unwrap().kind
    }

    #[test]
    fn mistral_rs_dmr_and_a_stopped_mlx() {
        // mistral.rs on LM Studio's port: no /api/v0/models, owned_by "local", plain OK health.
        let mut r = base(1234, r#"{"object":"list","data":[{"id":"default","object":"model","created":1,"owned_by":"local"},{"id":"Qwen/Qwen3-4B","object":"model","created":1,"owned_by":"local"}]}"#);
        r.health = ok("OK");
        assert_eq!(kind(&r), EngineKind::MistralRs);
        let mut r = base(1234, r#"{"data":[]}"#);
        r.system_info = ok(r#"{"version":"0.8.0"}"#);
        assert_eq!(kind(&r), EngineKind::MistralRs);
        // A key-protected server on 1234 says what usually listens there.
        let r = Responses { port: Some(1234), models: Some(Reply::new(401, "")), ..Default::default() };
        assert_eq!(kind(&r), EngineKind::OpenAiCompatible);
        // Docker Model Runner: llama.cpp under /engines.
        let mut r = base(12434, LLAMA_MODELS);
        r.props = ok(LLAMA_PROPS);
        let who = by_address("http://127.0.0.1:12434/engines", identify(&r).unwrap());
        assert_eq!(who.kind, EngineKind::DockerModelRunner);
        assert!(who.note.unwrap().contains("llama.cpp inside"));
        assert_eq!(by_address("http://127.0.0.1:9931", identify(&r).unwrap()).kind, EngineKind::LlamaCpp);
        // MLX-LM whose generation thread died.
        let mut r = base(8090, r#"{"object":"list","data":[]}"#);
        r.health = Some(Reply::new(503, r#"{"status":"unavailable"}"#).with_server("BaseHTTP/0.6 Python/3.12.4"));
        let who = identify(&r).unwrap();
        assert_eq!(who.kind, EngineKind::MlxLm);
        assert!(who.note.unwrap().contains("restart"));
    }

    #[test]
    fn nothing_listening_is_none() {
        assert_eq!(identify(&Responses::default()), None);
    }

    const BASALT_HEALTH: &str = include_str!("../../tests/fixtures/engines/basalt_health.json");
    const BASALT_PROPS: &str = include_str!("../../tests/fixtures/engines/basalt_props.json");
    const BASALT_MODELS: &str = include_str!("../../tests/fixtures/engines/basalt_v1_models.json");
    const BASALT_KOBOLD: &str = include_str!("../../tests/fixtures/engines/basalt_api_extra_version.json");
    const BASALT_STARTING: &str = include_str!("../../tests/fixtures/engines/basalt_health_starting.json");

    #[test]
    fn basalt_while_it_loads() {
        // Captured at t+1.1 s on Basalt 0.9.0: /health is a 503 that still names the service.
        let mut r = base(8080, r#"{"object":"list","data":[],"models":[]}"#);
        r.kobold_version = ok(BASALT_KOBOLD);
        r.health = Some(Reply::new(503, BASALT_STARTING));
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::Basalt);
        assert_eq!(i.note.as_deref(), Some("Basalt is loading its model"));
    }

    #[test]
    fn basalt_beats_its_koboldcpp_and_llamacpp_imitations() {
        let mut r = base(8080, BASALT_MODELS);
        r.kobold_version = ok(BASALT_KOBOLD);
        r.props = ok(BASALT_PROPS);
        r.health = ok(BASALT_HEALTH);
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::Basalt);
        assert_eq!(i.version.as_deref(), Some("0.9.0"));
        assert_eq!(i.context_length, Some(32768));
        assert_eq!(i.note, None);
        // Any one of its marks is enough.
        let mut only_health = base(8080, LLAMA_MODELS);
        only_health.kobold_version = ok(BASALT_KOBOLD);
        only_health.health = ok(BASALT_HEALTH);
        assert_eq!(kind(&only_health), EngineKind::Basalt);
        let mut only_props = base(8080, LLAMA_MODELS);
        only_props.props = ok(BASALT_PROPS);
        assert_eq!(kind(&only_props), EngineKind::Basalt);
        let mut only_owner = base(8080, BASALT_MODELS);
        only_owner.kobold_version = ok(BASALT_KOBOLD);
        assert_eq!(kind(&only_owner), EngineKind::Basalt);
        // Real KoboldCpp and llama.cpp stay what they are.
        let mut kobold = base(5001, KOBOLD_MODELS);
        kobold.kobold_version = ok(KOBOLD_VERSION);
        kobold.props = ok(KOBOLD_PROPS);
        assert_eq!(kind(&kobold), EngineKind::KoboldCpp);
        let mut llama = base(8080, LLAMA_MODELS);
        llama.props = ok(LLAMA_PROPS);
        assert_eq!(kind(&llama), EngineKind::LlamaCpp);
    }

    #[test]
    fn koboldcpp_beats_its_llamacpp_and_ollama_imitations() {
        let mut r = base(5001, KOBOLD_MODELS);
        r.kobold_version = ok(KOBOLD_VERSION);
        r.props = ok(KOBOLD_PROPS);
        r.api_version = ok(r#"{"version":"0.7.0"}"#);
        r.api_v1_health = not_found();
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::KoboldCpp);
        assert_eq!(i.version.as_deref(), Some("1.125.1"));
        // Without /api/extra/version, owned_by still names it (never Ollama or llama.cpp).
        r.kobold_version = not_found();
        assert_eq!(kind(&r), EngineKind::KoboldCpp);
    }

    #[test]
    fn llama_swap_by_running_owner_or_plain_ok_health() {
        let mut r = base(8080, SWAP_MODELS);
        r.props = Some(Reply::new(404, r#"{"error":"no model id could be identified"}"#));
        r.health = ok("OK");
        r.running = ok(SWAP_RUNNING);
        r.api_version = ok(SWAP_VERSION);
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::LlamaSwap);
        assert_eq!(i.version.as_deref(), Some("v278"));
        let mut only_running = base(8080, LLAMA_MODELS);
        only_running.running = ok(SWAP_RUNNING);
        assert_eq!(kind(&only_running), EngineKind::LlamaSwap);
        let mut only_health = base(8080, LLAMA_MODELS);
        only_health.health = ok("OK");
        only_health.api_version = ok(SWAP_VERSION);
        assert_eq!(kind(&only_health), EngineKind::LlamaSwap);
        // A swap /api/version is not Ollama's.
        assert_ne!(kind(&only_health), EngineKind::Ollama);
    }

    #[test]
    fn llamacpp_router_is_llamacpp_with_a_note() {
        let mut r = base(9931, r#"{"data":[{"id":"qwen","owned_by":"llamacpp","status":{"value":"unloaded"}}]}"#);
        r.props = ok(r#"{"role":"router","max_instances":4,"models_autoload":true,"model_alias":"llama-server","model_path":"none","default_generation_settings":{"params":{},"n_ctx":0},"build_info":"b12500-abc"}"#);
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::LlamaCpp);
        assert_eq!(i.note.as_deref(), Some(ROUTER_NOTE));
        assert_eq!(i.context_length, None);
    }

    #[test]
    fn llamacpp_and_llamafile_differ_only_by_build_number() {
        let mut r = base(9931, LLAMA_MODELS);
        r.props = ok(LLAMA_PROPS);
        r.health = ok(r#"{"status":"ok"}"#);
        r.v1_health = ok(r#"{"status":"ok"}"#);
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::LlamaCpp);
        assert_eq!(i.version.as_deref(), Some("b12864-0a1b2c3d"));
        assert_eq!(i.context_length, Some(65536));
        r.props = ok(LLAMAFILE_PROPS);
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::Llamafile);
        assert!(is_llamafile_build("b1765432100-0177dcc"));
        assert!(!is_llamafile_build("b12864-0a1b2c3d"));
        assert!(!is_llamafile_build("Strata 0.2.21"));
    }

    #[test]
    fn vllm_by_owner_or_by_version_behind_a_key() {
        let mut r = base(8000, VLLM_MODELS);
        r.version = ok(r#"{"version":"0.34.0"}"#);
        r.health = ok("");
        let i = identify(&r).unwrap();
        assert_eq!((i.kind, i.version.as_deref()), (EngineKind::Vllm, Some("0.34.0")));
        let mut locked = Responses { port: Some(8000), models: Some(Reply::new(401, r#"{"error":"Unauthorized"}"#)), ..Default::default() };
        locked.version = ok(r#"{"version":"0.34.0"}"#);
        let i = identify(&locked).unwrap();
        assert_eq!(i.kind, EngineKind::Vllm);
        assert_eq!(i.note.as_deref(), Some("the server needs an API key"));
    }

    #[test]
    fn sglang_by_server_info() {
        let mut r = base(30000, SGLANG_MODELS);
        r.server_info = ok(SGLANG_INFO);
        let i = identify(&r).unwrap();
        assert_eq!((i.kind, i.version.as_deref()), (EngineKind::Sglang, Some("0.5.23")));
        assert_eq!(i.context_length, Some(40960));
        assert_eq!(kind(&base(30000, SGLANG_MODELS)), EngineKind::Sglang, "owned_by alone");
    }

    #[test]
    fn tabbyapi_without_a_key() {
        let mut r = Responses { port: Some(5000), models: Some(Reply::new(401, "{}")), ..Default::default() };
        r.serviceinfo = ok(TABBY_SERVICE);
        r.props = ok(r#"{"total_slots":1,"default_generation_settings":{"n_ctx":32768}}"#);
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::TabbyApi);
        assert!(i.note.unwrap().contains("api_tokens.yml"));
    }

    #[test]
    fn textgen_names_its_loader() {
        let mut r = base(5000, TEXTGEN_MODELS);
        r.textgen_info = ok(TEXTGEN_INFO);
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::TextGen);
        assert_eq!(i.note.as_deref(), Some("loader: llama.cpp"));
    }

    #[test]
    fn localai_by_discovery_document_or_version_shape() {
        let mut r = base(8080, LOCALAI_MODELS);
        r.localai = ok(LOCALAI_JSON);
        r.health = Some(Reply::new(404, "not found"));
        assert_eq!(identify(&r).unwrap().version.as_deref(), Some("v5.1.1 (cd087078284be57eab60b2fe5c7901d6ea2c133d)"));
        assert_eq!(kind(&r), EngineKind::LocalAi);
        let mut v = base(8080, LOCALAI_MODELS);
        v.version = ok(r#"{"version":"v5.1.1 (9f8e7d6)"}"#);
        assert_eq!(kind(&v), EngineKind::LocalAi);
    }

    #[test]
    fn lemonade_by_health() {
        let mut r = base(13305, LEMONADE_MODELS);
        r.v1_health = ok(LEMONADE_HEALTH);
        let i = identify(&r).unwrap();
        assert_eq!((i.kind, i.version.as_deref()), (EngineKind::Lemonade, Some("2026.48.3")));
        let mut old = base(8000, LEMONADE_MODELS);
        old.api_v1_health = ok(LEMONADE_HEALTH);
        assert_eq!(kind(&old), EngineKind::Lemonade);
    }

    #[test]
    fn desktop_apps_by_owner() {
        assert_eq!(kind(&base(1337, JAN_MODELS)), EngineKind::Jan);
        assert_eq!(kind(&base(4891, GPT4ALL_MODELS)), EngineKind::Gpt4All);
        // A llama-server's owned_by is "llamacpp", and its created is a real time: not Jan.
        assert_ne!(kind(&base(8080, LLAMA_MODELS)), EngineKind::Jan);
    }

    #[test]
    fn ollama_and_msty() {
        let mut r = base(11434, r#"{"object":"list","data":[{"id":"qwen3:8b","object":"model","created":1764500000,"owned_by":"library"}]}"#);
        r.api_version = ok(r#"{"version":"0.12.3"}"#);
        assert_eq!(kind(&r), EngineKind::Ollama);
        r.port = Some(11964);
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::Msty);
        assert!(i.note.unwrap().contains("Ollama API"));
    }

    #[test]
    fn strata_stays_strata() {
        let mut r = base(8080, LLAMA_MODELS);
        r.health = ok(r#"{"service":"Strata","max_context":65536}"#);
        r.props = ok(r#"{"n_ctx":32768,"engine_version":"0.1.67"}"#);
        assert_eq!(kind(&r), EngineKind::Strata);
    }

    #[test]
    fn mlx_lm_by_shape_last() {
        let mut r = base(8080, MLX_MODELS);
        r.health = ok(r#"{"status":"ok"}"#);
        // /props timed out: only the shape is left, so the note hedges.
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::MlxLm);
        assert!(i.note.unwrap().starts_with("probably"));
        // Python's plain-text 404 names it.
        r.props = Some(Reply::new(404, "Not Found"));
        assert_eq!(identify(&r).unwrap().note.as_deref(), Some("MLX-LM (mlx_lm.server)"));
        // LocalAI also lists models without owned_by, but names itself first.
        r.localai = ok(LOCALAI_JSON);
        assert_eq!(kind(&r), EngineKind::LocalAi);
    }

    #[test]
    fn mlx_lm_by_its_python_server_fingerprints() {
        // Built from mlx_lm/server.py 0.32.2 (see the fixture's _source); not a capture.
        let r = real(include_str!("../../tests/fixtures/engines/mlxlm_probe_from_source.json"), 8090);
        let i = identify(&r).unwrap();
        assert_eq!((i.kind, i.note.as_deref()), (EngineKind::MlxLm, Some("MLX-LM (mlx_lm.server)")));
        let models = probe::parse_openai_models(&r.models.clone().unwrap().body).unwrap();
        assert_eq!(models[0].id, "/Users/me/Anvil/models/mlx/mlx-community/Qwen3-1.7B-4bit");

        // 0.32.2 with no Hugging Face cache folder: 200 and an empty body. Still MLX-LM.
        let mut empty = r.clone();
        empty.models = Some(Reply::new(200, "").with_server("BaseHTTP/0.6 Python/3.12.7"));
        assert_eq!(kind(&empty), EngineKind::MlxLm);
        // An empty cache: "data": []. The plain-text 404 alone is enough.
        let mut none = base(8090, r#"{"object":"list","data":[]}"#);
        none.health = ok(r#"{"status":"ok"}"#);
        none.props = Some(Reply::new(404, "Not Found"));
        assert_eq!(kind(&none), EngineKind::MlxLm);
        // The same empty list from a server with JSON errors and no Python header is not claimed.
        none.props = Some(Reply::new(404, r#"{"error":{"code":404,"message":"File Not Found","type":"not_found_error"}}"#));
        assert_eq!(kind(&none), EngineKind::OpenAiCompatible);
        // llama-server (props answers) stays llama.cpp even on MLX-LM's port.
        let mut llama = base(8090, LLAMA_MODELS);
        llama.health = ok(r#"{"status":"ok"}"#);
        llama.props = ok(LLAMA_PROPS);
        assert_eq!(kind(&llama), EngineKind::LlamaCpp);
    }

    #[test]
    fn unknown_servers_stay_generic_with_a_port_hint() {
        let r = Responses { port: Some(1337), models: Some(Reply::new(401, "")), ..Default::default() };
        let i = identify(&r).unwrap();
        assert_eq!(i.kind, EngineKind::OpenAiCompatible);
        assert_eq!(i.note.as_deref(), Some("the server needs an API key"));
        let i = identify(&base(1337, r#"{"data":[{"id":"x","owned_by":"someone"}]}"#)).unwrap();
        assert!(i.note.unwrap().contains("Jan"));
        assert_eq!(kind(&base(9999, "garbage")), EngineKind::OpenAiCompatible);
    }

    /// A whole probe captured from a real server (`examples/engine_e2e.rs dump`, sanitized):
    /// every path in `PROBE_PATHS` plus `/v1/models`, each `{status, body, server?}` or null.
    fn real(capture: &str, port: u16) -> Responses {
        let v: Value = serde_json::from_str(capture).unwrap();
        let reply = |p: &str| {
            v.get(p).filter(|x| !x.is_null()).map(|x| {
                let r = Reply::new(x["status"].as_u64().unwrap() as u16, x["body"].as_str().unwrap());
                match x["server"].as_str() {
                    Some(s) => r.with_server(s),
                    None => r,
                }
            })
        };
        Responses::from_probes(Some(port), reply("/v1/models"), PROBE_PATHS.iter().map(|p| reply(p)).collect())
    }

    #[test]
    fn real_servers_captured_on_windows() {
        // Captured 2026-11-30 on Windows 11 from the builds Anvil installs (docs/E2E-ENGINES.md).
        let i = identify(&real(include_str!("../../tests/fixtures/engines/real_koboldcpp.json"), 5001)).unwrap();
        assert_eq!((i.kind, i.version.as_deref(), i.context_length), (EngineKind::KoboldCpp, Some("1.125.1"), Some(8192)));
        let i = identify(&real(include_str!("../../tests/fixtures/engines/real_llamafile.json"), 8080)).unwrap();
        assert_eq!((i.kind, i.context_length), (EngineKind::Llamafile, Some(8192)));
        assert!(i.version.unwrap().starts_with("b1789468725-"), "llamafile 0.10.6 numbers builds by Unix time");
        for (capture, loaded) in [
            (include_str!("../../tests/fixtures/engines/real_llamaswap_idle.json"), false),
            (include_str!("../../tests/fixtures/engines/real_llamaswap_loaded.json"), true),
        ] {
            let r = real(capture, 8080);
            let i = identify(&r).unwrap();
            assert_eq!((i.kind, i.version.as_deref()), (EngineKind::LlamaSwap, Some("v278")));
            let models = probe::parse_openai_models(&r.models.unwrap().body).unwrap();
            assert_eq!(models[0].loaded, loaded);
        }
        let i = identify(&real(include_str!("../../tests/fixtures/engines/real_ollama_empty.json"), 11434)).unwrap();
        assert_eq!((i.kind, i.version.as_deref()), (EngineKind::Ollama, Some("0.40.19")));
        // LocalAI also answers Ollama's /api/version ("0.9.0"); it must stay LocalAI.
        for capture in [include_str!("../../tests/fixtures/engines/real_localai.json"), include_str!("../../tests/fixtures/engines/real_localai_empty.json")] {
            let r = real(capture, 8080);
            assert_eq!(r.api_version.as_ref().unwrap().status, 200);
            let i = identify(&r).unwrap();
            assert_eq!(i.kind, EngineKind::LocalAi);
            assert!(i.version.unwrap().starts_with("v5.1.1 ("));
        }
    }

    #[test]
    fn only_llm_like_model_lists_are_worth_identifying() {
        assert!(!worth_identifying(&Reply::new(404, "Not Found")), "a dev server without an OpenAI API");
        assert!(!worth_identifying(&Reply::new(405, "")));
        assert!(!worth_identifying(&Reply::new(200, "<!DOCTYPE html><html><body>app</body></html>")), "a catch-all page");
        assert!(!worth_identifying(&Reply::new(200, "  <html>")));
        assert!(worth_identifying(&Reply::new(200, r#"{"data":[]}"#)));
        assert!(worth_identifying(&Reply::new(200, "")), "MLX-LM without a cache folder");
        assert!(worth_identifying(&Reply::new(401, "")), "needs a key");
        assert!(worth_identifying(&Reply::new(503, r#"{"error":{"code":503,"message":"Loading model"}}"#)), "llama-server loading");
    }

    #[test]
    fn probe_slots_follow_the_path_order() {
        let probes: Vec<Option<Reply>> = PROBE_PATHS.iter().map(|p| ok(p)).collect();
        let r = Responses::from_probes(Some(1), None, probes);
        assert_eq!(r.lmstudio_models.unwrap().body, "/api/v0/models");
        assert_eq!(r.kobold_version.unwrap().body, "/api/extra/version");
        assert_eq!(r.api_v1_health.unwrap().body, "/api/v1/health");
        assert_eq!(r.serviceinfo.unwrap().body, "/.well-known/serviceinfo");
    }
}

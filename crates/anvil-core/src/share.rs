//! Sharing results with the community endpoint (Convex, see `convex/http.ts`).
//!
//! Opt-in only. What is sent is a reduced, sanitized copy of a result: no request list, no
//! endpoint, no model path, no profile details beyond context and parallel slots.
//! A short-lived, single-use write ticket binds each request to the chosen server, HTTP method,
//! path and exact body. There is no shared credential in the application.
//!
//! Two formats: `anvil-share/1` carries speed scenarios only; `anvil-share/2` adds the run type,
//! the observed thinking state, quality accuracy and multi-agent levels. The app sends version 2
//! and falls back to version 1 when a server that predates it refuses the schema and the result
//! fits version 1 (a plain quick, standard or deep suite). See docs/COMMUNITY.md.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::bench::runner::public_model_id;
use crate::bench::{BenchResult, Validity};
use crate::{Error, Result};

/// The format this build sends first.
pub const SHARE_SCHEMA: &str = "anvil-share/2";
/// The original speed-only format, still accepted by every server.
pub const SHARE_SCHEMA_V1: &str = "anvil-share/1";
/// Suites a version 1 server accepts.
pub const V1_SUITES: [&str; 3] = ["quick", "standard", "deep"];
/// Run types that can be shared (imported llmbench results are someone else's measurement).
pub const SHARE_RUN_TYPES: [&str; 5] = ["suite", "thinking-pair", "parallel-sweep", "quality", "multi-agent"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SharedScenario {
    pub id: String,
    pub concurrency: u32,
    pub prompt_tokens: u32,
    pub max_tokens: u32,
    pub n: u32,
    pub ttft_s: f64,
    pub prefill_tps: f64,
    pub decode_tps: f64,
    pub decode_cv: f64,
    pub aggregate_tps: f64,
    pub errors: u32,
    /// Extra (servers that do not know it drop it): median output tokens per request, so a
    /// rate is never read without the length it was measured over.
    #[serde(default, skip_serializing_if = "is_zero_f64")]
    pub output_tokens: f64,
    /// Extra: requests that stopped under 80% of a fixed output target ("ended early").
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub ended_early: u32,
}

fn is_zero_f64(v: &f64) -> bool {
    *v == 0.0
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SharedHardware {
    pub os: String,
    pub cpu: String,
    pub ram_gb: u64,
    pub gpus: Vec<String>,
    pub vram_gb: u64,
}

/// Quality check summary (v2): accuracy and time, never the questions or answers.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SharedQuality {
    pub version: String,
    pub questions: u32,
    pub passed: u32,
    pub accuracy: f64,
    pub by_category: std::collections::BTreeMap<String, crate::bench::quality::CategoryScore>,
    pub total_s: f64,
    pub mean_latency_s: f64,
    pub output_tokens: u64,
    pub output_tps: f64,
    pub errors: u32,
}

/// One multi-agent level (v2), without the per-turn records.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SharedAgentLevel {
    pub agents: u32,
    pub wall_s: f64,
    pub output_tokens: u64,
    pub aggregate_tps: f64,
    pub latency_p50_s: f64,
    pub latency_p95_s: f64,
    pub ttft_p50_s: f64,
    pub fairness: f64,
    pub errors: u32,
    pub timeouts: u32,
    pub cache_reuse_pct: Option<f64>,
}

/// Multi-agent summary (v2).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SharedAgents {
    pub turns: u32,
    pub system_tokens: u32,
    pub levels: Vec<SharedAgentLevel>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Submission {
    pub schema: String,
    pub install_id: String,
    pub result_id: String,
    pub created_at: String,
    pub anvil_version: String,
    /// Serialized like `EngineKind` ("lmstudio", "llamacpp", ...).
    pub engine: crate::engines::EngineKind,
    pub engine_version: Option<String>,
    pub model: String,
    pub suite: String,
    pub thinking: String,
    pub context: Option<u64>,
    pub parallel: Option<u32>,
    pub hardware: SharedHardware,
    /// "valid" or "noisy".
    pub validity: String,
    pub scenarios: Vec<SharedScenario>,
    /// v2: "suite", "thinking-pair", "parallel-sweep", "quality" or "multi-agent".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_type: Option<String>,
    /// v2: what the responses showed ("off", "on" or "mixed"); None when unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_observed: Option<String>,
    /// v2: quality check summary (run type "quality").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<SharedQuality>,
    /// v2: multi-agent levels (run type "multi-agent").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents: Option<SharedAgents>,
    /// v2: quantization label as the engine reported it (or read from the model's file name), so
    /// a Q4 and a Q8 run of one model are never ranked together.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quant: Option<String>,
    /// v2: KV cache type, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kv_type: Option<String>,
    /// Extra: the engine contradicted the profile the run was started with (see
    /// `BenchResult::settings_not_verified`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub settings_not_verified: bool,
    /// Extra: which settings differed ("slots", "context", ...).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub settings_mismatch: Vec<String>,
}

impl Submission {
    /// The same result in the speed-only `anvil-share/1` format, when it fits: a quick, standard
    /// or deep suite with at least one scenario that has prompt tokens. None for quality,
    /// multi-agent and parallel sweep results, which a version 1 server refuses.
    pub fn to_v1(&self) -> Option<Submission> {
        if self.quality.is_some() || self.agents.is_some() || !V1_SUITES.contains(&self.suite.as_str()) {
            return None;
        }
        let scenarios: Vec<SharedScenario> = self.scenarios.iter().filter(|s| s.prompt_tokens > 0).cloned().collect();
        if scenarios.is_empty() {
            return None;
        }
        Some(Submission {
            schema: SHARE_SCHEMA_V1.into(),
            scenarios,
            run_type: None,
            thinking_observed: None,
            quality: None,
            agents: None,
            quant: None,
            kv_type: None,
            settings_not_verified: false,
            settings_mismatch: Vec::new(),
            ..self.clone()
        })
    }
}

/// Build the `anvil-share/2` payload for a result.
/// - `Err(Error::Invalid("only valid or noisy results can be shared"))` when validity is Invalid.
/// - Imported results (run type "imported" or any other unknown type) are refused.
/// - Quality results carry `quality` (no scenarios); multi-agent results carry `agents` (their
///   per-level scenarios have no prompt size, so they are left out).
/// - `thinking_observed` is the observed state when it is off, on or mixed.
/// - `Err(Error::Invalid("the result has no hardware summary"))` when `hardware` is None.
/// - Scenarios with no successful requests are left out; if none remain,
///   `Err(Error::Invalid("the result has no successful requests"))`.
/// - Each scenario: n = requests.len(), errors = errors.len(), ttft_s / prefill_tps / decode_tps =
///   the medians of the matching Stats, decode_cv = decode_tps.cv, other fields copied
///   (`prompt_tokens` from `prompt_tokens_target`).
/// - model = `public_model_id(&r.model)`; result_id = r.id; created_at = r.created_at;
///   anvil_version = r.anvil_version; engine/engine_version/suite/thinking copied.
/// - context, parallel and kv_type only from what the engine reported (`engine_state`), never
///   from the profile, so an assumed value is never shared as a measured one: None when the
///   engine did not say. quant from the engine's report, else the model's file name.
/// - settings_not_verified and settings_mismatch (setting names) copied from the result.
/// - each scenario also carries its median output tokens and its ended-early count.
/// - validity "valid" or "noisy"; schema = SHARE_SCHEMA; hardware copied field by field
///   (os, cpu, ram_gb, gpus, vram_gb).
pub fn build_submission(r: &BenchResult, install_id: &str) -> Result<Submission> {
    if matches!(r.validity, Validity::Invalid) {
        return Err(Error::Invalid("only valid or noisy results can be shared".to_string()));
    }

    if crate::engines::is_cloud_tag(&r.model) {
        return Err(Error::Invalid("this model runs on a hosted service (a cloud tag), not on this PC, so its numbers are not shared".to_string()));
    }
    let hardware = r.hardware.as_ref().ok_or_else(|| Error::Invalid("the result has no hardware summary".to_string()))?;
    let run_type = if r.run_type.is_empty() { "suite".to_string() } else { r.run_type.clone() };
    if !SHARE_RUN_TYPES.contains(&run_type.as_str()) {
        return Err(Error::Invalid(format!("{run_type} results cannot be shared, only Anvil's own runs")));
    }

    let quality = match (&r.quality, run_type.as_str()) {
        (Some(q), "quality") => {
            if q.questions == 0 || q.errors >= q.questions {
                return Err(Error::Invalid("the result has no successful requests".to_string()));
            }
            Some(SharedQuality {
                version: q.version.clone(),
                questions: q.questions,
                passed: q.passed,
                accuracy: q.accuracy,
                by_category: q.by_category.clone(),
                total_s: q.total_s,
                mean_latency_s: q.mean_latency_s,
                output_tokens: q.output_tokens,
                output_tps: q.output_tps,
                errors: q.errors,
            })
        }
        _ => None,
    };
    let agents = match (&r.agents, run_type.as_str()) {
        (Some(a), "multi-agent") => {
            let levels: Vec<SharedAgentLevel> = a
                .levels
                .iter()
                .filter(|l| l.output_tokens > 0)
                .map(|l| SharedAgentLevel {
                    agents: l.agents,
                    wall_s: l.wall_s,
                    output_tokens: l.output_tokens,
                    aggregate_tps: l.aggregate_tps,
                    latency_p50_s: l.latency_p50_s,
                    latency_p95_s: l.latency_p95_s,
                    ttft_p50_s: l.ttft_p50_s,
                    fairness: l.fairness,
                    errors: l.errors,
                    timeouts: l.timeouts,
                    cache_reuse_pct: l.cache_reuse_pct,
                })
                .collect();
            if levels.is_empty() {
                return Err(Error::Invalid("the result has no successful requests".to_string()));
            }
            let cfg = a.config.clone().unwrap_or_default();
            Some(SharedAgents { turns: cfg.turns, system_tokens: cfg.system_tokens, levels })
        }
        _ => None,
    };

    let mut scenarios: Vec<SharedScenario> = Vec::new();
    for s in &r.scenarios {
        // Multi-agent levels are carried by `agents`; their scenarios have no prompt size.
        if s.requests.is_empty() || agents.is_some() || s.prompt_tokens_target == 0 {
            continue;
        }
        scenarios.push(SharedScenario {
            id: s.id.clone(),
            concurrency: s.concurrency,
            prompt_tokens: s.prompt_tokens_target,
            max_tokens: s.max_tokens,
            n: s.requests.len() as u32,
            ttft_s: s.ttft_s.median,
            prefill_tps: s.prefill_tps.median,
            decode_tps: s.decode_tps.median,
            decode_cv: s.decode_tps.cv,
            aggregate_tps: s.aggregate_tps,
            errors: s.errors.len() as u32,
            output_tokens: s.output_tokens.median,
            ended_early: s.ended_early,
        });
    }

    if scenarios.is_empty() && quality.is_none() && agents.is_none() {
        return Err(Error::Invalid("the result has no successful requests".to_string()));
    }

    // Only what the engine reported: a profile value is an assumption, not a measurement.
    let state = r.engine_state.as_ref();
    let context = state.and_then(|s| s.reported_context());
    let parallel = state.and_then(|s| s.reported_parallel());
    let quant = state.and_then(|s| s.quant.clone()).or_else(|| crate::hf::gguf_quant(&format!("{}{}", r.model, if r.model.to_ascii_lowercase().ends_with(".gguf") { "" } else { ".gguf" })));
    let kv_type = state.and_then(|s| s.reported_kv_type());

    Ok(Submission {
        schema: SHARE_SCHEMA.into(),
        install_id: install_id.into(),
        result_id: r.id.clone(),
        created_at: r.created_at.clone(),
        anvil_version: r.anvil_version.clone(),
        engine: r.engine,
        engine_version: r.engine_version.clone(),
        model: public_model_id(&r.model),
        suite: r.suite.clone(),
        thinking: r.thinking.clone(),
        context,
        parallel,
        hardware: SharedHardware {
            os: hardware.os.clone(),
            cpu: hardware.cpu.clone(),
            ram_gb: hardware.ram_gb,
            gpus: hardware.gpus.clone(),
            vram_gb: hardware.vram_gb,
        },
        validity: match r.validity {
            Validity::Valid => "valid".into(),
            Validity::Noisy => "noisy".into(),
            Validity::Invalid => unreachable!(),
        },
        scenarios,
        run_type: Some(run_type),
        thinking_observed: r.thinking_observed.as_ref().map(|o| o.state.clone()).filter(|s| matches!(s.as_str(), "off" | "on" | "mixed")),
        quality,
        agents,
        quant,
        kv_type,
        settings_not_verified: r.settings_not_verified,
        settings_mismatch: r.settings_mismatch.iter().map(|m| m.setting.clone()).collect(),
    })
}

/// What the app remembers about a result it shared, stored with the result so the Shared badge
/// and Withdraw survive a restart.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ShareRecord {
    /// When the server accepted it (RFC 3339).
    pub at: String,
    /// The server's row id, when it gave one.
    #[serde(default)]
    pub server_id: Option<String>,
    /// The public model name that was sent (the user may rename it before sharing).
    #[serde(default)]
    pub model: String,
}

/// The submission with the public model name the user chose in the share dialog. Paths are cut
/// to the file name, as for the default name; an empty or over-long name is refused.
pub fn with_model_name(mut sub: Submission, name: &str) -> Result<Submission> {
    let name = public_model_id(name.trim());
    if name.is_empty() || name.chars().count() > 200 {
        return Err(Error::Invalid("the public model name must be 1 to 200 characters".into()));
    }
    if name.chars().any(|c| c.is_control()) {
        return Err(Error::Invalid("the public model name has control characters".into()));
    }
    sub.model = name;
    Ok(sub)
}

/// The body of a withdrawal: the install id proves it is the submitter's own row (the
/// server matches its hash) and the result id names the row.
pub fn withdraw_body(install_id: &str, result_id: &str) -> String {
    serde_json::json!({"schema": "anvil-withdraw/1", "install_id": install_id, "result_id": result_id}).to_string()
}

/// A card put online behind a short link (`convex/cards.ts`). The app keeps these, because only
/// the install that made a card can delete it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CardLink {
    pub id: String,
    /// The short link, `https://<deployment>.convex.site/c/<id>`.
    pub url: String,
    /// The server that has it: the community server in Settings may change later.
    pub server: String,
    /// The card's text (`src/lib/card.ts`), so the app knows which card this is.
    pub card: String,
    pub title: String,
    pub made_at: String,
}

/// Put a card online: a ticketed `POST /v1/cards`.
pub async fn make_card_link(base_url: &str, install_id: &str, card: &str, title: &str) -> Result<CardLink> {
    let server = base_url.trim_end_matches('/');
    let body = serde_json::json!({"schema": "anvil-card/1", "install_id": install_id, "card": card}).to_string();
    let (status, text) = write(reqwest::Method::POST, &format!("{server}/v1/cards"), body).await?;
    if status == 404 {
        return Err(Error::Http("this community server does not have short card links yet".into()));
    }
    if !(200..300).contains(&status) {
        return Err(Error::Http(http_error(status, &text).to_string().replacen("sharing failed", "the short link was not made", 1)));
    }
    let v: serde_json::Value = serde_json::from_str(&text)?;
    let (Some(id), Some(url)) = (v["id"].as_str(), v["url"].as_str()) else {
        return Err(Error::Http("the community server's answer had no link in it".into()));
    };
    Ok(CardLink { id: id.into(), url: url.into(), server: server.into(), card: card.into(), title: title.into(), made_at: chrono::Utc::now().to_rfc3339() })
}

/// Delete a card from its server: a ticketed `DELETE /v1/cards/<id>`. A card the server no longer
/// has counts as deleted.
pub async fn delete_card_link(link: &CardLink, install_id: &str) -> Result<()> {
    let body = serde_json::json!({"schema": "anvil-card-delete/1", "install_id": install_id, "card_id": link.id}).to_string();
    let url = format!("{}/v1/cards/{}", link.server.trim_end_matches('/'), urlencode(&link.id));
    let (status, text) = write(reqwest::Method::DELETE, &url, body).await?;
    if (200..300).contains(&status) || (status == 404 && text.contains("not_found")) {
        return Ok(());
    }
    Err(Error::Http(http_error(status, &text).to_string().replacen("sharing failed", "deleting the card failed", 1)))
}

/// Writes carry a private install ID. Never send it over plaintext or follow a redirect,
/// including a redirect during ticket issuance. Loopback HTTP is for local deployments.
fn write_url(url: &str) -> Result<reqwest::Url> {
    let url = reqwest::Url::parse(url).map_err(|_| Error::Invalid("invalid community URL".into()))?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
    if !(url.scheme() == "https" || (local && url.scheme() == "http"))
        || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some()
        || url.query().is_some() || url.fragment().is_some()
    {
        return Err(Error::Invalid("community writes require an HTTPS server URL without credentials, query or fragment".into()));
    }
    Ok(url)
}

/// Must match the UTF-8 request digest in convex/http.ts.
fn write_digest(method: &str, path: &str, body: &str) -> String {
    crate::library::shared::hex(&Sha256::digest(format!("{method}\n{path}\n{body}").as_bytes()))
}

async fn write(method: reqwest::Method, url: &str, body: String) -> Result<(u16, String)> {
    let url = write_url(url)?;
    let mut endpoint = url.clone();
    let (base, _) = url.path().rsplit_once("/v1/").ok_or_else(|| Error::Invalid("invalid community API path".into()))?;
    endpoint.set_path(&format!("{base}/v1/write-ticket"));
    let client = reqwest::Client::builder()
        .user_agent(concat!("anvil/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(45))
        .build()?;
    let digest = write_digest(method.as_str(), url.path(), &body);
    let issued = client.post(endpoint).json(&serde_json::json!({ "digest": digest })).send().await?;
    match issued.status().as_u16() {
        200 => {}
        404 | 503 => return Err(Error::Http("this community server needs write tickets enabled for Anvil 0.15 or newer".into())),
        429 => return Err(Error::Http("too many community requests, try again later".into())),
        status => return Err(Error::Http(format!("community write ticket refused ({status})"))),
    }
    #[derive(Deserialize)]
    struct Ticket { ticket: String }
    let ticket = issued.json::<Ticket>().await?.ticket;
    if !uuid::Uuid::try_parse(&ticket).is_ok_and(|v| v.get_version_num() == 4 && v.to_string() == ticket) {
        return Err(Error::Http("invalid community write ticket".into()));
    }
    let resp = client.request(method, url)
        .header("Content-Type", "application/json")
        .bearer_auth(ticket)
        .body(body)
        .send()
        .await?;
    let status = resp.status().as_u16();
    Ok((status, resp.text().await.unwrap_or_default()))
}

/// Withdraw a shared result: a ticketed `DELETE /v1/results/<result_id>`. The server hides the row
/// ("withdrawn"), or says it never had it ("not_found", also a success for the app).
pub async fn withdraw(base_url: &str, install_id: &str, result_id: &str) -> Result<String> {
    let body = withdraw_body(install_id, result_id);
    let url = format!("{}/v1/results/{}", base_url.trim_end_matches('/'), urlencode(result_id));
    let (status, text) = write(reqwest::Method::DELETE, &url, body).await?;
    if status == 404 {
        return Ok("not_found".into());
    }
    if !(200..300).contains(&status) {
        return Err(Error::Http(http_error(status, &text).to_string().replacen("sharing failed", "withdrawing failed", 1)));
    }
    Ok(serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|v| v["status"].as_str().map(String::from)).unwrap_or_else(|| "withdrawn".into()))
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

/// A random version-4 UUID for this installation (stored in settings, sent only as part of
/// submissions, and hashed by the server before storage).
pub fn new_install_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SubmitOutcome {
    /// "stored" or "duplicate".
    pub status: String,
    pub id: Option<String>,
    /// The format the server accepted ("anvil-share/2", or "anvil-share/1" after a fallback).
    #[serde(default)]
    pub schema: Option<String>,
}

/// True when a refusal means "this server does not know this schema" (a server older than v2).
pub fn refused_schema(status: u16, body: &str) -> bool {
    status == 422
        && serde_json::from_str::<serde_json::Value>(body)
            .ok()
            .and_then(|v| v["details"].as_array().cloned())
            .is_some_and(|d| d.iter().filter_map(|x| x.as_str()).any(|x| x.starts_with("schema:")))
}

/// POST a submission to `<base_url>/v1/results`. A version 2 submission refused by a server that
/// only knows version 1 is sent again as version 1 when it fits (see `Submission::to_v1`).
pub async fn submit(base_url: &str, sub: &Submission) -> Result<SubmitOutcome> {
    match post(base_url, sub).await? {
        Ok(out) => Ok(out),
        Err((status, text)) => {
            if sub.schema != SHARE_SCHEMA_V1 && refused_schema(status, &text) {
                if let Some(v1) = sub.to_v1() {
                    return match post(base_url, &v1).await? {
                        Ok(out) => Ok(out),
                        Err((status, text)) => Err(http_error(status, &text)),
                    };
                }
                return Err(Error::Http(format!(
                    "sharing failed: this server accepts speed suites only (anvil-share/1), and this is a {} result that needs a server with anvil-share/2",
                    sub.run_type.as_deref().unwrap_or("non-suite")
                )));
            }
            Err(http_error(status, &text))
        }
    }
}

fn http_error(status: u16, text: &str) -> Error {
    let detail = serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .map(|v| {
            let mut s = v["error"].as_str().unwrap_or("").to_string();
            if let Some(d) = v["details"].as_array() {
                let list: Vec<_> = d.iter().filter_map(|x| x.as_str()).collect();
                if !list.is_empty() {
                    s.push_str(": ");
                    s.push_str(&list.join("; "));
                }
            }
            s
        })
        .unwrap_or_else(|| text.to_string());
    Error::Http(format!("sharing failed ({status}): {detail}"))
}

/// One ticketed POST. Outer error: transport; inner error: the server's status and body.
async fn post(base_url: &str, sub: &Submission) -> Result<std::result::Result<SubmitOutcome, (u16, String)>> {
    let body = serde_json::to_string(sub)?;
    let url = format!("{}/v1/results", base_url.trim_end_matches('/'));
    let (status, text) = write(reqwest::Method::POST, &url, body).await?;
    if !(200..300).contains(&status) {
        return Ok(Err((status, text)));
    }
    let mut out: SubmitOutcome = serde_json::from_str(&text)?;
    out.schema = Some(sub.schema.clone());
    Ok(Ok(out))
}

/// Query parameters a server may use to filter (`engine`, `suite`, `run_type`, `thinking`,
/// `validity`, `gpu`, `since`). Servers older than the filters ignore them, so callers filter
/// the rows again on their side.
pub const COMMUNITY_FILTERS: [&str; 7] = ["engine", "suite", "run_type", "thinking", "validity", "gpu", "since"];

/// Fetch recent community results (`GET /v1/results`). Returned as raw JSON objects.
pub async fn community(base_url: &str, model: Option<&str>, limit: u32) -> Result<Vec<serde_json::Value>> {
    community_filtered(base_url, model, limit, &[]).await
}

/// `community` with extra filter parameters (names outside `COMMUNITY_FILTERS` are dropped).
pub async fn community_filtered(base_url: &str, model: Option<&str>, limit: u32, filters: &[(String, String)]) -> Result<Vec<serde_json::Value>> {
    let url = format!("{}/v1/results", base_url.trim_end_matches('/'));
    let mut req = reqwest::Client::builder().user_agent("anvil-app").build()?.get(&url).query(&[("limit", limit.to_string())]);
    if let Some(m) = model {
        req = req.query(&[("model", m)]);
    }
    for (k, v) in filters {
        if COMMUNITY_FILTERS.contains(&k.as_str()) && !v.is_empty() {
            req = req.query(&[(k.as_str(), v.as_str())]);
        }
    }
    let resp = req.send().await?;
    if !resp.status().is_success() {
        return Err(Error::Http(format!("community results returned {}", resp.status())));
    }
    let v: serde_json::Value = resp.json().await?;
    Ok(v["results"].as_array().cloned().unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::metrics::{RequestMetrics, Stats};
    use crate::bench::{ScenarioResult, RESULT_SCHEMA};
    use crate::engines::EngineKind;
    use crate::hardware::HardwareSummary;
    use crate::profiles::Profile;

    fn st(median: f64, cv: f64) -> Stats {
        Stats { n: 3, mean: median, median, min: median, max: median, stdev: 0.0, cv }
    }

    fn scenario(id: &str, requests: usize, errors: usize) -> ScenarioResult {
        ScenarioResult {
            id: id.into(),
            description: "d".into(),
            concurrency: 2,
            prompt_tokens_target: 64,
            max_tokens: 256,
            requests: vec![RequestMetrics::default(); requests],
            ttft_s: st(0.11, 0.0),
            prefill_tps: st(671.6, 0.0),
            decode_tps: st(173.2, 0.05),
            aggregate_tps: 240.7,
            errors: vec!["timeout".into(); errors],
            ..Default::default()
        }
    }

    fn result() -> BenchResult {
        BenchResult {
            schema: RESULT_SCHEMA.into(),
            id: "20261128-175430-q".into(),
            created_at: "2026-11-28T17:54:30Z".into(),
            anvil_version: "0.1.0".into(),
            engine: EngineKind::LlamaCpp,
            engine_version: Some("b11541".into()),
            endpoint: "loopback:8080".into(),
            model: "C:\\Users\\me\\models\\Qwen3.6-UD-Q4_K_XL.gguf".into(),
            suite: "quick".into(),
            thinking: "off".into(),
            profile: Some(Profile::from_toml("name='p'\nengine='llamacpp'\nmodel='Qwen3.6-UD-Q4_K_XL.gguf'\ncontext=32768\nparallel=2\n").unwrap()),
            hardware: Some(HardwareSummary { os: "Windows".into(), cpu: "Ryzen".into(), ram_gb: 128, gpus: vec!["RTX 5090".into()], vram_gb: 32 }),
            scenarios: vec![scenario("chat", 3, 1), scenario("parallel-2", 0, 4)],
            validity: Validity::Noisy,
            validity_notes: vec![],
            engine_state: Some(reported(Some(32768), Some(2))),
            ..Default::default()
        }
    }

    /// What llama.cpp's /props reported, with the profile's values kept apart as assumptions.
    fn reported(context: Option<u64>, parallel: Option<u32>) -> crate::bench::snapshot::EngineSnapshot {
        use crate::bench::snapshot::{parse_llamacpp_props, with_provenance};
        let mut props = serde_json::json!({ "model_path": "Qwen3.6-UD-Q4_K_XL.gguf" });
        if let Some(c) = context {
            props["default_generation_settings"] = serde_json::json!({ "n_ctx": c });
        }
        if let Some(n) = parallel {
            props["total_slots"] = serde_json::json!(n);
        }
        let profile = Profile::from_toml("name='p'\nengine='llamacpp'\nmodel='Qwen3.6-UD-Q4_K_XL.gguf'\ncontext=32768\nparallel=2\n").unwrap();
        with_provenance(parse_llamacpp_props(&props), Some(&profile))
    }

    #[test]
    fn protects_private_write_data() {
        assert!(write_url("https://example.org/v1/cards").is_ok());
        assert!(write_url("http://[::1]:3211/v1/cards").is_ok());
        for server in ["http://example.org", "http://localhost.example.org", "https://me@example.org", "https://example.org?next=", "file:///tmp"] {
            assert!(write_url(server).is_err(), "{server}");
        }
        // Same UTF-8 example as the Convex ticket tests.
        assert_eq!(write_digest("POST", "/v1/cards", "prueba ñ"), "2c2ecf32a0b43bf7c58c3c217469356f8e138fc4d1acd3d04e26f6bf32006d7b");
    }

    fn ticket_server(h: impl Fn(&serde_json::Value) -> crate::bench::testserver::Response + Send + Sync + 'static) -> String {
        crate::bench::testserver::serve_paths(move |path, body| {
            if path == "/v1/write-ticket" {
                assert_eq!(body.as_object().unwrap().len(), 1);
                assert_eq!(body["digest"].as_str().unwrap().len(), 64);
                (200, "application/json", serde_json::json!({"ticket": new_install_id()}).to_string())
            } else {
                h(body)
            }
        })
    }

    #[tokio::test]
    async fn never_sends_private_data_when_ticket_is_unavailable() {
        for status in [307, 404, 429, 503] {
            let url = crate::bench::testserver::serve_paths(move |path, body| {
                assert_eq!(path, "/v1/write-ticket");
                assert!(body.get("install_id").is_none());
                (status, "text/plain", String::new())
            });
            assert!(withdraw(&url, "private", "result").await.is_err());
        }
    }

    #[test]
    fn install_ids_are_v4_uuids() {
        let a = new_install_id();
        assert_eq!(a.len(), 36);
        assert_eq!(&a[14..15], "4");
        assert_ne!(a, new_install_id());
    }

    #[test]
    fn builds_a_sanitized_submission() {
        let s = build_submission(&result(), "3f2b6c1e-8a4d-4f7b-9c2e-1d5a6b7c8d9e").unwrap();
        assert_eq!(s.schema, "anvil-share/2");
        assert_eq!(s.run_type.as_deref(), Some("suite"));
        assert_eq!(s.model, "Qwen3.6-UD-Q4_K_XL.gguf");
        assert_eq!(s.result_id, "20261128-175430-q");
        assert_eq!(s.engine, EngineKind::LlamaCpp);
        assert_eq!(s.engine_version.as_deref(), Some("b11541"));
        assert_eq!(s.context, Some(32768));
        assert_eq!(s.parallel, Some(2));
        assert_eq!(s.validity, "noisy");
        assert_eq!(s.hardware.gpus, vec!["RTX 5090"]);
        assert_eq!(s.scenarios.len(), 1, "the scenario without successes is dropped");
        let c = &s.scenarios[0];
        assert_eq!((c.id.as_str(), c.n, c.errors, c.concurrency, c.prompt_tokens), ("chat", 3, 1, 2, 64));
        assert_eq!((c.ttft_s, c.prefill_tps, c.decode_tps, c.decode_cv, c.aggregate_tps), (0.11, 671.6, 173.2, 0.05, 240.7));
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["engine"], "llamacpp");
        assert!(json.get("endpoint").is_none());
    }

    #[test]
    fn refuses_what_should_not_be_shared() {
        let mut r = result();
        r.validity = Validity::Invalid;
        assert!(matches!(build_submission(&r, "x"), Err(Error::Invalid(m)) if m.contains("valid or noisy")));
        let mut r = result();
        r.hardware = None;
        assert!(matches!(build_submission(&r, "x"), Err(Error::Invalid(m)) if m.contains("hardware")));
        let mut r = result();
        r.scenarios = vec![scenario("chat", 0, 2)];
        assert!(matches!(build_submission(&r, "x"), Err(Error::Invalid(m)) if m.contains("successful")));
        let mut r = result();
        r.profile = None;
        r.engine_state = None;
        r.validity = Validity::Valid;
        let s = build_submission(&r, "x").unwrap();
        assert_eq!((s.context, s.parallel, s.validity.as_str()), (None, None, "valid"));
    }

    #[test]
    fn profile_values_are_never_shared_as_engine_facts() {
        // The engine reported nothing: the profile's 32768 and 2 stay assumptions, not shared.
        let mut r = result();
        r.engine_state = Some(reported(None, None));
        let s = build_submission(&r, "x").unwrap();
        assert_eq!((s.context, s.parallel), (None, None));
        let json = serde_json::to_value(&s).unwrap();
        assert!(json.get("settings_not_verified").is_none(), "only sent when set");
        assert!(json["scenarios"][0].get("ended_early").is_none());

        // The engine ran 1 slot where the profile said 2: shared with the mark and the setting.
        let mut r = result();
        r.engine_state = Some(reported(Some(32768), Some(1)));
        r.scenarios[0].output_tokens = st(200.0, 0.0);
        r.scenarios[0].ended_early = 2;
        r.check_engine_state();
        assert!(r.settings_not_verified);
        let s = build_submission(&r, "x").unwrap();
        assert_eq!(s.parallel, Some(1), "what the engine reported");
        assert!(s.settings_not_verified);
        assert_eq!(s.settings_mismatch, vec!["slots"]);
        assert_eq!((s.scenarios[0].output_tokens, s.scenarios[0].ended_early), (200.0, 2));
        let v1 = s.to_v1().unwrap();
        assert!(!v1.settings_not_verified && v1.settings_mismatch.is_empty(), "v1 stays as it was");

        // A result from before provenance existed still shares what it recorded.
        let mut r = result();
        let mut old = reported(Some(16384), Some(4));
        old.provenance.clear();
        old.assumed = Default::default();
        r.engine_state = Some(old);
        let s = build_submission(&r, "x").unwrap();
        assert_eq!((s.context, s.parallel), (Some(16384), Some(4)));
    }

    fn quality_result() -> BenchResult {
        use crate::bench::quality::{summarize, QualityItem};
        let items = (0..4)
            .map(|i| QualityItem { id: format!("q{i}"), category: if i < 2 { "arithmetic".into() } else { "json".into() }, passed: i != 1, latency_s: 0.5, output_tokens: Some(10), ..Default::default() })
            .collect();
        let mut r = result();
        r.id = "20261130-152114-q-quality".into();
        r.run_type = "quality".into();
        r.suite = "anvil-quality/1".into();
        r.scenarios = vec![];
        r.quality = Some(summarize(items, 2.0));
        r.thinking_observed = Some(crate::bench::thinking::ThinkingObserved { state: "off".into(), requests: 4, ..Default::default() });
        r
    }

    fn agent_result() -> BenchResult {
        use crate::bench::agents::{AgentConfig, AgentLevel, MultiAgentReport};
        let level = |n: u32, tps: f64| AgentLevel { agents: n, wall_s: 10.0, output_tokens: (tps * 10.0) as u64, aggregate_tps: tps, latency_p50_s: 1.0, latency_p95_s: 3.0, ttft_p50_s: 0.3, fairness: 1.1, cache_reuse_pct: Some(85.0), ..Default::default() };
        let mut r = result();
        r.id = "20261130-152357-q-multi-agent".into();
        r.run_type = "multi-agent".into();
        r.suite = "multi-agent".into();
        let mut sc = scenario("agents-1", 8, 0);
        sc.prompt_tokens_target = 0;
        r.scenarios = vec![sc];
        r.agents = Some(MultiAgentReport { config: Some(AgentConfig { levels: vec![1, 2, 4], turns: 8, ..Default::default() }), levels: vec![level(1, 50.0), level(2, 69.0), level(4, 75.0), level(8, 0.0)], notes: vec![], ..Default::default() });
        r
    }

    #[test]
    fn the_user_can_rename_the_public_model_but_not_to_a_path() {
        let s = build_submission(&result(), "x").unwrap();
        assert_eq!(with_model_name(s.clone(), "  qwen3.6-35b  ").unwrap().model, "qwen3.6-35b");
        assert_eq!(with_model_name(s.clone(), "C:\\Users\\me\\private.gguf").unwrap().model, "private.gguf");
        assert!(with_model_name(s.clone(), "  ").is_err());
        assert!(with_model_name(s, "a\u{7}b").is_err());
        let b: serde_json::Value = serde_json::from_str(&withdraw_body("id-1", "r/1")).unwrap();
        assert_eq!((b["install_id"].as_str(), b["result_id"].as_str()), (Some("id-1"), Some("r/1")));
        assert_eq!(urlencode("20261128-q.gguf/x"), "20261128-q.gguf%2Fx");
    }

    /// The share contract with the server: one submission per engine and per run type, written
    /// to `tests/fixtures/share/submissions.json`, which `convex/validate.test.ts` validates. A new
    /// engine or field changes the file here; regenerate it with
    /// `ANVIL_WRITE_SHARE_FIXTURES=1 cargo test -p anvil-core share_contract`, and the server's
    /// test then says whether the server takes it.
    #[test]
    fn share_contract_fixtures_are_current() {
        let id = "3f2b6c1e-8a4d-4f7b-9c2e-1d5a6b7c8d9e";
        let mut subs = Vec::new();
        for e in EngineKind::ALL {
            let mut r = result();
            r.engine = e;
            r.id = format!("20261128-175430-q-{}", serde_json::to_value(e).unwrap().as_str().unwrap());
            subs.push(serde_json::to_value(build_submission(&r, id).unwrap()).unwrap());
        }
        let mut pair = result();
        pair.run_type = "thinking-pair".into();
        let mut sweep = result();
        sweep.run_type = "parallel-sweep".into();
        sweep.suite = "parallel-sweep".into();
        let mut unverified = result();
        unverified.engine_state = Some(reported(Some(32768), Some(1)));
        unverified.check_engine_state();
        for r in [quality_result(), agent_result(), pair, sweep, unverified] {
            subs.push(serde_json::to_value(build_submission(&r, id).unwrap()).unwrap());
        }
        let text = serde_json::to_string_pretty(&serde_json::Value::Array(subs)).unwrap() + "\n";
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/share/submissions.json");
        if std::env::var("ANVIL_WRITE_SHARE_FIXTURES").is_ok() {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, &text).unwrap();
        }
        let on_disk = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
        assert_eq!(on_disk, text, "the share fixtures are stale: run with ANVIL_WRITE_SHARE_FIXTURES=1 and commit {}", path.display());
    }

    #[test]
    fn v2_carries_quality_accuracy() {
        let s = build_submission(&quality_result(), "x").unwrap();
        assert_eq!((s.schema.as_str(), s.run_type.as_deref(), s.thinking_observed.as_deref()), ("anvil-share/2", Some("quality"), Some("off")));
        let q = s.quality.as_ref().unwrap();
        assert_eq!((q.questions, q.passed, q.accuracy), (4, 3, 0.75));
        assert_eq!(q.by_category["arithmetic"].passed, 1);
        assert!(s.scenarios.is_empty() && s.agents.is_none());
        assert!(s.to_v1().is_none(), "a v1 server cannot take a quality result");
        let json = serde_json::to_value(&s).unwrap();
        assert!(json["quality"].get("items").is_none(), "answers are never shared");
        assert!(json["quality"].get("disclaimer").is_none());
    }

    #[test]
    fn v2_carries_multi_agent_levels() {
        let s = build_submission(&agent_result(), "x").unwrap();
        let a = s.agents.as_ref().unwrap();
        assert_eq!(a.turns, 8);
        assert_eq!(a.levels.iter().map(|l| l.agents).collect::<Vec<_>>(), [1, 2, 4], "a level with no output is left out");
        assert_eq!(a.levels[2].cache_reuse_pct, Some(85.0));
        assert!(s.scenarios.is_empty(), "agent scenarios have no prompt size and stay out");
        let json = serde_json::to_value(&s).unwrap();
        assert!(json["agents"]["levels"][0].get("turns").is_none(), "no per-turn records");
    }

    #[test]
    fn v2_refuses_imported_and_empty_runs() {
        let mut r = result();
        r.run_type = "imported".into();
        assert!(matches!(build_submission(&r, "x"), Err(Error::Invalid(m)) if m.contains("imported")));
        let mut r = quality_result();
        r.quality.as_mut().unwrap().errors = 4;
        assert!(matches!(build_submission(&r, "x"), Err(Error::Invalid(m)) if m.contains("successful")));
        let mut r = agent_result();
        r.agents.as_mut().unwrap().levels.retain(|l| l.output_tokens == 0);
        assert!(matches!(build_submission(&r, "x"), Err(Error::Invalid(m)) if m.contains("successful")));
    }

    #[test]
    fn downgrades_speed_suites_to_v1() {
        let s = build_submission(&result(), "x").unwrap();
        let v1 = s.to_v1().unwrap();
        assert_eq!(v1.schema, "anvil-share/1");
        let json = serde_json::to_value(&v1).unwrap();
        for k in ["run_type", "thinking_observed", "quality", "agents"] {
            assert!(json.get(k).is_none(), "{k} is not part of v1");
        }
        let mut sweep = s.clone();
        sweep.suite = "parallel-sweep".into();
        assert!(sweep.to_v1().is_none());
    }

    #[test]
    fn recognises_a_schema_refusal() {
        assert!(refused_schema(422, r#"{"error":"invalid result","details":["schema: must be \"anvil-share/1\""]}"#));
        assert!(!refused_schema(422, r#"{"error":"invalid result","details":["model: must be a string"]}"#));
        assert!(!refused_schema(401, r#"{"error":"bad signature"}"#));
    }

    #[tokio::test]
    async fn falls_back_to_v1_on_an_old_server() {
        // A server that knows only v1, like the production deployment before the v2 deploy.
        let url = ticket_server(|body| {
            if body["schema"] == "anvil-share/1" {
                (201, "application/json", r#"{"status":"stored","id":"k1"}"#.into())
            } else {
                (422, "application/json", r#"{"error":"invalid result","details":["schema: must be \"anvil-share/1\""]}"#.into())
            }
        });
        let speed = build_submission(&result(), "x").unwrap();
        let out = submit(&url, &speed).await.unwrap();
        assert_eq!((out.status.as_str(), out.schema.as_deref()), ("stored", Some("anvil-share/1")));
        let quality = build_submission(&quality_result(), "x").unwrap();
        let err = submit(&url, &quality).await.unwrap_err().to_string();
        assert!(err.contains("anvil-share/2"), "{err}");
    }

    #[tokio::test]
    async fn sends_v2_to_a_new_server() {
        let url = ticket_server(|body| {
            assert_eq!(body["schema"], "anvil-share/2");
            (201, "application/json", r#"{"status":"stored","id":"k2"}"#.into())
        });
        let out = submit(&url, &build_submission(&agent_result(), "x").unwrap()).await.unwrap();
        assert_eq!(out.schema.as_deref(), Some("anvil-share/2"));
    }

    #[tokio::test]
    async fn makes_and_deletes_a_card_link() {
        let url = ticket_server(|body| {
            if body["schema"] == "anvil-card/1" {
                assert_eq!((body["install_id"].as_str(), body["card"].as_str()), (Some("me"), Some("m=Qwen&t=20")));
                (201, "application/json", r#"{"status":"stored","id":"AbCdEfGh23","url":"https://x.convex.site/c/AbCdEfGh23"}"#.into())
            } else {
                assert_eq!((body["schema"].as_str(), body["card_id"].as_str()), (Some("anvil-card-delete/1"), Some("AbCdEfGh23")));
                (404, "application/json", r#"{"status":"not_found"}"#.into())
            }
        });
        let link = make_card_link(&format!("{url}/"), "me", "m=Qwen&t=20", "Qwen").await.unwrap();
        assert_eq!((link.id.as_str(), link.url.as_str()), ("AbCdEfGh23", "https://x.convex.site/c/AbCdEfGh23"));
        assert_eq!(link.server, url.trim_end_matches('/'), "deleted from the server that has it");
        delete_card_link(&link, "me").await.expect("a card already gone counts as deleted");
    }

    #[tokio::test]
    async fn says_when_a_server_has_no_card_links() {
        let url = ticket_server(|_| (404, "text/plain", "No matching routes found".into()));
        let e = make_card_link(&url, "me", "m=Qwen", "Qwen").await.unwrap_err().to_string();
        assert!(e.contains("does not have short card links"), "{e}");
        let link = CardLink { id: "a".into(), url: "u".into(), server: url, card: "c".into(), title: "t".into(), made_at: "now".into() };
        assert!(delete_card_link(&link, "me").await.is_err(), "a server without the route deleted nothing");
    }

    #[test]
    fn convex_accepts_every_engine_kind() {
        // The community server rejects an engine name its list lacks (422), so every kind the
        // app can benchmark must be in convex/validate.ts ENGINES.
        let validate = include_str!("../../../convex/validate.ts");
        let start = validate.find("export const ENGINES = [").expect("ENGINES list");
        let list = &validate[start..start + validate[start..].find("] as const").expect("end of ENGINES")];
        for k in EngineKind::ALL {
            let name = serde_json::to_value(k).unwrap();
            let quoted = format!("\"{}\"", name.as_str().unwrap());
            assert!(list.contains(&quoted), "convex/validate.ts ENGINES lacks {quoted}");
        }
    }
}

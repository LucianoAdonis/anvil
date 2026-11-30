//! Sharing results with the community endpoint (Convex, see `convex/http.ts`).
//!
//! Opt-in only. What is sent is a reduced, sanitized copy of a result: no request list, no
//! endpoint, no model path, no profile details beyond context and parallel slots. Requests are
//! signed with a key injected into release builds at compile time (`ANVIL_SUBMIT_KEY`), so
//! builds from source cannot submit unless their builder supplies a key.

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use crate::bench::runner::public_model_id;
use crate::bench::{BenchResult, Validity};
use crate::{Error, Result};

pub const SHARE_SCHEMA: &str = "anvil-share/1";

/// The submit key baked into this build, if any.
pub const SUBMIT_KEY: Option<&str> = option_env!("ANVIL_SUBMIT_KEY");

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
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SharedHardware {
    pub os: String,
    pub cpu: String,
    pub ram_gb: u64,
    pub gpus: Vec<String>,
    pub vram_gb: u64,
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
}

/// Build the payload for a result.
/// - `Err(Error::Invalid("only valid or noisy results can be shared"))` when validity is Invalid.
/// - `Err(Error::Invalid("the result has no hardware summary"))` when `hardware` is None.
/// - Scenarios with no successful requests are left out; if none remain,
///   `Err(Error::Invalid("the result has no successful requests"))`.
/// - Each scenario: n = requests.len(), errors = errors.len(), ttft_s / prefill_tps / decode_tps =
///   the medians of the matching Stats, decode_cv = decode_tps.cv, other fields copied
///   (`prompt_tokens` from `prompt_tokens_target`).
/// - model = `public_model_id(&r.model)`; result_id = r.id; created_at = r.created_at;
///   anvil_version = r.anvil_version; engine/engine_version/suite/thinking copied.
/// - context and parallel from `r.profile` when present, else None.
/// - validity "valid" or "noisy"; schema = SHARE_SCHEMA; hardware copied field by field
///   (os, cpu, ram_gb, gpus, vram_gb).
pub fn build_submission(r: &BenchResult, install_id: &str) -> Result<Submission> {
    if matches!(r.validity, Validity::Invalid) {
        return Err(Error::Invalid("only valid or noisy results can be shared".to_string()));
    }

    let hardware = r.hardware.as_ref().ok_or_else(|| Error::Invalid("the result has no hardware summary".to_string()))?;

    let mut scenarios: Vec<SharedScenario> = Vec::new();
    for s in &r.scenarios {
        if s.requests.is_empty() {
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
        });
    }

    if scenarios.is_empty() {
        return Err(Error::Invalid("the result has no successful requests".to_string()));
    }

    let (context, parallel) = match &r.profile {
        Some(p) => (Some(p.context), Some(p.parallel)),
        None => (None, None),
    };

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
    })
}

/// Hex HMAC-SHA256 of `"{timestamp}.{body}"`. Must match `convex/signature.ts`.
pub fn sign(secret: &str, timestamp: &str, body: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes any key length");
    mac.update(timestamp.as_bytes());
    mac.update(b".");
    mac.update(body.as_bytes());
    mac.finalize().into_bytes().iter().map(|b| format!("{b:02x}")).collect()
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
}

/// POST a submission to `<base_url>/v1/results`.
pub async fn submit(base_url: &str, sub: &Submission, key: &str) -> Result<SubmitOutcome> {
    let body = serde_json::to_string(sub)?;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| Error::Other(e.to_string()))?
        .as_secs()
        .to_string();
    let sig = sign(key, &ts, &body);
    let url = format!("{}/v1/results", base_url.trim_end_matches('/'));
    let resp = reqwest::Client::builder()
        .user_agent(concat!("anvil/", env!("CARGO_PKG_VERSION")))
        .build()?
        .post(&url)
        .header("Content-Type", "application/json")
        .header("X-Anvil-Timestamp", &ts)
        .header("X-Anvil-Signature", sig)
        .body(body)
        .send()
        .await?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let detail = serde_json::from_str::<serde_json::Value>(&text)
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
            .unwrap_or(text);
        return Err(Error::Http(format!("sharing failed ({status}): {detail}")));
    }
    Ok(serde_json::from_str(&text)?)
}

/// Fetch recent community results (`GET /v1/results`). Returned as raw JSON objects.
pub async fn community(base_url: &str, model: Option<&str>, limit: u32) -> Result<Vec<serde_json::Value>> {
    let url = format!("{}/v1/results", base_url.trim_end_matches('/'));
    let mut req = reqwest::Client::builder().user_agent("anvil-app").build()?.get(&url).query(&[("limit", limit.to_string())]);
    if let Some(m) = model {
        req = req.query(&[("model", m)]);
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
            profile: Some(Profile::from_toml("name='p'\nengine='llamacpp'\nmodel='m'\ncontext=32768\nparallel=2\n").unwrap()),
            hardware: Some(HardwareSummary { os: "Windows".into(), cpu: "Ryzen".into(), ram_gb: 128, gpus: vec!["RTX 5090".into()], vram_gb: 32 }),
            scenarios: vec![scenario("chat", 3, 1), scenario("parallel-2", 0, 4)],
            validity: Validity::Noisy,
            validity_notes: vec![],
            ..Default::default()
        }
    }

    #[test]
    fn hmac_matches_the_server_vector() {
        // Same vector as convex/signature.test.ts.
        assert_eq!(sign("test-key", "1764360000", r#"{"a":1}"#), "c0d691c2bc2a45feec1f030e4469f91afe99ddfc05ae931c29c84dd9d7d10e99");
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
        assert_eq!(s.schema, "anvil-share/1");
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
        r.validity = Validity::Valid;
        let s = build_submission(&r, "x").unwrap();
        assert_eq!((s.context, s.parallel, s.validity.as_str()), (None, None, "valid"));
    }
}

//! Find running engines by probing local ports. Thin network layer over `probe`.

use std::time::Duration;

use super::probe::{self, ServerProps};
use super::{EngineKind, EngineStatus};
use crate::Result;

/// Ports probed by default, in order. Each base URL is probed once even when two engines
/// share a default port (Strata and llama-swap both use 8080).
pub const DEFAULT_PORTS: &[u16] = &[1234, 1235, 8080, 8081, 11434, 9931];

pub fn client(timeout: Duration) -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(timeout)
        .connect_timeout(Duration::from_millis(800))
        .no_proxy()
        .build()
        .expect("reqwest client")
}

struct Fetched {
    status: u16,
    body: String,
}

async fn get(client: &reqwest::Client, url: &str, api_key: Option<&str>) -> Option<Fetched> {
    let mut req = client.get(url);
    if let Some(k) = api_key {
        req = req.bearer_auth(k);
    }
    let resp = req.send().await.ok()?;
    let status = resp.status().as_u16();
    let body = resp.text().await.unwrap_or_default();
    Some(Fetched { status, body })
}

fn ok_body(f: &Option<Fetched>) -> Option<&str> {
    f.as_ref().filter(|f| f.status == 200).map(|f| f.body.as_str())
}

/// Identify the engine behind one base URL (`http://127.0.0.1:1234`). Returns `Ok(None)`
/// when nothing listens there.
pub async fn probe_url(client: &reqwest::Client, base_url: &str, api_key: Option<&str>) -> Result<Option<EngineStatus>> {
    let base = base_url.trim_end_matches('/').trim_end_matches("/v1").to_string();
    let models = get(client, &format!("{base}/v1/models"), api_key).await;
    let Some(models_resp) = &models else {
        return Ok(None);
    };

    // A server that wants a key still tells us it exists.
    let auth_note = (models_resp.status == 401 || models_resp.status == 403)
        .then(|| "the server needs an API key".to_string());

    // LM Studio: native REST lists every downloaded model with its state.
    if let Some(body) = ok_body(&get(client, &format!("{base}/api/v0/models"), api_key).await) {
        if body.contains("\"state\"") || body.contains("compatibility_type") {
            if let Ok(list) = probe::parse_lmstudio_models(body) {
                return Ok(Some(EngineStatus {
                    kind: EngineKind::LmStudio,
                    base_url: base,
                    running: true,
                    version: None,
                    models: list,
                    note: None,
                }));
            }
        }
    }

    // Ollama
    if let Some(body) = ok_body(&get(client, &format!("{base}/api/version"), api_key).await) {
        if let Ok(version) = probe::parse_ollama_version(body) {
            let tags = get(client, &format!("{base}/api/tags"), api_key).await;
            let ps = get(client, &format!("{base}/api/ps"), api_key).await;
            let list = ok_body(&tags)
                .map(|t| probe::parse_ollama_models(t, ok_body(&ps)).unwrap_or_default())
                .unwrap_or_default();
            return Ok(Some(EngineStatus {
                kind: EngineKind::Ollama,
                base_url: base,
                running: true,
                version: Some(version),
                models: list,
                note: None,
            }));
        }
    }

    let openai = ok_body(&models).and_then(|b| probe::parse_openai_models(b).ok()).unwrap_or_default();

    // Strata and llama.cpp (including llama-swap's upstreams) answer /props or /health.
    let props = get(client, &format!("{base}/props"), api_key).await;
    let health = get(client, &format!("{base}/health"), api_key).await;
    if let Some(p) = probe::parse_server_props(ok_body(&props), ok_body(&health)) {
        let ServerProps { is_strata, version, context_length, .. } = p;
        let mut list = openai;
        if let Some(ctx) = context_length {
            for m in list.iter_mut() {
                m.context_length.get_or_insert(ctx);
            }
        }
        return Ok(Some(EngineStatus {
            kind: if is_strata { EngineKind::Strata } else { EngineKind::LlamaCpp },
            base_url: base,
            running: true,
            version,
            models: list,
            note: auth_note,
        }));
    }

    // llama-swap answers its own /running; treat it as llama.cpp behind a router.
    let running = get(client, &format!("{base}/running"), api_key).await;
    let is_swap = running.as_ref().is_some_and(|r| r.body.contains("llama-swap") || r.body.contains("\"running\""));
    if is_swap {
        return Ok(Some(EngineStatus {
            kind: EngineKind::LlamaCpp,
            base_url: base,
            running: true,
            version: Some("llama-swap".into()),
            models: openai,
            note: auth_note.or_else(|| Some("llama-swap router".into())),
        }));
    }

    Ok(Some(EngineStatus {
        kind: EngineKind::OpenAiCompatible,
        base_url: base,
        running: true,
        version: None,
        models: openai,
        note: auth_note,
    }))
}

/// Probe `127.0.0.1` on each port concurrently and return what answered, in port order.
pub async fn detect_local(ports: &[u16], api_key: Option<&str>) -> Vec<EngineStatus> {
    let client = client(Duration::from_secs(3));
    let futures = ports.iter().map(|p| {
        let client = client.clone();
        let url = format!("http://127.0.0.1:{p}");
        let key = api_key.map(str::to_string);
        async move { probe_url(&client, &url, key.as_deref()).await.ok().flatten() }
    });
    futures_util::future::join_all(futures).await.into_iter().flatten().collect()
}

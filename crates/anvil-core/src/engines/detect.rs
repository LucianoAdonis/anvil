//! Find running engines by probing local ports. Thin network layer over `probe`.

use std::time::Duration;

use super::magnitude;
use super::identify::{self, Reply, Responses, PROBE_PATHS};
use super::probe;
use super::{EngineKind, EngineStatus};
use crate::Result;

/// Ports probed by default, in order. Each base URL is probed once even when engines share a
/// default port (Strata, llama-swap, llamafile, LocalAI and a hand-started MLX-LM all use 8080;
/// Anvil starts MLX-LM on 8090; TabbyAPI and text-generation-webui both use 5000). Sources for each port are in `identify.rs` and the
/// engine catalog.
pub const DEFAULT_PORTS: &[u16] = &[1234, 1235, 8080, 8081, 8090, 11434, 9931, 5001, 8000, 30000, 5000, 1337, 13305, 4891, 11964, 6767, 10100];

/// Earlier defaults, upgraded by `upgrade_ports`.
pub const LEGACY_DEFAULT_PORTS: &[&[u16]] = &[
    &[1234, 1235, 8080, 8081, 11434, 9931],
    // Before MLX-LM moved to 8090 (2026-12-01).
    &[1234, 1235, 8080, 8081, 11434, 9931, 5001, 8000, 30000, 5000, 1337, 13305, 4891, 11964, 6767],
    // Before Magnitude on 10100 (2026-12-21).
    &[1234, 1235, 8080, 8081, 8090, 11434, 9931, 5001, 8000, 30000, 5000, 1337, 13305, 4891, 11964, 6767],
];

pub fn client(timeout: Duration) -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(timeout)
        .connect_timeout(Duration::from_millis(800))
        .no_proxy()
        .build()
        .expect("reqwest client")
}

/// How long a connection to `127.0.0.1` may take. A listening port accepts in microseconds;
/// a closed one is refused at once, except on Windows, where the refusal of a loopback connect
/// takes about a second of SYN retries. 800 ms per port made every sweep cost that much there.
pub const LOOPBACK_CONNECT: Duration = Duration::from_millis(200);

/// A client for local ports: the short loopback connect timeout, no proxy.
pub fn loopback_client(timeout: Duration) -> reqwest::Client {
    reqwest::Client::builder().timeout(timeout).connect_timeout(LOOPBACK_CONNECT).no_proxy().build().expect("reqwest client")
}

/// The sweep's two clients (loopback and network), built once and shared, so each poll reuses
/// their connection pools instead of building new ones.
fn shared_clients() -> (reqwest::Client, reqwest::Client) {
    // Tests run each on a runtime of its own; a pool kept across runtimes breaks there.
    if cfg!(test) {
        return (loopback_client(Duration::from_secs(3)), client(Duration::from_secs(3)));
    }
    static CLIENTS: std::sync::OnceLock<(reqwest::Client, reqwest::Client)> = std::sync::OnceLock::new();
    CLIENTS.get_or_init(|| (loopback_client(Duration::from_secs(3)), client(Duration::from_secs(3)))).clone()
}

/// Whether a base URL points at this machine (`127.0.0.1`, `localhost`, `[::1]`).
pub fn is_loopback(url: &str) -> bool {
    let host = url.split("://").nth(1).unwrap_or(url).split(['/', '?']).next().unwrap_or("");
    let host = host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host);
    matches!(host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost" | "::1")
}

/// How long each identifying request may take once `/v1/models` has answered. They run at the
/// same time, so a server costs at most about this much on top of its model list.
pub const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);

async fn get(client: &reqwest::Client, url: &str, api_key: Option<&str>, timeout: Option<Duration>) -> Option<Reply> {
    let mut req = client.get(url);
    if let Some(k) = api_key {
        req = req.bearer_auth(k);
    }
    if let Some(t) = timeout {
        req = req.timeout(t);
    }
    let resp = req.send().await.ok()?;
    let status = resp.status().as_u16();
    let server = resp.headers().get(reqwest::header::SERVER).and_then(|v| v.to_str().ok()).map(str::to_string);
    let body = resp.text().await.unwrap_or_default();
    Some(Reply { status, body, server })
}

fn ok_body(f: &Option<Reply>) -> Option<&str> {
    f.as_ref().filter(|f| f.status == 200).map(|f| f.body.as_str())
}

fn port_of(base: &str) -> Option<u16> {
    base.rsplit(':').next().and_then(|p| p.trim_end_matches('/').parse().ok())
}

/// Identify the engine behind one base URL (`http://127.0.0.1:1234`). Returns `Ok(None)`
/// when nothing listens there. The identifying paths (`identify::PROBE_PATHS`) are fetched
/// in parallel; `identify::identify` decides.
pub async fn probe_url(client: &reqwest::Client, base_url: &str, api_key: Option<&str>) -> Result<Option<EngineStatus>> {
    let base = magnitude::api_base(base_url);
    let models = get(client, &format!("{base}/v1/models"), api_key, None).await;
    match &models {
        None => return Ok(None),
        // Not an LLM server (a 404 or a web page): one request, no fan-out on every poll.
        Some(m) if !identify::worth_identifying(m) => return Ok(None),
        Some(_) => {}
    }
    // The same server with the same model list as a moment ago: reuse who it is, and skip the
    // 13 identifying requests (every poll used to send them to a server busy with a benchmark).
    let fingerprint = models.as_ref().map(fingerprint_of).unwrap_or_default();
    let (who, r) = match cached_identity(&base, &fingerprint) {
        Some(who) => {
            // LM Studio's loaded state is only in its own list; fetch that one path.
            let lms = if who.kind == EngineKind::LmStudio { get(client, &format!("{base}/api/v0/models"), api_key, Some(PROBE_TIMEOUT)).await } else { None };
            (who, Responses { port: port_of(&base), models, lmstudio_models: lms, ..Default::default() })
        }
        None => {
            let magnitude = magnitude_at(client, &base, models.as_ref()).await;
            // A server that named itself needs none of the other identifying requests.
            let probes = if magnitude.is_some() {
                vec![]
            } else {
                let urls: Vec<String> = PROBE_PATHS.iter().map(|p| format!("{base}{p}")).collect();
                futures_util::future::join_all(urls.iter().map(|u| get(client, u, api_key, Some(PROBE_TIMEOUT)))).await
            };
            let r = Responses::from_probes(port_of(&base), models, probes);
            let Some(who) = magnitude.or_else(|| identify::identify(&r)) else { return Ok(None) };
            remember_identity(&base, fingerprint, &who);
            (who, r)
        }
    };
    let who = identify::by_address(&base, who);

    let mut list = match who.kind {
        EngineKind::LmStudio => ok_body(&r.lmstudio_models).and_then(|b| probe::parse_lmstudio_models(b).ok()).unwrap_or_default(),
        EngineKind::Ollama | EngineKind::Msty => {
            let (tags, ps) = futures_util::future::join(
                get(client, &format!("{base}/api/tags"), api_key, Some(PROBE_TIMEOUT)),
                get(client, &format!("{base}/api/ps"), api_key, Some(PROBE_TIMEOUT)),
            )
            .await;
            ok_body(&tags).map(|t| probe::parse_ollama_models(t, ok_body(&ps)).unwrap_or_default()).unwrap_or_default()
        }
        EngineKind::MlxLm => ok_body(&r.models).map(probe::parse_mlx_models).unwrap_or_default(),
        _ => ok_body(&r.models).and_then(|b| probe::parse_openai_models(b).ok()).unwrap_or_default(),
    };
    if who.kind == EngineKind::KoboldCpp && identify::kobold_router(&r) {
        for m in list.iter_mut().skip(1) {
            m.loaded = false;
        }
    }
    // mistral.rs lists a synthetic "default" alias ahead of the real model.
    if who.kind == EngineKind::MistralRs && list.len() > 1 {
        list.retain(|m| m.id != "default");
    }
    // Magnitude lists what is ready to run and does not say what is in memory.
    if who.kind == EngineKind::Magnitude {
        for m in list.iter_mut() {
            m.loaded = false;
        }
    }
    if let Some(ctx) = who.context_length {
        for m in list.iter_mut() {
            m.context_length.get_or_insert(ctx);
        }
    }
    Ok(Some(EngineStatus { kind: who.kind, base_url: base, running: true, version: who.version, models: list, note: who.note }))
}

/// Magnitude behind a base URL under `/inference`: only the server's root `/health` names it.
async fn magnitude_at(client: &reqwest::Client, base: &str, models: Option<&Reply>) -> Option<identify::Identity> {
    let origin = magnitude::origin(base)?;
    let health = get(client, &format!("{origin}/health"), None, Some(PROBE_TIMEOUT)).await?;
    magnitude::identify(&health, models.is_some_and(|m| matches!(m.status, 401 | 403)))
}

/// How long an identity is reused while the server's model list stays the same.
const IDENTITY_TTL: Duration = Duration::from_secs(120);

type IdentityEntry = (String, String, std::time::Instant, identify::Identity);
static IDENTITIES: std::sync::Mutex<Vec<IdentityEntry>> = std::sync::Mutex::new(Vec::new());

/// What identifies "the same answer" of `/v1/models`: status, `Server` header and body.
fn fingerprint_of(r: &Reply) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    r.status.hash(&mut h);
    r.server.hash(&mut h);
    r.body.hash(&mut h);
    format!("{:x}", h.finish())
}

fn cached_identity(base: &str, fingerprint: &str) -> Option<identify::Identity> {
    let list = IDENTITIES.lock().ok()?;
    list.iter().find(|(b, f, at, _)| b == base && f == fingerprint && at.elapsed() < IDENTITY_TTL).map(|(_, _, _, who)| who.clone())
}

fn remember_identity(base: &str, fingerprint: String, who: &identify::Identity) {
    if let Ok(mut list) = IDENTITIES.lock() {
        list.retain(|(b, _, at, _)| b != base && at.elapsed() < IDENTITY_TTL);
        list.push((base.to_string(), fingerprint, std::time::Instant::now(), who.clone()));
    }
}

/// Forget every cached identity (an engine was started, stopped or replaced on a port).
pub fn forget_identities() {
    if let Ok(mut list) = IDENTITIES.lock() {
        list.clear();
    }
}

/// The ports to probe for a saved settings list: a list equal to an earlier default (saved
/// before more engines were known) becomes the current default; any list the user edited is
/// kept as it is.
pub fn upgrade_ports(saved: &[u16]) -> Vec<u16> {
    if LEGACY_DEFAULT_PORTS.iter().any(|old| *old == saved) {
        DEFAULT_PORTS.to_vec()
    } else {
        saved.to_vec()
    }
}

/// Probe `127.0.0.1` on each port concurrently and return what answered, in port order.
pub async fn detect_local(ports: &[u16], api_key: Option<&str>) -> Vec<EngineStatus> {
    let client = shared_clients().0;
    let futures = ports.iter().map(|p| {
        let client = client.clone();
        let url = format!("http://127.0.0.1:{p}");
        let key = api_key.map(str::to_string);
        async move { probe_url(&client, &url, key.as_deref()).await.ok().flatten() }
    });
    futures_util::future::join_all(futures).await.into_iter().flatten().collect()
}

/// `detect_local` with a key per endpoint: `key_for("http://127.0.0.1:1234")` returns the key
/// for that server, if one is stored. Servers without a key are probed without one.
pub async fn detect_local_keyed(ports: &[u16], key_for: impl Fn(&str) -> Option<String>) -> Vec<EngineStatus> {
    let urls: Vec<String> = ports.iter().map(|p| format!("http://127.0.0.1:{p}")).collect();
    detect_urls(&urls, key_for).await
}

/// Probe base URLs concurrently (each once, in the order given), each with its stored key, and
/// return what answered. Loopback addresses get the short connect timeout; others (extra
/// endpoints on the network) the usual one.
pub async fn detect_urls(urls: &[String], key_for: impl Fn(&str) -> Option<String>) -> Vec<EngineStatus> {
    let (local, remote) = shared_clients();
    let mut seen: Vec<String> = Vec::new();
    let mut futures = Vec::new();
    for url in urls {
        // Magnitude's port gets its /inference path here, so its stored key is found too.
        let url = &magnitude::api_base(url);
        let norm = url.replace("://localhost", "://127.0.0.1").to_ascii_lowercase();
        if seen.contains(&norm) {
            continue;
        }
        seen.push(norm);
        let client = if is_loopback(url) { local.clone() } else { remote.clone() };
        let url = url.clone();
        let key = key_for(&url);
        futures.push(async move { probe_url(&client, &url, key.as_deref()).await.ok().flatten() });
    }
    futures_util::future::join_all(futures).await.into_iter().flatten().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_default_ports_are_upgraded_and_edited_ones_kept() {
        assert_eq!(upgrade_ports(&[1234, 1235, 8080, 8081, 11434, 9931]), DEFAULT_PORTS.to_vec());
        assert_eq!(upgrade_ports(&[1234, 8080]), vec![1234, 8080]);
        assert_eq!(upgrade_ports(LEGACY_DEFAULT_PORTS[1]), DEFAULT_PORTS.to_vec(), "8090 (MLX-LM) is added");
        assert_eq!(upgrade_ports(LEGACY_DEFAULT_PORTS[2]), DEFAULT_PORTS.to_vec(), "10100 (Magnitude) is added");
        assert_eq!(upgrade_ports(DEFAULT_PORTS), DEFAULT_PORTS.to_vec());
        let mut sorted = DEFAULT_PORTS.to_vec();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), DEFAULT_PORTS.len(), "no port twice");
        for k in EngineKind::ALL {
            for p in k.default_ports() {
                assert!(DEFAULT_PORTS.contains(p), "{k:?} port {p} is probed by default");
            }
        }
    }

    #[test]
    fn identities_are_reused_only_for_the_same_model_list() {
        let reply = |body: &str| Reply { status: 200, body: body.into(), server: None };
        let who = identify::Identity { kind: EngineKind::LlamaCpp, version: Some("b1".into()), note: None, context_length: Some(4096) };
        let base = "http://127.0.0.1:65001";
        let a = fingerprint_of(&reply(r#"{"data":[{"id":"a"}]}"#));
        let b = fingerprint_of(&reply(r#"{"data":[{"id":"b"}]}"#));
        assert_ne!(a, b);
        assert!(cached_identity(base, &a).is_none());
        remember_identity(base, a.clone(), &who);
        assert_eq!(cached_identity(base, &a), Some(who.clone()));
        // Another model loaded: identify again.
        assert!(cached_identity(base, &b).is_none());
        remember_identity(base, b.clone(), &who);
        assert!(cached_identity(base, &a).is_none(), "one entry per server");
        forget_identities();
        assert!(cached_identity(base, &b).is_none());
    }

    #[test]
    fn ports_from_base_urls() {
        assert_eq!(port_of("http://127.0.0.1:5001"), Some(5001));
        assert_eq!(port_of("http://example.org"), None);
    }

    #[test]
    fn loopback_addresses() {
        assert!(is_loopback("http://127.0.0.1:9931"));
        assert!(is_loopback("http://localhost:1234/v1"));
        assert!(is_loopback("http://[::1]:8080"));
        assert!(!is_loopback("http://192.168.1.20:8080"));
        assert!(!is_loopback("https://example.org"));
    }
}

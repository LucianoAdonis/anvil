//! Engine capability probes: does the server hold a model to a JSON schema, what do four
//! requests at once buy over one, and is a "thinking off" request honoured. The answers differ by
//! engine more than by model (2026-11-28: LM Studio held the schema 3 of 3 and gave 1.7 times at
//! four requests; Strata held it 0 of 3 and gave none), so they are stored per engine and model.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::metrics::RequestMetrics;
use super::runner::{self, Progress, Reply, RunConfig};
use super::suite::{Scenario, Suite};
use super::thinking::{self, ThinkingObserved};
use super::ScenarioResult;
use crate::engines::EngineKind;
use crate::{Error, Result};

mod evidence;
pub use evidence::{Evidence, Phase};

pub const CAPABILITY_SCHEMA: &str = "anvil-capability/2";
pub const SCHEMA_ATTEMPTS: u32 = 3;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct SchemaProbe {
    pub attempts: u32,
    /// Answers that fit the schema.
    pub fits: u32,
    /// Per attempt: fits, violates, wrapped, truncated, empty, not-json or refused.
    pub statuses: Vec<String>,
    pub problems: Vec<String>,
    /// Every attempt fit. The probe cannot establish how the server produced it.
    pub enforced: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ParallelProbe {
    /// Output tokens per second with one request at a time.
    pub single_tps: f64,
    /// Total output tokens per second with four at once.
    pub four_tps: f64,
    /// Four divided by one. Version 2 uses zero when the ratio is unavailable.
    pub gain: f64,
    pub errors: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ThinkingProbe {
    pub requested: String,
    pub observed: ThinkingObserved,
    /// Requested off and no request showed thinking.
    pub honoured: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct CapabilityReport {
    pub schema_version: String,
    pub created_at: String,
    pub engine: Option<EngineKind>,
    pub engine_version: Option<String>,
    pub model: String,
    pub endpoint: String,
    pub schema: SchemaProbe,
    pub parallel: ParallelProbe,
    pub thinking: ThinkingProbe,
    pub notes: Vec<String>,
    /// Absent for older probes which did not capture phase evidence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<Evidence>,
}

/// The JSON form the schema probe asks for. `summary` is capped at 40 characters while the
/// source text describes each item at length, so a model left to itself tends to overrun it.
pub fn schema_form() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["items"],
        "properties": {
            "items": {
                "type": "array",
                "minItems": 3,
                "maxItems": 3,
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["code", "summary", "price_cents", "in_stock", "kind"],
                    "properties": {
                        "code": {"type": "string", "minLength": 4, "maxLength": 8},
                        "summary": {"type": "string", "maxLength": 40},
                        "price_cents": {"type": "integer", "minimum": 0},
                        "in_stock": {"type": "boolean"},
                        "kind": {"type": "string", "enum": ["tool", "part", "kit"]}
                    }
                }
            }
        }
    })
}

pub const SCHEMA_PROMPT: &str = "Copy this workshop catalogue into the JSON form you were given. One entry per item, in order.\n\n\
Item HX-204: a hand plane with a cast iron body, a bedded blade of hardened steel and a rosewood knob, sold for flattening boards and fitting doors. Price 89.50 dollars. Currently in stock.\n\n\
Item BR-17: a replacement brass adjusting screw with a knurled wheel, threaded to fit the older planes in the range and supplied with a spring washer. Price 4.25 dollars. Out of stock until next month.\n\n\
Item KT-9000: a sharpening kit with two water stones (1000 and 6000 grit), a honing guide that holds chisels and plane blades at a fixed angle, and a canvas roll. Price 120 dollars. In stock.";

fn type_ok(v: &Value, t: &str) -> bool {
    match t {
        "object" => v.is_object(),
        "array" => v.is_array(),
        "string" => v.is_string(),
        "integer" => v.as_i64().is_some() || v.as_u64().is_some() || v.as_f64().is_some_and(|f| f.fract() == 0.0),
        "number" => v.is_number(),
        "boolean" => v.is_boolean(),
        "null" => v.is_null(),
        _ => true,
    }
}

/// Check `v` against the subset of JSON Schema Anvil uses: type, properties, required,
/// additionalProperties false, items, minItems/maxItems, minLength/maxLength, enum,
/// minimum/maximum. Returns readable problems with JSON-pointer-like paths; empty means it fits.
pub fn validate(v: &Value, schema: &Value) -> Vec<String> {
    let mut out = Vec::new();
    check(v, schema, "$", &mut out);
    out
}

fn check(v: &Value, s: &Value, path: &str, out: &mut Vec<String>) {
    if let Some(t) = s["type"].as_str() {
        if !type_ok(v, t) {
            out.push(format!("{path}: expected {t}"));
            return;
        }
    }
    if let Some(e) = s["enum"].as_array() {
        if !e.contains(v) {
            out.push(format!("{path}: {v} is not one of {}", Value::Array(e.clone())));
        }
    }
    if let Some(st) = v.as_str() {
        let n = st.chars().count() as u64;
        if let Some(m) = s["maxLength"].as_u64() {
            if n > m {
                out.push(format!("{path}: {n} characters, at most {m} allowed"));
            }
        }
        if let Some(m) = s["minLength"].as_u64() {
            if n < m {
                out.push(format!("{path}: {n} characters, at least {m} needed"));
            }
        }
    }
    if let Some(x) = v.as_f64() {
        if let Some(m) = s["minimum"].as_f64() {
            if x < m {
                out.push(format!("{path}: {x} is below {m}"));
            }
        }
        if let Some(m) = s["maximum"].as_f64() {
            if x > m {
                out.push(format!("{path}: {x} is above {m}"));
            }
        }
    }
    if let Some(obj) = v.as_object() {
        for r in s["required"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
            if !obj.contains_key(r) {
                out.push(format!("{path}.{r}: missing"));
            }
        }
        let props = s["properties"].as_object();
        for (k, val) in obj {
            match props.and_then(|p| p.get(k)) {
                Some(ps) => check(val, ps, &format!("{path}.{k}"), out),
                None if s["additionalProperties"] == Value::Bool(false) => out.push(format!("{path}.{k}: not allowed")),
                None => {}
            }
        }
    }
    if let Some(arr) = v.as_array() {
        if let Some(m) = s["minItems"].as_u64() {
            if (arr.len() as u64) < m {
                out.push(format!("{path}: {} items, at least {m} needed", arr.len()));
            }
        }
        if let Some(m) = s["maxItems"].as_u64() {
            if arr.len() as u64 > m {
                out.push(format!("{path}: {} items, at most {m} allowed", arr.len()));
            }
        }
        if s["items"].is_object() {
            for (i, x) in arr.iter().enumerate() {
                check(x, &s["items"], &format!("{path}[{i}]"), out);
            }
        }
    }
}

/// Find the JSON value in an answer: the whole text, a fenced block, or the outermost `{...}`.
pub fn extract_json(text: &str) -> Option<Value> {
    let t = text.trim();
    if let Ok(v) = serde_json::from_str::<Value>(t) {
        return Some(v);
    }
    if let Some(start) = t.find("```") {
        let after = &t[start + 3..];
        let after = after.strip_prefix("json").unwrap_or(after);
        if let Some(end) = after.find("```") {
            if let Ok(v) = serde_json::from_str::<Value>(after[..end].trim()) {
                return Some(v);
            }
        }
    }
    let (a, b) = (t.find('{')?, t.rfind('}')?);
    if b > a { serde_json::from_str(&t[a..=b]).ok() } else { None }
}

/// Judge one schema attempt.
pub fn classify(reply: &std::result::Result<Reply, String>, schema: &Value) -> (String, Vec<String>) {
    // Persist only fixed explanations. Both API errors and schema violations
    // can carry server addresses, unexpected user keys or arbitrary model text.
    let failed = |status: &str, reason: &str| (status.to_string(), vec![reason.to_string()]);
    let Ok(r) = reply else { return failed("refused", "Request failed or was refused."); };
    if r.finish_reason.as_deref() == Some("length") {
        return failed("truncated", "Output limit reached.");
    }
    if r.answer.trim().is_empty() {
        return failed("empty", "No answer text.");
    }
    match serde_json::from_str::<Value>(&r.answer) {
        Ok(v) if validate(&v, schema).is_empty() && evidence::catalogue(r).is_some() => ("fits".into(), vec![]),
        Ok(_) => failed("violates", "JSON did not fit the catalogue schema."),
        Err(_) if extract_json(&r.answer).is_some() => failed("wrapped", "Additional text surrounded the JSON."),
        Err(_) => failed("not-json", "Answer was not JSON."),
    }
}

pub fn schema_probe(statuses: Vec<(String, Vec<String>)>) -> SchemaProbe {
    let fits = statuses.iter().filter(|(s, _)| s == "fits").count() as u32;
    let attempts = statuses.len() as u32;
    SchemaProbe {
        attempts,
        fits,
        enforced: attempts > 0 && fits == attempts,
        problems: statuses.iter().flat_map(|(_, p)| p.iter().take(3).cloned()).take(8).collect(),
        statuses: statuses.into_iter().map(|(s, _)| s).collect(),
    }
}

pub fn parallel_probe(single: &ScenarioResult, four: &ScenarioResult) -> ParallelProbe {
    ParallelProbe {
        single_tps: single.aggregate_tps,
        four_tps: four.aggregate_tps,
        gain: if single.aggregate_tps > 0.0 { four.aggregate_tps / single.aggregate_tps } else { 0.0 },
        errors: (single.errors.len() + four.errors.len()) as u32,
    }
}

/// Thinking-off honoured, judged from every streamed request and schema reply sent with it off.
pub fn thinking_probe(requests: &[RequestMetrics], replies: &[Vec<String>]) -> ThinkingProbe {
    let observed = thinking::observe(
        requests
            .iter()
            .map(|r| (r.thinking_signals.as_slice(), r.reasoning_tokens.unwrap_or(0), r.reasoning_chars))
            .chain(replies.iter().map(|s| (s.as_slice(), 0, 0))),
    );
    ThinkingProbe { requested: "off".into(), honoured: observed.state == "off", observed }
}

/// Plain-language notes for the table.
pub fn notes(r: &CapabilityReport) -> Vec<String> {
    let mut n = Vec::new();
    if !r.schema.enforced {
        n.push(format!(
            "JSON schema held in {} of {} answers: validate and retry in your own code",
            r.schema.fits, r.schema.attempts
        ));
    }
    if r.parallel.gain <= 0.0 || r.parallel.errors > 0 {
        n.push("Insufficient comparable output to report a parallel gain.".into());
    } else if r.parallel.gain < 1.15 {
        n.push(format!("Four requests at once gave {:.2} times one. This does not establish how the server scheduled them.", r.parallel.gain));
    }
    if r.thinking.observed.requests == 0 {
        n.push("No replies were available to check thinking.".into());
    } else if !r.thinking.honoured && r.thinking.observed.thinking_requests == 0 {
        n.push("Thinking off could not be confirmed across all requests.".into());
    } else if !r.thinking.honoured {
        n.push(format!(
            "thinking off was not honoured: the model thought in {} of {} requests",
            r.thinking.observed.thinking_requests, r.thinking.observed.requests
        ));
    }
    n
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ProbeConfig {
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub engine: EngineKind,
    pub engine_version: Option<String>,
    #[serde(default)]
    pub context_length: Option<u64>,
    #[serde(default)]
    pub quantization: Option<String>,
}

fn probe_suite() -> Suite {
    let sc = |id: &str, c: u32| Scenario { id: id.into(), description: String::new(), prompt_tokens: 64, max_tokens: 256, concurrency: c, repeats: 2, fixed_output: false };
    Suite { id: "probe".into(), name: "Capability probe".into(), description: String::new(), scenarios: vec![sc("parallel-1", 1), sc("parallel-4", 4)] }
}

/// Run all three probes with thinking off. About half a minute on a fast engine.
pub async fn probe(cfg: ProbeConfig, cancel: Arc<AtomicBool>, on_progress: Arc<dyn Fn(Progress) + Send + Sync>) -> Result<CapabilityReport> {
    let run = RunConfig {
        base_url: cfg.base_url.clone(),
        model: cfg.model.clone(),
        api_key: cfg.api_key.clone(),
        suite: probe_suite(),
        overrides: thinking::overrides("off"),
        thinking: "off".into(),
        engine: cfg.engine,
        engine_version: cfg.engine_version.clone(),
        profile: None,
        hardware: None,
        warmup: false,
    };
    let client = runner::http_client()?;
    let target = run.target();
    let form = schema_form();
    let extra = json!({"response_format": {"type": "json_schema", "json_schema": {"name": "catalogue", "strict": true, "schema": form}}});
    let messages = json!([{"role": "user", "content": SCHEMA_PROMPT}]);
    let mut statuses = Vec::new();
    let mut reply_signals = Vec::new();
    let mut correct_items = Vec::new();
    for i in 0..SCHEMA_ATTEMPTS {
        if cancel.load(Ordering::Relaxed) {
            return Err(Error::Invalid("cancelled".into()));
        }
        let r = runner::chat_once(&client, &target, &messages, 1024, &extra).await.map_err(|e| e.to_string());
        if let Ok(rep) = &r {
            let signals = rep.thinking_signals();
            if !rep.answer.trim().is_empty() || !signals.is_empty() {
                reply_signals.push(signals);
            }
        }
        let (status, problems) = classify(&r, &form);
        correct_items.push(if status == "fits" { r.as_ref().ok().and_then(evidence::catalogue) } else { None });
        on_progress(Progress::Probe { step: format!("schema {}/{}", i + 1, SCHEMA_ATTEMPTS), detail: status.clone() });
        statuses.push((status, problems));
    }
    let suite = probe_suite();
    let mut scen = Vec::new();
    for (i, sc) in suite.scenarios.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err(Error::Invalid("cancelled".into()));
        }
        on_progress(Progress::Probe { step: sc.id.clone(), detail: format!("{} at once", sc.concurrency) });
        scen.push(runner::run_scenario(&client, &run, sc, 5000 + 100 * i as u32, &cancel, on_progress.as_ref()).await);
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(Error::Invalid("cancelled".into()));
    }
    let phase = |i: usize| {
        let sc = &suite.scenarios[i];
        Phase::read(&scen[i], sc.concurrency * sc.repeats)
    };
    let evidence = Evidence {
        context_length: cfg.context_length.filter(|n| *n > 0),
        quantization: evidence::tag(cfg.quantization),
        correct_items,
        schema_thinking: thinking_probe(&[], &reply_signals).observed,
        single: phase(0),
        four: phase(1),
    };
    let mut parallel = parallel_probe(&scen[0], &scen[1]);
    if !evidence.supports_ratio() || !parallel.gain.is_finite() || parallel.gain <= 0.0 {
        parallel.gain = 0.0;
    }
    let all_requests: Vec<RequestMetrics> = scen.iter().flat_map(|s| s.requests.iter().cloned()).collect();
    let mut thinking = thinking_probe(&all_requests, &reply_signals);
    thinking.honoured &= thinking.observed.requests == SCHEMA_ATTEMPTS + evidence.single.expected + evidence.four.expected
        && evidence.single.empty == 0 && evidence.four.empty == 0;
    let mut report = CapabilityReport {
        schema_version: CAPABILITY_SCHEMA.into(),
        created_at: chrono::Utc::now().to_rfc3339(),
        engine: Some(cfg.engine),
        engine_version: evidence::tag(cfg.engine_version),
        model: runner::public_model_id(&cfg.model),
        endpoint: runner::endpoint_class(&cfg.base_url),
        schema: schema_probe(statuses),
        parallel,
        evidence: Some(evidence),
        thinking,
        notes: Vec::new(),
    };
    report.notes = notes(&report);
    on_progress(Progress::Finished);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::testserver;

    fn fits() -> Value {
        json!({"items": [
            {"code": "HX-204", "summary": "Cast iron hand plane", "price_cents": 8950, "in_stock": true, "kind": "tool"},
            {"code": "BR-17", "summary": "Brass adjusting screw", "price_cents": 425, "in_stock": false, "kind": "part"},
            {"code": "KT-9000", "summary": "Sharpening kit", "price_cents": 12000, "in_stock": true, "kind": "kit"}
        ]})
    }

    #[test]
    fn validator_accepts_and_rejects() {
        let s = schema_form();
        assert!(validate(&fits(), &s).is_empty());
        let mut long = fits();
        long["items"][0]["summary"] = "A hand plane with a cast iron body and a rosewood knob".into();
        long["items"][1]["kind"] = "screw".into();
        long["items"][2]["price_cents"] = json!(-1);
        long["items"][2]["extra"] = json!(1);
        let p = validate(&long, &s);
        assert!(p.iter().any(|x| x.contains("$.items[0].summary") && x.contains("at most 40")), "{p:?}");
        assert!(p.iter().any(|x| x.contains("items[1].kind")));
        assert!(p.iter().any(|x| x.contains("below 0")));
        assert!(p.iter().any(|x| x.contains("extra: not allowed")));
        let short = json!({"items": [fits()["items"][0].clone()]});
        assert!(validate(&short, &s).iter().any(|x| x.contains("at least 3")));
        assert!(validate(&json!({"items": [{"code": "ABCD"}, 1, 2]}), &s).iter().any(|x| x.contains("missing")));
        assert_eq!(validate(&json!("x"), &s), vec!["$: expected object"]);
        assert!(validate(&json!(3.0), &json!({"type": "integer"})).is_empty());
    }

    #[test]
    fn json_extraction() {
        assert_eq!(extract_json("{\"a\":1}"), Some(json!({"a":1})));
        assert_eq!(extract_json("Here:\n```json\n{\"a\": 2}\n```\nDone"), Some(json!({"a":2})));
        assert_eq!(extract_json("The answer is {\"a\": 3}."), Some(json!({"a":3})));
        assert_eq!(extract_json("no json"), None);
    }

    #[test]
    fn classify_attempts() {
        let s = schema_form();
        let ok = Ok(Reply { answer: fits().to_string(), ..Default::default() });
        assert_eq!(classify(&ok, &s).0, "fits");
        assert_eq!(classify(&Ok(Reply { answer: "sorry".into(), ..Default::default() }), &s).0, "not-json");
        assert_eq!(classify(&Ok(Reply { answer: "{\"items\":[]}".into(), ..Default::default() }), &s).0, "violates");
        assert_eq!(classify(&Err("HTTP 502: structured_output_failed".into()), &s).0, "refused");
        let p = schema_probe(vec![("fits".into(), vec![]), ("violates".into(), vec!["x".into()]), ("fits".into(), vec![])]);
        assert_eq!((p.attempts, p.fits, p.enforced), (3, 2, false));
        assert!(schema_probe(vec![("fits".into(), vec![]); 3]).enforced);
    }

    #[test]
    fn parallel_gain_and_notes() {
        let mk = |t: f64| ScenarioResult { aggregate_tps: t, ..Default::default() };
        let p = parallel_probe(&mk(226.0), &mk(383.0));
        assert!((p.gain - 383.0 / 226.0).abs() < 1e-9);
        assert_eq!(parallel_probe(&mk(0.0), &mk(5.0)).gain, 0.0);
        let r = CapabilityReport {
            schema: schema_probe(vec![("violates".into(), vec![]); 3]),
            parallel: parallel_probe(&mk(300.0), &mk(286.0)),
            thinking: thinking_probe(&[RequestMetrics { thinking_signals: vec!["reasoning_field".into()], ..Default::default() }], &[]),
            ..Default::default()
        };
        let n = notes(&r);
        assert_eq!(n.len(), 3, "{n:?}");
        assert!(n[1].contains("does not establish"));
        assert!(n[2].contains("not honoured"));
    }

    #[tokio::test]
    async fn probe_against_a_mock_engine() {
        // A server that enforces the schema, batches requests (instantly) and honours thinking off.
        let url = testserver::serve(|body| {
            if body["stream"] == Value::Bool(true) {
                (200, "text/event-stream", testserver::sse("", &["Some", " summary text"], 4, 30))
            } else {
                assert!(testserver::asks_off(body));
                assert!(body["response_format"]["json_schema"]["schema"].is_object());
                (200, "application/json", testserver::reply(&fits().to_string(), None, 80))
            }
        });
        let cfg = ProbeConfig { base_url: url, model: "m".into(), api_key: None, engine: EngineKind::LlamaCpp, engine_version: None, context_length: Some(8192), quantization: Some("Q4_K_M".into()) };
        let r = probe(cfg, Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert!(r.schema.enforced);
        assert_eq!(r.schema.statuses, vec!["fits"; 3]);
        assert!(r.thinking.honoured);
        assert_eq!(r.thinking.observed.requests, 2 + 8 + 3);
        assert!(r.parallel.four_tps > 0.0);
        assert_eq!(r.endpoint, "loopback:".to_string() + r.endpoint.split(':').nth(1).unwrap());
        assert_eq!(r.engine, Some(EngineKind::LlamaCpp));
        let evidence = r.evidence.unwrap();
        assert_eq!(evidence.correct_items, vec![Some(3); 3]);
        assert_eq!(evidence.context_length, Some(8192));
        assert_eq!(evidence.single.thinking.requests, 2);
        assert_eq!(evidence.four.thinking.requests, 8);
    }

    #[tokio::test]
    async fn incomplete_probe_withholds_gain_and_never_saves_raw_server_errors() {
        let url = testserver::serve(|_| (502, "application/json", r#"{"error":{"message":"private.invalid/key=secret"}}"#.into()));
        let cfg = ProbeConfig {
            base_url: url, model: "/private/model.gguf".into(), api_key: Some("secret".into()),
            engine: EngineKind::LlamaCpp, engine_version: None, context_length: None, quantization: None,
        };
        let r = probe(cfg, Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert_eq!(r.parallel.gain, 0.0);
        assert_eq!(r.parallel.errors, 10);
        assert_eq!(r.thinking.observed.state, "unknown");
        assert!(!r.thinking.honoured);
        let text = serde_json::to_string(&r).unwrap();
        assert!(!text.contains("private") && !text.contains("secret") && !text.contains("127.0.0.1"));
    }

    #[tokio::test]
    async fn cancelling_during_last_phase_prevents_a_partial_report() {
        let url = testserver::serve(|body| {
            if body["stream"] == Value::Bool(true) {
                (200, "text/event-stream", testserver::sse("", &["one"], 1, 30))
            } else {
                (200, "application/json", testserver::reply(&fits().to_string(), None, 80))
            }
        });
        let cfg = ProbeConfig {
            base_url: url, model: "m".into(), api_key: None, engine: EngineKind::LlamaCpp,
            engine_version: None, context_length: None, quantization: None,
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let outcome = probe(cfg, cancel.clone(), Arc::new(move |p| {
            if matches!(p, Progress::Probe { step, .. } if step == "parallel-4") {
                cancel.store(true, Ordering::Relaxed);
            }
        })).await;
        assert!(outcome.unwrap_err().to_string().contains("cancelled"));
    }

    #[tokio::test]
    async fn probe_catches_forced_thinking_and_refusals() {
        let url = testserver::serve(|body| {
            if body["stream"] == Value::Bool(true) {
                (200, "text/event-stream", testserver::sse("thinking anyway", &["ok"], 20, 30))
            } else {
                (502, "application/json", "{\"error\":{\"message\":\"structured_output_failed\"}}".into())
            }
        });
        let cfg = ProbeConfig { base_url: url, model: "m".into(), api_key: None, engine: EngineKind::Strata, engine_version: None, context_length: Some(8192), quantization: Some("Q4_K_M".into()) };
        let r = probe(cfg, Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert_eq!(r.schema.statuses, vec!["refused"; 3]);
        assert!(!r.thinking.honoured);
        assert_eq!(r.thinking.observed.state, "on");
        assert!(r.notes.iter().any(|n| n.contains("not honoured")));
    }
}

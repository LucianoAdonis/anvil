//! Import and export `llmbench-result/2` files (the `local-llm-benchmarks` repository's format).
//!
//! Import maps llmbench scenarios onto Anvil scenarios and reads thinking from each run
//! (`reasoning_seen`, `inline_think`, `hidden_tokens`) so imported results obey the same
//! comparison rules. Export writes a file `llmbench report` can read. It names the tool `anvil`
//! with its own protocol and workload versions, so `llmbench compare` correctly refuses to race
//! it against llmbench's own workload; the full Anvil result rides along under `anvil_result` so
//! a round trip loses nothing.

use serde_json::{json, Map, Value};

use super::metrics::{RequestMetrics, Stats};
use super::runner::public_model_id;
use super::thinking;
use super::{BenchResult, ScenarioResult, Validity};
use crate::engines::EngineKind;
use crate::hardware::HardwareSummary;
use crate::{Error, Result};

pub const LLMBENCH_SCHEMA: &str = "llmbench-result/2";
/// Hidden tokens below this are drafting bookkeeping (Strata counts a few with thinking off),
/// not thinking.
pub const HIDDEN_TOKENS_THINKING: u64 = 64;

fn f(v: &Value) -> Option<f64> {
    v.as_f64()
}

fn stats(v: &Value) -> Stats {
    if !v.is_object() {
        return Stats::default();
    }
    Stats {
        n: v["n"].as_u64().unwrap_or(0) as usize,
        mean: f(&v["mean"]).unwrap_or(0.0),
        median: f(&v["median"]).unwrap_or(0.0),
        min: f(&v["min"]).unwrap_or(0.0),
        max: f(&v["max"]).unwrap_or(0.0),
        stdev: f(&v["stdev"]).unwrap_or(0.0),
        cv: f(&v["cv_pct"]).unwrap_or(0.0) / 100.0,
    }
}

pub fn engine_from_runtime(name: &str) -> EngineKind {
    match name.to_ascii_lowercase().as_str() {
        "strata" => EngineKind::Strata,
        "lmstudio" | "lm studio" | "bionic" => EngineKind::LmStudio,
        "llamacpp" | "llama.cpp" | "llama-server" => EngineKind::LlamaCpp,
        "ollama" => EngineKind::Ollama,
        "koboldcpp" | "kobold" => EngineKind::KoboldCpp,
        "llamafile" => EngineKind::Llamafile,
        "llamaswap" | "llama-swap" => EngineKind::LlamaSwap,
        "vllm" => EngineKind::Vllm,
        "sglang" => EngineKind::Sglang,
        "tabbyapi" => EngineKind::TabbyApi,
        "textgen" | "text-generation-webui" | "oobabooga" => EngineKind::TextGen,
        "jan" => EngineKind::Jan,
        "localai" | "local-ai" => EngineKind::LocalAi,
        "gpt4all" => EngineKind::Gpt4All,
        "msty" => EngineKind::Msty,
        "lemonade" => EngineKind::Lemonade,
        "mlxlm" | "mlx-lm" | "mlx_lm" => EngineKind::MlxLm,
        "basalt" => EngineKind::Basalt,
        "mistralrs" | "mistral.rs" => EngineKind::MistralRs,
        "magnitude" => EngineKind::Magnitude,
        "dmr" | "docker-model-runner" => EngineKind::DockerModelRunner,
        _ => EngineKind::OpenAiCompatible,
    }
}

fn runtime_name(k: EngineKind) -> &'static str {
    match k {
        EngineKind::Strata => "strata",
        EngineKind::LmStudio => "lmstudio",
        EngineKind::LlamaCpp => "llamacpp",
        EngineKind::Ollama => "ollama",
        EngineKind::OpenAiCompatible => "openai",
        EngineKind::KoboldCpp => "koboldcpp",
        EngineKind::Llamafile => "llamafile",
        EngineKind::LlamaSwap => "llamaswap",
        EngineKind::Vllm => "vllm",
        EngineKind::Sglang => "sglang",
        EngineKind::TabbyApi => "tabbyapi",
        EngineKind::TextGen => "textgen",
        EngineKind::Jan => "jan",
        EngineKind::LocalAi => "localai",
        EngineKind::Gpt4All => "gpt4all",
        EngineKind::Msty => "msty",
        EngineKind::Lemonade => "lemonade",
        EngineKind::MlxLm => "mlxlm",
        EngineKind::Basalt => "basalt",
        EngineKind::MistralRs => "mistralrs",
        EngineKind::DockerModelRunner => "dmr",
        EngineKind::Magnitude => "magnitude",
    }
}

/// Thinking signals of one llmbench run.
pub fn run_signals(run: &Value) -> Vec<String> {
    let mut s = Vec::new();
    if run["reasoning_seen"].as_bool() == Some(true) {
        s.push(thinking::SIGNAL_REASONING_FIELD.to_string());
    }
    if run["inline_think"].as_bool() == Some(true) {
        s.push(thinking::SIGNAL_THINK_TAGS.to_string());
    }
    if run["hidden_tokens"].as_u64().unwrap_or(0) >= HIDDEN_TOKENS_THINKING {
        s.push(thinking::SIGNAL_HIDDEN_TOKENS.to_string());
    }
    s
}

fn safe_id(s: &str) -> String {
    s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' { c } else { '-' }).take(80).collect()
}

fn request_from_run(run: &Value) -> RequestMetrics {
    RequestMetrics {
        ttft_s: f(&run["ttft_s"]).unwrap_or(0.0),
        e2e_s: f(&run["wall_s"]).unwrap_or(0.0),
        prompt_tokens: run["prompt_tokens"].as_u64().unwrap_or(0),
        output_tokens: run["completion_tokens"].as_u64().unwrap_or(0),
        prefill_tps: f(&run["prefill_tok_s"]).unwrap_or(0.0),
        decode_tps: f(&run["decode_tok_s"]).unwrap_or(0.0),
        engine_prefill_tps: f(&run["engine_prefill_tok_s"]),
        engine_decode_tps: f(&run["engine_decode_tok_s"]),
        token_source: if run["completion_tokens_source"].as_str() == Some("usage") { "usage".into() } else { "estimate".into() },
        thinking_signals: run_signals(run),
        reasoning_tokens: None,
        reasoning_chars: 0,
        cached_tokens: run["cached_tokens"].as_u64(),
        ended_early: strings(&run["flags"]).iter().any(|x| x == "ended_early"),
        buffered: false,
        ..Default::default()
    }
}

fn scenario_from(rec: &Value) -> Option<ScenarioResult> {
    if rec["skipped"].as_bool() == Some(true) || rec.get("skipped").is_some_and(|v| v.is_string()) {
        return None;
    }
    let summary = &rec["summary"];
    if !summary["decode_tok_s"].is_object() && !summary["ttft_s"].is_object() {
        return None;
    }
    let concurrency = rec["parallel"].as_u64().unwrap_or(1).max(1) as u32;
    let mut requests = Vec::new();
    let mut errors = Vec::new();
    for run in rec["runs"].as_array().into_iter().flatten() {
        if let Some(e) = run["error"].as_str() {
            errors.push(e.to_string());
            continue;
        }
        if concurrency > 1 {
            // One parallel run stands for `parallel` requests; keep each request's decode rate.
            let per = run["per_request_decode_tok_s"].as_array().cloned().unwrap_or_default();
            let n = per.len().max(1) as u64;
            for d in &per {
                requests.push(RequestMetrics {
                    ttft_s: f(&run["ttft_s"]).unwrap_or(0.0),
                    e2e_s: f(&run["wall_s"]).unwrap_or(0.0),
                    output_tokens: run["completion_tokens"].as_u64().unwrap_or(0) / n,
                    decode_tps: f(d).unwrap_or(0.0),
                    token_source: "usage".into(),
                    thinking_signals: run_signals(run),
                    ..Default::default()
                });
            }
        } else {
            requests.push(request_from_run(run));
        }
    }
    let out_tokens: Vec<f64> = requests.iter().map(|r| r.output_tokens as f64).collect();
    let in_tokens: Vec<f64> = requests.iter().filter(|r| r.prompt_tokens > 0).map(|r| r.prompt_tokens as f64).collect();
    let decode = stats(&summary["decode_tok_s"]);
    // llmbench's parallel decode figure is already the aggregate; one at a time it is the same.
    let aggregate = decode.median;
    let decode_stats = if concurrency > 1 {
        super::metrics::summarize(&requests.iter().map(|r| r.decode_tps).collect::<Vec<_>>())
    } else {
        decode
    };
    Some(ScenarioResult {
        id: rec["id"].as_str().unwrap_or("scenario").to_string(),
        description: rec["title"].as_str().unwrap_or("").to_string(),
        concurrency,
        prompt_tokens_target: f(&summary["prompt_tokens"]["median"]).unwrap_or(0.0).round() as u32,
        max_tokens: rec["max_tokens"].as_u64().unwrap_or(0) as u32,
        requests,
        ttft_s: stats(&summary["ttft_s"]),
        prefill_tps: stats(&summary["prefill_tok_s"]),
        decode_tps: decode_stats,
        aggregate_tps: aggregate,
        errors,
        output_tokens: super::metrics::summarize(&out_tokens),
        prompt_tokens: super::metrics::summarize(&in_tokens),
        ..Default::default()
    })
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .map(|x| match x {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
        .collect()
}

/// Read an llmbench result (or an Anvil export of one) into an Anvil result.
pub fn import(text: &str) -> Result<BenchResult> {
    let v: Value = serde_json::from_str(text)?;
    if let Some(inner) = v.get("anvil_result") {
        let r: BenchResult = serde_json::from_value(inner.clone())?;
        return Ok(r);
    }
    let schema = v["schema"].as_str().unwrap_or("");
    if !schema.starts_with("llmbench-result/") {
        return Err(Error::Invalid(format!("not an llmbench result (schema '{schema}')")));
    }
    if schema != LLMBENCH_SCHEMA {
        return Err(Error::Invalid(format!("unsupported llmbench schema {schema}; this Anvil reads {LLMBENCH_SCHEMA}")));
    }
    let runtime = &v["runtime"];
    let settings = &v["settings"];
    let created = v["created_utc"].as_str().unwrap_or("").to_string();
    let label = v["label"].as_str().map(String::from);
    let model = public_model_id(v["model"]["id"].as_str().unwrap_or("unknown"));
    let scenarios: Vec<ScenarioResult> = v["scenarios"].as_array().into_iter().flatten().filter_map(scenario_from).collect();
    let system = &v["system"];
    let gpus: Vec<&Value> = system["gpus"].as_array().into_iter().flatten().collect();
    let hardware = system.is_object().then(|| HardwareSummary {
        os: system["os"].as_str().or(system["platform"].as_str()).unwrap_or("").to_string(),
        cpu: system["cpu"].as_str().unwrap_or("").to_string(),
        ram_gb: f(&system["ram_gb"]).unwrap_or(0.0).round() as u64,
        gpus: gpus.iter().filter_map(|g| g["name"].as_str().map(String::from)).collect(),
        vram_gb: gpus.iter().filter_map(|g| f(&g["vram_gb"])).sum::<f64>().round() as u64,
    });
    let status = v["verdict"]["status"].as_str().unwrap_or("");
    let validity = match status {
        "clean" => Validity::Valid,
        "usable with cautions" => Validity::Noisy,
        _ => Validity::Invalid,
    };
    let mut notes = strings(&v["verdict"]["problems"]);
    notes.extend(strings(&v["verdict"]["cautions"]));
    notes.push(format!("imported from llmbench {} (protocol {}); its prompts differ from Anvil's", v["tool"]["version"].as_str().unwrap_or("?"), v["tool"]["protocol"].as_str().unwrap_or("?")));
    let stamp: String = created.chars().filter(|c| c.is_ascii_digit()).take(14).collect();
    let id = safe_id(&format!("llmbench-{}-{}-{}", stamp, runtime["name"].as_str().unwrap_or("x"), label.clone().unwrap_or_else(|| model.clone())));
    let thinking_req = settings["thinking"].as_str().unwrap_or("default").to_string();
    // GPU: llmbench keeps per-scenario summaries, not samples. Keep the peak, flag spill.
    let total = f(&v["state_before"]["gpu"]["vram_total_mb"]).unwrap_or(0.0) as u64;
    let peak = v["scenarios"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| f(&s["gpu"]["vram_used_mb"]["max"]))
        .fold(0.0f64, f64::max) as u64;
    let gpu = (total > 0 && peak > 0).then(|| {
        let mut t = super::gpu::summarize(
            vec![super::gpu::GpuSample { t_s: 0.0, vram_used_mb: peak, vram_total_mb: total, ..Default::default() }],
            0.0,
        );
        t.samples.clear();
        t
    });
    let mut r = BenchResult {
        id,
        created_at: created,
        engine: engine_from_runtime(runtime["name"].as_str().unwrap_or("")),
        engine_version: runtime["version"].as_str().or(runtime["engine_version"].as_str()).map(String::from),
        endpoint: settings["endpoint"].as_str().unwrap_or("").to_string(),
        model,
        suite: v["suite"].as_str().unwrap_or("").to_string(),
        thinking: thinking_req.clone(),
        thinking_requested: thinking_req,
        hardware,
        validity,
        validity_notes: notes,
        run_type: "imported".into(),
        label,
        source: Some("llmbench".into()),
        gpu,
        ..Default::default()
    };
    let obs = thinking::observe(
        v["scenarios"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|s| s["runs"].as_array().cloned().unwrap_or_default())
            .filter(|run| run["error"].is_null())
            .map(|run| (run_signals(&run), 0u64, 0u64))
            .collect::<Vec<_>>()
            .iter()
            .map(|(s, a, b)| (s.as_slice(), *a, *b))
            .collect::<Vec<_>>(),
    );
    r.scenarios = scenarios;
    r.set_observed(obs);
    Ok(r)
}

fn stat_json(s: &Stats) -> Value {
    json!({"n": s.n, "median": s.median, "min": s.min, "max": s.max, "mean": s.mean, "stdev": s.stdev, "cv_pct": s.cv * 100.0})
}

fn kind_of(s: &ScenarioResult) -> &'static str {
    if s.concurrency > 1 {
        "parallel"
    } else if s.prompt_tokens_target >= 1024 {
        "context"
    } else {
        "chat"
    }
}

/// Write an Anvil result as an `llmbench-result/2` document.
pub fn export(r: &BenchResult) -> Value {
    let scenarios: Vec<Value> = r
        .scenarios
        .iter()
        .map(|s| {
            let mut runs: Vec<Value> = s
                .requests
                .iter()
                .map(|m| {
                    json!({
                        "error": null,
                        "flags": if m.ended_early { json!(["ended_early"]) } else { json!([]) },
                        "prompt_tokens": m.prompt_tokens,
                        "prompt_tokens_source": m.token_source,
                        "completion_tokens": m.output_tokens,
                        "completion_tokens_source": m.token_source,
                        "cached_tokens": m.cached_tokens,
                        "ttft_s": m.ttft_s,
                        "wall_s": m.e2e_s,
                        "reasoning_seen": m.thinking_signals.iter().any(|x| x == thinking::SIGNAL_REASONING_FIELD),
                        "inline_think": m.thinking_signals.iter().any(|x| x == thinking::SIGNAL_THINK_TAGS),
                        // Tokens counted beyond what was shown, when that signal fired.
                        "hidden_tokens": if m.thinking_signals.iter().any(|x| x == thinking::SIGNAL_HIDDEN_TOKENS) { m.output_tokens.saturating_sub(m.reasoning_chars.div_ceil(4)) } else { 0 },
                        // Client figures here as in the summary; the engine's are their own fields.
                        "decode_tok_s": m.decode_tps,
                        "decode_source": "client",
                        "prefill_tok_s": m.prefill_tps,
                        "prefill_source": "client",
                        "client_decode_tok_s": m.decode_tps,
                        "client_prefill_tok_s": m.prefill_tps,
                        "engine_decode_tok_s": m.engine_decode_tps,
                        "engine_prefill_tok_s": m.engine_prefill_tps,
                    })
                })
                .collect();
            runs.extend(s.errors.iter().map(|e| json!({"error": e, "flags": []})));
            let mut rec = Map::new();
            rec.insert("id".into(), json!(s.id));
            rec.insert("kind".into(), json!(kind_of(s)));
            rec.insert("title".into(), json!(s.description));
            rec.insert("max_tokens".into(), json!(s.max_tokens));
            if s.concurrency > 1 {
                rec.insert("parallel".into(), json!(s.concurrency));
            }
            rec.insert("planned_runs".into(), json!(s.requests.len() + s.errors.len()));
            rec.insert("runs".into(), Value::Array(runs));
            let decode = if s.concurrency > 1 && s.round_tps.n > 0 {
                // One value per round: the spread of the aggregate.
                json!({"n": s.round_tps.n, "median": s.aggregate_tps, "min": s.round_tps.min, "max": s.round_tps.max, "mean": s.round_tps.mean, "stdev": s.round_tps.stdev, "cv_pct": s.round_tps.cv * 100.0})
            } else if s.concurrency > 1 {
                json!({"n": s.decode_tps.n, "median": s.aggregate_tps, "min": s.aggregate_tps, "max": s.aggregate_tps, "mean": s.aggregate_tps, "stdev": 0.0, "cv_pct": 0.0})
            } else {
                stat_json(&s.decode_tps)
            };
            let prompt = super::metrics::summarize(&s.requests.iter().map(|m| m.prompt_tokens as f64).collect::<Vec<_>>());
            rec.insert(
                "summary".into(),
                json!({
                    "runs_total": s.requests.len() + s.errors.len(),
                    "runs_valid": s.requests.len(),
                    "prompt_tokens": stat_json(&prompt),
                    "ttft_s": stat_json(&s.ttft_s),
                    "prefill_tok_s": stat_json(&s.prefill_tps),
                    "decode_tok_s": decode,
                    "flags": {},
                    "decode_source": if s.concurrency > 1 { "aggregate" } else { "client" },
                    "prefill_source": "client",
                }),
            );
            Value::Object(rec)
        })
        .collect();
    let status = match r.validity {
        Validity::Valid => "clean",
        Validity::Noisy => "usable with cautions",
        Validity::Invalid => "invalid",
    };
    let hw = r.hardware.as_ref();
    let mut doc = json!({
        "schema": LLMBENCH_SCHEMA,
        "tool": {"name": "anvil", "version": r.anvil_version, "protocol": "anvil-1", "workload": "anvil-1"},
        "created_utc": r.created_at,
        "label": r.label.clone().unwrap_or_else(|| format!("anvil {} {}", r.run_type, r.id)),
        "suite": r.suite,
        "aborted": r.validity_notes.iter().any(|n| n.contains("cancelled")),
        "system": {
            "platform": hw.map(|h| h.os.clone()).unwrap_or_default(),
            "os": hw.map(|h| h.os.clone()).unwrap_or_default(),
            "cpu": hw.map(|h| h.cpu.clone()).unwrap_or_default(),
            "ram_gb": hw.map(|h| h.ram_gb).unwrap_or(0),
            "gpus": hw.map(|h| h.gpus.iter().map(|g| json!({"name": g, "vram_gb": h.vram_gb})).collect::<Vec<_>>()).unwrap_or_default(),
        },
        "runtime": {"name": runtime_name(r.engine), "version": r.engine_version},
        "model": {"id": r.model},
        "settings": {
            "temperature": 0,
            "thinking": r.thinking,
            "thinking_observed": r.thinking_observed.as_ref().map(|o| o.state.clone()),
            "endpoint": r.endpoint,
            // Only what the engine reported: a profile's context is an assumption.
            "context_tokens": r.engine_state.as_ref().and_then(|e| e.reported_context()),
            "settings_not_verified": r.settings_not_verified,
            "settings_provenance": r.engine_state.as_ref().map(|e| json!(e.provenance)),
        },
        "scenarios": scenarios,
        "notes": r.validity_notes,
        "headline": {"request_seconds": {}, "reading_tok_s": {}},
        "verdict": {"status": status, "problems": [], "cautions": r.validity_notes},
    });
    doc["anvil_result"] = serde_json::to_value(r).unwrap_or(Value::Null);
    doc
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> String {
        std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/llmbench").join(name)).unwrap()
    }

    #[test]
    fn imports_lmstudio_thinking_off_with_parallel() {
        let r = import(&fixture("lmstudio-schema-parallel-thinking-off.json")).unwrap();
        assert_eq!(r.engine, EngineKind::LmStudio);
        assert_eq!(r.model, "qwen3.6-35b-a3b-ud");
        assert_eq!(r.thinking, "off");
        assert_eq!(r.thinking_observed.as_ref().unwrap().state, "off");
        assert!(!r.thinking_forced);
        assert_eq!(r.source.as_deref(), Some("llmbench"));
        assert_eq!(r.run_type, "imported");
        assert_eq!(r.validity, Validity::Noisy);
        let p = r.scenarios.iter().find(|s| s.id == "parallel-4").unwrap();
        assert_eq!(p.concurrency, 4);
        assert!((p.aggregate_tps - 383.229).abs() < 0.01);
        assert_eq!(p.requests.len(), 8);
        assert_eq!(r.hardware.as_ref().unwrap().vram_gb, 32);
        assert!(!r.id.contains('/') && r.id.starts_with("llmbench-"));
        let g = r.gpu.as_ref().unwrap();
        assert!(!g.spill_risk);
    }

    #[test]
    fn imports_thinking_default_as_observed_on() {
        let r = import(&fixture("lmstudio-thinking-default.json")).unwrap();
        assert_eq!(r.thinking, "default");
        let o = r.thinking_observed.as_ref().unwrap();
        assert_eq!(o.state, "on");
        assert!(o.signals.contains_key("reasoning_field"));
        let chat = r.scenarios.iter().find(|s| s.id == "chat").unwrap();
        assert!(chat.decode_tps.median > 200.0);
    }

    #[test]
    fn strata_drafting_bookkeeping_is_not_thinking() {
        // Strata reports a handful of hidden tokens with thinking off (drafting), not thinking.
        let r = import(&fixture("strata-thinking-off.json")).unwrap();
        assert_eq!(r.engine, EngineKind::Strata);
        assert_eq!(r.thinking_observed.as_ref().unwrap().state, "off");
        let off_lm = import(&fixture("lmstudio-schema-parallel-thinking-off.json")).unwrap();
        let on_lm = import(&fixture("lmstudio-thinking-default.json")).unwrap();
        assert!(super::super::report::compare(&r, &off_lm).comparable);
        assert!(!super::super::report::compare(&r, &on_lm).comparable);
    }

    #[test]
    fn rejects_other_files() {
        assert!(import("{\"schema\":\"anvil-result/1\"}").is_err());
        assert!(import("{\"schema\":\"llmbench-result/1\"}").unwrap_err().to_string().contains("unsupported"));
        assert!(import("not json").is_err());
    }

    #[test]
    fn export_is_llmbench_shaped_and_round_trips() {
        let r = import(&fixture("lmstudio-thinking-default.json")).unwrap();
        let doc = export(&r);
        assert_eq!(doc["schema"], LLMBENCH_SCHEMA);
        assert_eq!(doc["tool"]["name"], "anvil");
        assert_eq!(doc["runtime"]["name"], "lmstudio");
        assert_eq!(doc["settings"]["thinking"], "default");
        assert_eq!(doc["settings"]["thinking_observed"], "on");
        let chat = doc["scenarios"].as_array().unwrap().iter().find(|s| s["id"] == "chat").unwrap();
        assert_eq!(chat["kind"], "chat");
        assert!(chat["summary"]["decode_tok_s"]["median"].as_f64().unwrap() > 200.0);
        assert_eq!(chat["runs"][0]["reasoning_seen"], true);
        let back = import(&doc.to_string()).unwrap();
        // serde_json may move a float by one ulp on parse, so compare what matters.
        assert_eq!((back.id.as_str(), back.engine, back.thinking_observed.clone(), back.scenarios.len()), (r.id.as_str(), r.engine, r.thinking_observed.clone(), r.scenarios.len()));
        assert_eq!(back.validity_notes, r.validity_notes);
        assert!((back.scenarios[0].decode_tps.median - r.scenarios[0].decode_tps.median).abs() < 1e-9);
    }

    #[test]
    fn export_without_the_embedded_copy_still_imports() {
        let r = import(&fixture("lmstudio-schema-parallel-thinking-off.json")).unwrap();
        let mut doc = export(&r);
        doc.as_object_mut().unwrap().remove("anvil_result");
        doc["tool"]["name"] = "llmbench".into();
        let back = import(&doc.to_string()).unwrap();
        assert_eq!(back.engine, r.engine);
        assert_eq!(back.thinking, "off");
        let p = back.scenarios.iter().find(|s| s.id == "parallel-4").unwrap();
        assert!((p.aggregate_tps - 383.229).abs() < 0.01);
    }

    #[test]
    fn export_states_hidden_tokens_cancellation_and_one_speed_source() {
        let mut r = import(&fixture("lmstudio-thinking-default.json")).unwrap();
        let s = &mut r.scenarios[0];
        s.requests[0].thinking_signals = vec![thinking::SIGNAL_HIDDEN_TOKENS.to_string()];
        s.requests[0].output_tokens = 300;
        s.requests[0].reasoning_chars = 40;
        s.requests[0].engine_decode_tps = Some(999.0);
        s.requests[0].decode_tps = 100.0;
        r.validity_notes.push("the run was cancelled before it finished".into());
        let doc = export(&r);
        let run = &doc["scenarios"][0]["runs"][0];
        assert_eq!(run["hidden_tokens"], 290);
        assert_eq!((run["decode_tok_s"].as_f64(), run["decode_source"].as_str()), (Some(100.0), Some("client")));
        assert_eq!(run["engine_decode_tok_s"], 999.0);
        assert_eq!(doc["aborted"], true);
        assert_eq!(export(&import(&fixture("lmstudio-thinking-default.json")).unwrap())["aborted"], false);
    }

    /// Writes an export for checking with llmbench itself:
    /// `ANVIL_EXPORT_OUT=x.json cargo test -p anvil-core write_export_sample -- --ignored`, then
    /// `python -m llmbench report --markdown x.json` in local-llm-benchmarks.
    #[test]
    #[ignore]
    fn write_export_sample() {
        let r = import(&fixture("strata-thinking-off.json")).unwrap();
        let mut doc = export(&r);
        doc.as_object_mut().unwrap().remove("anvil_result");
        std::fs::write(std::env::var("ANVIL_EXPORT_OUT").unwrap(), serde_json::to_string_pretty(&doc).unwrap()).unwrap();
    }
}

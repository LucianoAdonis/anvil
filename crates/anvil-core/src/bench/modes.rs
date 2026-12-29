//! One-click run types on top of the runner: a plain suite, a thinking on/off pair, a
//! parallel-slot sweep, the quality check and the multi-agent test.

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::agents::{self, AgentConfig};
use super::runner::{self, Progress, RunConfig, RunOptions};
use super::{quality, suite, thinking, BenchResult};
use crate::engines::EngineKind;
use crate::hardware::HardwareSummary;
use crate::profiles::{Profile, Thinking};
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RunType {
    pub id: String,
    pub name: String,
    pub description: String,
}

pub fn run_types() -> Vec<RunType> {
    let t = |id: &str, name: &str, d: &str| RunType { id: id.into(), name: name.into(), description: d.into() };
    vec![
        t("suite", "Speed suite", "The chosen suite once, with the chosen thinking state."),
        t("thinking-pair", "Thinking off and on", "The same suite twice, thinking off then on, shown as a pair: decode and prefill speed with thinking off and on (both halves share the same output caps, so it is not the time to an answer; run the quality check for that). Never an engine race."),
        t("parallel-sweep", "Parallel sweep", "Short requests 1, 2, 4 and 8 at a time: how total throughput grows with concurrency."),
        t("quality", "Quality check", "Anvil's own 41 exact-answer questions, scored automatically: accuracy next to time. Not a substitute for published indices."),
        t("multi-agent", "Multi-agent", "1, 2, 4 and 8 simulated coding agents with growing histories at once: throughput, latency p50/p95, fairness, cache reuse."),
        t("tool-check", "Tool check", "Does this model really call tools? Seven tasks against 40 fake local tools through Chat's tool loop, with every tool in full and with the loadout: a verdict, calls and time."),
        t("code-check", "Code check", "Can this model fix real code? Ten small projects it edits with tools, graded by hidden tests: tasks solved, time and energy. The code runs in a sandbox inside Anvil."),
    ]
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TypedRequest {
    pub run_type: String,
    pub base_url: String,
    pub model: String,
    /// For hosted endpoints (frontier models). Sent as a bearer token, never stored.
    #[serde(default)]
    pub api_key: Option<String>,
    pub engine: EngineKind,
    #[serde(default)]
    pub engine_version: Option<String>,
    #[serde(default)]
    pub profile: Option<Profile>,
    /// Used when no profile is given: "off" (default), "on" or "default".
    #[serde(default)]
    pub thinking: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    /// Parallel sweep or multi-agent levels.
    #[serde(default)]
    pub levels: Option<Vec<u32>>,
    #[serde(default)]
    pub agent_turns: Option<u32>,
    /// Code check: times to run the whole set (1 to 5, default 1).
    #[serde(default)]
    pub passes: Option<u32>,
    /// Code check on a hosted model: its prices and a spending limit.
    #[serde(default)]
    pub spend: super::cost::Spend,
    #[serde(default)]
    pub label: Option<String>,
    /// Sample the GPU (default on).
    #[serde(default)]
    pub gpu_sampling: Option<bool>,
}

pub(super) fn thinking_name(t: &Thinking) -> &'static str {
    match t {
        Thinking::Off => "off",
        Thinking::On => "on",
        Thinking::Default => "default",
    }
}

/// Replace the thinking fields of a request body with those for `t`, keeping everything else.
pub fn with_thinking(overrides: &Value, t: &str) -> Value {
    let mut v = overrides.clone();
    if let Some(o) = v.as_object_mut() {
        o.remove("reasoning_effort");
        if let Some(k) = o.get_mut("chat_template_kwargs").and_then(|k| k.as_object_mut()) {
            k.remove("enable_thinking");
            if k.is_empty() {
                o.remove("chat_template_kwargs");
            }
        }
    } else {
        v = Value::Object(Default::default());
    }
    let add = thinking::overrides(t);
    let o = v.as_object_mut().unwrap();
    for (k, val) in add.as_object().unwrap() {
        match (o.get_mut(k), val) {
            (Some(Value::Object(dst)), Value::Object(src)) => {
                for (a, b) in src {
                    dst.insert(a.clone(), b.clone());
                }
            }
            _ => {
                o.insert(k.clone(), val.clone());
            }
        }
    }
    v
}

/// The run configuration for a request, with the thinking state made explicit.
pub fn base_config(req: &TypedRequest, hardware: Option<HardwareSummary>) -> Result<RunConfig> {
    if req.run_type == "code-check" {
        req.spend.check()?;
        if runner::is_hosted(req.engine, &req.base_url) && !req.base_url.trim().to_ascii_lowercase().starts_with("https://") {
            return Err(Error::Invalid("a hosted model needs an https:// address, or its API key would travel unencrypted".into()));
        }
    }
    let suite_id = req.suite.clone().unwrap_or_else(|| "quick".into());
    let suite = match req.run_type.as_str() {
        "parallel-sweep" => suite::parallel_sweep(req.levels.as_deref().unwrap_or(&[1, 2, 4, 8])),
        _ => suite::suite(&suite_id).ok_or_else(|| Error::Invalid(format!("unknown suite {suite_id}")))?,
    };
    let (overrides, thinking) = match &req.profile {
        Some(p) => (p.request_overrides(), thinking_name(&p.thinking).to_string()),
        None => {
            let t = req.thinking.clone().unwrap_or_else(|| "off".into());
            if !matches!(t.as_str(), "off" | "on" | "default") {
                return Err(Error::Invalid(format!("thinking must be off, on or default, not {t}")));
            }
            (thinking::overrides(&t), t)
        }
    };
    Ok(RunConfig {
        base_url: req.base_url.clone(),
        model: req.model.clone(),
        api_key: req.api_key.clone().filter(|k| !k.is_empty()),
        suite,
        overrides,
        thinking,
        engine: req.engine,
        engine_version: req.engine_version.clone(),
        profile: req.profile.clone(),
        hardware,
        warmup: true,
    })
}

/// The config for one half of a thinking pair.
pub fn pair_half(base: &RunConfig, t: &str) -> RunConfig {
    let mut c = base.clone();
    c.thinking = t.into();
    c.overrides = with_thinking(&base.overrides, t);
    if let Some(p) = c.profile.as_mut() {
        p.thinking = if t == "on" { Thinking::On } else { Thinking::Off };
    }
    c
}

/// Run any run type. Returns every result it produced (two for a thinking pair).
pub async fn run_typed(
    req: TypedRequest,
    hardware: Option<HardwareSummary>,
    cancel: Arc<AtomicBool>,
    on_progress: Arc<dyn Fn(Progress) + Send + Sync>,
) -> Result<Vec<BenchResult>> {
    let cfg = base_config(&req, hardware)?;
    let opts = RunOptions { gpu_sampling: req.gpu_sampling.unwrap_or(true), run_type: Some(req.run_type.clone()), group: None, label: req.label.clone() };
    match req.run_type.as_str() {
        "suite" | "parallel-sweep" => Ok(vec![runner::run_with(cfg, opts, cancel, on_progress).await?]),
        "thinking-pair" => {
            let group = runner::new_result_id(&cfg.model, "pair");
            let mut out = Vec::new();
            for (i, t) in ["off", "on"].iter().enumerate() {
                if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                    break;
                }
                on_progress(Progress::Phase { index: i, total: 2, label: format!("thinking {t}") });
                let o = RunOptions { group: Some(group.clone()), ..opts.clone() };
                out.push(runner::run_with(pair_half(&cfg, t), o, cancel.clone(), on_progress.clone()).await?);
            }
            Ok(out)
        }
        "quality" => Ok(vec![quality::run(cfg, opts, cancel, on_progress).await?]),
        "tool-check" => Ok(vec![super::toolcheck::run(cfg, opts, cancel, on_progress).await?]),
        "code-check" => Ok(vec![super::codecheck::run(cfg, req.passes.unwrap_or(1), req.spend, opts, cancel, on_progress).await?]),
        "multi-agent" => {
            let mut ac = AgentConfig::default();
            if let Some(l) = req.levels.clone() {
                ac.levels = l;
            }
            if let Some(t) = req.agent_turns {
                ac.turns = t;
            }
            Ok(vec![agents::run(cfg, ac, opts, cancel, on_progress).await?])
        }
        other => Err(Error::Invalid(format!("unknown run type {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::testserver;
    use serde_json::json;

    fn req(run_type: &str) -> TypedRequest {
        TypedRequest {
            run_type: run_type.into(),
            base_url: "http://127.0.0.1:1".into(),
            model: "m".into(),
            api_key: None,
            engine: EngineKind::LmStudio,
            engine_version: None,
            profile: None,
            thinking: None,
            suite: None,
            levels: None,
            agent_turns: None,
            passes: None,
            spend: Default::default(),
            label: None,
            gpu_sampling: Some(false),
        }
    }

    #[test]
    fn thinking_is_explicit_and_off_by_default() {
        let c = base_config(&req("suite"), None).unwrap();
        assert_eq!(c.thinking, "off");
        assert_eq!(c.overrides, thinking::overrides("off"));
        let mut bad = req("suite");
        bad.thinking = Some("maybe".into());
        assert!(base_config(&bad, None).is_err());
        let mut s = req("suite");
        s.suite = Some("nope".into());
        assert!(base_config(&s, None).is_err());
        let sweep = base_config(&req("parallel-sweep"), None).unwrap();
        assert_eq!(sweep.suite.scenarios.iter().map(|s| s.concurrency).collect::<Vec<_>>(), [1, 2, 4, 8]);
    }

    #[test]
    fn a_hosted_code_check_needs_https_and_sound_prices() {
        let mut r = req("code-check");
        r.engine = EngineKind::OpenAiCompatible;
        r.base_url = "http://api.example.com".into();
        assert!(base_config(&r, None).unwrap_err().to_string().contains("https"));
        r.base_url = "https://api.example.com".into();
        assert!(base_config(&r, None).is_ok());
        r.spend.limit_usd = Some(1.0);
        assert!(base_config(&r, None).is_err(), "a limit needs prices");
    }

    #[test]
    fn switching_thinking_keeps_other_fields() {
        let base = json!({"reasoning_effort": "none", "chat_template_kwargs": {"enable_thinking": false, "x": 1}, "temperature": 0.2});
        assert_eq!(with_thinking(&base, "on"), json!({"chat_template_kwargs": {"x": 1, "enable_thinking": true}, "temperature": 0.2}));
        assert_eq!(with_thinking(&base, "default"), json!({"chat_template_kwargs": {"x": 1}, "temperature": 0.2}));
        assert_eq!(with_thinking(&json!({"temperature": 0.0}), "off"), json!({"temperature": 0.0, "reasoning_effort": "none", "chat_template_kwargs": {"enable_thinking": false}}));
        let mut r = req("thinking-pair");
        r.profile = Some(Profile::from_toml("name='p'\nengine='lmstudio'\nmodel='m'\ntemperature=0.3\n").unwrap());
        let c = base_config(&r, None).unwrap();
        let on = pair_half(&c, "on");
        assert_eq!(on.thinking, "on");
        assert_eq!(on.profile.as_ref().unwrap().thinking, Thinking::On);
        assert_eq!(on.overrides["temperature"], json!(0.3));
        assert_eq!(on.overrides["chat_template_kwargs"]["enable_thinking"], json!(true));
    }

    #[test]
    fn run_types_listed() {
        let ids: Vec<String> = run_types().into_iter().map(|t| t.id).collect();
        assert_eq!(ids, ["suite", "thinking-pair", "parallel-sweep", "quality", "multi-agent", "tool-check", "code-check"]);
    }

    #[tokio::test]
    async fn thinking_pair_produces_two_grouped_results() {
        // Honest engine: thinks only when asked.
        let url = testserver::serve(|body| {
            let r = if testserver::asks_off(body) { "" } else { "thinking it over" };
            (200, "text/event-stream", testserver::sse(r, &["Answer"], 12, 20))
        });
        let mut r = req("thinking-pair");
        r.base_url = url;
        r.suite = Some("quick".into());
        let out = run_typed(r, None, Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].group, out[1].group);
        assert!(out[0].group.is_some());
        assert_eq!((out[0].thinking.as_str(), out[1].thinking.as_str()), ("off", "on"));
        assert_eq!(out[0].thinking_observed.as_ref().unwrap().state, "off");
        assert_eq!(out[1].thinking_observed.as_ref().unwrap().state, "on");
        assert!(!out[0].thinking_forced && !out[1].thinking_forced);
        assert_eq!(out[0].run_type, "thinking-pair");
        // The pair is never an engine comparison.
        assert!(!crate::bench::report::compare(&out[0], &out[1]).comparable);
    }

    #[tokio::test]
    async fn unknown_run_type_is_an_error() {
        let e = run_typed(req("race"), None, Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap_err();
        assert!(e.to_string().contains("unknown run type"));
    }
}

//! Anvil's quality check: about 40 short questions with exactly checkable answers (arithmetic
//! word problems, Python output prediction, JSON extraction, format instructions), scored
//! automatically. It is a quick sanity check that lets a local model be set beside a frontier
//! model on the same footing, reported as accuracy next to time. It is Anvil's own check, not a
//! substitute for published benchmarks or indices.
//!
//! The questions live in `quality_questions.json` (written for Anvil); `scripts/verify-quality.py`
//! recomputes every arithmetic answer and runs every program to confirm the expected output.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::probes::{extract_json, validate};
use super::runner::{self, Progress, RunConfig, RunOptions};
use super::{thinking, BenchResult, Validity};
use crate::Result;

pub const QUALITY_VERSION: &str = "anvil-quality/1";
pub const DISCLAIMER: &str = "Anvil's own quick check: short questions with exact answers, scored automatically. Not a substitute for published benchmarks or indices.";
const QUESTIONS: &str = include_str!("quality_questions.json");
pub const SYSTEM: &str = "Answer exactly as asked. Follow the requested format strictly.";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Question {
    pub id: String,
    pub category: String,
    pub prompt: String,
    pub check: Value,
    /// A correct answer, used by the tests to confirm the scorer.
    pub reference: String,
}

#[derive(Deserialize)]
struct Bank {
    version: String,
    questions: Vec<Question>,
}

pub fn questions() -> Vec<Question> {
    let b: Bank = serde_json::from_str(QUESTIONS).expect("quality_questions.json is valid");
    debug_assert_eq!(b.version, QUALITY_VERSION);
    b.questions
}

fn numbers(text: &str) -> Vec<f64> {
    // U+2212 (the typographic minus) reads as '-'.
    let cleaned: String = text.chars().filter(|c| *c != ',').map(|c| if c == '\u{2212}' { '-' } else { c }).collect();
    let mut out = Vec::new();
    let mut cur = String::new();
    let flush = |cur: &mut String, out: &mut Vec<f64>| {
        let t = cur.trim_end_matches('.');
        if let Ok(v) = t.parse::<f64>() {
            if t.chars().any(|c| c.is_ascii_digit()) {
                out.push(v);
            }
        }
        cur.clear();
    };
    for c in cleaned.chars() {
        if c.is_ascii_digit() || c == '.' || (c == '-' && cur.is_empty()) {
            cur.push(c);
        } else {
            flush(&mut cur, &mut out);
        }
    }
    flush(&mut cur, &mut out);
    out
}

/// Remove one surrounding code fence or pair of backticks/quotes, then trim each line's end.
fn unwrap_answer(text: &str) -> String {
    let mut t = text.trim().to_string();
    if t.starts_with("```") {
        let inner = t.trim_start_matches('`');
        let inner = inner.split_once('\n').map(|(_, rest)| rest).unwrap_or(inner);
        t = inner.trim_end().trim_end_matches('`').to_string();
    } else if t.len() >= 2 && t.starts_with('`') && t.ends_with('`') {
        t = t[1..t.len() - 1].to_string();
    }
    t.trim().lines().map(str::trim_end).collect::<Vec<_>>().join("\n")
}

fn words(text: &str) -> Vec<&str> {
    text.split_whitespace().filter(|w| w.chars().any(|c| c.is_alphanumeric())).collect()
}

fn values_equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => (x.as_f64().unwrap_or(f64::NAN) - y.as_f64().unwrap_or(f64::NAN)).abs() < 1e-9,
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| values_equal(p, q)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| values_equal(v, w))),
        _ => a == b,
    }
}

/// Score one answer (thinking already removed). Returns Ok on a pass, Err(reason) otherwise.
pub fn score(check: &Value, answer: &str) -> std::result::Result<(), String> {
    let a = answer.trim();
    match check["kind"].as_str().unwrap_or("") {
        "number" => {
            let want = check["value"].as_f64().ok_or("bad check")?;
            let all = numbers(a);
            // The answer is the first number ("215 (14 x 36 = 504, ...)"), the last ("... so 215"),
            // or the one on a line that says it is the answer.
            let answer_line = a.lines().find(|l| l.trim_start().trim_start_matches(['*', '#', ' ']).to_ascii_lowercase().starts_with("answer")).map(numbers).unwrap_or_default();
            let hit = all.first().into_iter().chain(all.last()).chain(answer_line.first()).any(|got| (got - want).abs() < 1e-6);
            match all.last() {
                _ if hit => Ok(()),
                Some(got) => Err(format!("answered {got}, expected {want}")),
                None => Err("no number in the answer".into()),
            }
        }
        "exact" => {
            let want = check["value"].as_str().unwrap_or("");
            let got = unwrap_answer(a);
            if got == want { Ok(()) } else { Err(format!("answered {:?}, expected {:?}", got.chars().take(80).collect::<String>(), want)) }
        }
        "json" | "json_equals" => {
            let v = extract_json(a).ok_or("no JSON in the answer")?;
            if check["kind"] == "json_equals" {
                return if values_equal(&v, &check["value"]) { Ok(()) } else { Err(format!("got {v}")) };
            }
            let problems = validate(&v, &check["schema"]);
            if !problems.is_empty() {
                return Err(problems.join("; "));
            }
            for (k, want) in check["expect"].as_object().into_iter().flatten() {
                if !values_equal(&v[k], want) {
                    return Err(format!("{k}: got {}, expected {want}", v[k]));
                }
            }
            Ok(())
        }
        "format" => {
            let r = &check["rules"];
            let lines: Vec<&str> = a.lines().filter(|l| !l.trim().is_empty()).collect();
            if let Some(n) = r["lines"].as_u64() {
                if lines.len() as u64 != n {
                    return Err(format!("{} lines, expected {n}", lines.len()));
                }
            }
            if let Some(p) = r["line_prefix"].as_str() {
                if let Some(l) = lines.iter().find(|l| !l.starts_with(p)) {
                    return Err(format!("line {l:?} does not start with {p:?}"));
                }
            }
            let w = words(a);
            if let Some(n) = r["word_count"].as_u64() {
                if w.len() as u64 != n {
                    return Err(format!("{} words, expected {n}", w.len()));
                }
            }
            if let Some(n) = r["max_words"].as_u64() {
                if w.len() as u64 > n {
                    return Err(format!("{} words, at most {n}", w.len()));
                }
            }
            if let Some(n) = r["min_words"].as_u64() {
                if (w.len() as u64) < n {
                    return Err(format!("{} words, at least {n}", w.len()));
                }
            }
            if r["uppercase"] == Value::Bool(true) && a.chars().any(|c| c.is_lowercase()) {
                return Err("not all uppercase".into());
            }
            let lower = a.to_lowercase();
            for s in r["contains_all_ci"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
                if !lower.contains(&s.to_lowercase()) {
                    return Err(format!("does not mention {s:?}"));
                }
            }
            for s in r["not_contains_ci"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
                if lower.contains(&s.to_lowercase()) {
                    return Err(format!("contains {s:?}"));
                }
            }
            if let Some(s) = r["starts_with"].as_str() {
                if !a.starts_with(s) {
                    return Err(format!("does not start with {s:?}"));
                }
            }
            if let Some(s) = r["ends_with"].as_str() {
                if !a.trim_end_matches(['.', '!']).ends_with(s) {
                    return Err(format!("does not end with {s:?}"));
                }
            }
            if r["no_punctuation"] == Value::Bool(true) && a.chars().any(|c| ".,;:!?\"'()-".contains(c)) {
                return Err("contains punctuation".into());
            }
            Ok(())
        }
        k => Err(format!("unknown check kind {k}")),
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct QualityItem {
    pub id: String,
    pub category: String,
    pub passed: bool,
    /// Why it failed (or the request error).
    pub problem: Option<String>,
    pub latency_s: f64,
    pub output_tokens: Option<u64>,
    pub thinking_signals: Vec<String>,
    /// The first 200 characters of the answer, thinking removed.
    pub answer: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct CategoryScore {
    pub passed: u32,
    pub total: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct QualityReport {
    pub version: String,
    pub disclaimer: String,
    pub questions: u32,
    pub passed: u32,
    /// passed / questions (0..1).
    pub accuracy: f64,
    /// Wilson 95% interval around `accuracy`: one question of about 40 moves it 2.5 points.
    #[serde(default)]
    pub accuracy_low: f64,
    #[serde(default)]
    pub accuracy_high: f64,
    /// passed / questions that got an answer (requests that failed left out).
    #[serde(default)]
    pub answered_accuracy: f64,
    pub by_category: BTreeMap<String, CategoryScore>,
    /// Wall time for all questions, one at a time.
    pub total_s: f64,
    pub mean_latency_s: f64,
    pub output_tokens: u64,
    /// Output tokens over total time (thinking tokens included).
    pub output_tps: f64,
    pub errors: u32,
    pub items: Vec<QualityItem>,
}

pub fn summarize(items: Vec<QualityItem>, total_s: f64) -> QualityReport {
    let mut by: BTreeMap<String, CategoryScore> = BTreeMap::new();
    for i in &items {
        let c = by.entry(i.category.clone()).or_default();
        c.total += 1;
        c.passed += i.passed as u32;
    }
    let n = items.len() as u32;
    let passed = items.iter().filter(|i| i.passed).count() as u32;
    let output_tokens = items.iter().filter_map(|i| i.output_tokens).sum();
    let errors = items.iter().filter(|i| i.problem.as_deref().is_some_and(|p| p.starts_with("request failed"))).count() as u32;
    let (accuracy_low, accuracy_high) = wilson(passed, n);
    let answered = n - errors;
    QualityReport {
        accuracy_low,
        accuracy_high,
        answered_accuracy: if answered > 0 { passed as f64 / answered as f64 } else { 0.0 },
        version: QUALITY_VERSION.into(),
        disclaimer: DISCLAIMER.into(),
        questions: n,
        passed,
        accuracy: if n > 0 { passed as f64 / n as f64 } else { 0.0 },
        by_category: by,
        total_s,
        mean_latency_s: if n > 0 { items.iter().map(|i| i.latency_s).sum::<f64>() / n as f64 } else { 0.0 },
        output_tokens,
        output_tps: if total_s > 0.0 { output_tokens as f64 / total_s } else { 0.0 },
        errors,
        items,
    }
}

/// Wilson score interval at 95% for `passed` of `n` (0..1 each); (0, 0) when n is 0.
pub fn wilson(passed: u32, n: u32) -> (f64, f64) {
    if n == 0 {
        return (0.0, 0.0);
    }
    let (z, n, p) = (1.96f64, n as f64, passed as f64 / n as f64);
    let denom = 1.0 + z * z / n;
    let centre = (p + z * z / (2.0 * n)) / denom;
    let half = z * ((p * (1.0 - p) / n) + z * z / (4.0 * n * n)).sqrt() / denom;
    ((centre - half).max(0.0), (centre + half).min(1.0))
}

/// Sampler fields a profile may set; quality runs drop them so every answer is the greedy one.
const SAMPLERS: &[&str] = &["temperature", "top_k", "top_p", "min_p", "typical_p", "repeat_penalty", "presence_penalty", "frequency_penalty", "seed"];

/// Output cap: thinking needs room to finish before it answers.
pub fn max_tokens_for(thinking: &str) -> u32 {
    if thinking == "off" { 1024 } else { 8192 }
}

/// Ask every question once, in order, and score the answers. `cfg.suite` is ignored.
pub async fn run(cfg: RunConfig, opts: RunOptions, cancel: Arc<AtomicBool>, on_progress: Arc<dyn Fn(Progress) + Send + Sync>) -> Result<BenchResult> {
    let client = runner::http_client()?;
    let mut target = cfg.target();
    // Accuracy is read at temperature 0: a profile's samplers would make it differ run to run.
    if let Some(o) = target.overrides.as_object_mut() {
        for k in SAMPLERS {
            o.remove(*k);
        }
    }
    let qs = questions();
    let total = qs.len() as u32;
    let sampler = runner::start_gpu(opts.gpu_sampling, &on_progress);
    if cfg.warmup {
        on_progress(Progress::Warmup);
        // Not fatal: a failing warm-up shows again as failed questions, with their errors.
        let _ = runner::warm_up(&client, &cfg).await;
    }
    let started = std::time::Instant::now();
    let mut items = Vec::new();
    let max_tokens = max_tokens_for(&cfg.thinking);
    for (i, q) in qs.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let messages = json!([{"role": "system", "content": SYSTEM}, {"role": "user", "content": q.prompt}]);
        let item = match runner::chat_once(&client, &target, &messages, max_tokens, &json!({})).await {
            Ok(r) => {
                let verdict = score(&q.check, &r.answer);
                let capped = r.finish_reason.as_deref() == Some("length");
                QualityItem {
                    id: q.id.clone(),
                    category: q.category.clone(),
                    passed: verdict.is_ok(),
                    problem: verdict.err().map(|p| if capped { format!("{p} (hit the output cap)") } else { p }),
                    latency_s: r.latency_s,
                    output_tokens: r.usage.as_ref().map(|u| u.completion_tokens),
                    thinking_signals: r.thinking_signals(),
                    answer: r.answer.chars().take(200).collect(),
                }
            }
            Err(e) => QualityItem {
                id: q.id.clone(),
                category: q.category.clone(),
                passed: false,
                problem: Some(format!("request failed: {e}")),
                ..Default::default()
            },
        };
        on_progress(Progress::Quality {
            done: i as u32 + 1,
            total,
            id: q.id.clone(),
            passed: item.passed,
            error: item.problem.clone().filter(|p| p.starts_with("request failed")),
        });
        items.push(item);
    }
    let report = summarize(items, started.elapsed().as_secs_f64());
    let gpu = runner::finish_gpu(sampler);
    on_progress(Progress::Finished);
    let mut r = runner::result_shell(&cfg, &RunOptions { run_type: Some("quality".into()), ..opts });
    r.engine_state = runner::engine_snapshot(&client, &cfg).await;
    r.suite = QUALITY_VERSION.into();
    r.validity_notes.push(DISCLAIMER.into());
    if report.errors > 0 {
        r.validity_notes.push(format!(
            "{} of {} questions failed as requests; accuracy over the answered ones is {:.0}%",
            report.errors,
            report.questions,
            report.answered_accuracy * 100.0
        ));
        // More than one in ten failing is a broken run, not a low score.
        r.validity = if report.errors as f64 > 0.1 * report.questions as f64 { Validity::Invalid } else { Validity::Noisy };
    }
    if cancel.load(Ordering::Relaxed) {
        r.validity = Validity::Invalid;
        r.validity_notes.push("the run was cancelled before it finished".into());
    }
    if let Some(g) = &gpu {
        r.validity_notes.extend(g.notes.iter().cloned());
    }
    r.gpu = gpu;
    let obs = thinking::observe(report.items.iter().filter(|i| i.output_tokens.is_some() || !i.answer.is_empty()).map(|i| (i.thinking_signals.as_slice(), 0, 0)));
    r.quality = Some(report);
    r.set_observed(obs);
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::testserver;

    #[test]
    fn bank_is_well_formed() {
        let qs = questions();
        assert!((38..=45).contains(&qs.len()), "{}", qs.len());
        let mut ids: Vec<_> = qs.iter().map(|q| q.id.clone()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), qs.len());
        for cat in ["arithmetic", "code", "json", "format"] {
            assert!(qs.iter().filter(|q| q.category == cat).count() >= 8, "{cat}");
        }
    }

    #[test]
    fn accuracy_comes_with_its_interval() {
        let (lo, hi) = wilson(33, 41);
        assert!((lo - 0.66).abs() < 0.01 && (hi - 0.90).abs() < 0.01, "{lo} {hi}");
        assert_eq!(wilson(0, 0), (0.0, 0.0));
        let (lo, hi) = wilson(41, 41);
        assert!(lo > 0.9 && hi == 1.0);
    }

    #[test]
    fn every_reference_answer_passes() {
        for q in questions() {
            assert_eq!(score(&q.check, &q.reference), Ok(()), "{}", q.id);
        }
    }

    #[test]
    fn wrong_answers_fail() {
        for q in questions() {
            assert!(score(&q.check, "I am not sure.").is_err(), "{} accepted a non-answer", q.id);
        }
    }

    #[test]
    fn tolerant_where_it_should_be() {
        let num = json!({"kind": "number", "value": 1375});
        assert!(score(&num, "You need 1,375 grams.").is_ok());
        assert!(score(&num, "**1375**").is_ok());
        assert!(score(&json!({"kind": "number", "value": 22.1}), "22.10 litres.").is_ok());
        assert!(score(&json!({"kind": "number", "value": -3}), "-3").is_ok());
        assert!(score(&json!({"kind": "number", "value": -3}), "\u{2212}3").is_ok(), "typographic minus");
        assert!(score(&json!({"kind": "number", "value": 215}), "215 (14 x 36 = 504, 504 - 289)").is_ok(), "answer first, working after");
        assert!(score(&json!({"kind": "number", "value": 215}), "Working: 14 x 36 = 504\nAnswer: 215 apples, since 504 - 289").is_ok());
        assert!(score(&json!({"kind": "number", "value": 215}), "14 x 36 = 504, 504 - 280 = 224").is_err());
        let exact = json!({"kind": "exact", "value": "[5, 6, 9]"});
        assert!(score(&exact, "```\n[5, 6, 9]\n```").is_ok());
        assert!(score(&exact, "`[5, 6, 9]`").is_ok());
        assert!(score(&exact, "[5,6,9]").is_err());
        let j = &questions().into_iter().find(|q| q.id == "json-04").unwrap().check;
        assert!(score(j, "```json\n{\"max_day\": \"Tuesday\", \"min_day\": \"Wednesday\", \"mean\": 14.7}\n```").is_ok());
        assert!(score(j, "{\"max_day\": \"Tuesday\", \"min_day\": \"Wednesday\", \"mean\": 14.67}").unwrap_err().contains("mean"));
        assert!(score(j, "{\"max_day\": \"Tuesday\", \"min_day\": \"Wednesday\", \"mean\": 14.7, \"x\": 1}").is_err());
    }

    #[test]
    fn format_rules() {
        let qs = questions();
        let get = |id: &str| qs.iter().find(|q| q.id == id).unwrap().check.clone();
        assert!(score(&get("format-01"), "- Red\n- Green\n- Blue").is_ok());
        assert!(score(&get("format-01"), "* red\n* green\n* blue").is_err());
        assert!(score(&get("format-03"), "HOT LOUD BRIGHT SMOKY OLD").is_ok());
        assert!(score(&get("format-03"), "Hot loud bright smoky old").is_err());
        assert!(score(&get("format-04"), "The rain falls on all hills today.").is_err());
        assert!(score(&get("format-06"), "Mercury. DONE.").is_ok());
        assert!(score(&get("format-07"), "Steel bends\nIt cools\nIt holds, firm").is_err());
        assert!(score(&get("format-10"), "A whetstone is used to sharpen blades.").is_ok());
        assert!(score(&get("format-10"), "It sharpens blades.").is_err());
    }

    #[test]
    fn summary_counts() {
        let it = |cat: &str, ok: bool, t: f64| QualityItem { category: cat.into(), passed: ok, latency_s: t, output_tokens: Some(10), ..Default::default() };
        let r = summarize(vec![it("code", true, 1.0), it("code", false, 3.0), it("json", true, 2.0)], 6.0);
        assert_eq!((r.questions, r.passed), (3, 2));
        assert!((r.accuracy - 2.0 / 3.0).abs() < 1e-9);
        assert_eq!(r.by_category["code"], CategoryScore { passed: 1, total: 2 });
        assert!((r.mean_latency_s - 2.0).abs() < 1e-9);
        assert!((r.output_tps - 5.0).abs() < 1e-9);
        assert!(r.disclaimer.contains("Not a substitute"));
    }

    #[tokio::test]
    async fn a_mock_model_that_knows_the_answers() {
        // Answers each question with its reference, wrapped in thinking when thinking is on.
        let bank = questions();
        let url = testserver::serve(move |body| {
            let prompt = body["messages"][1]["content"].as_str().unwrap_or("");
            let q = bank.iter().find(|q| q.prompt == prompt).unwrap();
            let content = if testserver::asks_off(body) { q.reference.clone() } else { format!("<think>working</think>{}", q.reference) };
            (200, "application/json", testserver::reply(&content, None, 12))
        });
        let mut cfg = crate::bench::runner::tests::cfg(&url, "off", crate::bench::suite::suite("quick").unwrap());
        let r = run(cfg.clone(), RunOptions::default(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        let q = r.quality.as_ref().unwrap();
        assert_eq!(q.passed, q.questions);
        assert_eq!(r.run_type, "quality");
        assert_eq!(r.thinking_observed.as_ref().unwrap().state, "off");
        assert!(r.validity_notes[0].contains("Not a substitute"));

        cfg.thinking = "on".into();
        cfg.overrides = thinking::overrides("on");
        let r = run(cfg, RunOptions::default(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert_eq!(r.quality.as_ref().unwrap().accuracy, 1.0, "thinking is removed before scoring");
        assert_eq!(r.thinking_observed.as_ref().unwrap().state, "on");
    }
}

//! Review a guided Quick run. The template is never a fifth measurement.
//! Both pairs compare B to A, even when B ran first.
use super::{
    BenchResult, Validity,
    repeat::{self, Trend},
    report,
};
use crate::engines::EngineKind;
use serde::{Deserialize, Serialize};
use std::fmt::Write;

/// Only aggregate observations from immediately before a run. Never accept free-form
/// notes, program names or a user-supplied metric for the report.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Run {
    pub id: String,
    pub wait_s: u32,
    pub battery: Option<bool>,
    pub low_power: Option<bool>,
    pub gpu_pct: Option<u8>,
    pub cpu_cores: Option<f64>,
    pub high_impact: Option<u32>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Order,
    Setup,
    Thinking,
    Workload,
    Conditions,
    Timing,
    Disagreement,
}

#[derive(Debug, Serialize)]
pub struct Review {
    pub trend: Trend,
    pub pairs: [Trend; 2],
    pub reasons: Vec<Reason>,
    pub markdown: String,
}

// Version strings come from an external server. Only conventional llama.cpp identifiers
// are safe for the Markdown table. A custom build can still be reviewed locally.
fn public_build(r: &BenchResult) -> &str {
    let build = r.engine_version.as_deref().unwrap_or_default();
    let Some(rest) = build.strip_prefix('b') else {
        return "withheld";
    };
    let (num, hash) = rest.split_once('-').unwrap_or((rest, ""));
    if !num.is_empty()
        && num.len() <= 10
        && num.bytes().all(|x| x.is_ascii_digit())
        && hash.len() <= 40
        && hash.bytes().all(|x| x.is_ascii_hexdigit())
    {
        build
    } else {
        "withheld"
    }
}

fn valid_build(r: &BenchResult) -> bool {
    r.engine_version
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty() && !s.eq_ignore_ascii_case("unknown"))
}

fn comparable_setup(a: &BenchResult, r: &BenchResult) -> bool {
    let (Some(x), Some(y)) = (&a.engine_state, &r.engine_state) else {
        return false;
    };
    a.model == r.model
        && a.profile == r.profile
        && a.anvil_version == r.anvil_version
        && a.hardware == r.hardware
        && !r.settings_not_verified
        && r.settings_mismatch.is_empty()
        && x.reported_context() == y.reported_context()
        && y.reported_context().is_some_and(|n| n > 0)
        && x.reported_parallel() == y.reported_parallel()
        && y.reported_parallel().is_some_and(|n| n > 0)
        && x.quant == y.quant
        && x.reported_kv_type() == y.reported_kv_type()
        && x.flash_attention == y.flash_attention
}

fn metric(r: &BenchResult) -> Option<&super::metrics::Stats> {
    r.scenarios
        .iter()
        .find(|s| s.id == "prefill-4k")
        .map(|s| &s.ttft_s)
}

fn pair(a: &BenchResult, b: &BenchResult) -> Trend {
    report::compare_pair(a, b, true)
        .repeat
        .and_then(|review| {
            review
                .measures
                .into_iter()
                .find(|m| m.metric == "4K prompt · first token")
        })
        .map_or(Trend::Review, |m| m.trend)
}

pub fn review(
    template: &BenchResult,
    results: [&BenchResult; 4],
    runs: &[Run; 4],
    pause: u32,
) -> Review {
    let [a, b, b2, a2] = results;
    let mut reasons = Vec::new();
    let stamps = results.map(|r| chrono::DateTime::parse_from_rfc3339(&r.created_at).ok());
    if results.iter().enumerate().any(|(i, r)| {
        r.id != runs[i].id
            || r.id == template.id
            || r.repeat_of.as_deref() != Some(&template.id)
            || results[..i].iter().any(|p| p.id == r.id)
            || stamps[i].is_none()
            || (i > 0 && stamps[i - 1] >= stamps[i])
            || !valid_build(r)
    }) || a.engine_version != a2.engine_version
        || b.engine_version != b2.engine_version
        || a.engine_version == b.engine_version
    {
        reasons.push(Reason::Order);
    }
    if results.iter().any(|r| {
        !comparable_setup(a, r) || template.model != r.model || template.profile != r.profile
    }) {
        reasons.push(Reason::Setup);
    }
    if results.iter().any(|r| {
        !matches!(r.thinking.as_str(), "on" | "off")
            || r.thinking != template.thinking
            || r.thinking_forced
            || !r
                .thinking_observed
                .as_ref()
                .is_some_and(|o| o.state == r.thinking && o.requests > 0)
    }) {
        reasons.push(Reason::Thinking);
    }
    if results.iter().chain([&template]).any(|r| {
        r.engine != EngineKind::LlamaCpp
            || r.suite != "quick"
            || r.run_type != "suite"
            || repeat::recipe(r).is_err()
    }) || results.iter().any(|r| {
        r.validity != Validity::Valid
            || !metric(r).is_some_and(|m| {
                m.n == 5 && m.median > 0. && m.median.is_finite() && m.cv.is_finite() && m.cv >= 0.
            })
    }) {
        reasons.push(Reason::Workload);
    }
    if !(1..=600).contains(&pause)
        || runs[1..].iter().any(|s| s.wait_s < pause)
        || runs.iter().any(|s| {
            s.battery != runs[0].battery
                || s.low_power != runs[0].low_power
                || s.gpu_pct.is_some_and(|v| v > 100)
                || s.high_impact.is_some_and(|n| n > 0)
                || s.cpu_cores.is_some_and(|n| !n.is_finite() || n < 0.)
        })
    {
        reasons.push(Reason::Conditions);
    }
    let mut pairs = [Trend::Review; 2];
    let mut trend = Trend::Review;
    if reasons.is_empty() {
        pairs = [pair(a, b), pair(a2, b2)];
        use Trend::*;
        trend = match pairs {
            [Review, _] | [_, Review] => {
                reasons.push(Reason::Timing);
                Review
            }
            [Improved, Improved] => Improved,
            [Regressed, Regressed] => Regressed,
            [WithinNoise | Unchanged, WithinNoise | Unchanged] => WithinNoise,
            _ => {
                reasons.push(Reason::Disagreement);
                Review
            }
        };
    }
    let mut out = Review {
        trend,
        pairs,
        reasons,
        markdown: String::new(),
    };
    out.markdown = markdown(&out, results, runs, pause);
    out
}

fn markdown(review: &Review, results: [&BenchResult; 4], runs: &[Run; 4], pause: u32) -> String {
    let mut text = format!(
        "# Anvil {} | llama.cpp Quick verification\n\n4K time to first token, B relative to A. Lower is better. Minimum pause {pause} s.\n\n",
        env!("CARGO_PKG_VERSION")
    );
    let label = |t: Trend| {
        if t == Trend::Review {
            "Inconclusive"
        } else {
            t.label()
        }
    };
    let _ = writeln!(
        text,
        "**{}**. A then B gave {}. B then A gave {}.\n",
        label(review.trend),
        label(review.pairs[0]),
        label(review.pairs[1])
    );
    for reason in &review.reasons {
        let _ = writeln!(
            text,
            "- {}",
            match reason {
                Reason::Order => "Missing, repeated or out-of-order builds or runs.",
                Reason::Setup => "Setup changed or context or slots could not be verified.",
                Reason::Thinking => "Thinking changed or was not confirmed.",
                Reason::Workload => "A run was incomplete, invalid or noisy.",
                Reason::Conditions => "Pause, power or background activity needs review.",
                Reason::Timing => "A timing comparison failed its validity checks.",
                Reason::Disagreement => "The effect did not repeat in both orders.",
            }
        );
    }
    text.push_str("\n| Run | Build | Context | Slots | Thinking requested/observed | n | Median ms | CV % | Validity |\n|---|---|---|---|---|---|---|---|---|\n");
    let mut conditions = String::from(
        "\n| Run | Pause s | Power | Saver | GPU % | CPU cores | Heavy tasks |\n|---|---|---|---|---|---|---|\n",
    );
    for ((name, r), s) in ["A1", "B1", "B2", "A2"].into_iter().zip(results).zip(runs) {
        let state = r.engine_state.as_ref();
        let show = |v: Option<u64>| v.map_or_else(|| "?".to_owned(), |n| n.to_string());
        let flag = |v: Option<bool>, yes, no| match v {
            Some(true) => yes,
            Some(false) => no,
            None => "?",
        };
        let thinking = |v: &str| match v {
            "on" => "on",
            "off" => "off",
            _ => "?",
        };
        let numbers = metric(r).filter(|m| m.n > 0 && m.median > 0.).map_or_else(
            || "? | ? | ?".into(),
            |m| format!("{} | {:.1} | {:.2}", m.n, m.median * 1000., m.cv * 100.),
        );
        let _ = writeln!(
            text,
            "| {name} | {} | {} | {} | {}/{} | {numbers} | {:?} |",
            public_build(r),
            show(state.and_then(|e| e.reported_context())),
            show(state.and_then(|e| e.reported_parallel()).map(u64::from)),
            thinking(&r.thinking),
            thinking(r.thinking_observed.as_ref().map_or("", |o| &o.state)),
            r.validity,
        );
        let _ = writeln!(
            conditions,
            "| {name} | {} | {} | {} | {} | {} | {} |",
            s.wait_s,
            flag(s.battery, "battery", "AC"),
            flag(s.low_power, "on", "off"),
            show(s.gpu_pct.map(u64::from)),
            s.cpu_cores
                .map_or_else(|| "?".into(), |n| format!("{n:.2}")),
            show(s.high_impact.map(u64::from))
        );
    }
    text.push_str(&conditions);
    text.push_str("\n? means unavailable. Load and power are pre-run samples. Noise threshold per pair is twice the larger coefficient of variation. This covers only the 4K wait. To reproduce, keep the same model file, backend, offload, cache and sampler. Run Quick in both orders on one machine.\n");
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::{metrics::summarize, snapshot::EngineSnapshot, thinking::ThinkingObserved};

    fn results() -> [BenchResult; 4] {
        std::array::from_fn(|i| {
            let seconds = [1., 1.2, 1.3, 1.1][i];
            BenchResult {
                engine: EngineKind::LlamaCpp,
                engine_version: Some(["b13368-abc", "b13865", "b13865", "b13368-abc"][i].into()),
                id: format!("private-{i}"),
                repeat_of: Some("template".into()),
                created_at: format!("2027-01-01T00:0{i}:00Z"),
                model: "private-weights".into(),
                suite: "quick".into(),
                endpoint: "loopback:5485".into(),
                label: Some("private-note".into()),
                engine_state: Some(EngineSnapshot {
                    source: "llamacpp-props".into(),
                    context: Some(8192),
                    parallel: Some(1),
                    ..Default::default()
                }),
                thinking_observed: Some(ThinkingObserved {
                    state: "off".into(),
                    requests: 10,
                    ..Default::default()
                }),
                scenarios: crate::bench::suite::suite("quick")
                    .unwrap()
                    .scenarios
                    .into_iter()
                    .map(|s| super::super::ScenarioResult {
                        id: s.id,
                        concurrency: s.concurrency,
                        max_tokens: s.max_tokens,
                        prompt_tokens_target: s.prompt_tokens,
                        warmed: s.prompt_tokens >= super::super::runner::WARM_EACH_FROM,
                        requests: vec![Default::default(); 5],
                        ttft_s: summarize(&[seconds; 5]),
                        prefill_tps: summarize(&[100.; 5]),
                        decode_tps: summarize(&[10.; 5]),
                        ..Default::default()
                    })
                    .collect(),
                ..Default::default()
            }
        })
    }

    fn check(r: &[BenchResult; 4], change: impl FnOnce(&mut [Run; 4])) -> Review {
        let mut runs = std::array::from_fn(|i| Run {
            id: r[i].id.clone(),
            wait_s: 180,
            ..Default::default()
        });
        change(&mut runs);
        let mut template = r[0].clone();
        template.id = "template".into();
        review(&template, r.each_ref(), &runs, 180)
    }

    #[test]
    fn reverses_the_second_pair_and_does_not_rank_disagreement() {
        let mut r = results();
        let x = check(&r, |_| {});
        assert_eq!(x.trend, Trend::Regressed, "{x:?}");
        assert_eq!(x.pairs, [Trend::Regressed; 2]);
        r[2].scenarios[1].ttft_s = summarize(&[0.8; 5]);
        assert_eq!(check(&r, |_| {}).reasons, [Reason::Disagreement]);
        r[1].scenarios[1].ttft_s = summarize(&[0.8; 5]);
        assert_eq!(check(&r, |_| {}).trend, Trend::Improved);
        for item in &mut r {
            item.scenarios[1].ttft_s = summarize(&[0.9, 0.99, 1., 1.03, 1.15]);
        }
        r[1].scenarios[1].ttft_s.median = 1.02;
        assert_eq!(check(&r, |_| {}).trend, Trend::WithinNoise);
    }

    #[test]
    fn refuses_bad_order_mismatches_and_missing_evidence() {
        let mutations: [fn(&mut BenchResult); 12] = [
            |r| r.id = "private-1".into(),
            |r| r.repeat_of = None,
            |r| r.engine_version = None,
            |r| r.source = Some("llmbench".into()),
            |r| r.engine_state.as_mut().unwrap().parallel = Some(2),
            |r| r.engine_state.as_mut().unwrap().context = None,
            |r| r.thinking = "on".into(),
            |r| r.thinking_observed.as_mut().unwrap().state = "on".into(),
            |r| r.thinking_observed = None,
            |r| r.scenarios[1].ttft_s.n = 2,
            |r| r.validity = Validity::Noisy,
            |r| r.scenarios[1].ended_early = 1,
        ];
        for (i, mutate) in mutations.iter().enumerate() {
            let mut r = results();
            mutate(&mut r[2]);
            assert_eq!(check(&r, |_| {}).trend, Trend::Review, "mutation {i}");
        }
        assert_eq!(
            check(&results(), |s| s[2].wait_s = 179).reasons,
            [Reason::Conditions]
        );
        assert_eq!(
            check(&results(), |s| s[2].battery = Some(true)).reasons,
            [Reason::Conditions]
        );
        assert_eq!(
            check(&results(), |s| s[1].high_impact = Some(1)).reasons,
            [Reason::Conditions]
        );
    }

    #[test]
    fn report_identifies_the_noisy_step_without_disclosing_its_warnings() {
        let mut r = results();
        r[0].validity = Validity::Noisy;
        let out = check(&r, |_| {});
        assert_eq!(out.trend, Trend::Review);
        assert!(out.markdown.lines().any(|line| line.starts_with("| A1 |") && line.ends_with("| Noisy |")));
        assert!(out.markdown.lines().any(|line| line.starts_with("| B1 |") && line.ends_with("| Valid |")));
    }

    #[test]
    fn exports_only_allowlisted_data_even_for_untrusted_build_names() {
        let mut r = results();
        for i in [1, 2] {
            r[i].engine_version = Some("b111|private\nlocalhost".into());
        }
        let s = check(&r, |_| {}).markdown;
        for unsafe_text in ["private", "localhost", "loopback", "5485", "template"] {
            assert!(!s.contains(unsafe_text));
        }
        for expected in [
            "b13368-abc",
            "withheld",
            "B2",
            "off/off",
            "1200.0",
            "8192",
            "Regressed",
        ] {
            assert!(s.contains(expected));
        }
    }
}

//! Approximate time to read and generate tokens at the simulator's reference rates.
//! All requests are sequential. No engine access, stored prompts or fixed overheads.
//! Rates are brackets, not confidence intervals. Compute both ends independently.
use crate::{Error, Result};
use serde::{Deserialize, Serialize};

/// Low and high rates, or shortest and longest durations, in that order.
pub type Band = [f64; 2];
pub const CONTEXT: u32 = 8192;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Rates {
    pub prefill: Band,
    pub decode: Band,
}

/// One shared workload and a batch of anonymized rate pairs. Includes no machine
/// identifiers. The caller keeps the labels and provenance in input order.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Workload {
    pub prefix: u32,
    /// New input per request, excluding the identical prefix.
    pub prompt: u32,
    pub answer: u32,
    /// Hidden output per request, excluded from subsequent prompt history.
    pub thinking: u32,
    pub turns: u32,
    /// A conversation replays previous visible messages. Independent jobs start fresh.
    pub conversation: bool,
    pub deadline_s: f64,
    pub rates: Vec<Rates>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Deadline {
    Within,
    Uncertain,
    Over,
}

#[derive(Debug, Serialize)]
pub struct Projection {
    pub read_s: Band,
    pub thinking_s: Band,
    pub write_s: Band,
    pub first_s: Band,
    pub last_s: Band,
    pub total_s: Band,
    /// Ideal reuse of every unchanged prefix. The first turn still reads the whole prompt.
    pub reused_s: Band,
    pub saved_s: Band,
    /// Number of visible tokens available on the first request, slow rates first.
    pub reply_budget: [u32; 2],
    /// One-stage speed targets for the first request, keeping the other stage
    /// at its slower reference rate. None when that stage uses the entire target.
    pub required_prefill: Option<f64>,
    pub required_decode: Option<f64>,
    pub deadline: Deadline,
}

#[derive(Debug, Serialize)]
pub struct Plan {
    pub required_context: u32,
    pub fitting_turns: u32,
    pub last_prompt: u32,
    pub read_tokens: u64,
    pub reusable_tokens: u64,
    pub generated_tokens: u64,
    /// No timings when the request exceeds the simulator's assumed context.
    pub projections: Vec<Projection>,
}

fn valid([low, high]: Band) -> bool {
    (0.001..=1e9).contains(&low) && (low..=1e9).contains(&high)
}

fn meets(time: f64, target: f64) -> bool {
    // Avoid a false miss for e.g. 0.1 + 0.2 seconds against 0.3.
    time <= target + 1e-12 * target
}

fn project(w: &Workload, rates: Rates, plan: &Plan) -> Projection {
    let first_prompt = w.prefix + w.prompt;
    let generated = w.thinking + w.answer;
    let time = |input: u64, output: u64| -> Band {
        let at = |i: usize| input as f64 / rates.prefill[i] + output as f64 / rates.decode[i];
        [at(1), at(0)]
    };
    let first_s = time(first_prompt.into(), generated.into());
    let budget = |i: usize| {
        // Binary search in whole tokens keeps rounding consistent with the verdict.
        let mut low = 0;
        let mut high = CONTEXT - first_prompt - w.thinking;
        while low < high {
            let trial = low + (high - low).div_ceil(2);
            let seconds = first_prompt as f64 / rates.prefill[i] + (trial + w.thinking) as f64 / rates.decode[i];
            if meets(seconds, w.deadline_s) {
                low = trial;
            } else {
                high = trial - 1;
            }
        }
        low
    };
    let needed = |tokens: u32, fixed_s: f64| {
        let left = w.deadline_s - fixed_s;
        (left > w.deadline_s * 1e-12).then(|| f64::from(tokens) / left)
    };
    Projection {
        required_prefill: needed(first_prompt, f64::from(generated) / rates.decode[0]),
        required_decode: needed(generated, f64::from(first_prompt) / rates.prefill[0]),
        read_s: time(first_prompt.into(), 0),
        thinking_s: time(0, w.thinking.into()),
        write_s: time(0, w.answer.into()),
        first_s,
        last_s: time(plan.last_prompt.into(), generated.into()),
        total_s: time(plan.read_tokens, plan.generated_tokens),
        reused_s: time(plan.read_tokens - plan.reusable_tokens, plan.generated_tokens),
        saved_s: time(plan.reusable_tokens, 0),
        reply_budget: [budget(0), budget(1)],
        deadline: if meets(first_s[1], w.deadline_s) {
            Deadline::Within
        } else if meets(first_s[0], w.deadline_s) {
            Deadline::Uncertain
        } else {
            Deadline::Over
        },
    }
}

/// Evaluate one session using constant reference rates. This ignores loading, queueing,
/// network overhead and any slowdown as context grows. Never extrapolate past 8K.
pub fn plan(w: &Workload) -> Result<Plan> {
    if w.prefix > CONTEXT || !(1..=CONTEXT).contains(&w.prompt) || !(1..=CONTEXT).contains(&w.answer) || w.thinking > CONTEXT {
        return Err(Error::Invalid("Use 1 to 8192 tokens for each prompt and reply. Prefix and thinking can also be zero.".into()));
    }
    if !(1..=10_000).contains(&w.turns) || !(0.01..=86_400.).contains(&w.deadline_s) {
        return Err(Error::Invalid("Use 1 to 10,000 requests and a target between 0.01 and 86,400 seconds.".into()));
    }
    if !(1..=512).contains(&w.rates.len()) || w.rates.iter().any(|r| !valid(r.prefill) || !valid(r.decode)) {
        return Err(Error::Invalid("Choose up to 512 setups with positive, ordered prefill and decode rates.".into()));
    }
    let stride = if w.conversation { w.prompt + w.answer } else { 0 };
    let first = w.prefix + w.prompt;
    let last_prompt = first + (w.turns - 1) * stride;
    let required_context = last_prompt + w.answer + w.thinking;
    let fitting_turns = if required_context <= CONTEXT {
        w.turns
    } else if stride == 0 {
        0
    } else {
        CONTEXT.saturating_sub(w.prefix + w.thinking) / stride
    };

    // Sum the arithmetic progression of prompts. With perfect cache reuse,
    // the prefix is read once and only the new input is read on each later turn.
    let n = u64::from(w.turns);
    let read_tokens = n * u64::from(first + last_prompt) / 2;
    let mut result = Plan {
        required_context,
        fitting_turns,
        last_prompt,
        read_tokens,
        reusable_tokens: read_tokens - u64::from(w.prefix) - n * u64::from(w.prompt),
        generated_tokens: n * u64::from(w.answer + w.thinking),
        projections: Vec::new(),
    };
    if fitting_turns == w.turns {
        result.projections = w.rates.iter().map(|&r| project(w, r, &result)).collect();
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn example() -> Workload {
        Workload {
            prefix: 300,
            prompt: 100,
            answer: 40,
            thinking: 10,
            turns: 3,
            conversation: false,
            deadline_s: 8.,
            rates: vec![Rates { prefill: [100., 200.], decode: [10., 20.] }],
        }
    }

    #[test]
    fn first_turn_separates_prompt_hidden_and_visible_work_and_inverts_rates() {
        let p = plan(&example()).unwrap();
        let r = &p.projections[0];
        assert_eq!(r.read_s, [2., 4.]);
        assert_eq!(r.thinking_s, [0.5, 1.]);
        assert_eq!(r.write_s, [2., 4.]);
        assert_eq!(r.first_s, [4.5, 9.]);
        assert_eq!(r.deadline, Deadline::Uncertain);
        assert_eq!(r.reply_budget, [30, 110]);
    }

    #[test]
    fn speed_requirements_hold_the_other_stage_at_its_slow_rate() {
        let plan_at = |deadline_s| plan(&Workload { deadline_s, ..example() }).unwrap().projections.remove(0);
        let r = plan_at(9.);
        assert_eq!((r.required_prefill, r.required_decode), (Some(100.), Some(10.)));
        let r = plan_at(5.);
        assert_eq!((r.required_prefill, r.required_decode), (None, Some(50.)));
        let r = plan_at(4.);
        assert_eq!((r.required_prefill, r.required_decode), (None, None));
    }

    #[test]
    fn serial_jobs_charge_the_prefix_once_under_ideal_reuse() {
        let p = plan(&example()).unwrap();
        assert_eq!((p.last_prompt, p.required_context, p.fitting_turns), (400, 450, 3));
        assert_eq!((p.read_tokens, p.reusable_tokens, p.generated_tokens), (1200, 600, 150));
        let r = &p.projections[0];
        assert_eq!(r.last_s, r.first_s);
        assert_eq!(r.total_s, [13.5, 27.]);
        assert_eq!(r.saved_s, [3., 6.]);
        assert_eq!(r.reused_s, [10.5, 21.]);
    }

    #[test]
    fn conversations_keep_visible_history_but_do_not_replay_reasoning() {
        let p = plan(&Workload { conversation: true, ..example() }).unwrap();
        assert_eq!((p.last_prompt, p.required_context), (680, 730));
        assert_eq!((p.read_tokens, p.reusable_tokens, p.generated_tokens), (1620, 1020, 150));
        let r = &p.projections[0];
        assert_eq!(r.last_s, [5.9, 11.8]);
        assert_eq!(r.total_s, [15.6, 31.2]);
        assert_eq!(r.reused_s, [10.5, 21.]);
    }

    #[test]
    fn one_request_gets_no_cache_discount_and_deadlines_include_exact_ties() {
        let mut w = Workload { turns: 1, deadline_s: 9., ..example() };
        let p = plan(&w).unwrap();
        let r = &p.projections[0];
        assert_eq!(r.total_s, r.reused_s);
        assert_eq!(r.deadline, Deadline::Within);
        assert_eq!(r.reply_budget[0], w.answer);
        w.deadline_s = 4.5;
        let p = plan(&w).unwrap();
        assert_eq!(p.projections[0].deadline, Deadline::Uncertain);
        assert_eq!(p.projections[0].reply_budget[1], w.answer);
        w.deadline_s = 1.;
        let p = plan(&w).unwrap();
        assert_eq!(p.projections[0].deadline, Deadline::Over);
        assert_eq!(p.projections[0].reply_budget, [0, 0]);
    }

    #[test]
    fn context_limits_both_reply_budget_and_the_last_turn_before_any_timings() {
        let mut w = Workload { prefix: 0, prompt: 1000, answer: 24, thinking: 0, turns: 8, conversation: true, deadline_s: 3600., ..example() };
        let p = plan(&w).unwrap();
        assert_eq!(p.required_context, CONTEXT);
        assert_eq!(p.projections[0].reply_budget, [7192, 7192]);
        w.turns = 9;
        let p = plan(&w).unwrap();
        assert!(p.projections.is_empty());
        assert_eq!(p.fitting_turns, 8);
        w.prefix = 8192;
        let p = plan(&w).unwrap();
        assert_eq!(p.fitting_turns, 0);
        assert!(p.projections.is_empty());
    }

    #[test]
    fn rates_stay_in_input_order_and_fixed_points_are_not_padded_with_fake_variance() {
        let mut w = example();
        w.rates.push(Rates { prefill: [200.; 2], decode: [20.; 2] });
        let p = plan(&w).unwrap();
        assert_eq!(p.projections[1].first_s, [4.5; 2]);
        assert_eq!(p.projections[1].deadline, Deadline::Within);
    }

    /// The dev-only browser preview has no native command bridge. Keep its
    /// results checked against the desktop engine for the same numeric inputs.
    #[test]
    fn preview_fixtures_match_native_projections() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/test/workload-fixture.json");
        let cases = [
            example(),
            Workload { conversation: true, deadline_s: 9., ..example() },
            Workload { turns: 1, deadline_s: 0.01, thinking: 0, ..example() },
            Workload { conversation: true, turns: 10_000, ..example() },
        ];
        let rows = cases.iter().map(|req| serde_json::json!({ "req": req, "plan": plan(req).unwrap() }).to_string()).collect::<Vec<_>>();
        let want = format!("[\n{}\n]\n", rows.join(",\n"));
        if std::env::var_os("ANVIL_WRITE_FIXTURES").is_some() {
            std::fs::write(&path, &want).unwrap();
        }
        let have = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
        assert_eq!(have, want, "Refresh with ANVIL_WRITE_FIXTURES=1 cargo test -p anvil-core workload::");
    }

    #[test]
    fn rejects_impossible_numbers_before_arithmetic() {
        for w in [
            Workload { prompt: 0, ..example() },
            Workload { answer: u32::MAX, ..example() },
            Workload { turns: 0, ..example() },
            Workload { turns: u32::MAX, ..example() },
            Workload { deadline_s: f64::NAN, ..example() },
            Workload { rates: vec![], ..example() },
        ] {
            assert!(plan(&w).is_err());
        }
        for rate in [[1., 0.], [0., 1.], [10., 9.], [f64::NAN, 10.], [1., f64::INFINITY], [f64::MIN_POSITIVE, 1.]] {
            let mut w = example();
            w.rates[0].prefill = rate;
            assert!(plan(&w).is_err());
        }
    }
}

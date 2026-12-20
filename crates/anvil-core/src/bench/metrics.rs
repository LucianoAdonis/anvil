//! Turn request timings into the numbers a benchmark reports.

use serde::{Deserialize, Serialize};

use super::sse::EngineTimings;

/// What the runner records for one streamed request. Times are seconds since the request was sent.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RequestTrace {
    /// First chunk carrying content or reasoning text.
    pub first_token_s: Option<f64>,
    /// Last chunk received.
    pub end_s: f64,
    /// From the server's `usage`; `None` when it did not report one.
    pub prompt_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
    pub reasoning_tokens: Option<u64>,
    /// Characters streamed (content + reasoning): the fallback token estimate is chars / 4.
    pub streamed_chars: usize,
    /// Prompt token estimate made before sending (chars / 4), used when usage is missing.
    pub prompt_tokens_estimate: u64,
    pub timings: Option<EngineTimings>,
    /// Characters in reasoning fields, inside `<think>` blocks, and of the visible answer.
    #[serde(default)]
    pub reasoning_chars: usize,
    #[serde(default)]
    pub think_tag_chars: usize,
    #[serde(default)]
    pub answer_chars: usize,
    /// Prompt tokens the server says came from its cache (usage or llama.cpp `cache_n`).
    #[serde(default)]
    pub cached_tokens: Option<u64>,
    /// Chunks that carried content or reasoning text. 0 means not counted (older traces); 1 means
    /// the server buffered the whole reply and sent it at once, so there is no decode timing.
    #[serde(default)]
    pub text_chunks: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RequestMetrics {
    pub ttft_s: f64,
    pub e2e_s: f64,
    pub prompt_tokens: u64,
    pub output_tokens: u64,
    /// Prompt tokens the server did not take from its cache, over ttft_s (client-side prefill
    /// speed; includes network and queueing). The whole prompt when no cache count is reported.
    pub prefill_tps: f64,
    /// (output_tokens - 1) / (e2e_s - ttft_s): tokens after the first, over the time after it.
    pub decode_tps: f64,
    /// Engine-reported speeds from `timings`, when present.
    pub engine_prefill_tps: Option<f64>,
    pub engine_decode_tps: Option<f64>,
    /// "usage" when token counts came from the server, "estimate" when from chars / 4.
    pub token_source: String,
    /// Thinking signals that fired for this request (see `bench::thinking`); empty: no thinking.
    #[serde(default)]
    pub thinking_signals: Vec<String>,
    #[serde(default)]
    pub reasoning_tokens: Option<u64>,
    /// Reasoning-field plus think-block characters.
    #[serde(default)]
    pub reasoning_chars: u64,
    #[serde(default)]
    pub cached_tokens: Option<u64>,
    /// A request of a fixed-length scenario that produced under 80% of its target (set by the
    /// runner, which knows the target).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ended_early: bool,
    /// The whole reply arrived in one chunk: the server buffered it, so `decode_tps` is 0.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub buffered: bool,
    /// Tokens drafted for speculative decoding and how many were accepted (llama.cpp
    /// `timings.draft_n` / `draft_n_accepted`), when the server drafted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_accepted: Option<u64>,
}

/// Compute metrics for one request.
/// - `ttft_s` = `first_token_s`, or `end_s` when no token arrived.
/// - `prompt_tokens` = usage value, else `prompt_tokens_estimate` (also when usage has no
///   prompt count).
/// - `output_tokens` = usage `completion_tokens`, else `ceil(streamed_chars / 4)`.
/// - `token_source` = "usage" when `completion_tokens` is Some, else "estimate".
/// - `prefill_tps` = (prompt_tokens - cached_tokens) / ttft_s, the tokens the server actually
///   read (0.0 when ttft_s <= 0). Cached is usage `cached_tokens`, else llama.cpp `cache_n`.
/// - `decode_tps` = (output_tokens - 1) / (e2e_s - ttft_s); 0.0 when output_tokens < 2, the
///   denominator <= 0, or the reply came in one chunk (`buffered`).
/// - engine speeds: prompt_n / (prompt_ms / 1000) and predicted_n / (predicted_ms / 1000), each
///   `None` when its ms is <= 0 or timings is absent.
pub fn request_metrics(t: &RequestTrace) -> RequestMetrics {
    let ttft_s = t.first_token_s.unwrap_or(t.end_s);
    
    let (prompt_tokens, output_tokens, token_source) = match t.completion_tokens {
        Some(completion) => {
            let prompt = t.prompt_tokens.unwrap_or(t.prompt_tokens_estimate);
            (prompt, completion, "usage".to_string())
        }
        None => {
            let prompt = t.prompt_tokens_estimate;
            let output = if t.streamed_chars == 0 {
                0
            } else {
                ((t.streamed_chars as f64) / 4.0).ceil() as u64
            };
            (prompt, output, "estimate".to_string())
        }
    };

    let cached_tokens = t.cached_tokens.or(t.timings.as_ref().and_then(|x| x.cache_n));
    let read_tokens = prompt_tokens.saturating_sub(cached_tokens.unwrap_or(0));
    let prefill_tps = if ttft_s > 0.0 {
        read_tokens as f64 / ttft_s
    } else {
        0.0
    };

    let buffered = t.text_chunks == 1 && output_tokens >= 2;
    let decode_duration = t.end_s - ttft_s;
    let decode_tps = if output_tokens < 2 || decode_duration <= 0.0 || buffered {
        0.0
    } else {
        (output_tokens as f64 - 1.0) / decode_duration
    };

    let (engine_prefill_tps, engine_decode_tps) = match t.timings {
        Some(ref timings) => {
            let ep = if timings.prompt_ms > 0.0 {
                Some(timings.prompt_n as f64 / (timings.prompt_ms / 1000.0))
            } else {
                None
            };
            let ed = if timings.predicted_ms > 0.0 {
                Some(timings.predicted_n as f64 / (timings.predicted_ms / 1000.0))
            } else {
                None
            };
            (ep, ed)
        }
        None => (None, None),
    };

    RequestMetrics {
        ttft_s,
        e2e_s: t.end_s,
        prompt_tokens,
        output_tokens,
        prefill_tps,
        decode_tps,
        engine_prefill_tps,
        engine_decode_tps,
        token_source,
        thinking_signals: super::thinking::detect(&super::thinking::ThinkingSignals {
            reasoning_chars: t.reasoning_chars,
            think_tag_chars: t.think_tag_chars,
            answer_chars: t.answer_chars,
            reasoning_tokens: t.reasoning_tokens,
            completion_tokens: t.completion_tokens,
        }),
        reasoning_tokens: t.reasoning_tokens,
        reasoning_chars: (t.reasoning_chars + t.think_tag_chars) as u64,
        cached_tokens,
        ended_early: false,
        buffered,
        draft_tokens: t.timings.as_ref().and_then(|x| x.draft_n),
        draft_accepted: t.timings.as_ref().and_then(|x| x.draft_n_accepted),
    }
}

/// Percentile by linear interpolation between closest ranks (`p` in 0..=100). Non-finite values
/// are dropped; empty input gives 0.0.
pub fn percentile(values: &[f64], p: f64) -> f64 {
    let mut v: Vec<f64> = values.iter().copied().filter(|x| x.is_finite()).collect();
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let rank = (p.clamp(0.0, 100.0) / 100.0) * (v.len() - 1) as f64;
    let lo = rank.floor() as usize;
    let hi = rank.ceil() as usize;
    v[lo] + (v[hi] - v[lo]) * (rank - lo as f64)
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Stats {
    pub n: usize,
    pub mean: f64,
    pub median: f64,
    pub min: f64,
    pub max: f64,
    /// Sample standard deviation (n - 1); 0.0 when n < 2.
    pub stdev: f64,
    /// Coefficient of variation: stdev / mean; 0.0 when mean is 0.
    pub cv: f64,
}

/// Summary statistics. Non-finite values (NaN, inf) are dropped first. Empty input gives all zeros.
/// Median of an even count is the mean of the two middle values.
pub fn summarize(values: &[f64]) -> Stats {
    let finite: Vec<f64> = values.iter().filter(|v| v.is_finite()).copied().collect();
    
    if finite.is_empty() {
        return Stats::default();
    }

    let n = finite.len();
    let min = *finite.iter().min_by(|a, b| a.partial_cmp(b).unwrap()).unwrap();
    let max = *finite.iter().max_by(|a, b| a.partial_cmp(b).unwrap()).unwrap();
    
    let sum: f64 = finite.iter().sum();
    let mean = sum / n as f64;

    let mut sorted = finite.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());

    let median = if n % 2 == 1 {
        sorted[n / 2]
    } else {
        (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0
    };

    let variance = if n < 2 {
        0.0
    } else {
        let sum_sq_diff: f64 = finite.iter().map(|v| (v - mean).powi(2)).sum();
        sum_sq_diff / (n - 1) as f64
    };
    
    let stdev = variance.sqrt();
    let cv = if mean == 0.0 { 0.0 } else { stdev / mean.abs() };

    Stats {
        n,
        mean,
        median,
        min,
        max,
        stdev,
        cv,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn metrics_from_usage() {
        let t = RequestTrace {
            first_token_s: Some(0.5),
            end_s: 2.5,
            prompt_tokens: Some(1000),
            completion_tokens: Some(201),
            reasoning_tokens: None,
            streamed_chars: 900,
            prompt_tokens_estimate: 950,
            timings: Some(EngineTimings { prompt_n: 1000, prompt_ms: 250.0, predicted_n: 200, predicted_ms: 1000.0, cache_n: Some(600), ..Default::default() }),
            answer_chars: 900,
            ..Default::default()
        };
        let m = request_metrics(&t);
        assert!(close(m.ttft_s, 0.5));
        assert!(close(m.e2e_s, 2.5));
        assert_eq!(m.prompt_tokens, 1000);
        assert_eq!(m.output_tokens, 201);
        // 600 of the 1000 prompt tokens came from the cache: 400 read in 0.5 s.
        assert!(close(m.prefill_tps, 800.0));
        assert!(close(m.decode_tps, 100.0));
        assert!(close(m.engine_prefill_tps.unwrap(), 4000.0));
        assert!(close(m.engine_decode_tps.unwrap(), 200.0));
        assert_eq!(m.token_source, "usage");
        assert!(m.thinking_signals.is_empty());
        assert_eq!(m.cached_tokens, Some(600));
    }

    #[test]
    fn usage_cached_tokens_win_over_cache_n_and_no_cache_reads_the_whole_prompt() {
        let base = RequestTrace { first_token_s: Some(0.5), end_s: 1.5, prompt_tokens: Some(1000), completion_tokens: Some(11), ..Default::default() };
        assert!(close(request_metrics(&base).prefill_tps, 2000.0));
        let cached = RequestTrace { cached_tokens: Some(900), ..base.clone() };
        assert!(close(request_metrics(&cached).prefill_tps, 200.0));
        // A count above the prompt (a server quirk) gives 0, never a negative speed.
        let over = RequestTrace { cached_tokens: Some(5000), ..base };
        assert_eq!(request_metrics(&over).prefill_tps, 0.0);
    }

    #[test]
    fn usage_without_prompt_tokens_falls_back_to_the_estimate() {
        let t = RequestTrace { first_token_s: Some(0.5), end_s: 1.5, prompt_tokens: None, completion_tokens: Some(11), prompt_tokens_estimate: 300, ..Default::default() };
        let m = request_metrics(&t);
        assert_eq!(m.prompt_tokens, 300);
        assert!(close(m.prefill_tps, 600.0));
        assert_eq!(m.token_source, "usage");
    }

    #[test]
    fn a_reply_sent_in_one_chunk_has_no_decode_speed() {
        // The server buffered 200 tokens and sent them at once: e2e - ttft is a few microseconds.
        let t = RequestTrace { first_token_s: Some(1.0), end_s: 1.000_01, completion_tokens: Some(200), prompt_tokens: Some(50), text_chunks: 1, ..Default::default() };
        let m = request_metrics(&t);
        assert_eq!(m.decode_tps, 0.0);
        assert!(m.buffered);
        let streamed = RequestTrace { end_s: 3.0, text_chunks: 200, ..t };
        let m = request_metrics(&streamed);
        assert!(!m.buffered);
        assert!(close(m.decode_tps, 99.5));
    }

    #[test]
    fn thinking_signals_reach_metrics() {
        let t = RequestTrace { first_token_s: Some(0.1), end_s: 1.0, completion_tokens: Some(256), reasoning_chars: 700, answer_chars: 0, streamed_chars: 700, ..Default::default() };
        let m = request_metrics(&t);
        assert_eq!(m.thinking_signals, vec!["reasoning_field".to_string()]);
        assert_eq!(m.reasoning_chars, 700);
    }

    #[test]
    fn percentiles() {
        let v = [1.0, 2.0, 3.0, 4.0, 5.0];
        assert!(close(percentile(&v, 50.0), 3.0));
        assert!(close(percentile(&v, 95.0), 4.8));
        assert!(close(percentile(&[7.0], 95.0), 7.0));
        assert_eq!(percentile(&[], 50.0), 0.0);
    }

    #[test]
    fn metrics_from_estimates() {
        let t = RequestTrace {
            first_token_s: Some(1.0),
            end_s: 3.0,
            streamed_chars: 801,
            prompt_tokens_estimate: 400,
            ..Default::default()
        };
        let m = request_metrics(&t);
        assert_eq!(m.prompt_tokens, 400);
        assert_eq!(m.output_tokens, 201);
        assert!(close(m.decode_tps, 100.0));
        assert_eq!(m.token_source, "estimate");
        assert_eq!(m.engine_decode_tps, None);
    }

    #[test]
    fn no_tokens_arrived() {
        let t = RequestTrace { first_token_s: None, end_s: 4.0, prompt_tokens_estimate: 10, ..Default::default() };
        let m = request_metrics(&t);
        assert!(close(m.ttft_s, 4.0));
        assert_eq!(m.output_tokens, 0);
        assert_eq!(m.decode_tps, 0.0);
        let zero = request_metrics(&RequestTrace { first_token_s: Some(0.0), end_s: 0.0, ..Default::default() });
        assert_eq!(zero.prefill_tps, 0.0);
        assert_eq!(zero.decode_tps, 0.0);
    }

    #[test]
    fn stats() {
        let s = summarize(&[2.0, 4.0, 4.0, 4.0, 5.0, 5.0, 7.0, 9.0]);
        assert_eq!(s.n, 8);
        assert!(close(s.mean, 5.0));
        assert!(close(s.median, 4.5));
        assert!(close(s.min, 2.0));
        assert!(close(s.max, 9.0));
        assert!(close(s.stdev, (32.0f64 / 7.0).sqrt()));
        assert!(close(s.cv, (32.0f64 / 7.0).sqrt() / 5.0));
        let one = summarize(&[3.0, f64::NAN, f64::INFINITY]);
        assert_eq!(one.n, 1);
        assert_eq!(one.median, 3.0);
        assert_eq!(one.stdev, 0.0);
        assert_eq!(summarize(&[]), Stats::default());
        assert_eq!(summarize(&[0.0, 0.0]).cv, 0.0);
        assert!(close(summarize(&[3.0, 1.0, 2.0]).median, 2.0));
    }
}

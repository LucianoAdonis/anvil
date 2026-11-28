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
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RequestMetrics {
    pub ttft_s: f64,
    pub e2e_s: f64,
    pub prompt_tokens: u64,
    pub output_tokens: u64,
    /// prompt_tokens / ttft_s (client-side prefill speed; includes network and queueing).
    pub prefill_tps: f64,
    /// (output_tokens - 1) / (e2e_s - ttft_s): tokens after the first, over the time after it.
    pub decode_tps: f64,
    /// Engine-reported speeds from `timings`, when present.
    pub engine_prefill_tps: Option<f64>,
    pub engine_decode_tps: Option<f64>,
    /// "usage" when token counts came from the server, "estimate" when from chars / 4.
    pub token_source: String,
}

/// Compute metrics for one request.
/// - `ttft_s` = `first_token_s`, or `end_s` when no token arrived.
/// - `prompt_tokens` = usage value, else `prompt_tokens_estimate`.
/// - `output_tokens` = usage `completion_tokens`, else `ceil(streamed_chars / 4)`.
/// - `token_source` = "usage" when `completion_tokens` is Some, else "estimate".
/// - `prefill_tps` = prompt_tokens / ttft_s (0.0 when ttft_s <= 0).
/// - `decode_tps` = (output_tokens - 1) / (e2e_s - ttft_s); 0.0 when output_tokens < 2 or the
///   denominator <= 0.
/// - engine speeds: prompt_n / (prompt_ms / 1000) and predicted_n / (predicted_ms / 1000), each
///   `None` when its ms is <= 0 or timings is absent.
pub fn request_metrics(t: &RequestTrace) -> RequestMetrics {
    todo!("delegated: see tests")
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
    todo!("delegated: see tests")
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
            timings: Some(EngineTimings { prompt_n: 1000, prompt_ms: 250.0, predicted_n: 200, predicted_ms: 1000.0 }),
        };
        let m = request_metrics(&t);
        assert!(close(m.ttft_s, 0.5));
        assert!(close(m.e2e_s, 2.5));
        assert_eq!(m.prompt_tokens, 1000);
        assert_eq!(m.output_tokens, 201);
        assert!(close(m.prefill_tps, 2000.0));
        assert!(close(m.decode_tps, 100.0));
        assert!(close(m.engine_prefill_tps.unwrap(), 4000.0));
        assert!(close(m.engine_decode_tps.unwrap(), 200.0));
        assert_eq!(m.token_source, "usage");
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

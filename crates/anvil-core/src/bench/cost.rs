//! What a run on a hosted model costs: the tokens its replies report, times the prices the user
//! typed. Anvil ships no price list, because prices change and a stale one would mislead.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Error, Result};

/// US dollars per million tokens, as the provider lists them.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
pub struct Price {
    pub input_per_m: f64,
    /// Input the provider served from its cache. Without it, that input is priced in full.
    #[serde(default)]
    pub cached_per_m: Option<f64>,
    pub output_per_m: f64,
}

impl Price {
    pub fn cost(&self, u: &TokenUsage) -> f64 {
        let cached = u.cached_tokens.min(u.input_tokens);
        ((u.input_tokens - cached) as f64 * self.input_per_m
            + cached as f64 * self.cached_per_m.unwrap_or(self.input_per_m)
            + u.output_tokens as f64 * self.output_per_m)
            / 1e6
    }
}

/// Prices and an optional limit for one run.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
pub struct Spend {
    #[serde(default)]
    pub price: Option<Price>,
    /// Start no further request once the run has cost this much, in US dollars.
    #[serde(default)]
    pub limit_usd: Option<f64>,
}

impl Spend {
    pub fn check(&self) -> Result<()> {
        let good = |v: f64| v.is_finite() && v >= 0.0;
        if let Some(p) = &self.price {
            if !good(p.input_per_m) || !good(p.output_per_m) || !p.cached_per_m.is_none_or(good) {
                return Err(Error::Invalid("prices must be zero or more, in US dollars per million tokens".into()));
            }
        }
        if let Some(l) = self.limit_usd {
            if !l.is_finite() || l <= 0.0 {
                return Err(Error::Invalid("the spending limit must be more than zero".into()));
            }
            if self.price.is_none() {
                return Err(Error::Invalid("a spending limit needs the model's input and output prices".into()));
            }
        }
        Ok(())
    }
}

/// Tokens as the server counted them, over a whole run.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct TokenUsage {
    /// Replies received.
    pub replies: u32,
    /// Replies that reported no usage: the totals are then too low, and no cost is given.
    pub unreported: u32,
    /// All input, including the cached part.
    pub input_tokens: u64,
    pub cached_tokens: u64,
    pub output_tokens: u64,
}

impl TokenUsage {
    /// Count one chat completion.
    pub fn add_reply(&mut self, reply: &Value) {
        self.replies += 1;
        let u = &reply["usage"];
        match (u["prompt_tokens"].as_u64(), u["completion_tokens"].as_u64()) {
            (Some(i), Some(o)) => {
                self.input_tokens += i;
                self.output_tokens += o;
                self.cached_tokens += u["prompt_tokens_details"]["cached_tokens"].as_u64().unwrap_or(0).min(i);
            }
            _ => self.unreported += 1,
        }
    }
}

#[derive(Default)]
struct Counted {
    usage: TokenUsage,
    waited_s: f64,
    /// A request whose reply never arrived: it may still have been charged.
    lost: u32,
    stopped: bool,
}

/// Counts a run's replies and holds back requests once the spending limit is reached.
#[derive(Default)]
pub struct Meter {
    spend: Spend,
    counted: Mutex<Counted>,
}

impl Meter {
    pub fn new(spend: Spend) -> Self {
        Meter { spend, counted: Mutex::default() }
    }

    fn counted(&self) -> std::sync::MutexGuard<'_, Counted> {
        self.counted.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Called before every request. With a limit, a reply without a token count also stops the
    /// run: from there on the limit could not be kept.
    pub fn allow(&self) -> Result<()> {
        let mut c = self.counted();
        let (Some(price), Some(limit)) = (self.spend.price, self.spend.limit_usd) else { return Ok(()) };
        if c.usage.unreported > 0 {
            c.stopped = true;
            return Err(Error::Other("the provider reported no token count, so the spending limit cannot be kept".into()));
        }
        if price.cost(&c.usage) >= limit {
            c.stopped = true;
            return Err(Error::Other(format!("the spending limit of ${limit:.2} was reached")));
        }
        Ok(())
    }

    pub fn reply(&self, reply: &Value) {
        self.counted().usage.add_reply(reply);
    }

    pub fn waited(&self, seconds: f64) {
        self.counted().waited_s += seconds;
    }

    /// Requests sent whose reply was never read.
    pub fn sent(&self) {
        self.counted().lost += 1;
    }

    pub fn answered(&self) {
        let mut c = self.counted();
        c.lost = c.lost.saturating_sub(1);
    }

    pub fn lost(&self) -> u32 {
        self.counted().lost
    }

    pub fn usage(&self) -> TokenUsage {
        self.counted().usage
    }

    pub fn waited_s(&self) -> f64 {
        self.counted().waited_s
    }

    /// The limit held a request back.
    pub fn stopped(&self) -> bool {
        self.counted().stopped
    }

    /// Dollars so far; none without prices or when a reply had no token count.
    pub fn cost_usd(&self) -> Option<f64> {
        let u = self.usage();
        self.spend.price.filter(|_| u.replies > 0 && u.unreported == 0).map(|p| p.cost(&u))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PRICE: Price = Price { input_per_m: 5.0, cached_per_m: Some(0.5), output_per_m: 25.0 };

    fn reply(input: u64, cached: u64, output: u64) -> Value {
        json!({"usage": {"prompt_tokens": input, "completion_tokens": output, "prompt_tokens_details": {"cached_tokens": cached}}})
    }

    #[test]
    fn cached_input_is_priced_apart_and_in_full_when_unknown() {
        let mut u = TokenUsage::default();
        u.add_reply(&reply(1_000_000, 800_000, 100_000));
        assert!((PRICE.cost(&u) - (1.0 + 0.4 + 2.5)).abs() < 1e-9);
        assert!((Price { cached_per_m: None, ..PRICE }.cost(&u) - 7.5).abs() < 1e-9);
    }

    #[test]
    fn the_limit_holds_back_the_next_request() {
        let m = Meter::new(Spend { price: Some(PRICE), limit_usd: Some(0.02) });
        assert!(m.allow().is_ok());
        m.reply(&reply(1000, 0, 100));
        assert!(m.allow().is_ok() && !m.stopped());
        m.reply(&reply(1000, 0, 1000));
        assert!(m.allow().unwrap_err().to_string().contains("$0.02") && m.stopped());
        assert!((m.cost_usd().unwrap() - 0.0375).abs() < 1e-9);
    }

    #[test]
    fn a_reply_without_a_count_gives_no_cost_and_ends_a_limited_run() {
        let limited = Meter::new(Spend { price: Some(PRICE), limit_usd: Some(1.0) });
        let open = Meter::new(Spend { price: Some(PRICE), limit_usd: None });
        for m in [&limited, &open] {
            m.reply(&json!({}));
            assert_eq!(m.cost_usd(), None);
        }
        assert!(limited.allow().is_err() && open.allow().is_ok());
    }

    #[test]
    fn bad_prices_and_limits_are_refused() {
        let ok = Spend { price: Some(PRICE), limit_usd: Some(1.0) };
        assert!(ok.check().is_ok() && Spend::default().check().is_ok());
        assert!(Spend { price: None, ..ok }.check().is_err());
        assert!(Spend { limit_usd: Some(0.0), ..ok }.check().is_err());
        assert!(Spend { price: Some(Price { output_per_m: -1.0, ..PRICE }), ..ok }.check().is_err());
        assert!(Spend { price: Some(Price { cached_per_m: Some(f64::NAN), ..PRICE }), ..ok }.check().is_err());
    }
}

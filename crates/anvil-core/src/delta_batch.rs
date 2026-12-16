//! Coalesce streamed reply chunks before they cross to the UI: one event per ~40 ms or 256
//! bytes instead of one per token, so a fast model does not re-render (and re-parse the
//! Markdown of) the whole reply hundreds of times a second.

use std::time::{Duration, Instant};

/// Flush at least this often while text arrives.
pub const FLUSH_EVERY: Duration = Duration::from_millis(40);
/// Flush once this much text is waiting.
pub const FLUSH_BYTES: usize = 256;

#[derive(Debug, Default)]
pub struct DeltaBatch {
    content: String,
    reasoning: String,
    since: Option<Instant>,
}

impl DeltaBatch {
    /// Add a chunk; returns `(content, reasoning)` to send when it is time to flush.
    pub fn push(&mut self, content: &str, reasoning: &str, now: Instant) -> Option<(String, String)> {
        if content.is_empty() && reasoning.is_empty() {
            return None;
        }
        self.content.push_str(content);
        self.reasoning.push_str(reasoning);
        let since = *self.since.get_or_insert(now);
        if now.duration_since(since) >= FLUSH_EVERY || self.content.len() + self.reasoning.len() >= FLUSH_BYTES {
            return self.take();
        }
        None
    }

    /// What is still waiting (call when the stream ends, before the done event).
    pub fn take(&mut self) -> Option<(String, String)> {
        self.since = None;
        if self.content.is_empty() && self.reasoning.is_empty() {
            return None;
        }
        Some((std::mem::take(&mut self.content), std::mem::take(&mut self.reasoning)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_chunks_wait_and_arrive_whole_in_order() {
        let t0 = Instant::now();
        let mut b = DeltaBatch::default();
        assert_eq!(b.push("Hel", "", t0), None);
        assert_eq!(b.push("lo", "think", t0 + Duration::from_millis(10)), None);
        assert_eq!(b.push("", "", t0 + Duration::from_millis(100)), None);
        assert_eq!(b.push(" world", "", t0 + Duration::from_millis(45)), Some(("Hello world".into(), "think".into())));
        assert_eq!(b.take(), None);
        assert_eq!(b.push("!", "", t0 + Duration::from_millis(50)), None);
        assert_eq!(b.take(), Some(("!".into(), String::new())));
    }

    #[test]
    fn a_big_chunk_flushes_at_once() {
        let mut b = DeltaBatch::default();
        let big = "x".repeat(FLUSH_BYTES);
        assert_eq!(b.push(&big, "", Instant::now()), Some((big.clone(), String::new())));
    }
}

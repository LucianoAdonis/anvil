//! Where the Code check runs code a model wrote: a fresh QuickJS engine per test run, on its own
//! thread. The engine gets no host functions at all, so there is no file system, network,
//! process, environment or timer to reach; the project is an in-memory map of files. Memory,
//! stack and time are capped, so an endless loop or a runaway array ends the test run and
//! nothing else.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rquickjs::{CatchResultExt, Coerced, Context, Runtime};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

/// A project: path (`src/cart.js`) to source.
pub type Files = BTreeMap<String, String>;

const HARNESS: &str = include_str!("harness.js");
const MEMORY: usize = 64 << 20;
const JS_STACK: usize = 512 << 10;
/// Well above `JS_STACK`: the engine's own C frames live here too.
const THREAD_STACK: usize = 4 << 20;
/// Extra time to read the report after the tests were stopped.
const GRACE_MS: u64 = 500;
pub const TIME_LIMIT: Duration = Duration::from_secs(3);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Failure {
    pub name: String,
    pub error: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct TestReport {
    /// Tests the files declared.
    pub registered: u32,
    pub passed: u32,
    pub failures: Vec<Failure>,
    /// The test that was running when the run stopped early.
    #[serde(default)]
    pub running: Option<String>,
    /// Every declared test ran to its end.
    pub done: bool,
    /// What the code printed, cut at about 2,000 characters.
    #[serde(default)]
    pub log: String,
    /// Why the run stopped early: too slow, out of memory, or a promise that never settled.
    #[serde(default)]
    pub stopped: Option<String>,
}

impl TestReport {
    pub fn ok(&self) -> bool {
        self.done && self.stopped.is_none() && self.registered > 0 && self.failures.is_empty() && self.passed == self.registered
    }

    /// The report as the model reads it.
    pub fn text(&self) -> String {
        let mut s = format!("{} of {} tests passed.", self.passed, self.registered);
        for f in &self.failures {
            s.push_str(&format!("\nFAILED {}: {}", f.name, f.error));
        }
        if let Some(why) = &self.stopped {
            s.push_str(&format!("\nSTOPPED{}: {why}", self.running.as_ref().map(|r| format!(" in {r}")).unwrap_or_default()));
        }
        if !self.log.is_empty() {
            s.push_str(&format!("\nOutput:\n{}", self.log));
        }
        s
    }
}

/// Run the test files `tests` of a project. Blocks for at most `limit` and a little more.
pub fn run_tests(files: Files, tests: Vec<String>, limit: Duration) -> Result<TestReport> {
    std::thread::Builder::new()
        .name("code-check".into())
        .stack_size(THREAD_STACK)
        .spawn(move || run_here(&files, &tests, limit))
        .map_err(|e| Error::Other(format!("could not start the test sandbox: {e}")))?
        .join()
        .map_err(|_| Error::Other("the test sandbox failed".into()))?
}

fn run_here(files: &Files, tests: &[String], limit: Duration) -> Result<TestReport> {
    let js = |e: rquickjs::Error| Error::Other(format!("test sandbox: {e}"));
    let rt = Runtime::new().map_err(js)?;
    rt.set_memory_limit(MEMORY);
    rt.set_max_stack_size(JS_STACK);
    let started = Instant::now();
    let stop_at = Arc::new(AtomicU64::new(limit.as_millis() as u64));
    let limit_now = stop_at.clone();
    rt.set_interrupt_handler(Some(Box::new(move || started.elapsed().as_millis() as u64 > limit_now.load(Ordering::Relaxed))));
    let late = || started.elapsed() > limit;
    let ctx = Context::full(&rt).map_err(js)?;

    let mut stopped: Option<String> = None;
    let first = ctx.with(|c| -> std::result::Result<(), String> {
        let g = c.globals();
        g.set("__files", serde_json::to_string(files).unwrap_or_default()).map_err(|e| e.to_string())?;
        g.set("__tests", serde_json::to_string(tests).unwrap_or_default()).map_err(|e| e.to_string())?;
        c.eval::<(), _>(HARNESS).catch(&c).map_err(|e| e.to_string())
    });
    if let Err(e) = first {
        stopped = Some(e);
    }
    // Async tests continue as queued jobs; there are no timers, so an empty queue is the end.
    // A job that throws ends the drain early: go on with the rest until the time is up.
    while stopped.is_none() && !late() {
        if ctx.with(|c| c.drain_jobs().is_ok()) {
            break;
        }
    }
    // The report is read with the clock pushed back, or the stop would interrupt this too.
    stop_at.store(started.elapsed().as_millis() as u64 + GRACE_MS, Ordering::Relaxed);
    let text = ctx.with(|c| c.eval::<Coerced<String>, _>("__report()").catch(&c).map(|s| s.0).map_err(|e| e.to_string()));
    let mut report: TestReport = match text {
        Ok(t) => serde_json::from_str(&t).unwrap_or_default(),
        Err(_) => TestReport::default(),
    };
    if !report.done {
        report.stopped = Some(if late() {
            format!("still running after {} seconds; is there an endless loop?", limit.as_secs().max(1))
        } else {
            match stopped {
                Some(e) if e.contains("out of memory") => "out of memory".into(),
                Some(e) => e.chars().take(300).collect(),
                None => "a promise was never settled".into(),
            }
        });
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(src: &str, test: &str) -> TestReport {
        run_for(src, test, Duration::from_millis(700))
    }

    fn run_for(src: &str, test: &str, limit: Duration) -> TestReport {
        let files = Files::from([("src/a.js".into(), src.into()), ("test/a.test.js".into(), test.into())]);
        run_tests(files, vec!["test/a.test.js".into()], limit).unwrap()
    }

    #[test]
    fn passes_fails_and_reports() {
        let r = run(
            "exports.add = (a, b) => a + b; console.log('hi', {a: 1});",
            "const { add } = require('../src/a');\ntest('adds', () => assert.equal(add(1, 2), 3));\ntest('wrong', () => assert.deepEqual([add(1, 1)], [3]));\ntest('async', async () => { await null; assert.rejects; await assert.rejects(Promise.reject(new Error('no')), /no/); });",
        );
        assert_eq!((r.registered, r.passed, r.done, r.ok()), (3, 2, true, false));
        assert_eq!(r.failures[0].error, "expected [3], got [2]");
        let r2 = run("", "test('u', () => assert.deepEqual([undefined, null, { a: undefined }], [1]));");
        assert_eq!(r2.failures[0].error, "expected [1], got [undefined,null,{\"a\":undefined}]");
        assert!(r.text().contains("2 of 3 tests passed.") && r.text().contains("hi {\"a\":1}"));
    }

    #[test]
    fn there_is_nothing_to_reach_outside() {
        let r = run(
            "exports.names = ['process', 'fetch', 'std', 'os', 'setTimeout', 'XMLHttpRequest', 'WebAssembly', 'Deno', 'Bun'].filter((n) => typeof globalThis[n] !== 'undefined');\nexports.fs = () => require('fs');\nexports.dyn = () => import('fs');",
            "const a = require('../src/a');\ntest('no host objects', () => assert.deepEqual(a.names, []));\ntest('no modules', () => assert.throws(a.fs, /Cannot find module 'fs'/));\ntest('no dynamic import', () => assert.rejects(a.dyn));\ntest('no escape from the project', () => assert.throws(() => require('../../../etc/passwd'), /Cannot find module/));",
        );
        assert!(r.ok(), "{}", r.text());
    }

    #[test]
    fn runaway_code_is_stopped() {
        for (src, why) in [
            ("while (true) {}", "still running"),
            ("while (true) { try { while (true) {} } catch (e) {} }", "still running"),
            ("/^(a+)+$/.test('a'.repeat(40) + 'b')", "still running"),
            ("return (async () => { while (true) await null; })();", "still running"),
            ("return new Promise(() => {});", "never settled"),
        ] {
            let r = run("", &format!("test('t', () => {{ {src} }});"));
            assert!(!r.ok());
            assert!(r.stopped.as_deref().unwrap_or("").contains(why), "{src}: {}", r.text());
            assert!(r.text().contains(" in t:"), "{}", r.text());
        }
        // Plenty of time, so that only memory can end this one, also on a busy machine.
        let r = run_for("", "test('t', () => { const a = []; while (true) a.push('x'.repeat(4000000) + a.length); });", Duration::from_secs(60));
        assert!(r.stopped.as_deref().unwrap_or("").contains("out of memory") || r.failures.iter().any(|f| f.error.contains("out of memory")), "{}", r.text());
        // This chain also grows, so time or memory ends it, whichever comes first on this machine.
        let r = run("", "test('t', () => { const f = () => Promise.resolve().then(f); return f(); });");
        assert!(!r.ok() && (r.text().contains("still running") || r.text().contains("out of memory")), "{}", r.text());
        // Endless recursion throws, so that test fails and the next one still runs.
        let r = run("", "test('t', () => { const f = () => f() + 1; f(); }); test('u', () => {});");
        assert_eq!((r.passed, r.failures.len()), (1, 1), "{}", r.text());
    }

    #[test]
    fn a_file_that_does_not_parse_names_itself() {
        let r = run("export const a = 1;", "require('../src/a');\ntest('t', () => {});");
        assert!(!r.ok());
        assert!(r.failures[0].error.starts_with("src/a.js: SyntaxError"), "{:?}", r.failures);
        // No tests at all is not a pass.
        assert!(!run("", "").ok());
    }
}

//! Offline request-level service target check for a saved speed run.
use super::{Cmd, Store, invalid, print_json};
use anvil_core::{
    Result,
    bench::targets::{self, Outcome, Targets},
};

pub fn check(store: &Store, c: &Cmd) -> Result<()> {
    let [id] = c.positional.as_slice() else {
        return Err(invalid("targets requires one saved result ID."));
    };
    let limit = |key: &str| {
        c.get(key)
            .map(|v| {
                v.parse::<f64>()
                    .map_err(|_| invalid(format!("--{key} must be a number.")))
            })
            .transpose()
    };
    let targets = Targets {
        first_ms: limit("first-ms")?,
        reply_ms: limit("reply-ms")?,
        min_tps: limit("min-tps")?,
        meet: c
            .get("meet")
            .map(|v| {
                v.parse()
                    .map_err(|_| invalid("Use a whole number from 1 to 100 for --meet."))
            })
            .transpose()?
            .unwrap_or(100),
        scenario: c.get("scenario"),
    };
    let r = targets::from_store(store, id, targets)?;
    if c.has("json") {
        print_json(&r)?;
    } else {
        let slots = r
            .slots
            .map(|s| s.to_string())
            .unwrap_or_else(|| "unknown".into());
        println!(
            "{:?}. Require {}% in each scenario, thinking requested {}, slots {}.",
            r.outcome, r.targets.meet, r.thinking, slots
        );
        for reason in &r.reasons {
            println!("{reason}");
        }
        for row in &r.rows {
            println!(
                "{} ({} at once)  {:?}  {}/{} met, {} required. {} errors, {} incomplete or unavailable.",
                row.scenario,
                row.concurrency,
                row.outcome,
                row.matched,
                row.attempted,
                row.needed,
                row.errors,
                row.missing.len()
            );
            println!(
                "  Late first token {}, late reply {}, slow decode {}, early endings {}.",
                row.late_first, row.late_reply, row.slow_decode, row.early
            );
            if !row.misses.is_empty() {
                println!("  Missed in recorded replies {:?}.", row.misses);
            }
            if let (Some(a), Some(b)) = (row.first_p95_ms, row.reply_p95_ms) {
                println!("  Observed p95 first token {a:.1} ms, full reply {b:.1} ms.");
            }
        }
    }
    if c.has("gate") && r.outcome != Outcome::Met {
        return Err(invalid(
            "The selected workload did not establish that the targets were met.",
        ));
    }
    Ok(())
}

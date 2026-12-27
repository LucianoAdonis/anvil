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
    let targets = limits(c)?;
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

fn limits(c: &Cmd) -> Result<Targets> {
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
    Ok(targets)
}

pub fn change(store: &Store, c: &Cmd) -> Result<()> {
    use anvil_core::bench::change::{self, Intent};
    let [baseline, repeat] = c.positional.as_slice() else {
        return Err(invalid("change requires a baseline and its direct repeat."));
    };
    let intent = match c.get("intent").as_deref() {
        Some("build") => Intent::Build,
        Some("slots") => Intent::Slots,
        Some("context") => Intent::Context,
        Some("cache") => Intent::Cache,
        Some("control") => Intent::Control,
        _ => {
            return Err(invalid(
                "Use --intent build, slots, context, cache or control.",
            ));
        }
    };
    let limits = limits(c)?;
    let result = change::from_store(store, baseline, Some(repeat), intent, limits.clone())?;
    let clears = result.clears();
    let after = result
        .after
        .as_ref()
        .ok_or_else(|| invalid("Missing repeat."))?;
    if c.has("json") {
        // Fingerprints are for the local notebook only.
        let mut doc = serde_json::to_value(&result)?;
        for key in ["before", "after"] {
            if let Some(fields) = doc[key].as_object_mut() {
                fields.remove("stamp");
            }
        }
        doc["clears"] = serde_json::json!(clears);
        doc["intent"] = serde_json::json!(intent);
        doc["limits"] = serde_json::json!(limits);
        print_json(&doc)?;
    } else {
        println!(
            "Intent {intent:?} · {}. Thinking {}.",
            if result.intent_met == Some(true) {
                "observed"
            } else {
                "unconfirmed"
            },
            result.before.thinking
        );
        println!(
            "Targets {:?} to {:?}. Slots {} to {}. Context {} to {}.",
            result.before.outcome,
            after.outcome,
            result.before.slots,
            after.slots,
            result.before.context,
            after.context
        );
        for (a, b) in result.before.scenarios.iter().zip(&after.scenarios) {
            println!(
                "{} · {}/{} to {}/{} met",
                a.scenario, a.matched, a.attempted, b.matched, b.attempted
            );
        }
        if let Some(relative) = result.relative {
            println!("Relative comparison · {relative:?}");
        }
        if !result.changes.is_empty() {
            println!("Recorded changes · {}", result.changes.join(", "));
        }
        for reason in result.reasons {
            println!("{reason}");
        }
        println!(
            "Change check · {}",
            if clears { "passed" } else { "did not pass" }
        );
    }
    if c.has("gate") && !clears {
        return Err(invalid(
            "The repeat did not establish a change that met all requirements.",
        ));
    }
    Ok(())
}

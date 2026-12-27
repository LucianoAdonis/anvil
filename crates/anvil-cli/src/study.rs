//! Read-only comparisons between two explicit groups of recorded trials.
use super::{Cmd, Store, invalid, print_json};
use anvil_core::{Result, bench::study};

pub fn check(store: &Store, c: &Cmd) -> Result<()> {
    let mut groups = c.positional.split(|id| id == "vs");
    let before = groups.next().unwrap_or_default();
    let after = groups
        .next()
        .ok_or_else(|| invalid("Separate the two groups with vs."))?;
    if groups.next().is_some() {
        return Err(invalid("Use exactly one vs separator."));
    }
    let report = study::from_store(store, before, after)?;
    if c.has("json") {
        print_json(&report)?;
    } else {
        println!(
            "Thinking {}. A has {} runs, {} slots. B has {} runs, {} slots.",
            report.thinking,
            report.before.count,
            report.before.slots,
            report.after.count,
            report.after.slots
        );
        println!("Every A run is paired with each B run. Pairs reuse the same trials.");
        if !report.changes.is_empty() {
            println!(
                "Recorded differences include {}.",
                report.changes.join(", ")
            );
        }
        for row in &report.rows {
            println!(
                "{}  {:?}  [{}] to [{}]",
                row.metric,
                row.finding,
                row.before.join(", "),
                row.after.join(", ")
            );
            if c.has("pairs") {
                for pair in &row.pairs {
                    println!(
                        "  A{} vs B{}  {}  {}",
                        pair.a,
                        pair.b,
                        pair.trend.label(),
                        pair.delta
                    );
                }
            }
        }
    }
    if c.has("gate") && !report.clears {
        return Err(invalid(
            "The study has a regression, mixed evidence or measurements needing review.",
        ));
    }
    Ok(())
}

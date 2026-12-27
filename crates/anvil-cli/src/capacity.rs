//! Offline checks for a set of explicitly selected local multi-agent benchmarks.
use super::{Cmd, invalid, print_json};
use anvil_core::{
    Result,
    bench::capacity::{self, Limits},
    store::Store,
};

pub fn check(store: &Store, c: &Cmd) -> Result<()> {
    let number = |name: &str| {
        c.get(name)
            .map(|s| s.parse::<f64>().map_err(|_| invalid(format!("--{name} requires a number."))))
            .transpose()
    };
    let required = c
        .get("require-agents")
        .map(|s| {
            s.parse::<u32>()
                .ok()
                .filter(|n| (1..=32).contains(n))
                .ok_or_else(|| invalid("--require-agents must be 1 to 32."))
        })
        .transpose()?;
    let limits = Limits {
        p95_s: number("p95")?.unwrap_or(10.),
        wall_s: number("wall")?,
        fairness: number("fairness")?,
        min_tps: number("min-tps")?,
    };
    let report = capacity::from_store(store, &c.positional, limits)?;
    if c.has("json") {
        print_json(&report)?;
    } else {
        println!(
            "{} runs, {} turns per agent, thinking {}, slots {}. Turn p95 under {} s.",
            c.positional.len(),
            report.turns,
            report.thinking,
            report.slots.map(|s| s.to_string()).unwrap_or_else(|| "unknown".into()),
            limits.p95_s
        );
        for reason in &report.reasons {
            println!("Review: {reason}");
        }
        for level in &report.levels {
            println!(
                "{} agents | {}",
                level.agents,
                if level.clears {
                    "Met every limit"
                } else if !report.reasons.is_empty() {
                    "Review only"
                } else {
                    "Missed a limit"
                }
            );
            for t in &level.trials {
                let fmt = |n: Option<f64>| n.map(|v| format!("{v:.2}")).unwrap_or_else(|| "n/a".into());
                println!(
                    "  Run {} | p95 {} s | finish {:.2} s | fairness {} | {:.2} tok/s{} | {} errors, {} timeouts | {}",
                    t.run,
                    fmt(t.p95_s),
                    t.wall_s,
                    fmt(t.fairness),
                    t.tps,
                    if t.estimated_tps { " (estimated)" } else { "" },
                    t.errors,
                    t.timeouts,
                    t.misses.join(", ")
                );
            }
        }
        println!(
            "Highest tested count meeting all limits: {}",
            report.highest.map(|v| v.to_string()).unwrap_or_else(|| "none confirmed".into())
        );
    }
    if let Some(n) = required {
        if !report.levels.iter().any(|l| l.agents == n && l.clears) {
            return Err(invalid(format!("No verified pass at exactly {n} agents.")));
        }
    }
    Ok(())
}

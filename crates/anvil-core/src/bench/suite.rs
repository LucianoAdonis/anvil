//! The standardized suites. Prompts are generated deterministically so every machine and engine
//! gets byte-identical input for a given scenario.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Scenario {
    pub id: String,
    pub description: String,
    /// Approximate prompt size in tokens (4 characters per token).
    pub prompt_tokens: u32,
    pub max_tokens: u32,
    /// Requests in flight at once.
    pub concurrency: u32,
    /// Measured rounds (each round sends `concurrency` requests).
    pub repeats: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Suite {
    pub id: String,
    pub name: String,
    pub description: String,
    pub scenarios: Vec<Scenario>,
}

fn sc(id: &str, description: &str, prompt_tokens: u32, max_tokens: u32, concurrency: u32, repeats: u32) -> Scenario {
    Scenario { id: id.into(), description: description.into(), prompt_tokens, max_tokens, concurrency, repeats }
}

pub fn suites() -> Vec<Suite> {
    vec![
        Suite {
            id: "quick".into(),
            name: "Quick".into(),
            description: "About a minute: short chat, a 4K prompt, and two parallel requests.".into(),
            scenarios: vec![
                sc("chat", "Short prompt, 256 tokens out", 64, 256, 1, 3),
                sc("prefill-4k", "4K-token prompt, 128 tokens out", 4096, 128, 1, 2),
                sc("parallel-2", "Two short requests at once", 64, 256, 2, 2),
            ],
        },
        Suite {
            id: "standard".into(),
            name: "Standard".into(),
            description: "A few minutes: decode, 4K and 16K prefill, long output, 4 parallel requests.".into(),
            scenarios: vec![
                sc("chat", "Short prompt, 256 tokens out", 64, 256, 1, 5),
                sc("long-output", "Short prompt, 1024 tokens out", 64, 1024, 1, 3),
                sc("prefill-4k", "4K-token prompt, 128 tokens out", 4096, 128, 1, 3),
                sc("prefill-16k", "16K-token prompt, 128 tokens out", 16384, 128, 1, 2),
                sc("parallel-4", "Four short requests at once", 64, 256, 4, 3),
            ],
        },
        Suite {
            id: "deep".into(),
            name: "Deep".into(),
            description: "Ten minutes or more: adds 32K prefill and 8 parallel requests. Needs about 36K of context per request.".into(),
            scenarios: vec![
                sc("chat", "Short prompt, 256 tokens out", 64, 256, 1, 8),
                sc("long-output", "Short prompt, 2048 tokens out", 64, 2048, 1, 3),
                sc("prefill-4k", "4K-token prompt, 128 tokens out", 4096, 128, 1, 3),
                sc("prefill-16k", "16K-token prompt, 128 tokens out", 16384, 128, 1, 3),
                sc("prefill-32k", "32K-token prompt, 128 tokens out", 32768, 128, 1, 2),
                sc("parallel-4", "Four short requests at once", 64, 256, 4, 3),
                sc("parallel-8", "Eight short requests at once", 64, 256, 8, 2),
            ],
        },
    ]
}

pub fn suite(id: &str) -> Option<Suite> {
    suites().into_iter().find(|s| s.id == id)
}

/// The parallel-slot sweep: short requests at each concurrency level, one scenario per level
/// (`parallel-1`, `parallel-2`, ...). Levels are cleaned (1..=64, sorted, unique).
pub fn parallel_sweep(levels: &[u32]) -> Suite {
    let mut l: Vec<u32> = levels.iter().copied().filter(|n| (1..=64).contains(n)).collect();
    l.sort_unstable();
    l.dedup();
    if l.is_empty() {
        l = vec![1, 2, 4, 8];
    }
    Suite {
        id: "parallel-sweep".into(),
        name: "Parallel sweep".into(),
        description: format!("Short requests {} at a time: total throughput against concurrency.", l.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(", ")),
        scenarios: l
            .iter()
            .map(|&n| sc(&format!("parallel-{n}"), &format!("{n} short request{} at once", if n == 1 { "" } else { "s" }), 64, 256, n, if n == 1 { 3 } else { 2 }))
            .collect(),
    }
}

/// The largest per-request context a suite needs (prompt + output), with 10% headroom.
pub fn context_needed(s: &Suite) -> u32 {
    s.scenarios.iter().map(|x| x.prompt_tokens + x.max_tokens).max().unwrap_or(0) * 11 / 10
}

const CORPUS: &[&str] = &[
    "The archive kept its records in long rows of numbered drawers.",
    "Each drawer held cards that described a shipment, its weight, and the dock where it landed.",
    "Clerks wrote the cards by hand and checked them twice before filing.",
    "In winter the harbor froze near the eastern piers, so ships waited offshore.",
    "The ledger for that season shows delays of four to nine days.",
    "Grain, timber and wool made up most of the cargo, with some machine parts from inland foundries.",
    "A new crane arrived in the spring and cut unloading time almost in half.",
    "The harbor master noted that the crane needed two operators and a mechanic on every shift.",
];

/// A deterministic prompt of roughly `tokens` tokens. `salt` makes each request distinct so no
/// engine can serve it from a prompt cache. The text asks for a summary so models answer in prose.
pub fn prompt(tokens: u32, salt: u32) -> String {
    let target_chars = (tokens.max(16) as usize) * 4;
    let mut s = format!("Request {salt}. Read the notes below, then write a detailed summary of them.\n\n");
    let mut i = salt as usize;
    while s.len() < target_chars {
        s.push_str(CORPUS[i % CORPUS.len()]);
        s.push(' ');
        if i % 5 == 4 {
            s.push_str(&format!("(note {})\n", i));
        }
        i += 1;
    }
    s.truncate(target_chars);
    s.push_str("\n\nSummary:");
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suites_exist_and_ids_are_unique() {
        let all = suites();
        assert_eq!(all.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["quick", "standard", "deep"]);
        for s in &all {
            let mut ids: Vec<_> = s.scenarios.iter().map(|x| &x.id).collect();
            ids.sort();
            ids.dedup();
            assert_eq!(ids.len(), s.scenarios.len());
        }
        assert!(suite("quick").is_some());
        assert!(suite("nope").is_none());
    }

    #[test]
    fn prompts_are_deterministic_and_sized() {
        assert_eq!(prompt(4096, 1), prompt(4096, 1));
        assert_ne!(prompt(64, 1), prompt(64, 2));
        let p = prompt(4096, 7);
        let approx = p.len() / 4;
        assert!((4000..4200).contains(&approx), "{approx}");
    }

    #[test]
    fn sweep_levels() {
        let s = parallel_sweep(&[8, 1, 4, 2, 2, 0]);
        assert_eq!(s.scenarios.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["parallel-1", "parallel-2", "parallel-4", "parallel-8"]);
        assert_eq!(s.scenarios[3].concurrency, 8);
        assert_eq!(parallel_sweep(&[]).scenarios.len(), 4);
    }

    #[test]
    fn context_for_suites() {
        assert_eq!(context_needed(&suite("quick").unwrap()), (4096 + 128) * 11 / 10);
    }
}

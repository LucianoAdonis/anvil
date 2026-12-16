//! What a llama-server build accepts, read from its own `--help`.
//!
//! llama.cpp renames and removes flags between builds: the speculative decoding flags moved to
//! `--spec-*` (b9000; `--draft-max` and `--draft-min` now fail with "the argument has been
//! removed"), and `--load-mode` replaced `--mlock` and `--no-mmap` (added as an alternative by
//! b10240, the old flags refused since b11100). A profile written for one build can stop another
//! from starting, so Anvil reads the installed build's help once (the caller caches it by path
//! and modification time), spells the flags it builds the way that build does, and warns about
//! raw arguments the build does not know.
//!
//! The help format, checked against llama.cpp's `common/arg.cpp` (`common_arg::to_string`) on
//! 2026-12-06: each option starts at column 0 with its spellings joined by ", " and an optional
//! value hint, padded to column 40; the description continues on lines indented by 40 spaces.
//! Section headers look like `----- common params -----`. Removed flags are still listed, with a
//! description that starts "the argument has been removed. use ...".
//!
//! Log levels: current builds (b12359 checked on a Mac on 2026-12-06) log at level 3 ("info") by
//! default and print the load details (layers offloaded, context, KV cache type, flash attention,
//! buffer sizes, what `--fit` changed) only at level 4, which their help calls "trace". Older
//! builds printed those at their default level. Anvil reads the details from the console, so it
//! starts builds whose `-lv` help lists a trace level with `-lv 4`.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

/// The flags a llama-server build lists in `--help`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct HelpFlags {
    /// Every spelling the build lists, removed ones included (`-c`, `--ctx-size`).
    pub flags: BTreeSet<String>,
    /// Flags the build lists only to refuse them, with its advice ("use --spec-draft-n-max or
    /// --spec-ngram-mod-n-max").
    pub removed: BTreeMap<String, String>,
    /// The build's `-lv` levels include "4: trace": its default level hides the load details.
    #[serde(default)]
    pub trace_level: bool,
    /// The spellings of each option that has more than one, as the help lists them together
    /// (`-c`, `--ctx-size`): one option, whichever spelling a profile uses.
    #[serde(default)]
    pub groups: Vec<Vec<String>>,
    /// The values the build lists for `-ctk` ("allowed values: f32, f16, ..."), empty when the
    /// help has no such line.
    #[serde(default)]
    pub cache_types: Vec<String>,
}

impl HelpFlags {
    /// Parse `llama-server --help` output. Lines that are not option lines are skipped, so
    /// banners, usage examples and log lines around the help do no harm.
    pub fn parse(text: &str) -> HelpFlags {
        let mut out = HelpFlags::default();
        // The option being read and its description so far.
        let mut current: Vec<String> = Vec::new();
        let mut description = String::new();
        let finish = |names: &mut Vec<String>, desc: &mut String, out: &mut HelpFlags| {
            if names.is_empty() {
                return;
            }
            let lower = desc.to_ascii_lowercase();
            let removed = lower.contains("the argument has been removed");
            if names.iter().any(|n| n == "-lv" || n == "--log-verbosity") && lower.contains("4: trace") {
                out.trace_level = true;
            }
            if names.iter().any(|n| n == "-ctk" || n == "--cache-type-k") {
                if let Some((_, rest)) = desc.split_once("allowed values:") {
                    let list = rest.split('(').next().unwrap_or("");
                    out.cache_types = list.split(',').map(|t| t.trim().to_string()).filter(|t| !t.is_empty() && !t.contains(' ')).collect();
                }
            }
            if names.len() > 1 {
                out.groups.push(names.clone());
            }
            let advice = desc
                .split_once("removed.")
                .map(|(_, rest)| rest.split("(env:").next().unwrap_or("").trim().trim_end_matches('.').trim().to_string())
                .unwrap_or_default();
            for n in names.drain(..) {
                if removed {
                    out.removed.insert(n.clone(), advice.clone());
                }
                out.flags.insert(n);
            }
            desc.clear();
        };
        for line in text.lines() {
            let line = line.trim_end_matches('\r');
            if line.starts_with(char::is_whitespace) {
                if !current.is_empty() {
                    description.push(' ');
                    description.push_str(line.trim());
                }
                continue;
            }
            finish(&mut current, &mut description, &mut out);
            let (names, rest) = option_names(line);
            if !names.is_empty() {
                current = names;
                description = rest;
            }
        }
        finish(&mut current, &mut description, &mut out);
        out
    }

    /// Whether the help listed anything (an empty result means the help could not be read).
    pub fn is_empty(&self) -> bool {
        self.flags.is_empty()
    }

    /// Whether the build takes `flag` (listed and not removed). `--flag=value` counts as `--flag`.
    pub fn accepts(&self, flag: &str) -> bool {
        let f = flag.split('=').next().unwrap_or(flag);
        self.flags.contains(f) && !self.removed.contains_key(f)
    }

    /// The spellings `flag` shares one option with, itself included, when the help lists them.
    pub fn same_option(&self, flag: &str) -> Option<&[String]> {
        self.groups.iter().find(|g| g.iter().any(|n| n == flag)).map(Vec::as_slice)
    }
}

/// The spellings at the start of an option line, and the rest of the line (the start of its
/// description). Spellings are joined by ", "; the first token without a trailing comma is the
/// last spelling.
fn option_names(line: &str) -> (Vec<String>, String) {
    let mut names = Vec::new();
    let mut rest = line;
    loop {
        let trimmed = rest.trim_start();
        let end = trimmed.find(char::is_whitespace).unwrap_or(trimmed.len());
        let token = &trimmed[..end];
        if !looks_like_flag(token.trim_end_matches(',')) {
            break;
        }
        names.push(token.trim_end_matches(',').to_string());
        rest = &trimmed[end..];
        if !token.ends_with(',') {
            break;
        }
    }
    if names.is_empty() {
        return (names, String::new());
    }
    // Skip the value hint (`N`, `[on|off]`, `<tensor name pattern>=<buffer type>,...`): the
    // description starts after the padding (two or more spaces), or on the next line.
    let desc = rest.split_once("  ").map(|(_, d)| d.trim().to_string()).unwrap_or_default();
    (names, desc)
}

/// `-x` or `--long-name`: one or two dashes, then a letter or digit. Excludes `-----` headers
/// and negative numbers such as `-1`.
pub fn looks_like_flag(token: &str) -> bool {
    let body = token.strip_prefix("--").or_else(|| token.strip_prefix('-'));
    match body {
        Some(b) => {
            let b = b.split('=').next().unwrap_or(b);
            !b.is_empty()
                && b.starts_with(|c: char| c.is_ascii_alphabetic() || (c.is_ascii_digit() && token.starts_with("--")))
                && b.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' || c == '+')
        }
        None => false,
    }
}

/// How a llama-server build spells the flags that were renamed (the speculative decoding flags
/// and the model loading mode), and whether it hides its load details below log level 4.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct LlamaNames {
    /// `--load-mode none|mlock|mmap+mlock` instead of `--no-mmap` and `--mlock`.
    pub load_mode: bool,
    /// `--spec-draft-model`, `--spec-draft-n-max`, `--spec-draft-n-min` instead of
    /// `--model-draft`, `--draft-max`, `--draft-min`.
    pub spec_draft: bool,
    /// Start it with `-lv 4` (its "trace" level), the level that prints what the load and
    /// `--fit` chose. Per request that adds about 25 lines to the console.
    #[serde(default)]
    pub trace_log: bool,
    /// Thinking Off as `--reasoning off` (the template default, which a client can still turn on
    /// per request with `chat_template_kwargs.enable_thinking`) instead of `--reasoning-budget 0`,
    /// which no client can undo. Matters in the router, where every tool shares one preset.
    #[serde(default)]
    pub reasoning_switch: bool,
}

impl LlamaNames {
    /// Current llama.cpp (checked against master on 2026-12-06, and b12359 on a Mac). Used when no
    /// help was read.
    pub const CURRENT: LlamaNames = LlamaNames { load_mode: true, spec_draft: true, trace_log: true, reasoning_switch: true };
    /// Builds before both renames, and llamafile, which documents (and still translates) the
    /// old spellings.
    pub const LEGACY: LlamaNames = LlamaNames { load_mode: false, spec_draft: false, trace_log: false, reasoning_switch: false };

    /// The spellings a build takes, from its help; the current ones when the help is empty.
    pub fn from_help(help: Option<&HelpFlags>) -> LlamaNames {
        match help.filter(|h| !h.is_empty()) {
            None => LlamaNames::CURRENT,
            Some(h) => LlamaNames { load_mode: h.accepts("--load-mode"), spec_draft: h.accepts("--spec-draft-n-max"), trace_log: h.trace_level && h.accepts("-lv"), reasoning_switch: h.accepts("--reasoning") },
        }
    }
}

impl Default for LlamaNames {
    fn default() -> Self {
        LlamaNames::CURRENT
    }
}

/// Renamed llama.cpp flags: the old spelling and the one that replaced it.
pub const RENAMED: &[(&str, &str)] = &[
    ("--draft", "--spec-draft-n-max"),
    ("--draft-n", "--spec-draft-n-max"),
    ("--draft-max", "--spec-draft-n-max"),
    ("--draft-min", "--spec-draft-n-min"),
    ("--draft-n-min", "--spec-draft-n-min"),
    ("--mlock", "--load-mode mmap+mlock"),
    ("--no-mmap", "--load-mode none"),
    ("--mmap", "--load-mode mmap"),
];

/// The arguments in a list that look like flags (`--x=1` gives `--x`), in order.
pub fn flags_in(args: &[String]) -> Vec<String> {
    args.iter().filter(|a| looks_like_flag(a)).map(|a| a.split('=').next().unwrap_or(a).to_string()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const HELP: &str = include_str!("../../tests/fixtures/engines/llama-server-help.txt");

    #[test]
    fn reads_every_spelling_of_an_option() {
        let h = HelpFlags::parse(HELP);
        for f in ["-c", "--ctx-size", "-np", "--parallel", "-ngl", "--gpu-layers", "--n-gpu-layers", "-ctk", "--cache-type-k", "-ncmoe", "--n-cpu-moe", "-cmoe", "--cpu-moe"] {
            assert!(h.accepts(f), "{f}");
        }
        // Negative spellings come after the positive ones on the same line.
        assert!(h.accepts("-cb") && h.accepts("--no-cont-batching") && h.accepts("-nocb"));
        // A value hint with spaces in it is not a flag, and neither is the description.
        assert!(h.accepts("-ot") && h.accepts("--override-tensor"));
        assert!(!h.flags.iter().any(|f| f.contains('<') || f == "-----"), "{:?}", h.flags);
        // An option whose spellings are too long for the padding has its description below.
        assert!(h.accepts("--spec-draft-model") && h.accepts("-md") && h.accepts("--model-draft"));
        assert!(h.accepts("--load-mode") && h.accepts("-lm"));
        assert!(h.accepts("--fit-target=2048"), "a --flag=value form counts as the flag");
    }

    #[test]
    fn removed_flags_are_listed_but_refused() {
        let h = HelpFlags::parse(HELP);
        assert!(h.flags.contains("--draft-max"));
        assert!(!h.accepts("--draft-max") && !h.accepts("--draft") && !h.accepts("--draft-min"));
        assert_eq!(h.removed.get("--draft-max").map(String::as_str), Some("use --spec-draft-n-max or --spec-ngram-mod-n-max"));
        assert!(!h.accepts("--mlock") && !h.flags.contains("--mlock"), "gone entirely in this build");
        assert!(!h.accepts("--made-up"));
    }

    #[test]
    fn spellings_follow_the_build() {
        let h = HelpFlags::parse(HELP);
        assert_eq!(LlamaNames::from_help(Some(&h)), LlamaNames::CURRENT);
        assert_eq!(LlamaNames::from_help(None), LlamaNames::CURRENT);
        assert_eq!(LlamaNames::from_help(Some(&HelpFlags::default())), LlamaNames::CURRENT, "unreadable help: current names");
        let old = HelpFlags::parse(
            "-md,   --model-draft FNAME                draft model for speculative decoding (default: unused)\n\
             --draft, --draft-n, --draft-max N       number of tokens to draft for speculative decoding (default: 16)\n\
             --mlock                                 force system to keep model in RAM rather than swapping or compressing\n\
             --mmap, --no-mmap                       whether to memory-map model\n",
        );
        assert_eq!(LlamaNames::from_help(Some(&old)), LlamaNames::LEGACY);
        assert!(old.accepts("--draft-max") && old.accepts("--no-mmap"));
    }

    #[test]
    fn a_build_that_hides_load_details_gets_its_trace_level() {
        let h = HelpFlags::parse(HELP);
        assert!(h.trace_level && LlamaNames::from_help(Some(&h)).trace_log, "b12359: 3 is info, 4 is trace");
        // An older build's -lv has no trace level: it printed the load details at its default.
        let old = HelpFlags::parse(
            "-lv,   --verbosity, --log-verbosity N   Set the verbosity threshold. Messages with a higher verbosity will be ignored.\n\
             --mlock                                 force system to keep model in RAM rather than swapping or compressing\n",
        );
        assert!(old.accepts("-lv") && !old.trace_level);
        assert!(!LlamaNames::from_help(Some(&old)).trace_log);
    }

    #[test]
    fn spellings_of_one_option_and_cache_types() {
        let h = HelpFlags::parse(HELP);
        let g = h.same_option("--n-gpu-layers").unwrap();
        assert!(g.iter().any(|n| n == "-ngl") && g.iter().any(|n| n == "--gpu-layers"));
        assert!(h.same_option("-ctk").unwrap().iter().any(|n| n == "--cache-type-k"));
        assert!(h.same_option("--made-up").is_none());
        assert!(h.cache_types.iter().any(|t| t == "q8_0") && h.cache_types.iter().any(|t| t == "iq4_nl"), "{:?}", h.cache_types);
        assert!(!h.cache_types.iter().any(|t| t.contains("default")));
    }

    #[test]
    fn flag_shapes() {
        for f in ["-c", "--ctx-size", "-ngl", "--spec-draft-n-max", "--x=1", "-ts"] {
            assert!(looks_like_flag(f), "{f}");
        }
        for f in ["-1", "-0.5", "-----", "--", "-", "value", "<x>", "--a b"] {
            assert!(!looks_like_flag(f), "{f}");
        }
        assert_eq!(flags_in(&["--top-k".into(), "20".into(), "-ts".into(), "3,1".into(), "--x=1".into(), "-1".into()]), vec!["--top-k", "-ts", "--x"]);
    }
}

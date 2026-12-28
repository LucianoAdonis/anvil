//! Command-line parsing: one command, its positional words, `--flag value` (or `--flag=value`)
//! options and `--switch`es, checked against what the command accepts. Unknown or misspelled
//! flags and missing values are errors, never silently ignored.

use std::collections::BTreeMap;

/// A parsed command line.
#[derive(Debug, Default, PartialEq)]
pub struct Cmd {
    /// The command word ("bench", "profiles", ...); empty when none was given.
    pub name: String,
    /// Words after the command that are not flags or flag values.
    pub positional: Vec<String>,
    /// `--flag value` options, by name without the dashes.
    pub values: BTreeMap<String, String>,
    /// `--switch`es that were present, without the dashes.
    pub switches: Vec<String>,
}

impl Cmd {
    pub fn get(&self, name: &str) -> Option<String> {
        self.values.get(name).cloned()
    }

    pub fn has(&self, name: &str) -> bool {
        self.switches.iter().any(|s| s == name)
    }

    pub fn arg(&self, i: usize) -> Option<&str> {
        self.positional.get(i).map(String::as_str)
    }
}

/// Flags that take a value, and switches, per command.
fn spec(cmd: &str) -> Option<(&'static [&'static str], &'static [&'static str])> {
    Some(match cmd {
        "hw" | "installed" | "models" | "suites" | "preflight" | "engines" => (&[], &["json"]),
        "audit" => (&[], &["json", "gate"]),
        "storage" => (&["read", "write"], &["yes", "json"]),
        "info" => (&["context", "kv"], &[]),
        "bench" => (&["url", "model", "suite", "thinking", "profile"], &["json"]),
        "results" => (&[], &["json"]),
        "study" => (&[], &["pairs", "json", "gate"]),
        "change" => (&["intent", "first-ms", "reply-ms", "min-tps", "meet"], &["json", "gate"]),
        "targets" => (&["first-ms", "reply-ms", "min-tps", "meet", "scenario"], &["json", "gate"]),
        "capacity" => (&["p95", "wall", "fairness", "min-tps", "require-agents"], &["json"]),
        "report" => (&["vs"], &["baseline", "series", "json", "gate"]),
        "repeat" => (&["port", "expect-build", "expect-slots"], &["yes", "json"]),
        "profiles" => (&[], &["json", "toml", "cmd"]),
        "share" => (&["url"], &["yes"]),
        "community" => (&["model", "url"], &["json"]),
        "run" => (&["url", "model", "profile", "thinking", "suite", "levels", "turns", "passes", "label"], &["json"]),
        "build" => (&["tier"], &[]),
        "mcp" => (&[], &["read-only"]),
        "tune" => (&["goal", "server", "profile", "draft", "context", "agents", "trials", "minutes", "save"], &["json"]),
        _ => return None,
    })
}

/// The thinking states a run can record.
pub const THINKING: [&str; 3] = ["off", "on", "default"];

/// Parse `args` (without the program name). Help and version are handled before this.
pub fn parse(args: &[String]) -> Result<Cmd, String> {
    let mut cmd = Cmd::default();
    let Some(first) = args.first() else { return Ok(cmd) };
    cmd.name = first.clone();
    let (values, switches) = spec(first).ok_or_else(|| format!("unknown command: {first}"))?;
    let mut i = 1;
    while i < args.len() {
        let a = &args[i];
        if let Some(rest) = a.strip_prefix("--") {
            let (name, inline) = match rest.split_once('=') {
                Some((n, v)) => (n, Some(v.to_string())),
                None => (rest, None),
            };
            if values.contains(&name) {
                let v = match inline {
                    Some(v) => v,
                    None => {
                        i += 1;
                        args.get(i).filter(|v| !v.starts_with("--")).cloned().ok_or_else(|| format!("--{name} needs a value"))?
                    }
                };
                if v.is_empty() {
                    return Err(format!("--{name} needs a value"));
                }
                cmd.values.insert(name.to_string(), v);
            } else if switches.contains(&name) {
                if inline.is_some() {
                    return Err(format!("--{name} takes no value"));
                }
                cmd.switches.push(name.to_string());
            } else {
                let mut known: Vec<&str> = values.iter().chain(switches.iter()).copied().collect();
                known.sort_unstable();
                return Err(if known.is_empty() {
                    format!("{}: unknown flag --{name} (it takes none)", cmd.name)
                } else {
                    format!("{}: unknown flag --{name} (known: {})", cmd.name, known.iter().map(|k| format!("--{k}")).collect::<Vec<_>>().join(", "))
                });
            }
        } else {
            cmd.positional.push(a.clone());
        }
        i += 1;
    }
    if let Some(t) = cmd.values.get("thinking") {
        if !THINKING.contains(&t.as_str()) {
            return Err(format!("--thinking must be off, on or default, not {t}"));
        }
    }
    Ok(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(line: &str) -> Result<Cmd, String> {
        parse(&line.split_whitespace().map(String::from).collect::<Vec<_>>())
    }

    #[test]
    fn values_switches_and_positionals() {
        let c = p("bench --suite deep --thinking=on --json").unwrap();
        assert_eq!(c.name, "bench");
        assert_eq!(c.get("suite").as_deref(), Some("deep"));
        assert_eq!(c.get("thinking").as_deref(), Some("on"), "--flag=value is accepted");
        assert!(c.has("json"));
        let c = p("report r1 --vs r2").unwrap();
        assert_eq!((c.arg(0), c.get("vs").as_deref()), (Some("r1"), Some("r2")));
        let c = p("profiles show qwen --toml").unwrap();
        assert_eq!(c.positional, ["show", "qwen"]);
        assert!(c.has("toml"));
        assert_eq!(p("").unwrap(), Cmd::default());
    }

    #[test]
    fn a_code_check_takes_passes() {
        assert_eq!(p("run code-check --model m --passes 3").unwrap().get("passes").as_deref(), Some("3"));
    }

    #[test]
    fn mistakes_are_errors_not_ignored() {
        assert!(p("bench --suit deep").unwrap_err().contains("unknown flag --suit"));
        assert!(p("bench --suite").unwrap_err().contains("--suite needs a value"));
        assert!(p("bench --suite --json").unwrap_err().contains("needs a value"), "a flag is not a value");
        assert!(p("bench --suite=").unwrap_err().contains("needs a value"));
        assert!(p("bench --thinking bogus").unwrap_err().contains("off, on or default"));
        assert!(p("run quality --json=yes").unwrap_err().contains("takes no value"));
        assert!(p("frobnicate").unwrap_err().contains("unknown command"));
        assert!(p("build --json").unwrap_err().contains("known: --tier"));
    }
}

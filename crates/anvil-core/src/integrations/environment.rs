//! Compare pasted assignments with a client's expected environment. Never evaluate
//! shell syntax, return pasted input, or compare a supplied credential to a key.
use super::EnvVar;
use crate::{Error, Result};
use serde::Serialize;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Match,
    Different,
    Missing,
    Repeated,
    Unverified,
    Present,
    Empty,
}

#[derive(Debug, Serialize)]
pub struct Entry {
    pub name: String,
    pub state: State,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub entries: Vec<Entry>,
    pub ignored: usize,
}

/// Accept ordinary name=value lines and the literal shell assignments emitted
/// by the generator. Dynamic or mixed shell expressions are intentionally opaque.
fn literal(text: &str, ps: bool, export: bool) -> Option<String> {
    if text.starts_with('\'') {
        let body = text.strip_prefix('\'')?.strip_suffix('\'')?;
        let escape = if ps { "''" } else { "'\\''" };
        if body.split(escape).any(|part| part.contains('\'')) {
            return None;
        }
        return Some(body.replace(escape, "'"));
    }
    if text.starts_with('"') {
        let body = text.strip_prefix('"')?.strip_suffix('"')?;
        if body.contains(['"', '\\', '$', '`']) {
            return None;
        }
        return Some(body.to_string());
    }
    if (ps || export) && !text.chars().all(|c| c.is_ascii_alphanumeric() || "-._/:".contains(c)) {
        return None;
    }
    Some(text.to_string())
}

pub fn examine(vars: &[EnvVar], text: &str) -> Result<Report> {
    if text.len() > 128 * 1024 {
        return Err(Error::Invalid("Paste up to 128 KiB of environment assignments.".into()));
    }
    if vars.is_empty() {
        return Err(Error::Invalid("This client has no environment settings to check.".into()));
    }
    let mut entries: Vec<_> = vars
        .iter()
        .map(|v| Entry {
            name: v.name.clone(),
            state: State::Missing,
        })
        .collect();
    let mut ignored = 0;
    for line in text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
    {
        let Some((key, value)) = line.split_once('=') else {
            ignored += 1;
            continue;
        };
        let key = key.trim();
        let ps = key.get(..5).is_some_and(|s| s.eq_ignore_ascii_case("$env:"));
        let export = key.starts_with("export ");
        let name = if ps {
            &key[5..]
        } else {
            key.strip_prefix("export ").unwrap_or(key).trim()
        };
        let Some(i) = vars.iter().position(|v| v.name == name) else {
            ignored += 1;
            continue;
        };
        let entry = &mut entries[i];
        if entry.state != State::Missing {
            entry.state = State::Repeated;
            continue;
        }
        let secret = name.ends_with("_KEY") || name.ends_with("_KEYS") || name.ends_with("_TOKEN");
        entry.state = match literal(value.trim(), ps, export) {
            None => State::Unverified,
            Some(v) if v.trim().is_empty() => State::Empty,
            Some(_) if secret => State::Present,
            Some(v) if v == vars[i].value => State::Match,
            _ => State::Different,
        };
    }
    Ok(Report { entries, ignored })
}

#[cfg(test)]
mod tests {
    use super::super::{env, shell_files};
    use super::*;
    use State::*;

    #[test]
    fn literal_shell_values_round_trip_without_interpretation() {
        let vars = [env("NAME", "local's model $one"), env("API_KEY", "private")];
        for f in shell_files(&vars, None) {
            let report = examine(&vars, &f.content).unwrap();
            assert_eq!(report.entries[0].state, Match);
            assert_eq!(report.entries[1].state, Present);
            assert_eq!(report.ignored, 0);
        }
    }

    #[test]
    fn distinguishes_duplicate_empty_dynamic_and_foreign_entries_without_echoing_them() {
        let vars = [
            env("URL", "local"),
            env("MODEL", "m"),
            env("MY_TOKEN", "placeholder"),
            env("MISSING", "missing"),
            env("EMPTY", "empty"),
            env("OTHER", "other"),
        ];
        let text = "URL=local\nURL=changed\nMODEL=outsider\nMY_TOKEN=private-value\nEMPTY=''\nexport OTHER=$MY_VALUE\nEXTRA_FIELD=secret\n# note\nignored";
        let report = examine(&vars, text).unwrap();
        let expected = [Repeated, Different, Present, Missing, Empty, Unverified];
        for (entry, state) in report.entries.iter().zip(expected) {
            assert_eq!(entry.state, state);
        }
        assert_eq!(report.ignored, 2);
        let encoded = serde_json::to_string(&report).unwrap();
        for hidden in [
            "private-value",
            "secret",
            "EXTRA_FIELD",
            "MY_VALUE",
            "outsider",
            "placeholder",
        ] {
            assert!(!encoded.contains(hidden));
        }
    }

    #[test]
    fn refuses_oversize_input_and_empty_specs() {
        assert!(examine(&[env("name", "v")], &"x".repeat(128 * 1024 + 1)).is_err());
        assert!(examine(&[], "x").is_err());
    }
}

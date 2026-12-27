//! Local, deterministic checks for replies supplied by the user. There is no
//! generation step and no I/O. The report contains only counts and fixed labels.
//! Literal rule values stay in the separate, explicitly portable recipe.
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt::Write;

const MAX_CASES: usize = 40;
const MAX_RULES: usize = 12;
const MAX_TEXT: usize = 32_768;
const MAX_LITERAL: usize = 1024;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Expected,
    Contains,
    Excludes,
    StartsWith,
    MaxChars,
    Object,
    Field,
    StringAt,
}

impl Kind {
    fn label(self) -> &'static str {
        match self {
            Self::Expected => "Exact answer",
            Self::Contains => "Required text",
            Self::Excludes => "Forbidden text",
            Self::StartsWith => "Prefix",
            Self::MaxChars => "Character limit",
            Self::Object => "JSON object",
            Self::Field => "JSON field",
            Self::StringAt => "JSON string value",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub pointer: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub value: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Recipe {
    pub version: u8,
    pub rules: Vec<Rule>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Case {
    pub baseline: Option<String>,
    pub candidate: Option<String>,
    pub expected: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub recipe: Recipe,
    pub cases: Vec<Case>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Passed,
    Empty,
    Different,
    MissingText,
    Forbidden,
    Prefix,
    TooLong,
    InvalidJson,
    WrongType,
    MissingField,
}

#[derive(Debug, Serialize)]
pub struct Row {
    /// None means the reply is missing. A supplied blank string fails every check.
    pub baseline: Option<Vec<Outcome>>,
    pub candidate: Option<Vec<Outcome>>,
}

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
pub struct Counts {
    pub baseline_n: usize,
    pub baseline_pass: usize,
    pub candidate_n: usize,
    pub candidate_pass: usize,
    pub both_pass: usize,
    pub both_fail: usize,
    pub gained: usize,
    pub lost: usize,
}

impl Counts {
    fn add(&mut self, baseline: Option<bool>, candidate: Option<bool>) {
        self.baseline_n += usize::from(baseline.is_some());
        self.candidate_n += usize::from(candidate.is_some());
        self.baseline_pass += usize::from(baseline == Some(true));
        self.candidate_pass += usize::from(candidate == Some(true));
        match (baseline, candidate) {
            (Some(true), Some(true)) => self.both_pass += 1,
            (Some(false), Some(false)) => self.both_fail += 1,
            (Some(false), Some(true)) => self.gained += 1,
            (Some(true), Some(false)) => self.lost += 1,
            _ => {}
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub overall: Counts,
    pub per_rule: Vec<Counts>,
    pub rows: Vec<Row>,
    /// Safe to preview separately from the recipe. Excludes all user-entered text.
    pub markdown: String,
}

fn validate(recipe: &Recipe) -> Result<()> {
    if recipe.version != 1 || !(1..=MAX_RULES).contains(&recipe.rules.len()) {
        return Err(Error::Invalid("Use version 1 and between 1 and 12 rules.".into()));
    }
    for (i, r) in recipe.rules.iter().enumerate() {
        let fail = |text: &str| Error::Invalid(format!("Rule {}. {text}", i + 1));
        if recipe.rules[..i].contains(r) {
            return Err(fail("Remove the duplicate rule."));
        }
        let field = matches!(r.kind, Kind::Field | Kind::StringAt);
        if field {
            if !r.pointer.starts_with('/') || r.pointer.len() > 256 || r.pointer.split('~').skip(1).any(|s| !s.starts_with(['0', '1'])) {
                return Err(fail("Use a JSON Pointer starting with / and up to 256 bytes. Escape ~ as ~0 and / as ~1."));
            }
        } else if !r.pointer.is_empty() {
            return Err(fail("This rule does not accept a JSON Pointer."));
        }
        if r.value.chars().count() > MAX_LITERAL {
            return Err(fail("Keep rule text to 1,024 characters."));
        }
        match r.kind {
            Kind::MaxChars if !r.value.bytes().all(|b| b.is_ascii_digit()) || !matches!(r.value.parse::<usize>(), Ok(1..=MAX_TEXT)) => {
                return Err(fail("Use a character limit from 1 to 32,768."));
            }
            Kind::Contains | Kind::Excludes | Kind::StartsWith if r.value.is_empty() => return Err(fail("Enter the text to check.")),
            Kind::Field | Kind::Expected | Kind::Object if !r.value.is_empty() => return Err(fail("This rule takes no text.")),
            _ => {}
        }
    }
    Ok(())
}

fn validate_case(c: &Case, n: usize) -> Result<()> {
    if c.baseline.is_none() && c.candidate.is_none() {
        return Err(Error::Invalid(format!("Case {n} needs at least one reply.")));
    }
    if [&c.baseline, &c.candidate, &c.expected].into_iter().flatten().any(|s| s.chars().count() > MAX_TEXT) {
        return Err(Error::Invalid(format!("Case {n} exceeds the 32,768 character limit per field.")));
    }
    Ok(())
}

/// Never reflect rejected JSON, prompt text or arbitrary field names in errors.
pub fn parse_recipe(text: &str) -> Result<Recipe> {
    let invalid = || Error::Invalid("Use a versioned recipe JSON object up to 128 KiB with only check definitions.".into());
    if text.len() > 128 * 1024 {
        return Err(invalid());
    }
    // Serde also accepts positional arrays for structs. Require named fields
    // so an older or hand-edited recipe cannot silently swap rule arguments.
    let raw: Value = serde_json::from_str(text).map_err(|_| invalid())?;
    if !raw.get("rules").and_then(Value::as_array).is_some_and(|rules| rules.iter().all(Value::is_object)) {
        return Err(invalid());
    }
    let recipe = serde_json::from_str(text).map_err(|_| invalid())?;
    validate(&recipe)?;
    Ok(recipe)
}

/// One object per nonblank line. The input is accepted as a whole or rejected as a whole.
pub fn parse_cases(text: &str) -> Result<Vec<Case>> {
    if text.len() > 4 * 1024 * 1024 {
        return Err(Error::Invalid("Keep the case list under 4 MiB.".into()));
    }
    let mut cases = vec![];
    for (i, line) in text.lines().enumerate().filter(|(_, s)| !s.trim().is_empty()) {
        let n = i + 1;
        if cases.len() == MAX_CASES {
            return Err(Error::Invalid("Use at most 40 cases.".into()));
        }
        let c: Case = serde_json::from_str(line).map_err(|_| Error::Invalid(format!(
            "Line {n} needs a JSON object with only baseline, candidate and expected strings or null."
        )))?;
        if !line.trim_start().starts_with('{') {
            return Err(Error::Invalid(format!("Line {n} needs a JSON object.")));
        }
        validate_case(&c, n)?;
        cases.push(c);
    }
    if cases.is_empty() {
        return Err(Error::Invalid("Enter at least one line of JSON.".into()));
    }
    Ok(cases)
}

// serde_json::Value normally keeps the last duplicate key. For an output
// contract a contradictory field must not silently pass. Keep string values
// and structure, since all other primitive types have the same semantics here.
struct Output(Value);

impl<'de> Deserialize<'de> for Output {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct Strict;
        impl<'de> serde::de::Visitor<'de> for Strict {
            type Value = Output;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("JSON without duplicate keys")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> std::result::Result<Output, A::Error> {
                let mut out = serde_json::Map::new();
                while let Some((key, value)) = map.next_entry::<String, Output>()? {
                    if out.insert(key, value.0).is_some() {
                        return Err(serde::de::Error::custom("duplicate field"));
                    }
                }
                Ok(Output(Value::Object(out)))
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Output, A::Error> {
                let mut out = vec![];
                while let Some(value) = seq.next_element::<Output>()? {
                    out.push(value.0);
                }
                Ok(Output(Value::Array(out)))
            }
            fn visit_str<E>(self, value: &str) -> std::result::Result<Output, E> {
                Ok(Output(Value::String(value.into())))
            }
            fn visit_bool<E>(self, _: bool) -> std::result::Result<Output, E> { Ok(Output(Value::Null)) }
            fn visit_i64<E>(self, _: i64) -> std::result::Result<Output, E> { Ok(Output(Value::Null)) }
            fn visit_u64<E>(self, _: u64) -> std::result::Result<Output, E> { Ok(Output(Value::Null)) }
            fn visit_f64<E>(self, _: f64) -> std::result::Result<Output, E> { Ok(Output(Value::Null)) }
            fn visit_unit<E>(self) -> std::result::Result<Output, E> { Ok(Output(Value::Null)) }
        }
        deserializer.deserialize_any(Strict)
    }
}

fn assess(text: &str, expected: Option<&str>, rules: &[Rule]) -> Vec<Outcome> {
    use Outcome::*;
    if text.trim().is_empty() {
        return vec![Empty; rules.len()];
    }
    let json = rules.iter().any(|r| matches!(r.kind, Kind::Object | Kind::Field | Kind::StringAt))
        .then(|| serde_json::from_str::<Output>(text).ok().map(|v| v.0)).flatten();
    let check = |r: &Rule| match r.kind {
        Kind::Expected if Some(text) != expected => Different,
        Kind::Contains if !text.contains(&r.value) => MissingText,
        Kind::Excludes if text.contains(&r.value) => Forbidden,
        Kind::StartsWith if !text.starts_with(&r.value) => Prefix,
        Kind::MaxChars if text.chars().count() > r.value.parse::<usize>().unwrap_or(0) => TooLong,
        Kind::Object | Kind::Field | Kind::StringAt => {
            let Some(root) = &json else { return InvalidJson };
            if !root.is_object() {
                return WrongType;
            }
            if r.kind == Kind::Object {
                return Passed;
            }
            match root.pointer(&r.pointer) {
                None => MissingField,
                Some(_) if r.kind == Kind::Field => Passed,
                Some(Value::String(s)) if *s == r.value => Passed,
                Some(Value::String(_)) => Different,
                _ => WrongType,
            }
        }
        _ => Passed,
    };
    rules.iter().map(check).collect()
}

fn summary(rules: &[Rule], counts: &Counts, per_rule: &[Counts], cases: usize) -> String {
    // Fixed labels and numeric counts only. A user's literal rule or JSON pointer
    // may include private information, even when the reply itself is harmless.
    let mut out = format!("# Response checks v1\n\n{cases} cases. Counts use supplied replies only. Missing replies are excluded. Blank replies fail.\n\n");
    out.push_str("| Check | Baseline passed / supplied | Candidate passed / supplied | Both pass | Gained | Lost | Both fail |\n");
    out.push_str("| --- | ---: | ---: | ---: | ---: | ---: | ---: |\n");
    let mut row = |label: &str, c: &Counts| {
        let _ = writeln!(out, "| {label} | {} / {} | {} / {} | {} | {} | {} | {} |", c.baseline_pass, c.baseline_n, c.candidate_pass, c.candidate_n, c.both_pass, c.gained, c.lost, c.both_fail);
    };
    row("All checks", counts);
    for (i, (rule, c)) in rules.iter().zip(per_rule).enumerate() {
        row(&format!("{}. {}", i + 1, rule.kind.label()), c);
    }
    out.push_str("\nChanges count only cases with both replies. These checks describe supplied outputs. They cannot establish general model quality or verify generation settings.\n");
    out
}

/// Compare only supplied pairs. Never infer a gain from a missing baseline.
pub fn evaluate(req: &Request) -> Result<Report> {
    validate(&req.recipe)?;
    let rules = &req.recipe.rules;
    if !(1..=MAX_CASES).contains(&req.cases.len()) {
        return Err(Error::Invalid("Use 1 to 40 cases.".into()));
    }
    let mut overall = Counts::default();
    let mut per_rule = (0..rules.len()).map(|_| Counts::default()).collect::<Vec<_>>();
    let mut rows = Vec::with_capacity(req.cases.len());
    for (i, c) in req.cases.iter().enumerate() {
        validate_case(c, i + 1)?;
        if rules.iter().any(|r| r.kind == Kind::Expected) && c.expected.as_deref().is_none_or(|s| s.trim().is_empty()) {
            return Err(Error::Invalid(format!("Case {} needs an expected answer for exact matching.", i + 1)));
        }
        let score = |text: &String| assess(text, c.expected.as_deref(), rules);
        let before = c.baseline.as_ref().map(score);
        let after = c.candidate.as_ref().map(score);
        let all = |scores: &Vec<Outcome>| scores.iter().all(|s| *s == Outcome::Passed);
        overall.add(before.as_ref().map(all), after.as_ref().map(all));
        for (j, counts) in per_rule.iter_mut().enumerate() {
            counts.add(before.as_ref().map(|s| s[j] == Outcome::Passed), after.as_ref().map(|s| s[j] == Outcome::Passed));
        }
        rows.push(Row { baseline: before, candidate: after });
    }
    let markdown = summary(rules, &overall, &per_rule, rows.len());
    Ok(Report { overall, per_rule, rows, markdown })
}
#[cfg(test)]
mod tests {
    use super::*;
    use Outcome::*;

    fn rule(kind: Kind, pointer: &str, value: &str) -> Rule {
        Rule { kind, pointer: pointer.into(), value: value.into() }
    }

    fn example() -> Request {
        let recipe = Recipe { version: 1, rules: vec![rule(Kind::Expected, "", ""), rule(Kind::Excludes, "", "leak")] };
        let cases = parse_cases(r#"{"baseline":"ok","candidate":"ok","expected":"ok"}
            {"baseline":"wrong","candidate":"ok","expected":"ok"}
            {"baseline":"ok","candidate":"leak","expected":"ok"}
            {"baseline":" ","candidate":"","expected":"ok"}
            {"candidate":"ok","expected":"ok"}
            {"baseline":"leak","expected":"ok"}"#).unwrap();
        Request { recipe, cases }
    }

    #[test]
    fn complete_pairs_are_counted_separately_and_missing_never_becomes_a_gain() {
        let report = evaluate(&example()).unwrap();
        assert_eq!(report.overall, Counts {
            baseline_n: 5, baseline_pass: 2, candidate_n: 5, candidate_pass: 3,
            both_pass: 1, both_fail: 1, gained: 1, lost: 1,
        });
        assert_eq!(report.per_rule[0], report.overall);
        assert_eq!((report.per_rule[1].gained, report.per_rule[1].lost), (0, 1));
        assert_eq!(report.rows[3].candidate, Some(vec![Empty; 2]));
        assert!(report.rows[4].baseline.is_none());
    }

    #[test]
    fn literals_keep_case_and_whitespace_and_count_unicode_scalars() {
        let rules = [
            rule(Kind::Expected, "", ""), rule(Kind::Contains, "", "A."), rule(Kind::Excludes, "", "[x]"),
            rule(Kind::StartsWith, "", "A"), rule(Kind::MaxChars, "", "3"),
        ];
        assert_eq!(assess("A.🐝", Some("A.🐝"), &rules), vec![Passed; 5]);
        assert_eq!(assess(" a.[x]", Some("a.[x]"), &rules), vec![Different, MissingText, Forbidden, Prefix, TooLong]);
    }

    #[test]
    fn object_contracts_distinguish_invalid_missing_null_and_wrong_types() {
        let rules = [
            rule(Kind::Object, "", ""), rule(Kind::Field, "/a~1b/0/~0", ""), rule(Kind::StringAt, "/a~1b/0/~0", "yes"),
        ];
        assert_eq!(assess(r#"{"a/b":[{"~":"yes"}]}"#, None, &rules), vec![Passed; 3]);
        assert_eq!(assess("[]", None, &rules), vec![WrongType; 3]);
        assert_eq!(assess("{}", None, &rules), vec![Passed, MissingField, MissingField]);
        for raw in ["null", "true", "12", "2.1", "{}", "[]"] {
            let val = r#"{"a/b":[{"~":VALUE}]}"#.replace("VALUE", raw);
            assert_eq!(assess(&val, None, &rules), vec![Passed, Passed, WrongType]);
        }
        for raw in ["error", "{} {}", "```json\n{}\n```", r#"{"a/b":[{"~":"no","~":"yes"}]}"#] {
            assert_eq!(assess(raw, None, &rules), vec![InvalidJson; 3]);
        }
    }

    #[test]
    fn recipes_round_trip_without_cases_and_fail_closed_on_bad_fields() {
        let mut req = example();
        let text = serde_json::to_string(&req.recipe).unwrap();
        assert_eq!(parse_recipe(&text).unwrap().rules, req.recipe.rules);
        assert!(parse_recipe(&serde_json::to_string(&req).unwrap()).is_err());
        assert!(parse_recipe(r#"{"version":1,"rules":[["object","",""]]}"#).is_err());
        for bad in [
            rule(Kind::Field, "bad", ""), rule(Kind::StringAt, "/a~2", "x"),
            rule(Kind::Contains, "", ""), rule(Kind::MaxChars, "", "2.4"),
            rule(Kind::Object, "", "bad"), rule(Kind::Excludes, "/key", "x"),
            rule(Kind::Expected, "", ""), rule(Kind::Contains, "", &"a".repeat(MAX_LITERAL + 1)),
        ] {
            req.recipe.rules.push(bad);
            assert!(evaluate(&req).is_err());
            req.recipe.rules.pop();
        }
        req.recipe.version = 2;
        assert!(evaluate(&req).is_err());
    }

    #[test]
    fn malformed_or_oversize_batches_fail_atomically_without_echoing_input() {
        for text in ["", "{}", "[]", r#"{"candidate":"good"}
            {"private-data":"sensitive"}"#, r#"{"candidate":"sensitive","candidate":"more"}"#] {
            let err = parse_cases(text).unwrap_err().to_string();
            assert!(!err.contains("sensitive") && !err.contains("private-data"));
        }
        assert!(parse_cases(&"{\"candidate\":\"ok\"}\n".repeat(MAX_CASES + 1)).is_err());
        let mut req = example();
        req.cases[1].expected = None;
        assert!(evaluate(&req).is_err());
        req.cases[1].expected = Some("a".repeat(MAX_TEXT + 1));
        assert!(evaluate(&req).is_err());
    }

    #[test]
    fn full_report_omits_criteria_literals_pointers_and_raw_replies() {
        let mut req = example();
        req.recipe.rules.push(rule(Kind::StringAt, "/sensitive", "private"));
        req.cases[0].candidate = Some("/home/name/secret http://localhost:9000".into());
        let report = evaluate(&req).unwrap();
        let encoded = serde_json::to_string(&report).unwrap();
        for text in ["sensitive", "private", "leak", "wrong", "secret", "localhost"] {
            assert!(!encoded.contains(text));
        }
        assert!(report.markdown.contains("6 cases"));
        assert!(report.markdown.contains("JSON string value"));
    }

    #[test]
    fn golden_browser_cases_match_the_desktop() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/test/prompt-eval-fixture.json");
        let structured = Request {
            recipe: Recipe { version: 1, rules: vec![
                rule(Kind::Object, "", ""), rule(Kind::Field, "/x", ""), rule(Kind::StringAt, "/x", "yes"),
                rule(Kind::Contains, "", "yes"), rule(Kind::StartsWith, "", "{"), rule(Kind::MaxChars, "", "12"),
            ] },
            cases: parse_cases(r#"{"baseline":"{\"x\":null}","candidate":"{\"x\":\"yes\"}"}
                {"baseline":"{\"x\":1,\"x\":2}","candidate":"{\"x\":\"no\"}"}
                {"baseline":"{}","candidate":"[]"}
                {"candidate":"explanation"}"#).unwrap(),
        };
        let rows = [example(), structured].iter().map(|req| serde_json::json!({
            "req": req, "report": evaluate(req).unwrap()
        }).to_string()).collect::<Vec<_>>();
        let want = format!("[\n{}\n]\n", rows.join(",\n"));
        if std::env::var_os("ANVIL_WRITE_FIXTURES").is_some() {
            std::fs::write(&path, &want).unwrap();
        }
        assert_eq!(std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n"), want);
    }
}

//! Compact evidence for capability probe version 2. No raw replies, request
//! errors, launch flags or endpoint addresses are part of this record.
use super::{thinking_probe, Reply, ScenarioResult, ThinkingObserved};
use serde::{Deserialize, Serialize};
#[cfg(test)]
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Phase {
    pub expected: u32,
    pub errors: u32,
    pub empty: u32,
    pub estimated: u32,
    pub min_output: Option<u64>,
    pub max_output: Option<u64>,
    pub thinking: ThinkingObserved,
}

impl Phase {
    pub(super) fn read(sc: &ScenarioResult, expected: u32) -> Self {
        let requests = &sc.requests;
        Self {
            expected,
            errors: sc.errors.len() as u32,
            empty: requests.iter().filter(|m| m.output_tokens == 0).count() as u32,
            estimated: requests
                .iter()
                .filter(|m| m.token_source != "usage")
                .count() as u32,
            min_output: requests.iter().map(|m| m.output_tokens).min(),
            max_output: requests.iter().map(|m| m.output_tokens).max(),
            thinking: thinking_probe(requests, &[]).observed,
        }
    }

    fn usable(&self) -> bool {
        self.expected > 0
            && self.thinking.requests == self.expected
            && self.errors == 0
            && self.empty == 0
            && self.estimated == 0
            && matches!(self.thinking.state.as_str(), "on" | "off")
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Evidence {
    /// Values from the selected loaded model, when the server listed them.
    pub context_length: Option<u64>,
    pub quantization: Option<String>,
    /// Per schema attempt, count the three ordered catalogue items whose
    /// objective fields were copied correctly. Null unless the schema fit.
    pub correct_items: Vec<Option<u8>>,
    pub schema_thinking: ThinkingObserved,
    pub single: Phase,
    pub four: Phase,
}

impl Evidence {
    pub(super) fn supports_ratio(&self) -> bool {
        self.single.usable()
            && self.four.usable()
            && self.single.thinking.state == self.four.thinking.state
    }
}

/// A model can satisfy every shape constraint while inventing prices or
/// swapping the rows. Free-form summaries are deliberately left ungraded.
pub(super) fn catalogue(reply: &Reply) -> Option<u8> {
    // Derived deserializers reject repeated field names, including escaped
    // spellings which a JSON value map would silently merge.
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Row {
        code: String,
        price_cents: f64,
        in_stock: bool,
        kind: String,
        #[serde(rename = "summary")]
        _summary: String,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Catalogue {
        items: [Row; 3],
    }
    let Catalogue { items: rows } = serde_json::from_str(&reply.answer).ok()?;
    let expected = [
        ("HX-204", 8950.0, true, "tool"),
        ("BR-17", 425.0, false, "part"),
        ("KT-9000", 12000.0, true, "kit"),
    ];
    Some(
        rows.iter()
            .zip(expected)
            .filter(|(row, (code, price, stock, kind))| {
                row.code == *code
                    && row.price_cents == *price
                    && row.in_stock == *stock
                    && row.kind == *kind
            })
            .count() as u8,
    )
}

/// Use short display tags only. In particular never persist a path or URL a
/// custom server supplies instead of its build or quantization.
pub(super) fn tag(value: Option<String>) -> Option<String> {
    value.filter(|s| {
        !s.trim().is_empty()
            && s.len() <= 96
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b" ._+-()".contains(&b))
    })
}

#[cfg(test)]
mod tests {
    use super::super::{classify, schema_form, RequestMetrics};
    use super::*;
    use serde_json::json;

    fn order() -> Value {
        json!({"items": [
            {"code":"HX-204", "price_cents":8950, "summary":"Plane", "in_stock":true, "kind":"tool"},
            {"code":"BR-17", "price_cents":425, "summary":"Screw", "in_stock":false, "kind":"part"},
            {"code":"KT-9000", "price_cents":12000, "summary":"Stones", "in_stock":true, "kind":"kit"}
        ]})
    }

    fn answer(text: String) -> Reply {
        Reply {
            answer: text,
            ..Default::default()
        }
    }

    #[test]
    fn strict_json_rejects_explanations_empty_replies_and_output_truncated_by_limit() {
        let check = |r| classify(&Ok(r), &schema_form()).0;
        assert_eq!(check(answer(format!("here: {}", order()))), "wrapped");
        assert_eq!(check(answer(format!("~~~\n{}\n~~~", order()))), "wrapped");
        assert_eq!(check(answer(" ".into())), "empty");
        assert_eq!(
            check(Reply {
                finish_reason: Some("length".into()),
                ..answer(order().to_string())
            }),
            "truncated"
        );
        assert_eq!(check(answer(format!(" {} \n", order()))), "fits");
    }

    #[test]
    fn repeated_fields_cannot_earn_schema_or_fact_credit() {
        let text = order().to_string();
        for malformed in [
            text.replacen(r#""items":"#, r#""items":[], "items":"#, 1),
            text.replacen(r#""code":"#, r#""\u0063ode":"bad", "code":"#, 1),
            text.replacen(r#""summary":"#, r#""summary":"a", "summary":"#, 1),
        ] {
            let response = answer(malformed);
            assert_eq!(catalogue(&response), None);
            assert_eq!(classify(&Ok(response), &schema_form()).0, "violates");
        }
    }

    #[test]
    fn all_shape_constraints_can_pass_with_incorrect_catalogue_facts() {
        let mut rows = order();
        assert_eq!(catalogue(&answer(rows.to_string())), Some(3));
        rows["items"][0]["price_cents"] = json!(1111);
        rows["items"][2]["in_stock"] = json!(false);
        let r = answer(rows.to_string());
        assert_eq!(classify(&Ok(r.clone()), &schema_form()).0, "fits");
        assert_eq!(catalogue(&r), Some(1));
    }

    #[test]
    fn persisted_findings_exclude_request_errors_values_and_unexpected_field_names() {
        let secret = "https://private.invalid/token?key=private";
        let mut rows = order();
        rows["items"][1]["kind"] = json!(secret);
        rows[secret] = json!(true);
        for candidate in [
            Err(secret.to_string()),
            Ok(answer(secret.to_string())),
            Ok(answer(rows.to_string())),
        ] {
            let (_, issues) = classify(&candidate, &schema_form());
            assert!(!issues.is_empty());
            assert!(!issues.join(",").contains("private"));
        }
        assert_eq!(tag(Some("/Users/private/x".into())), None);
        assert_eq!(
            tag(Some("v1.0+local (1)".into())).as_deref(),
            Some("v1.0+local (1)")
        );
    }

    fn phase(n: u32, thinking: bool) -> Phase {
        Phase::read(
            &ScenarioResult {
                requests: vec![
                    RequestMetrics {
                        output_tokens: 12,
                        token_source: "usage".into(),
                        thinking_signals: if thinking {
                            vec!["reasoning_field".into()]
                        } else {
                            vec![]
                        },
                        ..Default::default()
                    };
                    n as usize
                ],
                ..Default::default()
            },
            n,
        )
    }

    #[test]
    fn requires_complete_reported_tokens_and_consistent_thinking_before_a_ratio() {
        let mut e = Evidence {
            single: phase(2, false),
            four: phase(8, false),
            ..Default::default()
        };
        assert!(e.supports_ratio());
        e.four = phase(8, true);
        assert!(!e.supports_ratio());
        e.single = phase(2, true);
        assert!(e.supports_ratio());
        e.four.thinking.state = "mixed".into();
        assert!(!e.supports_ratio());
        e.four = phase(8, true);
        for bad in [
            Phase {
                errors: 1,
                ..e.single.clone()
            },
            Phase {
                estimated: 1,
                ..e.single.clone()
            },
            Phase {
                empty: 1,
                ..e.single.clone()
            },
            Phase {
                expected: 3,
                ..e.single.clone()
            },
        ] {
            e.single = bad;
            assert!(!e.supports_ratio());
        }
    }

    #[test]
    fn counts_missing_token_usage_and_empty_answers_by_phase() {
        let sc = ScenarioResult {
            requests: vec![
                RequestMetrics {
                    output_tokens: 0,
                    token_source: "usage".into(),
                    ..Default::default()
                },
                RequestMetrics {
                    output_tokens: 9,
                    token_source: "estimate".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let p = Phase::read(&sc, 2);
        assert_eq!(
            (p.empty, p.estimated, p.min_output, p.max_output),
            (1, 1, Some(0), Some(9))
        );
        assert!(!p.usable());
    }
}

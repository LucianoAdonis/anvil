//! Screen the filtered catalog using the existing library scan. All package
//! constraints must hold for one and the same quant. No additional probes.

use super::manifest::{Presence, inventory};
use super::{
    FitLabel, HubData, HubEntry, HubFilter, HubModel, HubSort, QuantFit, Score, best_fit, rank,
};
use crate::library::scan::LibraryFile;
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct Requirements {
    pub min_context: Option<u64>,
    /// Use the catalog's suggested starting context instead of its advertised maximum.
    pub recommended: bool,
    pub input: Option<String>,
    pub runtime: Option<String>,
    pub thinking: Option<String>,
    pub scored: bool,
    /// File bytes for required parts including lookup tables, excluding the optional projector.
    pub max_bytes: Option<u64>,
    pub quant: Option<String>,
    pub single: bool,
    pub gpu: Option<String>,
    pub library: Option<Presence>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct Summary {
    pub licenses: BTreeSet<String>,
    pub labels: BTreeSet<String>,
    pub models_before: usize,
    pub variants_before: usize,
    /// Extra distinct models that would appear if only this requirement were removed.
    pub relax: BTreeMap<&'static str, usize>,
}

pub fn comparable(score: Option<&Score>, data: &HubData) -> bool {
    let Some(s) = score else { return false };
    (0.0..=100.0).contains(&s.value)
        && !s.variant.trim().is_empty()
        && !s.index_version.trim().is_empty()
        && s.index_version == data.index.version
        && s.source_url
            .strip_prefix("https://artificialanalysis.ai/models/")
            .is_some_and(|slug| {
                !slug.is_empty()
                    && !matches!(slug, "." | "..")
                    && slug
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
            })
        && s.as_of.len() == 10
        && NaiveDate::parse_from_str(&s.as_of, "%Y-%m-%d").is_ok()
        && data.updated.len() == 10
        && NaiveDate::parse_from_str(&data.updated, "%Y-%m-%d").is_ok()
        && s.as_of <= data.updated
}

fn model_issues(model: &HubModel, rules: &Requirements, scored: bool) -> Vec<&'static str> {
    let mut issues = Vec::new();
    let context = if rules.recommended {
        model.settings.context.min(model.context)
    } else {
        model.context
    };
    if rules.min_context.is_some_and(|min| context < min) {
        issues.push("min_context");
    }
    if rules.input.as_ref().is_some_and(|input| {
        !model.modalities.contains(input) || (input == "image" && model.gguf.mmproj.is_none())
    }) {
        issues.push("input");
    }
    let provided = |value: &Option<String>| value.as_ref().is_some_and(|s| !s.trim().is_empty());
    if rules
        .runtime
        .as_deref()
        .is_some_and(|runtime| match runtime {
            "ollama" => !provided(&model.ollama),
            "lmstudio" => !provided(&model.lmstudio),
            "mlx" => model.mlx.is_empty(),
            _ => true,
        })
    {
        issues.push("runtime");
    }
    if rules
        .thinking
        .as_ref()
        .is_some_and(|state| match state.as_str() {
            "off" => {
                model.settings.thinking == "always" || model.settings.thinking_default != "off"
            }
            _ => *state != model.settings.thinking,
        })
    {
        issues.push("thinking");
    }
    if rules.scored && !scored {
        issues.push("scored");
    }
    issues
}

fn package_issues(
    q: &QuantFit,
    files: usize,
    rules: &Requirements,
    fits_only: bool,
    all_too_big: bool,
) -> Vec<&'static str> {
    let mut issues = Vec::new();
    if rules.max_bytes.is_some_and(|v| q.bytes > v) {
        issues.push("max_bytes");
    }
    if rules.quant.as_ref().is_some_and(|v| v != &q.label) {
        issues.push("quant");
    }
    if rules.single && files != 1 {
        issues.push("single");
    }
    if rules.gpu.as_deref().is_some_and(|v| match v {
        "headroom" => q.fit != FitLabel::Fits,
        "gpu" => !matches!(q.fit, FitLabel::Fits | FitLabel::Tight),
        _ => true,
    }) {
        issues.push("gpu");
    }
    if rules
        .library
        .is_some_and(|v| q.inventory.as_ref().is_none_or(|i| i.state != v))
    {
        issues.push("library");
    }
    // With no variant constraints the standard fit filter still shows all
    // variants of an eligible model. Never borrow a different variant's fit.
    if fits_only
        && q.fit == FitLabel::TooBig
        && (all_too_big
            || rules.single
            || rules.gpu.is_some()
            || rules.quant.is_some()
            || rules.max_bytes.is_some()
            || rules.library.is_some())
    {
        issues.push("fits_only");
    }
    issues
}

/// Count all near misses before enforcing the fit constraint. Otherwise models
/// without a single small variant disappear from the recovery suggestion.
pub fn for_hardware(
    data: &HubData,
    hw: &crate::hardware::HardwareInfo,
    share: Option<f64>,
    filter: &HubFilter,
    files: &[LibraryFile],
    models_dir: &Path,
) -> (Vec<HubEntry>, super::super::fit::MemoryBudget, Summary) {
    let search = HubFilter {
        fits_only: false,
        ..filter.clone()
    };
    let (mut entries, budget) = super::for_hardware(data, hw, share, &search);
    let screen = apply(data, filter, files, &mut entries, models_dir);
    (entries, budget, screen)
}

fn apply(
    data: &HubData,
    filter: &HubFilter,
    files: &[LibraryFile],
    entries: &mut Vec<HubEntry>,
    models_dir: &Path,
) -> Summary {
    let mut summary = Summary {
        licenses: data.models.iter().map(|m| m.license.clone()).collect(),
        labels: data
            .models
            .iter()
            .flat_map(|m| m.gguf.quants.iter().map(|q| q.label.clone()))
            .collect(),
        models_before: entries.len(),
        variants_before: entries.iter().map(|e| e.quants.len()).sum(),
        relax: BTreeMap::new(),
    };
    let rules = &filter.requirements;
    let supports = |e: &HubEntry| comparable(e.model.scores.aa_intelligence.as_ref(), data);
    entries.retain_mut(|e| {
        let common = model_issues(&e.model, rules, supports(e));
        let mut release = BTreeSet::new();
        let all_too_big = e.best_fit == FitLabel::TooBig;
        let destination = models_dir.join(&e.model.gguf.repo);
        e.quants.retain_mut(|q| {
            let Some(package) = e.model.gguf.quants.iter().find(|v| v.label == q.label) else {
                return false;
            };
            let found = inventory(package, files, &destination, e.model.gguf.mmproj.as_ref());
            q.downloaded = found.state == Presence::Complete;
            q.inventory = Some(found);
            let mut issues =
                package_issues(q, package.files.len(), rules, filter.fits_only, all_too_big);
            issues.extend_from_slice(&common);
            if let [only] = &issues[..] {
                release.insert(*only);
            }
            issues.is_empty()
        });
        if e.quants.is_empty() {
            for issue in release {
                *summary.relax.entry(issue).or_default() += 1;
            }
            return false;
        }
        e.best_fit = best_fit(&e.quants);
        true
    });
    rank(entries, filter.sort);
    if filter.sort == HubSort::Intelligence {
        // Keep unscored and incompatible evidence out of the ranked group.
        entries.sort_by(|a, b| match (supports(a), supports(b)) {
            (false, false) => a.model.name.cmp(&b.model.name),
            (left, right) => right.cmp(&left),
        });
    }
    summary
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::hub::{self, entries};

    fn fixture() -> HubData {
        hub::parse(include_str!("../../../tests/fixtures/hub_models.json")).unwrap()
    }

    fn run(
        data: &HubData,
        requirements: Requirements,
        files: &[LibraryFile],
    ) -> (Summary, Vec<HubEntry>) {
        let filter = HubFilter {
            requirements,
            ..Default::default()
        };
        let mut rows = entries(data, 4_000_000_000, 0, &filter);
        let screen = apply(data, &filter, files, &mut rows, Path::new("/models"));
        (screen, rows)
    }

    #[test]
    fn all_constraints_must_match_one_variant() {
        let mut data = fixture();
        data.models.truncate(1);
        let filter = Requirements {
            quant: Some("Q8_0".into()),
            gpu: Some("headroom".into()),
            ..Default::default()
        };
        let (summary, rows) = run(&data, filter.clone(), &[]);
        assert!(rows.is_empty());
        assert_eq!(summary.relax, BTreeMap::from([("gpu", 1), ("quant", 1)]));
        let (_, rows) = run(
            &data,
            Requirements {
                gpu: None,
                ..filter
            },
            &[],
        );
        assert_eq!(rows[0].quants.len(), 1);
        assert_eq!(rows[0].quants[0].label, "Q8_0");
        assert_eq!(rows[0].best_fit, FitLabel::TooBig);
    }

    #[test]
    fn default_fit_allows_alternatives_but_does_not_lend_fit_to_a_nonmatching_package() {
        let mut data = fixture();
        data.models.truncate(1);
        let mut filter = HubFilter {
            fits_only: true,
            ..Default::default()
        };
        let mut rows = entries(&data, 4_000_000_000, 0, &filter);
        apply(&data, &filter, &[], &mut rows, Path::new("/models"));
        assert_eq!(rows[0].quants.len(), 2);
        filter.requirements.quant = Some("Q8_0".into());
        let summary = apply(&data, &filter, &[], &mut rows, Path::new("/models"));
        assert!(rows.is_empty());
        assert_eq!(summary.relax.get("fits_only"), Some(&1));
    }

    #[test]
    fn removing_fit_counts_each_oversized_model_even_if_all_its_variants_exceed_the_budget() {
        let mut data = fixture();
        data.models.truncate(1);
        let mut oversized = data.models[0].clone();
        oversized.id = "oversized".into();
        oversized.gguf.quants.retain(|q| q.label == "Q8_0");
        data.models.push(oversized);
        let mut filter = HubFilter {
            fits_only: true,
            ..Default::default()
        };
        let mut rows = entries(&data, 4_000_000_000, 0, &HubFilter::default());
        let mut matching = rows.clone();
        let summary = apply(&data, &filter, &[], &mut matching, Path::new("/models"));
        assert_eq!(matching.len(), 1);
        assert_eq!(summary.relax.get("fits_only"), Some(&1));
        filter.requirements.quant = Some("Q8_0".into());
        let summary = apply(&data, &filter, &[], &mut rows, Path::new("/models"));
        assert!(rows.is_empty());
        assert_eq!(summary.relax.get("fits_only"), Some(&2));
        assert_eq!(summary.relax.get("quant"), Some(&1));
    }

    #[test]
    fn context_scope_is_explicit_and_recovery_counts_models_once() {
        let mut data = fixture();
        data.models.truncate(1);
        let filter = Requirements {
            min_context: Some(65536),
            ..Default::default()
        };
        assert_eq!(run(&data, filter.clone(), &[]).1.len(), 1);
        let (summary, rows) = run(
            &data,
            Requirements {
                recommended: true,
                ..filter
            },
            &[],
        );
        assert!(rows.is_empty());
        assert_eq!(summary.variants_before, 2);
        assert_eq!(summary.relax.get("min_context"), Some(&1));
        let (summary, rows) = run(
            &data,
            Requirements {
                runtime: Some("mlx".into()),
                input: Some("image".into()),
                ..Default::default()
            },
            &[],
        );
        assert!(rows.is_empty());
        assert!(summary.relax.is_empty());
    }

    #[test]
    fn screens_by_runtime_thinking_and_input_with_explicit_projector() {
        let mut data = fixture();
        data.models.truncate(1);
        data.models[0].modalities.push("image".into());
        data.models[0].ollama = Some("small".into());
        let filter = Requirements {
            input: Some("image".into()),
            runtime: Some("ollama".into()),
            thinking: Some("hybrid".into()),
            ..Default::default()
        };
        assert!(run(&data, filter.clone(), &[]).1.is_empty());
        data.models[0].gguf.mmproj = Some(hub::QuantFile {
            path: "mmproj.gguf".into(),
            bytes: 5,
        });
        assert_eq!(run(&data, filter.clone(), &[]).1.len(), 1);
        data.models[0].settings.thinking = "always".into();
        assert!(
            run(
                &data,
                Requirements {
                    thinking: Some("off".into()),
                    ..filter
                },
                &[]
            )
            .1
            .is_empty()
        );
    }

    #[test]
    fn inventory_and_sizes_filter_individual_packages() {
        let data = fixture();
        let files = [LibraryFile {
            path: "/private/small-Q4_K_M.gguf".into(),
            file_name: "small-Q4_K_M.gguf".into(),
            size: 3_000_000_000,
            ..Default::default()
        }];
        let filter = Requirements {
            single: true,
            max_bytes: Some(3_000_000_000),
            library: Some(Presence::Complete),
            ..Default::default()
        };
        let (summary, rows) = run(&data, filter.clone(), &files);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].quants.len(), 1);
        assert!(rows[0].quants[0].downloaded);
        assert!(summary.labels.contains("Q8_0"));
        assert_eq!(summary.licenses.len(), 3);
        assert!(
            run(
                &data,
                Requirements {
                    max_bytes: Some(2_999_999_999),
                    ..filter
                },
                &files
            )
            .1
            .is_empty()
        );
    }

    #[test]
    fn hides_invalid_or_unrelated_index_evidence_without_treating_an_unscored_model_as_zero() {
        let mut data = fixture();
        data.updated = "2026-11-30".into();
        let bundled = hub::bundled();
        for s in bundled
            .models
            .iter()
            .filter_map(|m| m.scores.aa_intelligence.as_ref())
        {
            assert!(comparable(Some(s), &bundled), "{}", s.variant);
        }
        let scored = Requirements {
            scored: true,
            ..Default::default()
        };
        assert_eq!(run(&data, scored.clone(), &[]).1.len(), 2);
        let s = data.models[2].scores.aa_intelligence.as_mut().unwrap();
        s.index_version = "other".into();
        let (_, rows) = run(&data, scored, &[]);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].model.id, "mid");
        assert_eq!(
            run(&data, Requirements::default(), &[]).1[0].model.id,
            "mid"
        );
        let s = data.models[1].scores.aa_intelligence.as_ref().unwrap();
        assert!(!comparable(
            Some(&Score {
                source_url: "https://artificialanalysis.ai.invalid/models/abc".into(),
                ..s.clone()
            }),
            &data
        ));
        assert!(!comparable(
            Some(&Score {
                as_of: "2030-01-01".into(),
                ..s.clone()
            }),
            &data
        ));
        assert!(comparable(
            Some(&Score {
                value: 0.,
                ..s.clone()
            }),
            &data
        ));
    }
}

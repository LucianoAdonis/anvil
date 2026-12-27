//! Show how the current pick's range was selected from bundled reports.
//! A report can be an informative reference without being a matched trial.
use super::{placements, Basis, BuildsData, Pick, Placement, Plan, Report, Tier};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    SameTier,
    OtherTier,
    Proxy,
    Snippet,
    Atypical,
    Placement,
    DifferentModel,
    Architecture,
    ActiveSize,
    InvalidSpeed,
}

impl Reason {
    pub(super) fn basis(self) -> Option<Basis> {
        match self {
            Self::SameTier => Some(Basis::SameModelThisTier),
            Self::OtherTier => Some(Basis::SameModelOtherTier),
            Self::Proxy => Some(Basis::TierSimilarPlacement),
            _ => None,
        }
    }
}

pub(super) struct Target<'a> {
    pub model: &'a str,
    pub offload: bool,
    pub moe: bool,
    pub size: Option<f64>,
}

impl Target<'_> {
    fn reason(&self, r: &Report, here: bool, want: &[Placement]) -> Reason {
        if !r.verified {
            return Reason::Snippet;
        }
        if !r.in_ranges {
            return Reason::Atypical;
        }
        if !r.decode_tps.is_finite() || r.decode_tps <= 0. {
            return Reason::InvalidSpeed;
        }
        if !want.contains(&r.placement) {
            return Reason::Placement;
        }
        if r.hub_id.as_deref() == Some(self.model) {
            return if here {
                Reason::SameTier
            } else {
                Reason::OtherTier
            };
        }
        if !here {
            return Reason::DifferentModel;
        }
        if r.moe.is_some_and(|m| m != self.moe) {
            return Reason::Architecture;
        }
        if let (Some(a), Some(b)) = (r.active_b, self.size) {
            if b > 0. && !(0.5..=2.0).contains(&(a / b)) {
                return Reason::ActiveSize;
            }
        }
        Reason::Proxy
    }
}

pub(super) fn rows<'a>(
    data: &'a BuildsData,
    current: &'a Tier,
) -> impl Iterator<Item = (&'a Tier, &'a Report)> {
    std::iter::once(current)
        .chain(data.tiers.iter().filter(move |t| t.id != current.id))
        .flat_map(|t| t.reports.iter().map(move |r| (t, r)))
}

/// The range and its explanation use one precedence rule.
pub(super) fn classify(
    data: &BuildsData,
    current: &Tier,
    target: Target<'_>,
) -> (Option<Basis>, Vec<Reason>) {
    let want = placements(current.kind, target.offload, target.moe);
    let reasons: Vec<_> = rows(data, current)
        .map(|(tier, row)| target.reason(row, tier.id == current.id, &want))
        .collect();
    let basis = [Reason::SameTier, Reason::OtherTier, Reason::Proxy]
        .into_iter()
        .find(|r| reasons.contains(r))
        .and_then(Reason::basis);
    (basis, reasons)
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Observation {
    pub tier: String,
    pub report: Report,
    /// Same model ID, quant, placement, engine and test labels. Context,
    /// actual workload, hardware, slots and thinking are deliberately unproven.
    pub matching: Vec<usize>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Assessment {
    pub reason: Reason,
    pub used: bool,
    pub quant_match: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Remaining {
    /// Index of one of the contributing rows for this source URL.
    pub source_row: usize,
    pub removed: usize,
    pub remaining: usize,
    pub decode: Option<(f64, f64)>,
    pub prefill: Option<(f64, f64)>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Support {
    pub model_id: String,
    pub quant: String,
    pub basis: Option<Basis>,
    pub assessments: Vec<Assessment>,
    pub withheld: Vec<Remaining>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Book {
    pub rows: Vec<Observation>,
    pub full_gpu: Option<Support>,
    pub offload: Option<Support>,
}

fn named(s: Option<&str>) -> Option<&str> {
    s.map(str::trim).filter(|s| !s.is_empty())
}

fn aligns(a: &Report, b: &Report) -> bool {
    let complete = |r: &Report| {
        r.verified
            && r.in_ranges
            && r.decode_tps.is_finite()
            && r.decode_tps > 0.
            && named(r.hub_id.as_deref()).is_some()
            && named(r.quant.as_deref()).is_some()
            && !r.engine.trim().is_empty()
            && !r.test.trim().is_empty()
    };
    complete(a)
        && complete(b)
        && a.hub_id == b.hub_id
        && a.placement == b.placement
        && a.quant == b.quant
        && a.engine == b.engine
        && a.test == b.test
}

fn range(values: impl Iterator<Item = f64>) -> Option<(f64, f64)> {
    values
        .filter(|n| n.is_finite() && *n > 0.)
        .map(|v| (v, v))
        .reduce(|(min, max), (x, _)| (min.min(x), max.max(x)))
}

/// Withhold an entire URL at a time. Do not introduce proxy reports or
/// change the selected tier to fill the gaps.
fn withheld(observations: &[Observation], assessments: &[Assessment]) -> Vec<Remaining> {
    let included: Vec<_> = observations
        .iter()
        .enumerate()
        .filter(|(i, _)| assessments[*i].used)
        .collect();
    let mut seen = std::collections::HashSet::new();
    let mut results = vec![];
    for &(index, row) in &included {
        let url = &row.report.source_url;
        if !seen.insert(url) {
            continue;
        }
        let kept = included
            .iter()
            .filter(|(_, entry)| &entry.report.source_url != url);
        let remaining = kept.clone().count();
        results.push(Remaining {
            source_row: index,
            removed: included.len() - remaining,
            remaining,
            decode: range(kept.clone().map(|(_, row)| row.report.decode_tps)),
            prefill: range(kept.filter_map(|(_, row)| row.report.prefill_tps)),
        });
    }
    results
}

/// The book travels with the desktop view to keep its rows and pick metadata
/// aligned even when the cached model catalogue is replaced later.
pub fn prepare(data: &BuildsData, tier: &Tier, plan: &Plan) -> Book {
    let rows: Vec<_> = rows(data, tier)
        .map(|(t, r)| {
            let mut report = r.clone();
            report.context = report.context.filter(|n| *n > 0 && *n <= (1 << 53) - 1);
            report.prefill_tps = report.prefill_tps.filter(|n| n.is_finite() && *n > 0.);
            report.flags.clear();
            Observation {
                tier: t.id.clone(),
                report,
                matching: vec![],
            }
        })
        .collect();
    let rows: Vec<_> = rows
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let matching = rows
                .iter()
                .enumerate()
                .filter_map(|(j, x)| (i != j && aligns(&r.report, &x.report)).then_some(j))
                .collect();
            Observation {
                matching,
                ..r.clone()
            }
        })
        .collect();
    let support = |p: &Pick, offload| {
        let (basis, reasons) = classify(
            data,
            tier,
            Target {
                model: &p.model_id,
                offload,
                moe: p.active_params_b.is_some(),
                size: p.active_params_b.or(p.params_b),
            },
        );
        let assessments: Vec<_> = reasons
            .into_iter()
            .zip(&rows)
            .map(|(reason, row)| {
                let quant_match = named(row.report.quant.as_deref())
                    .zip(named(Some(&p.quant)))
                    .map(|(reported, selected)| reported.eq_ignore_ascii_case(selected));
                Assessment {
                    reason,
                    used: basis.is_some() && reason.basis() == basis,
                    quant_match,
                }
            })
            .collect();
        Support {
            model_id: p.model_id.clone(),
            quant: p.quant.clone(),
            basis,
            withheld: withheld(&rows, &assessments),
            assessments,
        }
    };
    Book {
        full_gpu: plan.full_gpu.as_ref().map(|p| support(p, false)),
        offload: plan.offload.as_ref().map(|p| support(p, true)),
        rows,
    }
}

#[cfg(test)]
mod tests;

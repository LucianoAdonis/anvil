//! Compare weight budgets for the same catalog entries on two machines, without hardware
//! detection, network requests or reading model files. These are size screens, never speed claims.
use super::{
    builds::PlanBudget,
    catalog::{FitLabel, fit_label},
    hub::HubData,
};
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

const GIB: u64 = 1 << 30;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Machine {
    pub gpu_gib: f64,
    pub ram_gib: f64,
    pub shared: bool,
    pub gpu_reserve_gib: f64,
    pub ram_reserve_gib: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct Choice {
    pub model_id: String,
    pub quant: String,
}

#[derive(Debug, Serialize)]
pub struct Placement {
    pub fit: FitLabel,
    /// GPU memory short of a roomy (20% extra) fit after excluding the user's reservation.
    pub extra_gpu_bytes: u64,
    /// More offload RAM needed at the given GPU budget to make the 70% threshold.
    pub extra_ram_bytes: u64,
}

#[derive(Debug, Serialize)]
pub struct Load {
    pub resident_bytes: u64,
    pub disk_bytes: u64,
    pub projector_bytes: u64,
    pub before: Placement,
    pub after: Placement,
}

#[derive(Debug, Serialize)]
pub struct OptionRow {
    pub choice: Choice,
    pub name: String,
    pub context: u64,
    pub load: Load,
}

#[derive(Debug, Serialize)]
pub struct Comparison {
    pub baseline: PlanBudget,
    pub proposed: PlanBudget,
    pub options: Vec<OptionRow>,
    pub stack: Option<Load>,
}

/// A user can reserve GPU and CPU memory separately. On a shared-memory device, unused
/// reserved GPU memory remains unavailable to the CPU, and each byte counts only once.
pub fn available(machine: Machine) -> Result<PlanBudget> {
    let bytes = |value: f64| {
        if !(0.0..=65_536.).contains(&value) {
            return Err(Error::Invalid("Enter a memory amount from 0 to 65,536 GiB.".into()));
        }
        Ok((value * GIB as f64).round() as u64)
    };
    let gpu = bytes(machine.gpu_gib)?;
    let ram = bytes(machine.ram_gib)?;
    let gpu_reserve = bytes(machine.gpu_reserve_gib)?;
    let ram_reserve = bytes(machine.ram_reserve_gib)?;
    let shared = if machine.shared { gpu } else { 0 };
    if shared + ram_reserve > ram || gpu_reserve > gpu {
        return Err(Error::Invalid(
            "The GPU share or reserved memory exceeds the available memory.".into(),
        ));
    }
    Ok(PlanBudget {
        vram_bytes: gpu - gpu_reserve,
        ram_bytes: ram - shared - ram_reserve,
    })
}

/// Compare all usable quants and optionally check up to four different models together.
pub fn compare(hub: &HubData, baseline: PlanBudget, machine: Machine, vision: bool, choices: &[Choice]) -> Result<Comparison> {
    let proposed = available(machine)?;
    if choices.len() > 4 || choices.iter().map(|c| &c.model_id).collect::<BTreeSet<_>>().len() != choices.len() {
        return Err(Error::Invalid("Choose one quant each for up to four different models.".into()));
    }
    let mut options = Vec::new();
    let mut selected = 0;
    let (mut resident, mut disk, mut projectors) = (0, 0, 0);
    let load = |bytes, disk_bytes, projector_bytes| Load {
        resident_bytes: bytes,
        disk_bytes,
        projector_bytes,
        before: placement(bytes, baseline),
        after: placement(bytes, proposed),
    };
    for model in &hub.models {
        if vision && model.gguf.mmproj.as_ref().is_some_and(|p| p.bytes == 0 || p.path.is_empty()) {
            continue;
        }
        let mut seen = BTreeSet::new();
        let duplicate_labels: BTreeSet<_> = model
            .gguf
            .quants
            .iter()
            .filter_map(|q| (!seen.insert(&q.label)).then_some(&q.label))
            .collect();
        let projector = if vision {
            model.gguf.mmproj.as_ref().map_or(0, |p| p.bytes)
        } else {
            0
        };
        for q in &model.gguf.quants {
            // Skip missing sizes and keep even a four-model total inside exact JS integers.
            let Some(size) = q.bytes.checked_add(projector).filter(|&n| n <= 1 << 50) else {
                continue;
            };
            let mut paths = BTreeSet::new();
            let total = q.files.iter().try_fold(0u64, |sum, part| {
                if part.path.is_empty() || part.bytes == 0 || !paths.insert(&part.path) {
                    None
                } else {
                    sum.checked_add(part.bytes)
                }
            });
            if q.memory_bytes() == 0 || total != Some(q.bytes) || q.label.is_empty() || duplicate_labels.contains(&q.label) {
                continue;
            }
            let bytes = q.memory_bytes() + projector;
            let choice = Choice {
                model_id: model.id.clone(),
                quant: q.label.clone(),
            };
            if choices.contains(&choice) {
                selected += 1;
                resident += bytes;
                disk += size;
                projectors += projector;
            }
            options.push(OptionRow {
                choice,
                name: model.name.clone(),
                context: model.context,
                load: load(bytes, size, projector),
            });
        }
    }
    if selected != choices.len() || choices.iter().any(|c| options.iter().filter(|r| &r.choice == c).count() != 1) {
        return Err(Error::Invalid(
            "A selected model or quant changed. Refresh the catalog and choose again.".into(),
        ));
    }
    Ok(Comparison {
        baseline,
        proposed,
        options,
        stack: (!choices.is_empty()).then(|| load(resident, disk, projectors)),
    })
}

// Exact ceilings for the existing fit_label thresholds, using the weight bytes only.
fn placement(bytes: u64, budget: PlanBudget) -> Placement {
    let PlanBudget {
        vram_bytes: v,
        ram_bytes: r,
    } = budget;
    Placement {
        fit: fit_label(bytes, v, r),
        extra_gpu_bytes: (6 * bytes).div_ceil(5).saturating_sub(v),
        extra_ram_bytes: (10 * bytes.saturating_sub(v)).div_ceil(7).saturating_sub(r),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::hub::{self, QuantFile};

    fn machine() -> Machine {
        Machine {
            gpu_gib: 16.,
            ram_gib: 32.,
            shared: false,
            gpu_reserve_gib: 2.,
            ram_reserve_gib: 4.,
        }
    }

    fn catalog() -> HubData {
        let mut h = hub::bundled();
        h.models.truncate(2);
        for (index, m) in h.models.iter_mut().enumerate() {
            m.gguf.quants.truncate(1);
            let q = &mut m.gguf.quants[0];
            q.bytes = if index == 0 { 9 * GIB } else { 5 * GIB };
            q.files = vec![
                QuantFile {
                    path: "weights.gguf".into(),
                    bytes: q.bytes - GIB,
                },
                QuantFile {
                    path: "lookup.gguf".into(),
                    bytes: GIB,
                },
            ];
            q.lookup_bytes = GIB;
            m.gguf.mmproj = if index == 0 {
                Some(QuantFile {
                    path: "vision.gguf".into(),
                    bytes: 2 * GIB,
                })
            } else {
                None
            };
        }
        h
    }

    fn before() -> PlanBudget {
        PlanBudget {
            vram_bytes: 7 * GIB,
            ram_bytes: GIB,
        }
    }

    #[test]
    fn does_not_count_shared_memory_or_gpu_reserve_twice() {
        assert_eq!(
            available(machine()).unwrap(),
            PlanBudget {
                vram_bytes: 14 * GIB,
                ram_bytes: 28 * GIB
            }
        );
        assert_eq!(
            available(Machine { shared: true, ..machine() }).unwrap(),
            PlanBudget {
                vram_bytes: 14 * GIB,
                ram_bytes: 12 * GIB
            }
        );
        assert_eq!(
            available(Machine {
                gpu_gib: 0.,
                gpu_reserve_gib: 0.,
                ..machine()
            })
            .unwrap()
            .ram_bytes,
            28 * GIB
        );
    }

    #[test]
    fn rejects_negative_or_excessive_reserves_and_impossible_splits() {
        for m in [
            Machine { ram_gib: -1., ..machine() },
            Machine {
                gpu_gib: f64::NAN,
                ..machine()
            },
            Machine {
                gpu_reserve_gib: 17.,
                ..machine()
            },
            Machine {
                shared: true,
                ram_gib: 17.,
                ..machine()
            },
            Machine {
                ram_reserve_gib: 33.,
                ..machine()
            },
            Machine {
                ram_gib: 1e20,
                ..machine()
            },
        ] {
            assert!(available(m).is_err());
        }
    }

    #[test]
    fn separates_lookup_tables_and_projectors_from_text_only_residency() {
        let h = catalog();
        let rows = compare(&h, before(), machine(), false, &[]).unwrap();
        let text = &rows.options[0].load;
        assert_eq!((text.resident_bytes, text.disk_bytes, text.projector_bytes), (8 * GIB, 9 * GIB, 0));
        assert_eq!((text.before.fit, text.after.fit), (FitLabel::TooBig, FitLabel::Fits));
        assert_eq!(text.before.extra_ram_bytes, (10 * GIB).div_ceil(7) - GIB);
        assert_eq!(text.before.extra_gpu_bytes, (48 * GIB).div_ceil(5) - 7 * GIB);
        let images = compare(&h, before(), machine(), true, &[]).unwrap();
        let image = &images.options[0].load;
        assert_eq!(
            (image.resident_bytes, image.disk_bytes, image.projector_bytes),
            (10 * GIB, 11 * GIB, 2 * GIB)
        );
        assert_eq!(images.options[1].load.projector_bytes, 0);
        assert!(!serde_json::to_string(&images).unwrap().contains("vision.gguf"));
    }

    #[test]
    fn combined_residency_differs_from_fit_of_individual_files() {
        let h = catalog();
        let picks: Vec<_> = compare(&h, before(), machine(), true, &[])
            .unwrap()
            .options
            .into_iter()
            .map(|r| r.choice)
            .collect();
        let combined = compare(&h, before(), machine(), true, &picks).unwrap();
        assert!(combined.options.iter().all(|r| r.load.after.fit == FitLabel::Fits));
        let stack = combined.stack.unwrap();
        assert_eq!(
            (stack.resident_bytes, stack.disk_bytes, stack.after.fit),
            (14 * GIB, 16 * GIB, FitLabel::Tight)
        );
        let single = compare(&h, before(), machine(), true, &picks[..1]).unwrap().stack.unwrap();
        assert_eq!(single.resident_bytes, 10 * GIB);
    }

    #[test]
    fn never_silently_ignores_duplicate_or_lost_selections_and_skips_corrupt_sizes() {
        let mut h = catalog();
        let choice = compare(&h, before(), machine(), false, &[]).unwrap().options.remove(0).choice;
        assert!(compare(&h, before(), machine(), false, &vec![choice.clone(); 2]).is_err());
        h.models[0].gguf.quants[0].lookup_bytes = 20 * GIB;
        assert_eq!(compare(&h, before(), machine(), false, &[]).unwrap().options.len(), 1);
        assert!(compare(&h, before(), machine(), false, &[choice]).is_err());
        h.models[0].gguf.quants[0].bytes = u64::MAX;
        assert_eq!(compare(&h, before(), machine(), true, &[]).unwrap().options.len(), 1);
    }

    #[test]
    fn ignores_missing_and_ambiguous_estimates() {
        for variant in 0..4 {
            let mut h = catalog();
            let m = &mut h.models[0].gguf;
            match variant {
                0 => m.mmproj.as_mut().unwrap().bytes = 0,
                1 => m.quants[0].files[0].bytes += 1,
                2 => m.quants.push(m.quants[0].clone()),
                _ => m.quants[0].files[0].bytes = u64::MAX,
            }
            assert_eq!(compare(&h, before(), machine(), true, &[]).unwrap().options.len(), 1, "{variant}");
        }
    }
    #[test]
    fn all_bundled_quants_have_measurable_sizes() {
        let h = hub::bundled();
        let count: usize = h.models.iter().map(|m| m.gguf.quants.len()).sum();
        assert_eq!(compare(&h, before(), machine(), true, &[]).unwrap().options.len(), count);
    }
}

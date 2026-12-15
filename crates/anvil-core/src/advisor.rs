//! The upgrade advisor: explicit rules over the detected hardware, its memory modules and power
//! state, and the models in the library. Each suggestion says what was observed, what to do, the
//! expected effect, where the evidence comes from, how sure it is, and the measurement that would
//! confirm it (plan section 5.6 in local-llm-benchmarks/docs/PLAN.md).
//!
//! Sources quoted by the rules:
//! - 2026-11-25 (local-llm-benchmarks results): Qwen3.6 Q4 at 32K on Strata used 97% of the RTX
//!   5090's VRAM; the run carries a caution because a spill into shared memory cuts decode speed.
//! - 2026-11-30 (`docs/RESULTS-exia.md`, llama.cpp b11541, same PC): a 27B fully on the GPU
//!   decoded 50.4 tok/s for one agent; a MoE with its experts in RAM decoded 15.3 tok/s.
//! - 2026-11-28: the drive changed load time only (11.8 s against 14.0 s for 22.85 GB, same tok/s),
//!   so no rule here suggests a drive for speed; drive advice lives in `storage::advice`.
//!
//! Pure: no disk, no processes. The Tauri command gathers the inputs and calls `advise`.

use serde::{Deserialize, Serialize};

use crate::engines::install::GpuVendor;
use crate::hardware::HardwareInfo;
use crate::machine::{MachineDetails, PowerPlan};
use crate::optimize::Evidence;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Part {
    Gpu,
    Memory,
    Power,
    Driver,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Warn,
    Info,
    Good,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Confidence {
    Low,
    Medium,
    High,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Suggestion {
    /// Stable id of the rule, for tests and for the 3D view to highlight the part.
    pub rule: String,
    pub part: Part,
    pub level: Level,
    pub title: String,
    /// What Anvil saw on this machine.
    pub observed: String,
    /// What to do.
    pub action: String,
    /// What it should change.
    pub effect: String,
    pub evidence: Evidence,
    /// The measurement or reference behind `effect`.
    pub source: String,
    pub confidence: Confidence,
    /// The measurement that would confirm it on this machine.
    pub next_check: Option<String>,
}

#[derive(Clone, Debug)]
pub struct AdvisorInput<'a> {
    pub hw: &'a HardwareInfo,
    pub details: &'a MachineDetails,
    /// Memory a model can use: (GPU bytes, RAM bytes for offload), from `fit::memory_budget`.
    pub vram_bytes: u64,
    pub ram_bytes: u64,
    /// The largest model in the library and engine folders: (name, bytes on disk).
    pub largest_model: Option<(String, u64)>,
}

const GB: f64 = 1_073_741_824.0;

fn gb(b: u64) -> String {
    let v = b as f64 / GB;
    if v >= 10.0 { format!("{v:.0} GB") } else { format!("{v:.1} GB") }
}

/// Weights plus room for KV cache and buffers at a common context (about 15%, at least 1 GB).
pub fn working_set(model_bytes: u64) -> u64 {
    model_bytes + (model_bytes as f64 * 0.15).max(GB) as u64
}

/// Major.minor of an NVIDIA driver string (`581.57` -> 581.57).
fn driver_version(s: &str) -> Option<f64> {
    let mut it = s.trim().split('.');
    let major: f64 = it.next()?.parse().ok()?;
    let minor: f64 = it.next().and_then(|m| m.get(..2.min(m.len())).and_then(|x| x.parse().ok())).unwrap_or(0.0);
    Some(major + minor / 100.0)
}

/// GPU memory near full right now.
fn vram_pressure(i: &AdvisorInput) -> Option<Suggestion> {
    let g = i.hw.gpus.iter().filter(|g| g.vendor != GpuVendor::Apple && g.vram_total_mb > 0).find(|g| {
        g.vram_used_mb.map(|u| u as f64 / g.vram_total_mb as f64 >= 0.95).unwrap_or(false)
    })?;
    let used = g.vram_used_mb.unwrap_or(0);
    Some(Suggestion {
        rule: "vram_pressure".into(),
        part: Part::Gpu,
        level: Level::Warn,
        title: "GPU memory is nearly full".into(),
        observed: format!("{} has {} of {} MiB in use ({}%).", g.name, used, g.vram_total_mb, used * 100 / g.vram_total_mb),
        action: "Use a smaller quant or a shorter context, or unload other models. If it stays full with the models you need, a GPU with more VRAM is the upgrade.".into(),
        effect: "Decode speed holds while the model fits in VRAM and drops sharply once layers spill into shared memory.".into(),
        evidence: Evidence::Measured,
        source: "2026-11-25, reference PC: Qwen3.6 Q4 at 32K on Strata used 97% of VRAM, and the run carries a spill caution.".into(),
        confidence: Confidence::Medium,
        next_check: Some("Run the quick suite while watching GPU memory; on Windows, check whether shared GPU memory grows in Task Manager.".into()),
    })
}

/// The largest model does not fit in GPU memory (or in all memory).
fn model_fit(i: &AdvisorInput) -> Option<Suggestion> {
    let (name, bytes) = i.largest_model.as_ref()?;
    let need = working_set(*bytes);
    if need <= i.vram_bytes || i.vram_bytes == 0 && i.hw.gpus.is_empty() && need <= i.ram_bytes {
        return None;
    }
    let unified = i.hw.gpus.iter().any(|g| g.vendor == GpuVendor::Apple);
    let total = i.vram_bytes + i.ram_bytes;
    let d = i.details;
    let ram_room = match (d.free_slots(), d.memory_max_bytes) {
        _ if d.soldered_memory => "Memory is soldered, so it cannot be added later.".to_string(),
        (Some(0), Some(max)) => format!("All memory slots are used; the board takes up to {} with larger modules.", gb(max)),
        (Some(free), Some(max)) => format!("{free} memory slot{} free; the board takes up to {}.", if free == 1 { "" } else { "s" }, gb(max)),
        (Some(free), None) => format!("{free} memory slot{} free.", if free == 1 { "" } else { "s" }),
        _ => String::new(),
    };
    if need > total {
        return Some(Suggestion {
            rule: "model_exceeds_memory".into(),
            part: Part::Memory,
            level: Level::Warn,
            title: "Your largest model does not fit in memory".into(),
            observed: format!("{name} needs about {} with its cache; GPU and RAM together offer {}. {ram_room}", gb(need), gb(total)).trim().to_string(),
            action: if d.soldered_memory {
                "Use a smaller quant of it. Memory on this machine cannot be upgraded, so the next memory tier is a purchase-time choice.".into()
            } else {
                format!("Add RAM so GPU plus RAM reaches about {}, or use a smaller quant.", gb(need + need / 10))
            },
            effect: "Past all memory the engine reads weights from disk on every token, which is many times slower than RAM offload.".into(),
            evidence: Evidence::Estimate,
            source: "Fit estimate from the file size plus about 15% for KV cache and buffers (library::fit uses the same budget).".into(),
            confidence: Confidence::High,
            next_check: Some(format!("Open {name} in Optimize to see the exact fit at your context.")),
        });
    }
    if unified {
        return Some(Suggestion {
            rule: "unified_gpu_share".into(),
            part: Part::Memory,
            level: Level::Info,
            title: "Your largest model needs more than the GPU's share of memory".into(),
            observed: format!("{name} needs about {}; macOS lets the GPU use {} of {} by default.", gb(need), gb(i.vram_bytes), gb(i.hw.ram_total_bytes)),
            action: "Raise the GPU memory limit (see GPU memory limit above) if the rest of the system can spare it, or use a smaller quant. Memory is soldered, so more of it is a purchase-time choice.".into(),
            effect: "Layers that do not fit the GPU limit run on the CPU, which is several times slower on Apple Silicon.".into(),
            evidence: Evidence::Estimate,
            source: "macOS GPU wired limit (two thirds of memory up to 16 GB, three quarters above) against the model's size.".into(),
            confidence: Confidence::Medium,
            next_check: Some("Run the quick suite before and after raising the limit and compare decode speed.".into()),
        });
    }
    Some(Suggestion {
        rule: "model_offloads".into(),
        part: Part::Gpu,
        level: Level::Info,
        title: "Your largest model runs partly from RAM".into(),
        observed: format!("{name} needs about {}; the GPU has {}. The rest runs from RAM. {ram_room}", gb(need), gb(i.vram_bytes)).trim().to_string(),
        action: format!("For full GPU speed on it, a GPU with at least {} of VRAM. With offload, RAM bandwidth decides speed, so keep RAM in dual channel at its rated speed.", gb(need)),
        effect: "A model fully on the GPU decoded about three times faster than a MoE with its experts in RAM on the same PC.".into(),
        evidence: Evidence::Measured,
        source: "2026-11-30, reference PC (RTX 5090, llama.cpp b11541): 27B fully on the GPU 50.4 tok/s for one agent; MoE with experts in RAM 15.3 tok/s.".into(),
        confidence: Confidence::Medium,
        next_check: Some("Benchmark the same model at full GPU offload (a smaller quant) and with offload to see the gap on this machine.".into()),
    })
}

/// RAM runs slower than its XMP/EXPO profile or its JEDEC rating.
fn ram_speed(i: &AdvisorInput) -> Option<Suggestion> {
    let mods: Vec<_> = i.details.memory.iter().filter(|m| m.configured_mts.is_some()).collect();
    let slow = mods.iter().find(|m| {
        let c = m.configured_mts.unwrap_or(0) as f64;
        let target = m.profile_mts.or(m.rated_mts).unwrap_or(0) as f64;
        target > 0.0 && c < target * 0.97
    })?;
    let c = slow.configured_mts.unwrap_or(0);
    let (target, how) = match slow.profile_mts {
        Some(p) if p > slow.rated_mts.unwrap_or(0) => (p, "its XMP/EXPO profile (read from the part number)"),
        _ => (slow.rated_mts.unwrap_or(0), "its rated speed"),
    };
    let offloads = i.largest_model.as_ref().map(|(_, b)| working_set(*b) > i.vram_bytes).unwrap_or(false);
    Some(Suggestion {
        rule: "ram_below_rating".into(),
        part: Part::Memory,
        level: if offloads { Level::Warn } else { Level::Info },
        title: "RAM runs below its rated speed".into(),
        observed: format!(
            "{} {} runs at {c} MT/s; {how} is {target} MT/s.",
            slow.part.as_deref().unwrap_or("The memory"),
            slow.slot
        ),
        action: "Enable XMP (Intel) or EXPO (AMD) in the BIOS, then check stability with a memory test.".into(),
        effect: format!(
            "Memory bandwidth grows with transfer rate (about {}% here). It matters for models that run partly in RAM, not for models fully on the GPU.",
            ((target as f64 / c.max(1) as f64 - 1.0) * 100.0).round()
        ),
        evidence: Evidence::RuleOfThumb,
        source: "DDR bandwidth = transfer rate x 8 bytes x channels; CPU offload decode is bandwidth-bound. Not measured on the reference PC.".into(),
        confidence: if slow.profile_mts.is_some() { Confidence::Medium } else { Confidence::High },
        next_check: Some("Benchmark an offloaded model before and after enabling the profile.".into()),
    })
}

/// One module in a board with two or more slots: single channel.
fn single_channel(i: &AdvisorInput) -> Option<Suggestion> {
    let d = i.details;
    if d.soldered_memory || d.memory.len() != 1 || d.memory_slots.unwrap_or(0) < 2 {
        return None;
    }
    let m = &d.memory[0];
    Some(Suggestion {
        rule: "single_channel".into(),
        part: Part::Memory,
        level: Level::Warn,
        title: "RAM runs in single channel".into(),
        observed: format!("One {} module in {}, with {} slots on the board.", gb(m.size_bytes), m.slot, d.memory_slots.unwrap_or(0)),
        action: format!("Add a matching {} module in the slot your board manual names for dual channel.", gb(m.size_bytes)),
        effect: "Dual channel doubles memory bandwidth, which roughly doubles decode speed for the part of a model that runs from RAM.".into(),
        evidence: Evidence::RuleOfThumb,
        source: "DDR bandwidth = transfer rate x 8 bytes x channels. Not measured on the reference PC.".into(),
        confidence: Confidence::High,
        next_check: Some("Benchmark an offloaded model before and after.".into()),
    })
}

/// Modules of different sizes or parts.
fn mixed_modules(i: &AdvisorInput) -> Option<Suggestion> {
    let m = &i.details.memory;
    if m.len() < 2 {
        return None;
    }
    let first = &m[0];
    let mixed = m.iter().any(|x| x.size_bytes != first.size_bytes || x.part != first.part);
    if !mixed {
        return None;
    }
    let sizes: Vec<String> = m.iter().map(|x| gb(x.size_bytes)).collect();
    Some(Suggestion {
        rule: "mixed_modules".into(),
        part: Part::Memory,
        level: Level::Info,
        title: "Memory modules do not match".into(),
        observed: format!("{} modules: {}.", m.len(), sizes.join(", ")),
        action: "When you next upgrade, use one matched kit. Mixed modules often run at the slowest module's speed or will not hold XMP/EXPO.".into(),
        effect: "A matched kit is more likely to run at its rated speed and in full dual channel.".into(),
        evidence: Evidence::RuleOfThumb,
        source: "Common practice; board memory support lists are per kit.".into(),
        confidence: Confidence::Low,
        next_check: None,
    })
}

/// Power plan or battery that holds the machine back.
fn power(i: &AdvisorInput) -> Option<Suggestion> {
    let p = &i.details.power;
    let (observed, action) = if p.on_battery == Some(true) {
        ("Running on battery.".to_string(), "Plug in before benchmarking or long runs; on battery the CPU and GPU are held back.".to_string())
    } else if p.low_power_mode == Some(true) {
        ("Low Power Mode is on.".to_string(), "Turn off Low Power Mode (System Settings > Battery) before benchmarking or long runs.".to_string())
    } else if matches!(p.plan, Some(PowerPlan::PowerSaver | PowerPlan::Balanced)) {
        (
            format!("Windows power plan: {}.", p.plan_name.clone().unwrap_or_else(|| "Balanced".into())),
            "Switch to High performance or Ultimate Performance (Control Panel > Power Options) before benchmarking, so the CPU does not park cores mid-run.".to_string(),
        )
    } else {
        return None;
    };
    Some(Suggestion {
        rule: "power_plan".into(),
        part: Part::Power,
        level: if p.on_battery == Some(true) || p.plan == Some(PowerPlan::PowerSaver) || p.low_power_mode == Some(true) { Level::Warn } else { Level::Info },
        title: "Power settings can slow runs down".into(),
        observed,
        action,
        effect: "Steadier clocks, so benchmark results compare fairly between runs.".into(),
        evidence: Evidence::RuleOfThumb,
        source: "llmbench methodology: record the power plan and source with every run, and benchmark on AC with a performance plan.".into(),
        confidence: Confidence::Medium,
        next_check: Some("Run the quick suite twice, once per setting, and compare the spread.".into()),
    })
}

/// NVIDIA driver too old for the CUDA builds engines ship.
fn nvidia_driver(i: &AdvisorInput) -> Option<Suggestion> {
    let windows = i.hw.os.to_ascii_lowercase().contains("windows");
    for g in i.hw.gpus.iter().filter(|g| g.vendor == GpuVendor::Nvidia) {
        let Some(v) = g.driver.as_deref().and_then(driver_version) else { continue };
        let blackwell = g.name.to_ascii_uppercase().contains("RTX 50") || g.name.to_ascii_uppercase().contains("RTX PRO");
        let (min, why) = if blackwell {
            (if windows { 570.65 } else { 570.26 }, "RTX 50 series cards need CUDA 12.8 or later")
        } else {
            (if windows { 551.61 } else { 550.54 }, "llama.cpp's CUDA 12.4 builds need it")
        };
        if v + 1e-9 < min {
            return Some(Suggestion {
                rule: "nvidia_driver".into(),
                part: Part::Driver,
                level: Level::Warn,
                title: "GPU driver is older than engines expect".into(),
                observed: format!("{} runs driver {}.", g.name, g.driver.clone().unwrap_or_default()),
                action: format!("Update the NVIDIA driver to {min:.2} or later ({why})."),
                effect: "Engines built for newer CUDA versions fail to load or fall back to the CPU on older drivers.".into(),
                evidence: Evidence::RuleOfThumb,
                source: "NVIDIA CUDA Toolkit release notes, minimum driver per CUDA version (12.4: 551.61 Windows, 550.54 Linux; 12.8: 570.65 Windows, 570.26 Linux).".into(),
                confidence: Confidence::High,
                next_check: Some("After updating, rerun the quick suite and compare with a run from before.".into()),
            });
        }
    }
    None
}

/// Every rule, worst first. When nothing applies, one `Good` entry says so.
pub fn advise(i: &AdvisorInput) -> Vec<Suggestion> {
    let rules: [fn(&AdvisorInput) -> Option<Suggestion>; 7] = [vram_pressure, model_fit, ram_speed, single_channel, mixed_modules, power, nvidia_driver];
    let mut out: Vec<Suggestion> = rules.iter().filter_map(|r| r(i)).collect();
    out.sort_by_key(|s| s.level);
    if out.is_empty() {
        out.push(Suggestion {
            rule: "all_good".into(),
            part: Part::Gpu,
            level: Level::Good,
            title: "Nothing here holds your models back".into(),
            observed: match &i.largest_model {
                Some((name, b)) => format!("{name} ({}) fits in GPU memory, and memory and power settings look right.", gb(*b)),
                None => "Memory and power settings look right. Add models to the library to check how they fit.".into(),
            },
            action: "No upgrade needed for the models you have.".into(),
            effect: "A drive change would only shorten load times, not speed up generation.".into(),
            evidence: Evidence::Measured,
            source: "2026-11-28, reference PC: a 22.85 GB model loaded in 11.8 s from a CPU-attached Gen5 drive and 14.0 s from a chipset Gen4 drive, and generated at the same speed.".into(),
            confidence: Confidence::High,
            next_check: None,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hardware::Gpu;
    use crate::machine::{MemoryModule, Power};

    fn gpu(name: &str, vendor: GpuVendor, total: u64, used: Option<u64>, driver: Option<&str>) -> Gpu {
        Gpu { name: name.into(), vendor, vram_total_mb: total, vram_used_mb: used, driver: driver.map(String::from), utilization_pct: None, temperature_c: None, unified: false }
    }

    fn pc(gpus: Vec<Gpu>, ram_gb: u64) -> HardwareInfo {
        HardwareInfo {
            os: "Windows".into(),
            os_version: None,
            cpu_brand: "AMD Ryzen 9 9950X3D".into(),
            cpu_cores: 16,
            cpu_threads: 32,
            ram_total_bytes: ram_gb << 30,
            ram_available_bytes: 0,
            gpus,
            disks: vec![],
        }
    }

    fn module(slot: &str, gb_: u64, rated: u32, configured: u32, part: &str) -> MemoryModule {
        MemoryModule {
            slot: slot.into(),
            size_bytes: gb_ << 30,
            kind: Some("DDR5".into()),
            rated_mts: Some(rated),
            configured_mts: Some(configured),
            profile_mts: crate::machine::profile_speed_from_part(part),
            manufacturer: None,
            part: Some(part.into()),
        }
    }

    fn details(memory: Vec<MemoryModule>, slots: u32, plan: PowerPlan) -> MachineDetails {
        MachineDetails {
            board: None,
            memory,
            memory_slots: Some(slots),
            memory_max_bytes: Some(256 << 30),
            soldered_memory: false,
            power: Power { plan: Some(plan), plan_name: None, on_battery: None, low_power_mode: None },
        }
    }

    fn rules(v: &[Suggestion]) -> Vec<&str> {
        v.iter().map(|s| s.rule.as_str()).collect()
    }

    fn reference_pc_memory(configured: u32) -> Vec<MemoryModule> {
        ["DIMM_A1", "DIMM_A2", "DIMM_B1", "DIMM_B2"].iter().map(|s| module(s, 32, 4800, configured, "F5-6000J3038F16G")).collect()
    }

    #[test]
    fn well_set_up_pc_with_a_fitting_model_gets_one_good_entry() {
        let hw = pc(vec![gpu("NVIDIA GeForce RTX 5090", GpuVendor::Nvidia, 32607, Some(2000), Some("581.57"))], 128);
        let d = details(reference_pc_memory(6000), 4, PowerPlan::HighPerformance);
        let out = advise(&AdvisorInput { hw: &hw, details: &d, vram_bytes: 32607 << 20, ram_bytes: 128 << 30, largest_model: Some(("Qwen3.6-35B-A3B-Q4".into(), 22_850_000_000)) });
        assert_eq!(rules(&out), ["all_good"]);
        assert_eq!(out[0].level, Level::Good);
        assert_eq!(out[0].evidence, Evidence::Measured);
    }

    #[test]
    fn full_vram_xmp_off_and_balanced_plan() {
        let hw = pc(vec![gpu("NVIDIA GeForce RTX 5090", GpuVendor::Nvidia, 32607, Some(31700), Some("581.57"))], 128);
        let d = details(reference_pc_memory(4800), 4, PowerPlan::Balanced);
        let out = advise(&AdvisorInput { hw: &hw, details: &d, vram_bytes: 32607 << 20, ram_bytes: 128 << 30, largest_model: Some(("Big-MoE-Q4".into(), 60 << 30)) });
        assert_eq!(rules(&out), ["vram_pressure", "ram_below_rating", "model_offloads", "power_plan"]);
        let ram = out.iter().find(|s| s.rule == "ram_below_rating").unwrap();
        assert_eq!(ram.level, Level::Warn, "offloaded model makes RAM speed matter");
        assert!(ram.observed.contains("4800 MT/s") && ram.observed.contains("6000 MT/s"), "{}", ram.observed);
        assert!(ram.effect.contains("25%"), "{}", ram.effect);
        let off = out.iter().find(|s| s.rule == "model_offloads").unwrap();
        assert!(off.source.contains("50.4") && off.source.contains("15.3"));
        assert!(off.observed.contains("All memory slots are used"), "{}", off.observed);
        assert_eq!(out.iter().find(|s| s.rule == "vram_pressure").unwrap().evidence, Evidence::Measured);
    }

    #[test]
    fn model_bigger_than_all_memory_asks_for_ram() {
        let hw = pc(vec![gpu("NVIDIA GeForce RTX 4070", GpuVendor::Nvidia, 12282, Some(500), Some("581.57"))], 32);
        let d = details(vec![module("DIMM_A2", 16, 5600, 5600, "CT16G56C46U5"), module("DIMM_B2", 16, 5600, 5600, "CT16G56C46U5")], 4, PowerPlan::HighPerformance);
        let out = advise(&AdvisorInput { hw: &hw, details: &d, vram_bytes: 12282 << 20, ram_bytes: 32 << 30, largest_model: Some(("Huge".into(), 60 << 30)) });
        assert_eq!(rules(&out), ["model_exceeds_memory"]);
        assert!(out[0].observed.contains("2 memory slots free"), "{}", out[0].observed);
        assert!(out[0].action.starts_with("Add RAM"));
    }

    #[test]
    fn single_stick_laptop_on_battery_with_old_driver() {
        let mut hw = pc(vec![gpu("NVIDIA GeForce RTX 4060 Laptop GPU", GpuVendor::Nvidia, 8188, Some(100), Some("546.33"))], 16);
        hw.os = "Windows".into();
        let mut d = details(vec![module("ChannelA-DIMM0", 16, 5600, 5600, "M425R2GA3BB0-CWMOD")], 2, PowerPlan::Balanced);
        d.power.on_battery = Some(true);
        let out = advise(&AdvisorInput { hw: &hw, details: &d, vram_bytes: 8188 << 20, ram_bytes: 16 << 30, largest_model: Some(("Small".into(), 4 << 30)) });
        assert_eq!(rules(&out), ["single_channel", "power_plan", "nvidia_driver"]);
        assert!(out[1].observed.contains("battery"));
        assert!(out[2].action.contains("551.61"));
    }

    #[test]
    fn blackwell_needs_a_570_driver() {
        let hw = pc(vec![gpu("NVIDIA GeForce RTX 5080", GpuVendor::Nvidia, 16303, None, Some("566.36"))], 64);
        let d = details(vec![], 4, PowerPlan::Ultimate);
        let out = advise(&AdvisorInput { hw: &hw, details: &d, vram_bytes: 16303 << 20, ram_bytes: 64 << 30, largest_model: None });
        assert_eq!(rules(&out), ["nvidia_driver"]);
        assert!(out[0].action.contains("570.65"));
    }

    #[test]
    fn mac_with_soldered_memory_never_suggests_adding_ram() {
        let mut hw = pc(vec![gpu("Apple GPU (unified memory)", GpuVendor::Apple, 18186, None, None)], 24);
        hw.os = "Darwin".into();
        let d = MachineDetails {
            memory: vec![MemoryModule { slot: "Unified memory".into(), size_bytes: 24 << 30, kind: Some("LPDDR5".into()), ..Default::default() }],
            soldered_memory: true,
            memory_max_bytes: Some(24 << 30),
            power: Power { on_battery: Some(false), low_power_mode: Some(false), ..Default::default() },
            ..Default::default()
        };
        // 13 GB model: over the 17.8 GB GPU share once the cache is counted? No: 13 + 2 = 15 GB fits.
        let fits = advise(&AdvisorInput { hw: &hw, details: &d, vram_bytes: 18186 << 20, ram_bytes: 6 << 30, largest_model: Some(("Qwen3.8-27B-Q3".into(), 13 << 30)) });
        assert_eq!(rules(&fits), ["all_good"]);
        let share = advise(&AdvisorInput { hw: &hw, details: &d, vram_bytes: 18186 << 20, ram_bytes: 6 << 30, largest_model: Some(("Kimi-Linear-48B-Q3".into(), 21 << 30)) });
        assert_eq!(rules(&share), ["model_exceeds_memory"]);
        assert!(share[0].action.contains("cannot be upgraded"));
        let raise = advise(&AdvisorInput { hw: &hw, details: &d, vram_bytes: 18186 << 20, ram_bytes: 6 << 30, largest_model: Some(("Mid".into(), 17 << 30)) });
        assert_eq!(rules(&raise), ["unified_gpu_share"]);
        assert!(!raise[0].action.contains("Add RAM"));
    }

    #[test]
    fn mixed_kits_and_low_power_mode() {
        let hw = pc(vec![gpu("NVIDIA GeForce RTX 3090", GpuVendor::Nvidia, 24576, Some(100), Some("581.57"))], 48);
        let mut d = details(vec![module("DIMM_A2", 16, 3200, 3200, "F4-3200C16-16GVK"), module("DIMM_B2", 32, 3200, 3200, "CMK32GX4M1E3200C16")], 4, PowerPlan::HighPerformance);
        d.power.low_power_mode = Some(true);
        let out = advise(&AdvisorInput { hw: &hw, details: &d, vram_bytes: 24576 << 20, ram_bytes: 48 << 30, largest_model: None });
        assert_eq!(rules(&out), ["power_plan", "mixed_modules"]);
    }

    #[test]
    fn driver_versions() {
        assert_eq!(driver_version("581.57"), Some(581.57));
        assert_eq!(driver_version("550.54.14"), Some(550.54));
        assert_eq!(driver_version("x"), None);
    }
}

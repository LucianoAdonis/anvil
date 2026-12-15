//! Where to keep models, from the detected drives and any measured speeds. Pure.
//!
//! What the drive changes: how long a model takes to load, and, for a model bigger than VRAM and
//! RAM together, how fast it generates (the engine pages weights from disk). Once a model is in
//! memory the drive does not matter: on the reference PC a 22.85 GB model loaded in 11.8 s from a
//! CPU-attached Gen5 drive and 14.0 s from a chipset Gen4 drive, and generated at the same speed.

use serde::{Deserialize, Serialize};

use super::speed::{load_estimate, SpeedKind, SpeedResult};
use super::topology::chipset_uplink;
use super::{Attachment, Bus, Drive, Media};

/// Model size used when the library is empty: a 35B MoE at Q4 (22.85 GB), a common pick for a
/// 24 to 32 GB GPU.
pub const REFERENCE_MODEL_BYTES: u64 = 22_850_000_000;

#[derive(Clone, Debug)]
pub struct ModelRef {
    pub name: String,
    pub bytes: u64,
}

pub struct AdviceInput<'a> {
    pub drives: &'a [Drive],
    pub speeds: &'a [SpeedResult],
    /// Mount that holds the Anvil library (`<home>/models`), e.g. `C:\`.
    pub library_mount: Option<String>,
    /// The library folder itself, for the move plan.
    pub library_dir: String,
    /// Bytes of model files in the library and engine folders.
    pub library_bytes: u64,
    /// Models to estimate load times for (largest first is fine); empty uses the reference size.
    pub models: Vec<ModelRef>,
    pub vram_bytes: u64,
    pub ram_bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Good,
    Info,
    Warn,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Advice {
    pub level: Level,
    pub drive_id: Option<String>,
    pub title: String,
    pub detail: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DriveRank {
    pub drive_id: String,
    pub mount: Option<String>,
    /// MB/s used for estimates: measured when available, otherwise expected from the bus and link.
    pub read_mbps: f64,
    pub measured: bool,
    /// Load time of the first model in `ModelLoad`s (or the reference size), in seconds.
    pub load_s: f64,
    /// Suitable for a model library (an SSD with room for it).
    pub eligible: bool,
    pub reason: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DriveLoad {
    pub drive_id: String,
    pub seconds: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ModelLoad {
    pub name: String,
    pub bytes: u64,
    /// Fits in VRAM plus RAM: the drive affects load time only.
    pub fits_memory: bool,
    pub loads: Vec<DriveLoad>,
}

/// Steps to put the library on another drive. Anvil shows them; it never moves files itself.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MovePlan {
    pub from_mount: String,
    pub to_drive_id: String,
    pub to_mount: String,
    pub target_dir: String,
    pub bytes: u64,
    /// Seconds saved per load of the first model.
    pub saves_s: f64,
    pub steps: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StorageAdvice {
    pub ranking: Vec<DriveRank>,
    /// Best drive for the model library.
    pub best: Option<String>,
    pub advice: Vec<Advice>,
    pub models: Vec<ModelLoad>,
    pub move_plan: Option<MovePlan>,
    /// Plans for every other suitable drive, including slower ones (`saves_s` below zero).
    pub move_plans: Vec<MovePlan>,
}

/// Sequential read speed to expect without a measurement, in MB/s: about 80% of the PCIe link
/// for NVMe, SATA's practical ceiling for SATA SSDs, typical figures otherwise.
pub fn expected_read_mbps(d: &Drive) -> f64 {
    match (d.bus, d.media) {
        (_, Media::Hdd) => if d.bus == Bus::Usb { 150.0 } else { 180.0 },
        (Bus::Nvme, _) => d.link.and_then(|l| l.current_ceiling_mbps()).map(|c| c * 0.8).unwrap_or(3000.0),
        (Bus::Sata, _) => 530.0,
        (Bus::Usb, _) => 400.0,
        _ => 500.0,
    }
}

/// Measured read speed for a drive, else the expectation.
pub fn read_mbps(d: &Drive, speeds: &[SpeedResult]) -> (f64, bool) {
    match speeds.iter().find(|s| s.drive_id == d.id && s.kind == SpeedKind::Read && s.cache_bypassed) {
        Some(s) => (s.mb_per_s, true),
        None => (expected_read_mbps(d), false),
    }
}

fn mount(d: &Drive) -> Option<String> {
    d.main_volume().map(|v| v.mount.clone())
}

fn name(d: &Drive) -> String {
    match mount(d) {
        Some(m) => format!("{} ({})", m.trim_end_matches('\\'), d.model),
        None => d.model.clone(),
    }
}

fn link_text(d: &Drive) -> Option<String> {
    let l = d.link?;
    Some(format!("PCIe {}.0 x{}", l.current_gen?, l.current_width?))
}

fn secs(s: f64) -> String {
    if s >= 90.0 { format!("{:.1} min", s / 60.0) } else if s >= 10.0 { format!("{s:.0} s") } else { format!("{s:.1} s") }
}

/// Binary units, as the app shows every size and free space (format.ts `bytes`), so a drive's
/// notice and its row on the Storage page read the same number.
fn gb(b: u64) -> String {
    format!("{:.1} GiB", b as f64 / (1u64 << 30) as f64)
}

pub fn advise(input: &AdviceInput) -> StorageAdvice {
    let models: Vec<ModelRef> = if input.models.is_empty() {
        vec![ModelRef { name: "a 22.9 GB model (35B MoE at Q4)".into(), bytes: REFERENCE_MODEL_BYTES }]
    } else {
        input.models.clone()
    };
    let first = models[0].bytes;
    let need = input.library_bytes.max(first) + (50 << 30);
    let with_volumes: Vec<&Drive> = input.drives.iter().filter(|d| !d.volumes.is_empty()).collect();

    let mut ranking: Vec<DriveRank> = with_volumes
        .iter()
        .map(|d| {
            let (mbps, measured) = read_mbps(d, input.speeds);
            let on_library = input.library_mount.as_deref().is_some_and(|m| d.holds_mount(m));
            // The library's own files already count toward the space it needs on its drive.
            let free = d.free_bytes() + if on_library { input.library_bytes } else { 0 };
            let (eligible, reason) = if d.media == Media::Hdd {
                (false, "Hard drive: loads take minutes.".to_string())
            } else if d.bus == Bus::Usb {
                (false, "External USB drive: slower and can disconnect.".to_string())
            } else if free < need {
                (false, format!("Only {} free; the library needs about {}.", gb(free), gb(need)))
            } else {
                let attach = match d.attachment {
                    Attachment::Cpu => "likely on CPU lanes",
                    Attachment::Chipset => "likely behind the chipset",
                    Attachment::Unknown => "attachment unknown",
                };
                let link = link_text(d).map(|l| format!("{l}, ")).unwrap_or_default();
                (true, format!("{link}{attach}, {} free.", gb(d.free_bytes())))
            };
            DriveRank { drive_id: d.id.clone(), mount: mount(d), read_mbps: mbps, measured, load_s: load_estimate(first, mbps).total_s, eligible, reason }
        })
        .collect();
    // Eligible first, then by speed with a small edge for CPU lanes (no uplink to share).
    let score = |r: &DriveRank| {
        let cpu = input.drives.iter().find(|d| d.id == r.drive_id).is_some_and(|d| d.attachment == Attachment::Cpu);
        r.read_mbps * if cpu { 1.05 } else { 1.0 }
    };
    ranking.sort_by(|a, b| b.eligible.cmp(&a.eligible).then(score(b).total_cmp(&score(a))));
    let best = ranking.iter().find(|r| r.eligible).map(|r| r.drive_id.clone());

    let model_loads: Vec<ModelLoad> = models
        .iter()
        .map(|m| ModelLoad {
            name: m.name.clone(),
            bytes: m.bytes,
            fits_memory: m.bytes <= input.vram_bytes + input.ram_bytes,
            loads: ranking.iter().map(|r| DriveLoad { drive_id: r.drive_id.clone(), seconds: load_estimate(m.bytes, r.read_mbps).total_s }).collect(),
        })
        .collect();

    let mut advice = Vec::new();
    let drive = |id: &str| input.drives.iter().find(|d| d.id == id);
    let rank = |id: &str| ranking.iter().find(|r| r.drive_id == id);
    let lib_drive = input.library_mount.as_deref().and_then(|m| with_volumes.iter().find(|d| d.holds_mount(m)).copied());

    if let Some(b) = best.as_deref().and_then(drive) {
        let r = rank(&b.id).unwrap();
        advice.push(Advice {
            level: Level::Good,
            drive_id: Some(b.id.clone()),
            title: format!("Keep models on {}", name(b)),
            detail: format!(
                "Fastest drive with room for the library: {} Expected load of {}: about {} ({} MB/s read{}).",
                r.reason,
                models[0].name,
                secs(r.load_s),
                r.read_mbps.round(),
                if r.measured { ", measured" } else { ", expected; run a read test to measure" }
            ),
        });
    }

    let plan_to = |lib: &Drive, to: &Drive| -> MovePlan {
        let (lr, tr) = (rank(&lib.id).unwrap(), rank(&to.id).unwrap());
        let to_mount = mount(to).unwrap_or_default();
        let target_dir = format!("{}Anvil{}models", to_mount, if to_mount.contains('\\') { "\\" } else { "/" });
        MovePlan {
            from_mount: mount(lib).unwrap_or_default(),
            to_drive_id: to.id.clone(),
            to_mount,
            target_dir: target_dir.clone(),
            bytes: input.library_bytes,
            saves_s: lr.load_s - tr.load_s,
            steps: move_steps(&input.library_dir, &target_dir, input.library_bytes),
        }
    };
    // A plan for every suitable drive the library is not on; the UI shows the one picked.
    let move_plans: Vec<MovePlan> = match lib_drive {
        Some(lib) => ranking.iter().filter(|r| r.eligible && r.drive_id != lib.id).filter_map(|r| drive(&r.drive_id)).map(|to| plan_to(lib, to)).collect(),
        None => vec![],
    };
    let mut move_plan = None;
    if let (Some(lib), Some(b)) = (lib_drive, best.as_deref().and_then(drive)) {
        let (lr, br) = (rank(&lib.id).unwrap(), rank(&b.id).unwrap());
        let saves = lr.load_s - br.load_s;
        if lib.id != b.id && (saves >= 1.0 || !lr.eligible) {
            advice.push(Advice {
                level: if lr.eligible { Level::Info } else { Level::Warn },
                drive_id: Some(lib.id.clone()),
                title: format!("The library is on {}", name(lib)),
                detail: format!("{} would load {} about {} faster per load ({} instead of {}).", name(b), models[0].name, secs(saves), secs(br.load_s), secs(lr.load_s)),
            });
            move_plan = Some(plan_to(lib, b));
        }
    }

    for d in &with_volumes {
        let n = name(d);
        if let Some(l) = d.link {
            if l.below_max_gen() {
                advice.push(Advice {
                    level: Level::Warn,
                    drive_id: Some(d.id.clone()),
                    title: format!("{n} runs at PCIe {}.0 but supports {}.0", l.current_gen.unwrap(), l.max_gen.unwrap()),
                    detail: "The slot or the chipset limits it, so sequential reads top out near half of what the drive can do. A CPU-connected M.2 slot of the drive's generation restores it; check the board manual first, because some CPU M.2 slots take lanes from the GPU slot.".into(),
                });
            }
            if l.below_max_width() {
                advice.push(Advice {
                    level: Level::Warn,
                    drive_id: Some(d.id.clone()),
                    title: format!("{n} runs on x{} of its x{} lanes", l.current_width.unwrap(), l.max_width.unwrap()),
                    detail: "Bandwidth is cut in proportion. Boards often share lanes between M.2 slots, SATA ports or the second x16 slot; the manual's lane-sharing table says which.".into(),
                });
            }
        }
        if d.attachment == Attachment::Chipset && d.media != Media::Hdd {
            let uplink = d.chipset.as_deref().and_then(chipset_uplink).map(|u| format!(" ({u})")).unwrap_or_default();
            let others = if d.shares_uplink_with.is_empty() {
                "other chipset devices (USB, SATA, network)".to_string()
            } else {
                let mut v = d.shares_uplink_with.iter().take(6).cloned().collect::<Vec<_>>().join(", ");
                if d.shares_uplink_with.len() > 6 {
                    v.push_str(&format!(" and {} more", d.shares_uplink_with.len() - 6));
                }
                v
            };
            advice.push(Advice {
                level: Level::Info,
                drive_id: Some(d.id.clone()),
                title: format!("{n} likely shares the chipset uplink"),
                detail: format!(
                    "It reaches the CPU through the chipset's single link{uplink}, shared with {others}. A big copy to or from those devices while a model loads slows the load. Generation speed is unaffected once the model is in memory."
                ),
            });
        }
        if d.media == Media::Hdd {
            let s = load_estimate(first, rank(&d.id).map(|r| r.read_mbps).unwrap_or(180.0)).total_s;
            advice.push(Advice {
                level: Level::Warn,
                drive_id: Some(d.id.clone()),
                title: format!("Do not keep models on {n}"),
                detail: format!(
                    "A hard drive reads about 150 to 250 MB/s: loading {} would take about {}.{} Use it for backups and archives.",
                    models[0].name,
                    secs(s),
                    if d.smr_suspected { " This model is on public lists of shingled (SMR) drives, so long writes such as a model download can slow to a crawl." } else { "" }
                ),
            });
        }
        if d.media != Media::Hdd {
            if let Some(v) = d.main_volume().filter(|v| v.total_bytes > 0 && (v.free_bytes as f64) < v.total_bytes as f64 * 0.1) {
                advice.push(Advice {
                    level: Level::Warn,
                    drive_id: Some(d.id.clone()),
                    title: format!("{n} is almost full"),
                    detail: format!("{} free. SSDs write slower when nearly full, and downloads check for space first.", gb(v.free_bytes)),
                });
            }
        }
    }

    if let Some(m) = model_loads.iter().find(|m| !m.fits_memory) {
        advice.push(Advice {
            level: Level::Warn,
            drive_id: best.clone(),
            title: format!("{} is bigger than VRAM plus RAM", m.name),
            detail: "The engine will page weights from disk while it generates, so drive speed now sets tokens per second, not just load time. Keep it on the fastest NVMe drive, ideally on CPU lanes.".into(),
        });
    } else if best.is_some() {
        advice.push(Advice {
            level: Level::Info,
            drive_id: None,
            title: "The drive changes load time, not generation speed".into(),
            detail: "Once a model fits in VRAM and RAM, tokens per second are the same from any drive. A second load of the same file is often faster because the OS cache still holds it.".into(),
        });
    }

    StorageAdvice { ranking, best, advice, models: model_loads, move_plan, move_plans }
}

/// Steps to move the library. Shown only; Anvil does not run them.
pub fn move_steps(from: &str, to: &str, bytes: u64) -> Vec<String> {
    let copy = if cfg!(windows) || from.contains('\\') {
        format!("robocopy \"{from}\" \"{to}\" /E /COPY:DAT /R:1 /W:1")
    } else {
        format!("rsync -a --progress \"{from}/\" \"{to}/\"")
    };
    vec![
        "Stop every running engine and pause downloads, so no model file is open.".into(),
        format!("Copy the library ({}) to the new folder, keeping the publisher/repo layout: {copy}", gb(bytes)),
        format!("In Settings, Models, add {to} as a model folder, then check the Models page lists every file from it."),
        "Open one model per engine and load it; use Hash on the Models page to compare a copy with its original if in doubt.".into(),
        format!(
            "To make it the library itself (where downloads go), copy the rest of the Anvil folder (profiles, results, settings.json) next to it, set ANVIL_HOME to {} and restart Anvil.",
            to.trim_end_matches(['\\', '/']).trim_end_matches("models").trim_end_matches(['\\', '/'])
        ),
        "Re-run Adopt and Link on the Models page: hard links cannot cross drives, so engine folders on the old drive need their own links or copies.".into(),
        format!("Only after everything loads from the new drive, delete the old copies in {from} yourself."),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::windows;

    fn exia() -> Vec<Drive> {
        windows::parse(include_str!("../../tests/fixtures/storage-windows-exia.json"))
    }

    fn input<'a>(drives: &'a [Drive], speeds: &'a [SpeedResult], lib: &str) -> AdviceInput<'a> {
        AdviceInput {
            drives,
            speeds,
            library_mount: Some(lib.into()),
            library_dir: format!("{lib}Users\\me\\Anvil\\models"),
            library_bytes: 200_000_000_000,
            models: vec![ModelRef { name: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf".into(), bytes: REFERENCE_MODEL_BYTES }],
            vram_bytes: 32 << 30,
            ram_bytes: 128 << 30,
        }
    }

    fn speed(id: &str, mb: f64) -> SpeedResult {
        SpeedResult { drive_id: id.into(), mount: "x".into(), kind: SpeedKind::Read, bytes: 1, seconds: 1.0, mb_per_s: mb, source: "f".into(), cache_bypassed: true, at: "t".into() }
    }

    #[test]
    fn exia_prefers_the_cpu_gen5_drive() {
        let d = exia();
        let a = advise(&input(&d, &[], "C:\\"));
        assert_eq!(a.best.as_deref(), Some("disk1"));
        assert_eq!(a.ranking[0].drive_id, "disk1");
        assert_eq!(a.ranking[1].drive_id, "disk2");
        let hdd = a.ranking.iter().find(|r| r.drive_id == "disk0").unwrap();
        assert!(!hdd.eligible);
        assert!(a.move_plan.is_none(), "library already on the best drive");
        // E: is still offered, honestly slower.
        assert_eq!(a.move_plans.len(), 1);
        assert_eq!(a.move_plans[0].to_mount, "E:\\");
        assert!(a.move_plans[0].saves_s < 0.0);
        assert!(a.advice[0].title.contains("C:"));
        // The T500 shares the chipset uplink; the HDD is a warning with the SMR note.
        assert!(a.advice.iter().any(|x| x.drive_id.as_deref() == Some("disk2") && x.title.contains("chipset uplink") && x.detail.contains("PCIe 4.0 x4")));
        let h = a.advice.iter().find(|x| x.drive_id.as_deref() == Some("disk0") && x.level == Level::Warn).unwrap();
        assert!(h.detail.contains("SMR"));
        assert!(a.advice.iter().any(|x| x.title.contains("not generation speed")));
        // Estimates in the same range as the measured 11.8 s and 14.0 s.
        let m = &a.models[0];
        let c = m.loads.iter().find(|l| l.drive_id == "disk1").unwrap().seconds;
        let e = m.loads.iter().find(|l| l.drive_id == "disk2").unwrap().seconds;
        assert!(c < e && c > 10.0 && e < 16.0, "{c} {e}");
    }

    #[test]
    fn plans_a_move_off_a_slower_drive_using_measurements() {
        let d = exia();
        let speeds = [speed("disk1", 11_500.0), speed("disk2", 6_400.0)];
        let a = advise(&input(&d, &speeds, "E:\\"));
        let p = a.move_plan.expect("move plan");
        assert_eq!(p.to_mount, "C:\\");
        assert_eq!(p.target_dir, "C:\\Anvil\\models");
        assert!(p.saves_s > 1.0);
        assert!(p.steps.iter().any(|s| s.contains("robocopy")));
        assert!(p.steps.iter().any(|s| s.contains("set ANVIL_HOME to C:\\Anvil and")), "{:?}", p.steps);
        assert!(a.ranking[0].measured);
    }

    #[test]
    fn library_on_the_hdd_is_a_warning() {
        let d = exia();
        let a = advise(&input(&d, &[], "D:\\"));
        assert!(a.move_plan.is_some());
        assert!(a.advice.iter().any(|x| x.level == Level::Warn && x.title.starts_with("The library is on D:")));
    }

    #[test]
    fn link_downgrades_and_oversized_models() {
        let mut d = exia();
        let t500 = d.iter_mut().find(|x| x.id == "disk2").unwrap();
        t500.link = Some(crate::storage::PcieLink { current_gen: Some(4), current_width: Some(2), max_gen: Some(5), max_width: Some(4) });
        let mut i = input(&d, &[], "C:\\");
        i.models = vec![ModelRef { name: "DeepSeek 671B Q4".into(), bytes: 400_000_000_000 }];
        let a = advise(&i);
        assert!(a.advice.iter().any(|x| x.title.contains("PCIe 4.0 but supports 5.0")));
        assert!(a.advice.iter().any(|x| x.title.contains("x2 of its x4")));
        assert!(a.advice.iter().any(|x| x.title.contains("bigger than VRAM plus RAM")));
        assert!(!a.models[0].fits_memory);
    }

    #[test]
    fn no_text_uses_em_dashes() {
        let d = exia();
        let a = advise(&input(&d, &[], "D:\\"));
        let all = serde_json::to_string(&a).unwrap();
        assert!(!all.contains('\u{2014}'));
    }
}

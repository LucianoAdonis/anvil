//! Storage insights: which physical drives this machine has, how each one is attached (NVMe link
//! generation and width, CPU lanes or chipset), how fast it reads, and where model files should
//! live.
//!
//! Detection is per platform (`windows`, `linux`; macOS falls back to the mounted volumes) and
//! every parser is pure and tested against output captured on a real machine. The read and write
//! tests are in `speed`, the recommendations in `advice`.
//!
//! CPU-or-chipset attachment is inferred from the PCI parent chain and is never certain: a
//! motherboard can route a slot through a switch Windows does not name, and the chipset bridge IDs
//! are a known list, not a guarantee. Everything inferred says "likely".

pub mod advice;
pub mod linux;
pub mod service;
pub mod speed;
pub mod topology;
pub mod windows;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Bus {
    Nvme,
    Sata,
    Usb,
    Sas,
    Raid,
    Virtual,
    Other,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Media {
    Ssd,
    Hdd,
    Unknown,
}

/// Where the drive's controller connects. Always an inference; see `attachment_basis`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Attachment {
    Cpu,
    Chipset,
    Unknown,
}

/// A PCIe link as the controller reports it. Generations are 1 to 6 (2.5 to 64 GT/s).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct PcieLink {
    pub current_gen: Option<u8>,
    pub current_width: Option<u8>,
    pub max_gen: Option<u8>,
    pub max_width: Option<u8>,
}

impl PcieLink {
    /// Usable one-direction bandwidth of the negotiated link in MB/s (after line encoding), or
    /// None when the generation or width is unknown.
    pub fn current_ceiling_mbps(&self) -> Option<f64> {
        Some(lane_mbps(self.current_gen?)? * self.current_width? as f64)
    }
    pub fn max_ceiling_mbps(&self) -> Option<f64> {
        Some(lane_mbps(self.max_gen?)? * self.max_width? as f64)
    }
    /// The drive runs below the generation it supports (a Gen5 drive in a Gen4 slot).
    pub fn below_max_gen(&self) -> bool {
        matches!((self.current_gen, self.max_gen), (Some(c), Some(m)) if c < m)
    }
    /// The drive runs on fewer lanes than it supports (x2 of x4).
    pub fn below_max_width(&self) -> bool {
        matches!((self.current_width, self.max_width), (Some(c), Some(m)) if c < m)
    }
}

/// One PCIe lane's usable bandwidth in MB/s for a generation (Gen1 and Gen2 use 8b/10b encoding,
/// Gen3 to Gen5 128b/130b; Gen6 is counted at its raw 64 GT/s less FLIT overhead, about 7.56 GB/s).
pub fn lane_mbps(gen_: u8) -> Option<f64> {
    Some(match gen_ {
        1 => 250.0,
        2 => 500.0,
        3 => 984.6,
        4 => 1969.2,
        5 => 3938.5,
        6 => 7563.0,
        _ => return None,
    })
}

/// A mounted volume on a drive.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Volume {
    /// `C:\` on Windows, `/` or `/mnt/models` elsewhere.
    pub mount: String,
    pub label: Option<String>,
    pub total_bytes: u64,
    pub free_bytes: u64,
}

/// One physical drive.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Drive {
    /// Stable within one machine: the Windows disk number (`disk1`) or the block device (`nvme0n1`).
    pub id: String,
    pub model: String,
    pub bus: Bus,
    pub media: Media,
    pub size_bytes: u64,
    pub volumes: Vec<Volume>,
    /// NVMe only: the controller's negotiated and maximum PCIe link.
    pub link: Option<PcieLink>,
    pub attachment: Attachment,
    /// Why the attachment was inferred, worded with "likely", or why it could not be.
    pub attachment_basis: String,
    /// For chipset-attached drives: the chipset when recognised, e.g. "AMD Promontory 21".
    pub chipset: Option<String>,
    /// Other devices behind the same chipset uplink, e.g. "SATA controller (ST8000DM004-2U9188)".
    pub shares_uplink_with: Vec<String>,
    /// The model is on public lists of shingled (SMR) hard drives: sustained writes slow sharply.
    pub smr_suspected: bool,
}

impl Drive {
    pub fn free_bytes(&self) -> u64 {
        self.volumes.iter().map(|v| v.free_bytes).sum()
    }
    /// The volume with the most free space, where a library would go.
    pub fn main_volume(&self) -> Option<&Volume> {
        self.volumes.iter().max_by_key(|v| v.free_bytes)
    }
    pub fn holds_mount(&self, mount: &str) -> bool {
        self.volumes.iter().any(|v| same_mount(&v.mount, mount))
    }
}

/// Mount points compare case-insensitively on Windows (`c:\` is `C:\`), with or without the
/// trailing separator.
pub fn same_mount(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        let t = s.trim_end_matches(['\\', '/']);
        if cfg!(windows) || t.len() == 2 && t.ends_with(':') { t.to_ascii_lowercase() } else { t.to_string() }
    };
    norm(a) == norm(b)
}

/// The mount point (from `mounts`) that holds `path`: the longest matching prefix. Case-insensitive
/// for drive letters; separators `\` and `/` are treated alike.
pub fn mount_of(path: &str, mounts: &[String]) -> Option<String> {
    let p = path.replace('\\', "/").to_ascii_lowercase();
    mounts
        .iter()
        .filter(|m| {
            let mm = m.replace('\\', "/").to_ascii_lowercase();
            let mm = mm.trim_end_matches('/');
            mm.is_empty() || p == mm || p.starts_with(&format!("{mm}/"))
        })
        .max_by_key(|m| m.trim_end_matches(['\\', '/']).len())
        .cloned()
}

/// Model names on public lists of drive-managed SMR hard drives (Seagate Barracuda DM004/DM005/
/// DM008 and LM015/LM024/LM048, Seagate Archive, WD Red EFAX, WD Blue EZAZ and SPZX, Toshiba
/// DT02 and MQ04). A miss does not prove a drive is CMR.
pub fn smr_suspected(model: &str) -> bool {
    let m = model.to_ascii_uppercase();
    const SEAGATE: [&str; 6] = ["DM004", "DM005", "DM008", "LM015", "LM024", "LM048"];
    (m.starts_with("ST") && (SEAGATE.iter().any(|s| m.contains(s)) || m.contains("AS0002") || m.contains("8000AS") || m.contains("5000AS")))
        || (m.starts_with("WD") && (m.contains("EFAX") || m.contains("EZAZ") || m.contains("SPZX")))
        || m.contains("DT02ABA")
        || m.contains("MQ04ABB")
        || m.contains("MQ04ABD")
}

/// Drives from the mounted volumes alone (macOS, or when the platform probe fails): one drive per
/// volume, nothing about links or attachment.
pub fn from_volumes() -> Vec<Drive> {
    let Ok(disks) = sysinfo::Disks::new_with_refreshed_list() else { return Vec::new() };
    disks.iter()
        .filter(|d| d.total_space() > 0)
        // macOS: `/System/Volumes/*` (Data, VM, Preboot) are parts of the startup disk mounted
        // at `/`; listing them showed one SSD twice and pointed the write test at a root-owned
        // folder (`hardware::dedupe_apfs` does the same for the Hardware page).
        .filter(|d| !d.mount_point().starts_with("/System/Volumes"))
        .enumerate()
        .map(|(i, d)| {
            let mount = d.mount_point().display().to_string();
            let media = match d.kind() {
                sysinfo::DiskKind::SSD => Media::Ssd,
                sysinfo::DiskKind::HDD => Media::Hdd,
                _ => Media::Unknown,
            };
            let model = d.name().to_string_lossy().to_string();
            Drive {
                id: format!("vol{i}"),
                smr_suspected: smr_suspected(&model),
                model,
                bus: if d.is_removable() { Bus::Usb } else { Bus::Other },
                media,
                size_bytes: d.total_space(),
                volumes: vec![Volume { mount, label: None, total_bytes: d.total_space(), free_bytes: d.available_space() }],
                link: None,
                attachment: Attachment::Unknown,
                attachment_basis: "Not inferred on this platform: only the mounted volume is known.".into(),
                chipset: None,
                shares_uplink_with: vec![],
            }
        })
        .collect()
}

/// Read the drives. On Windows this runs one hidden PowerShell call (about 2 seconds).
pub fn detect() -> Vec<Drive> {
    #[cfg(windows)]
    {
        if let Some(d) = windows::detect().filter(|d| !d.is_empty()) {
            return d;
        }
    }
    #[cfg(target_os = "linux")]
    {
        let d = linux::detect();
        if !d.is_empty() {
            return d;
        }
    }
    from_volumes()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_ceilings() {
        let gen5 = PcieLink { current_gen: Some(5), current_width: Some(4), max_gen: Some(5), max_width: Some(4) };
        assert_eq!(gen5.current_ceiling_mbps().unwrap().round(), 15754.0);
        let t500 = PcieLink { current_gen: Some(4), current_width: Some(4), max_gen: Some(4), max_width: Some(4) };
        assert_eq!(t500.current_ceiling_mbps().unwrap().round(), 7877.0);
        let slowed = PcieLink { current_gen: Some(4), current_width: Some(2), max_gen: Some(5), max_width: Some(4) };
        assert!(slowed.below_max_gen() && slowed.below_max_width());
        assert!(!gen5.below_max_gen() && !gen5.below_max_width());
        assert_eq!(PcieLink::default().current_ceiling_mbps(), None);
        assert_eq!(lane_mbps(9), None);
    }

    #[test]
    fn mounts() {
        let m = vec!["C:\\".to_string(), "E:\\".to_string(), "/".to_string(), "/mnt/models".to_string()];
        assert_eq!(mount_of("c:\\Users\\me\\Anvil\\models", &m).as_deref(), Some("C:\\"));
        assert_eq!(mount_of("E:/lm/x.gguf", &m).as_deref(), Some("E:\\"));
        assert_eq!(mount_of("/mnt/models/a.gguf", &m).as_deref(), Some("/mnt/models"));
        assert_eq!(mount_of("/home/me/a.gguf", &m).as_deref(), Some("/"));
        assert_eq!(mount_of("/mnt/modelsx/a", &m).as_deref(), Some("/"));
        assert!(same_mount("c:\\", "C:\\"));
        assert!(same_mount("C:", "C:\\"));
        assert!(!same_mount("C:\\", "E:\\"));
    }

    #[test]
    fn smr_list() {
        assert!(smr_suspected("ST8000DM004-2U9188"));
        assert!(smr_suspected("WDC WD60EFAX-68JH4N1"));
        assert!(smr_suspected("TOSHIBA DT02ABA400"));
        assert!(!smr_suspected("ST8000VN004-2M2101"));
        assert!(!smr_suspected("KINGSTON SFYR2S2T0"));
        assert!(!smr_suspected("WDC WD80EFZZ-68BTXN0"));
    }
}

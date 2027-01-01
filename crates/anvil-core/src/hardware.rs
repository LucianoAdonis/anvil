//! What machine this is: CPU, memory, GPUs, disks.

pub mod check;

use serde::{Deserialize, Serialize};

use crate::engines::install::GpuVendor;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Gpu {
    pub name: String,
    pub vendor: GpuVendor,
    pub vram_total_mb: u64,
    pub vram_used_mb: Option<u64>,
    pub driver: Option<String>,
    pub utilization_pct: Option<u32>,
    pub temperature_c: Option<u32>,
    /// The GPU uses system RAM (Apple Silicon, AMD APUs such as Strix Halo, Intel integrated
    /// graphics): its memory is carved out of RAM, not added to it.
    #[serde(default)]
    pub unified: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Disk {
    pub name: String,
    pub mount: String,
    pub kind: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HardwareInfo {
    pub os: String,
    pub os_version: Option<String>,
    pub cpu_brand: String,
    pub cpu_cores: usize,
    pub cpu_threads: usize,
    pub ram_total_bytes: u64,
    pub ram_available_bytes: u64,
    pub gpus: Vec<Gpu>,
    pub disks: Vec<Disk>,
}

/// The part stored with benchmark results: enough to compare machines, nothing identifying.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HardwareSummary {
    pub os: String,
    pub cpu: String,
    pub ram_gb: u64,
    pub gpus: Vec<String>,
    pub vram_gb: u64,
}

impl HardwareInfo {
    pub fn summary(&self) -> HardwareSummary {
        HardwareSummary {
            os: self.os.clone(),
            cpu: self.cpu_brand.clone(),
            ram_gb: (self.ram_total_bytes as f64 / (1u64 << 30) as f64).round() as u64,
            gpus: self.gpus.iter().map(|g| g.name.clone()).collect(),
            vram_gb: (self.gpus.iter().map(|g| g.vram_total_mb).sum::<u64>() as f64 / 1024.0).round() as u64,
        }
    }

    /// Memory a model can use, as (GPU bytes, RAM bytes left for CPU offload). On unified memory
    /// (Apple Silicon) the GPU budget is carved out of RAM, so only the remainder is offload room;
    /// counting both would promise the same gigabytes twice.
    ///
    /// Several discrete GPUs of one vendor (4 GB or more each) count together, as llama.cpp
    /// splits the layers across them, less 1 GiB for each card after the first (its own
    /// buffers). Otherwise the largest GPU counts.
    pub fn fit_budget(&self) -> (u64, u64) {
        let gpus = self.split_gpus();
        let vram_mb = if gpus.len() > 1 {
            gpus.iter().map(|g| g.vram_total_mb).sum::<u64>().saturating_sub(1024 * (gpus.len() as u64 - 1))
        } else {
            self.gpus.iter().map(|g| g.vram_total_mb).max().unwrap_or(0)
        };
        let vram = vram_mb * (1 << 20);
        let unified = self.unified_memory();
        let ram = if unified { self.ram_total_bytes.saturating_sub(vram) } else { self.ram_total_bytes };
        (vram, ram)
    }

    /// The discrete GPUs a model is split across: the primary vendor's, 4 GB or more, not
    /// integrated.
    pub fn split_gpus(&self) -> Vec<&Gpu> {
        let primary = self.primary_gpu_vendor();
        self.gpus.iter().filter(|g| !g.unified && g.vendor == primary && g.vendor != GpuVendor::Apple && g.vram_total_mb >= 4096).collect()
    }

    /// The GPU a model runs on shares system RAM: an Apple GPU, or only integrated GPUs.
    pub fn unified_memory(&self) -> bool {
        self.gpus.iter().any(|g| g.vendor == GpuVendor::Apple) || (!self.gpus.is_empty() && self.gpus.iter().all(|g| g.unified))
    }

    pub fn primary_gpu_vendor(&self) -> GpuVendor {
        self.gpus.iter().max_by_key(|g| g.vram_total_mb).map(|g| g.vendor).unwrap_or(GpuVendor::None)
    }
}

/// Estimated share of `total_mb` of unified memory the GPU may use on Apple Silicon by default
/// (macOS' GPU wired limit): two thirds up to 16 GB, three quarters above. `detect` reads the real
/// value instead when it can (`gpu_limit::current_budget_mb`).
pub fn apple_gpu_budget_mb(total_mb: u64) -> u64 {
    crate::gpu_limit::estimated_default_mb(total_mb)
}

/// Whether a GPU (by vendor and name) is integrated and uses system RAM: AMD "Radeon(TM)
/// Graphics" and the Radeon 8060S/890M/780M style APU names (not "RX" cards), Intel UHD, Iris
/// and the "Arc(TM) Graphics" of Core Ultra chips (not Arc A/B cards), and Apple.
pub fn integrated_by_name(vendor: GpuVendor, name: &str) -> bool {
    let n = name.to_lowercase().replace("(tm)", "").replace("(r)", "");
    let words: Vec<&str> = n.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect();
    match vendor {
        GpuVendor::Apple => true,
        GpuVendor::Amd => {
            if words.contains(&"rx") || words.contains(&"pro") || words.contains(&"instinct") {
                return false;
            }
            let apu_model = words.iter().any(|w| (w.ends_with('m') || w.ends_with('s')) && w.len() >= 4 && w[..w.len() - 1].chars().all(|c| c.is_ascii_digit()));
            apu_model || n.trim().ends_with("radeon graphics") || words.windows(2).any(|p| p == ["radeon", "graphics"])
        }
        GpuVendor::Intel => {
            let arc_card = words.windows(2).any(|p| p[0] == "arc" && p[1].len() >= 2 && (p[1].starts_with('a') || p[1].starts_with('b')) && p[1][1..].chars().all(|c| c.is_ascii_digit()));
            !arc_card && (words.contains(&"uhd") || words.contains(&"iris") || words.contains(&"graphics") || words.contains(&"hd"))
        }
        _ => false,
    }
}

/// Vendor from a GPU name, case-insensitive: "nvidia", "geforce", "rtx", "quadro", "tesla" ->
/// Nvidia; "amd", "radeon" -> Amd; "intel", "arc", "iris", "uhd graphics" -> Intel;
/// "apple" -> Apple; anything else None.
pub fn vendor_from_name(name: &str) -> GpuVendor {
    let lower = name.to_lowercase();
    if lower.contains("nvidia") || lower.contains("geforce") || lower.contains("rtx") || lower.contains("quadro") || lower.contains("tesla") {
        return GpuVendor::Nvidia;
    }
    if lower.contains("amd") || lower.contains("radeon") {
        return GpuVendor::Amd;
    }
    if lower.contains("intel") || lower.contains("arc") || lower.contains("iris") || lower.contains("uhd graphics") {
        return GpuVendor::Intel;
    }
    if lower.contains("apple") {
        return GpuVendor::Apple;
    }
    GpuVendor::None
}

/// Parse the output of
/// `nvidia-smi --query-gpu=name,memory.total,memory.used,driver_version,utilization.gpu,temperature.gpu --format=csv,noheader,nounits`.
/// One GPU per non-empty line, comma-separated, fields trimmed. memory values are MiB integers.
/// Fields that are `[N/A]`, `N/A`, empty or unparsable become `None` (for memory.total: 0).
/// Lines with fewer than 2 fields are skipped. Vendor is always Nvidia.
pub fn parse_nvidia_smi(csv: &str) -> Vec<Gpu> {
    let mut gpus = Vec::new();
    for line in csv.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let fields: Vec<&str> = trimmed.split(',').map(|s| s.trim()).collect();
        if fields.len() < 2 {
            continue;
        }

        let name = fields[0].to_string();
        
        // Parse vram_total_mb (index 1)
        let vram_total_mb = parse_nvidia_value::<u64>(fields.get(1).copied()).unwrap_or(0);
        
        // Parse vram_used_mb (index 2)
        let vram_used_mb = parse_nvidia_value::<u64>(fields.get(2).copied());
        
        // Parse driver_version (index 3)
        let driver = fields.get(3).and_then(|s| {
            if s.is_empty() || *s == "N/A" || *s == "[N/A]" {
                None
            } else {
                Some(s.to_string())
            }
        });
        
        // Parse utilization.gpu (index 4)
        let utilization_pct = parse_nvidia_value::<u32>(fields.get(4).copied());
        
        // Parse temperature.gpu (index 5)
        let temperature_c = parse_nvidia_value::<u32>(fields.get(5).copied());

        gpus.push(Gpu {
            name,
            vendor: GpuVendor::Nvidia,
            vram_total_mb,
            vram_used_mb,
            driver,
            utilization_pct,
            temperature_c,
            unified: false,
        });
    }
    gpus
}

fn parse_nvidia_value<T: std::str::FromStr>(s: Option<&str>) -> Option<T> {
    match s {
        Some(val) if val.is_empty() || val == "N/A" || val == "[N/A]" => None,
        Some(val) => val.parse::<T>().ok(),
        None => None,
    }
}

fn nvidia_gpus() -> Vec<Gpu> {
    let gpus = nvidia_smi_at("nvidia-smi");
    // WSL puts nvidia-smi outside PATH.
    #[cfg(target_os = "linux")]
    if gpus.is_empty() && std::path::Path::new("/usr/lib/wsl/lib/nvidia-smi").is_file() {
        return nvidia_smi_at("/usr/lib/wsl/lib/nvidia-smi");
    }
    gpus
}

fn nvidia_smi_at(program: &str) -> Vec<Gpu> {
    let mut cmd = std::process::Command::new(program);
    cmd.args([
        "--query-gpu=name,memory.total,memory.used,driver_version,utilization.gpu,temperature.gpu",
        "--format=csv,noheader,nounits",
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    match cmd.output() {
        Ok(o) if o.status.success() => parse_nvidia_smi(&String::from_utf8_lossy(&o.stdout)),
        _ => Vec::new(),
    }
}

/// Parse `reg query "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}" /s`:
/// one display adapter per subkey, named by `DriverDesc`, with its dedicated memory in
/// `HardwareInformation.qwMemorySize` (or the 32-bit `HardwareInformation.MemorySize`).
/// Adapters whose vendor is unknown (Microsoft Basic Display, remote desktop) are skipped.
pub fn parse_windows_display_registry(out: &str) -> Vec<Gpu> {
    let mut gpus = Vec::new();
    let mut name: Option<String> = None;
    let mut mem: Option<u64> = None;
    let flush = |name: &mut Option<String>, mem: &mut Option<u64>, gpus: &mut Vec<Gpu>| {
        if let Some(n) = name.take() {
            let vendor = vendor_from_name(&n);
            if vendor != GpuVendor::None && !gpus.iter().any(|g: &Gpu| g.name == n) {
                let unified = integrated_by_name(vendor, &n);
                gpus.push(Gpu { name: n, vendor, vram_total_mb: mem.unwrap_or(0) >> 20, vram_used_mb: None, driver: None, utilization_pct: None, temperature_c: None, unified });
            }
        }
        *mem = None;
    };
    for line in out.lines() {
        let t = line.trim();
        if t.starts_with("HKEY_") {
            flush(&mut name, &mut mem, &mut gpus);
            continue;
        }
        let parts: Vec<&str> = t.splitn(3, "    ").map(str::trim).collect();
        if parts.len() < 3 {
            continue;
        }
        let parse_num = |v: &str| {
            let v = v.trim();
            match v.strip_prefix("0x") {
                Some(hex) => u64::from_str_radix(hex, 16).ok(),
                None => v.parse().ok(),
            }
        };
        match parts[0] {
            "DriverDesc" => name = Some(parts[2].to_string()),
            "HardwareInformation.qwMemorySize" => mem = parse_num(parts[2]).or(mem),
            "HardwareInformation.MemorySize" if mem.is_none() => {
                // REG_BINARY (little-endian hex string) on older drivers, REG_DWORD on newer.
                mem = if parts[1] == "REG_BINARY" {
                    let bytes: Vec<u8> = (0..parts[2].len() / 2).filter_map(|i| u8::from_str_radix(&parts[2][i * 2..i * 2 + 2], 16).ok()).collect();
                    (bytes.len() >= 4).then(|| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as u64)
                } else {
                    parse_num(parts[2])
                };
            }
            _ => {}
        }
    }
    flush(&mut name, &mut mem, &mut gpus);
    gpus
}

/// A Linux DRM card as read from `/sys/class/drm/cardN/device`: PCI vendor id (`0x1002` AMD,
/// `0x8086` Intel, `0x10de` Nvidia) and, for AMD, `mem_info_vram_total` and
/// `mem_info_gtt_total` in bytes. An AMD card whose VRAM is a small carve-out (4 GB or less)
/// below its GTT is an APU (Strix Halo, Ryzen): llama.cpp's Vulkan and ROCm backends use the
/// GTT too, so its memory is both.
pub fn gpu_from_drm(vendor_id: &str, vram_bytes: Option<u64>, gtt_bytes: Option<u64>, product: Option<&str>) -> Option<Gpu> {
    let (vendor, label) = match vendor_id.trim() {
        "0x1002" => (GpuVendor::Amd, "AMD GPU"),
        "0x8086" => (GpuVendor::Intel, "Intel GPU"),
        "0x10de" => (GpuVendor::Nvidia, "NVIDIA GPU"),
        _ => return None,
    };
    let name = product.map(str::trim).filter(|p| !p.is_empty()).unwrap_or(label).to_string();
    let vram = vram_bytes.unwrap_or(0);
    let apu = vendor == GpuVendor::Amd && gtt_bytes.is_some_and(|g| g > vram) && vram <= 4 << 30;
    let total = if apu { vram + gtt_bytes.unwrap_or(0) } else { vram };
    Some(Gpu { name, vendor, vram_total_mb: total >> 20, vram_used_mb: None, driver: None, utilization_pct: None, temperature_c: None, unified: apu })
}

/// AMD and Intel GPUs (and Nvidia without nvidia-smi). nvidia-smi only sees Nvidia cards, so
/// without this an AMD or Intel machine read "No GPU detected" and got the CPU llama.cpp build.
fn other_gpus() -> Vec<Gpu> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("reg");
        cmd.args(["query", r"HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}", "/s"]);
        cmd.creation_flags(0x0800_0000);
        return match cmd.output() {
            Ok(o) if o.status.success() => parse_windows_display_registry(&String::from_utf8_lossy(&o.stdout)),
            _ => Vec::new(),
        };
    }
    #[cfg(target_os = "linux")]
    {
        let mut gpus = Vec::new();
        let Ok(entries) = std::fs::read_dir("/sys/class/drm") else { return gpus };
        let mut cards: Vec<_> = entries.flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.starts_with("card") && !n.contains('-')).collect();
        cards.sort();
        for card in cards {
            let dev = std::path::Path::new("/sys/class/drm").join(&card).join("device");
            let Ok(vendor) = std::fs::read_to_string(dev.join("vendor")) else { continue };
            let vram = std::fs::read_to_string(dev.join("mem_info_vram_total")).ok().and_then(|v| v.trim().parse().ok());
            let gtt = std::fs::read_to_string(dev.join("mem_info_gtt_total")).ok().and_then(|v| v.trim().parse().ok());
            let product = std::fs::read_to_string(dev.join("product_name")).ok();
            if let Some(g) = gpu_from_drm(&vendor, vram, gtt, product.as_deref()) {
                gpus.push(g);
            }
        }
        return gpus;
    }
    #[allow(unreachable_code)]
    Vec::new()
}

/// Mounted disks with their free space (fast: no GPU query).
pub fn disks() -> Vec<Disk> {
    let Ok(disks) = sysinfo::Disks::new_with_refreshed_list() else { return Vec::new() };
    dedupe_apfs(
        disks.iter()
            .map(|d| Disk {
                name: d.name().to_string_lossy().to_string(),
                mount: d.mount_point().display().to_string(),
                kind: format!("{:?}", d.kind()),
                total_bytes: d.total_space(),
                available_bytes: d.available_space(),
            })
            .collect(),
    )
}

/// macOS mounts the sealed system volume at `/` and its data volume at `/System/Volumes/Data`;
/// both report the same APFS container size and free space, so the drive showed up twice. Drop a
/// `/System/Volumes/...` mount that matches another disk's size and free space.
pub fn dedupe_apfs(disks: Vec<Disk>) -> Vec<Disk> {
    let dup = |d: &Disk| {
        d.mount.starts_with("/System/Volumes/")
            && disks.iter().any(|o| !o.mount.starts_with("/System/Volumes/") && o.total_bytes == d.total_bytes && o.available_bytes == d.available_bytes)
    };
    disks.iter().filter(|d| !dup(d)).cloned().collect()
}

/// Read the machine. Takes about a second (CPU usage needs two samples; nvidia-smi starts up).
pub fn detect() -> HardwareInfo {
    use sysinfo::System;
    // A failed system probe must not hide GPUs or volumes we can query independently.
    let mut system = System::new().ok();
    if let Some(sys) = &mut system {
        sys.refresh_memory();
        sys.refresh_cpu_all();
    }
    let cpus = system.as_ref().map(System::cpus).unwrap_or_default();
    let ram_total_bytes = system.as_ref().map_or(0, System::total_memory);
    let cpu_brand = cpus.first().map(|c| c.brand().trim().to_string()).unwrap_or_default();
    let disks = disks();
    let mut gpus = nvidia_gpus();
    if gpus.is_empty() {
        gpus = other_gpus();
    }
    // Apple GPU only on Apple Silicon: an Intel Mac has no unified memory or Metal llama.cpp
    // build to use, and treating it as Apple picked the arm64 build ("Bad CPU type").
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    if gpus.is_empty() {
        gpus.push(Gpu {
            name: "Apple GPU (unified memory)".into(),
            vendor: GpuVendor::Apple,
            vram_total_mb: crate::gpu_limit::current_budget_mb(ram_total_bytes / (1 << 20)),
            vram_used_mb: None,
            driver: None,
            utilization_pct: None,
            temperature_c: None,
            unified: true,
        });
    }
    gpus.retain(|g| !g.name.is_empty());
    // Windows reports an integrated GPU's carve-out only; the driver also lets it use shared
    // system memory up to half the RAM (the Windows default), which llama.cpp uses.
    let half_ram_mb = ram_total_bytes / (1 << 20) / 2;
    for g in gpus.iter_mut().filter(|g| g.unified && g.vendor != GpuVendor::Apple && g.vram_total_mb < half_ram_mb) {
        if cfg!(windows) {
            g.vram_total_mb += half_ram_mb;
        }
    }
    HardwareInfo {
        os: System::name().unwrap_or_else(|_| std::env::consts::OS.to_string()),
        os_version: System::os_version().ok(),
        cpu_brand,
        cpu_cores: System::physical_core_count().unwrap_or(cpus.len()),
        cpu_threads: cpus.len(),
        ram_total_bytes,
        ram_available_bytes: system.as_ref().map_or(0, System::available_memory),
        gpus,
        disks,
    }
}

/// How long the slow facts (CPU, GPU names and totals, OS, disks) are reused before a full
/// detection runs again.
const STATIC_FACTS_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(600);
static CACHED: std::sync::Mutex<Option<(std::time::Instant, HardwareInfo)>> = std::sync::Mutex::new(None);

/// [`detect`], with the slow facts reused for up to ten minutes. Memory in use is read fresh
/// every time (cheap), and so are the NVIDIA numbers (one nvidia-smi call) when there is an
/// NVIDIA GPU. The status bar, fit estimates and profile edits call this instead of `detect`.
pub fn detect_cached() -> HardwareInfo {
    let cached = CACHED.lock().ok().and_then(|c| c.as_ref().filter(|(at, _)| at.elapsed() < STATIC_FACTS_MAX_AGE).map(|(_, h)| h.clone()));
    let Some(mut hw) = cached else {
        let hw = detect();
        if let Ok(mut c) = CACHED.lock() {
            *c = Some((std::time::Instant::now(), hw.clone()));
        }
        return hw;
    };
    if let Ok(mut sys) = sysinfo::System::new() {
        sys.refresh_memory();
        hw.ram_total_bytes = sys.total_memory();
        hw.ram_available_bytes = sys.available_memory();
    }
    if hw.gpus.iter().any(|g| g.vendor == GpuVendor::Nvidia) {
        let fresh = nvidia_gpus();
        if !fresh.is_empty() {
            hw.gpus = fresh;
        }
    }
    hw
}

/// Run a full detection on the next [`detect_cached`] (the Hardware page's refresh, a new GPU).
pub fn forget_cached() {
    if let Ok(mut c) = CACHED.lock() {
        *c = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apple_unified_memory_budget() {
        assert_eq!(apple_gpu_budget_mb(16 * 1024), 16 * 1024 * 2 / 3);
        assert_eq!(apple_gpu_budget_mb(24 * 1024), 18 * 1024);
        assert_eq!(apple_gpu_budget_mb(36 * 1024), 27 * 1024);
        assert_eq!(apple_gpu_budget_mb(64 * 1024), 48 * 1024);
        assert_eq!(apple_gpu_budget_mb(128 * 1024), 96 * 1024);
    }

    fn machine(vendor: GpuVendor, vram_mb: u64, ram_gb: u64) -> HardwareInfo {
        HardwareInfo {
            os: "x".into(),
            os_version: None,
            cpu_brand: "cpu".into(),
            cpu_cores: 8,
            cpu_threads: 16,
            ram_total_bytes: ram_gb << 30,
            ram_available_bytes: 0,
            gpus: vec![Gpu { name: "g".into(), vendor, vram_total_mb: vram_mb, vram_used_mb: None, driver: None, utilization_pct: None, temperature_c: None, unified: false }],
            disks: vec![],
        }
    }

    #[test]
    fn integrated_gpus_by_name() {
        for (v, n) in [(GpuVendor::Amd, "AMD Radeon(TM) Graphics"), (GpuVendor::Amd, "AMD Radeon 8060S Graphics"), (GpuVendor::Amd, "AMD Radeon 890M"), (GpuVendor::Intel, "Intel(R) UHD Graphics 770"), (GpuVendor::Intel, "Intel(R) Arc(TM) Graphics"), (GpuVendor::Intel, "Intel(R) Iris(R) Xe Graphics")] {
            assert!(integrated_by_name(v, n), "{n}");
        }
        for (v, n) in [(GpuVendor::Amd, "AMD Radeon RX 7900 XTX"), (GpuVendor::Amd, "AMD Radeon RX 7600M XT"), (GpuVendor::Amd, "AMD Radeon PRO W7900"), (GpuVendor::Intel, "Intel(R) Arc(TM) A770 Graphics"), (GpuVendor::Intel, "Intel Arc B580"), (GpuVendor::Nvidia, "NVIDIA GeForce RTX 4090")] {
            assert!(!integrated_by_name(v, n), "{n}");
        }
    }

    #[test]
    fn several_gpus_of_one_vendor_count_together() {
        let card = |name: &str, vendor, mb, unified| Gpu { name: name.into(), vendor, vram_total_mb: mb, vram_used_mb: None, driver: None, utilization_pct: None, temperature_c: None, unified };
        let mut two = machine(GpuVendor::Nvidia, 24 * 1024, 64);
        two.gpus.push(card("3090 b", GpuVendor::Nvidia, 24 * 1024, false));
        assert_eq!(two.fit_budget().0, (47u64 * 1024) << 20, "48 GB less 1 GiB for the second card");
        // An iGPU next to the card does not add to it, nor does a small card.
        let mut mixed = machine(GpuVendor::Nvidia, 24 * 1024, 64);
        mixed.gpus.push(card("UHD", GpuVendor::Intel, 2048, true));
        assert_eq!(mixed.fit_budget().0, 24u64 << 30);
        assert!(!mixed.unified_memory());
        // A Strix Halo box: unified, its pool carved out of RAM.
        let mut apu = machine(GpuVendor::Amd, 96 * 1024, 128);
        apu.gpus[0].unified = true;
        assert!(apu.unified_memory());
        assert_eq!(apu.fit_budget(), (96u64 << 30, 32u64 << 30));
    }

    #[test]
    fn fit_budget_does_not_count_unified_memory_twice() {
        let mac = machine(GpuVendor::Apple, apple_gpu_budget_mb(64 * 1024), 64);
        assert_eq!(mac.fit_budget(), (48 << 30, 16 << 30));
        let pc = machine(GpuVendor::Nvidia, 32 * 1024, 64);
        assert_eq!(pc.fit_budget(), (32 << 30, 64 << 30));
    }

    #[test]
    fn apfs_data_volume_is_not_a_second_disk() {
        let d = |mount: &str, total: u64, free: u64| Disk { name: "Macintosh HD".into(), mount: mount.into(), kind: "SSD".into(), total_bytes: total, available_bytes: free };
        let out = dedupe_apfs(vec![d("/", 494, 124), d("/System/Volumes/Data", 494, 124), d("/Volumes/T7", 1000, 900)]);
        assert_eq!(out.iter().map(|x| x.mount.as_str()).collect::<Vec<_>>(), ["/", "/Volumes/T7"]);
        // A different container under /System/Volumes stays.
        assert_eq!(dedupe_apfs(vec![d("/", 494, 124), d("/System/Volumes/Other", 10, 5)]).len(), 2);
    }

    #[test]
    fn vendors() {
        assert_eq!(vendor_from_name("NVIDIA GeForce RTX 5090"), GpuVendor::Nvidia);
        assert_eq!(vendor_from_name("Quadro RTX 4000"), GpuVendor::Nvidia);
        assert_eq!(vendor_from_name("AMD Radeon RX 7900 XTX"), GpuVendor::Amd);
        assert_eq!(vendor_from_name("Radeon Pro W7800"), GpuVendor::Amd);
        assert_eq!(vendor_from_name("Intel(R) Arc(TM) A770"), GpuVendor::Intel);
        assert_eq!(vendor_from_name("Intel(R) UHD Graphics 770"), GpuVendor::Intel);
        assert_eq!(vendor_from_name("Apple M4 Max"), GpuVendor::Apple);
        assert_eq!(vendor_from_name("Microsoft Basic Display Adapter"), GpuVendor::None);
    }

    #[test]
    fn windows_registry_display_adapters() {
        let out = "\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000\r\n    DriverDesc    REG_SZ    AMD Radeon RX 7900 XTX\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x600000000\r\n    HardwareInformation.MemorySize    REG_BINARY    00000080\r\n\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0001\r\n    DriverDesc    REG_SZ    Intel(R) UHD Graphics 770\r\n    HardwareInformation.MemorySize    REG_BINARY    00000080\r\n\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0002\r\n    DriverDesc    REG_SZ    Microsoft Basic Display Adapter\r\n\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\Properties\r\n";
        let g = parse_windows_display_registry(out);
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].name, "AMD Radeon RX 7900 XTX");
        assert_eq!(g[0].vendor, GpuVendor::Amd);
        assert_eq!(g[0].vram_total_mb, 24 * 1024);
        assert_eq!(g[1].vendor, GpuVendor::Intel);
        assert_eq!(g[1].vram_total_mb, 2048);
    }

    #[test]
    fn linux_drm_cards() {
        let amd = gpu_from_drm("0x1002\n", Some(16 << 30), Some(32 << 30), None).unwrap();
        assert!(!amd.unified, "16 GB of its own VRAM: a discrete card");
        let apu = gpu_from_drm("0x1002", Some(512 << 20), Some(96 << 30), Some("AMD Radeon Graphics")).unwrap();
        assert!(apu.unified);
        assert_eq!(apu.vram_total_mb, 96 * 1024 + 512, "carve-out plus GTT");
        assert_eq!((amd.vendor, amd.vram_total_mb, amd.name.as_str()), (GpuVendor::Amd, 16 * 1024, "AMD GPU"));
        assert_eq!(gpu_from_drm("0x8086", None, None, Some("Arc A770\n")).unwrap().name, "Arc A770");
        assert!(gpu_from_drm("0x1af4", None, None, None).is_none());
    }

    #[test]
    fn nvidia_smi_csv() {
        let out = "NVIDIA GeForce RTX 5090, 32607, 2010, 621.01, 5, 47\n\nNVIDIA RTX A2000, 6138, [N/A], 621.01, [N/A], N/A\r\nbroken\n";
        let g = parse_nvidia_smi(out);
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].name, "NVIDIA GeForce RTX 5090");
        assert_eq!(g[0].vendor, GpuVendor::Nvidia);
        assert_eq!(g[0].vram_total_mb, 32607);
        assert_eq!(g[0].vram_used_mb, Some(2010));
        assert_eq!(g[0].driver.as_deref(), Some("621.01"));
        assert_eq!(g[0].utilization_pct, Some(5));
        assert_eq!(g[0].temperature_c, Some(47));
        assert_eq!(g[1].vram_used_mb, None);
        assert_eq!(g[1].utilization_pct, None);
        assert_eq!(g[1].temperature_c, None);
        let short = parse_nvidia_smi("Some GPU, oops\n");
        assert_eq!(short.len(), 1);
        assert_eq!(short[0].vram_total_mb, 0);
        assert_eq!(short[0].driver, None);
        assert!(parse_nvidia_smi("").is_empty());
    }

    #[test]
    fn summary_rounds_to_gb() {
        let h = HardwareInfo {
            os: "Windows".into(),
            os_version: None,
            cpu_brand: "AMD Ryzen 9 9950X3D".into(),
            cpu_cores: 16,
            cpu_threads: 32,
            ram_total_bytes: 127 * (1 << 30) + (1 << 29),
            ram_available_bytes: 0,
            gpus: vec![Gpu {
                name: "NVIDIA GeForce RTX 5090".into(),
                vendor: GpuVendor::Nvidia,
                vram_total_mb: 32607,
                vram_used_mb: None,
                driver: None,
                utilization_pct: None,
                temperature_c: None,
                unified: false,
            }],
            disks: vec![],
        };
        let s = h.summary();
        assert_eq!(s.ram_gb, 128);
        assert_eq!(s.vram_gb, 32);
        assert_eq!(h.primary_gpu_vendor(), GpuVendor::Nvidia);
    }
}

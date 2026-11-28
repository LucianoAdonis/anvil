//! What machine this is: CPU, memory, GPUs, disks.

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

    pub fn primary_gpu_vendor(&self) -> GpuVendor {
        self.gpus.iter().max_by_key(|g| g.vram_total_mb).map(|g| g.vendor).unwrap_or(GpuVendor::None)
    }
}

/// Vendor from a GPU name, case-insensitive: "nvidia", "geforce", "rtx", "quadro", "tesla" ->
/// Nvidia; "amd", "radeon" -> Amd; "intel", "arc", "iris", "uhd graphics" -> Intel;
/// "apple" -> Apple; anything else None.
pub fn vendor_from_name(name: &str) -> GpuVendor {
    todo!("delegated: see tests")
}

/// Parse the output of
/// `nvidia-smi --query-gpu=name,memory.total,memory.used,driver_version,utilization.gpu,temperature.gpu --format=csv,noheader,nounits`.
/// One GPU per non-empty line, comma-separated, fields trimmed. memory values are MiB integers.
/// Fields that are `[N/A]`, `N/A`, empty or unparsable become `None` (for memory.total: 0).
/// Lines with fewer than 2 fields are skipped. Vendor is always Nvidia.
pub fn parse_nvidia_smi(csv: &str) -> Vec<Gpu> {
    todo!("delegated: see tests")
}

fn nvidia_gpus() -> Vec<Gpu> {
    let mut cmd = std::process::Command::new("nvidia-smi");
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

/// Read the machine. Takes about a second (CPU usage needs two samples; nvidia-smi starts up).
pub fn detect() -> HardwareInfo {
    use sysinfo::{Disks, System};
    let mut sys = System::new();
    sys.refresh_memory();
    sys.refresh_cpu_all();
    let cpus = sys.cpus();
    let cpu_brand = cpus.first().map(|c| c.brand().trim().to_string()).unwrap_or_default();
    let disks = Disks::new_with_refreshed_list()
        .iter()
        .map(|d| Disk {
            name: d.name().to_string_lossy().to_string(),
            mount: d.mount_point().display().to_string(),
            kind: format!("{:?}", d.kind()),
            total_bytes: d.total_space(),
            available_bytes: d.available_space(),
        })
        .collect();
    let mut gpus = nvidia_gpus();
    #[cfg(target_os = "macos")]
    if gpus.is_empty() {
        gpus.push(Gpu {
            name: "Apple GPU (unified memory)".into(),
            vendor: GpuVendor::Apple,
            vram_total_mb: sys.total_memory() / (1 << 20),
            vram_used_mb: None,
            driver: None,
            utilization_pct: None,
            temperature_c: None,
        });
    }
    gpus.retain(|g| !g.name.is_empty());
    HardwareInfo {
        os: System::name().unwrap_or_else(|| std::env::consts::OS.to_string()),
        os_version: System::os_version(),
        cpu_brand,
        cpu_cores: System::physical_core_count().unwrap_or(cpus.len()),
        cpu_threads: cpus.len(),
        ram_total_bytes: sys.total_memory(),
        ram_available_bytes: sys.available_memory(),
        gpus,
        disks,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            }],
            disks: vec![],
        };
        let s = h.summary();
        assert_eq!(s.ram_gb, 128);
        assert_eq!(s.vram_gb, 32);
        assert_eq!(h.primary_gpu_vendor(), GpuVendor::Nvidia);
    }
}

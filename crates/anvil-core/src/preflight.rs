//! "Before you benchmark": which running programs are likely to skew a test.
//!
//! Anvil only reports; it never closes anything. The user decides.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ProcessUse {
    pub pid: u32,
    pub name: String,
    /// Percent of one core summed across cores (sysinfo style), averaged over the sample window.
    pub cpu_pct: f32,
    pub ram_bytes: u64,
    /// Dedicated GPU memory (Windows performance counters); None when unknown.
    pub vram_bytes: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Game,
    LlmServer,
    Browser,
    Creative,
    Capture,
    Launcher,
    Other,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Finding {
    pub pid: u32,
    pub name: String,
    pub kind: Kind,
    pub cpu_pct: f32,
    pub ram_bytes: u64,
    pub vram_bytes: Option<u64>,
    /// Why it matters, in one sentence.
    pub reason: String,
    /// "high" (likely to change results) or "medium".
    pub impact: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Preflight {
    pub findings: Vec<Finding>,
    /// GPU memory in use by everything except LLM servers, when known.
    pub other_vram_bytes: Option<u64>,
    pub total_cpu_pct: f32,
    pub summary: String,
}

const GAMES_HINT: &[&str] = &["-win64-shipping", "-shipping", "unityplayer", "steamapp"];
const LLM: &[&str] = &[
    "llama-server", "llama-swap", "ollama", "lm studio", "lms", "llmster", "strata", "koboldcpp", "llamafile", "vllm", "comfyui",
    // Engines added with the engine catalog's second wave (engines/catalog.rs).
    "sglang", "local-ai", "lemonade", "lemond", "gpt4all", "msty", "mlx_lm", "tabbyapi",
];
/// Names too short to match inside others ("jan" would hit "janitor"); compared whole.
const LLM_EXACT: &[&str] = &["jan"];
const BROWSERS: &[&str] = &["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc"];
const CREATIVE: &[&str] = &["blender", "resolve", "premiere", "afterfx", "photoshop", "capcut", "davinci", "unreal", "unity"];
const CAPTURE: &[&str] = &["obs64", "obs", "nvidia share", "nvcontainer", "gamebar", "wallpaper64", "wallpaper32", "wallpaperengine", "medal"];
/// Windows and macOS system processes: they use resources but cannot be closed, so they are
/// counted in the GPU memory total but never listed.
const SYSTEM: &[&str] = &["dwm", "csrss", "system", "explorer", "msmpeng", "searchhost", "windowserver", "kernel_task", "svchost", "audiodg", "registry", "memory compression", "smss", "wininit", "lsass", "services"];
const LAUNCHERS: &[&str] = &["steam", "steamwebhelper", "epicgameslauncher", "battle.net", "discord", "teams", "ms-teams", "spotify"];

fn base(name: &str) -> String {
    name.to_ascii_lowercase().trim_end_matches(".exe").to_string()
}

/// What kind of program a process name is, by name only.
pub fn classify(name: &str) -> Kind {
    let n = base(name);
    let hit = |list: &[&str]| list.iter().any(|k| n == *k || n.starts_with(&format!("{k} ")) || n.starts_with(k));
    if LLM.iter().any(|k| n.contains(k)) || LLM_EXACT.contains(&n.as_str()) {
        Kind::LlmServer
    } else if GAMES_HINT.iter().any(|k| n.contains(k)) {
        Kind::Game
    } else if hit(CAPTURE) {
        Kind::Capture
    } else if hit(BROWSERS) {
        Kind::Browser
    } else if hit(CREATIVE) {
        Kind::Creative
    } else if hit(LAUNCHERS) {
        Kind::Launcher
    } else {
        Kind::Other
    }
}

const GB: u64 = 1 << 30;

/// Turn raw process usage into findings, heaviest first. Processes are merged by name (browsers
/// run many). Thresholds: any game; any other LLM server; VRAM >= 1 GiB; CPU >= 25% of one core
/// sustained; RAM >= 4 GiB. Anvil itself and the engine being tested are excluded by name.
pub fn assess(procs: &[ProcessUse], exclude: &[&str]) -> Preflight {
    use std::collections::BTreeMap;
    let excluded: Vec<String> = exclude.iter().map(|e| base(e)).collect();
    let mut merged: BTreeMap<String, ProcessUse> = BTreeMap::new();
    for p in procs {
        let key = base(&p.name);
        if key.is_empty() || key == "anvil-app" || key == "anvil" || excluded.iter().any(|e| key.contains(e.as_str())) {
            continue;
        }
        let e = merged.entry(key).or_insert_with(|| ProcessUse { pid: p.pid, name: p.name.clone(), cpu_pct: 0.0, ram_bytes: 0, vram_bytes: None });
        e.cpu_pct += p.cpu_pct;
        e.ram_bytes += p.ram_bytes;
        if let Some(v) = p.vram_bytes {
            e.vram_bytes = Some(e.vram_bytes.unwrap_or(0) + v);
        }
    }
    let mut findings = Vec::new();
    let mut other_vram = 0u64;
    let mut vram_known = false;
    for p in merged.into_values() {
        let kind = classify(&p.name);
        let vram = p.vram_bytes.unwrap_or(0);
        if p.vram_bytes.is_some() {
            vram_known = true;
            if kind != Kind::LlmServer {
                other_vram += vram;
            }
        }
        if SYSTEM.contains(&base(&p.name).as_str()) {
            continue;
        }
        let (reason, impact) = match kind {
            Kind::Game => ("A game holds GPU memory and GPU time; close it for a clean test.".to_string(), "high"),
            Kind::LlmServer => ("Another model server can hold VRAM and compete for the GPU; stop it unless it is the engine under test.".to_string(), "high"),
            _ if vram >= 2 * GB => (format!("Uses {:.1} GB of GPU memory, which can push the model into slower system memory.", vram as f64 / GB as f64), "high"),
            _ if vram >= GB => (format!("Uses {:.1} GB of GPU memory.", vram as f64 / GB as f64), "medium"),
            _ if p.cpu_pct >= 50.0 => (format!("Busy on the CPU ({:.0}% of a core); it slows prompt processing and offloaded models.", p.cpu_pct), "high"),
            _ if p.cpu_pct >= 25.0 => (format!("Uses {:.0}% of a core.", p.cpu_pct), "medium"),
            _ if p.ram_bytes >= 4 * GB => (format!("Holds {:.1} GB of RAM, less room for offloaded layers.", p.ram_bytes as f64 / GB as f64), "medium"),
            _ => continue,
        };
        findings.push(Finding {
            pid: p.pid,
            name: p.name,
            kind,
            cpu_pct: p.cpu_pct,
            ram_bytes: p.ram_bytes,
            vram_bytes: p.vram_bytes,
            reason,
            impact: impact.into(),
        });
    }
    findings.sort_by(|a, b| {
        (b.impact == "high")
            .cmp(&(a.impact == "high"))
            .then(b.vram_bytes.unwrap_or(0).cmp(&a.vram_bytes.unwrap_or(0)))
            .then(b.cpu_pct.partial_cmp(&a.cpu_pct).unwrap_or(std::cmp::Ordering::Equal))
    });
    let total_cpu_pct = procs.iter().map(|p| p.cpu_pct).sum();
    let high = findings.iter().filter(|f| f.impact == "high").count();
    let summary = if findings.is_empty() {
        "Nothing heavy is running. Good conditions for a benchmark.".into()
    } else if high > 0 {
        format!("{high} program{} will likely change the results. Close {} before benchmarking.", if high == 1 { "" } else { "s" }, if high == 1 { "it" } else { "them" })
    } else {
        format!("{} program{} may add some noise.", findings.len(), if findings.len() == 1 { "" } else { "s" })
    };
    Preflight { findings, other_vram_bytes: vram_known.then_some(other_vram), total_cpu_pct, summary }
}

/// Parse `name,pid,bytes` lines (from the Windows GPU memory counters script) into pid -> bytes.
pub fn parse_gpu_memory(csv: &str) -> Vec<(u32, u64)> {
    csv.lines()
        .filter_map(|l| {
            let mut it = l.trim().split(',');
            let pid = it.next()?.trim().parse().ok()?;
            let bytes = it.next()?.trim().parse::<f64>().ok()?;
            Some((pid, bytes as u64))
        })
        .collect()
}

#[cfg(windows)]
fn gpu_memory_by_pid() -> Vec<(u32, u64)> {
    use std::os::windows::process::CommandExt;
    // The WMI class of the performance counter: its name is not translated, while Get-Counter's
    // counter paths are (`\GPU-Prozessspeicher(*)\...` on a German Windows).
    let script = r#"Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory -ErrorAction SilentlyContinue | ForEach-Object { if ($_.Name -match 'pid_(\d+)') { "$($Matches[1]),$($_.DedicatedUsage)" } }"#;
    std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(0x0800_0000)
        .output()
        .map(|o| parse_gpu_memory(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or_default()
}

#[cfg(not(windows))]
fn gpu_memory_by_pid() -> Vec<(u32, u64)> {
    Vec::new()
}

/// Sample processes for about one second and assess them.
pub fn check(exclude: &[&str]) -> Preflight {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    let Ok(mut sys) = System::new() else {
        return Preflight {
            summary: "Could not measure background activity on this computer.".into(),
            ..assess(&[], exclude)
        };
    };
    let kind = ProcessRefreshKind::nothing().with_cpu().with_memory();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    std::thread::sleep(std::time::Duration::from_millis(900));
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    let gpu = gpu_memory_by_pid();
    let procs: Vec<ProcessUse> = sys
        .processes()
        .values()
        .map(|p| {
            let pid = p.pid().as_u32();
            let vram: u64 = gpu.iter().filter(|(g, _)| *g == pid).map(|(_, b)| *b).sum();
            ProcessUse {
                pid,
                name: p.name().to_string_lossy().to_string(),
                cpu_pct: p.cpu_usage(),
                ram_bytes: p.memory(),
                vram_bytes: if gpu.is_empty() { None } else { Some(vram) },
            }
        })
        .collect();
    assess(&procs, exclude)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, name: &str, cpu: f32, ram_gb: f64, vram_gb: Option<f64>) -> ProcessUse {
        ProcessUse { pid, name: name.into(), cpu_pct: cpu, ram_bytes: (ram_gb * GB as f64) as u64, vram_bytes: vram_gb.map(|v| (v * GB as f64) as u64) }
    }

    #[test]
    fn classifies_names() {
        assert_eq!(classify("LOP-Win64-Shipping.exe"), Kind::Game);
        assert_eq!(classify("llama-server.exe"), Kind::LlmServer);
        assert_eq!(classify("LM Studio.exe"), Kind::LlmServer);
        assert_eq!(classify("chrome.exe"), Kind::Browser);
        assert_eq!(classify("obs64.exe"), Kind::Capture);
        assert_eq!(classify("wallpaper64.exe"), Kind::Capture);
        assert_eq!(classify("steamwebhelper.exe"), Kind::Launcher);
        assert_eq!(classify("blender.exe"), Kind::Creative);
        assert_eq!(classify("svchost.exe"), Kind::Other);
        for name in ["koboldcpp.exe", "llamafile.exe", "local-ai", "lemond.exe", "Jan.exe", "gpt4all", "Msty Studio.exe", "sglang"] {
            assert_eq!(classify(name), Kind::LlmServer, "{name}");
        }
        assert_ne!(classify("janitor.exe"), Kind::LlmServer);
    }

    #[test]
    fn flags_heavy_programs_heaviest_first() {
        let procs = vec![
            p(1, "LOP-Win64-Shipping.exe", 30.0, 6.0, Some(8.0)),
            p(2, "chrome.exe", 10.0, 1.0, Some(0.2)),
            p(3, "chrome.exe", 20.0, 2.0, Some(0.1)),
            p(4, "svchost.exe", 1.0, 0.1, Some(0.0)),
            p(9, "dwm.exe", 3.0, 0.1, Some(2.1)),
            p(5, "blender.exe", 80.0, 3.0, Some(0.5)),
            p(6, "anvil-app.exe", 90.0, 1.0, Some(0.5)),
            p(7, "Teams.exe", 2.0, 5.0, Some(0.05)),
            p(8, "llama-server.exe", 5.0, 2.0, Some(20.0)),
        ];
        let r = assess(&procs, &["llama-server"]);
        let names: Vec<_> = r.findings.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["LOP-Win64-Shipping.exe", "blender.exe", "chrome.exe", "Teams.exe"]);
        assert_eq!(r.findings[0].impact, "high");
        assert_eq!(r.findings[1].impact, "high");
        let chrome = &r.findings[2];
        assert!((chrome.cpu_pct - 30.0).abs() < 0.01, "merged across processes");
        assert_eq!(chrome.impact, "medium");
        assert!(r.summary.contains("2 programs"));
        assert!(r.other_vram_bytes.unwrap() >= 8 * GB);
    }

    #[test]
    fn other_llm_servers_are_flagged_unless_excluded() {
        let r = assess(&[p(1, "ollama.exe", 0.0, 1.0, Some(5.0))], &[]);
        assert_eq!(r.findings[0].kind, Kind::LlmServer);
        assert_eq!(r.other_vram_bytes, Some(0));
    }

    #[test]
    fn quiet_machine() {
        let r = assess(&[p(1, "explorer.exe", 1.0, 0.2, None)], &[]);
        assert!(r.findings.is_empty());
        assert!(r.summary.starts_with("Nothing heavy"));
        assert_eq!(r.other_vram_bytes, None);
    }

    #[test]
    fn gpu_counter_lines() {
        assert_eq!(parse_gpu_memory("1234,8063000000\n\nbad\n42,0\n"), vec![(1234, 8_063_000_000), (42, 0)]);
    }
}

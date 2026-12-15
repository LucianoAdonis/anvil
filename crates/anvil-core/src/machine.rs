//! Machine details beyond `hardware::detect`: memory modules and slots, the motherboard, and the
//! power state. They feed the upgrade advisor (`advisor`) and the 3D view of the PC.
//!
//! Windows: one hidden PowerShell call (`Win32_PhysicalMemory`, `Win32_PhysicalMemoryArray`,
//! `Win32_BaseBoard`, `powercfg /getactivescheme`, `Win32_Battery`). macOS: `system_profiler
//! SPMemoryDataType -json` and `pmset`. Linux: nothing yet (every field empty), since reading
//! DIMM details there needs root.
//!
//! The parsers are pure and tested with fixtures; only `detect` runs programs.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct MemoryModule {
    /// Slot label as the firmware reports it (`DIMM_A2`, `Controller0-ChannelA-DIMM1`).
    pub slot: String,
    pub size_bytes: u64,
    /// `DDR4`, `DDR5`, `LPDDR5`...
    pub kind: Option<String>,
    /// The module's JEDEC speed in MT/s (what it runs at with XMP/EXPO off).
    pub rated_mts: Option<u32>,
    /// The speed it runs at right now, in MT/s.
    pub configured_mts: Option<u32>,
    /// The speed of its XMP/EXPO profile, read from the part number when it carries one.
    pub profile_mts: Option<u32>,
    pub manufacturer: Option<String>,
    pub part: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PowerPlan {
    PowerSaver,
    Balanced,
    HighPerformance,
    Ultimate,
    /// A custom plan; `Power::plan_name` has its name.
    Other,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Power {
    /// Windows power plan.
    pub plan: Option<PowerPlan>,
    pub plan_name: Option<String>,
    /// `Some(true)` on battery, `Some(false)` on AC, `None` when there is no battery or no reading.
    pub on_battery: Option<bool>,
    /// macOS Low Power Mode.
    pub low_power_mode: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct MachineDetails {
    /// Motherboard maker and model (`ASUSTeK COMPUTER INC. ROG CROSSHAIR X870E HERO`).
    pub board: Option<String>,
    pub memory: Vec<MemoryModule>,
    /// Memory slots on the board, used or not.
    pub memory_slots: Option<u32>,
    /// The most memory the board takes, in bytes.
    pub memory_max_bytes: Option<u64>,
    /// Memory soldered to the board (Apple Silicon, most thin laptops): no upgrade after purchase.
    pub soldered_memory: bool,
    pub power: Power,
}

impl MachineDetails {
    pub fn free_slots(&self) -> Option<u32> {
        self.memory_slots.map(|s| s.saturating_sub(self.memory.len() as u32))
    }
}

/// Speed of an XMP/EXPO kit from its part number, in MT/s, when the part number carries it:
/// G.Skill `F5-6000J3038F16G`, Corsair `CMK32GX5M2B6000C36`, Kingston Fury `KF560C36BBEK2-32`,
/// TeamGroup `FF3D532G6000HC38ADC01`, Crucial `CP16G60C36U5B`. JEDEC-only parts such as
/// `M321R4GA3BB6-CQKET` or `CT16G48C40U5` return `None` unless their number reads as a speed.
pub fn profile_speed_from_part(part: &str) -> Option<u32> {
    let p = part.trim().to_ascii_uppercase();
    let plausible = |v: u32| (2400..=10000).contains(&v);
    // Kingston Fury: KF + generation digit + two-digit speed in hundreds (KF560C36 = 6000).
    if let Some(rest) = p.strip_prefix("KF") {
        let d: Vec<char> = rest.chars().take(4).collect();
        if d.len() == 4 && d[..3].iter().all(|c| c.is_ascii_digit()) && d[3] == 'C' {
            let v = format!("{}{}", d[1], d[2]).parse::<u32>().ok()? * 100;
            return plausible(v).then_some(v);
        }
    }
    // Crucial Pro / Ballistix: CP or BL + size + G + two-digit speed + C (CP16G60C36 = 6000).
    if p.starts_with("CP") || p.starts_with("BL") {
        if let Some(g) = p.find('G') {
            let tail: Vec<char> = p[g + 1..].chars().take(3).collect();
            if tail.len() == 3 && tail[0].is_ascii_digit() && tail[1].is_ascii_digit() && tail[2] == 'C' {
                let v = format!("{}{}", tail[0], tail[1]).parse::<u32>().ok()? * 100;
                return plausible(v).then_some(v);
            }
        }
    }
    // Everyone else: a run of exactly four digits that reads as a DDR4/DDR5 speed.
    let bytes = p.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i - start == 4 {
                let v: u32 = p[start..i].parse().ok()?;
                // Real speeds end in 00, 33 or 66 (3600, 5600, 2133, 2666).
                if plausible(v) && matches!(v % 100, 0 | 33 | 66) {
                    return Some(v);
                }
            }
        } else {
            i += 1;
        }
    }
    None
}

fn smbios_memory_type(code: u64) -> Option<&'static str> {
    // SMBIOS 3.x type 17 "Memory Type".
    match code {
        24 => Some("DDR3"),
        26 => Some("DDR4"),
        27 => Some("LPDDR"),
        28 => Some("LPDDR2"),
        29 => Some("LPDDR3"),
        30 => Some("LPDDR4"),
        34 => Some("DDR5"),
        35 => Some("LPDDR5"),
        _ => None,
    }
}

/// The plan from `powercfg /getactivescheme` output (localized names, so the GUID decides).
pub fn parse_powercfg(out: &str) -> (Option<PowerPlan>, Option<String>) {
    let lower = out.to_ascii_lowercase();
    let name = out.rfind('(').and_then(|a| out[a + 1..].find(')').map(|b| out[a + 1..a + 1 + b].trim().to_string()));
    let plan = if lower.contains("381b4222-f694-41f0-9685-ff5bb260df2e") {
        Some(PowerPlan::Balanced)
    } else if lower.contains("8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c") {
        Some(PowerPlan::HighPerformance)
    } else if lower.contains("e9a42b02-d5df-448d-aa00-03f14749eb61") {
        Some(PowerPlan::Ultimate)
    } else if lower.contains("a1841308-3541-4fab-bc81-f71556f20b4a") {
        Some(PowerPlan::PowerSaver)
    } else if lower.contains("guid") {
        Some(PowerPlan::Other)
    } else {
        None
    };
    (plan, name.filter(|n| !n.is_empty()))
}

fn s(v: &serde_json::Value) -> Option<String> {
    v.as_str().map(|x| x.trim().to_string()).filter(|x| !x.is_empty())
}

fn n(v: &serde_json::Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_f64().map(|f| f as u64)).or_else(|| v.as_str().and_then(|x| x.trim().parse().ok()))
}

/// Parse the JSON `WINDOWS_SCRIPT` prints.
pub fn parse_windows(json: &str) -> MachineDetails {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json.trim()) else {
        return MachineDetails::default();
    };
    // ConvertTo-Json writes a single module as an object, not an array.
    let modules: Vec<serde_json::Value> = match &v["modules"] {
        serde_json::Value::Array(a) => a.clone(),
        serde_json::Value::Object(_) => vec![v["modules"].clone()],
        _ => vec![],
    };
    let memory = modules
        .iter()
        .filter_map(|m| {
            let size = n(&m["bytes"])?;
            let part = s(&m["part"]);
            Some(MemoryModule {
                slot: s(&m["slot"]).or_else(|| s(&m["bank"])).unwrap_or_default(),
                size_bytes: size,
                kind: n(&m["type"]).and_then(smbios_memory_type).map(String::from),
                rated_mts: n(&m["rated"]).filter(|x| *x > 0).map(|x| x as u32),
                configured_mts: n(&m["configured"]).filter(|x| *x > 0).map(|x| x as u32),
                profile_mts: part.as_deref().and_then(profile_speed_from_part),
                manufacturer: s(&m["maker"]),
                part,
            })
        })
        .collect();
    let board = match (s(&v["board_maker"]), s(&v["board"])) {
        (Some(m), Some(b)) => Some(format!("{m} {b}")),
        (None, Some(b)) => Some(b),
        _ => None,
    };
    let (plan, plan_name) = s(&v["power"]).map(|p| parse_powercfg(&p)).unwrap_or((None, None));
    // Win32_Battery.BatteryStatus: 1 discharging, 2 on AC; others are charging states (on AC).
    let on_battery = if v["battery"].as_bool() == Some(true) { n(&v["battery_status"]).map(|st| st == 1) } else { None };
    MachineDetails {
        board,
        memory,
        memory_slots: n(&v["slots"]).filter(|x| *x > 0).map(|x| x as u32),
        memory_max_bytes: n(&v["max_kb"]).filter(|x| *x > 0).map(|kb| kb * 1024),
        soldered_memory: false,
        power: Power { plan, plan_name, on_battery, low_power_mode: None },
    }
}

/// "16 GB" or "8192 MB" as bytes.
fn size_text(t: &str) -> Option<u64> {
    let mut it = t.split_whitespace();
    let num: f64 = it.next()?.parse().ok()?;
    let unit = it.next().unwrap_or("GB").to_ascii_uppercase();
    let mul: u64 = match unit.as_str() {
        "TB" => 1 << 40,
        "GB" => 1 << 30,
        "MB" => 1 << 20,
        _ => return None,
    };
    Some((num * mul as f64) as u64)
}

/// Parse `system_profiler SPMemoryDataType -json`. Apple Silicon reports one soldered block;
/// Intel Macs list their slots (`_items`), with "empty" ones.
pub fn parse_macos_memory(json: &str) -> (Vec<MemoryModule>, Option<u32>, bool) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json.trim()) else {
        return (vec![], None, false);
    };
    let Some(entries) = v["SPMemoryDataType"].as_array() else {
        return (vec![], None, false);
    };
    let mut modules = Vec::new();
    let mut slots = 0u32;
    let mut soldered = false;
    for e in entries {
        if let Some(items) = e["_items"].as_array() {
            for it in items {
                slots += 1;
                let Some(size) = s(&it["dimm_size"]).as_deref().and_then(size_text) else { continue };
                let speed = s(&it["dimm_speed"]).and_then(|t| t.split_whitespace().next().and_then(|x| x.parse::<u32>().ok()));
                modules.push(MemoryModule {
                    slot: s(&it["_name"]).unwrap_or_default(),
                    size_bytes: size,
                    kind: s(&it["dimm_type"]),
                    rated_mts: speed,
                    configured_mts: speed,
                    profile_mts: None,
                    manufacturer: s(&it["dimm_manufacturer"]),
                    part: s(&it["dimm_part_number"]).filter(|p| p != "-"),
                });
            }
            soldered |= s(&e["is_memory_upgradeable"]).as_deref() == Some("No");
        } else if let Some(size) = s(&e["SPMemoryDataType"]).as_deref().and_then(size_text) {
            // Apple Silicon: memory is part of the chip package.
            soldered = true;
            modules.push(MemoryModule {
                slot: "Unified memory".into(),
                size_bytes: size,
                kind: s(&e["dimm_type"]),
                manufacturer: s(&e["dimm_manufacturer"]),
                ..Default::default()
            });
        }
    }
    (modules, (slots > 0).then_some(slots), soldered)
}

/// `pmset -g batt` (first line names the source) and `pmset -g` (`lowpowermode 1`).
pub fn parse_pmset(batt: &str, settings: &str) -> Power {
    let on_battery = if batt.contains("'Battery Power'") {
        Some(true)
    } else if batt.contains("'AC Power'") && batt.contains("InternalBattery") {
        Some(false)
    } else {
        None
    };
    let low_power_mode = settings.lines().find_map(|l| {
        let mut it = l.split_whitespace();
        match (it.next(), it.next()) {
            (Some("lowpowermode"), Some(v)) => Some(v == "1"),
            // macOS 14+: `powermode 1` is Low Power, 2 is High Power.
            (Some("powermode"), Some(v)) => Some(v == "1"),
            _ => None,
        }
    });
    Power { plan: None, plan_name: None, on_battery, low_power_mode }
}

/// Prints one JSON object for `parse_windows`, as UTF-8: `powercfg` is read first in the console's
/// own code page, then the output is switched to UTF-8 so board makers and localized plan names
/// ("Höchstleistung", "高性能") arrive intact.
pub const WINDOWS_SCRIPT: &str = r#"$ErrorActionPreference = 'SilentlyContinue'
$m = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { [pscustomobject]@{ slot = $_.DeviceLocator; bank = $_.BankLabel; bytes = [uint64]$_.Capacity; rated = $_.Speed; configured = $_.ConfiguredClockSpeed; type = $_.SMBIOSMemoryType; maker = $_.Manufacturer; part = $_.PartNumber } })
$a = Get-CimInstance Win32_PhysicalMemoryArray | Where-Object { $_.Use -eq 3 } | Select-Object -First 1
$b = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
$p = (powercfg /getactivescheme) -join ' '
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$bat = @(Get-CimInstance Win32_Battery)
[pscustomobject]@{ modules = $m; slots = $a.MemoryDevices; max_kb = $a.MaxCapacityEx; board_maker = $b.Manufacturer; board = $b.Product; power = $p; battery = ($bat.Count -gt 0); battery_status = ($bat | Select-Object -First 1).BatteryStatus } | ConvertTo-Json -Depth 4 -Compress
"#;

/// Read this machine's details. Takes about a second on Windows (PowerShell start-up).
pub fn detect() -> MachineDetails {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let utf16: Vec<u8> = WINDOWS_SCRIPT.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        let encoded = crate::storage::windows::base64(&utf16);
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &encoded])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .output();
        return match out {
            Ok(o) if o.status.success() => parse_windows(&String::from_utf8_lossy(&o.stdout)),
            _ => MachineDetails::default(),
        };
    }
    #[cfg(target_os = "macos")]
    {
        let run = |cmd: &str, args: &[&str]| {
            std::process::Command::new(cmd)
                .args(args)
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                .unwrap_or_default()
        };
        let (memory, memory_slots, soldered_memory) = parse_macos_memory(&run("/usr/sbin/system_profiler", &["SPMemoryDataType", "-json"]));
        let power = parse_pmset(&run("/usr/bin/pmset", &["-g", "batt"]), &run("/usr/bin/pmset", &["-g"]));
        let total: u64 = memory.iter().map(|m| m.size_bytes).sum();
        return MachineDetails {
            board: None,
            memory,
            memory_slots,
            memory_max_bytes: soldered_memory.then_some(total).filter(|t| *t > 0),
            soldered_memory,
            power,
        };
    }
    #[allow(unreachable_code)]
    MachineDetails::default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xmp_speed_from_part_numbers() {
        assert_eq!(profile_speed_from_part("F5-6000J3038F16G"), Some(6000));
        assert_eq!(profile_speed_from_part("CMK32GX5M2B6000C36"), Some(6000));
        assert_eq!(profile_speed_from_part("KF560C36BBEK2-32"), Some(6000));
        assert_eq!(profile_speed_from_part("KF432C16BB/16"), Some(3200));
        assert_eq!(profile_speed_from_part("CP16G60C36U5B"), Some(6000));
        assert_eq!(profile_speed_from_part("BL2K16G36C16U4B"), Some(3600));
        assert_eq!(profile_speed_from_part("FF3D532G6000HC38ADC01"), Some(6000));
        assert_eq!(profile_speed_from_part("F4-3600C16-16GTZNC"), Some(3600));
        // JEDEC parts with no speed in plain digits.
        assert_eq!(profile_speed_from_part("M321R4GA3BB6-CQKET"), None);
        assert_eq!(profile_speed_from_part(""), None);
        assert_eq!(profile_speed_from_part("1234"), None);
    }

    #[test]
    fn powercfg_by_guid() {
        let out = "Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced)";
        assert_eq!(parse_powercfg(out), (Some(PowerPlan::Balanced), Some("Balanced".into())));
        let es = "GUID del plan de energía: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (Alto rendimiento)";
        assert_eq!(parse_powercfg(es), (Some(PowerPlan::HighPerformance), Some("Alto rendimiento".into())));
        let ult = "Power Scheme GUID: e9a42b02-d5df-448d-aa00-03f14749eb61  (Ultimate Performance)";
        assert_eq!(parse_powercfg(ult).0, Some(PowerPlan::Ultimate));
        let custom = "Power Scheme GUID: 11111111-2222-3333-4444-555555555555  (Gaming)";
        assert_eq!(parse_powercfg(custom), (Some(PowerPlan::Other), Some("Gaming".into())));
        assert_eq!(parse_powercfg(""), (None, None));
    }

    #[test]
    fn windows_desktop_fixture() {
        let d = parse_windows(include_str!("../tests/fixtures/machine-windows-desktop.json"));
        assert_eq!(d.board.as_deref(), Some("ASUSTeK COMPUTER INC. ROG CROSSHAIR X870E HERO"));
        assert_eq!(d.memory.len(), 4);
        assert_eq!(d.memory[0].slot, "DIMM_A1");
        assert_eq!(d.memory[0].size_bytes, 32 << 30);
        assert_eq!(d.memory[0].kind.as_deref(), Some("DDR5"));
        assert_eq!(d.memory[0].rated_mts, Some(4800));
        assert_eq!(d.memory[0].configured_mts, Some(4800));
        assert_eq!(d.memory[0].profile_mts, Some(6000));
        assert_eq!(d.memory_slots, Some(4));
        assert_eq!(d.free_slots(), Some(0));
        assert_eq!(d.memory_max_bytes, Some(256 << 30));
        assert_eq!(d.power.plan, Some(PowerPlan::Balanced));
        assert_eq!(d.power.on_battery, None);
        assert!(!d.soldered_memory);
    }

    #[test]
    fn windows_single_module_laptop_on_battery() {
        let json = r#"{"modules":{"slot":"ChannelA-DIMM0","bank":"BANK 0","bytes":17179869184,"rated":5600,"configured":5600,"type":34,"maker":"Samsung","part":"M425R2GA3BB0-CWMOD"},"slots":2,"max_kb":67108864,"board_maker":"LENOVO","board":"LNVNB161216","power":"Power Scheme GUID: a1841308-3541-4fab-bc81-f71556f20b4a  (Power saver)","battery":true,"battery_status":1}"#;
        let d = parse_windows(json);
        assert_eq!(d.memory.len(), 1);
        assert_eq!(d.memory[0].profile_mts, None);
        assert_eq!(d.free_slots(), Some(1));
        assert_eq!(d.power.plan, Some(PowerPlan::PowerSaver));
        assert_eq!(d.power.on_battery, Some(true));
        assert_eq!(parse_windows("not json"), MachineDetails::default());
    }

    #[test]
    fn apple_silicon_memory() {
        // Real output from a MacBook Air M4 (2026-12-05), pretty-printed as system_profiler writes it.
        let json = "{\n  \"SPMemoryDataType\" : [\n    {\n      \"dimm_manufacturer\" : \"Hynix\",\n      \"dimm_type\" : \"LPDDR5\",\n      \"SPMemoryDataType\" : \"24 GB\"\n    }\n  ]\n}";
        let (m, slots, soldered) = parse_macos_memory(json);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].size_bytes, 24 << 30);
        assert_eq!(m[0].kind.as_deref(), Some("LPDDR5"));
        assert_eq!(slots, None);
        assert!(soldered);
    }

    #[test]
    fn intel_mac_slots() {
        let json = r#"{"SPMemoryDataType":[{"_name":"Memory Slots","is_memory_upgradeable":"Yes","_items":[{"_name":"DIMM0/0","dimm_size":"8 GB","dimm_speed":"2667 MHz","dimm_type":"DDR4","dimm_manufacturer":"0x80CE","dimm_part_number":"0x4D3437"},{"_name":"DIMM1/0","dimm_size":"empty","dimm_type":"empty"}]}]}"#;
        let (m, slots, soldered) = parse_macos_memory(json);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].rated_mts, Some(2667));
        assert_eq!(slots, Some(2));
        assert!(!soldered);
    }

    #[test]
    fn pmset_power() {
        let batt = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1234)\t80%; discharging; 5:00 remaining present: true";
        let p = parse_pmset(batt, "System-wide power settings:\n lowpowermode         1\n");
        assert_eq!(p.on_battery, Some(true));
        assert_eq!(p.low_power_mode, Some(true));
        let ac = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1234)\t100%; charged; 0:00 remaining present: true";
        let p = parse_pmset(ac, " powermode            0\n");
        assert_eq!(p.on_battery, Some(false));
        assert_eq!(p.low_power_mode, Some(false));
        // Real output from a MacBook Air M4 on AC (2026-12-05).
        let air_batt = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=23003235)\t100%; charged; 0:00 remaining present: true\n";
        let air = "System-wide power settings:\n SleepDisabled\t\t1\nCurrently in use:\n standby              1\n sleep                0 (sleep prevented by Claude, powerd)\n lowpowermode         0\n womp                 1\n";
        let p = parse_pmset(air_batt, air);
        assert_eq!(p.on_battery, Some(false));
        assert_eq!(p.low_power_mode, Some(false));
        // A desktop Mac: AC and no battery.
        let p = parse_pmset("Now drawing from 'AC Power'\n", "");
        assert_eq!(p.on_battery, None);
        assert_eq!(p.low_power_mode, None);
    }
}

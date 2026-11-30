//! Windows drive detection: one hidden PowerShell call that prints JSON (physical disks, disk
//! drive PnP ids, drive letters, volumes, and every PCI device with its parent and PCIe link
//! properties), parsed by `parse` (pure, tested with output captured on a real PC).
//!
//! Link and parent properties come from `Win32_PnPEntity.GetDeviceProperties`; the batched
//! `Get-PnpDeviceProperty -InstanceId <many>` mislabels results on Windows 11 and is not used.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use serde_json::Value;

use super::topology::{self, PciNode};
use super::{smr_suspected, Attachment, Bus, Drive, Media, PcieLink, Volume};

/// Read-only: lists disks, partitions, volumes and PCI device properties. Changes nothing.
pub const SCRIPT: &str = r#"$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
$pd=@(Get-PhysicalDisk | Select-Object DeviceId,FriendlyName,MediaType,BusType,Size,FirmwareVersion)
$dd=@(Get-CimInstance Win32_DiskDrive | Select-Object Index,PNPDeviceID,Model)
$parts=@(Get-Partition | Where-Object DriveLetter | Select-Object DiskNumber,@{n='DriveLetter';e={[string]$_.DriveLetter}})
$vols=@(Get-Volume | Where-Object DriveLetter | Select-Object @{n='DriveLetter';e={[string]$_.DriveLetter}},FileSystemLabel,FileSystem,Size,SizeRemaining)
$keys=@('DEVPKEY_Device_Parent','DEVPKEY_Device_LocationInfo','DEVPKEY_PciDevice_CurrentLinkSpeed','DEVPKEY_PciDevice_CurrentLinkWidth','DEVPKEY_PciDevice_MaxLinkSpeed','DEVPKEY_PciDevice_MaxLinkWidth')
$ents=@(Get-CimInstance Win32_PnPEntity -Filter "PNPDeviceID LIKE 'PCI%' OR PNPClass = 'DiskDrive'")
$dev=@(foreach($e in $ents){ $h=@{}; foreach($p in (Invoke-CimMethod -InputObject $e -MethodName GetDeviceProperties -Arguments @{devicePropertyKeys=$keys}).deviceProperties){ if($p.KeyName){ $h[$p.KeyName]=$p.Data } }
 [pscustomobject]@{id=$e.PNPDeviceID;name=$e.Name;class=$e.PNPClass;parent=$h.DEVPKEY_Device_Parent;location=$h.DEVPKEY_Device_LocationInfo;cur_speed=$h.DEVPKEY_PciDevice_CurrentLinkSpeed;cur_width=$h.DEVPKEY_PciDevice_CurrentLinkWidth;max_speed=$h.DEVPKEY_PciDevice_MaxLinkSpeed;max_width=$h.DEVPKEY_PciDevice_MaxLinkWidth} })
[pscustomobject]@{physical=$pd;drives=$dd;partitions=$parts;volumes=$vols;devices=$dev} | ConvertTo-Json -Depth 4 -Compress
"#;

#[derive(Deserialize, Default)]
struct Probe {
    #[serde(default)]
    physical: Value,
    #[serde(default)]
    drives: Value,
    #[serde(default)]
    partitions: Value,
    #[serde(default)]
    volumes: Value,
    #[serde(default)]
    devices: Value,
}

/// A PowerShell array that may have been flattened to one object, or be null.
fn items(v: &Value) -> Vec<&Value> {
    match v {
        Value::Array(a) => a.iter().collect(),
        Value::Null => vec![],
        other => vec![other],
    }
}

fn s(v: &Value, k: &str) -> Option<String> {
    match v.get(k)? {
        Value::String(x) if !x.trim().is_empty() => Some(x.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn n(v: &Value, k: &str) -> Option<u64> {
    match v.get(k)? {
        Value::Number(x) => x.as_u64().or_else(|| x.as_f64().map(|f| f as u64)),
        Value::String(x) => x.trim().parse().ok(),
        _ => None,
    }
}

/// `MediaType` as text ("SSD") or as the MSFT_PhysicalDisk code (3 HDD, 4 SSD, 5 SCM).
fn media(v: &Value) -> Media {
    match s(v, "MediaType").as_deref().map(str::to_ascii_uppercase).as_deref() {
        Some("SSD" | "4" | "SCM" | "5") => Media::Ssd,
        Some("HDD" | "3") => Media::Hdd,
        _ => Media::Unknown,
    }
}

/// `BusType` as text ("NVMe") or code (17 NVMe, 11 SATA, 7 USB, 10 SAS, 8 RAID, 15 file-backed).
fn bus(v: &Value) -> Bus {
    match s(v, "BusType").as_deref().map(str::to_ascii_uppercase).as_deref() {
        Some("NVME" | "17") => Bus::Nvme,
        Some("SATA" | "11" | "ATA" | "3") => Bus::Sata,
        Some("USB" | "7") => Bus::Usb,
        Some("SAS" | "10") => Bus::Sas,
        Some("RAID" | "8") => Bus::Raid,
        Some("FILE BACKED VIRTUAL" | "15" | "VIRTUAL" | "14" | "SPACES" | "16") => Bus::Virtual,
        _ => Bus::Other,
    }
}

struct Dev<'a> {
    id: String,
    name: String,
    class: String,
    parent: Option<String>,
    raw: &'a Value,
}

fn link_of(v: &Value) -> Option<PcieLink> {
    let g = |k: &str| n(v, k).and_then(|x| u8::try_from(x).ok()).filter(|x| *x > 0);
    let l = PcieLink { current_gen: g("cur_speed"), current_width: g("cur_width"), max_gen: g("max_speed"), max_width: g("max_width") };
    (l != PcieLink::default()).then_some(l)
}

fn node(d: &Dev) -> PciNode {
    let (vendor, device) = topology::pci_ids(&d.id).map(|(a, b)| (Some(a), Some(b))).unwrap_or((None, None));
    let (bus, slot) = s(d.raw, "location").and_then(|l| topology::pci_location(&l)).map(|(a, b)| (Some(a), Some(b))).unwrap_or((None, None));
    PciNode { vendor, device, bus, slot, name: d.name.clone() }
}

fn is_root_complex(id: &str) -> bool {
    let u = id.to_ascii_uppercase();
    u.starts_with("ACPI\\PNP0A08") || u.starts_with("ACPI\\PNP0A03")
}

/// Parse the JSON printed by `SCRIPT`. Unknown or missing fields degrade to "unknown", never to
/// an error; output that is not JSON gives an empty list.
pub fn parse(json: &str) -> Vec<Drive> {
    let probe: Probe = serde_json::from_str(json.trim_start_matches('\u{feff}')).unwrap_or_default();
    let devices: Vec<Dev> = items(&probe.devices)
        .into_iter()
        .filter_map(|v| {
            Some(Dev {
                id: s(v, "id")?,
                name: s(v, "name").unwrap_or_default(),
                class: s(v, "class").unwrap_or_default(),
                parent: s(v, "parent"),
                raw: v,
            })
        })
        .collect();
    let by_id: HashMap<String, usize> = devices.iter().enumerate().map(|(i, d)| (d.id.to_ascii_uppercase(), i)).collect();
    let find = |id: &str| by_id.get(&id.to_ascii_uppercase()).map(|i| &devices[*i]);
    let parent_of = |d: &Dev| d.parent.as_deref().and_then(find);

    // Children map, for listing what else shares a chipset uplink.
    let mut children: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, d) in devices.iter().enumerate() {
        if let Some(p) = &d.parent {
            children.entry(p.to_ascii_uppercase()).or_default().push(i);
        }
    }

    let pnp_by_index: HashMap<String, String> =
        items(&probe.drives).into_iter().filter_map(|d| Some((s(d, "Index")?, s(d, "PNPDeviceID")?))).collect();
    let mut letters: HashMap<String, Vec<String>> = HashMap::new();
    for p in items(&probe.partitions) {
        if let (Some(disk), Some(l)) = (s(p, "DiskNumber"), s(p, "DriveLetter")) {
            letters.entry(disk).or_default().push(l);
        }
    }
    let volumes: HashMap<String, &Value> = items(&probe.volumes).into_iter().filter_map(|v| Some((s(v, "DriveLetter")?.to_ascii_uppercase(), v))).collect();

    let mut out = Vec::new();
    for p in items(&probe.physical) {
        let Some(num) = s(p, "DeviceId") else { continue };
        let model = s(p, "FriendlyName").unwrap_or_else(|| format!("Disk {num}"));
        let mut letter_list = letters.get(&num).cloned().unwrap_or_default();
        letter_list.sort();
        letter_list.dedup();
        let vols: Vec<Volume> = letter_list
            .iter()
            .map(|l| {
                let v = volumes.get(&l.to_ascii_uppercase());
                Volume {
                    mount: format!("{}:\\", l.to_ascii_uppercase()),
                    label: v.and_then(|v| s(v, "FileSystemLabel")),
                    total_bytes: v.and_then(|v| n(v, "Size")).unwrap_or(0),
                    free_bytes: v.and_then(|v| n(v, "SizeRemaining")).unwrap_or(0),
                }
            })
            .collect();

        // Walk from the disk's PnP node up through PCI functions.
        let mut chain: Vec<&Dev> = Vec::new();
        let mut reached_root = false;
        if let Some(disk) = pnp_by_index.get(&num).and_then(|id| find(id)) {
            let mut cur = parent_of(disk);
            if cur.is_none() && disk.parent.as_deref().is_some_and(is_root_complex) {
                reached_root = true;
            }
            while let Some(d) = cur {
                if chain.len() > 12 || !d.id.to_ascii_uppercase().starts_with("PCI\\") {
                    break;
                }
                chain.push(d);
                match d.parent.as_deref() {
                    Some(pid) if is_root_complex(pid) => {
                        reached_root = true;
                        break;
                    }
                    _ => cur = parent_of(d),
                }
            }
        }
        let b = bus(p);
        let nodes: Vec<PciNode> = chain.iter().map(|d| node(d)).collect();
        let placement = if matches!(b, Bus::Usb | Bus::Virtual) {
            topology::Placement {
                attachment: Attachment::Unknown,
                basis: if b == Bus::Usb { "External USB drive: limited by the USB link, not PCIe lanes.".into() } else { "Virtual disk.".into() },
                chipset: None,
                chipset_top: None,
            }
        } else {
            topology::classify(&nodes, reached_root)
        };
        let shares = placement
            .chipset_top
            .and_then(|i| chain.get(i))
            .map(|top| uplink_neighbours(top, chain.first().map(|c| c.id.as_str()), &devices, &children))
            .unwrap_or_default();
        out.push(Drive {
            id: format!("disk{num}"),
            smr_suspected: smr_suspected(&model),
            model,
            bus: b,
            media: media(p),
            size_bytes: n(p, "Size").unwrap_or(0),
            volumes: vols,
            link: if b == Bus::Nvme { chain.first().and_then(|c| link_of(c.raw)) } else { None },
            attachment: placement.attachment,
            attachment_basis: placement.basis,
            chipset: placement.chipset,
            shares_uplink_with: shares,
        });
    }
    out.sort_by_key(|d| d.volumes.first().map(|v| v.mount.clone()).unwrap_or_else(|| format!("~{}", d.id)));
    out
}

/// Leaf devices under `top` (the topmost chipset bridge), except `own` (this drive's controller).
/// Storage controllers are named after the disks on them; repeats are counted.
fn uplink_neighbours(top: &Dev, own: Option<&str>, devices: &[Dev], children: &HashMap<String, Vec<usize>>) -> Vec<String> {
    let mut stack = vec![top.id.to_ascii_uppercase()];
    let mut seen = HashSet::new();
    let mut names: Vec<String> = Vec::new();
    while let Some(id) = stack.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        for &c in children.get(&id).map(|v| v.as_slice()).unwrap_or(&[]) {
            let d = &devices[c];
            let cid = d.id.to_ascii_uppercase();
            if !cid.starts_with("PCI\\") {
                continue;
            }
            let kids: Vec<&Dev> = children.get(&cid).map(|v| v.iter().map(|&k| &devices[k]).collect()).unwrap_or_default();
            let pci_kids = kids.iter().any(|k| k.id.to_ascii_uppercase().starts_with("PCI\\"));
            if pci_kids {
                stack.push(cid);
                continue;
            }
            if own.is_some_and(|o| o.eq_ignore_ascii_case(&d.id)) || d.name.contains("Switch Port") {
                continue;
            }
            let disks: Vec<&str> = kids.iter().filter(|k| k.class == "DiskDrive").map(|k| k.name.as_str()).collect();
            let label = if disks.is_empty() {
                short_name(&d.name)
            } else if d.class == "SCSIAdapter" || d.name.contains("NVM") {
                format!("NVMe drive ({})", disks.join(", "))
            } else {
                format!("SATA controller ({})", disks.join(", "))
            };
            names.push(label);
        }
    }
    let mut counts: Vec<(String, usize)> = Vec::new();
    for nm in names {
        match counts.iter_mut().find(|(k, _)| *k == nm) {
            Some(e) => e.1 += 1,
            None => counts.push((nm, 1)),
        }
    }
    counts.sort_by(|a, b| b.0.contains('(').cmp(&a.0.contains('(')).then(a.0.cmp(&b.0)));
    counts.into_iter().map(|(k, c)| if c > 1 { format!("{c} x {k}") } else { k }).collect()
}

/// `AMD USB 3.10 eXtensible Host Controller - 1.10 (Microsoft)` -> `AMD USB 3.10 eXtensible Host
/// Controller`: drops the driver suffix Windows appends.
pub fn short_name(name: &str) -> String {
    match name.find(" - ") {
        Some(i) if name[i + 3..].starts_with(|c: char| c.is_ascii_digit()) => name[..i].to_string(),
        _ => name.to_string(),
    }
}

/// Base64 (standard alphabet, padded), for `powershell -EncodedCommand`.
pub fn base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let b = [c[0], *c.get(1).unwrap_or(&0), *c.get(2).unwrap_or(&0)];
        let v = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        for i in 0..4 {
            if i <= c.len() {
                out.push(A[(v >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// `SCRIPT` as a UTF-16LE base64 string for `-EncodedCommand`.
pub fn encoded_script() -> String {
    let utf16: Vec<u8> = SCRIPT.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    base64(&utf16)
}

/// Run `SCRIPT` hidden and parse it. None when PowerShell is missing or fails.
#[cfg(windows)]
pub fn detect() -> Option<Vec<Drive>> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &encoded_script()])
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(parse(&String::from_utf8_lossy(&out.stdout)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exia() -> Vec<Drive> {
        parse(include_str!("../../tests/fixtures/storage-windows-exia.json"))
    }

    #[test]
    fn exia_drives() {
        let d = exia();
        assert_eq!(d.len(), 3);
        let c = &d[0];
        assert_eq!(c.model, "KINGSTON SFYR2S2T0");
        assert_eq!(c.volumes[0].mount, "C:\\");
        assert_eq!((c.bus, c.media), (Bus::Nvme, Media::Ssd));
        assert_eq!(c.link, Some(PcieLink { current_gen: Some(5), current_width: Some(4), max_gen: Some(5), max_width: Some(4) }));
        assert_eq!(c.attachment, Attachment::Cpu);
        assert!(c.attachment_basis.starts_with("Likely CPU"));
        assert!(c.shares_uplink_with.is_empty());

        let hdd = &d[1];
        assert_eq!(hdd.volumes[0].mount, "D:\\");
        assert_eq!((hdd.bus, hdd.media), (Bus::Sata, Media::Hdd));
        assert!(hdd.smr_suspected);
        assert_eq!(hdd.link, None);
        assert_eq!(hdd.attachment, Attachment::Chipset);

        let e = &d[2];
        assert_eq!(e.model, "CT4000T500SSD3");
        assert_eq!(e.volumes[0].mount, "E:\\");
        assert_eq!(e.volumes[0].label.as_deref(), Some("Crucial T500 4TB"));
        assert!(e.volumes[0].free_bytes > 3_000_000_000_000);
        assert_eq!(e.link, Some(PcieLink { current_gen: Some(4), current_width: Some(4), max_gen: Some(4), max_width: Some(4) }));
        assert_eq!(e.attachment, Attachment::Chipset);
        assert!(e.chipset.as_deref().unwrap().contains("Promontory 21"));
        // The T500 shares the chipset uplink with the HDD's SATA controller, USB, LAN and Wi-Fi.
        let shares = e.shares_uplink_with.join("; ");
        assert!(shares.contains("SATA controller (ST8000DM004-2U9188)"), "{shares}");
        assert!(shares.contains("Realtek"), "{shares}");
        assert!(shares.contains("Wi-Fi"), "{shares}");
        assert!(!shares.contains("CT4000T500SSD3"), "{shares}");
        assert!(!shares.contains("Switch Port"), "{shares}");
    }

    #[test]
    fn lenient_input() {
        assert!(parse("not json").is_empty());
        assert!(parse("{}").is_empty());
        // One disk flattened to an object, numeric codes, no PnP data.
        let one = r#"{"physical":{"DeviceId":0,"FriendlyName":"Samsung SSD 990 PRO 2TB","MediaType":4,"BusType":17,"Size":2000398934016},
            "partitions":{"DiskNumber":0,"DriveLetter":"C"},"volumes":{"DriveLetter":"C","Size":1000,"SizeRemaining":400}}"#;
        let d = parse(one);
        assert_eq!(d.len(), 1);
        assert_eq!((d[0].bus, d[0].media), (Bus::Nvme, Media::Ssd));
        assert_eq!(d[0].volumes[0].free_bytes, 400);
        assert_eq!(d[0].attachment, Attachment::Unknown);
        assert_eq!(d[0].link, None);
    }

    #[test]
    fn driver_suffixes_are_dropped() {
        assert_eq!(short_name("AMD USB 3.10 eXtensible Host Controller - 1.10 (Microsoft)"), "AMD USB 3.10 eXtensible Host Controller");
        assert_eq!(short_name("Realtek PCIe 2.5GbE Family Controller"), "Realtek PCIe 2.5GbE Family Controller");
        assert_eq!(short_name("A - B"), "A - B");
    }

    #[test]
    fn base64_encoding() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert!(encoded_script().len() > 100);
    }
}

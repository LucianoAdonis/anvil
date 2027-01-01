//! Linux drive detection from sysfs (best effort): `/sys/block/<dev>` for model, size and
//! rotation; the device's real path for the PCI chain; the NVMe controller's
//! `current_link_speed` / `max_link_speed` files for the link.

#[cfg_attr(not(target_os = "linux"), allow(unused_imports))]
use super::topology::{self, PciNode};
#[cfg_attr(not(target_os = "linux"), allow(unused_imports))]
use super::{smr_suspected, Attachment, Bus, Drive, Media, PcieLink, Volume};

/// `16.0 GT/s PCIe` -> 4. Unknown speeds give None.
pub fn link_gen(speed: &str) -> Option<u8> {
    let gt: f64 = speed.split_whitespace().next()?.parse().ok()?;
    Some(match gt {
        x if (x - 2.5).abs() < 0.1 => 1,
        x if (x - 5.0).abs() < 0.1 => 2,
        x if (x - 8.0).abs() < 0.1 => 3,
        x if (x - 16.0).abs() < 0.1 => 4,
        x if (x - 32.0).abs() < 0.1 => 5,
        x if (x - 64.0).abs() < 0.1 => 6,
        _ => return None,
    })
}

/// PCI addresses (`0000:03:00.0`) in a sysfs device path, root port first.
pub fn bdfs(path: &str) -> Vec<String> {
    path.split('/')
        .filter(|seg| {
            let b = seg.as_bytes();
            b.len() == 12 && b[4] == b':' && b[7] == b':' && b[10] == b'.' && seg.chars().filter(|c| *c != ':' && *c != '.').all(|c| c.is_ascii_hexdigit())
        })
        .map(str::to_string)
        .collect()
}

/// Bus and device number of `0000:03:00.0` -> (3, 0).
pub fn bdf_bus_slot(bdf: &str) -> Option<(u8, u8)> {
    let mut p = bdf.split([':', '.']);
    let _domain = p.next()?;
    Some((u8::from_str_radix(p.next()?, 16).ok()?, u8::from_str_radix(p.next()?, 16).ok()?))
}

/// The bus a block device sits on, from its name and real path.
pub fn bus_from(name: &str, real_path: &str) -> Bus {
    if name.starts_with("nvme") {
        Bus::Nvme
    } else if real_path.contains("/usb") {
        Bus::Usb
    } else if real_path.contains("/ata") {
        Bus::Sata
    } else if name.starts_with("vd") || name.starts_with("xvd") || real_path.contains("/virtual/") {
        Bus::Virtual
    } else {
        Bus::Other
    }
}

/// The block devices under a volume's device: itself (`nvme0n1p2`), or for LUKS and LVM
/// (`/dev/mapper/root`, `/dev/dm-0`) the partitions beneath, through `/sys/block/dm-N/slaves`
/// (two levels: LVM on LUKS).
#[cfg(target_os = "linux")]
fn backing_devices(dev: &str) -> Vec<String> {
    let real = std::fs::canonicalize(dev).map(|p| p.display().to_string()).unwrap_or_else(|_| dev.to_string());
    let name = real.trim_start_matches("/dev/").to_string();
    let mut out = vec![name.clone()];
    let mut todo = vec![name];
    for _ in 0..3 {
        let mut next = Vec::new();
        for n in todo.iter().filter(|n| n.starts_with("dm-")) {
            if let Ok(rd) = std::fs::read_dir(format!("/sys/block/{n}/slaves")) {
                next.extend(rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()));
            }
        }
        out.extend(next.iter().cloned());
        todo = next;
    }
    out
}

#[cfg(target_os = "linux")]
pub fn detect() -> Vec<Drive> {
    use std::fs;
    use std::path::Path;
    let read = |p: &Path| fs::read_to_string(p).ok().map(|s| s.trim().to_string());
    let hex = |p: &Path| read(p).and_then(|s| u16::from_str_radix(s.trim_start_matches("0x"), 16).ok());
    let disks = sysinfo::Disks::new_with_refreshed_list().map(Vec::from).unwrap_or_default();
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir("/sys/block") else { return out };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if ["loop", "ram", "zram", "dm-", "md", "sr", "fd"].iter().any(|p| name.starts_with(p)) {
            continue;
        }
        let base = e.path();
        let real = fs::canonicalize(&base).map(|p| p.display().to_string()).unwrap_or_default();
        let size = read(&base.join("size")).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0) * 512;
        if size == 0 {
            continue;
        }
        let model = read(&base.join("device/model")).unwrap_or_else(|| name.clone());
        let media = match read(&base.join("queue/rotational")).as_deref() {
            Some("1") => Media::Hdd,
            Some("0") => Media::Ssd,
            _ => Media::Unknown,
        };
        let b = bus_from(&name, &real);
        let chain_bdfs: Vec<String> = bdfs(&real).into_iter().rev().collect();
        let nodes: Vec<PciNode> = chain_bdfs
            .iter()
            .map(|bdf| {
                let dir = Path::new("/sys/bus/pci/devices").join(bdf);
                let (bus, slot) = bdf_bus_slot(bdf).map(|(a, b)| (Some(a), Some(b))).unwrap_or((None, None));
                PciNode { vendor: hex(&dir.join("vendor")), device: hex(&dir.join("device")), bus, slot, name: bdf.clone() }
            })
            .collect();
        let link = (b == Bus::Nvme).then(|| chain_bdfs.first()).flatten().map(|bdf| {
            let dir = Path::new("/sys/bus/pci/devices").join(bdf);
            let w = |f: &str| read(&dir.join(f)).and_then(|s| s.parse::<u8>().ok());
            PcieLink {
                current_gen: read(&dir.join("current_link_speed")).and_then(|s| link_gen(&s)),
                current_width: w("current_link_width"),
                max_gen: read(&dir.join("max_link_speed")).and_then(|s| link_gen(&s)),
                max_width: w("max_link_width"),
            }
        });
        let placement = if b == Bus::Usb {
            topology::Placement { attachment: Attachment::Unknown, basis: "External USB drive: limited by the USB link, not PCIe lanes.".into(), chipset: None, chipset_top: None }
        } else {
            topology::classify(&nodes, real.contains("/pci0000:") || real.contains("/pci"))
        };
        let volumes = disks
            .iter()
            .filter(|d| backing_devices(&d.name().to_string_lossy()).iter().any(|dev| dev.starts_with(&name)))
            .map(|d| Volume { mount: d.mount_point().display().to_string(), label: None, total_bytes: d.total_space(), free_bytes: d.available_space() })
            .collect();
        out.push(Drive {
            id: name.clone(),
            smr_suspected: smr_suspected(&model),
            model,
            bus: b,
            media,
            size_bytes: size,
            volumes,
            link,
            attachment: placement.attachment,
            attachment_basis: placement.basis,
            chipset: placement.chipset,
            shares_uplink_with: vec![],
        });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

#[cfg(not(target_os = "linux"))]
pub fn detect() -> Vec<Drive> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speeds() {
        assert_eq!(link_gen("16.0 GT/s PCIe"), Some(4));
        assert_eq!(link_gen("32.0 GT/s PCIe"), Some(5));
        assert_eq!(link_gen("2.5 GT/s PCIe"), Some(1));
        assert_eq!(link_gen("Unknown"), None);
    }

    #[test]
    fn paths() {
        let p = "/sys/devices/pci0000:00/0000:00:02.1/0000:03:00.0/0000:04:00.0/0000:05:00.0/nvme/nvme1/nvme1n1";
        assert_eq!(bdfs(p), vec!["0000:00:02.1", "0000:03:00.0", "0000:04:00.0", "0000:05:00.0"]);
        assert_eq!(bdf_bus_slot("0000:00:1c.4"), Some((0, 0x1c)));
        assert_eq!(bus_from("nvme0n1", p), Bus::Nvme);
        assert_eq!(bus_from("sda", "/sys/devices/pci0000:00/0000:00:08.1/ata2/host1/target1:0:0/1:0:0:0/block/sda"), Bus::Sata);
        assert_eq!(bus_from("sdb", "/sys/devices/pci0000:00/0000:00:14.0/usb2/2-1/block/sdb"), Bus::Usb);
    }
}

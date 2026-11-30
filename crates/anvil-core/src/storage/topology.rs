//! Where a storage controller sits in the PCI tree: on a CPU root port, or behind the chipset.
//! Pure: callers build the chain from Windows PnP data or Linux sysfs.

use super::Attachment;

/// One PCI function on the path from a storage controller up to the root complex.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct PciNode {
    pub vendor: Option<u16>,
    pub device: Option<u16>,
    /// Device number on its bus (`PCI bus 0, device 2, function 1` -> 2).
    pub slot: Option<u8>,
    pub bus: Option<u8>,
    pub name: String,
}

/// `PCI\VEN_1022&DEV_43F5&SUBSYS_...` -> (0x1022, 0x43F5).
pub fn pci_ids(instance_id: &str) -> Option<(u16, u16)> {
    let up = instance_id.to_ascii_uppercase();
    let rest = up.strip_prefix("PCI\\")?;
    let ven = rest.split('&').find_map(|p| p.strip_prefix("VEN_"))?;
    let dev = rest.split(['&', '\\']).find_map(|p| p.strip_prefix("DEV_"))?;
    Some((u16::from_str_radix(&ven[..4.min(ven.len())], 16).ok()?, u16::from_str_radix(&dev[..4.min(dev.len())], 16).ok()?))
}

/// `PCI bus 4, device 13, function 0` -> (bus 4, device 13).
pub fn pci_location(loc: &str) -> Option<(u8, u8)> {
    let num = |key: &str| -> Option<u8> {
        let i = loc.find(key)? + key.len();
        loc[i..].trim_start().split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
    };
    Some((num("bus")?, num("device")?))
}

/// AMD chipset (Promontory) bridge device IDs under vendor 0x1022, and what they are.
fn amd_chipset(device: u16) -> Option<&'static str> {
    match device {
        0x43F4 | 0x43F5 => Some("AMD Promontory 21 (600/800-series chipset)"),
        0x43E9 | 0x43EA | 0x43EB | 0x43EE => Some("AMD 500-series chipset"),
        0x57A3 | 0x57A4 => Some("AMD X570 chipset"),
        0x43C6 | 0x43C7 | 0x43B4 | 0x43B6 | 0x43B7 => Some("AMD 300/400-series chipset"),
        _ => None,
    }
}

/// The chipset's uplink to the CPU, when known for the recognised chipset.
pub fn chipset_uplink(chipset: &str) -> Option<&'static str> {
    if chipset.contains("Promontory 21") || chipset.contains("500-series") || chipset.contains("X570") {
        Some("PCIe 4.0 x4")
    } else if chipset.contains("300/400") {
        Some("PCIe 3.0 x4")
    } else if chipset.contains("Intel") {
        Some("DMI (PCIe 4.0 x8 class on 600/700/800-series)")
    } else {
        None
    }
}

/// The verdict for one controller.
#[derive(Clone, Debug, PartialEq)]
pub struct Placement {
    pub attachment: Attachment,
    pub basis: String,
    pub chipset: Option<String>,
    /// Index in `chain` of the topmost chipset bridge (its subtree shares the uplink).
    pub chipset_top: Option<usize>,
}

/// Classify a controller from its chain: `chain[0]` is the controller, then each parent bridge
/// up to the last PCI function before the root complex. `reached_root` says the walk ended at a
/// root complex (ACPI PNP0A08/PNP0A03) rather than at a device the probe could not see.
///
/// Rules, all worded as "likely":
/// - a known AMD chipset bridge on the path -> chipset;
/// - Intel root port at device 0x1A..0x1D on bus 0 -> chipset (PCH); at device 1 or 6 -> CPU;
/// - a non-Intel controller whose parent is a root port directly under the root complex -> CPU;
/// - any other switch on the path -> unknown (an adapter card, Thunderbolt or an unrecognised chipset).
pub fn classify(chain: &[PciNode], reached_root: bool) -> Placement {
    let unknown = |basis: &str| Placement { attachment: Attachment::Unknown, basis: basis.into(), chipset: None, chipset_top: None };
    if chain.is_empty() {
        return unknown("The controller is not on a PCI path Anvil can read.");
    }
    let top = chain.iter().enumerate().rev().find_map(|(i, n)| match (n.vendor, n.device) {
        (Some(0x1022), Some(d)) => amd_chipset(d).map(|c| (i, c)),
        _ => None,
    });
    if let Some((i, chip)) = top {
        return Placement {
            attachment: Attachment::Chipset,
            basis: format!("Likely chipset lanes: the path to the CPU passes through {chip} bridges."),
            chipset: Some(chip.to_string()),
            chipset_top: Some(i),
        };
    }
    if !reached_root {
        return unknown("The path to the CPU could not be followed to the root complex.");
    }
    if chain.len() < 2 {
        return unknown("The controller hangs directly off the root complex; its lanes cannot be told apart.");
    }
    let root_port = chain.last().unwrap();
    if root_port.vendor == Some(0x8086) {
        return match (root_port.bus, root_port.slot) {
            (Some(0), Some(0x1A..=0x1D)) if chain.len() == 2 => Placement {
                attachment: Attachment::Chipset,
                basis: "Likely chipset lanes: the root port is at an Intel PCH position (bus 0, device 26 to 29).".into(),
                chipset: Some("Intel PCH".into()),
                chipset_top: Some(1),
            },
            (Some(0), Some(1 | 6)) if chain.len() == 2 => Placement {
                attachment: Attachment::Cpu,
                basis: "Likely CPU lanes: the root port is at an Intel CPU position (bus 0, device 1 or 6).".into(),
                chipset: None,
                chipset_top: None,
            },
            _ => unknown("Intel root port at a position Anvil does not recognise; it may be CPU or chipset."),
        };
    }
    if chain.len() == 2 {
        return Placement {
            attachment: Attachment::Cpu,
            basis: "Likely CPU lanes: the controller sits directly on a root port of the CPU's root complex.".into(),
            chipset: None,
            chipset_top: None,
        };
    }
    unknown("Behind a PCIe switch Anvil does not recognise (an adapter card, Thunderbolt or another chipset).")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(v: u16, d: u16, bus: u8, slot: u8) -> PciNode {
        PciNode { vendor: Some(v), device: Some(d), bus: Some(bus), slot: Some(slot), name: String::new() }
    }

    #[test]
    fn ids_and_locations() {
        assert_eq!(pci_ids("PCI\\VEN_1022&DEV_43F5&SUBSYS_33281B21&REV_01\\5&2b8b9e2f&0&000011"), Some((0x1022, 0x43F5)));
        assert_eq!(pci_ids("pci\\ven_c0a9&dev_5415&subsys_4100c0a9"), Some((0xC0A9, 0x5415)));
        assert_eq!(pci_ids("SCSI\\DISK&VEN_NVME"), None);
        assert_eq!(pci_location("PCI bus 4, device 13, function 0"), Some((4, 13)));
        assert_eq!(pci_location("Bus Number 0, Target Id 0, LUN 0"), None);
    }

    #[test]
    fn amd_cpu_and_chipset() {
        // Kingston on exia: controller -> root port 0:1.2 -> root complex.
        let cpu = classify(&[node(0x2646, 0x502A, 2, 0), node(0x1022, 0x14DB, 0, 1)], true);
        assert_eq!(cpu.attachment, Attachment::Cpu);
        assert!(cpu.basis.starts_with("Likely"));
        // T500: controller -> 43F5 downstream -> 43F4 upstream -> root port 0:2.1.
        let chain = [node(0xC0A9, 0x5415, 5, 0), node(0x1022, 0x43F5, 4, 0), node(0x1022, 0x43F4, 3, 0), node(0x1022, 0x14DB, 0, 2)];
        let chip = classify(&chain, true);
        assert_eq!(chip.attachment, Attachment::Chipset);
        assert_eq!(chip.chipset_top, Some(2));
        assert!(chip.chipset.unwrap().contains("Promontory 21"));
    }

    #[test]
    fn intel_positions_and_unknowns() {
        assert_eq!(classify(&[node(0x144D, 0xA80A, 3, 0), node(0x8086, 0x7A38, 0, 0x1C)], true).attachment, Attachment::Chipset);
        assert_eq!(classify(&[node(0x144D, 0xA80A, 1, 0), node(0x8086, 0xA74D, 0, 6)], true).attachment, Attachment::Cpu);
        assert_eq!(classify(&[node(0x144D, 0xA80A, 1, 0), node(0x8086, 0x1234, 0, 0x10)], true).attachment, Attachment::Unknown);
        // An unknown switch (an ASMedia adapter card) is not called chipset.
        let card = [node(0x144D, 0xA80A, 7, 0), node(0x1B21, 0x2423, 6, 0), node(0x1B21, 0x2421, 5, 0), node(0x1022, 0x14DB, 0, 1)];
        assert_eq!(classify(&card, true).attachment, Attachment::Unknown);
        assert_eq!(classify(&[node(0x144D, 0xA80A, 1, 0), node(0x1022, 0x14DB, 0, 1)], false).attachment, Attachment::Unknown);
        assert_eq!(classify(&[], true).attachment, Attachment::Unknown);
    }

    #[test]
    fn uplinks() {
        assert_eq!(chipset_uplink("AMD Promontory 21 (600/800-series chipset)"), Some("PCIe 4.0 x4"));
        assert_eq!(chipset_uplink("something"), None);
    }
}

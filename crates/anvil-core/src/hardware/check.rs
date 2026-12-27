//! Compare an explicit series of local readings against the user's own limits.
//! Readings are observations, not a model-fit forecast or a continuous trace.
use super::HardwareInfo;
use crate::engines::install::GpuVendor;
use crate::machine::{Power, PowerPlan};
use crate::preflight::{Finding, Preflight};
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const MIB: u64 = 1 << 20;
const MAX_READINGS: usize = 12;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Adapter {
    vendor: GpuVendor,
    shared: bool,
    total_mib: Option<u64>,
    free_mib: Option<u64>,
    load_pct: Option<u32>,
    temperature_c: Option<u32>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Activity {
    cpu_cores: Option<f64>,
    flagged: usize,
    high_impact: usize,
}

/// Intentionally limited to measurements, counters and enums. Free text, machine
/// identifiers, process names, PIDs, disk labels and timestamps stay out of reports.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Snapshot {
    ram_mib: u64,
    available_mib: Option<u64>,
    adapters: Vec<Adapter>,
    plan: Option<PowerPlan>,
    battery: Option<bool>,
    low_power: Option<bool>,
    activity: Option<Activity>,
}

/// Names and findings are local context for the newest reading only.
#[derive(Serialize, Debug)]
pub struct Reading {
    snapshot: Snapshot,
    cards: Vec<String>,
    findings: Vec<Finding>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Metric {
    Ram,
    Vram,
    Load,
    Temperature,
    Cpu,
    Heavy,
    Battery,
    Saver,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Unset,
    Met,
    Missed,
    Unknown,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Query {
    samples: Vec<Snapshot>,
    reference: usize,
    card: Option<usize>,
    limits: BTreeMap<Metric, f64>,
}

#[derive(Serialize, Debug)]
pub struct Series {
    metric: Metric,
    values: Vec<Option<f64>>,
    checks: Vec<Status>,
    low: Option<f64>,
    high: Option<f64>,
    delta: Option<f64>,
}

#[derive(Serialize, Debug)]
pub struct Report {
    series: Vec<Series>,
    checks: Vec<Status>,
    redacted: String,
}

/// The adapters stay separate. For shared memory, the driver cap does not
/// establish free VRAM. The user can instead check available system RAM.
pub fn reading(hw: &HardwareInfo, power: &Power, programs: Option<Preflight>) -> Reading {
    let cards = hw.gpus.iter().map(|g| g.name.clone()).collect();
    let adapters = hw
        .gpus
        .iter()
        .map(|g| {
            let shared = g.unified || g.vendor == GpuVendor::Apple;
            let total_mib = Some(g.vram_total_mb).filter(|&n| n > 0);
            let free_mib = if shared {
                None
            } else {
                total_mib.and_then(|total| total.checked_sub(g.vram_used_mb?))
            };
            Adapter {
                vendor: g.vendor,
                shared,
                total_mib,
                free_mib,
                load_pct: g.utilization_pct.filter(|&n| n <= 100),
                temperature_c: g.temperature_c,
            }
        })
        .collect();
    let activity = programs.as_ref().map(|p| Activity {
        cpu_cores: (p.total_cpu_pct.is_finite() && p.total_cpu_pct >= 0.).then_some(f64::from(p.total_cpu_pct) / 100.),
        flagged: p.findings.len(),
        high_impact: p.findings.iter().filter(|f| f.impact == "high").count(),
    });
    let snapshot = Snapshot {
        ram_mib: hw.ram_total_bytes / MIB,
        available_mib: (hw.ram_total_bytes > 0 && hw.ram_available_bytes <= hw.ram_total_bytes).then_some(hw.ram_available_bytes / MIB),
        adapters,
        plan: power.plan,
        battery: power.on_battery,
        low_power: power.low_power_mode,
        activity,
    };
    Reading {
        snapshot,
        cards,
        findings: programs.map(|p| p.findings).unwrap_or_default(),
    }
}

impl Metric {
    const ALL: [Metric; 8] = [
        Self::Ram,
        Self::Vram,
        Self::Load,
        Self::Temperature,
        Self::Cpu,
        Self::Heavy,
        Self::Battery,
        Self::Saver,
    ];

    fn valid(self, n: f64) -> bool {
        n.is_finite()
            && n >= 0.
            && match self {
                Self::Load => n <= 100.,
                Self::Heavy | Self::Battery | Self::Saver => n == 0.,
                _ => true,
            }
    }

    fn value(self, s: &Snapshot, card: Option<usize>) -> Option<f64> {
        let gpu = card.and_then(|i| s.adapters.get(i));
        let flag = |enabled| if enabled { 1. } else { 0. };
        Some(match self {
            Self::Ram => s.available_mib? as f64 / 1024.,
            Self::Vram => gpu?.free_mib? as f64 / 1024.,
            Self::Load => f64::from(gpu?.load_pct?),
            Self::Temperature => f64::from(gpu?.temperature_c?),
            Self::Cpu => s.activity.as_ref()?.cpu_cores?,
            Self::Heavy => s.activity.as_ref()?.high_impact as f64,
            Self::Battery => flag(s.battery?),
            Self::Saver => flag(match s.plan {
                Some(PowerPlan::PowerSaver) => true,
                Some(PowerPlan::HighPerformance | PowerPlan::Ultimate | PowerPlan::Balanced) => s.low_power.unwrap_or(false),
                Some(PowerPlan::Other) | None => s.low_power?,
            }),
        })
    }

    fn check(self, value: Option<f64>, target: Option<&f64>) -> Status {
        let Some(&goal) = target else { return Status::Unset };
        let Some(v) = value else { return Status::Unknown };
        let met = match self {
            Self::Ram | Self::Vram => v >= goal,
            _ => v <= goal,
        };
        if met { Status::Met } else { Status::Missed }
    }

    fn series(self, q: &Query) -> Series {
        let values: Vec<_> = q.samples.iter().map(|s| self.value(s, q.card)).collect();
        let checks = values.iter().map(|&v| self.check(v, q.limits.get(&self))).collect();
        let known = values.iter().copied().flatten();
        let low = known.clone().reduce(f64::min);
        let high = known.reduce(f64::max);
        let delta = values.last().copied().flatten().zip(values[q.reference]).map(|(now, last)| now - last);
        Series {
            metric: self,
            values,
            checks,
            low,
            high,
            delta,
        }
    }
}

/// Re-evaluate the selected card, baseline and limits without reading hardware or
/// sampling processes. A known miss still matters when other sensors are missing.
pub fn review(q: &Query) -> Result<Report> {
    let Some(first) = q.samples.first() else {
        return Err(Error::Invalid("Take a reading first.".into()));
    };
    if q.samples.len() > MAX_READINGS
        || q.reference >= q.samples.len()
        || q.card.is_some_and(|i| i >= first.adapters.len())
        || q.limits.iter().any(|(&key, &v)| !key.valid(v))
    {
        return Err(Error::Invalid("Choose a saved reading, a listed adapter and non-negative limits.".into()));
    }
    let adapter_keys = |s: &Snapshot| s.adapters.iter().map(|g| (g.vendor, g.shared, g.total_mib)).collect::<Vec<_>>();
    let keys = adapter_keys(first);
    if q.samples.iter().any(|s| s.ram_mib != first.ram_mib || adapter_keys(s) != keys) {
        return Err(Error::Invalid("The memory or GPU configuration changed. Start a new series.".into()));
    }
    let series: Vec<_> = Metric::ALL.iter().map(|m| m.series(q)).collect();
    let checks: Vec<_> = (0..q.samples.len())
        .map(|i| {
            if series.iter().any(|s| s.checks[i] == Status::Missed) {
                Status::Missed
            } else if series.iter().any(|s| s.checks[i] == Status::Unknown) {
                Status::Unknown
            } else if q.limits.is_empty() {
                Status::Unset
            } else {
                Status::Met
            }
        })
        .collect();
    let redacted = serde_json::to_string_pretty(&serde_json::json!({
        "format": "anvil-hardware-check/1",
        "reference": q.reference + 1,
        "adapter": q.card.map(|i| i + 1),
        "limits": q.limits,
        "units": { "ram": "GiB available", "vram": "GiB free", "load": "%", "temperature": "C", "cpu": "cores", "heavy": "high impact count", "battery": "on battery", "saver": "energy saving" },
        "samples": q.samples,
        "checks": checks,
    }))?;
    Ok(Report { series, checks, redacted })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hardware::{Disk, Gpu};
    use crate::preflight::Kind;

    fn hardware() -> HardwareInfo {
        HardwareInfo {
            os: "private OS".into(),
            os_version: None,
            cpu_brand: "private CPU".into(),
            cpu_cores: 8,
            cpu_threads: 16,
            ram_total_bytes: 32 << 30,
            ram_available_bytes: 12 << 30,
            gpus: vec![Gpu {
                name: "private GPU".into(),
                vendor: GpuVendor::Nvidia,
                vram_total_mb: 8192,
                vram_used_mb: Some(2048),
                driver: Some("private driver".into()),
                utilization_pct: Some(10),
                temperature_c: Some(50),
                unified: false,
            }],
            disks: vec![Disk {
                name: "private disk".into(),
                mount: "/home/private".into(),
                kind: "SSD".into(),
                total_bytes: 1,
                available_bytes: 1,
            }],
        }
    }

    fn activity() -> Preflight {
        Preflight {
            findings: vec![Finding {
                pid: 555001,
                name: "private task".into(),
                kind: Kind::Creative,
                cpu_pct: 100.,
                ram_bytes: 1 << 30,
                vram_bytes: None,
                reason: "private details".into(),
                impact: "high".into(),
            }],
            other_vram_bytes: None,
            total_cpu_pct: 250.,
            summary: "private summary".into(),
        }
    }

    fn query() -> Query {
        let power = Power {
            on_battery: Some(false),
            plan: Some(PowerPlan::Balanced),
            plan_name: Some("private plan".into()),
            ..Default::default()
        };
        let a = reading(&hardware(), &power, Some(activity())).snapshot;
        Query {
            samples: vec![a],
            card: Some(0),
            reference: 0,
            limits: BTreeMap::new(),
        }
    }

    #[test]
    fn free_space_is_observed_per_card_without_pooling_shared_ram() {
        let mut hw = hardware();
        let mut second = hw.gpus[0].clone();
        second.vram_used_mb = Some(8192);
        hw.gpus.push(second);
        let mut third = hw.gpus[0].clone();
        third.unified = true;
        hw.gpus.push(third);
        let s = reading(&hw, &Power::default(), None).snapshot;
        assert_eq!(s.available_mib, Some(12288));
        assert_eq!(s.adapters.iter().map(|g| g.free_mib).collect::<Vec<_>>(), [Some(6144), Some(0), None]);
        assert!(s.activity.is_none());
        let mut q = query();
        q.samples = vec![s];
        q.limits.insert(Metric::Vram, 6.);
        for (card, expected) in [Status::Met, Status::Missed, Status::Unknown].into_iter().enumerate() {
            q.card = Some(card);
            assert_eq!(review(&q).unwrap().checks, [expected]);
        }
    }

    #[test]
    fn unknown_sensors_never_turn_into_zero_or_claim_a_pass() {
        let mut hw = hardware();
        hw.ram_available_bytes = hw.ram_total_bytes + 1;
        hw.gpus[0].utilization_pct = Some(101);
        hw.gpus[0].vram_used_mb = Some(8193);
        hw.gpus[0].temperature_c = None;
        let mut q = query();
        q.samples = vec![reading(&hw, &Power::default(), None).snapshot];
        let report = review(&q).unwrap();
        assert_eq!(report.checks, [Status::Unset]);
        for line in report.series {
            assert_eq!(line.values, [None]);
            assert_eq!((line.delta, line.low, line.high), (None, None, None));
            q.limits.insert(line.metric, 0.);
        }
        assert_eq!(review(&q).unwrap().checks, [Status::Unknown]);
    }

    #[test]
    fn exact_limits_pass_and_failures_take_priority_over_missing_values() {
        let mut q = query();
        q.limits = BTreeMap::from([
            (Metric::Ram, 12.),
            (Metric::Cpu, 2.5),
            (Metric::Load, 10.),
            (Metric::Battery, 0.),
            (Metric::Saver, 0.),
        ]);
        let mut s = q.samples[0].clone();
        s.activity = None;
        q.samples.push(s.clone());
        s.available_mib = Some(8192);
        q.samples.push(s.clone());
        assert_eq!(review(&q).unwrap().checks, [Status::Met, Status::Unknown, Status::Missed]);
        q.limits.insert(Metric::Heavy, 0.);
        assert_eq!(review(&q).unwrap().checks[0], Status::Missed);
        q.limits.clear();
        q.samples[0].battery = Some(true);
        q.samples[1].plan = Some(PowerPlan::PowerSaver);
        q.samples[2].low_power = Some(true);
        q.limits = BTreeMap::from([(Metric::Battery, 0.), (Metric::Saver, 0.)]);
        assert_eq!(review(&q).unwrap().checks, [Status::Missed; 3]);
    }

    #[test]
    fn range_uses_known_values_while_delta_requires_the_pinned_pair() {
        let mut q = query();
        let mut s = q.samples[0].clone();
        s.available_mib = None;
        q.samples.push(s.clone());
        s.available_mib = Some(9216);
        q.samples.push(s);
        let report = review(&q).unwrap();
        let ram = &report.series[0];
        assert_eq!((ram.low, ram.high, ram.delta), (Some(9.), Some(12.), Some(-3.)));
        q.reference = 1;
        assert_eq!(review(&q).unwrap().series[0].delta, None);
    }

    #[test]
    fn support_text_contains_only_measurements_and_closed_enums() {
        let mut q = query();
        q.limits.insert(Metric::Vram, 8.);
        let report = review(&q).unwrap().redacted;
        assert!(!report.contains("private") && !report.contains("555001") && !report.contains("/home/"));
        let json: serde_json::Value = serde_json::from_str(&report).unwrap();
        assert_eq!(json["samples"][0]["activity"]["high_impact"], 1);
        assert_eq!(json["samples"][0]["adapters"][0]["free_mib"], 6144);
        assert_eq!(json["checks"][0], "missed");
        assert_eq!(json["reference"], 1);
    }

    #[test]
    fn absent_gpus_inconsistent_series_and_invalid_targets_are_handled() {
        let mut q = query();
        q.samples[0].adapters.clear();
        assert!(review(&q).is_err());
        q.card = None;
        assert_eq!(review(&q).unwrap().checks, [Status::Unset]);
        q.samples.push(query().samples.remove(0));
        assert!(review(&q).is_err());
        for limit in [-0.5, 101., f64::INFINITY, f64::NAN] {
            let mut q = query();
            q.limits.insert(Metric::Load, limit);
            assert!(review(&q).is_err());
        }
        let mut q = query();
        q.reference = 1;
        assert!(review(&q).is_err());
        q.samples = vec![q.samples[0].clone(); MAX_READINGS + 1];
        assert!(review(&q).is_err());
        q.samples.clear();
        assert!(review(&q).is_err());
    }
}

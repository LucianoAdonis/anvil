//! GPU sampling during a run: VRAM, utilization, temperature and power once a second through
//! `nvidia-smi`, summarized into a timeline stored with the result.
//!
//! Shared-memory spill: when VRAM is nearly full, Windows can move model data into shared system
//! memory and decoding slows down several times without any error. The result is flagged when any
//! sample reaches [`SPILL_FRACTION`] of the card.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// VRAM use at or above this share of the card counts as "near full".
pub const SPILL_FRACTION: f64 = 0.95;

pub const QUERY: &str = "--query-gpu=memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct GpuSample {
    /// Seconds since sampling started.
    pub t_s: f64,
    pub vram_used_mb: u64,
    pub vram_total_mb: u64,
    pub utilization_pct: Option<u32>,
    pub temperature_c: Option<u32>,
    pub power_w: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct GpuTimeline {
    /// One sampled GPU, including any other workloads. Recomputed for older results on read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power: Option<GpuPower>,
    pub interval_s: f64,
    pub samples: Vec<GpuSample>,
    pub vram_total_mb: u64,
    pub vram_peak_mb: u64,
    /// Peak use as a share of the card (0..1).
    pub vram_peak_fraction: f64,
    pub utilization_mean_pct: Option<f64>,
    pub temperature_max_c: Option<u32>,
    pub power_max_w: Option<f64>,
    /// VRAM was near full: shared-memory spill likely.
    pub spill_risk: bool,
    pub notes: Vec<String>,
}

/// Only the time covered by consecutive readings contributes to this estimate.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GpuPower {
    pub mean_w: f64,
    pub energy_wh: f64,
    pub seconds: f64,
    pub partial: bool,
}

fn watts(w: &f64) -> bool {
    w.is_finite() && *w >= 0.
}

impl GpuTimeline {
    /// Trapezoidal integration. Skip outages longer than two sampling periods and
    /// never extrapolate to the start or end of a run. One reading gives a peak only.
    pub fn refresh_power(&mut self) {
        if self.samples.is_empty() {
            self.power = None;
            return;
        }
        self.power_max_w = self.samples.iter().filter_map(|s| s.power_w).filter(watts).reduce(f64::max);
        let mut seconds = 0.;
        let mut joules = 0.;
        let mut partial = false;
        for pair in self.samples.windows(2) {
            let (a, b) = (&pair[0], &pair[1]);
            let dt = b.t_s - a.t_s;
            let Some((wa, wb)) = a.power_w.filter(watts).zip(b.power_w.filter(watts)) else {
                partial = true;
                continue;
            };
            if !dt.is_finite() || dt <= 0. || a.t_s < 0. || !self.interval_s.is_finite() || dt > 2. * self.interval_s {
                partial = true;
                continue;
            }
            joules += (wa + wb) * 0.5 * dt;
            seconds += dt;
        }
        self.power = (seconds > 0. && joules.is_finite() && seconds.is_finite()).then(|| GpuPower {
            mean_w: joules / seconds, energy_wh: joules / 3600., seconds, partial,
        });
    }
}

fn field<T: std::str::FromStr>(s: Option<&str>) -> Option<T> {
    let v = s?.trim();
    if v.is_empty() || v.contains("N/A") {
        return None;
    }
    v.parse().ok()
}

/// Parse one `nvidia-smi --query-gpu=memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw
/// --format=csv,noheader,nounits` reading. With several GPUs, the one with the most VRAM is kept
/// (that is the one a model is loaded on). Lines without both memory figures are skipped.
pub fn parse_sample(csv: &str, t_s: f64) -> Option<GpuSample> {
    csv.lines()
        .filter_map(|line| {
            let f: Vec<&str> = line.split(',').collect();
            let used = field::<f64>(f.first().copied())? as u64;
            let total = field::<f64>(f.get(1).copied())? as u64;
            Some(GpuSample {
                t_s,
                vram_used_mb: used,
                vram_total_mb: total,
                utilization_pct: field::<f64>(f.get(2).copied()).map(|x| x as u32),
                temperature_c: field::<f64>(f.get(3).copied()).map(|x| x as u32),
                power_w: field(f.get(4).copied()).filter(watts),
            })
        })
        .max_by_key(|s| s.vram_total_mb)
}

/// Summarize samples. An empty list gives an empty timeline with no flags.
pub fn summarize(samples: Vec<GpuSample>, interval_s: f64) -> GpuTimeline {
    let mut t = GpuTimeline { interval_s, ..Default::default() };
    if samples.is_empty() {
        t.samples = samples;
        return t;
    }
    t.vram_total_mb = samples.iter().map(|s| s.vram_total_mb).max().unwrap_or(0);
    t.vram_peak_mb = samples.iter().map(|s| s.vram_used_mb).max().unwrap_or(0);
    t.vram_peak_fraction = if t.vram_total_mb > 0 { t.vram_peak_mb as f64 / t.vram_total_mb as f64 } else { 0.0 };
    let utils: Vec<f64> = samples.iter().filter_map(|s| s.utilization_pct.map(f64::from)).collect();
    t.utilization_mean_pct = if utils.is_empty() { None } else { Some(utils.iter().sum::<f64>() / utils.len() as f64) };
    t.temperature_max_c = samples.iter().filter_map(|s| s.temperature_c).max();
    if t.vram_total_mb > 0 && t.vram_peak_fraction >= SPILL_FRACTION {
        t.spill_risk = true;
        t.notes.push(format!(
            "VRAM peaked at {:.0}% of {:.1} GiB: near full, so Windows may spill model data into shared system memory, which slows decoding sharply. Use a smaller context, quant or KV cache",
            t.vram_peak_fraction * 100.0,
            t.vram_total_mb as f64 / 1024.0
        ));
    }
    if t.temperature_max_c.is_some_and(|c| c >= 85) {
        t.notes.push(format!("GPU reached {} C: it may have throttled", t.temperature_max_c.unwrap()));
    }
    t.samples = samples;
    t.refresh_power();
    t
}

fn read_once() -> Option<String> {
    let mut cmd = std::process::Command::new("nvidia-smi");
    cmd.args([QUERY, "--format=csv,noheader,nounits"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    match cmd.output() {
        Ok(o) if o.status.success() => Some(String::from_utf8_lossy(&o.stdout).to_string()),
        _ => None,
    }
}

/// A background sampler thread. Stops by itself when `nvidia-smi` is missing or fails.
pub struct Sampler {
    stop: Arc<AtomicBool>,
    handle: std::thread::JoinHandle<Vec<GpuSample>>,
    interval_s: f64,
}

impl Sampler {
    pub fn start(interval: Duration, on_sample: Arc<dyn Fn(GpuSample) + Send + Sync>) -> Sampler {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let handle = std::thread::spawn(move || {
            let started = Instant::now();
            let mut out = Vec::new();
            let mut next = Duration::ZERO;
            while !flag.load(Ordering::Relaxed) {
                let Some(csv) = read_once() else { break };
                if let Some(s) = parse_sample(&csv, started.elapsed().as_secs_f64()) {
                    on_sample(s.clone());
                    out.push(s);
                } else {
                    break;
                }
                next += interval;
                while !flag.load(Ordering::Relaxed) && started.elapsed() < next {
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
            out
        });
        Sampler { stop, handle, interval_s: interval.as_secs_f64() }
    }

    pub fn finish(self) -> GpuTimeline {
        self.stop.store(true, Ordering::Relaxed);
        let samples = self.handle.join().unwrap_or_default();
        summarize(samples, self.interval_s)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_picks_the_biggest_card() {
        let csv = "1200, 6138, 3, 41, 12.5\n25132, 32607, 62, 58, 251.90\n";
        let s = parse_sample(csv, 1.5).unwrap();
        assert_eq!(s.vram_total_mb, 32607);
        assert_eq!(s.vram_used_mb, 25132);
        assert_eq!(s.utilization_pct, Some(62));
        assert_eq!(s.temperature_c, Some(58));
        assert_eq!(s.power_w, Some(251.9));
        assert_eq!(s.t_s, 1.5);
        let na = parse_sample("100, 8000, [N/A], [N/A], [N/A]", 0.0).unwrap();
        assert_eq!(na.utilization_pct, None);
        assert_eq!(na.power_w, None);
        assert!(parse_sample("", 0.0).is_none());
        assert!(parse_sample("garbage", 0.0).is_none());
    }

    fn sample(t: f64, used: u64, util: u32, temp: u32) -> GpuSample {
        GpuSample { t_s: t, vram_used_mb: used, vram_total_mb: 32607, utilization_pct: Some(util), temperature_c: Some(temp), power_w: Some(200.0 + t) }
    }

    #[test]
    fn power_integrates_adjacent_readings_over_real_time() {
        let watts = |t, w| GpuSample { t_s: t, power_w: Some(w), ..Default::default() };
        let t = summarize(vec![watts(0.1, 100.), watts(0.6, 200.), watts(2.1, 200.)], 1.);
        let p = t.power.unwrap();
        assert_eq!((p.seconds, p.mean_w, t.power_max_w), (2., 187.5, Some(200.)));
        assert!((p.energy_wh - 375. / 3600.).abs() < 1e-10);
        assert!(!p.partial);
    }

    #[test]
    fn power_never_fills_in_missing_time_or_samples() {
        let at = |t_s, power_w| GpuSample { t_s, power_w, ..Default::default() };
        let t = summarize(vec![at(0., Some(10.)), at(1., None), at(2., Some(90.)), at(8., Some(100.)), at(9., Some(120.))], 1.);
        let p = t.power.unwrap();
        assert_eq!((p.seconds, p.mean_w, p.partial), (1., 110., true));
        let single = summarize(vec![at(0., Some(120.))], 1.);
        assert_eq!((single.power, single.power_max_w), (None, Some(120.)));
        for invalid in [None, Some(-5.), Some(f64::NAN), Some(f64::INFINITY)] {
            assert!(summarize(vec![at(0., invalid), at(1., Some(12.))], 1.).power.is_none());
        }
        for t in [0., -1., f64::NAN] {
            assert!(summarize(vec![at(0., Some(20.)), at(t, Some(30.))], 1.).power.is_none());
        }
        assert!(parse_sample("100, 8000, 20, 30, NaN", 0.).unwrap().power_w.is_none());
    }

    #[test]
    fn summary_without_spill() {
        let t = summarize(vec![sample(0.0, 25000, 10, 50), sample(1.0, 25100, 90, 60)], 1.0);
        assert_eq!(t.vram_peak_mb, 25100);
        assert!(!t.spill_risk);
        assert_eq!(t.utilization_mean_pct, Some(50.0));
        assert_eq!(t.temperature_max_c, Some(60));
        assert_eq!(t.power_max_w, Some(201.0));
        assert!(t.notes.is_empty());
        assert_eq!(t.samples.len(), 2);
    }

    #[test]
    fn near_full_vram_flags_spill() {
        let t = summarize(vec![sample(0.0, 31500, 95, 70)], 1.0);
        assert!(t.spill_risk);
        assert!(t.notes[0].contains("shared system memory"));
        let hot = summarize(vec![sample(0.0, 1000, 95, 88)], 1.0);
        assert!(!hot.spill_risk);
        assert!(hot.notes[0].contains("88 C"));
        assert_eq!(summarize(vec![], 1.0), GpuTimeline { interval_s: 1.0, ..Default::default() });
    }
}

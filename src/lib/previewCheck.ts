// Browser preview and fixture-only UI tests. Desktop readings and evaluations
// always come from anvil_core::hardware::check.
import type { CheckMetric, CheckStatus, HardwareReading, HardwareReview, ResourceReport, ResourceSample, ResourceSeries } from "./api";
import * as f from "../test/fixtures";

export type PreviewCheck = { action: "read"; programs: boolean } | { action: "review"; query: HardwareReview };

function read(programs: boolean, mac: boolean): HardwareReading {
  const hw = mac ? f.hardwareMac : f.hardware;
  const power = (mac ? f.hardwareAdviceMac : f.hardwareAdvice).details.power;
  const findings = programs ? f.preflight.findings : [];
  return {
    cards: hw.gpus.map((g) => g.name),
    findings,
    snapshot: {
      ram_mib: Math.floor(hw.ram_total_bytes / 2 ** 20), available_mib: Math.floor(hw.ram_available_bytes / 2 ** 20),
      adapters: hw.gpus.map((g) => ({
        vendor: g.vendor, shared: !!g.unified || g.vendor === "apple", total_mib: g.vram_total_mb || null,
        free_mib: g.unified || g.vendor === "apple" || g.vram_used_mb == null ? null : g.vram_total_mb - g.vram_used_mb,
        load_pct: g.utilization_pct, temperature_c: g.temperature_c,
      })),
      battery: power.on_battery, plan: power.plan, low_power: power.low_power_mode,
      activity: programs ? { cpu_cores: f.preflight.total_cpu_pct / 100, flagged: findings.length, high_impact: findings.filter((p) => p.impact === "high").length } : null,
    },
  };
}

const units = { ram: "GiB available", vram: "GiB free", load: "%", temperature: "C", cpu: "cores", heavy: "high impact count", battery: "on battery", saver: "energy saving" };
function value(s: ResourceSample, card: number | null, metric: CheckMetric) {
  const gpu = card == null ? null : s.adapters[card];
  switch (metric) {
    case "ram": return s.available_mib == null ? null : s.available_mib / 1024;
    case "vram": return gpu?.free_mib == null ? null : gpu.free_mib / 1024;
    case "load": return gpu?.load_pct ?? null;
    case "temperature": return gpu?.temperature_c ?? null;
    case "cpu": return s.activity?.cpu_cores ?? null;
    case "heavy": return s.activity?.high_impact ?? null;
    case "battery": return s.battery == null ? null : Number(s.battery);
    case "saver": return s.plan === "power_saver" || s.low_power ? 1 :
      s.low_power === false || (s.plan && s.plan !== "other") ? 0 : null;
  }
}

// Rebuild the same closed fields as Rust's Snapshot. Never spread unknown UI
// properties such as card labels or timestamps into a copyable preview.
function snapshot(s: ResourceSample): ResourceSample {
  const { ram_mib, available_mib, battery, plan, low_power } = s;
  if (plan && !["power_saver", "balanced", "high_performance", "ultimate", "other"].includes(plan)) throw new Error("Invalid power plan");
  const adapters = s.adapters.map(({ vendor, shared, total_mib, free_mib, load_pct, temperature_c }) => {
    if (!["nvidia", "amd", "intel", "apple", "none"].includes(vendor)) throw new Error("Invalid adapter");
    return { vendor, shared, total_mib, free_mib, load_pct, temperature_c };
  });
  const activity = s.activity ? { cpu_cores: s.activity.cpu_cores, flagged: s.activity.flagged, high_impact: s.activity.high_impact } : null;
  const numeric = [ram_mib, available_mib, ...adapters.flatMap((a) => [a.total_mib, a.free_mib, a.load_pct, a.temperature_c]),
    ...(activity ? Object.values(activity) : [])];
  if (numeric.some((v) => v != null && !Number.isFinite(v)) ||
    [battery, low_power, ...adapters.map((a) => a.shared)].some((v) => v != null && typeof v !== "boolean")) throw new Error("Invalid reading");
  return { ram_mib, available_mib, adapters, plan, battery, low_power, activity };
}

function validate(q: HardwareReview) {
  const same = (s: ResourceSample) => JSON.stringify([s.ram_mib, s.adapters.map((a) => [a.vendor, a.total_mib, a.shared])]);
  const invalid = Object.entries(q.limits).some(([key, n]) =>
    !Object.keys(units).includes(key) || !Number.isFinite(n) || n < 0 || (key === "load" && n > 100) ||
    (["heavy", "battery", "saver"].includes(key) && n !== 0));
  if (!q.samples.length || q.samples.length > 12 || invalid || !Number.isInteger(q.reference) || !q.samples[q.reference]
    || (q.card != null && (!Number.isInteger(q.card) || !q.samples[0].adapters[q.card]))
    || q.samples.some((s) => same(s) !== same(q.samples[0]))) throw new Error("Incompatible checks");
}

function review(q: HardwareReview): ResourceReport {
  validate(q);
  const series = (Object.keys(units) as CheckMetric[]).map((metric): ResourceSeries => {
    const values = q.samples.map((s) => value(s, q.card, metric));
    const limit = q.limits[metric];
    const checks = values.map((v): CheckStatus => {
      if (limit == null) return "unset";
      if (v == null) return "unknown";
      return (["ram", "vram"].includes(metric) ? v >= limit : v <= limit) ? "met" : "missed";
    });
    const known = values.filter((v) => v != null);
    const last = values[values.length - 1];
    const ref = values[q.reference];
    return {
      metric, values, checks,
      low: known.length ? Math.min(...known) : null, high: known.length ? Math.max(...known) : null,
      delta: last == null || ref == null ? null : last - ref,
    };
  });
  const checks = q.samples.map((_, i): CheckStatus => {
    const states = series.map((line) => line.checks[i]);
    return states.includes("missed") ? "missed" : states.includes("unknown") ? "unknown" : states.includes("met") ? "met" : "unset";
  });
  const redacted = JSON.stringify({
    format: "anvil-hardware-check/1", reference: q.reference + 1, adapter: q.card == null ? null : q.card + 1,
    limits: q.limits, units, samples: q.samples.map(snapshot), checks,
  }, null, 2);
  return { series, checks, redacted };
}

export function previewCheck(req: PreviewCheck, mac = false): HardwareReading | ResourceReport {
  return req.action === "read" ? read(req.programs, mac) : review(req.query);
}

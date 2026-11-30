// Pure helpers for the benchmark views: thinking labels, comparison guards, chart data.
import type { BenchProgress, BenchProgressExtra, BenchResult } from "../../lib/api";

/** The thinking state to compare by: observed when known, otherwise requested. */
export function effectiveThinking(r: BenchResult): string {
  const o = r.thinking_observed;
  return o && o.state !== "unknown" ? o.state : r.thinking || "default";
}

/** Requested off, observed on: the engine forced thinking. Older files lack the flag. */
export function isForced(r: BenchResult): boolean {
  if (r.thinking_forced) return true;
  const o = r.thinking_observed;
  return r.thinking === "off" && !!o && (o.state === "on" || o.state === "mixed");
}

/** "off", "on (9/9)", "mixed (2/9)" or "not recorded" for results from before detection. */
export function observedLabel(r: BenchResult): string {
  const o = r.thinking_observed;
  if (!o || o.state === "unknown") return "not recorded";
  if (o.state === "off") return "off";
  return `${o.state} (${o.thinking_requests}/${o.requests})`;
}

/** The same rules as the Rust side, for disabling the button before asking it. */
export function compareGuard(a: BenchResult, b: BenchResult): string[] {
  const reasons: string[] = [];
  if ((a.thinking || "default") !== (b.thinking || "default")) {
    reasons.push(`Thinking differs (requested ${a.thinking} vs ${b.thinking}): not an engine comparison.`);
  }
  if (effectiveThinking(a) !== effectiveThinking(b)) {
    reasons.push(`Thinking differs (observed ${observedLabel(a)} vs ${observedLabel(b)}): not an engine comparison.`);
  }
  if ((a.run_type ?? "suite") !== (b.run_type ?? "suite")) {
    reasons.push(`Different run types (${a.run_type ?? "suite"} vs ${b.run_type ?? "suite"}).`);
  }
  return reasons;
}

export interface Point {
  x: number;
  y: number;
}

/** Total throughput against concurrency from `parallel-N` (or `agents-N`) scenarios. */
export function sweepPoints(r: BenchResult): Point[] {
  return r.scenarios
    .filter((s) => /^(parallel|agents)-\d+$/.test(s.id))
    .map((s) => ({ x: s.concurrency, y: s.aggregate_tps }))
    .sort((p, q) => p.x - q.x);
}

/** Gain over the lowest level, e.g. 1.69 for "1.69 times one request". */
export function gains(points: Point[]): number[] {
  const base = points[0]?.y ?? 0;
  return points.map((p) => (base > 0 ? p.y / base : 0));
}

export function median(xs: number[]): number | null {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export interface PairRow {
  scenario: string;
  offDecode: number;
  onDecode: number;
  offSeconds: number | null;
  onSeconds: number | null;
  offTokens: number | null;
  onTokens: number | null;
  /** How many times longer a request took with thinking on. */
  slowdown: number | null;
}

/** Line up the two halves of a thinking pair scenario by scenario. */
export function pairRows(off: BenchResult, on: BenchResult): PairRow[] {
  return off.scenarios.flatMap((a) => {
    const b = on.scenarios.find((s) => s.id === a.id);
    if (!b) return [];
    const offSeconds = median(a.requests.map((r) => r.e2e_s));
    const onSeconds = median(b.requests.map((r) => r.e2e_s));
    return [{
      scenario: a.id,
      offDecode: a.decode_tps.median,
      onDecode: b.decode_tps.median,
      offSeconds,
      onSeconds,
      offTokens: median(a.requests.map((r) => r.output_tokens)),
      onTokens: median(b.requests.map((r) => r.output_tokens)),
      slowdown: offSeconds && onSeconds ? onSeconds / offSeconds : null,
    }];
  });
}

/** The other half of a thinking pair, ordered (off, on). */
export function findPair(results: BenchResult[], r: BenchResult): [BenchResult, BenchResult] | null {
  if (!r.group) return null;
  const mates = results.filter((x) => x.group === r.group);
  const off = mates.find((x) => x.thinking === "off");
  const on = mates.find((x) => x.thinking === "on");
  return off && on ? [off, on] : null;
}

/** Scale points into an SVG box (y grows downward). Zero-based axes. */
export function scale(points: Point[], width: number, height: number, xMax: number, yMax: number, pad = 0): Point[] {
  const xs = xMax > 0 ? xMax : 1;
  const ys = yMax > 0 ? yMax : 1;
  return points.map((p) => ({ x: pad + (p.x / xs) * (width - 2 * pad), y: height - pad - (p.y / ys) * (height - 2 * pad) }));
}

/** Round up to a readable axis maximum (1, 2, 2.5 or 5 times a power of ten). */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** One log line for a progress event, or null when it is not worth a line (GPU readings). */
export function progressLine(p: BenchProgress | BenchProgressExtra): string | null {
  switch (p.type) {
    case "warmup":
      return "warm-up";
    case "scenario":
      return `[${p.index + 1}/${p.total}] ${p.id}`;
    case "request":
      if (p.error) return `${p.done}/${p.total}: error: ${p.error}`;
      if (p.metrics) return `${p.done}/${p.total}: ttft ${p.metrics.ttft_s.toFixed(2)} s, decode ${p.metrics.decode_tps.toFixed(1)} tok/s`;
      return null;
    case "phase":
      return `== ${p.label} (${p.index + 1}/${p.total})`;
    case "quality":
      return `${p.done}/${p.total} ${p.id}: ${p.error ? `error: ${p.error}` : p.passed ? "pass" : "fail"}`;
    case "agent_turn":
      return `${p.agents} agents: agent ${p.agent + 1} turn ${p.turn}/${p.turns} ${p.error ? `error: ${p.error}` : `${p.latency_s.toFixed(2)} s`}`;
    case "probe":
      return `probe ${p.step}: ${p.detail}`;
    case "finished":
      return "finished";
    default:
      return null;
  }
}

/** Progress as a fraction (0..1) when the event says how far along it is. */
export function progressFraction(p: BenchProgress | BenchProgressExtra): number | null {
  switch (p.type) {
    case "request":
    case "quality":
      return p.total > 0 ? p.done / p.total : null;
    case "agent_turn":
      return p.turns > 0 ? p.turn / p.turns : null;
    case "finished":
      return 1;
    default:
      return null;
  }
}

export function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

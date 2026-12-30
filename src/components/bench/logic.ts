// Pure helpers for the benchmark views: thinking labels, comparison guards, chart data.
import type { BenchProgress, BenchProgressExtra, BenchResult, ResultSetting, ScenarioResult, SettingProvenance, Stats } from "../../lib/api";
import { RESULT_SETTINGS } from "../../lib/api";
import { msg, t } from "../../lib/i18n";

/** A quick UI hint. Rust validates every recorded control before offering live targets. */
export function repeatUnavailable(r: BenchResult) {
  if (r.source === "llmbench" || r.run_type === "imported") return t("Imported tests use a different workload. Start a local benchmark for a repeatable baseline.");
  if (!/^loopback(?::\d+)?$/.test(r.endpoint)) return t("Repeat is available for local results. Set up hosted and network runs manually.");
  return null;
}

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
  if (!o || o.state === "unknown") return t("not recorded");
  if (o.state === "off") return "off";
  return `${o.state} (${o.thinking_requests}/${o.requests})`;
}

/** The same rules as the Rust side, for disabling the button before asking it. */
export function compareGuard(a: BenchResult, b: BenchResult): string[] {
  const reasons: string[] = [];
  if ((a.thinking || "default") !== (b.thinking || "default")) {
    reasons.push(t("Thinking differs (requested {thinking} vs {thinking2}): not an engine comparison.", { thinking: a.thinking, thinking2: b.thinking }));
  }
  if (effectiveThinking(a) !== effectiveThinking(b)) {
    reasons.push(t("Thinking differs (observed {a} vs {b}): not an engine comparison.", { a: observedLabel(a), b: observedLabel(b) }));
  }
  if ((a.run_type ?? "suite") !== (b.run_type ?? "suite")) {
    reasons.push(t("Different run types ({run_type} vs {run_type2}).", { run_type: a.run_type ?? t("suite"), run_type2: b.run_type ?? t("suite") }));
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
      if (p.metrics) return t("{done}/{total}: ttft {ttft_s} s, decode {decode_tps} tok/s", { done: p.done, total: p.total, ttft_s: p.metrics.ttft_s.toFixed(2), decode_tps: p.metrics.decode_tps.toFixed(1) });
      return null;
    case "phase":
      return `== ${p.label} (${p.index + 1}/${p.total})`;
    case "quality":
      return `${p.done}/${p.total} ${p.id}: ${p.error ? `error: ${p.error}` : p.passed ? "pass" : "fail"}`;
    case "tool_check":
      return p.mode === "loadout" ? t("{done}/{total} {id} (loadout): {value}", { done: p.done, total: p.total, id: p.id, value: p.error ? t("error: {error}", { error: p.error }) : p.passed ? t("pass") : t("fail") }) : t("{done}/{total} {id} (all tools): {value}", { done: p.done, total: p.total, id: p.id, value: p.error ? t("error: {error}", { error: p.error }) : p.passed ? t("pass") : t("fail") });
    case "code_check":
      return p.solved ? p.problem ? t("{done}/{total} {title}: solved in {seconds} s ({problem})", { done: p.done, total: p.total, title: p.title, seconds: p.seconds.toFixed(0), problem: p.problem }) : t("{done}/{total} {title}: solved in {seconds} s", { done: p.done, total: p.total, title: p.title, seconds: p.seconds.toFixed(0) }) : p.problem ? t("{done}/{total} {title}: not solved in {seconds} s ({problem})", { done: p.done, total: p.total, title: p.title, seconds: p.seconds.toFixed(0), problem: p.problem }) : t("{done}/{total} {title}: not solved in {seconds} s", { done: p.done, total: p.total, title: p.title, seconds: p.seconds.toFixed(0) });
    case "agent_turn":
      return p.error ? t("{agents} agents: agent {agent} turn {turn}/{turns} error: {error}", { agents: p.agents, agent: p.agent + 1, turn: p.turn, turns: p.turns, error: p.error }) : t("{agents} agents: agent {agent} turn {turn}/{turns} {latency_s} s", { agents: p.agents, agent: p.agent + 1, turn: p.turn, turns: p.turns, latency_s: p.latency_s.toFixed(2) });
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
    case "tool_check":
    case "code_check":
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

// Benchmark honesty: spreads, output lengths, where each setting came from, marks.

/** "212.3 ± 4.1": the median and the standard deviation across runs; the median alone for one run. */
export function spread(st: Stats | undefined | null, digits = 1): string {
  if (!st || st.n === 0 || !Number.isFinite(st.median)) return "n/a";
  return st.n >= 2 ? `${st.median.toFixed(digits)} ± ${st.stdev.toFixed(digits)}` : st.median.toFixed(digits);
}

/** "mean 211.9, range 205.0 to 216.2, 5 runs" for a tooltip. */
export function spreadTitle(st: Stats | undefined | null, digits = 1): string | undefined {
  if (!st || st.n === 0) return undefined;
  const runs = st.n === 1 ? t("{n} run", { n: st.n }) : t("{n} runs", { n: st.n });
  if (st.n === 1) return runs;
  return t("mean {mean}, range {min} to {max}, {runs}", { mean: st.mean.toFixed(digits), min: st.min.toFixed(digits), max: st.max.toFixed(digits), runs });
}

/** Output tokens per request: "256 of 256" (median of the target), "up to 256" when not recorded. */
export function outputText(s: ScenarioResult): string {
  const o = s.output_tokens;
  if (!o || o.n === 0) return t("up to {max_tokens}", { max_tokens: s.max_tokens });
  return `${Math.round(o.median)} of ${s.max_tokens}`;
}

/** Prompt tokens as the server counted them, or the nominal size when not recorded. */
export function promptText(s: ScenarioResult): { text: string; title: string } {
  const p = s.prompt_tokens;
  const sized = s.prompt_sizing === "tokenize" ? t("sized with the server's tokenizer") : s.prompt_sizing === "estimate" ? t("sized by estimate, about 4 characters per token") : "";
  if (!p || p.n === 0 || p.median <= 0) {
    return { text: `${s.prompt_tokens_target}`, title: sized ? t("Nominal size, not counted; {sized}", { sized }) : t("Nominal size, not counted") };
  }
  const estimated = s.requests.some((r) => r.token_source === "estimate");
  return {
    text: `${Math.round(p.median)}`,
    title: estimated ? sized ? t("Estimated from characters (the server reported no counts); nominal {value}, {sized}", { value: s.prompt_tokens_target, sized }) : t("Estimated from characters (the server reported no counts); nominal {value}", { value: s.prompt_tokens_target }) : sized ? t("Counted by the server; nominal {value}, {sized}", { value: s.prompt_tokens_target, sized }) : t("Counted by the server; nominal {value}", { value: s.prompt_tokens_target }),
  };
}

/** Requests that succeeded (the stored list, or the count behind the stats when it was trimmed). */
export function requestCount(s: ScenarioResult): number {
  return s.requests.length || s.output_tokens?.n || s.decode_tps.n || 0;
}

/** Fixed-length scenarios whose requests stopped under 80% of the target. */
export function endedEarly(r: BenchResult): ScenarioResult[] {
  return r.scenarios.filter((s) => (s.ended_early ?? 0) > 0);
}

const SETTING_LABELS: Record<ResultSetting, string> = {
  model: msg("Model"),
  quant: msg("Quant"),
  context: msg("Context"),
  slots: msg("Slots"),
  kv_type: msg("KV cache"),
  flash_attention: msg("Flash attention"),
  thinking: msg("Thinking"),
};

export function settingLabel(k: string): string {
  return t(SETTING_LABELS[k as ResultSetting] ?? k);
}

/** The setting's name inside a sentence: "slots", "KV cache", "flash attention". */
export function settingName(k: string): string {
  return k === "kv_type" ? t("KV cache") : settingLabel(k).toLowerCase();
}

export interface SettingRow {
  setting: ResultSetting;
  label: string;
  value: string;
  provenance: SettingProvenance;
  /** "engine (llamacpp-props)", "seen in the responses", "profile, assumed, not verified", "not reported". */
  source: string;
  /** The engine reported something else than the profile. */
  differs: boolean;
}

const onOff = (b: boolean | null | undefined) => (b == null ? null : b ? "on" : "off");
const str = (v: string | number | null | undefined) => (v == null || v === "" ? null : String(v));

/** One row per setting with its source, like the Markdown report. Empty for results recorded
 *  before sources existed (see `legacySettings`). */
export function settingRows(r: BenchResult): SettingRow[] {
  const e = r.engine_state;
  if (!e?.provenance || Object.keys(e.provenance).length === 0) return [];
  const a = e.assumed ?? {};
  const observed = r.thinking_observed && r.thinking_observed.state !== "unknown" ? r.thinking_observed.state : null;
  const differs = new Set((r.settings_mismatch ?? []).map((m) => m.setting));
  return RESULT_SETTINGS.map((k) => {
    const p: SettingProvenance = e.provenance?.[k] ?? "unknown";
    const [engine, assumed] = ((): [string | null, string | null] => {
      switch (k) {
        case "model": return [str(e.model), str(a.model)];
        case "quant": return [str(e.quant), str(a.quant)];
        case "context": return [str(e.context), a.context == null ? null : t("{context} per slot", { context: a.context })];
        case "slots": return [str(e.parallel), str(a.parallel)];
        case "kv_type": return [str(e.kv_type), str(a.kv_type)];
        case "flash_attention": return [onOff(e.flash_attention), onOff(a.flash_attention)];
        default: return [observed, str(a.thinking)];
      }
    })();
    const value = p === "engine" ? engine ?? "" : p === "profile" ? assumed ?? "" : "unknown";
    const source = p === "engine" ? (k === "thinking" ? t("seen in the responses") : t("engine ({source})", { source: e.source })) : p === "profile" ? t("profile, assumed, not verified") : t("not reported");
    return { setting: k, label: t(SETTING_LABELS[k]), value, provenance: p, source, differs: differs.has(k) };
  });
}

/** What a result from before 0.5.1 recorded as loaded, without a source per value. */
export function legacySettings(r: BenchResult): string | null {
  const e = r.engine_state;
  if (!e || (e.provenance && Object.keys(e.provenance).length > 0)) return null;
  const parts = [e.quant && `quant ${e.quant}`, e.context != null && `context ${e.context}`, e.kv_type && `KV ${e.kv_type}`, e.parallel != null && `${e.parallel} slots`].filter(Boolean);
  return parts.length ? t("{parts} (from {source}; the source of each value was not recorded)", { parts: parts.join(", "), source: e.source }) : null;
}

export interface ResultMark {
  label: string;
  title: string;
  tone: "warn" | "neutral";
}

/** Marks for a results row: settings the engine contradicted, scenarios that ended early. */
export function resultMarks(r: BenchResult): ResultMark[] {
  const marks: ResultMark[] = [];
  if (r.settings_not_verified) {
    const what = (r.settings_mismatch ?? []).map((m) => t("{setting}: profile {profile}, engine {engine}", { setting: settingName(m.setting), profile: m.profile, engine: m.engine }));
    marks.push({ label: t("settings not verified"), title: what.length ? t("The engine does not run what the profile says: {what}", { what: what.join("; ") }) : t("The engine does not run what the profile says"), tone: "warn" });
  }
  const early = endedEarly(r);
  if (early.length) {
    marks.push({
      label: t("ended early"),
      title: t("{early}. Not compared as a full-length run.", { early: early.map((s) => t("{id}: {ended_early} of {total} requests stopped under 80% of {max_tokens} tokens", { id: s.id, ended_early: s.ended_early ?? 0, total: requestCount(s), max_tokens: s.max_tokens })).join("; ") }),
      tone: "neutral",
    });
  }
  return marks;
}

/** A tool check verdict in words. */
export const TOOL_VERDICT: Record<string, string> = {
  works: msg("Works with tools"),
  works_with_loadout: msg("Works with tools when only the needed ones are sent"),
  not_usable: msg("Not reliable with tools"),
};

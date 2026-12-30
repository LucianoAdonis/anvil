// Speed simulator: expected decode and prefill speed for a model on a machine and an engine,
// from data/simulator.json. Measured cells (with sources) win over estimates; estimates are
// always marked and shown as ranges. Method, error bars and sources: docs/SIMULATOR.md.
//
// The decode estimate is a port of the research script (scripts/simulator-data.py documents the
// inputs); src/lib/simulator.test.ts reproduces a sample of its published table.
import { defaultGpuLimitGb, raisedGpuLimitGb } from "./macGpu";
import raw from "../../data/simulator.json";
import { quantOf } from "./format";
import type { BenchResult, EngineKind, HardwareInfo } from "./api";
import { t } from "./i18n";

export type MachineKind = "apple" | "gpu" | "multi_gpu" | "cpu" | "apu";
export type Platform = "mac" | "pc" | "cpu" | "shared";
export type Budget = "entry" | "mid" | "high" | "workstation";
export type Tone = "ok" | "warn" | "bad";

export interface SimMachine {
  id: string;
  name: string;
  chip?: string;
  gpu_cores?: number;
  kind: MachineKind;
  platform: Platform;
  vendor: "apple" | "nvidia" | "amd" | "cpu";
  budget: Budget;
  /** VRAM (discrete GPUs), the GPU's share (apu) or total unified memory (apple), in GB. */
  mem_gb: number;
  ram_gb: number;
  bw_gbs: number;
  /** llama-bench tg128 on Llama 2 7B Q4_0 (Apple M1 to M4 include the build factor). */
  anchor_tg: number;
  /** llama-bench pp512 on Llama 2 7B Q4_0. */
  anchor_pp: number;
  anchor_basis: string;
  anchor_src: string;
  note: string;
}

export interface SimModel {
  id: string;
  name: string;
  examples: string;
  quant: string;
  quants: string[];
  /** File size at the default quant, GB. */
  gb: number;
  /** GB read per token at the default quant. */
  act: number;
  active_b: number;
  total_b: number;
  moe: boolean;
  moe_k: number;
  kv_gb: number;
  /** Model-specific prefill factor where llama.cpp measures far below the active-size estimate. */
  prefill_scale?: number;
  /**
   * GB of the default-quant file that is looked up a few rows per token rather than streamed
   * (Qwen4's n-gram embedding tables). On a discrete GPU it can stay in system RAM at no decode cost.
   */
  lookup_gb?: number;
}

export interface SimEngine {
  id: string;
  label: string;
  platforms: "all" | "apple" | "nvidia";
  dense: number;
  dense_range: [number, number];
  moe: number | null;
  moe_range: [number, number] | null;
  prefill_range: [number, number];
  basis: string;
  sources: string[];
}

export interface SimQuant {
  id: string;
  bpw: number;
  label: string;
  tone: Tone;
  kld: number | null;
  top_diff: number | null;
  mmlu: number | null;
  text: string;
}

export interface SimMeasured {
  machine: string;
  model: string;
  engine: string;
  decode: [number, number];
  prefill: number | null;
  grade: "A" | "B";
  source: string;
  test: string;
  note: string;
}

export interface FeelBand {
  min: number;
  label: string;
  text: string;
}

export interface SimData {
  schema: number;
  updated: string;
  label: string;
  method: {
    anchor_file_gb: number;
    anchor_active_b: number;
    alpha: number;
    apple_drift: number;
    cpu_offload_gbs: number;
    gpu_reserve_gb: number;
    estimate_range: [number, number];
    prefill_range: [number, number];
    moe_prefill_k: { apple: number; other: number };
    offload_decode_raised: number;
    summary: string;
  };
  machines: SimMachine[];
  models: SimModel[];
  engines: SimEngine[];
  quants: SimQuant[];
  quality: { baseline_mmlu: number; note: string; sources: { id: string; text: string; url: string }[]; rules: string[] };
  measured: SimMeasured[];
  feel: {
    bands: FeelBand[];
    reading_tps: [number, number];
    reading_note: string;
    replies: { tokens: number; label: string }[];
    prompts: { tokens: number; label: string }[];
  };
}

export const SIM = raw as unknown as SimData;

// ─── Fit and decode estimate (port of the research script) ───

/** fits: on the GPU. raised: only after raising the macOS GPU limit. offload: part in system RAM. */
export type FitStatus = "fits" | "raised" | "offload" | "cpu" | "no_fit";

export interface Sized {
  gb: number;
  act: number;
  /** Part of `gb` that is looked up, not streamed (see SimModel.lookup_gb). */
  lookup: number;
}

/** File size and GB read per token at `quant`, scaled by bits per weight from the default quant. */
export function sizeAt(model: SimModel, quant: string, data: SimData = SIM): Sized {
  const bpw = (id: string) => data.quants.find((q) => q.id === id)?.bpw;
  const from = bpw(model.quant);
  const to = bpw(quant);
  const s = from && to && model.quants.includes(quant) ? to / from : 1;
  return { gb: model.gb * s, act: model.act * s, lookup: (model.lookup_gb ?? 0) * s };
}

/** GPU memory (GB) the model may use: (default, after raising the macOS limit). */
export function gpuBudget(m: SimMachine, data: SimData = SIM): [number, number] {
  if (m.kind === "apple") {
    // Same rule as the Hardware page and anvil-core gpu_limit.rs (src/lib/macGpu.ts).
    return [defaultGpuLimitGb(m.mem_gb), raisedGpuLimitGb(m.mem_gb)];
  }
  if (m.kind === "cpu") return [0, 0];
  const b = m.mem_gb - data.method.gpu_reserve_gb;
  return [b, b];
}

export interface DecodeEstimate {
  /** tok/s, or null when it does not fit. */
  tps: number | null;
  status: FitStatus;
  /** Share of the weights read from system RAM (offload), 0 to 1. */
  cpuShare: number;
  /** Model file plus context cache, GB. */
  needGb: number;
}

/** llama.cpp decode speed for one request with a short prompt. */
export function estimateDecode(m: SimMachine, model: SimModel, quant: string = model.quant, data: SimData = SIM): DecodeEstimate {
  const { alpha, anchor_file_gb: A, cpu_offload_gbs, offload_decode_raised } = data.method;
  const { gb, act, lookup } = sizeAt(model, quant, data);
  const need = gb + model.kv_gb;
  const eff = act / model.moe_k ** (1 / alpha);
  const full = m.anchor_tg * (A / eff) ** alpha;
  const none = { tps: null, status: "no_fit" as const, cpuShare: 0, needGb: need };
  if (m.kind === "cpu") {
    if (need > m.ram_gb - 8) return none;
    return { tps: full, status: "cpu", cpuShare: 1, needGb: need };
  }
  const [budget, raised] = gpuBudget(m, data);
  if (need <= budget) return { tps: full, status: "fits", cpuShare: 0, needGb: need };
  if (m.kind === "apple") {
    if (need <= raised) return { tps: full * offload_decode_raised, status: "raised", cpuShare: 0, needGb: need };
    return none;
  }
  // Unified-memory PCs share RAM with the GPU, so there is no separate pool to offload to.
  const room = m.kind === "apu" ? 0 : m.ram_gb - 8;
  if (need > budget + room) return none;
  // Lookup tables go to system RAM first: they cost no decode speed there.
  if (lookup > 0 && room >= lookup && need - lookup <= budget) return { tps: full, status: "fits", cpuShare: 0, needGb: need };
  const streamed = lookup > 0 && room >= lookup ? lookup : 0;
  const fCpu = Math.min(1, (need - streamed - budget) / (gb - streamed));
  const bwGpu = m.anchor_tg * A;
  const item = ((1 - fCpu) * eff) / bwGpu + (fCpu * act) / cpu_offload_gbs;
  return { tps: 1 / item, status: "offload", cpuShare: fCpu, needGb: need };
}

/**
 * llama.cpp prefill speed (reading the prompt): compute-bound, so the pp512 anchor scaled by
 * active parameters. Mixture-of-experts models read slower than their active size suggests on
 * discrete GPUs (fitted on gpt-oss-20b). Offloaded dense layers slow it down. Rough: about ±35%.
 */
export function estimatePrefill(m: SimMachine, model: SimModel, est: DecodeEstimate, data: SimData = SIM): number | null {
  if (est.status === "no_fit") return null;
  const k = model.moe ? (m.kind === "apple" ? data.method.moe_prefill_k.apple : data.method.moe_prefill_k.other) : 1;
  const base = (m.anchor_pp * data.method.anchor_active_b) / model.active_b * k * (model.prefill_scale ?? 1);
  if (est.status === "offload" && !model.moe) return base * (1 - 0.5 * est.cpuShare);
  return base;
}

// ─── Engines and cells ───

export type ValueKind = "measured" | "reported" | "estimate" | "yours";

export interface SpeedValue {
  low: number;
  high: number;
  kind: ValueKind;
  source?: string;
  test?: string;
  note?: string;
}

export type CellState = "ok" | "no_fit" | "not_applicable" | "no_data";

export interface SimCell {
  engine: string;
  state: CellState;
  status: FitStatus;
  decode: SpeedValue | null;
  prefill: SpeedValue | null;
  cpuShare: number;
  /** Evidence attached only to a personal overlay. */
  runSetup?: string;
  /** Why the cell is empty or how the estimate was built. */
  note: string;
}

/** Whether an engine runs on this machine at all. */
export function engineApplies(e: SimEngine, m: SimMachine): boolean {
  if (e.platforms === "apple") return m.vendor === "apple";
  if (e.platforms === "nvidia") return m.vendor === "nvidia";
  return true;
}

export function measuredFor(machine: string, model: string, engine: string, data: SimData = SIM): SimMeasured | undefined {
  return data.measured.find((c) => c.machine === machine && c.model === model && c.engine === engine);
}

function fromMeasured(c: SimMeasured): SpeedValue {
  return { low: c.decode[0], high: c.decode[1], kind: c.grade === "A" ? "measured" : "reported", source: c.source, test: c.test, note: c.note };
}

/**
 * One table cell. Measured cells apply only at the model's default quant (where they were run).
 * Other engines without their own measurement scale llama.cpp's measured value when there is one,
 * the estimate otherwise.
 */
export function simCell(m: SimMachine, model: SimModel, quant: string, e: SimEngine, data: SimData = SIM, measuredId: string = m.id): SimCell {
  const est = estimateDecode(m, model, quant, data);
  const base = { engine: e.id, status: est.status, cpuShare: est.cpuShare };
  if (!engineApplies(e, m)) {
    const why = e.platforms === "apple" ? t("Apple Silicon only") : t("NVIDIA GPUs on Linux only");
    return { ...base, state: "not_applicable", decode: null, prefill: null, note: why };
  }
  const factor = model.moe ? e.moe : e.dense;
  const range = model.moe ? e.moe_range : e.dense_range;
  const atDefault = quant === model.quant;
  const own = atDefault ? measuredFor(measuredId, model.id, e.id, data) : undefined;
  // An engine without a factor (vLLM on MoE) still shows its own measurement.
  if (!own && (factor == null || range == null)) {
    return { ...base, state: "no_data", decode: null, prefill: null, note: t("No {label} data for mixture-of-experts models", { label: e.label }) };
  }
  const ref = atDefault && e.id !== "llamacpp" && range != null ? measuredFor(measuredId, model.id, "llamacpp", data) : undefined;
  if (est.tps == null && !own && !ref) {
    return { ...base, state: "no_fit", decode: null, prefill: null, note: t("Needs about {needGb} GB with an 8K context", { needGb: Math.round(est.needGb) }) };
  }
  const status: FitStatus = est.status === "no_fit" ? "fits" : est.status;
  const [elo, ehi] = data.method.estimate_range;
  let decode: SpeedValue;
  let note = "";
  if (own) {
    decode = fromMeasured(own);
  } else if (ref && range) {
    const mid = (ref.decode[0] + ref.decode[1]) / 2;
    decode = { low: mid * range[0], high: mid * range[1], kind: "estimate" };
    note = t("{label} factor applied to the measured llama.cpp speed", { label: e.label });
  } else {
    const v = est.tps as number;
    const [rlo, rhi] = range ?? [1, 1];
    decode = { low: v * elo * rlo, high: v * ehi * rhi, kind: "estimate" };
    note = e.id === "llamacpp" ? t("Estimated from this machine's scoreboard anchor") : t("llama.cpp estimate times the {label} factor", { label: e.label });
  }
  const refPrefill = ref?.prefill ?? null;
  let prefill: SpeedValue | null = null;
  if (own?.prefill != null) {
    prefill = { low: own.prefill, high: own.prefill, kind: own.grade === "A" ? "measured" : "reported", source: own.source, test: own.test };
  } else {
    const pp = refPrefill ?? estimatePrefill(m, model, est.tps == null ? { ...est, status: "fits" } : est, data);
    if (pp != null) {
      const [plo, phi] = refPrefill != null ? [1, 1] : data.method.prefill_range;
      prefill = { low: pp * plo * e.prefill_range[0], high: pp * phi * e.prefill_range[1], kind: "estimate" };
    }
  }
  return { ...base, status, state: "ok", decode, prefill, note };
}

// ─── This PC ───

export interface ThisPc {
  /** A copy of the closest dataset machine with this PC's memory, or null when unknown. */
  machine: SimMachine | null;
  /** The dataset row it is based on. */
  baseId: string | null;
  label: string;
  reason: string;
}

const GIB = 1024 ** 3;

// Longest names first, so "4070 Ti Super" is not read as "4070".
const GPU_PATTERNS: [RegExp, string][] = [
  [/rtx\s*5090/, "rtx-5090-32"],
  [/rtx\s*5080/, "rtx-5080-16"],
  [/rtx\s*5070\s*ti/, "rtx-5070ti-16"],
  [/rtx\s*5070/, "rtx-5070-12"],
  [/rtx\s*5060\s*ti/, "rtx-5060ti-16"],
  [/rtx\s*4090/, "rtx-4090-24"],
  [/rtx\s*4080/, "rtx-4080-16"],
  [/rtx\s*4070\s*ti\s*super/, "rtx-4070tis-16"],
  [/rtx\s*4070/, "rtx-4070-12"],
  [/rtx\s*4060\s*ti/, "rtx-4060ti-8"],
  [/rtx\s*4060/, "rtx-4060-8"],
  [/rtx\s*3090/, "rtx-3090-24"],
  [/rtx\s*3080/, "rtx-3080-10"],
  [/rtx\s*3070/, "rtx-3070-8"],
  [/rtx\s*3060/, "rtx-3060-12"],
  [/rx\s*9070/, "rx-9070xt-16"],
  [/rx\s*7900\s*xtx/, "rx-7900xtx-24"],
  [/gb10|dgx\s*spark/, "dgx-spark"],
];

function byId(id: string, data: SimData): SimMachine | undefined {
  return data.machines.find((m) => m.id === id);
}

/** Match this PC to the closest dataset row and give it this PC's real memory. */
export function matchThisPc(hw: HardwareInfo, data: SimData = SIM): ThisPc {
  const ram = hw.ram_total_bytes / GIB;
  const ramGb = Math.round(ram);
  const make = (base: SimMachine, label: string, reason: string, patch: Partial<SimMachine>): ThisPc => ({
    machine: { ...base, ...patch, id: "this-pc", name: t("This PC: {label}", { label }) },
    baseId: base.id,
    label,
    reason,
  });
  const apple = hw.gpus.some((g) => g.vendor === "apple") || /^apple m\d/i.test(hw.cpu_brand);
  if (apple) {
    const m = /m(\d+)(\s+(pro|max|ultra))?/i.exec(hw.cpu_brand);
    if (!m) return { machine: null, baseId: null, label: hw.cpu_brand, reason: t("This Mac's chip is not recognised.") };
    const chip = `M${m[1]}${m[3] ? ` ${m[3][0].toUpperCase()}${m[3].slice(1).toLowerCase()}` : ""}`;
    const same = data.machines.filter((x) => x.chip === chip);
    if (same.length === 0) return { machine: null, baseId: null, label: chip, reason: t("The {chip} is not in the dataset yet.", { chip }) };
    const exact = same.filter((x) => x.mem_gb === ramGb);
    const pick = (exact.length ? exact : same).reduce((a, b) => {
      const da = Math.abs(a.mem_gb - ramGb);
      const db = Math.abs(b.mem_gb - ramGb);
      return db < da || (db === da && (b.gpu_cores ?? 0) > (a.gpu_cores ?? 0)) ? b : a;
    });
    const cores = exact.length ? "" : ` ${t("GPU core count is a guess.")}`;
    return make(pick, `${chip}, ${ramGb} GB`, t("Matched to {name}.{cores}", { name: pick.name, cores }), { mem_gb: ramGb, ram_gb: ramGb });
  }
  const cpu = hw.cpu_brand.toLowerCase();
  const names = hw.gpus.map((g) => g.name.toLowerCase());
  if (cpu.includes("ai max") || names.some((n) => n.includes("8060s") || n.includes("8050s"))) {
    const base = byId("strix-halo-128", data)!;
    return make(base, t("Strix Halo, {ramGb} GB", { ramGb }), t("Matched to Strix Halo; the GPU share is assumed to be three quarters of RAM."), { mem_gb: Math.round(ram * 0.75), ram_gb: ramGb });
  }
  const discrete = hw.gpus.filter((g) => g.vendor !== "apple" && g.vram_total_mb >= 4096).sort((a, b) => b.vram_total_mb - a.vram_total_mb);
  if (discrete.length === 0) {
    const base = byId("cpu-ddr5", data)!;
    return make(base, t("CPU only, {ramGb} GB", { ramGb }), t("No GPU with 4 GB or more: matched to a CPU-only machine with dual-channel DDR5."), { ram_gb: ramGb });
  }
  const top = discrete[0];
  const name = top.name.toLowerCase();
  if (name.includes("gb10") || name.includes("dgx")) {
    const base = byId("dgx-spark", data)!;
    return make(base, top.name, t("Matched to {name}.", { name: base.name }), { ram_gb: ramGb });
  }
  const hit = GPU_PATTERNS.find(([re]) => re.test(name));
  if (!hit) return { machine: null, baseId: null, label: top.name, reason: t("{name} is not in the dataset yet. A benchmark on this PC tells you more than any table.", { name: top.name }) };
  const vram = top.vram_total_mb / 1024;
  const twin = discrete.filter((g) => GPU_PATTERNS.find(([re]) => re.test(g.name.toLowerCase()))?.[1] === hit[1]);
  if (hit[1] === "rtx-3090-24" && twin.length >= 2) {
    const base = byId("2x-rtx-3090", data)!;
    return make(base, `2x ${top.name}`, t("Matched to {name}.", { name: base.name }), { mem_gb: twin[0].vram_total_mb / 1024 + twin[1].vram_total_mb / 1024, ram_gb: ramGb });
  }
  const base = byId(hit[1], data)!;
  const more = discrete.length > 1 ? ` ${t("Only the largest GPU is counted.")}` : "";
  return make(base, `${top.name}, ${ramGb} GB RAM`, t("Matched to {name}.{more}", { name: base.name, more }), { mem_gb: Math.round(vram * 10) / 10, ram_gb: ramGb });
}

// ─── Your own benchmark results ───

// `b(?!it)`: MLX repos end in "-4bit" / "-8bit", which is not a parameter count
// (mlx-community/Llama-3.2-3B-Instruct-8bit is a 3B model).
// Named models come first: "26b-a4b" would otherwise match the 4B row, "qwen4-35b-a3b" the
// Qwen3.6 row.
const MODEL_PATTERNS: [RegExp, string][] = [
  [/inkling-?2/, "inkling2mini"],
  [/qwen-?4-35b-a3b/, "qwen4a3b"],
  [/flash-?next/, "flashnext"],
  [/glm-?5\.3-?flash/, "glm53flash"],
  [/122b-a10b/, "a10b"],
  [/26b-a4b/, "gemma4a4b"],
  [/gpt-?oss-?120b/, "gptoss120"],
  [/gpt-?oss-?20b/, "gptoss20"],
  [/(^|[^\d.])(30|35)b-a3b/, "a3b"],
  [/(^|[^\d.])(65|70|72)b(?!it)/, "70b"],
  [/(^|[^\d.])(27|30|31|32)b(?!it)/, "27b"],
  [/(^|[^\d.])(12|13|14)b(?!it)/, "14b"],
  [/(^|[^\d.])(7|8|9)b(?!it)/, "8b"],
  // Not after a letter: "a4b" and "e4b" name active or effective sizes of bigger models.
  [/(^|[^\d.a-z])4b(?!it)/, "4b"],
];

/** The simulator preset a model name belongs to, or null. */
export function presetForModel(name: string): string | null {
  const n = name.toLowerCase();
  if (/\d+\s*[x×]\s*\d+(?:\.\d+)?b\b/.test(n)) return null;
  return MODEL_PATTERNS.find(([re]) => re.test(n))?.[1] ?? null;
}

const ENGINE_MAP: Partial<Record<EngineKind, string>> = {
  llamacpp: "llamacpp",
  // llama-swap proxies multiple possible backends. Its result cannot identify one.
  lmstudio: "lmstudio",
  ollama: "ollama",
  mlxlm: "mlx",
  vllm: "vllm",
};

export interface YourRun {
  model: string;
  engine: string;
  decode: number;
  prefill: number | null;
  resultId: string;
  modelName: string;
  date: string;
  setup: string;
}

function sameHardware(record: BenchResult["hardware"], hw: HardwareInfo) {
  if (!record || !record.cpu || !hw.cpu_brand || record.os !== hw.os) return false;
  // Older summaries can omit the core-count suffix on a Ryzen CPU.
  const cpu = (s: string) => s.trim().replace(/\s+\d+-Core Processor$/i, "");
  if (cpu(record.cpu) !== cpu(hw.cpu_brand) || record.ram_gb !== Math.round(hw.ram_total_bytes / GIB)) return false;
  const names = hw.gpus.map((g) => g.name).sort();
  const vram = Math.round(hw.gpus.reduce((sum, g) => sum + g.vram_total_mb, 0) / 1024);
  return record.vram_gb === vram && record.gpus.length === names.length && [...record.gpus].sort().every((name, i) => name === names[i]);
}

/** A profile can narrow a match but can never stand in for engine evidence. */
function runSetup(r: BenchResult, preset: string, selectedQuant?: string) {
  const state = r.engine_state;
  const reported = (setting: "quant" | "slots") => !!state &&
    (state.provenance ? state.provenance[setting] === "engine" : !["profile", "none"].includes(state.source));
  const tagged = quantOf(r.model) ?? r.model.match(/(?:^|[.-])(MXFP4|\d+bit)(?:$|[.-])/i)?.[1]?.toUpperCase();
  const measured = reported("quant") ? state?.quant?.trim().toUpperCase() : null;
  const assumed = (state?.assumed?.quant ?? state?.quant)?.trim().toUpperCase();
  const quant = measured || tagged || assumed;
  if (new Set([measured, tagged, assumed].filter(Boolean)).size > 1) return null;
  // Unknown old quants may appear only on the preset's original row, explicitly marked.
  const standard = SIM.models.find((m) => m.id === preset)?.quant;
  if (selectedQuant && selectedQuant !== (quant ?? standard)) return null;
  const origin = measured ? "engine" : tagged ? "model name" : "assumed";
  const slotCount = state?.parallel || state?.assumed?.parallel || r.profile?.parallel;
  const slots = typeof slotCount === "number" && slotCount > 0 ? String(slotCount) + (reported("slots") && state?.parallel ? "" : ` ${t("(assumed)")}`) : "unknown";
  const observed = r.thinking_observed?.state === "off" ? "off" : t("not recorded");
  return [quant ? quant + " (" + origin + ")" : t("Quant unknown"), `${t("Thinking requested off")} · ${t("observed {observed}", { observed })}`, "Slots " + slots].join(" · ");
}

/** The newest eligible local short chat per preset and engine. Missing evidence
 * never confirms a setting, and no user benchmark contributes to planner rates. */
export function yourRuns(results: BenchResult[], hw: HardwareInfo | null, selectedQuant?: string): YourRun[] {
  if (!hw) return [];
  const out = new Map<string, YourRun>();
  const sorted = [...results].sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const r of sorted) {
    if (r.validity !== "valid" || r.settings_not_verified || r.settings_mismatch?.length || !sameHardware(r.hardware, hw)) continue;
    if ((r.source && r.source !== "anvil") || !/^loopback(?::\d+)?$/.test(r.endpoint)) continue;
    if (r.run_type && !["suite", "thinking-pair"].includes(r.run_type)) continue;
    if (r.thinking !== "off" || (r.thinking_requested && r.thinking_requested !== "off") || r.thinking_forced) continue;
    const observed = r.thinking_observed;
    if (observed && (observed.thinking_requests > 0 || observed.reasoning_tokens > 0 || observed.reasoning_chars > 0 || !["off", "unknown"].includes(observed.state))) continue;
    const model = presetForModel(r.model);
    const engine = ENGINE_MAP[r.engine];
    if (!model || !engine) continue;
    const setup = runSetup(r, model, selectedQuant);
    if (!setup) continue;
    const s = r.scenarios.find((x) => x.id === "chat" && x.prompt_tokens_target === 64 && x.max_tokens === 256 &&
      x.concurrency === 1 && !x.errors.length && !x.ended_early &&
      !x.requests.some((req) => req.ended_early || req.thinking_signals?.length || req.reasoning_tokens || req.reasoning_chars) && x.decode_tps.n > 0 &&
      Number.isFinite(x.decode_tps.median) && x.decode_tps.median > 0);
    if (!s) continue;
    out.set(`${model}/${engine}`, {
      model,
      engine,
      decode: s.decode_tps.median,
      prefill: s.prefill_tps.n > 0 && Number.isFinite(s.prefill_tps.median) && s.prefill_tps.median > 0 ? s.prefill_tps.median : null,
      resultId: r.id,
      modelName: r.model,
      date: r.created_at.slice(0, 10),
      setup,
    });
  }
  return [...out.values()];
}

/** Replace a cell's numbers with your own run, keeping the fit status. */
export function withYourRun(cell: SimCell, run: YourRun | undefined): SimCell {
  if (!run || cell.state === "not_applicable" || cell.state === "no_fit") return cell;
  const note = t("Your short chat benchmark, {date}. {setup}", { date: run.date, setup: run.setup });
  return {
    ...cell,
    state: "ok",
    runSetup: run.setup + (cell.status === "no_fit" ? ` ${t("· 8K fit unknown")}` : ""),
    decode: { low: run.decode, high: run.decode, kind: "yours", note },
    prefill: run.prefill != null ? { low: run.prefill, high: run.prefill, kind: "yours", note } : null,
    note,
  };
}

/** One table row: a machine, or the memory sizes of one Mac that run a model at the same speed. */
export interface SimRow {
  id: string;
  machines: SimMachine[];
  name: string;
  cells: SimCell[];
}

/** Rows for the table. A Mac sold with several memory sizes is one row while every engine gives the
 * same cell for each size ("M3 Max (40-core GPU), 48, 64 or 128 GB"); a size that differs (it does
 * not fit, or someone measured it) keeps a row of its own. */
export function simRows(machines: SimMachine[], model: SimModel, quant: string, engines: SimEngine[], data: SimData = SIM): SimRow[] {
  const rows: (SimRow & { same: string })[] = [];
  for (const m of machines) {
    const cells = engines.map((e) => simCell(m, model, quant, e, data));
    const same = JSON.stringify([m.chip, m.gpu_cores, m.budget, m.bw_gbs, m.note, cells]);
    const last = m.chip ? rows.find((r) => r.same === same) : undefined;
    if (last) last.machines.push(m);
    else rows.push({ id: m.id, machines: [m], name: m.name, cells, same });
  }
  return rows.map(({ same: _same, ...r }) => {
    if (r.machines.length === 1) return r;
    const sizes = r.machines.map((m) => m.mem_gb).sort((a, b) => a - b);
    const list = t("{sizes} or {size} GB", { sizes: sizes.slice(0, -1).join(", "), size: sizes[sizes.length - 1] });
    return { ...r, name: t("{chip} ({gpu_cores}-core GPU), {list}", { chip: r.machines[0].chip ?? "", gpu_cores: r.machines[0].gpu_cores ?? "", list }) };
  });
}

// ─── Feel and formatting ───

export function feelBand(tps: number, data: SimData = SIM): FeelBand {
  const bands = [...data.feel.bands].sort((a, b) => a.min - b.min);
  return bands.reduce((acc, b) => (tps >= b.min ? b : acc), bands[0]);
}

/** Tone for a decode speed: under 10 bad, under 20 warn, otherwise ok. */
export function feelTone(tps: number): Tone {
  return tps < 10 ? "bad" : tps < 20 ? "warn" : "ok";
}

export function fmtTps(n: number): string {
  if (n >= 10000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n >= 10) return String(Math.round(n));
  return n.toFixed(1).replace(/\.0$/, "");
}

export function fmtRange(v: SpeedValue): string {
  const a = fmtTps(v.low);
  const b = fmtTps(v.high);
  return a === b ? a : t("{a} to {b}", { a, b });
}

/** Plain duration: "under 1 s", "8 s", "1 min 20 s", "12 min", "2 h 5 min". */
export function fmtDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "forever";
  if (seconds < 1) return "under 1 s";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const min = Math.floor(seconds / 60);
  const s = Math.round(seconds - min * 60);
  if (min < 10) return s ? t("{min} min {s} s", { min, s }) : t("{min} min", { min });
  if (min < 60) return `${Math.round(seconds / 60)} min`;
  const h = Math.floor(min / 60);
  const rest = min - h * 60;
  return rest ? t("{h} h {rest} min", { h, rest }) : `${h} h`;
}

export function secondsFor(tokens: number, tps: number): number {
  return tps > 0 ? tokens / tps : Infinity;
}

// ─── Feel intent (links from benchmark results) ───

export const feelIntent = (decode: number, prefill?: number | null) =>
  `feel:${JSON.stringify({ decode: Math.round(decode * 10) / 10, prefill: prefill != null ? Math.round(prefill) : null })}`;

export function parseFeelIntent(intent: string | null): { decode: number; prefill: number | null } | null {
  if (!intent?.startsWith("feel:")) return null;
  try {
    const v = JSON.parse(intent.slice(5)) as { decode?: unknown; prefill?: unknown };
    if (typeof v.decode !== "number" || !(v.decode > 0)) return null;
    return { decode: v.decode, prefill: typeof v.prefill === "number" && v.prefill > 0 ? v.prefill : null };
  } catch {
    return null;
  }
}

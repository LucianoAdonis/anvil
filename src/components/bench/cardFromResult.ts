// A flip card (lib/card.ts) from saved benchmark results: one, or several measured alike.
import { ENGINE_NAMES, type BenchResult, type HardwareSummary } from "../../lib/api";
import { MAX_ROWS, dayText, type Card, type Layout, type Look } from "../../lib/card";
import { baseModelKey, gpuOf, quantFromName } from "../../lib/community";
import { slotsOf } from "../../lib/timing";
import { version } from "../../lib/format";
import { osLine, shortCpu, shortGpu } from "../../lib/rig";
import { effectiveThinking } from "./logic";

/** The scenario behind the card's speed: chat when the run has it, else its first single request. */
function lead(r: BenchResult) {
  const single = r.scenarios.filter((s) => s.concurrency === 1 && Number.isFinite(s.decode_tps.median) && s.decode_tps.median > 0);
  return single.find((s) => s.id === "chat") ?? single[0] ?? null;
}

/** Whether a result has what a card shows: a single-request speed, measured by Anvil, that holds,
 *  and the machine it ran on. */
export function canMakeCard(r: BenchResult): boolean {
  return r.validity !== "invalid" && r.source !== "llmbench" && r.run_type !== "imported" && !!r.hardware && /^loopback(?::\d+)?$/.test(r.endpoint) && !!lead(r);
}

/** "unsloth/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf" is "Qwen3.6-35B-A3B" and its quant. */
export function splitModel(id: string): { model: string; quant: string | null } {
  const name = id.slice(Math.max(id.lastIndexOf("/"), id.lastIndexOf("\\")) + 1).replace(/\.gguf$/i, "").replace(/-gguf$/i, "");
  const quant = quantFromName(name);
  const model = quant ? name.slice(0, name.length - quant.length).replace(/[-_. ]+$/, "") : name;
  return model ? { model, quant } : { model: name, quant: null };
}

function machineOf(h: HardwareSummary): Pick<Card, "machine" | "cpu" | "vramGb" | "unified"> {
  const cpu = shortCpu(h.cpu);
  const gpus = h.gpus.filter(Boolean);
  if (gpus.some((g) => /apple/i.test(g))) return { machine: h.cpu.trim(), cpu: null, vramGb: null, unified: true };
  if (gpus.length === 0 || h.vram_gb <= 0) return { machine: cpu, cpu: null, vramGb: null, unified: false };
  return { machine: shortGpu(gpuOf(gpus, h.vram_gb)), cpu, vramGb: h.vram_gb, unified: false };
}

/** What its maker can leave off a card. Left off means left out of the link too. */
export const CARD_PARTS = ["power", "ticks", "ttft", "prefill", "context", "cpu", "ram", "os"] as const;
export type CardPart = (typeof CARD_PARTS)[number];

export interface CardChoices {
  /** Empty: the card names itself (cardTitle). */
  title: string;
  owner: string;
  /** Names typed for lines of a card with several results, by result id. */
  labels: Record<string, string>;
  layout: Layout;
  look: Look;
  hidden: CardPart[];
}

export const PLAIN: CardChoices = { title: "", owner: "", labels: {}, layout: "bars", look: "graphite", hidden: [] };

const machineKey = (h: HardwareSummary | null) => h && `${h.gpus.join("+")}|${h.cpu}|${h.ram_gb}|${h.vram_gb}`;

/** Why a result cannot join the ones already on a card, or null when it can. The back names one
 *  machine and the front one thinking state, so both must match (AGENTS.md: runs with different
 *  thinking are never put side by side). */
export function joinProblem(chosen: BenchResult[], r: BenchResult): string | null {
  if (chosen.length === 0) return null;
  if (machineKey(chosen[0].hardware) !== machineKey(r.hardware)) return "Different hardware";
  if (effectiveThinking(chosen[0]) !== effectiveThinking(r)) return `Thinking ${effectiveThinking(r)}, not ${effectiveThinking(chosen[0])}`;
  if ((chosen[0].thinking_requested || chosen[0].thinking) !== (r.thinking_requested || r.thinking)) return "Different requested thinking state";
  if (chosen.length >= MAX_ROWS) return `${MAX_ROWS} at most`;
  return null;
}

const modelKey = (r: BenchResult) => baseModelKey(r.model);
const oneModel = (results: BenchResult[]) => results.every((r) => modelKey(r) === modelKey(results[0]));

/** The title a card has until its maker writes one. */
export function cardTitle(results: BenchResult[]): string {
  if (results.length === 0) return "";
  if (oneModel(results)) return splitModel(results[0].model).model;
  return `What runs on my ${results[0].hardware ? machineOf(results[0].hardware).machine : "computer"}`;
}

/** The name a line has until its maker writes one: the engine when every line is the same model. */
export function lineLabel(results: BenchResult[], r: BenchResult): string {
  return oneModel(results) ? (ENGINE_NAMES[r.engine] ?? r.engine) : splitModel(r.model).model;
}

function suites(results: BenchResult[]): string {
  const names = [...new Set(results.map((r) => r.suite))];
  return names.length === 1 ? `${names[0]} suite` : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} suites`;
}

/** The card for these results as its maker wants it, or null when one of them cannot be on it. */
export function buildCard(results: BenchResult[], choices: CardChoices): Card | null {
  const cards = results.map(cardFromResult);
  if (cards.length === 0 || cards.length > MAX_ROWS || cards.some((c) => !c)) return null;
  if (results.some((r) => joinProblem([results[0]], r))) return null;
  const made = cards as Card[];
  const off = (p: CardPart) => choices.hidden.includes(p);
  const lead = made.reduce((a, b) => (b.tps > a.tps ? b : a));
  const several = made.length > 1;
  const days = made.map((c) => c.day).sort();
  const same = oneModel(results);
  const lines = made.map((c, i) => {
    const engine = ENGINE_NAMES[results[i].engine] ?? results[i].engine;
    const release = c.engine.slice(engine.length).trim();
    return {
      label: choices.labels[results[i].id]?.trim() || lineLabel(results, results[i]),
      detail: (same ? [release, c.quant] : [c.quant, engine]).filter(Boolean).join(", "),
      day: c.day,
      tps: c.tps,
      noisy: c.noisy,
      slots: c.slots,
      power: off("power") ? undefined : c.power,
    };
  });
  // Two runs of the same thing read as one line printed twice, so those say their day.
  const twin = (a: (typeof lines)[number]) => lines.some((b) => b !== a && b.label === a.label && b.detail === a.detail);
  return {
    ...lead,
    model: choices.title.trim() || cardTitle(results),
    owner: choices.owner.trim() || null,
    layout: choices.layout,
    look: choices.look,
    ticks: !off("ticks"),
    slots: several ? undefined : lead.slots,
    power: several || off("power") ? undefined : lead.power,
    cpu: off("cpu") ? null : lead.cpu,
    ramGb: off("ram") ? null : lead.ramGb,
    os: off("os") ? "" : lead.os,
    ttft: several || off("ttft") ? null : lead.ttft,
    prefill: several || off("prefill") ? null : lead.prefill,
    context: several || off("context") ? null : lead.context,
    ...(several && {
      // The lines name what ran; the lead's own fields would only repeat one of them.
      quant: null,
      engine: `${made.length} results`,
      noisy: false,
      suite: suites(results),
      day: days[days.length - 1],
      since: days[0] === days[days.length - 1] ? null : days[0],
      rows: lines
        .map((l) => ({
          label: l.label,
          detail: [l.detail, twin(l) ? dayText(l.day) : ""].filter(Boolean).join(", ") || null,
          tps: l.tps,
          noisy: l.noisy,
          slots: l.slots,
          power: l.power,
        }))
        .sort((a, b) => b.tps - a.tps),
    }),
  };
}

/** Null when the result cannot carry a card (canMakeCard). */
export function cardFromResult(r: BenchResult): Card | null {
  const s = lead(r);
  if (!canMakeCard(r) || !r.hardware || !s) return null;
  const { model, quant } = splitModel(r.model);
  const state = r.engine_state;
  const p = r.gpu?.power;
  const when = new Date(r.created_at);
  const two = (n: number) => String(n).padStart(2, "0");
  const positive = (n: number) => (Number.isFinite(n) && n > 0 ? n : null);
  return {
    model,
    quant: (state?.provenance?.quant === "engine" ? state.quant : null) ?? quant,
    tps: s.decode_tps.median,
    ttft: positive(s.ttft_s.median),
    prefill: positive(s.prefill_tps.median),
    context: state?.provenance?.context === "engine" ? (state.context ?? null) : null,
    engine: `${ENGINE_NAMES[r.engine] ?? r.engine}${r.engine_version ? ` ${version(r.engine_version)}` : ""}`,
    suite: r.suite,
    thinking: effectiveThinking(r),
    slots: slotsOf(r) ?? undefined,
    // NVIDIA sampling covers just one local GPU. Never attribute it to a multi-GPU machine.
    power: p && r.hardware.gpus.length === 1 && !/apple/i.test(r.hardware.gpus[0]) &&
      Number.isFinite(p.mean_w) && p.mean_w >= 0 && Number.isFinite(p.seconds) && p.seconds > 0
      ? { meanW: p.mean_w, seconds: p.seconds, partial: p.partial } : undefined,
    noisy: r.validity === "noisy",
    day: Number.isNaN(when.getTime()) ? r.created_at.slice(0, 10) : `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}`,
    ramGb: r.hardware.ram_gb,
    os: osLine(r.hardware.os, null),
    owner: null,
    since: null,
    rows: [],
    layout: "bars",
    look: "graphite",
    ticks: true,
    ...machineOf(r.hardware),
  };
}

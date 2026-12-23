// A flip card (lib/card.ts) from a saved benchmark result.
import { ENGINE_NAMES, type BenchResult, type HardwareSummary } from "../../lib/api";
import type { Card } from "../../lib/card";
import { gpuOf, quantFromName } from "../../lib/community";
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
  return r.validity !== "invalid" && r.source !== "llmbench" && r.run_type !== "imported" && !!r.hardware && !!lead(r);
}

/** "unsloth/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf" is "Qwen3.6-35B-A3B" and its quant. */
export function splitModel(id: string): { model: string; quant: string | null } {
  const name = id.slice(id.lastIndexOf("/") + 1).replace(/\.gguf$/i, "").replace(/-gguf$/i, "");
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

/** Null when the result cannot carry a card (canMakeCard). */
export function cardFromResult(r: BenchResult): Card | null {
  const s = lead(r);
  if (!canMakeCard(r) || !r.hardware || !s) return null;
  const { model, quant } = splitModel(r.model);
  const state = r.engine_state;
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
    noisy: r.validity === "noisy",
    day: Number.isNaN(when.getTime()) ? r.created_at.slice(0, 10) : `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}`,
    ramGb: r.hardware.ram_gb,
    os: osLine(r.hardware.os, null),
    owner: null,
    ...machineOf(r.hardware),
  };
}

// First-run advice: what kind of machine this is, which engine to start with and which first
// model fits. Pure functions over the hardware, engine and suggestion data the app already has.
import { t } from "./i18n";
import type { EngineInstall, EngineKind, EngineStatus, HardwareInfo, SuggestedEntry } from "./api";

const GIB = 1024 ** 3;

/** A starter shortcut should never preselect a remote engine or a cloud-backed model.
 * Explicit choices (including custom endpoints) remain available in Chat. */
export function firstLocalChat(engines: EngineStatus[], modelId?: string) {
  for (const engine of engines) {
    if (!engine.running || engine.kind === "openai") continue;
    let host: string;
    try { host = new URL(engine.base_url).hostname; } catch { continue; }
    if (host !== "localhost" && host !== "[::1]" && !/^127(?:[.]\d{1,3}){3}$/.test(host)) continue;
    const model = engine.models.find((m) => m.loaded && !m.embedding && !m.remote && (modelId == null || m.id === modelId));
    if (model) return { engine, model };
  }
  return null;
}

export interface MachineSummary {
  gpuName: string | null;
  vendor: string;
  vramGb: number;
  ramGb: number;
  unified: boolean;
  /** One plain sentence about what this machine can run. */
  verdict: string;
}

export function summarizeMachine(hw: HardwareInfo): MachineSummary {
  const gpus = [...hw.gpus].sort((a, b) => b.vram_total_mb - a.vram_total_mb);
  const gpu = gpus.find((g) => g.vendor !== "none") ?? null;
  const ramGb = hw.ram_total_bytes / GIB;
  const unified = gpu?.vendor === "apple";
  const vramGb = unified ? ramGb * 0.75 : (gpu?.vram_total_mb ?? 0) / 1024;
  let verdict: string;
  if (!gpu || vramGb < 3) verdict = t("No usable GPU memory found. Small models (1B to 4B) run on the CPU, slowly but fine for trying things.");
  else if (vramGb < 7) verdict = t("{toFixed} GiB of GPU memory: good for 3B to 8B models at Q4.", { toFixed: vramGb.toFixed(0) });
  else if (vramGb < 13) verdict = t("{toFixed} GiB of GPU memory: 8B to 14B models run fully on the GPU.", { toFixed: vramGb.toFixed(0) });
  else if (vramGb < 20) verdict = t("{toFixed} GiB of GPU memory: 14B models comfortably, and MoE models like 30B-A3B with some offload.", { toFixed: vramGb.toFixed(0) });
  else if (vramGb < 40) verdict = t("{toFixed} GiB of GPU memory: 27B to 35B models at Q4 with a long context.", { toFixed: vramGb.toFixed(0) });
  else verdict = t("{toFixed} GiB of GPU memory: 70B-class models at Q4, or large MoE models.", { toFixed: vramGb.toFixed(0) });
  return { gpuName: gpu?.name ?? null, vendor: gpu?.vendor ?? "none", vramGb, ramGb, unified, verdict };
}

export interface EngineAdvice {
  kind: EngineKind;
  reason: string;
  /** Already installed or running on this PC. */
  present: boolean;
  running: boolean;
}

/**
 * The engine to start with:
 * 1. an engine that is already running with a model loaded (keep what works);
 * 2. LM Studio when it is installed (the friendliest app, and Anvil can drive it);
 * 3. otherwise llama.cpp, which Anvil installs itself in the right build for this GPU.
 */
export function recommendEngine(hw: HardwareInfo, installs: EngineInstall[], running: EngineStatus[]): EngineAdvice {
  const live = running.find((e) => e.running && e.kind !== "openai" && e.models.some((m) => m.loaded));
  if (live) {
    return { kind: live.kind, present: true, running: true, reason: t("It is already running with a model loaded. Keep using it; Anvil works with what you have.") };
  }
  const has = (k: EngineKind) => installs.some((i) => i.installation.kind === k && i.installation.installed);
  if (has("lmstudio")) {
    return { kind: "lmstudio", present: true, running: running.some((e) => e.kind === "lmstudio" && e.running), reason: t("It is already installed, has a friendly model browser, and Anvil can start it and load models from profiles.") };
  }
  const m = summarizeMachine(hw);
  return {
    kind: "llamacpp",
    present: has("llamacpp"),
    running: running.some((e) => e.kind === "llamacpp" && e.running),
    reason: m.vendor === "none"
      ? t("It is open source (MIT), takes any llama-server flag, and Anvil installs its CPU build from the official GitHub release with one click.")
      : m.vendor === "apple"
        ? t("It is open source (MIT), takes any llama-server flag, and Anvil installs its Metal build from the official GitHub release with one click.")
        : t("It is open source (MIT), takes any llama-server flag, and Anvil installs the right build for your GPU from the official GitHub release with one click."),
  };
}

const FIT_RANK: Record<string, number> = { fits: 0, tight: 1, offload: 2, too_big: 3 };

/** The first model to try: the largest one that fits fully, else the smallest that comes closest. */
export function pickFirstModel(entries: SuggestedEntry[]): SuggestedEntry | null {
  if (entries.length === 0) return null;
  const fits = entries.filter((e) => e.fit === "fits");
  if (fits.length) return [...fits].sort((a, b) => b.model.bytes - a.model.bytes)[0];
  return [...entries].sort((a, b) => FIT_RANK[a.fit] - FIT_RANK[b.fit] || a.model.bytes - b.model.bytes)[0];
}

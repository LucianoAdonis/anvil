// Pure parts of "Start a model" on the Benchmarks page: which engine and model count as ready.
import { t } from "../../lib/i18n";
import type { EngineKind, EngineRun, EngineStatus } from "../../lib/api";

/** Engines whose models Anvil can load from the Benchmarks page. */
export const START_KINDS: EngineKind[] = ["lmstudio", "ollama", "llamacpp"];

/** How long to wait for a model before giving up (LM Studio and Ollama load in the foreground for
 * up to 15 minutes; llama.cpp starts at once and then reads the file). */
export const LOAD_TIMEOUT_MS = 15 * 60_000;
export const POLL_MS = 2000;

/** Ollama cloud tags (`gpt-oss:120b-cloud`) name a hosted model (anvil-core engines::is_cloud_tag). */
export function isCloudTag(id: string): boolean {
  const s = id.trim().toLowerCase();
  return s.endsWith("-cloud") || s.endsWith(":cloud");
}

/** A chat model that runs on this PC: not embedding, not served from a cloud. */
export function benchable(m: { id: string; embedding: boolean; remote?: boolean }): boolean {
  return !m.embedding && !m.remote && !isCloudTag(m.id);
}

/** True when no running engine lists a chat model, so there is nothing to benchmark. */
export function nothingReady(engines: EngineStatus[]): boolean {
  return !engines.some((e) => e.models.some(benchable));
}

/** The engine to offer first: one with a chat model in memory, else one that lists a chat model,
 * else whatever answers. A server that only has models on disk must not win over the model the
 * user just started: Run would load a second one next to it. */
export function engineToOffer(engines: EngineStatus[]): EngineStatus | undefined {
  return engines.find((e) => e.models.some((m) => m.loaded && benchable(m))) ?? engines.find((e) => e.models.some(benchable)) ?? engines[0];
}

/** `http://localhost:8080/` and `http://127.0.0.1:8080` are the same server. */
export function sameServer(a: string, b: string): boolean {
  const norm = (u: string) => u.trim().toLowerCase().replace("://localhost", "://127.0.0.1").replace(/\/+$/, "").replace(/\/v1$/, "");
  return norm(a) === norm(b);
}

/** Model ids an engine may report for what was loaded: an Ollama tag with or without `:latest`,
 * an LM Studio key or one of its numbered instances (`key:2`). */
function sameModel(kind: EngineKind, reported: string, wanted: string): boolean {
  if (reported === wanted) return true;
  if (kind === "ollama") return reported === `${wanted}:latest` || wanted === `${reported}:latest`;
  if (kind === "lmstudio") return reported.startsWith(`${wanted}:`);
  return false;
}

export interface ReadyModel {
  base_url: string;
  model: string;
  /** What the start guard said about the load: nothing was started (it was already served), or
   *  why the port moved. */
  note?: string | null;
}

/** A model file as llama.cpp-style servers name it: the last part of the path given to `-m`,
 * lowercased, without `.gguf` (KoboldCpp reports `koboldcpp/<stem>`). */
function fileStem(id: string): string {
  return (id.split(/[\\/]/).pop() ?? id).toLowerCase().replace(/\.gguf$/, "");
}

/** The engine and model id to benchmark once the load finished, or null while it is not ready.
 * llama.cpp is matched by the file it serves, on the server Anvil started (`launchedUrl`) or, when
 * it was already running, on any llama-server; never by the first model of whatever answers. The
 * others are matched by model id. */
export function findReady(engines: EngineStatus[], kind: EngineKind, wanted: string, launchedUrl: string | null): ReadyModel | null {
  for (const e of engines) {
    if (e.kind !== kind && !(kind === "llamacpp" && launchedUrl && sameServer(e.base_url, launchedUrl))) continue;
    const chat = e.models.filter(benchable);
    if (kind === "llamacpp") {
      if (launchedUrl ? !sameServer(e.base_url, launchedUrl) || !e.running : e.kind !== "llamacpp") continue;
      const file = fileStem(wanted);
      const m = chat.find((x) => fileStem(x.id) === file);
      if (m) return { base_url: e.base_url, model: m.id };
      continue;
    }
    const m = chat.find((x) => x.loaded && sameModel(kind, x.id, wanted));
    if (m) return { base_url: e.base_url, model: m.id };
  }
  return null;
}

/** The newest run of a load Anvil started: by its run key when known (an older run on the same
 * port is not this one), else the llama-server Anvil started at that address. */
function loadRun(runs: EngineRun[], launchedUrl: string | null, key?: string | null): EngineRun | null {
  if (!key && !launchedUrl) return null;
  const mine = runs.filter((x) => x.state !== "external" && (key ? x.key === key : x.engine === "llamacpp" && sameServer(x.base_url, launchedUrl!)));
  mine.sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""));
  return mine[0] ?? null;
}

/** A llama-server Anvil started for this load that has already exited, with its last words.
 * Checked before readiness, so another server answering on the port never reads as ready. */
export function crashedRun(runs: EngineRun[], launchedUrl: string | null, key?: string | null): string | null {
  const r = loadRun(runs, launchedUrl, key);
  if (!r || (r.state !== "crashed" && r.state !== "stopped")) return null;
  const last = r.last_lines.filter((l) => l.trim()).slice(-1)[0];
  return r.note ?? (last ? t("llama-server stopped: {last}", { last }) : t("llama-server stopped before the model was ready."));
}

/** True while the server Anvil started for this load is still starting by its own account: its
 * process runs, but it does not serve the model yet. */
export function stillStarting(runs: EngineRun[], launchedUrl: string | null, key?: string | null): boolean {
  return loadRun(runs, launchedUrl, key)?.state === "starting";
}

/** "12 s", "2 min 05 s". */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  return t("{s} min {padStart} s", { s: Math.floor(s / 60), padStart: String(s % 60).padStart(2, "0") });
}

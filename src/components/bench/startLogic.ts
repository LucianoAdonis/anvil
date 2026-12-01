// Pure parts of "Start a model" on the Benchmarks page: which engine and model count as ready.
import type { EngineKind, EngineRun, EngineStatus } from "../../lib/api";

/** Engines whose models Anvil can load from the Benchmarks page. */
export const START_KINDS: EngineKind[] = ["lmstudio", "ollama", "llamacpp"];

/** How long to wait for a model before giving up (LM Studio and Ollama load in the foreground for
 * up to 15 minutes; llama.cpp starts at once and then reads the file). */
export const LOAD_TIMEOUT_MS = 15 * 60_000;
export const POLL_MS = 2000;

/** True when no running engine lists a chat model, so there is nothing to benchmark. */
export function nothingReady(engines: EngineStatus[]): boolean {
  return !engines.some((e) => e.models.some((m) => !m.embedding));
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
}

/** The engine and model id to benchmark once the load finished, or null while it is not ready.
 * llama.cpp is matched by the server Anvil started (`launchedUrl`), the others by model id. */
export function findReady(engines: EngineStatus[], kind: EngineKind, wanted: string, launchedUrl: string | null): ReadyModel | null {
  for (const e of engines) {
    if (e.kind !== kind && !(kind === "llamacpp" && launchedUrl && sameServer(e.base_url, launchedUrl))) continue;
    const chat = e.models.filter((m) => !m.embedding);
    if (kind === "llamacpp") {
      if (!launchedUrl) {
        // Already running before this load: match the served file by name.
        const file = wanted.split(/[\\/]/).pop()!.toLowerCase().replace(/\.gguf$/, "");
        const m = e.kind === "llamacpp" ? chat.find((x) => x.id.toLowerCase().replace(/\.gguf$/, "").endsWith(file)) : undefined;
        if (m) return { base_url: e.base_url, model: m.id };
        continue;
      }
      if (!sameServer(e.base_url, launchedUrl) || !e.running) continue;
      const m = chat.find((x) => x.loaded) ?? chat[0];
      if (m) return { base_url: e.base_url, model: m.id };
      continue;
    }
    const m = chat.find((x) => x.loaded && sameModel(kind, x.id, wanted));
    if (m) return { base_url: e.base_url, model: m.id };
  }
  return null;
}

/** A llama-server Anvil started for this load that has already exited, with its last words. */
export function crashedRun(runs: EngineRun[], launchedUrl: string | null): string | null {
  if (!launchedUrl) return null;
  const r = runs.find((x) => x.engine === "llamacpp" && sameServer(x.base_url, launchedUrl) && (x.state === "crashed" || x.state === "stopped"));
  if (!r) return null;
  const last = r.last_lines.filter((l) => l.trim()).slice(-1)[0];
  return r.note ?? (last ? `llama-server stopped: ${last}` : "llama-server stopped before the model was ready.");
}

/** "12 s", "2 min 05 s". */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

// What runs now, as the Engines page lists it: Anvil's own runs (running or starting, with Stop,
// Restart and Logs) first, then every other server that answers. Pure; the data is the shared
// engine state (src/lib/engineStatus.ts).
import { t } from "../../lib/i18n";
import type { EngineKind, EngineRun, EngineStatus, StartedEngine } from "../../lib/api";
import { benchable, isCloudTag } from "../bench/startLogic";
import { liveRuns, portOf } from "../../lib/engineStatus";

export interface RunningRow {
  /** Anvil's run key, or `external:<url>` for a server Anvil did not start. */
  key: string;
  kind: EngineKind;
  baseUrl: string;
  port: string | null;
  state: "running" | "starting" | "external";
  /** Anvil started it: Stop, Restart and Logs apply. */
  mine: boolean;
  pid: number | null;
  /** Build or version, as the server or its run reports it. */
  version: string | null;
  /** Chat models the server reports as loaded, with their context when known. */
  models: { id: string; context: number | null; remote?: boolean }[];
  context: number | null;
  slots: number | null;
  /** RFC 3339, for the uptime; null when unknown (servers Anvil did not start). */
  startedAt: string | null;
  canRestart: boolean;
  note: string | null;
}

/** `http://localhost:8080/` and `http://127.0.0.1:8080/v1` are the same server. */
function sameEndpoint(a: string, b: string): boolean {
  const norm = (u: string) => u.trim().toLowerCase().replace("://localhost", "://127.0.0.1").replace(/\/+$/, "").replace(/\/v1$/, "");
  return norm(a) === norm(b);
}

function chatModels(d: EngineStatus): RunningRow["models"] {
  return d.models.filter((m) => m.loaded && !m.embedding).map((m) => ({ id: m.id, context: m.context_length, ...(!benchable(m) && { remote: true }) }));
}

/**
 * Anvil's live runs, newest first, then the servers it did not start. A run of Anvil's claims the
 * server on its address only once it runs there (somebody else's server on the port of a run that
 * is still starting stays listed as theirs). Without run states (an older backend), Anvil's starts
 * come from `started`.
 */
export function runningRows(snap: { runs: EngineRun[] | null; detected: EngineStatus[] | null; started: StartedEngine[] }): RunningRow[] {
  const detected = (snap.detected ?? []).filter((d) => d.running);
  const claimed = new Set<number>();
  const rows: RunningRow[] = [];
  const known = new Set((snap.runs ?? []).map((r) => r.key));
  const mine: EngineRun[] = (snap.runs ? liveRuns(snap.runs).filter((r) => r.state !== "external") : []).slice();
  // Runs the backend reported list their own models (a profile in the llama.cpp router shows only
  // its model, not every model the router holds); starts it does not know yet show the server's.
  const reported = new Set(mine.map((r) => r.key));
  // Starts the runs do not know yet (or no runs at all): their state from what answers there.
  for (const s of snap.started) {
    if (!s.profile || known.has(s.profile)) continue;
    const answering = detected.some((d) => d.kind === s.engine && sameEndpoint(d.base_url, s.base_url));
    mine.push({ key: s.profile, engine: s.engine, base_url: s.base_url, state: answering ? "running" : "starting", pid: s.pid, exit_code: null, started_at: null, command: s.command ?? [], last_lines: [], loaded_models: [], version: null, can_restart: true, note: null });
  }
  for (const r of mine) {
    const i = r.state === "running" ? detected.findIndex((d, j) => !claimed.has(j) && d.kind === r.engine && sameEndpoint(d.base_url, r.base_url)) : -1;
    if (i >= 0) claimed.add(i);
    const d = i >= 0 ? detected[i] : null;
    const server = r.state === "running" ? detected.find((x) => x.kind === r.engine && sameEndpoint(x.base_url, r.base_url)) ?? null : null;
    const served = server ? chatModels(server) : [];
    const models = reported.has(r.key)
      ? r.loaded_models.filter(id => !server?.models.some(m => m.id === id && m.embedding)).map(id => {
        const model = served.find(m => m.id === id);
        const remote = isCloudTag(id) || server?.models.some(m => m.id === id && m.remote);
        return { id, context: model?.context ?? (r.loaded_models.length === 1 ? r.context ?? null : null), ...(remote && { remote: true }) };
      })
      : d ? chatModels(d) : [];
    rows.push({
      key: r.key,
      kind: r.engine,
      baseUrl: r.base_url,
      port: portOf(r.base_url),
      state: r.state === "running" ? "running" : "starting",
      mine: true,
      pid: r.pid,
      version: r.version ?? d?.version ?? null,
      models,
      context: r.context ?? (models.length === 1 ? models[0].context : null),
      slots: r.slots ?? null,
      startedAt: r.started_at,
      canRestart: r.can_restart,
      note: r.note,
    });
  }
  detected.forEach((d, i) => {
    if (claimed.has(i)) return;
    const models = chatModels(d);
    rows.push({
      key: `external:${d.base_url}`,
      kind: d.kind,
      baseUrl: d.base_url,
      port: portOf(d.base_url),
      state: "external",
      mine: false,
      pid: null,
      version: d.version,
      models,
      context: models[0]?.context ?? null,
      slots: null,
      startedAt: null,
      canRestart: false,
      note: d.note,
    });
  });
  return rows;
}

/** The row an engine card shows: Anvil's newest live run of that engine, else a server of it that
 *  Anvil did not start; with how many there are. */
export function cardRow(rows: RunningRow[], kind: EngineKind): { row: RunningRow; count: number } | null {
  const of = rows.filter((r) => r.kind === kind);
  if (of.length === 0) return null;
  return { row: of.find((r) => r.mine) ?? of[0], count: of.length };
}

/** A model id as a short name: the file name without `.gguf` for a path. */
export function shortModel(id: string): string {
  const last = id.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? id;
  return last.replace(/\.gguf$/i, "");
}

/** "Running on :9931, gemma-3-4b-Q4_K_M", "Starting on :9931", with who started it when it was
 *  not Anvil. Pure. */
export function runningLine(row: RunningRow): string {
  const at = row.port ? `:${row.port}` : row.baseUrl;
  const by = row.mine ? "" : t(" (started outside Anvil)");
  if (row.state === "starting") return t("Starting on {address}", { address: at }) + by;
  const first = row.models[0];
  if (!first) return t("Running on {address}", { address: at }) + by;
  const model = shortModel(first.id);
  const n = row.models.length - 1;
  return (n > 0 ? t("Running on {address}, {model} and {n} more", { address: at, model, n }) : t("Running on {address}, {model}", { address: at, model })) + by;
}

/** "45 s", "12 min", "3 h 05 min", from an RFC 3339 start time. Null when unknown. Pure. */
export function uptime(startedAt: string | null, now: number): string | null {
  const at = startedAt ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(at)) return null;
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return t("{m} min", { m });
  const h = Math.floor(m / 60);
  return h < 48 ? t("{h} h {padStart} min", { h, padStart: String(m % 60).padStart(2, "0") }) : `${Math.floor(h / 24)} d ${h % 24} h`;
}

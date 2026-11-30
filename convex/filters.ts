// Optional filters for GET /v1/results. Pure: no Convex imports, so vitest covers it.
//
// Every filter is optional and unknown values are dropped rather than refused, so an old app
// that sends nothing and a new app that sends everything both get an answer. The app filters
// the rows again on its side, so a server without these filters still works.

import { ENGINES, RUN_TYPES, VALIDITY } from "./validate";

export interface ResultFilters {
  engine?: string;
  suite?: string;
  /** Results stored before v2 count as "suite". */
  runType?: string;
  /** The effective thinking state: observed when the result recorded it, else requested. */
  thinking?: string;
  validity?: string;
  /** Case-insensitive part of any GPU name. */
  gpu?: string;
  /** Milliseconds since the epoch; results created earlier are left out. */
  since?: number;
}

export const FILTER_PARAMS = ["engine", "suite", "run_type", "thinking", "validity", "gpu", "since"] as const;

/** Read filters from query parameters, keeping only well-formed values. */
export function parseFilters(get: (name: string) => string | null): ResultFilters {
  const f: ResultFilters = {};
  const engine = get("engine");
  if (engine && (ENGINES as readonly string[]).includes(engine)) f.engine = engine;
  const suite = get("suite");
  if (suite && /^[a-z0-9][a-z0-9./-]{0,39}$/.test(suite)) f.suite = suite;
  const runType = get("run_type");
  if (runType && (RUN_TYPES as readonly string[]).includes(runType)) f.runType = runType;
  const thinking = get("thinking");
  if (thinking && ["off", "on", "mixed", "default"].includes(thinking)) f.thinking = thinking;
  const validity = get("validity");
  if (validity && (VALIDITY as readonly string[]).includes(validity)) f.validity = validity;
  const gpu = get("gpu");
  if (gpu && gpu.trim().length >= 1 && gpu.length <= 60) f.gpu = gpu.trim().toLowerCase();
  const since = get("since");
  if (since) {
    const t = Date.parse(since);
    if (Number.isFinite(t)) f.since = t;
  }
  return f;
}

export function hasFilters(f: ResultFilters): boolean {
  return Object.values(f).some((v) => v !== undefined);
}

export interface FilterableRow {
  engine: string;
  suite: string;
  runType?: string;
  thinking: string;
  thinkingObserved?: string | null;
  validity: string;
  createdAt: string;
  hardware: { gpus: string[] };
}

export function matchesFilters(r: FilterableRow, f: ResultFilters): boolean {
  if (f.engine && r.engine !== f.engine) return false;
  if (f.suite && r.suite !== f.suite) return false;
  if (f.runType && (r.runType ?? "suite") !== f.runType) return false;
  if (f.thinking && (r.thinkingObserved ?? r.thinking) !== f.thinking) return false;
  if (f.validity && r.validity !== f.validity) return false;
  if (f.gpu && !r.hardware.gpus.some((g) => g.toLowerCase().includes(f.gpu!))) return false;
  if (f.since !== undefined) {
    const t = Date.parse(r.createdAt);
    if (!Number.isFinite(t) || t < f.since) return false;
  }
  return true;
}

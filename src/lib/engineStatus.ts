// One source of truth for "which engines are up": the servers that answer, what each engine is
// doing, what Anvil started and the state of each of its runs, from one detection sweep
// (`engines_snapshot`), shared by the Dashboard, Engines, the status bar, Home, Chat and
// Benchmarks. Before this, each page polled on its own clock (or not at all), and each poll
// asked four commands that each probed every port again.
//
// - One poll while anything is watching: every 10 seconds, every 1.5 seconds while an engine is
//   starting, paused while the window is hidden, and at once when the window gets focus again.
//   The machine's GPU and memory use (status bar) ride along, at most every 15 seconds.
// - After Launch, Start, Load or Stop, call `trackStarted` (or `trackStart`) or
//   `refreshEngines({ force: true })`: every view updates from the same answer.
// - A start is ready when Anvil's run reports `running`: its own process is alive and its
//   server reports the model it was started with (the rule lives in anvil-core
//   `engines::runstate`). A run that crashed settles the start at once, with why, before any
//   other server answering on the port can count as ready. A start that reused a server that
//   already served the model is never "starting".
import { t } from "./i18n";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { api, engineOpsApi, ENGINE_NAMES, type EngineKind, type EngineRun, type EngineStatus, type EnginesSnapshotView, type HardwareInfo, type PresenceView, type StartedEngine } from "./api";
import { errorText } from "./format";

export const IDLE_POLL_MS = 10_000;
export const STARTING_POLL_MS = 1_500;
/** How often the machine's GPU and memory use are read again. */
export const HARDWARE_POLL_MS = 15_000;
/** How long a start may take before Anvil says it is not answering (a big model loads slowly). */
export const START_TIMEOUT_MS = 180_000;
/** A focus or a newly mounted view refreshes only when the last answer is older than this. */
const FRESH_MS = 2_000;

export interface StartingEngine {
  /** This start's own id: two loads of the same engine (router loads) are tracked apart. */
  id: string;
  kind: EngineKind;
  /** Anvil's run key for this start (from `StartedEngine.profile`), when known: its run state
   *  decides when it is ready, or that it crashed. */
  key?: string | null;
  /** The address it was started on, when known (matched by port). */
  baseUrl: string | null;
  /** Ready only once a chat model is loaded, not just when the server answers. */
  wantModel: boolean;
  /** The model asked for (a path, file name, key or tag), matched by file name. */
  model?: string | null;
  since: number;
  deadline: number;
}

export interface StartTimeout {
  /** The start it settles (`StartingEngine.id`). */
  id: string;
  kind: EngineKind;
  message: string;
  /** The run exited before it was ready (shown as an error, not a wait). */
  crashed?: boolean;
  /** The run key, when known. */
  key?: string | null;
}

export type StartResult = "ready" | "timeout" | "crashed" | "stopped";

/** How a start settled, with why when it did not become ready. */
export interface StartSettled {
  result: StartResult;
  message?: string;
}

export interface EngineSnapshot {
  /** Servers that answer; `null` until the first answer. */
  detected: EngineStatus[] | null;
  /** What each engine is doing; `null` when unavailable. */
  presence: PresenceView | null;
  /** Engines Anvil started in this session. */
  started: StartedEngine[];
  /** Each run Anvil started (running, starting, stopped, crashed) and each external server;
   *  `null` until known. */
  runs: EngineRun[] | null;
  /** The machine's GPUs and memory, for the status bar; `null` until the first answer. */
  hardware: HardwareInfo | null;
  /** Why the last detection failed, if it did. */
  error: string | null;
  refreshing: boolean;
  updatedAt: number | null;
  starting: StartingEngine[];
  timedOut: StartTimeout[];
}

const EMPTY: EngineSnapshot = { detected: null, presence: null, started: [], runs: null, hardware: null, error: null, refreshing: false, updatedAt: null, starting: [], timedOut: [] };

let state: EngineSnapshot = EMPTY;
const listeners = new Set<() => void>();
let watchers = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let inflight: Promise<EngineSnapshot> | null = null;
let queued: Promise<EngineSnapshot> | null = null;
let windowHooked = false;
/** Bumped by a reset, so an answer that arrives after it is dropped. */
let generation = 0;
/** The backend has no `engines_snapshot` (an older build, or a test mock without it): use the
 *  separate commands. */
let snapshotMissing = false;
let hardwareAt = 0;
let hardwareInflight = false;
/** Who waits for each start, by start id. */
const waiters = new Map<string, ((r: StartSettled) => void)[]>();
let startSeq = 0;

/** Fields compared by value: a poll that brings the same answer keeps the old objects, so
 *  memos and selectors downstream see no change. */
const BY_VALUE: (keyof EngineSnapshot)[] = ["detected", "presence", "started", "runs", "hardware"];

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== "object" || typeof b !== "object") return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function set(patch: Partial<EngineSnapshot>) {
  const next: Partial<EngineSnapshot> = {};
  let changed = false;
  for (const k of Object.keys(patch) as (keyof EngineSnapshot)[]) {
    const v = patch[k];
    const same = BY_VALUE.includes(k) ? sameValue(state[k], v) : Object.is(state[k], v);
    if (same) continue;
    (next as Record<string, unknown>)[k] = v;
    changed = true;
  }
  if (!changed) return;
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export function getEngineSnapshot(): EngineSnapshot {
  return state;
}

export function subscribeEngines(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function portOf(url: string | null | undefined): string | null {
  const m = /:(\d+)(?:\/|$)/.exec(url ?? "");
  return m ? m[1] : null;
}

function samePort(a: string | null | undefined, b: string | null | undefined): boolean {
  return !a || !b || portOf(a) === portOf(b);
}

/** The last part of a model path, without `.gguf`, lowercased: how servers and Anvil name the
 *  same file (llama-server reports the path given to `-m`; KoboldCpp `koboldcpp/<stem>`). */
export function modelStem(id: string): string {
  const last = id.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? id;
  return last.toLowerCase().replace(/\.gguf$/, "").replace(/:latest$/, "");
}

function sameModelId(reported: string, wanted: string): boolean {
  const r = modelStem(reported);
  const w = modelStem(wanted);
  return r === w || r.replace(/:\d+$/, "") === w;
}

/** Whether a starting engine now answers (with a model, when one was asked for; with that model,
 *  when it is named). Used when there is no run of Anvil's to go by. Pure. */
export function engineReady(snap: Pick<EngineSnapshot, "presence" | "detected">, s: Pick<StartingEngine, "kind" | "baseUrl" | "wantModel" | "model">): boolean {
  const wanted = s.model?.trim() || null;
  const p = snap.presence?.engines.find((e) => e.kind === s.kind && e.server !== "off" && samePort(e.base_url, s.baseUrl));
  if (p) {
    if (!s.wantModel || p.server === "locked") return true;
    if (p.server !== "model_loaded") return false;
    return !wanted || p.loaded.some((m) => sameModelId(m.id, wanted));
  }
  const d = snap.detected?.find((e) => e.kind === s.kind && e.running && samePort(e.base_url, s.baseUrl));
  if (!d) return false;
  if (!s.wantModel) return true;
  if (d.models.length === 0 && !!d.note) return true;
  const loaded = d.models.filter((m) => m.loaded && !m.embedding);
  return wanted ? loaded.some((m) => sameModelId(m.id, wanted)) : loaded.length > 0;
}

/** The run of Anvil's a start is waiting for (the newest with that key). */
export function runFor(runs: EngineRun[] | null, key: string | null | undefined): EngineRun | null {
  if (!runs || !key) return null;
  const mine = runs.filter((r) => r.key === key);
  mine.sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""));
  return mine[0] ?? null;
}

/** What a start comes to, by the rules above, or `null` while it is still on its way. A crash is
 *  checked before readiness, so a server somebody else runs on the port never reads as this
 *  start being ready. Pure. */
export function startOutcome(snap: Pick<EngineSnapshot, "presence" | "detected" | "runs">, s: StartingEngine, now: number, askedAt = now): { result: StartResult; message?: string } | null {
  const name = ENGINE_NAMES[s.kind];
  if (s.key && snap.runs) {
    const run = runFor(snap.runs, s.key);
    if (run?.state === "crashed") {
      const last = run.last_lines.filter((l) => l.trim()).slice(-1)[0];
      return { result: "crashed", message: t("{name} stopped before it was ready: {exit_code}", { name, exit_code: run.note ?? last ?? t("exit code {exit_code}", { exit_code: run.exit_code ?? "unknown" }) }) };
    }
    if (run?.state === "stopped") {
      return run.note ? { result: "crashed", message: t("{name} stopped before it was ready: {note}", { name, note: run.note }) } : { result: "stopped" };
    }
    if (run?.state === "running") return { result: "ready" };
    if (!run) {
      // Anvil holds no run for it and nothing of it answers: it is gone, not starting. (Only
      // from an answer asked for after the start; an older one may predate its record.)
      if (engineReady(snap, s)) return { result: "ready" };
      if (askedAt < s.since) return null;
      return { result: "crashed", message: t("{name} is not running: Anvil holds no run for it and nothing answers on :{baseUrl}. Its console on the Engines page says why.", { name, baseUrl: portOf(s.baseUrl) ?? t("its port") }) };
    }
  } else if (engineReady(snap, s)) {
    return { result: "ready" };
  }
  if (now >= s.deadline) {
    return { result: "timeout", message: t("{name} was started but is not answering yet{wantModel}. It may still be loading; its console shows what it is doing.", { name, wantModel: s.wantModel ? t(" with a model loaded") : "" }) };
  }
  return null;
}

/** What the engine views show for a starting engine: "Starting", with the seconds so far. */
export function startingLabel(s: StartingEngine, now = Date.now()): string {
  const secs = Math.max(0, Math.round((now - s.since) / 1000));
  return s.wantModel ? t("Starting, loading the model ({secs} s)", { secs }) : t("Starting ({secs} s)", { secs });
}

function settleStarts(now: number, askedAt = now) {
  if (state.starting.length === 0) return;
  const still: StartingEngine[] = [];
  const timedOut = [...state.timedOut];
  for (const s of state.starting) {
    const out = startOutcome(state, s, now, askedAt);
    if (!out) {
      still.push(s);
      continue;
    }
    if (out.message && (out.result === "timeout" || out.result === "crashed")) {
      timedOut.push({ id: s.id, kind: s.kind, message: out.message, crashed: out.result === "crashed", key: s.key ?? null });
    }
    resolveWaiters(s.id, out);
  }
  if (still.length !== state.starting.length) set({ starting: still, timedOut });
}

function resolveWaiters(id: string, r: StartSettled) {
  const list = waiters.get(id) ?? [];
  waiters.delete(id);
  for (const w of list) w(r);
}

/** Whether an error means the command does not exist (an older backend, a mock without it). */
function missingCommand(e: unknown): boolean {
  const why = errorText(e).toLowerCase();
  return /not (found|a function)|unknown command|is not a function|cannot read properties of undefined/.test(why);
}

async function loadSeparately(gen: number): Promise<Partial<EngineSnapshot> | null> {
  const [detectRes, presenceRes, startedRes, runsRes] = await Promise.allSettled([
    Promise.resolve().then(() => api.enginesDetect()),
    Promise.resolve().then(() => engineOpsApi.presence()),
    Promise.resolve().then(() => api.enginesStarted()),
    Promise.resolve().then(() => api.engineRuns()),
  ]);
  if (gen !== generation) return null;
  const patch: Partial<EngineSnapshot> = {};
  if (detectRes.status === "fulfilled") {
    patch.detected = Array.isArray(detectRes.value) ? detectRes.value : [];
    patch.error = null;
  } else {
    patch.error = errorText(detectRes.reason);
    if (state.detected === null) patch.detected = [];
  }
  // Presence, the started list and the runs are best-effort: a failure keeps the last answer.
  if (presenceRes.status === "fulfilled" && presenceRes.value) patch.presence = presenceRes.value;
  if (startedRes.status === "fulfilled" && Array.isArray(startedRes.value)) patch.started = startedRes.value;
  if (runsRes.status === "fulfilled" && Array.isArray(runsRes.value)) patch.runs = runsRes.value;
  return patch;
}

function fromSnapshot(v: EnginesSnapshotView): Partial<EngineSnapshot> {
  const patch: Partial<EngineSnapshot> = { detected: Array.isArray(v.detected) ? v.detected : [], error: null };
  if (v.presence) patch.presence = v.presence;
  if (Array.isArray(v.started)) patch.started = v.started;
  if (Array.isArray(v.runs)) patch.runs = v.runs;
  return patch;
}

function refreshHardware(force = false) {
  if (hardwareInflight || (!force && hardwareAt && Date.now() - hardwareAt < HARDWARE_POLL_MS)) return;
  hardwareInflight = true;
  const gen = generation;
  Promise.resolve()
    .then(() => api.hardware())
    .then((h) => { if (gen === generation && h) { hardwareAt = Date.now(); set({ hardware: h }); } })
    .catch(() => { /* keep the last answer */ })
    .finally(() => { hardwareInflight = false; });
}

async function load(): Promise<EngineSnapshot> {
  const gen = generation;
  const askedAt = Date.now();
  set({ refreshing: true });
  refreshHardware();
  let patch: Partial<EngineSnapshot> | null = null;
  if (!snapshotMissing) {
    try {
      const v = await Promise.resolve().then(() => api.enginesSnapshot());
      if (gen !== generation) return state;
      patch = fromSnapshot(v);
    } catch (e) {
      if (gen !== generation) return state;
      if (missingCommand(e)) snapshotMissing = true;
      else patch = { error: errorText(e), ...(state.detected === null ? { detected: [] } : {}) };
    }
  }
  if (!patch) {
    patch = await loadSeparately(gen);
    if (!patch) return state;
  }
  set({ ...patch, refreshing: false, updatedAt: Date.now() });
  settleStarts(Date.now(), askedAt);
  return state;
}

/**
 * Ask every source again. Calls made while one is running share it; `force` waits for one that
 * starts after the call (so a Stop or a Load is reflected).
 */
export function refreshEngines(opts: { force?: boolean } = {}): Promise<EngineSnapshot> {
  if (inflight) {
    if (!opts.force) return inflight;
    if (!queued) {
      queued = inflight.catch(() => state).then(() => {
        queued = null;
        return refreshEngines();
      });
    }
    return queued;
  }
  const p: Promise<EngineSnapshot> = load().finally(() => {
    if (inflight !== p) return;
    inflight = null;
    schedule();
  });
  inflight = p;
  return p;
}

/** A detection made elsewhere (Chat, a benchmark start) updates every view too. It carries no
 *  runs, so it can make a start ready but never decide that one is gone. */
export function publishDetected(list: EngineStatus[]) {
  set({ detected: list, error: null, updatedAt: Date.now() });
  settleStarts(Date.now(), 0);
}

function hidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (watchers === 0 && state.starting.length === 0) return;
  // A hidden window does not poll unless something is starting; focus refreshes at once.
  if (hidden() && state.starting.length === 0) return;
  const ms = state.starting.length > 0 ? STARTING_POLL_MS : IDLE_POLL_MS;
  timer = setTimeout(() => { timer = null; void refreshEngines(); }, ms);
}

function onFocus() {
  if (hidden()) return;
  if (!state.updatedAt || Date.now() - state.updatedAt > FRESH_MS) void refreshEngines();
  else schedule();
}

function hookWindow() {
  if (windowHooked || typeof window === "undefined") return;
  windowHooked = true;
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onFocus);
}

type TrackOpts = { key?: string | null; baseUrl?: string | null; wantModel?: boolean; model?: string | null; timeoutMs?: number };

/**
 * Mark an engine as starting: views show "Starting" with the time so far, and the poll runs
 * every 1.5 seconds until its run is ready, crashes, or `START_TIMEOUT_MS` passes. Each start
 * gets an id of its own, so two loads into one llama.cpp router settle apart; `done` resolves
 * with how this start settled and why. Prefer `trackStartedDetailed`, which skips a start that
 * reused a running server.
 */
export function trackStartDetailed(kind: EngineKind, opts: TrackOpts = {}): { id: string; done: Promise<StartSettled> } {
  const now = Date.now();
  startSeq += 1;
  const key = opts.key ?? null;
  const id = `${key ?? kind}#${now}-${startSeq}`;
  const entry: StartingEngine = { id, kind, key, baseUrl: opts.baseUrl ?? null, wantModel: !!opts.wantModel, model: opts.model ?? null, since: now, deadline: now + (opts.timeoutMs ?? START_TIMEOUT_MS) };
  // Starting the same thing again replaces its earlier start and clears its earlier failure;
  // other starts of the engine (another model loading into the router) are left alone.
  const same = (x: { kind: EngineKind; key?: string | null; model?: string | null }) => x.kind === kind && (x.key ?? null) === key && ("model" in x ? (x.model ?? null) === entry.model : true);
  const replaced = state.starting.filter(same);
  set({ starting: [...state.starting.filter((x) => !same(x)), entry], timedOut: state.timedOut.filter((x) => !(x.kind === kind && (x.key ?? null) === key)) });
  const done = new Promise<StartSettled>((resolve) => waiters.set(id, [resolve]));
  // Whoever waited for a replaced start follows the new one.
  for (const r of replaced) {
    const list = waiters.get(r.id) ?? [];
    waiters.delete(r.id);
    waiters.set(id, [...(waiters.get(id) ?? []), ...list]);
  }
  void refreshEngines({ force: true });
  return { id, done };
}

/** `trackStartDetailed`, resolving with the result only. */
export function trackStart(kind: EngineKind, opts: TrackOpts = {}): Promise<StartResult> {
  return trackStartDetailed(kind, opts).done.then((r) => r.result);
}

type Started = Pick<StartedEngine, "engine" | "profile" | "base_url" | "reused" | "pid">;
type StartedOpts = { wantModel?: boolean; model?: string | null; timeoutMs?: number };

/**
 * Follow what a start command returned: a start that reused a server already serving the model
 * is ready at once (no "Starting", no polling); anything else is tracked by its run key.
 * `done` resolves with how it settled and why.
 */
export function trackStartedDetailed(started: Started, opts: StartedOpts = {}): { id: string | null; done: Promise<StartSettled> } {
  if (started.reused) {
    void refreshEngines({ force: true });
    return { id: null, done: Promise.resolve({ result: "ready" }) };
  }
  // LM Studio's server is not a process of Anvil's (no pid): its run has no "starting" to go by,
  // so it is ready when the server reports the model.
  const key = started.pid != null && started.profile ? started.profile : null;
  return trackStartDetailed(started.engine, { key, baseUrl: started.base_url, ...opts });
}

/** `trackStartedDetailed`, resolving with the result only. */
export function trackStarted(started: Started, opts: StartedOpts = {}): Promise<StartResult> {
  return trackStartedDetailed(started, opts).done.then((r) => r.result);
}

export function isStarting(kind: EngineKind): boolean {
  return state.starting.some((s) => s.kind === kind);
}

/** Dismiss one start's failure (by its id), or every failure of an engine kind. */
export function dismissTimeout(idOrKind: string) {
  set({ timedOut: state.timedOut.filter((x) => x.id !== idOrKind && x.kind !== idOrKind) });
}

// One clock for the ages the engine views show ("checked 3 s ago", "Starting (12 s)", uptime):
// a single one-second tick shared by every view that shows one, running only while one does.
// It asks nothing; only the poll above asks the engines.
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | null = null;
let clockNow = Date.now();

function subscribeClock(l: () => void): () => void {
  clockListeners.add(l);
  if (!clockTimer) {
    clockNow = Date.now();
    clockTimer = setInterval(() => {
      clockNow = Date.now();
      for (const x of [...clockListeners]) x();
    }, 1000);
  }
  return () => {
    clockListeners.delete(l);
    if (clockListeners.size === 0 && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

const noSubscribe = () => () => { /* nothing to unsubscribe */ };
const readClock = () => clockNow;

/** The current time from the shared clock, ticking every second while `on`. */
export function useClock(on = true): number {
  return useSyncExternalStore(on ? subscribeClock : noSubscribe, readClock, readClock);
}

/** "Checked 3 s ago" for the shared state's last answer, or "Checking" before the first. Pure. */
export function checkedAgo(updatedAt: number | null, now: number): string {
  if (!updatedAt) return t("Checking");
  const s = Math.max(0, Math.round((now - updatedAt) / 1000));
  return s < 60 ? t("Checked {s} s ago", { s }) : t("Checked {s} min ago", { s: Math.floor(s / 60) });
}

/** Anvil's runs that hold a server now (running or starting), newest first, then the servers
 *  Anvil did not start: the "Running now" table. Pure. */
export function liveRuns(runs: EngineRun[] | null): EngineRun[] {
  const live = (runs ?? []).filter((r) => r.state === "running" || r.state === "starting" || r.state === "external");
  return [...live].sort((a, b) => Number(a.state === "external") - Number(b.state === "external") || (b.started_at ?? "").localeCompare(a.started_at ?? ""));
}

/**
 * The shared engine state, kept fresh while the calling view is mounted (`watch: false` reads
 * it without polling). A view that mounts refreshes when the last answer is older than 2 s.
 */
export function useEngineStatus(opts: { watch?: boolean } = {}): EngineSnapshot {
  const watch = opts.watch ?? true;
  const snap = useSyncExternalStore(subscribeEngines, getEngineSnapshot, getEngineSnapshot);
  useEffect(() => {
    if (!watch) return;
    watchers += 1;
    hookWindow();
    if (!state.updatedAt || Date.now() - state.updatedAt > FRESH_MS) void refreshEngines();
    else schedule();
    return () => {
      watchers -= 1;
      if (watchers === 0) schedule();
    };
  }, [watch]);
  return snap;
}

/**
 * One slice of the shared engine state. The view re-renders only when the slice changes
 * (compared with `Object.is`; the store keeps unchanged answers as the same objects), not on
 * every poll. Keeps the poll running while mounted only with `watch: true`.
 */
export function useEngineSlice<T>(select: (s: EngineSnapshot) => T, opts: { watch?: boolean } = {}): T {
  const watch = opts.watch ?? false;
  const selectRef = useRef(select);
  selectRef.current = select;
  const read = () => selectRef.current(state);
  const value = useSyncExternalStore(subscribeEngines, read, read);
  useEffect(() => {
    if (!watch) return;
    watchers += 1;
    hookWindow();
    if (!state.updatedAt || Date.now() - state.updatedAt > FRESH_MS) void refreshEngines();
    else schedule();
    return () => {
      watchers -= 1;
      if (watchers === 0) schedule();
    };
  }, [watch]);
  return value;
}

/** Back to the empty state, for tests (`src/test/setup.ts` calls it after each test). */
export function resetEngineStatus() {
  if (timer) clearTimeout(timer);
  timer = null;
  inflight = null;
  queued = null;
  watchers = 0;
  waiters.clear();
  startSeq = 0;
  generation += 1;
  snapshotMissing = false;
  hardwareAt = 0;
  hardwareInflight = false;
  state = EMPTY;
  for (const l of listeners) l();
}

// The test setup resets the store without importing it (importing it there would load the real
// api module before a test file mocks it).
(globalThis as { __anvilResetEngineStatus?: () => void }).__anvilResetEngineStatus = resetEngineStatus;

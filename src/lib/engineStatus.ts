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
import { useEffect, useSyncExternalStore } from "react";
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
  kind: EngineKind;
  message: string;
  /** The run exited before it was ready (shown as an error, not a wait). */
  crashed?: boolean;
  /** The run key, when known. */
  key?: string | null;
}

export type StartResult = "ready" | "timeout" | "crashed" | "stopped";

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
const waiters = new Map<EngineKind, ((r: StartResult) => void)[]>();

function set(patch: Partial<EngineSnapshot>) {
  state = { ...state, ...patch };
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
      return { result: "crashed", message: `${name} stopped before it was ready: ${run.note ?? last ?? `exit code ${run.exit_code ?? "unknown"}`}` };
    }
    if (run?.state === "stopped") {
      return run.note ? { result: "crashed", message: `${name} stopped before it was ready: ${run.note}` } : { result: "stopped" };
    }
    if (run?.state === "running") return { result: "ready" };
    if (!run) {
      // Anvil holds no run for it and nothing of it answers: it is gone, not starting. (Only
      // from an answer asked for after the start; an older one may predate its record.)
      if (engineReady(snap, s)) return { result: "ready" };
      if (askedAt < s.since) return null;
      return { result: "crashed", message: `${name} is not running: Anvil holds no run for it and nothing answers on :${portOf(s.baseUrl) ?? "its port"}. Its console on the Engines page says why.` };
    }
  } else if (engineReady(snap, s)) {
    return { result: "ready" };
  }
  if (now >= s.deadline) {
    return { result: "timeout", message: `${name} was started but is not answering yet${s.wantModel ? " with a model loaded" : ""}. It may still be loading; its console shows what it is doing.` };
  }
  return null;
}

/** What the engine views show for a starting engine: "Starting", with the seconds so far. */
export function startingLabel(s: StartingEngine, now = Date.now()): string {
  const secs = Math.max(0, Math.round((now - s.since) / 1000));
  return s.wantModel ? `Starting, loading the model (${secs} s)` : `Starting (${secs} s)`;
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
      timedOut.push({ kind: s.kind, message: out.message, crashed: out.result === "crashed", key: s.key ?? null });
    }
    resolveWaiters(s.kind, out.result);
  }
  if (still.length !== state.starting.length) set({ starting: still, timedOut });
}

function resolveWaiters(kind: EngineKind, r: StartResult) {
  const list = waiters.get(kind) ?? [];
  waiters.delete(kind);
  for (const w of list) w(r);
}

/** Whether an error means the command does not exist (an older backend, a mock without it). */
function missingCommand(e: unknown): boolean {
  const t = errorText(e).toLowerCase();
  return /not (found|a function)|unknown command|is not a function|cannot read properties of undefined/.test(t);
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

/**
 * Mark an engine as starting: views show "Starting" with the time so far, and the poll runs
 * every 1.5 seconds until its run is ready, crashes, or `START_TIMEOUT_MS` passes. Resolves with
 * which came first. Prefer `trackStarted`, which skips a start that reused a running server.
 */
export function trackStart(kind: EngineKind, opts: { key?: string | null; baseUrl?: string | null; wantModel?: boolean; model?: string | null; timeoutMs?: number } = {}): Promise<StartResult> {
  const now = Date.now();
  const entry: StartingEngine = { kind, key: opts.key ?? null, baseUrl: opts.baseUrl ?? null, wantModel: !!opts.wantModel, model: opts.model ?? null, since: now, deadline: now + (opts.timeoutMs ?? START_TIMEOUT_MS) };
  set({ starting: [...state.starting.filter((s) => s.kind !== kind), entry], timedOut: state.timedOut.filter((t) => t.kind !== kind) });
  const done = new Promise<StartResult>((resolve) => waiters.set(kind, [...(waiters.get(kind) ?? []), resolve]));
  void refreshEngines({ force: true });
  return done;
}

/**
 * Follow what a start command returned: a start that reused a server already serving the model
 * is ready at once (no "Starting", no polling); anything else is tracked by its run key.
 */
export function trackStarted(started: Pick<StartedEngine, "engine" | "profile" | "base_url" | "reused" | "pid">, opts: { wantModel?: boolean; model?: string | null; timeoutMs?: number } = {}): Promise<StartResult> {
  if (started.reused) {
    void refreshEngines({ force: true });
    return Promise.resolve("ready");
  }
  // LM Studio's server is not a process of Anvil's (no pid): its run has no "starting" to go by,
  // so it is ready when the server reports the model.
  const key = started.pid != null && started.profile ? started.profile : null;
  return trackStart(started.engine, { key, baseUrl: started.base_url, ...opts });
}

export function isStarting(kind: EngineKind): boolean {
  return state.starting.some((s) => s.kind === kind);
}

export function dismissTimeout(kind: EngineKind) {
  set({ timedOut: state.timedOut.filter((t) => t.kind !== kind) });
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

const noSubscribe = () => () => {};
const readClock = () => clockNow;

/** The current time from the shared clock, ticking every second while `on`. */
export function useClock(on = true): number {
  return useSyncExternalStore(on ? subscribeClock : noSubscribe, readClock, readClock);
}

/** "Checked 3 s ago" for the shared state's last answer, or "Checking" before the first. Pure. */
export function checkedAgo(updatedAt: number | null, now: number): string {
  if (!updatedAt) return "Checking";
  const s = Math.max(0, Math.round((now - updatedAt) / 1000));
  return s < 60 ? `Checked ${s} s ago` : `Checked ${Math.floor(s / 60)} min ago`;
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

/** Back to the empty state, for tests (`src/test/setup.ts` calls it after each test). */
export function resetEngineStatus() {
  if (timer) clearTimeout(timer);
  timer = null;
  inflight = null;
  queued = null;
  watchers = 0;
  waiters.clear();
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

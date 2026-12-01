// One source of truth for "which engines are up": the servers that answer (`engines_detect`),
// what each engine is doing (`engines_presence`) and what Anvil started (`engines_started`),
// fetched together and shared by the Dashboard, Engines, the status bar, Home, Chat and
// Benchmarks. Before this, each page polled on its own clock (or not at all), so the Dashboard
// could say an engine was running while Engines still showed the state from when it opened.
//
// - One poll while anything is watching: every 10 seconds, every 1.5 seconds while an engine is
//   starting, paused while the window is hidden, and at once when the window gets focus again.
// - After Launch, Start, Load or Stop, call `trackStart` or `refreshEngines({ force: true })`:
//   every view updates from the same answer.
// - `trackStart` marks an engine as starting until its server answers (and, when a model was
//   asked for, reports a model loaded), or until a timeout; a second press can check
//   `isStarting` instead of starting it twice.
import { useEffect, useSyncExternalStore } from "react";
import { api, engineOpsApi, ENGINE_NAMES, type EngineKind, type EngineStatus, type PresenceView, type StartedEngine } from "./api";
import { errorText } from "./format";

export const IDLE_POLL_MS = 10_000;
export const STARTING_POLL_MS = 1_500;
/** How long a start may take before Anvil says it is not answering (a big model loads slowly). */
export const START_TIMEOUT_MS = 180_000;
/** A focus or a newly mounted view refreshes only when the last answer is older than this. */
const FRESH_MS = 2_000;

export interface StartingEngine {
  kind: EngineKind;
  /** The address it was started on, when known (matched by port). */
  baseUrl: string | null;
  /** Ready only once a chat model is loaded, not just when the server answers. */
  wantModel: boolean;
  since: number;
  deadline: number;
}

export interface StartTimeout {
  kind: EngineKind;
  message: string;
}

export interface EngineSnapshot {
  /** Servers that answer; `null` until the first answer. */
  detected: EngineStatus[] | null;
  /** What each engine is doing; `null` when unavailable. */
  presence: PresenceView | null;
  /** Engines Anvil started in this session. */
  started: StartedEngine[];
  /** Why the last detection failed, if it did. */
  error: string | null;
  refreshing: boolean;
  updatedAt: number | null;
  starting: StartingEngine[];
  timedOut: StartTimeout[];
}

const EMPTY: EngineSnapshot = { detected: null, presence: null, started: [], error: null, refreshing: false, updatedAt: null, starting: [], timedOut: [] };

let state: EngineSnapshot = EMPTY;
const listeners = new Set<() => void>();
let watchers = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let inflight: Promise<EngineSnapshot> | null = null;
let queued: Promise<EngineSnapshot> | null = null;
let windowHooked = false;
/** Bumped by a reset, so an answer that arrives after it is dropped. */
let generation = 0;
const waiters = new Map<EngineKind, ((r: "ready" | "timeout") => void)[]>();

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

function portOf(url: string | null | undefined): string | null {
  const m = /:(\d+)(?:\/|$)/.exec(url ?? "");
  return m ? m[1] : null;
}

function samePort(a: string | null | undefined, b: string | null | undefined): boolean {
  return !a || !b || portOf(a) === portOf(b);
}

/** Whether a starting engine now answers (with a model, when one was asked for). Pure. */
export function engineReady(snap: Pick<EngineSnapshot, "presence" | "detected">, s: Pick<StartingEngine, "kind" | "baseUrl" | "wantModel">): boolean {
  const p = snap.presence?.engines.find((e) => e.kind === s.kind && e.server !== "off" && samePort(e.base_url, s.baseUrl));
  if (p) return !s.wantModel || p.server === "model_loaded" || p.server === "locked";
  const d = snap.detected?.find((e) => e.kind === s.kind && e.running && samePort(e.base_url, s.baseUrl));
  if (!d) return false;
  return !s.wantModel || d.models.some((m) => m.loaded && !m.embedding) || (d.models.length === 0 && !!d.note);
}

/** What the engine views show for a starting engine: "Starting", with the seconds so far. */
export function startingLabel(s: StartingEngine, now = Date.now()): string {
  const secs = Math.max(0, Math.round((now - s.since) / 1000));
  return s.wantModel ? `Starting, loading the model (${secs} s)` : `Starting (${secs} s)`;
}

function settleStarts(now: number) {
  if (state.starting.length === 0) return;
  const still: StartingEngine[] = [];
  const timedOut = [...state.timedOut];
  for (const s of state.starting) {
    if (engineReady(state, s)) {
      resolveWaiters(s.kind, "ready");
    } else if (now >= s.deadline) {
      timedOut.push({ kind: s.kind, message: `${ENGINE_NAMES[s.kind]} was started but is not answering yet${s.wantModel ? " with a model loaded" : ""}. It may still be loading; its console shows what it is doing.` });
      resolveWaiters(s.kind, "timeout");
    } else {
      still.push(s);
    }
  }
  if (still.length !== state.starting.length) set({ starting: still, timedOut });
}

function resolveWaiters(kind: EngineKind, r: "ready" | "timeout") {
  const list = waiters.get(kind) ?? [];
  waiters.delete(kind);
  for (const w of list) w(r);
}

async function load(): Promise<EngineSnapshot> {
  const gen = generation;
  set({ refreshing: true });
  const [detectRes, presenceRes, startedRes] = await Promise.allSettled([
    Promise.resolve().then(() => api.enginesDetect()),
    Promise.resolve().then(() => engineOpsApi.presence()),
    Promise.resolve().then(() => api.enginesStarted()),
  ]);
  if (gen !== generation) return state;
  const patch: Partial<EngineSnapshot> = { refreshing: false, updatedAt: Date.now() };
  if (detectRes.status === "fulfilled") {
    patch.detected = Array.isArray(detectRes.value) ? detectRes.value : [];
    patch.error = null;
  } else {
    patch.error = errorText(detectRes.reason);
    if (state.detected === null) patch.detected = [];
  }
  // Presence and the started list are best-effort: a failure keeps the last answer.
  if (presenceRes.status === "fulfilled" && presenceRes.value) patch.presence = presenceRes.value;
  if (startedRes.status === "fulfilled" && Array.isArray(startedRes.value)) patch.started = startedRes.value;
  set(patch);
  settleStarts(Date.now());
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

/** A detection made elsewhere (Chat, a benchmark start) updates every view too. */
export function publishDetected(list: EngineStatus[]) {
  set({ detected: list, error: null, updatedAt: Date.now() });
  settleStarts(Date.now());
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
 * every 1.5 seconds until it answers or `START_TIMEOUT_MS` passes. Resolves with which came first.
 */
export function trackStart(kind: EngineKind, opts: { baseUrl?: string | null; wantModel?: boolean; timeoutMs?: number } = {}): Promise<"ready" | "timeout"> {
  const now = Date.now();
  const entry: StartingEngine = { kind, baseUrl: opts.baseUrl ?? null, wantModel: !!opts.wantModel, since: now, deadline: now + (opts.timeoutMs ?? START_TIMEOUT_MS) };
  set({ starting: [...state.starting.filter((s) => s.kind !== kind), entry], timedOut: state.timedOut.filter((t) => t.kind !== kind) });
  const done = new Promise<"ready" | "timeout">((resolve) => waiters.set(kind, [...(waiters.get(kind) ?? []), resolve]));
  void refreshEngines({ force: true });
  return done;
}

export function isStarting(kind: EngineKind): boolean {
  return state.starting.some((s) => s.kind === kind);
}

export function dismissTimeout(kind: EngineKind) {
  set({ timedOut: state.timedOut.filter((t) => t.kind !== kind) });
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
  state = EMPTY;
  for (const l of listeners) l();
}

// The test setup resets the store without importing it (importing it there would load the real
// api module before a test file mocks it).
(globalThis as { __anvilResetEngineStatus?: () => void }).__anvilResetEngineStatus = resetEngineStatus;

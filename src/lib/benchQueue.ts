// The benchmark queue: runs saved from the Benchmarks form, run one after another, possibly on
// different engines, optionally from a set time. It lives outside the page so a queue keeps going
// when the user opens another page, and it is saved in localStorage so the list survives a
// restart (a queue that was running comes back stopped: nothing starts without the user).
//
// - Runs are strictly one at a time: two engines answering at once would skew both results.
// - Before each run the engines are detected again. A run whose engine is not answering, or whose
//   model the engine no longer lists, is skipped with a reason and the queue goes on.
// - Between runs the queue waits `cooldownSec` so the GPU clocks and temperature settle.
// - Hosted quality runs are not queued: their API key is never stored.
import { useSyncExternalStore } from "react";
import {
  api,
  benchApi,
  ENGINE_NAMES,
  type BenchRunType,
  type EngineKind,
  type EngineStatus,
  type JobDoneEvent,
  type Profile,
  type Thinking,
} from "./api";
import { errorText } from "./format";
import { benchable, sameServer } from "../components/bench/startLogic";
import { t } from "./i18n";

export interface QueueItemSpec {
  runType: BenchRunType;
  engine: EngineKind;
  baseUrl: string;
  model: string;
  /** For the speed suite and the thinking pair. */
  suite: string | null;
  /** Ignored when a profile is set (thinking comes from the profile) and for the thinking pair. */
  thinking: Thinking;
  /** Profile name, looked up again when the run starts. */
  profile: string | null;
  levels: number[] | null;
  agentTurns: number | null;
  /** Code check only; queues saved before it existed have none. */
  passes?: number | null;
  label: string | null;
}

export type QueueItemState = "pending" | "running" | "done" | "failed" | "skipped" | "cancelled";

export interface QueueItem extends QueueItemSpec {
  id: string;
  state: QueueItemState;
  /** The finished message, the error, or why it was skipped. */
  note: string | null;
  /** Result ids written by this run (comma-separated in the job's value). */
  resultIds: string[];
  job: number | null;
}

export type QueuePhase = "idle" | "waiting" | "running" | "cooldown";

export interface QueueState {
  items: QueueItem[];
  phase: QueuePhase;
  /** Epoch ms when a scheduled queue starts (phase "waiting"). */
  startAt: number | null;
  /** Epoch ms when the cool-down ends (phase "cooldown"). */
  cooldownUntil: number | null;
  cooldownSec: number;
  /** The job of the run in progress, for the live view. */
  currentJob: number | null;
  loadedOnly: boolean;
  stopOnIssue: boolean;
  pauseRequested: boolean;
  error: string | null;
}

const STORAGE_KEY = "anvil.benchQueue.v1";
export const DEFAULT_COOLDOWN_SEC = 30;

export const ROUND_LIMIT = 100;
const EMPTY: QueueState = {
  loadedOnly: false,
  stopOnIssue: false,
  pauseRequested: false,
  error: null,
  items: [],
  phase: "idle",
  startAt: null,
  cooldownUntil: null,
  cooldownSec: DEFAULT_COOLDOWN_SEC,
  currentJob: null,
};

let seq = 0;
let state: QueueState = load();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let unlisten: (() => void) | null = null;
let epoch = 0;
const earlyResults = new Map<number, JobDoneEvent>();
// A run left "running" by a reload: find out whether it still runs.
if (state.items.some((i) => i.state === "running")) void Promise.resolve().then(reattach);

/** Old queues may lack result IDs. Reject malformed input instead of silently changing a workload. */
function restoredItems(raw: unknown): QueueItem[] {
  if (!Array.isArray(raw)) return [];
  const ids = new Set<string>();
  const items: QueueItem[] = [];
  const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
  let following = false;
  for (const r of raw as QueueItem[]) {
    if (!r || typeof r.id !== "string" || !r.id || ids.has(r.id)) continue;
    if (!["suite", "multi-agent", "parallel-sweep", "thinking-pair", "quality", "tool-check", "code-check"].includes(r.runType)) continue;
    if (!["pending", "running", "done", "failed", "skipped", "cancelled"].includes(r.state)) continue;
    if (
      !["on", "off", "default"].includes(r.thinking) ||
      typeof r.engine !== "string" ||
      !Object.prototype.hasOwnProperty.call(ENGINE_NAMES, r.engine)
    )
      continue;
    if (typeof r.model !== "string" || !r.model || typeof r.baseUrl !== "string" || !safeServer(r.baseUrl)) continue;
    if ([r.suite, r.profile, r.label].some((v) => v != null && typeof v !== "string")) continue;
    if ([r.agentTurns, r.passes].some((v) => v != null && !positive(v))) continue;
    if (r.levels != null && (!Array.isArray(r.levels) || !r.levels.every(positive))) continue;
    ids.add(r.id);
    const item = pendingItem(r);
    item.id = r.id;
    item.state = r.state;
    item.note = typeof r.note === "string" ? r.note : null;
    item.resultIds = Array.isArray(r.resultIds) ? r.resultIds.filter((id) => typeof id === "string" && id) : [];
    // Job numbers are process-local. Only a still-running job can be reattached.
    if (r.state === "running") {
      if (!following && r.job != null && Number.isSafeInteger(r.job) && r.job >= 0) {
        item.job = r.job;
        following = true;
      } else {
        item.state = "pending";
        item.note = t("Interrupted when Anvil closed");
      }
    }
    items.push(item);
  }
  return items;
}

function safeServer(value: string) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function load(): QueueState {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return EMPTY;
    const saved = JSON.parse(raw) as Partial<QueueState>;
    const items = restoredItems(saved.items);
    return {
      ...EMPTY,
      loadedOnly: saved.loadedOnly === true,
      stopOnIssue: saved.stopOnIssue === true,
      pauseRequested: saved.pauseRequested === true && items.some((i) => i.state === "running" && i.job != null),
      cooldownSec: typeof saved.cooldownSec === "number" ? Math.max(0, Math.min(600, Math.round(saved.cooldownSec))) : DEFAULT_COOLDOWN_SEC,
      items,
    };
  } catch {
    return EMPTY;
  }
}

function save() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        items: state.items.filter((i) => safeServer(i.baseUrl)).map((i) => (i.state === "running" ? i : { ...i, job: null })),
        cooldownSec: state.cooldownSec,
        loadedOnly: state.loadedOnly,
        stopOnIssue: state.stopOnIssue,
        pauseRequested: state.pauseRequested,
      }),
    );
  } catch {
    // storage full or unavailable: the queue still works for this session
  }
}

function set(patch: Partial<QueueState>) {
  state = { ...state, ...patch };
  save();
  listeners.forEach((l) => l());
}

function patchItem(id: string, patch: Partial<QueueItem>) {
  set({ items: state.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) });
}

function clearTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** After a load: follow a run that is still going in the backend (a webview reload), or put it
 *  back to pending when it is not (Anvil was closed). Called once at start-up. */
export async function reattach(): Promise<void> {
  const running = state.items.find((i) => i.state === "running");
  if (!running) return;
  const session = ++epoch;
  set({ phase: "running", currentJob: running.job });
  if (!(await listen(session)) || session !== epoch) return;
  let active: number | null = null;
  try {
    active = (await api.benchActive?.()) ?? null;
  } catch {
    active = null;
  }
  const still = state.items.find((i) => i.id === running.id && i.state === "running");
  if (!still || session !== epoch) return;
  if (active == null || active !== still.job) {
    set({ phase: "idle", currentJob: null, pauseRequested: false });
    patchItem(still.id, { state: "pending", job: null, note: t("Interrupted when Anvil closed") });
  }
}

export function getQueue(): QueueState {
  return state;
}

export function subscribeQueue(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useBenchQueue(): QueueState {
  return useSyncExternalStore(subscribeQueue, getQueue, getQueue);
}

export function isQueueActive(s: QueueState = state): boolean {
  return s.phase !== "idle";
}

/** A short line for a queued run: "Speed suite (quick), LM Studio, qwen3.6-35b-a3b, thinking off". */
export function describeItem(i: QueueItemSpec, runTypeName?: string): string {
  const type = runTypeName ?? i.runType;
  const suite = i.suite && (i.runType === "suite" || i.runType === "thinking-pair") ? ` (${i.suite})` : "";
  const levels = i.levels && (i.runType === "parallel-sweep" || i.runType === "multi-agent") ? ` (${i.levels.join(", ")})` : "";
  const thinking = i.runType === "thinking-pair" ? "" : i.profile ? t(", profile {profile}", { profile: i.profile }) : t(", thinking {thinking}", { thinking: t(i.thinking) });
  return `${type}${suite}${levels}, ${ENGINE_NAMES[i.engine] ?? i.engine}, ${i.model}${thinking}`;
}

function pendingItem(spec: QueueItemSpec): QueueItem {
  // Copy only allowed inputs, never jobs, result references or credentials.
  const { runType, engine, baseUrl, model, suite, thinking, profile, levels, agentTurns, passes, label } = spec;
  return {
    runType,
    engine,
    baseUrl,
    model,
    suite,
    thinking,
    profile,
    levels: levels?.slice() ?? null,
    agentTurns,
    passes,
    label,
    id: `q${Date.now().toString(36)}${(seq++).toString(36)}`,
    state: "pending",
    note: null,
    resultIds: [],
    job: null,
  };
}

export function addToQueue(spec: QueueItemSpec): QueueItem {
  const item = pendingItem(spec);
  set({ items: [...state.items, item] });
  return item;
}

/** Copy just the settings, keeping the original and its results. */
export function copyRun(id: string) {
  const source = state.items.find((i) => i.id === id);
  if (source && !isQueueActive()) addToQueue(source);
}

/** The current pending block is round one. Reversing every other block balances order effects. */
export function planRounds(rounds: number, alternate: boolean) {
  const block = state.items.filter((i) => i.state === "pending");
  if (isQueueActive() || !block.length || !Number.isInteger(rounds) || rounds < 2 || rounds > 10 || block.length * rounds > ROUND_LIMIT)
    return;
  const items = state.items.slice();
  for (let round = 2; round <= rounds; round++) {
    if (alternate) block.reverse();
    items.push(...block.map(pendingItem));
  }
  set({ items });
}

export function setQueuePolicy(policy: Partial<Pick<QueueState, "loadedOnly" | "stopOnIssue">>) {
  if (!isQueueActive()) set(policy);
}

export function pauseAfterRun(pauseRequested: boolean) {
  if (state.phase === "running") set({ pauseRequested });
}

export function removeFromQueue(id: string) {
  const item = state.items.find((i) => i.id === id);
  if (!item || item.state === "running") return;
  set({ items: state.items.filter((i) => i.id !== id) });
  if (isQueueActive() && !state.items.some((i) => i.state === "running" || i.state === "pending")) void stopQueue();
}

/** Move a pending run up (-1) or down (+1) among the runs. */
export function moveInQueue(id: string, delta: -1 | 1) {
  const idx = state.items.findIndex((i) => i.id === id);
  const to = idx + delta;
  if (idx < 0 || to < 0 || to >= state.items.length) return;
  const items = [...state.items];
  [items[idx], items[to]] = [items[to], items[idx]];
  set({ items });
}

/** Remove finished, failed, skipped and cancelled runs. */
export function clearFinished() {
  set({ items: state.items.filter((i) => i.state === "pending" || i.state === "running") });
}

/** Put every run that did not finish back to pending, to run the queue again. */
export function resetQueue() {
  if (isQueueActive()) return;
  set({ items: state.items.map((i) => (i.state === "done" ? i : { ...i, state: "pending", note: null, job: null, resultIds: [] })) });
}

export function setCooldown(sec: number) {
  set({ cooldownSec: Math.max(0, Math.min(600, Math.round(sec) || 0)) });
}

/** The next "HH:MM" in local time, today or tomorrow, as epoch ms. */
export function nextTimeOfDay(hhmm: string, now: number = Date.now()): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  const d = new Date(now);
  d.setHours(h, min, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** Start the queue now, or at `startAt` (epoch ms). */
export async function startQueue(startAt: number | null = null): Promise<void> {
  if (isQueueActive() || !state.items.some((i) => i.state === "pending")) return;
  const session = ++epoch;
  set({ phase: "running", error: null, pauseRequested: false });
  if (!(await listen(session)) || session !== epoch) return;
  if (startAt && startAt > Date.now()) {
    set({ phase: "waiting", startAt });
    clearTimer();
    timer = setTimeout(() => void runNext(), startAt - Date.now());
    return;
  }
  void runNext();
}

/** Stop the queue: cancels the run in progress and keeps the rest pending. */
export async function stopQueue(): Promise<void> {
  ++epoch;
  earlyResults.clear();
  clearTimer();
  const running = state.items.find((i) => i.state === "running");
  set({ phase: "idle", pauseRequested: false, startAt: null, cooldownUntil: null, currentJob: null });
  if (running) {
    patchItem(running.id, { state: "cancelled", note: t("Stopped") });
    if (running.job != null)
      await api.jobCancel(running.job).catch(() => {
        /* ignore: the run may have ended already */
      });
  }
}

async function listen(session: number): Promise<boolean> {
  if (unlisten) return true;
  try {
    const dispose = await api.onJobDone(onDone);
    if (epoch !== session) {
      dispose();
      return false;
    }
    unlisten = dispose;
    return true;
  } catch (e) {
    if (session === epoch) {
      set({
        phase: "idle",
        currentJob: null,
        pauseRequested: false,
        error: t("Cannot follow benchmark progress: {e}", { e: errorText(e) }),
        items: state.items.map((i) =>
          i.state === "running" ? { ...i, state: "failed", note: t("Lost contact with a running job. Check its status before retrying.") } : i,
        ),
      });
    }
    return false;
  }
}

function pauseIfRequested(issue: boolean) {
  if (!state.pauseRequested && !(issue && state.stopOnIssue)) return false;
  set({ phase: "idle", currentJob: null, pauseRequested: false });
  return true;
}

function onDone(e: JobDoneEvent) {
  if (e.kind !== "bench") return;
  const item = state.items.find((i) => i.state === "running");
  if (!item) return;
  // A fast failure may be delivered before the launch IPC returns the job id.
  if (item.job == null) {
    earlyResults.set(e.job, e);
    return;
  }
  if (item.job !== e.job) return;
  patchItem(item.id, { state: e.ok ? "done" : "failed", note: e.message, resultIds: e.value ? e.value.split(",").filter(Boolean) : [] });
  set({ currentJob: null });
  if (state.phase !== "running" || pauseIfRequested(!e.ok)) return;
  if (!state.items.some((i) => i.state === "pending")) {
    set({ phase: "idle" });
    const finished = state.items;
    void import("./notify").then((m) => m.notify(m.queueNotice(finished))).catch(() => undefined);
    return;
  }
  if (state.cooldownSec > 0) {
    set({ phase: "cooldown", cooldownUntil: Date.now() + state.cooldownSec * 1000 });
    clearTimer();
    timer = setTimeout(() => void runNext(), state.cooldownSec * 1000);
  } else {
    void runNext();
  }
}

/** The engine a queued run goes to among the engines detected now, or why it cannot start. */
export function findTarget(item: QueueItemSpec, engines: EngineStatus[]): { engine: EngineStatus } | { reason: string } {
  const eng = engines.find((e) => e.running && e.kind === item.engine && sameServer(e.base_url, item.baseUrl));
  if (!eng) return { reason: t("{engine_names} is not answering at {baseUrl}", { engine_names: ENGINE_NAMES[item.engine] ?? item.engine, baseUrl: item.baseUrl }) };
  const model = eng.models.find((m) => m.id === item.model);
  if (!model) return { reason: t("{engine_names} no longer lists {model}", { engine_names: ENGINE_NAMES[eng.kind] ?? eng.kind, model: item.model }) };
  if (!benchable(model)) return { reason: t("Only local chat models can run in this queue") };
  if (state.loadedOnly && !model.loaded) return { reason: t("{model} is not reported as loaded", { model: item.model }) };
  return { engine: eng };
}

function inspectTarget(item: QueueItem, engines: EngineStatus[], profiles: Profile[]) {
  const target = findTarget(item, engines);
  if ("reason" in target) return target;
  const profile = item.profile ? (profiles.find((p) => p.name === item.profile) ?? null) : null;
  if (item.profile && !profile) return { reason: t("Profile {profile} no longer exists", { profile: item.profile }) };
  return { engine: target.engine, profile };
}

function discover(items: QueueItem[]) {
  return Promise.all([api.enginesDetect(), items.some((i) => i.profile) ? api.profilesList() : Promise.resolve([])]);
}

/** One read-only snapshot. Each run will still rediscover its exact target at launch. */
export async function checkQueue() {
  const pending = state.items.filter((i) => i.state === "pending");
  if (!pending.length || isQueueActive()) return [];
  const [engines, profiles] = await discover(pending);
  return pending.map((item) => {
    const target = inspectTarget(item, engines, profiles);
    return { id: item.id, ready: !("reason" in target), note: "reason" in target ? target.reason : t("Available") };
  });
}

async function runNext(): Promise<void> {
  const session = epoch;
  clearTimer();
  set({ phase: "running", startAt: null, cooldownUntil: null });
  for (;;) {
    if (session !== epoch || state.phase !== "running") return;
    const item = state.items.find((i) => i.state === "pending");
    if (!item) {
      set({ phase: "idle", currentJob: null, pauseRequested: false });
      return;
    }
    let target;
    try {
      const [engines, profiles] = await discover([item]);
      target = inspectTarget(item, engines, profiles);
    } catch (e) {
      target = { reason: t("Could not check the queue: {e}", { e: errorText(e) }) };
    }
    if (session !== epoch || state.phase !== "running") return;
    if (state.items.find((i) => i.state === "pending")?.id !== item.id) continue;
    if ("reason" in target) {
      patchItem(item.id, { state: "skipped", note: target.reason });
      if (pauseIfRequested(true)) return;
      continue;
    }
    const profile = target.profile;
    earlyResults.clear();
    const eng = target.engine;
    const thinking = item.profile ? null : item.thinking;
    patchItem(item.id, { state: "running", note: null });
    try {
      const job =
        item.runType === "suite"
          ? await api.benchRun({
              base_url: eng.base_url,
              model: item.model,
              suite: item.suite ?? "quick",
              engine: eng.kind,
              engine_version: eng.version,
              profile,
              thinking,
            })
          : await benchApi.runTyped({
              run_type: item.runType,
              base_url: eng.base_url,
              model: item.model,
              api_key: null,
              engine: eng.kind,
              engine_version: eng.version,
              profile,
              thinking,
              suite: item.runType === "thinking-pair" ? item.suite : null,
              levels: item.levels,
              agent_turns: item.runType === "multi-agent" ? item.agentTurns : null,
              passes: item.runType === "code-check" ? (item.passes ?? 1) : null,
              label: item.label,
              gpu_sampling: true,
            });
      if (session !== epoch || state.phase !== "running") {
        // Stopped while the run was being started.
        await api.jobCancel(job).catch(() => {
          /* ignore: the run may have ended already */
        });
        return;
      }
      patchItem(item.id, { job });
      set({ currentJob: job });
      const early = earlyResults.get(job);
      earlyResults.clear();
      if (early) onDone(early);
      return; // onDone picks up from here
    } catch (e) {
      if (session !== epoch) return;
      const why = errorText(e);
      if (/already running/i.test(why)) {
        // Another benchmark holds the runner: stop here instead of failing every item in turn.
        patchItem(item.id, { state: "pending", note: t("Waiting: another benchmark was running. Start the queue again when it ends.") });
        set({ phase: "idle", currentJob: null, pauseRequested: false });
        return;
      }
      patchItem(item.id, { state: "failed", note: why });
      if (pauseIfRequested(true)) return;
    }
  }
}

/** Tests only: read the saved queue again, as a reload does. */
export function _reloadForTests() {
  ++epoch;
  clearTimer();
  unlisten?.();
  unlisten = null;
  state = load();
}

/** Tests only: forget everything. */
export function _resetForTests() {
  ++epoch;
  clearTimer();
  unlisten?.();
  unlisten = null;
  state = EMPTY;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  listeners.forEach((l) => l());
}

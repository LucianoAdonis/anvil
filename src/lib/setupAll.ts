// One-button setup: install the recommended engine, download the first model that fits, load it,
// and end at a chat. Each part is what the single buttons already do (Install, Download, Run), run
// one after the other. It lives outside any page, because a download takes minutes and people look
// around meanwhile: Home shows it again when they come back, and a toast says when it is ready.
import { t } from "./i18n";
import { useSyncExternalStore } from "react";
import { api, engineMoreApi, engineOpsApi, ENGINE_NAMES, type DownloadItem, type EngineKind, type ModelActionOutcome, type SuggestedEntry } from "./api";
import { getEngineSnapshot, refreshEngines, trackStartDetailed, type StartSettled } from "./engineStatus";
import { errorText } from "./format";
import { firstLocalChat } from "./recommend";
import { modelIntent } from "./nav";
import { followOutcome, refusalOf, withConsoleHint } from "./startOutcome";

/** Install an engine the way the Engines card does: a release file (KoboldCpp, llamafile,
 *  llama-swap) or the managed installer. Returns the job id. */
export async function installEngine(kind: EngineKind): Promise<number> {
  const catalog = await api.engineCatalog();
  const plan = catalog.find((c) => c.info.kind === kind)?.plan;
  return plan?.release ? engineMoreApi.installRelease(kind) : api.engineInstall(kind);
}

export interface SetupPlan {
  /** The engine to install, or null when one is already here. */
  install: EngineKind | null;
  /** The model to download, or null when `file` is already in the library. */
  download: SuggestedEntry | null;
  file: { path: string; file_name: string } | null;
}

export type SetupPhase = "idle" | "engine" | "model" | "load" | "ready" | "failed";

export interface EngineDownload { file: string; percent: number; mb: number }

/** The installer's "Downloading llama.zip: 40% of 212 MB", as numbers. Pure. */
export function engineDownload(line: unknown): EngineDownload | null {
  const m = typeof line === "string" ? /^Downloading (.+?)(?:: (\d+)% of | \()(\d+) MB\)?$/.exec(line) : null;
  return m && Number(m[3]) > 0 ? { file: m[1], percent: Number(m[2] ?? 0), mb: Number(m[3]) } : null;
}

export interface SetupState {
  phase: SetupPhase;
  /** Where it stopped and why, when `failed`. */
  error: string | null;
  /** The queue entry it is waiting for. */
  downloadId: string | null;
  /** The engine file on its way, while one downloads. */
  engine: EngineDownload | null;
  /** Chat's address for the loaded model, when `ready`; null when the address is unknown. */
  chat: string | null;
}

const IDLE: SetupState = { phase: "idle", error: null, downloadId: null, engine: null, chat: null };

let state = IDLE;
let turn = 0;
let installJob: number | null = null;
/** Ends the wait that is on now, when someone presses Stop. */
let giveUp: (() => void) | null = null;
const listeners = new Set<() => void>();

// What is under way, kept for a reload of the window: installs, downloads and engines go on
// without it. sessionStorage, so a new start of the app begins nothing by itself.
const KEY = "anvil.setup";
type Started = Pick<ModelActionOutcome, "engine" | "key" | "base_url" | "model">;
interface Saved { plan: SetupPlan; phase: SetupPhase; job: number | null; started: Started | null }
let saved: Saved | null = null;

function keep(next: Saved | null) {
  saved = next;
  try {
    if (next) sessionStorage.setItem(KEY, JSON.stringify(next));
    else sessionStorage.removeItem(KEY);
  } catch { /* Only a reload would miss it. */ }
}
const note = (p: Partial<Saved>) => { if (saved) keep({ ...saved, ...p }); };

function set(next: Partial<SetupState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

export const getSetup = () => state;

export function subscribeSetup(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function useSetup(): SetupState {
  return useSyncExternalStore(subscribeSetup, getSetup);
}

export function setupRunning(s: SetupState = state): boolean {
  return s.phase === "engine" || s.phase === "model" || s.phase === "load";
}

/** Whether the setup is what installs or downloads this, so its finish needs no toast of its own. */
export const ownsInstall = (job: number) => job === installJob;
export const ownsDownload = (id: string) => setupRunning() && state.downloadId === id;

/** Seen: the chat was opened, or the message was read. */
export function clearSetup() {
  if (!setupRunning()) set(IDLE);
}

class Stopped extends Error {}

/** Wait for an event: `listen` subscribes, and the returned stop runs however the wait ends. */
function until<T>(listen: (done: (v: T) => void, fail: (e: unknown) => void) => Promise<() => void>): Promise<T> {
  let off: (() => void) | undefined;
  let over = false;
  return new Promise<T>((resolve, reject) => {
    giveUp = () => reject(new Stopped());
    listen(resolve, reject).then((fn) => { if (over) fn(); else off = fn; }).catch(reject);
  }).finally(() => { over = true; giveUp = null; off?.(); });
}

/** `running`: the job to go on with, after a reload. */
async function install(kind: EngineKind, alive: () => boolean, running: number | null) {
  installJob = running;
  let offProgress: (() => void) | undefined;
  await until<void>(async (done, fail) => {
    // Listen first: a job can end before its id gets here.
    const ended = new Map<number, { ok: boolean; message: string }>();
    const check = () => {
      const e = installJob === null ? undefined : ended.get(installJob);
      if (e) { if (e.ok) done(); else fail(new Error(e.message || t("{kind} could not be installed.", { kind: ENGINE_NAMES[kind] }))); }
    };
    offProgress = await api.onJobProgress((e) => {
      const engine = e.kind === "install" && alive() && (installJob === null || e.job === installJob) ? engineDownload(e.data) : null;
      if (engine) set({ engine });
    });
    const off = await api.onJobDone((e) => {
      if (e.kind !== "install") return;
      ended.set(e.job, e);
      check();
    });
    if (running !== null) {
      // It may have ended while the window was away.
      api.jobRunning(running).then(async (on) => {
        if (on || ended.has(running)) return;
        const here = (await api.enginesInstalled()).some((i) => i.installation.kind === kind && i.installation.installed);
        if (here) done(); else fail(new Error(t("The installation of {kind} did not finish. Try again.", { kind: ENGINE_NAMES[kind] })));
      }).catch(fail);
      return off;
    }
    installEngine(kind).then((job) => {
      // Stopped before the job had an id: stop the job now.
      if (!alive()) { void api.jobCancel(job).catch(() => {}); return; }
      installJob = job;
      note({ job });
      check();
    }).catch(fail);
    return off;
  }).finally(() => offProgress?.());
  await refreshEngines({ force: true });
}

const same = (i: DownloadItem, m: SuggestedEntry["model"]) => i.repo === m.repo && i.path === m.file;

/** Download the model, or go on with the same download when it is already in the queue. `resumed`:
 *  after a reload it may have ended, or been paused by hand, meanwhile. */
async function download(entry: SuggestedEntry, alive: () => boolean, resumed: boolean): Promise<{ path: string; file_name: string }> {
  const m = entry.model;
  const waiting = (await api.downloadsList()).find((i) => same(i, m) && ["queued", "running", "paused", ...(resumed ? ["done"] : [])].includes(i.state));
  const item = waiting ?? (await api.downloadEnqueue({ repo: m.repo, path: m.file, sha256: null, size: m.bytes }));
  if (!alive()) {
    if (!waiting) await api.downloadPause(item.id).catch(() => {});
    throw new Stopped();
  }
  set({ downloadId: item.id });
  if (waiting?.state === "paused" && !resumed) await api.downloadResume(waiting.id);
  const got = await until<DownloadItem>(async (done, fail) => {
    const look = (items: DownloadItem[]) => {
      const i = items.find((x) => x.id === item.id);
      if (i?.state === "done") done(i);
      else if (i?.state === "failed") fail(new Error(i.error || t("The download failed.")));
      else if (i?.state === "cancelled") fail(new Error(t("The download was cancelled.")));
    };
    const off = await api.onDownloads(look);
    // It may have ended before the listener was on.
    api.downloadsList().then(look).catch(() => {});
    return off;
  });
  return { path: got.dest, file_name: got.dest.split(/[\\/]/).pop() ?? got.dest };
}

/** Chat's address once the start is ready. */
async function chatFor(out: Started, settled: StartSettled): Promise<string | null> {
  if (settled.result !== "ready") throw new Error(withConsoleHint(settled.message ?? t("{engine} stopped before it was ready.", { engine: ENGINE_NAMES[out.engine] })));
  const url = out.base_url ?? firstLocalChat(getEngineSnapshot().detected?.filter((e) => e.kind === out.engine) ?? [], out.model)?.engine.base_url;
  return url ? modelIntent({ engine_url: url, model: out.model }) : null;
}

/** `before`: the start to go on with, after a reload. */
async function load(file: { path: string; file_name: string }, before: Started | null): Promise<string | null> {
  if (before?.key) {
    return chatFor(before, await trackStartDetailed(before.engine, { key: before.key, baseUrl: before.base_url, wantModel: true, model: before.model }).done);
  }
  const target = { path: file.path, file_name: file.file_name, name: null };
  const plan = await engineOpsApi.runPlan(target);
  if (!plan) throw new Error(t("No installed engine can run this model yet."));
  const refused = refusalOf(plan.decision);
  if (refused) throw new Error(refused.reason);
  const out = await engineOpsApi.run(target);
  if (!out.reused) note({ started: { engine: out.engine, key: out.key, base_url: out.base_url, model: out.model } });
  return chatFor(out, await followOutcome(out.engine, out));
}

/** Run the setup. Does nothing while one is running. */
export async function startSetup(plan: SetupPlan): Promise<void> {
  return run(plan, null);
}

/** Go on with the setup a reload of the window interrupted, if there was one. */
export async function resumeSetup(): Promise<void> {
  let before: Saved | null = null;
  try { before = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Saved | null; } catch { /* Nothing to go on with. */ }
  if (before?.plan) return run(before.plan, before);
}

async function run(plan: SetupPlan, before: Saved | null): Promise<void> {
  if (setupRunning()) return;
  const mine = ++turn;
  const alive = () => mine === turn;
  const next = (p: Partial<SetupState>) => {
    if (!alive()) throw new Stopped();
    set(p);
    if (p.phase) note({ phase: p.phase });
  };
  const engineDone = !plan.install || before?.phase === "model" || before?.phase === "load";
  const first = !engineDone ? "engine" : plan.file ? "load" : "model";
  keep({ plan, phase: first, job: before?.job ?? null, started: before?.started ?? null });
  try {
    set({ ...IDLE, phase: first });
    if (plan.install && !engineDone) await install(plan.install, alive, before?.job ?? null);
    if (!alive()) return;
    let file = plan.file;
    if (!file) {
      if (!plan.download) throw new Error(t("No model was chosen."));
      next({ phase: "model" });
      file = await download(plan.download, alive, before?.phase === "model" || before?.phase === "load");
    }
    next({ phase: "load" });
    const chat = await load(file, before?.started ?? null);
    next({ phase: "ready", chat });
  } catch (e) {
    if (alive()) set({ ...IDLE, phase: "failed", error: errorText(e) });
  } finally {
    if (alive()) keep(null);
  }
}

/** Stop where it is. What is done stays: an installed engine, and the part already downloaded
 *  (the download is paused, and starting the setup again goes on from there). A model being
 *  loaded cannot be stopped halfway, so there is no Stop then. */
export async function stopSetup(): Promise<void> {
  if (state.phase !== "engine" && state.phase !== "model") return;
  const { downloadId } = state;
  const job = state.phase === "engine" ? installJob : null;
  turn++;
  giveUp?.();
  keep(null);
  set(IDLE);
  if (job !== null) await api.jobCancel(job).catch(() => {});
  if (downloadId) await api.downloadPause(downloadId).catch(() => {});
}

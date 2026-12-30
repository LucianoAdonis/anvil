// One-button setup: install the recommended engine, download the first model that fits, load it,
// and end at a chat. Each part is what the single buttons already do (Install, Download, Run), run
// one after the other. It lives outside any page, because a download takes minutes and people look
// around meanwhile: Home shows it again when they come back, and a toast says when it is ready.
import { t } from "./i18n";
import { useSyncExternalStore } from "react";
import { api, engineMoreApi, engineOpsApi, ENGINE_NAMES, type DownloadItem, type EngineKind, type SuggestedEntry } from "./api";
import { getEngineSnapshot, refreshEngines } from "./engineStatus";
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

export interface SetupState {
  phase: SetupPhase;
  /** Where it stopped and why, when `failed`. */
  error: string | null;
  /** The queue entry it is waiting for. */
  downloadId: string | null;
  /** Chat's address for the loaded model, when `ready`; null when the address is unknown. */
  chat: string | null;
}

const IDLE: SetupState = { phase: "idle", error: null, downloadId: null, chat: null };

let state = IDLE;
let turn = 0;
let installJob: number | null = null;
/** Ends the wait that is on now, when someone presses Stop. */
let giveUp: (() => void) | null = null;
const listeners = new Set<() => void>();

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

async function install(kind: EngineKind, alive: () => boolean) {
  installJob = null;
  await until<void>(async (done, fail) => {
    // Listen first: a job can end before its id gets here.
    const ended = new Map<number, { ok: boolean; message: string }>();
    const check = () => {
      const e = installJob === null ? undefined : ended.get(installJob);
      if (e) { if (e.ok) done(); else fail(new Error(e.message || t("{kind} could not be installed.", { kind: ENGINE_NAMES[kind] }))); }
    };
    const off = await api.onJobDone((e) => {
      if (e.kind !== "install") return;
      ended.set(e.job, e);
      check();
    });
    installEngine(kind).then((job) => {
      // Stopped before the job had an id: stop the job now.
      if (!alive()) { void api.jobCancel(job).catch(() => {}); return; }
      installJob = job;
      check();
    }).catch(fail);
    return off;
  });
  await refreshEngines({ force: true });
}

const same = (i: DownloadItem, m: SuggestedEntry["model"]) => i.repo === m.repo && i.path === m.file;

/** Download the model, or go on with the same download when it is already in the queue. */
async function download(entry: SuggestedEntry, alive: () => boolean): Promise<{ path: string; file_name: string }> {
  const m = entry.model;
  const waiting = (await api.downloadsList()).find((i) => same(i, m) && ["queued", "running", "paused"].includes(i.state));
  const item = waiting ?? (await api.downloadEnqueue({ repo: m.repo, path: m.file, sha256: null, size: m.bytes }));
  if (!alive()) {
    if (!waiting) await api.downloadPause(item.id).catch(() => {});
    throw new Stopped();
  }
  set({ downloadId: item.id });
  if (waiting?.state === "paused") await api.downloadResume(waiting.id);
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

async function load(file: { path: string; file_name: string }): Promise<string | null> {
  const target = { path: file.path, file_name: file.file_name, name: null };
  const plan = await engineOpsApi.runPlan(target);
  if (!plan) throw new Error(t("No installed engine can run this model yet."));
  const refused = refusalOf(plan.decision);
  if (refused) throw new Error(refused.reason);
  const out = await engineOpsApi.run(target);
  const settled = await followOutcome(out.engine, out);
  if (settled.result !== "ready") throw new Error(withConsoleHint(settled.message ?? t("{engine} stopped before it was ready.", { engine: ENGINE_NAMES[out.engine] })));
  const url = out.base_url ?? firstLocalChat(getEngineSnapshot().detected?.filter((e) => e.kind === out.engine) ?? [], out.model)?.engine.base_url;
  return url ? modelIntent({ engine_url: url, model: out.model }) : null;
}

/** Run the setup. Does nothing while one is running. */
export async function startSetup(plan: SetupPlan): Promise<void> {
  if (setupRunning()) return;
  const mine = ++turn;
  const alive = () => mine === turn;
  const next = (p: Partial<SetupState>) => {
    if (!alive()) throw new Stopped();
    set(p);
  };
  try {
    set({ ...IDLE, phase: plan.install ? "engine" : plan.file ? "load" : "model" });
    if (plan.install) await install(plan.install, alive);
    if (!alive()) return;
    let file = plan.file;
    if (!file) {
      if (!plan.download) throw new Error(t("No model was chosen."));
      next({ phase: "model" });
      file = await download(plan.download, alive);
    }
    next({ phase: "load" });
    const chat = await load(file);
    next({ phase: "ready", chat });
  } catch (e) {
    if (alive()) set({ ...IDLE, phase: "failed", error: errorText(e) });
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
  set(IDLE);
  if (job !== null) await api.jobCancel(job).catch(() => {});
  if (downloadId) await api.downloadPause(downloadId).catch(() => {});
}

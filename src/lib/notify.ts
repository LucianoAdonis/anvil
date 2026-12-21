// System notifications for long work that ends while Anvil is in the background: downloads,
// benchmarks (a single run, or a whole queue once it ends), engine installs, moves and tuning.
// Rust (`notify_user`) shows one only when the window is not in front and Settings allows it,
// so these functions only decide what to say.
import { useEffect } from "react";
import { api, type DownloadItem, type JobDoneEvent } from "./api";
import { getQueue, type QueueItem } from "./benchQueue";

export interface Notice {
  title: string;
  body: string;
}

function stopped(message: string): boolean {
  return /^(invalid input: )?(cancelled|canceled|stopped)\b/i.test(message.trim());
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** What to say when a job ends, or null for jobs nobody waits on (chat, suggestions) and runs
 * the user stopped. Benchmarks that belong to the queue are left to `queueNotice`. */
export function jobNotice(e: JobDoneEvent, queueJobs: (number | null)[] = []): Notice | null {
  if (!e.ok && stopped(e.message)) return null;
  switch (e.kind) {
    case "bench":
      if (queueJobs.includes(e.job)) return null;
      return e.ok ? { title: "Benchmark finished", body: "Open Benchmarks to see the result." } : { title: "Benchmark failed", body: e.message };
    case "install":
      return e.ok ? { title: "Install finished", body: "The engine is ready in Anvil." } : { title: "Install failed", body: e.message };
    case "move":
      return e.ok ? { title: "Move finished", body: "The files are in their new folder." } : { title: "Move failed", body: e.message };
    case "tune":
      return e.ok ? { title: "Tuning finished", body: "Open the profile to see the best settings found." } : { title: "Tuning failed", body: e.message };
    default:
      return null;
  }
}

/** Downloads that finished or failed since `prev` (id to state), one notice for each. */
export function downloadNotices(prev: Map<string, string>, next: DownloadItem[]): Notice[] {
  const out: Notice[] = [];
  for (const i of next) {
    const was = prev.get(i.id);
    if (was === undefined || was === i.state) continue;
    if (i.state === "done") out.push({ title: "Download finished", body: `${fileName(i.path)} is in your library.` });
    else if (i.state === "failed") out.push({ title: "Download failed", body: `${fileName(i.path)}: ${i.error ?? "unknown error"}` });
  }
  return out;
}

/** The benchmark queue ended: how its runs went. */
export function queueNotice(items: Pick<QueueItem, "state">[]): Notice | null {
  const done = items.filter((i) => i.state === "done").length;
  const failed = items.filter((i) => i.state === "failed").length;
  if (done + failed === 0) return null;
  const parts = [`${done} run${done === 1 ? "" : "s"} done`];
  if (failed) parts.push(`${failed} failed`);
  return { title: failed ? "Benchmark queue finished with errors" : "Benchmark queue finished", body: `${parts.join(", ")}. Open Benchmarks to see the results.` };
}

/** Show a notice (Rust decides whether: window in the background, Settings on). */
export function notify(n: Notice | null): void {
  if (!n) return;
  Promise.resolve()
    .then(() => api.notifyUser(n.title, n.body))
    .catch(() => {});
}

/** Listens for finished jobs and downloads for the whole app session. Mounted once in the shell. */
export function useLongWorkNotifications(): void {
  useEffect(() => {
    let disposed = false;
    const offs: (() => void)[] = [];
    const keep = (p: Promise<() => void>) =>
      p.then((off) => { if (disposed) off(); else offs.push(off); }).catch(() => {});
    keep(api.onJobDone((e) => notify(jobNotice(e, getQueue().items.map((i) => i.job)))));
    let prev: Map<string, string> | null = null;
    const seen = (items: DownloadItem[]) => {
      if (prev) downloadNotices(prev, items).forEach(notify);
      prev = new Map(items.map((i) => [i.id, i.state]));
    };
    Promise.resolve()
      .then(() => api.downloadsList())
      .then((l) => { if (!disposed && !prev) seen(l ?? []); })
      .catch(() => {});
    keep(api.onDownloads((l) => seen(l ?? [])));
    return () => {
      disposed = true;
      offs.forEach((off) => off());
    };
  }, []);
}

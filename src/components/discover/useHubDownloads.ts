import { t } from "../../lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type DownloadItem, type HubEntry, type HubQuantFit } from "../../lib/api";
import { errorText } from "../../lib/format";
import { repoHref } from "./hubEvidence";

type Phase = "adding" | "downloading" | "paused" | "done" | "review" | "failed";
interface Group {
  ids: string[];
  phase: Phase;
  // The destination existed before enqueue. A new scan must verify its size.
  rescan: boolean;
}

const busy = (state?: Phase) => state === "adding" || state === "downloading" || state === "paused";
const keyOf = (entry: HubEntry, q: HubQuantFit, vision: boolean) => {
  const m = entry.model;
  const parts = m.gguf.quants.find(quant => quant.label === q.label)?.files;
  const projector = vision && m.gguf.mmproj;
  return JSON.stringify([m.id, q.label, m.gguf.repo, parts?.map(f => [f.path, f.bytes]), projector ? [projector.path, projector.bytes] : null]);
};

/** Keep disk checks and enqueue in sync. Library files elsewhere cannot fill
 * a partial package here. A projector must be beside the selected weights. */
export const transferPlan = (entry: HubEntry, q: HubQuantFit, vision: boolean) => {
  const g = entry.model.gguf;
  const parts = g.quants.find(quant => quant.label === q.label)?.files ?? [];
  const inv = q.inventory;
  const projector = vision && g.mmproj && inv?.projector !== "complete" ? g.mmproj : null;
  const blocked = inv?.state === "conflict" || (!q.downloaded && !!inv?.outside_destination) ||
    (!!projector && (inv?.projector === "conflict" || !!inv?.outside_destination ||
      (q.downloaded && inv?.projector !== "missing")));
  const weights = q.downloaded ? [] : parts.filter((_, i) => !(inv?.outside_destination === false && inv.present[i]));
  const transferBytes = weights.reduce((sum, f) => sum + f.bytes, 0);
  return {
    files: projector ? [...weights, projector] : weights, blocked,
    projectorOnly: !!projector && q.downloaded, transferBytes, extraDiskBytes: projector?.bytes ?? 0,
  };
};

type QueueStatus = Pick<DownloadItem, "id" | "state">;
function status(group: Group, rows: QueueStatus[], authoritative: boolean): Phase {
  const jobs = rows.filter(row => group.ids.includes(row.id));
  if (jobs.some(j => j.state === "cancelled" || j.state === "failed")) return "failed";
  if (jobs.length !== group.ids.length || new Set(jobs.map(j => j.id)).size !== group.ids.length) {
    return authoritative ? "review" : group.phase;
  }
  if (jobs.some(j => j.state === "paused")) return "paused";
  if (!jobs.every(j => j.state === "done")) return "downloading";
  return group.rescan ? "review" : "done";
}

/** Keep the add lock until the whole package has joined the queue. Resolve an
 * existing job by exact repo and path. A duplicate error alone is never proof
 * that a package is on disk. No raw queue errors or destinations are shown. */
export function useHubDownloads(setError: (value: string | null) => void, setNotice: (value: string | null) => void) {
  const [groups, setGroups] = useState<Record<string, Group>>({});
  const tracked = useRef(groups);
  const latest = useRef<QueueStatus[]>([]);
  function put(key: string, group: Group) {
    tracked.current = { ...tracked.current, [key]: group };
    setGroups(tracked.current);
  }

  const reconcile = useCallback((items: QueueStatus[]) => {
    latest.current = items.map(({ id, state }) => ({ id, state }));
    for (const [key, group] of Object.entries(tracked.current)) {
      if (!busy(group.phase) || group.phase === "adding") continue;
      const phase = status(group, latest.current, true);
      if (phase === group.phase) continue;
      put(key, { ...group, phase });
      if (phase === "failed" || phase === "review") {
        setNotice(null);
        setError(t("Some files could not be confirmed. Check Downloads in Models and rescan the catalog."));
      }
    }
  }, [setError, setNotice]);

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    api.onDownloads(items => {
      if (disposed) return;
      reconcile(items);
    }).then(fn => { if (disposed) fn(); else unsubscribe = fn; }).catch(() => {
      if (!disposed) setError(t("Live download status is unavailable. Follow the queue in Models."));
    });
    return () => { disposed = true; unsubscribe?.(); };
  }, [reconcile, setError]);

  async function start(entry: HubEntry, q: HubQuantFit, vision: boolean) {
    const g = entry.model.gguf;
    const parts = g.quants.filter(v => v.label === q.label);
    const key = keyOf(entry, q, vision);
    const { blocked, files } = transferPlan(entry, q, vision);
    if (busy(tracked.current[key]?.phase) || blocked || !files.length) return;
    if (!repoHref(g.repo) || parts.length !== 1 || !parts[0].files.length || parts[0].bytes !== q.bytes) {
      setError(t("The package listing is incomplete. Refresh the catalog and review its files."));
      return;
    }
    setError(null);
    setNotice(null);
    put(key, { ids: [], phase: "adding", rescan: false });
    const ids: string[] = [];
    const observed: QueueStatus[] = [];
    let rescan = false;
    try {
      for (const file of files) {
        let job: DownloadItem;
        try {
          job = await api.downloadEnqueue({ repo: g.repo, path: file.path, sha256: null, size: file.bytes });
        } catch (e) {
          const message = errorText(e);
          if (/already in the library$/i.test(message)) {
            rescan = true;
            continue;
          }
          if (!/already in the download queue$/i.test(message)) throw e;
          const matches = (await api.downloadsList()).filter(item => item.repo === g.repo && item.path === file.path &&
            (item.state === "running" || item.state === "queued" || item.state === "paused") &&
            (!item.total || item.total === file.bytes));
          if (matches.length !== 1) throw e;
          job = matches[0];
        }
        if (!job.id || ids.includes(job.id)) throw new Error(t("Ambiguous queue item"));
        ids.push(job.id);
        observed.push({ id: job.id, state: job.state });
      }
      const group: Group = { ids, rescan, phase: "downloading" };
      // An event can arrive before the last enqueue promise resolves.
      const current = observed.map(item => latest.current.find(row => row.id === item.id) ?? item);
      const phase = status(group, current, false);
      put(key, { ...group, phase });
      if (phase === "review" || phase === "failed") {
        setError(t("Could not confirm every file. Check Downloads in Models and rescan the catalog."));
      } else {
        setNotice(t("{name} {label} added to the queue. Manage downloads in Models.", { name: entry.model.name, label: q.label }));
      }
    } catch {
      put(key, { ids, phase: "failed", rescan: true });
      setError(ids.length ? t("Only some files joined the queue. Check Downloads in Models before retrying.") :
        t("Could not confirm the download. Review the queue and disk space in Models before retrying."));
    }
  }

  function clearFinished() {
    tracked.current = Object.fromEntries(Object.entries(tracked.current).filter(([,g]) => busy(g.phase)));
    setGroups(tracked.current);
    // Recover a dropped subscription without overwriting a newer queue event.
    if (Object.values(tracked.current).some(g => g.phase !== "adding")) {
      const seen = latest.current;
      const pending = tracked.current;
      void api.downloadsList().then(rows => {
        if (seen === latest.current && pending === tracked.current) reconcile(rows);
      }).catch(() => setError(t("Could not check the local queue. Review Downloads in Models.")));
    }
  }

  return { start, clearFinished, phase: (entry: HubEntry, q: HubQuantFit, vision: boolean) => groups[keyOf(entry,q,vision)]?.phase };
}

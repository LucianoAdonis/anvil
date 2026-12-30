import { msg, t } from "../../lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, engineMoreApi, ENGINE_NAMES, type EngineKind, type JobDoneEvent, type JobProgressEvent } from "../../lib/api";
import { errorText } from "../../lib/format";
import { useTauriEvent } from "../../lib/useTauriEvent";
import { Badge } from "../ui";

interface Activity {
  kind: EngineKind;
  state: "Installing" | "Failed" | "Complete";
  message: string;
}

interface Early {
  line?: string;
  result?: JobDoneEvent;
}

/** Track this page's installs by job ID. Versions downloads use the same event channel,
 * so an unrecognized event must not be shown as an engine installation. */
export function useInstallActivity(onComplete: (kind: EngineKind, ok: boolean, message: string) => void) {
  const [entries, setEntries] = useState<Partial<Record<EngineKind, Activity>>>({});
  const jobs = useRef(new Map<number, EngineKind>());
  const active = useRef(new Set<EngineKind>());
  const awaiting = useRef(new Set<EngineKind>());
  const early = useRef(new Map<number, Early>());
  const ready = useRef<Promise<boolean> | null>(null);
  const complete = useRef(onComplete);
  complete.current = onComplete;

  const note = useCallback((kind: EngineKind, state: Activity["state"], message: string) => {
    setEntries(prev => ({ ...prev, [kind]: { kind, state, message } }));
  }, []);
  const finish = useCallback((kind: EngineKind, ok: boolean, message: string) => {
    active.current.delete(kind);
    note(kind, ok ? msg("Complete") : msg("Failed"), message);
    complete.current(kind, ok, message);
  }, [note]);
  useTauriEvent<JobProgressEvent>(api.onJobProgress, e => {
    if (e.kind !== "install" || typeof e.data !== "string") return;
    const kind = jobs.current.get(e.job);
    if (kind) note(kind, msg("Installing"), e.data);
    else if (awaiting.current.size) early.current.set(e.job, { ...early.current.get(e.job), line: e.data });
  });

  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    ready.current = api.onJobDone(e => {
      if (disposed || e.kind !== "install") return;
      const kind = jobs.current.get(e.job);
      if (kind) {
        jobs.current.delete(e.job);
        finish(kind, e.ok, e.message);
      } else if (awaiting.current.size) {
        early.current.set(e.job, { result: e });
      }
    }).then(unlisten => {
      if (disposed) { unlisten(); return false; }
      cleanup = unlisten;
      return true;
    }).catch(() => false);
    return () => { disposed = true; ready.current = null; cleanup?.(); };
  }, [finish]);

  async function begin(kind: EngineKind, release: boolean) {
    if (active.current.has(kind)) return;
    active.current.add(kind);
    note(kind, msg("Installing"), t("Starting the installer"));
    const listener = ready.current;
    if (!await listener) {
      if (listener === ready.current) finish(kind, false, t("Cannot follow installation progress. Reopen Engines before trying again."));
      return;
    }
    if (listener !== ready.current) return;
    awaiting.current.add(kind);
    try {
      const id = release ? await engineMoreApi.installRelease(kind) : await api.engineInstall(kind);
      if (listener !== ready.current) return;
      if (!Number.isSafeInteger(id) || jobs.current.has(id)) throw new Error(t("Could not identify the installation job. Check its status before retrying."));
      const buffered = early.current.get(id);
      if (buffered?.result) finish(kind, buffered.result.ok, buffered.result.message);
      else {
        jobs.current.set(id, kind);
        if (buffered?.line) note(kind, msg("Installing"), buffered.line);
      }
    } catch (e) {
      if (listener === ready.current) finish(kind, false, errorText(e));
    } finally {
      awaiting.current.delete(kind);
      if (!awaiting.current.size) early.current.clear();
    }
  }

  const activity = Object.values(entries);
  const installing: Partial<Record<EngineKind, string>> = {};
  for (const entry of activity) if (entry.state === "Installing") installing[entry.kind] = entry.message;
  return { begin, activity, installing };
}

export function InstallActivity({ entries }: { entries: Activity[] }) {
  return (
    <div className="stack engine-tools">
      {entries.map(({ kind, state, message }) => (
        <section className="engine-check" aria-label={ENGINE_NAMES[kind]} key={kind}>
          <div className="row">
            <strong>{ENGINE_NAMES[kind]}</strong>
            <Badge tone={state === "Complete" ? "ok" : state === "Failed" ? "bad" : "accent"}>{t(state)}</Badge>
          </div>
          <p className="small">{message}</p>
        </section>
      ))}
    </div>
  );
}

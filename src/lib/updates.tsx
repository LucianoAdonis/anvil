// Self-update state shared by the sidebar button and Settings > About.
// The Rust side (src-tauri/src/updates.rs) checks the signed feed, downloads the update in the
// background and refuses to install while a job runs; this module schedules the checks and
// keeps the "Update ready" button honest about running jobs.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, type UpdateInfo } from "./api";
import { errorText } from "./format";

export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const JOBS_POLL_MS = 5000;

export type UpdateStatus = "idle" | "checking" | "current" | "ready" | "installing" | "error";

export interface Updates {
  status: UpdateStatus;
  update: UpdateInfo | null;
  error: string | null;
  /** Jobs running right now; installing waits until this is zero. */
  jobs: number;
  check: () => Promise<void>;
  install: () => Promise<void>;
}

const noop = async () => {};
const UpdatesContext = createContext<Updates>({ status: "idle", update: null, error: null, jobs: 0, check: noop, install: noop });

export function useUpdates(): Updates {
  return useContext(UpdatesContext);
}

/** `auto`: check at startup and every 6 hours (off in `pnpm dev`, where the version never moves, and when Settings turns update checks off). */
export function UpdatesProvider({ children, auto = !import.meta.env.DEV }: { children: ReactNode; auto?: boolean }) {
  const [status, setStatus] = useState<UpdateStatus>("idle");
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobs, setJobs] = useState(0);
  const busy = useRef(false);

  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setStatus((s) => (s === "ready" ? s : "checking"));
    setError(null);
    try {
      const found = await api.checkForUpdates();
      if (found) {
        setUpdate(found);
        setStatus("ready");
      } else {
        setStatus((s) => (s === "ready" ? s : "current"));
      }
    } catch (e) {
      setError(errorText(e));
      setStatus((s) => (s === "ready" ? s : "error"));
    } finally {
      busy.current = false;
    }
  }, []);

  const install = useCallback(async () => {
    const running = await api.jobsActive().catch(() => 0);
    setJobs(running);
    if (running > 0) return;
    setStatus("installing");
    setError(null);
    try {
      await api.installUpdate();
      // Windows hands over to the installer and exits; elsewhere restart into the new version.
      await api.relaunch();
    } catch (e) {
      setError(errorText(e));
      setStatus("ready");
    }
  }, []);

  // Automatic checks follow Settings (update_checks, on unless turned off); the manual check in
  // Settings > About always works.
  useEffect(() => {
    if (!auto) return;
    let alive = true;
    let t: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      if (!alive) return;
      void check();
      t = setInterval(() => void check(), CHECK_INTERVAL_MS);
    };
    api.settingsGet().then((s) => { if (s?.update_checks !== false) start(); }, start);
    return () => {
      alive = false;
      if (t) clearInterval(t);
    };
  }, [auto, check]);

  useEffect(() => {
    if (status !== "ready") return;
    let alive = true;
    const poll = () => api.jobsActive().then((n) => alive && setJobs(n)).catch(() => {});
    void poll();
    const t = setInterval(poll, JOBS_POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [status]);

  return (
    <UpdatesContext.Provider value={{ status, update, error, jobs, check, install }}>{children}</UpdatesContext.Provider>
  );
}

/** Sidebar button, shown only when an update is downloaded. Never blocks anything. */
export function UpdateButton() {
  const { status, update, jobs, install } = useUpdates();
  if (!update || (status !== "ready" && status !== "installing")) return null;
  const waiting = jobs > 0;
  return (
    <button
      className="btn btn-primary btn-sm btn-block update-ready"
      onClick={() => void install()}
      disabled={waiting || status === "installing"}
      title={waiting ? `Waits for ${jobs} running job${jobs === 1 ? "" : "s"} to finish` : `Install Anvil ${update.version} and restart. What's new: Settings > About`}
    >
      {status === "installing" ? "Installing update..." : `Update ready: v${update.version}`}
    </button>
  );
}

// Self-update state shared by the sidebar button, the version (click it: the update dialog)
// and Settings > About.
// The Rust side (src-tauri/src/updates.rs) checks the signed feed, downloads the update in the
// background and refuses to install while a job runs; this module schedules the checks and
// keeps the "Update ready" button honest about running jobs.

import { t } from "./i18n";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, chatApi, type UpdateInfo } from "./api";
import { errorText } from "./format";
import { BUNDLED_WHATS_NEW, newInRelease } from "./releaseNotes";
import { Button, Modal, Notice } from "../components/ui";
import { ReleaseNotes } from "../components/WhatsNew";

export const RELEASES_URL = "https://github.com/LucianoAdonis/anvil/releases";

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
  /** The update dialog: checks, shows what's new and installs. */
  openDialog: () => void;
}

const noop = async () => {};
const UpdatesContext = createContext<Updates>({ status: "idle", update: null, error: null, jobs: 0, check: noop, install: noop, openDialog: () => {} });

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
  const [dialog, setDialog] = useState(false);
  const openDialog = useCallback(() => setDialog(true), []);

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
    if (status !== "ready" && !dialog) return;
    let alive = true;
    const poll = () => api.jobsActive().then((n) => alive && setJobs(n)).catch(() => {});
    void poll();
    const t = setInterval(poll, JOBS_POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [status, dialog]);

  const value = { status, update, error, jobs, check, install, openDialog };
  return (
    <UpdatesContext.Provider value={value}>
      {children}
      {dialog && <UpdateDialog onClose={() => setDialog(false)} />}
    </UpdatesContext.Provider>
  );
}

/** The version as a button: opens the update dialog. */
export function VersionButton({ version, className, prefix = "" }: { version: string | null; className?: string; prefix?: string }) {
  const { openDialog, status } = useUpdates();
  if (!version) return null;
  const label = version.startsWith("v") ? version : `v${version}`;
  return (
    <button type="button" className={`link-button ${className ?? ""}`.trim()} onClick={openDialog} title={t("Check for updates and see what's new")}>
      {prefix}{label}
      {status === "ready" && <span className="sr-only">{" "}{t("(an update is ready)")}</span>}
    </button>
  );
}

/** Check for a new version, read what's new and install it, in one place. Opening it checks
 * at once (unless an update is already downloaded). */
export function UpdateDialog({ onClose }: { onClose: () => void }) {
  const { status, update, error, jobs, check, install } = useUpdates();
  const [current, setCurrent] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => api.appInfo())
      .then((i) => { if (live) setCurrent(i.version); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (status !== "ready" && status !== "installing" && status !== "checking") void check();
    // Once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const ready = (status === "ready" || status === "installing") && update;
  const notes = ready ? newInRelease(update.notes) : null;
  return (
    <Modal
      title={t("Anvil updates")}
      onClose={status === "installing" ? () => {} : onClose}
      width={620}
      footer={
        <>
          <Button variant="ghost" icon="share" onClick={() => void chatApi.openLink(RELEASES_URL).catch(() => {})}>{t("All release notes")}</Button>
          <span className="spacer" />
          {!ready && (
            <Button icon="refresh" loading={status === "checking"} onClick={() => void check()}>{t("Check again")}</Button>
          )}
          {ready && (
            <Button variant="primary" icon="download" loading={status === "installing"} disabled={jobs > 0} onClick={() => void install()}>
              {t("Install v{version} and restart", { version: update.version })}
            </Button>
          )}
        </>
      }
    >
      <div className="stack small">
        <p style={{ margin: 0 }} role="status">
          {current ? t("You have Anvil v{current}. ", { current }) : ""}
          {status === "checking" && t("Checking for a new version...")}
          {status === "current" && t("This is the newest version.")}
          {ready && (jobs > 0
            ? jobs === 1 ? t("Anvil v{version} is downloaded. It installs once the running job finishes.", { version: update.version }) : t("Anvil v{version} is downloaded. It installs once the {jobs} running jobs finish.", { version: update.version, jobs })
            : t("Anvil v{version} is downloaded and ready to install. Anvil restarts on its own.", { version: update.version }))}
          {status === "installing" && " Installing..."}
        </p>
        {error && <Notice tone="error">{t("Could not check for updates: {error}", { error })}</Notice>}
        {ready && notes && (
          <details className="whats-new" open>
            <summary>{t("What's new in v{version}", { version: update.version })}</summary>
            <ReleaseNotes text={notes} />
          </details>
        )}
        {!ready && BUNDLED_WHATS_NEW && (
          <details className="whats-new">
            <summary>{t("What's new in v{current}", { current: current ?? t("this version") })}</summary>
            <ReleaseNotes text={BUNDLED_WHATS_NEW} />
          </details>
        )}
      </div>
    </Modal>
  );
}

/** Sidebar button, shown only when an update is downloaded: opens the update dialog with what's
 * new and the Install button. Never blocks anything. */
export function UpdateButton() {
  const { status, update, jobs, openDialog } = useUpdates();
  if (!update || (status !== "ready" && status !== "installing")) return null;
  const waiting = jobs > 0;
  return (
    <button
      className="btn btn-primary btn-sm btn-block update-ready"
      onClick={openDialog}
      disabled={status === "installing"}
      title={waiting ? jobs === 1 ? t("Installs once the running job finishes") : t("Installs once {jobs} running jobs finish", { jobs }) : t("See what's new in Anvil {version} and install it", { version: update.version })}
    >
      {status === "installing" ? t("Installing update...") : t("Update ready: v{version}", { version: update.version })}
    </button>
  );
}

import { getLang, msg, t } from "../lib/i18n";
import { fromData } from "../lib/fromData";
import { useEffect, useRef, useState } from "react";
import { VersionButton } from "../lib/updates";
import { api, ENGINE_NAMES, type DownloadItem, type DownloadState, type EngineStatus, type HardwareInfo, type JobDoneEvent, type JobProgressEvent, type PresenceView } from "../lib/api";
import { refreshEngines, useEngineStatus, type StartingEngine } from "../lib/engineStatus";
import { clearSetup, getSetup, ownsDownload, ownsInstall, subscribeSetup } from "../lib/setupAll";
import { ProgressBar, useToast } from "./ui";
import TipsButton from "./TipsButton";
import { gib } from "../lib/rig";
import { modelName } from "../lib/format";

export interface ActiveJob {
  job: number;
  kind: "install" | "download" | "bench" | "tune" | "move";
  /** 0..1 when known. */
  fraction: number | null;
}

const DONE_TITLES: Record<JobDoneEvent["kind"], [string, string]> = {
  install: [msg("Install finished"), msg("Install failed")],
  download: [msg("Download finished"), msg("Download failed")],
  bench: [msg("Benchmark finished"), msg("Benchmark failed")],
  tune: [msg("Tune finished"), msg("Tune failed")],
  move: [msg("Move finished"), msg("Move failed")],
  chat: ["", ""],
  suggest: ["", ""],
};

/** Where a finished job's toast button leads: the shell's goTo (page, one-shot intent). */
export type JobNext = (page: string, intent?: string) => void;

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Live machine state for the shell: running engines and GPU memory (both from the shared engine
 * state, the same poll the Dashboard and Engines use; no timer of its own) and background jobs.
 * A finished install or download toast carries the next step (Open Engines, Run it). */
export function useShellStatus(next?: JobNext) {
  const nextRef = useRef(next);
  nextRef.current = next;
  const shared = useEngineStatus();
  const engines = shared.detected;
  const presence = shared.presence;
  const hardware: HardwareInfo | null = shared.hardware;
  const [jobs, setJobs] = useState<ActiveJob[]>([]);
  const notify = useToast();

  useEffect(() => {
    let offProgress: (() => void) | undefined;
    let offDone: (() => void) | undefined;
    let disposed = false;
    api.onJobProgress((e: JobProgressEvent<Record<string, unknown>>) => {
      const d = e.data ?? {};
      let fraction: number | null = null;
      if (typeof d.downloaded === "number" && typeof d.total === "number" && d.total > 0) fraction = d.downloaded / d.total;
      if (e.kind === "move" && typeof d.done === "number" && typeof d.total === "number" && d.total > 0) fraction = d.done / d.total;
      if (d.type === "request" && typeof d.done === "number" && typeof d.total === "number" && d.total > 0) fraction = d.done / d.total;
      setJobs((list) => {
        const rest = list.filter((j) => j.job !== e.job);
        const prev = list.find((j) => j.job === e.job);
        return [...rest, { job: e.job, kind: e.kind, fraction: fraction ?? prev?.fraction ?? null }].sort((a, b) => a.job - b.job);
      });
    }).then((fn) => { if (disposed) fn(); else offProgress = fn; }).catch(() => {});
    api.onJobDone((e) => {
      setJobs((list) => list.filter((j) => j.job !== e.job));
      if (e.kind === "chat" || e.kind === "suggest") return;
      // The tune's own panel reports a finished tune; a toast only when it ended elsewhere.
      if (e.kind === "tune" && e.ok && document.querySelector("[data-tune-panel]")) return;
      // One-button setup goes on by itself, and says how it ended below.
      if (e.kind === "install" && ownsInstall(e.job)) return;
      const [okTitle, badTitle] = DONE_TITLES[e.kind];
      const go = nextRef.current;
      const action =
        !go ? undefined
        : e.kind === "install" ? { label: e.ok ? t("Open Engines") : t("See why"), onClick: () => go("engines") }
        // An engine pull (Ollama): the model is in the engine, so the next step is a chat.
        : e.kind === "download" && e.ok ? { label: t("Open Chat"), onClick: () => go("chat") }
        : e.kind === "bench" && e.ok ? { label: t("See the result"), onClick: () => go("benchmarks") }
        : e.kind === "tune" && e.ok ? { label: t("See the result"), onClick: () => go("optimize") }
        : undefined;
      notify({ title: t(e.ok ? okTitle : badTitle), text: e.message || undefined, tone: e.ok ? "ok" : "bad", action });
      if (e.kind === "install") void refreshEngines({ force: true });
    }).then((fn) => { if (disposed) fn(); else offDone = fn; }).catch(() => {});
    // The Hugging Face queue: a file that finishes gets a toast whose button selects it on Models,
    // where Run loads it.
    const seen = new Map<string, DownloadState>();
    let offQueue: (() => void) | undefined;
    const onQueue = (items: DownloadItem[]) => {
      for (const i of items) {
        const before = seen.get(i.id);
        seen.set(i.id, i.state);
        if (i.state !== "done" || before === undefined || before === "done" || ownsDownload(i.id)) continue;
        const go = nextRef.current;
        notify({
          title: t("Download finished"),
          text: fileName(i.path),
          tone: "ok",
          action: go ? { label: t("Run it"), onClick: () => go("models", `select:${i.dest}`) } : undefined,
        });
      }
    };
    api.downloadsList().then(onQueue).catch(() => {});
    api.onDownloads(onQueue).then((fn) => { if (disposed) fn(); else offQueue = fn; }).catch(() => {});
    // One-button setup ends at a chat: at once when its panel is on screen, else through a toast,
    // so nobody is pulled off the page they went to meanwhile.
    let phase = getSetup().phase;
    const offSetup = subscribeSetup(() => {
      const s = getSetup();
      if (s.phase === phase) return;
      phase = s.phase;
      const go = nextRef.current;
      const watching = document.querySelector("[data-setup-panel]") !== null;
      if (s.phase === "ready") {
        const chat = s.chat ?? undefined;
        if (watching && go) go("chat", chat);
        else notify({ title: t("Your model is ready"), text: t("It is loaded and waiting for a first question."), tone: "ok", action: go ? { label: t("Chat with it"), onClick: () => go("chat", chat) } : undefined });
        clearSetup();
      } else if (s.phase === "failed" && !watching) {
        notify({ title: t("Setup stopped"), text: s.error ?? undefined, tone: "bad", action: go ? { label: t("See why"), onClick: () => go("home") } : undefined });
      }
    });
    return () => { disposed = true; offProgress?.(); offDone?.(); offQueue?.(); offSetup(); };
  }, [notify]);

  return { engines, hardware, jobs, presence, starting: shared.starting };
}

const JOB_LABEL: Record<ActiveJob["kind"], string> = { install: msg("Installing"), download: msg("Downloading"), bench: msg("Benchmarking"), tune: msg("Tuning"), move: msg("Moving") };

/** The status line, worded here from the same facts as Rust's `summary` (engines::presence). Pure. */
export function presenceSummary({ engines: all, summary }: PresenceView): string {
  if (getLang() === "en" && summary) return summary;
  const loaded = all.filter((p) => p.server === "model_loaded");
  const idle = all.filter((p) => p.server === "no_model" || p.server === "locked");
  const parts: string[] = [];
  if (loaded.length === 1) {
    const [first, ...more] = loaded[0].loaded.map((m) => modelName(m.id));
    parts.push(`${ENGINE_NAMES[loaded[0].kind]}: ${first ?? ""}${more.length ? ` ${t("+{jobs} more", { jobs: more.length })}` : ""}`);
  } else if (loaded.length > 1) parts.push(t("{count} engines with a model loaded", { count: loaded.length }));
  if (idle.length === 1 && loaded.length === 0) parts.push(t("{engine} server on, no model", { engine: ENGINE_NAMES[idle[0].kind] }));
  else if (idle.length > 0) parts.push(idle.length === 1 ? t("1 idle server") : t("{count} idle servers", { count: idle.length }));
  if (parts.length === 0 && all.length > 0) parts.push(t("{engine}: app open, server off", { engine: ENGINE_NAMES[all[0].kind] }));
  return parts.join(" · ") || t("No engine running");
}

/** GiB from MiB, the one memory unit the app shows (see format.bytes). */
function gb(mb: number) {
  return (mb / 1024).toFixed(1);
}

export default function StatusBar({ engines, hardware, jobs, version, preview, onOpenEngines, presence, starting = [] }: {
  engines: EngineStatus[] | null;
  /** Engines started from Anvil that do not answer yet. */
  starting?: StartingEngine[];
  /** When present, says exactly what is up: a loaded model by name, an idle server, an app. */
  presence?: PresenceView | null;
  hardware: HardwareInfo | null;
  jobs: ActiveJob[];
  version: string | null;
  preview: boolean;
  onOpenEngines: () => void;
}) {
  const running = (engines ?? []).filter((e) => e.running);
  const gpu = hardware?.gpus[0] ?? null;
  const ramUsed = hardware ? hardware.ram_total_bytes - hardware.ram_available_bytes : 0;
  const firstJob = jobs[0];
  // Screen readers hear a job start (and the toast when it ends), not every percent of it.
  const [said, setSaid] = useState("");
  const known = useRef<Set<number>>(new Set());
  useEffect(() => {
    const fresh = jobs.filter((j) => !known.current.has(j.job));
    known.current = new Set(jobs.map((j) => j.job));
    if (fresh.length) setSaid(t("Started: {kind}", { kind: t(JOB_LABEL[fresh[0].kind]) }));
  }, [jobs]);

  return (
    <footer className="statusbar" aria-label={t("Status")}>
      <span className="status-item status-engines">
        {starting.length > 0 ? (
          <button type="button" onClick={onOpenEngines} title={t("Waiting for the server to answer")}>
            <span className="dot busy" aria-hidden="true" />
            <span className="truncate status-summary">{t("Starting {kind}", { kind: starting.map((s) => ENGINE_NAMES[s.kind]).join(", ") })}</span>
          </button>
        ) : presence ? (
          <button type="button" onClick={onOpenEngines} title={presence.engines.map((p) => fromData(p.detail)).join("\n") || undefined}>
            <span className={`dot${presence.engines.some((p) => p.server === "model_loaded") ? " ok" : presence.engines.some((p) => p.server !== "off") ? " warn" : ""}`} aria-hidden="true" />
            <span className="truncate status-summary">{presenceSummary(presence)}</span>
          </button>
        ) : (
          <button type="button" onClick={onOpenEngines} title={running.map((e) => `${ENGINE_NAMES[e.kind]} at ${e.base_url}`).join("\n") || undefined}>
            <span className={`dot${running.length ? " ok" : ""}`} aria-hidden="true" />
            {engines == null ? t("Looking for engines") : running.length === 0 ? t("No engine running") : running.length === 1 ? t("{kind} running", { kind: ENGINE_NAMES[running[0].kind] }) : t("{running} engines running", { running: running.length })}
          </button>
        )}
      </span>
      {gpu && (
        <span className="status-item status-gpu" title={gpu.name}>
          <span className="subtle">VRAM</span>
          {gpu.vram_used_mb != null ? (
            <>
              <span className="meter"><ProgressBar label={t("GPU memory in use")} value={gpu.vram_used_mb} max={gpu.vram_total_mb} tone={gpu.vram_used_mb / gpu.vram_total_mb > 0.9 ? "warn" : undefined} /></span>
              <span className="num">{gb(gpu.vram_used_mb)} / {gb(gpu.vram_total_mb)} GiB</span>
            </>
          ) : (
            <span className="num">{gb(gpu.vram_total_mb)} GiB</span>
          )}
          {gpu.utilization_pct != null && <span className="subtle num status-load">{t("{utilization_pct}% load", { utilization_pct: Math.round(gpu.utilization_pct) })}</span>}
        </span>
      )}
      {hardware && (
        <span className="status-item status-ram">
          <span className="subtle">RAM</span>
          <span className="num">{gib(ramUsed)} / {gib(hardware.ram_total_bytes)} GiB</span>
        </span>
      )}
      <span className="sr-only" role="status">{said}</span>
      <span className="status-item status-jobs" title={firstJob ? undefined : t("No active jobs")}>
        <span className={`dot${jobs.length ? " busy" : ""}`} aria-hidden="true" />
        {firstJob ? (
          <>
            {t(JOB_LABEL[firstJob.kind])}
            {firstJob.fraction != null && <span className="num">{Math.round(firstJob.fraction * 100)}%</span>}
            {jobs.length > 1 && <span className="subtle">{t("+{jobs} more", { jobs: jobs.length - 1 })}</span>}
          </>
        ) : (
          <span className="status-jobs-idle">{t("No active jobs")}</span>
        )}
      </span>
      <span className="status-item right">
        <TipsButton />
        {preview && <span className="pill accent" title={t("Running in a browser with sample data")}>{t("Browser preview")}</span>}
        {version && <VersionButton className="num status-version" prefix="Anvil " version={version} />}
      </span>
    </footer>
  );
}

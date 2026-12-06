import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, type EngineStatus, type HardwareInfo, type JobDoneEvent, type JobProgressEvent, type PresenceView } from "../lib/api";
import { refreshEngines, useEngineStatus, type StartingEngine } from "../lib/engineStatus";
import { ProgressBar, useToast } from "./ui";
import TipsButton from "./TipsButton";

export interface ActiveJob {
  job: number;
  kind: "install" | "download" | "bench";
  /** 0..1 when known. */
  fraction: number | null;
}

const POLL_MS = 15_000;

const DONE_TITLES: Record<JobDoneEvent["kind"], [string, string]> = {
  install: ["Install finished", "Install failed"],
  download: ["Download finished", "Download failed"],
  bench: ["Benchmark finished", "Benchmark failed"],
  chat: ["", ""],
  suggest: ["", ""],
};

/** Live machine state for the shell: running engines (the shared engine state, the same answer
 * the Dashboard and Engines show), GPU memory and background jobs. */
export function useShellStatus() {
  const shared = useEngineStatus();
  const engines = shared.detected;
  const presence = shared.presence;
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [jobs, setJobs] = useState<ActiveJob[]>([]);
  const notify = useToast();

  useEffect(() => {
    let cancelled = false;
    const poll = () => {
      api.hardware().then((h) => { if (!cancelled) setHardware(h); }).catch(() => {});
    };
    poll();
    const id = setInterval(poll, POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  useEffect(() => {
    let offProgress: (() => void) | undefined;
    let offDone: (() => void) | undefined;
    let disposed = false;
    api.onJobProgress((e: JobProgressEvent<Record<string, unknown>>) => {
      const d = e.data ?? {};
      let fraction: number | null = null;
      if (typeof d.downloaded === "number" && typeof d.total === "number" && d.total > 0) fraction = d.downloaded / d.total;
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
      const [okTitle, badTitle] = DONE_TITLES[e.kind];
      notify({ title: e.ok ? okTitle : badTitle, text: e.message || undefined, tone: e.ok ? "ok" : "bad" });
      if (e.kind === "install") void refreshEngines({ force: true });
    }).then((fn) => { if (disposed) fn(); else offDone = fn; }).catch(() => {});
    return () => { disposed = true; offProgress?.(); offDone?.(); };
  }, [notify]);

  return { engines, hardware, jobs, presence, starting: shared.starting };
}

const JOB_LABEL: Record<ActiveJob["kind"], string> = { install: "Installing", download: "Downloading", bench: "Benchmarking" };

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

  return (
    <footer className="statusbar" aria-label="Status">
      <span className="status-item status-engines">
        {starting.length > 0 ? (
          <button type="button" onClick={onOpenEngines} title="Waiting for the server to answer">
            <span className="dot busy" aria-hidden="true" />
            <span className="truncate status-summary">Starting {starting.map((s) => ENGINE_NAMES[s.kind]).join(" and ")}</span>
          </button>
        ) : presence ? (
          <button type="button" onClick={onOpenEngines} title={presence.engines.map((p) => p.detail).join("\n") || undefined}>
            <span className={`dot${presence.engines.some((p) => p.server === "model_loaded") ? " ok" : presence.engines.some((p) => p.server !== "off") ? " warn" : ""}`} aria-hidden="true" />
            <span className="truncate status-summary">{presence.summary}</span>
          </button>
        ) : (
          <button type="button" onClick={onOpenEngines} title={running.map((e) => `${ENGINE_NAMES[e.kind]} at ${e.base_url}`).join("\n") || undefined}>
            <span className={`dot${running.length ? " ok" : ""}`} aria-hidden="true" />
            {engines == null ? "Looking for engines" : running.length === 0 ? "No engine running" : running.length === 1 ? `${ENGINE_NAMES[running[0].kind]} running` : `${running.length} engines running`}
          </button>
        )}
      </span>
      {gpu && (
        <span className="status-item status-gpu" title={gpu.name}>
          <span className="subtle">VRAM</span>
          {gpu.vram_used_mb != null ? (
            <>
              <span className="meter"><ProgressBar label="GPU memory in use" value={gpu.vram_used_mb} max={gpu.vram_total_mb} tone={gpu.vram_used_mb / gpu.vram_total_mb > 0.9 ? "warn" : undefined} /></span>
              <span className="num">{gb(gpu.vram_used_mb)} / {gb(gpu.vram_total_mb)} GiB</span>
            </>
          ) : (
            <span className="num">{gb(gpu.vram_total_mb)} GiB</span>
          )}
          {gpu.utilization_pct != null && <span className="subtle num status-load">{Math.round(gpu.utilization_pct)}% load</span>}
        </span>
      )}
      {hardware && (
        <span className="status-item status-ram">
          <span className="subtle">RAM</span>
          <span className="num">{(ramUsed / 1024 ** 3).toFixed(0)} / {(hardware.ram_total_bytes / 1024 ** 3).toFixed(0)} GiB</span>
        </span>
      )}
      <span className="status-item status-jobs" aria-live="polite" title={firstJob ? undefined : "No active jobs"}>
        <span className={`dot${jobs.length ? " busy" : ""}`} aria-hidden="true" />
        {firstJob ? (
          <>
            {JOB_LABEL[firstJob.kind]}
            {firstJob.fraction != null && <span className="num">{Math.round(firstJob.fraction * 100)}%</span>}
            {jobs.length > 1 && <span className="subtle">+{jobs.length - 1} more</span>}
          </>
        ) : (
          <span className="status-jobs-idle">No active jobs</span>
        )}
      </span>
      <span className="status-item right">
        <TipsButton />
        {preview && <span className="pill accent" title="Running in a browser with sample data">Browser preview</span>}
        {version && <span className="num status-version">Anvil {version}</span>}
      </span>
    </footer>
  );
}

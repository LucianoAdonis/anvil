// "Set it up for me" at the top of Get started: one button from an empty PC to a chat. It says
// what it will install and download, and how big, before anything starts (src/lib/setupAll.ts).
import { useEffect, useRef } from "react";
import { ENGINE_NAMES, type DownloadItem, type LibraryFile, type SuggestedEntry } from "../../lib/api";
import { bytes } from "../../lib/format";
import type { EngineAdvice } from "../../lib/recommend";
import { setupRunning, startSetup, stopSetup, useSetup, type SetupPlan } from "../../lib/setupAll";
import { Button, Notice, ProgressBar } from "../ui";
import { activeDownload, downloadLine } from "./firstSteps";

/** What one button would do here, or null when it would not help: a single step is left, there are
 *  several models to choose from, nothing fits this PC, or another download is under way. Pure. */
export function setupPlan({ advice, first, files, downloads }: {
  advice: EngineAdvice | null;
  first: SuggestedEntry | null;
  files: Pick<LibraryFile, "path" | "file_name">[];
  downloads: DownloadItem[];
}): SetupPlan | null {
  if (!advice || files.length > 1) return null;
  const install = advice.present ? null : advice.kind;
  if (files.length === 1) return install ? { install, download: null, file: { path: files[0].path, file_name: files[0].file_name } } : null;
  if (!first || first.fit === "too_big") return null;
  const pending = activeDownload(downloads);
  if (pending && (pending.repo !== first.model.repo || pending.path !== first.model.file)) return null;
  return { install, download: first, file: null };
}

/** "Installs llama.cpp from its official GitHub release, downloads ... and opens a chat." Pure. */
export function setupSentence(plan: SetupPlan): string {
  const parts: string[] = [];
  if (plan.install) parts.push(`installs ${ENGINE_NAMES[plan.install]}${plan.install === "llamacpp" ? " from its official GitHub release" : ""}`);
  if (plan.download) parts.push(`downloads ${plan.download.model.name} (${bytes(plan.download.model.bytes)}) from Hugging Face`);
  parts.push(plan.file ? `loads ${plan.file.file_name}` : "loads it");
  const text = `${parts.join(", ")} and opens a chat.`;
  return text[0].toUpperCase() + text.slice(1);
}

const DOING = { engine: "Installing the engine", model: "Downloading the model", load: "Loading the model into memory" } as const;

export default function SetupAll({ plan, downloads }: { plan: SetupPlan | null; downloads: DownloadItem[] }) {
  const setup = useSetup();
  const running = setupRunning(setup);
  const panel = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  // The button that had the focus is gone once the setup runs: keep the place.
  useEffect(() => {
    if (running && pressed.current) panel.current?.focus();
    pressed.current = false;
  }, [running]);

  if (!running && !plan) return setup.error ? <Notice tone="error">{setup.error}</Notice> : null;

  const item = downloads.find((d) => d.id === setup.downloadId);
  const paused = !!item && item.state === "paused";
  const resumes = !!plan?.download && downloads.some((d) => d.state === "paused" && d.path === plan.download?.model.file);
  const phase = running ? (setup.phase as keyof typeof DOING) : null;

  return (
    <div className="gs-setup" data-setup-panel ref={panel} tabIndex={-1} role="group" aria-label="One-button setup">
      {!running && setup.error && <Notice tone="error">{setup.error}</Notice>}
      <div className="gs-setup-row">
        <div className="gs-text">
          {/* Said once per part; the bar carries the percent. */}
          <span className="cell-main" role="status">{phase ? DOING[phase] : ""}</span>
          {!running && <span className="cell-main">Set up everything in one go</span>}
          <span className="small muted">
            {phase === "model" && item ? `${downloadLine(item)}.${paused ? "" : " You can use the rest of Anvil meanwhile."}`
              : phase === "engine" ? "This can take a minute or two."
              : phase === "load" ? "A chat opens when it is ready. Larger models take longer."
              : plan ? setupSentence(plan) : ""}
          </span>
        </div>
        {!running && plan && (
          <Button size="sm" variant="primary" icon="play" onClick={() => { pressed.current = true; void startSetup(plan); }}>
            {resumes ? "Continue the setup" : "Set it up for me"}
          </Button>
        )}
        {(phase === "engine" || phase === "model") && <Button size="sm" onClick={() => void stopSetup()}>Stop</Button>}
      </div>
      {phase === "model" && item && item.total > 0 && <ProgressBar label="Model download" value={item.downloaded} max={item.total} />}
    </div>
  );
}

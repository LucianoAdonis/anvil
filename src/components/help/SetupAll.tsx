// "Set it up for me" at the top of Get started: one button from an empty PC to a chat. It says
// what it will install and download, and how big, before anything starts (src/lib/setupAll.ts).
import { msg, t } from "../../lib/i18n";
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
  if (plan.install) parts.push(plan.install === "llamacpp" ? t("installs llama.cpp from its official GitHub release") : t("installs {install}", { install: ENGINE_NAMES[plan.install] }));
  if (plan.download) parts.push(t("downloads {name} ({model}) from Hugging Face", { name: plan.download.model.name, model: bytes(plan.download.model.bytes) }));
  parts.push(plan.file ? t("loads {file_name}", { file_name: plan.file.file_name }) : t("loads it"));
  const text = t("{parts} and opens a chat.", { parts: parts.join(", ") });
  return text[0].toUpperCase() + text.slice(1);
}

const DOING = { engine: msg("Installing the engine"), model: msg("Downloading the model"), load: msg("Loading the model into memory") } as const;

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
    <div className="gs-setup" data-setup-panel ref={panel} tabIndex={-1} role="group" aria-label={t("One-button setup")}>
      {!running && setup.error && <Notice tone="error">{setup.error}</Notice>}
      <div className="gs-setup-row">
        <div className="gs-text">
          {/* Said once per part; the bar carries the percent. */}
          <span className="cell-main" role="status">{phase ? t(DOING[phase]) : ""}</span>
          {!running && <span className="cell-main">{t("Set up everything in one go")}</span>}
          <span className="small muted">
            {phase === "model" && item ? paused ? `${downloadLine(item)}.` : t("{item}. You can use the rest of Anvil meanwhile.", { item: downloadLine(item) })
              : phase === "engine" ? setup.engine ? t("Downloading {file}, {percent}% of {size}.", { file: setup.engine.file, percent: setup.engine.percent, size: bytes(setup.engine.mb * 1e6) }) : t("This can take a minute or two.")
              : phase === "load" ? t("A chat opens when it is ready. Larger models take longer.")
              : plan ? setupSentence(plan) : ""}
          </span>
        </div>
        {!running && plan && (
          <Button size="sm" variant="primary" icon="play" onClick={() => { pressed.current = true; void startSetup(plan); }}>
            {resumes ? t("Continue the setup") : t("Set it up for me")}
          </Button>
        )}
        {(phase === "engine" || phase === "model") && <Button size="sm" onClick={() => void stopSetup()}>{t("Stop")}</Button>}
      </div>
      {phase === "engine" && setup.engine && <ProgressBar label={t("Engine download")} value={setup.engine.percent} max={100} />}
      {phase === "model" && item && item.total > 0 && <ProgressBar label={t("Model download")} value={item.downloaded} max={item.total} />}
    </div>
  );
}

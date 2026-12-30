// Home's "Get started" list for a machine that is not set up yet: five steps from an engine to a
// first benchmark, each done or not from state Anvil already has, with one action on the current
// step. It hides itself once every step is done, and never shows for experts.
import { msg, t } from "../../lib/i18n";
import { fromData } from "../../lib/fromData";
import { useEffect, useRef, useState } from "react";
import { api, chatApi, runnableFile, ENGINE_NAMES, type EngineInstall, type EngineStatus, type HardwareInfo, type LibraryFile, type SuggestedEntry } from "../../lib/api";
import { bytes, errorText, modelName } from "../../lib/format";
import { modelIntent, useGoTo } from "../../lib/nav";
import { firstLocalChat, pickFirstModel, recommendEngine } from "../../lib/recommend";
import RunModelButton from "../engines/RunModelButton";
import { Button, Icon, Notice } from "../ui";
import { setupRunning, useSetup } from "../../lib/setupAll";
import SetupAll, { setupPlan } from "./SetupAll";
import { activeDownload, downloadLine, InstallEngineButton, queueFirstModel, useDownloads } from "./firstSteps";

export type StepId = "engine" | "model" | "load" | "chat" | "bench";

export interface StepState {
  engine: boolean;
  model: boolean;
  load: boolean;
  chat: boolean;
  bench: boolean;
}

/** The step to do now: the first one not done, or null when all are. */
export function currentStep(s: StepState): StepId | null {
  return (["engine", "model", "load", "chat", "bench"] as StepId[]).find((id) => !s[id]) ?? null;
}

const TITLES: Record<StepId, string> = {
  engine: msg("Install an engine"),
  model: msg("Download a model"),
  load: msg("Run a model"),
  chat: msg("Chat with it"),
  bench: msg("Run the quick benchmark"),
};

/** Whether an engine Anvil can run models with is on this PC (installed or answering). */
export function engineReady(installs: EngineInstall[], engines: EngineStatus[]): boolean {
  return installs.some((i) => i.installation.installed && i.installation.kind !== "openai") || engines.some((e) => e.running && e.kind !== "openai");
}

export function GettingStarted({ hardware, engines, installs, onInstalled, resultsCount, onActive }: {
  /** Told whether the list shows (a step is left), so the page keeps one primary button. */
  onActive?: (active: boolean) => void;
  hardware: HardwareInfo | null;
  engines: EngineStatus[];
  installs: EngineInstall[] | null;
  /** Read the installs again (after an install finished). */
  onInstalled: () => void;
  resultsCount: number;
}) {
  const goTo = useGoTo();
  const downloads = useDownloads();
  const [library, setLibrary] = useState<LibraryFile[] | null>(null);
  const [chats, setChats] = useState<number | null>(null);
  const [suggested, setSuggested] = useState<SuggestedEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [runOpen, setRunOpen] = useState(false);
  const [queued, setQueued] = useState(false);
  const setup = useSetup();
  const settingUp = setupRunning(setup);
  // The setup installed the engine and moved on: read the installs again.
  const onInstalledRef = useRef(onInstalled);
  onInstalledRef.current = onInstalled;
  useEffect(() => {
    if (setup.phase === "model" || setup.phase === "load") onInstalledRef.current();
  }, [setup.phase]);

  useEffect(() => {
    api.libraryScan().then((l) => setLibrary(l ?? [])).catch(() => setLibrary([]));
    chatApi.list(null).then((c) => setChats(c?.length ?? 0)).catch(() => setChats(0));
    api.suggestedModels().then((s) => setSuggested(s ?? [])).catch(() => {});
  }, []);
  // A finished download lands in the library: read it again.
  const doneCount = downloads.filter((d) => d.state === "done").length;
  useEffect(() => {
    if (doneCount > 0) api.libraryScan().then((l) => setLibrary(l ?? [])).catch(() => {});
  }, [doneCount]);

  const loaded = firstLocalChat(engines);
  const known = installs !== null && library !== null && chats !== null;
  const files = library?.filter(runnableFile) ?? [];
  const state: StepState = {
    engine: engineReady(installs ?? [], engines),
    model: files.length > 0 || !!loaded,
    load: !!loaded,
    chat: (chats ?? 0) > 0,
    bench: resultsCount > 0,
  };
  // Detection can finish while Run is showing its Chat action. Keep the dialog mounted.
  const now = runOpen ? "load" : known ? currentStep(state) : null;
  useEffect(() => { onActive?.(now !== null); }, [now, onActive]);
  if (!now || !installs || !library) return null;

  const advice = hardware ? recommendEngine(hardware, installs, engines) : null;
  const first = pickFirstModel(suggested);
  const pending = activeDownload(downloads);
  const file = files.length === 1 ? files[0] : null;
  const plan = loaded ? null : setupPlan({ advice, first, files, downloads });
  // One primary button: the whole setup when it is offered, else the step's own.
  const variant = plan ? "secondary" : "primary";
  const pick = loaded ? modelIntent({ engine_url: loaded.engine.base_url, model: loaded.model.id }) : null;

  async function queue(entry: SuggestedEntry) {
    setError(null);
    try {
      await queueFirstModel(entry);
      setQueued(true);
    } catch (e) {
      setError(errorText(e));
    }
  }

  function action(id: StepId) {
    switch (id) {
      case "engine":
        return advice ? <InstallEngineButton kind={advice.kind} size="sm" variant={variant} onDone={onInstalled} /> : <Button size="sm" variant={variant} onClick={() => goTo("engines")}>{t("Open Engines")}</Button>;
      case "model":
        if (pending) return <span className="small">{downloadLine(pending)}</span>;
        if (first && !queued) {
          return (
            <>
              <Button size="sm" variant={variant} icon="download" onClick={() => void queue(first)}>{t("Download {name} ({model})", { name: first.model.name, model: bytes(first.model.bytes) })}</Button>
              <Button size="sm" variant="ghost" onClick={() => goTo("discover")}>{t("Browse models")}</Button>
            </>
          );
        }
        return <Button size="sm" variant={variant} icon="sparkles" onClick={() => goTo("discover")}>{t("Find a model")}</Button>;
      case "load":
        return file
          ? <RunModelButton size="sm" variant={variant} target={{ path: file.path, file_name: file.file_name, name: null }} label={file.file_name} onOpenChange={setRunOpen} />
          : <Button size="sm" variant={variant} icon="models" onClick={() => goTo("models")}>{t("Choose from library")}</Button>;
      case "chat":
        return <Button size="sm" variant={variant} icon="chat" onClick={() => goTo("chat", pick ?? undefined)}>{t("Chat")}</Button>;
      case "bench":
        return <Button size="sm" variant={variant} icon="benchmarks" onClick={() => goTo("benchmarks", pick ?? undefined)}>{t("Quick benchmark")}</Button>;
    }
  }

  function detail(id: StepId): string {
    switch (id) {
      case "engine":
        return state.engine ? t("An engine is on this PC.") : advice ? t("{kind} is the one to start with here. {reason}", { kind: ENGINE_NAMES[advice.kind], reason: fromData(advice.reason) }) : t("The program that loads a model and answers.");
      case "model":
        return files.length ? files.length === 1 ? t("1 model available.") : t("{files} models available.", { files: files.length }) : loaded ? t("Already loaded.") : t("Choose a GGUF file suited to this PC.");
      case "load":
        return loaded ? t("{id} is loaded in {kind}.", { id: modelName(loaded.model.id), kind: ENGINE_NAMES[loaded.engine.kind] }) : file ? t("Run loads {file_name} in an installed engine.", { file_name: file.file_name }) : t("Choose a model in your library, then select Run.");
      case "chat":
        return t("Ask a question. Your chat history is stored on this PC.");
      case "bench":
        return t("About a minute: how fast it writes on this PC, and how long the first word takes.");
    }
  }

  const ids: StepId[] = ["engine", "model", "load", "chat", "bench"];
  return (
    <section className="getting-started" aria-label={t("Get started")}>
      <div className="section-head">
        <h2>{t("Get started")}</h2>
        <span className="hint">{t("{id} of 5 done", { id: ids.filter((id) => state[id]).length })}</span>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <SetupAll plan={plan} downloads={downloads} />
      <ol className="gs-steps">
        {ids.map((id, i) => {
          const done = state[id];
          const current = id === now;
          return (
            <li key={id} className={`gs-step${done ? " done" : ""}${current ? " current" : ""}`} aria-current={current ? "step" : undefined}>
              <span className="gs-mark" aria-hidden="true">{done ? <Icon name="check" size={13} /> : i + 1}</span>
              <span className="gs-text">
                <span className="cell-main">{t(TITLES[id])}<span className="sr-only">{done ? t(", done") : current ? t(", next") : ""}</span></span>
                {(current || done) && <span className="small muted">{detail(id)}</span>}
              </span>
              {current && !settingUp && <span className="gs-action">{action(id)}</span>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

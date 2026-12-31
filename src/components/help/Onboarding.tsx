import { msg, rich, t } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, runnableFile, ENGINE_NAMES, type EngineInstall, type EngineStatus, type HardwareInfo, type LibraryFile, type SuggestedEntry } from "../../lib/api";
import RunModelButton from "../engines/RunModelButton";
import { activeDownload, downloadLine, InstallEngineButton, queueFirstModel, useDownloads } from "./firstSteps";
import { EXPERIENCE_CHOICES, useExperience, type Experience } from "../../lib/experience";
import { bytes as formatBytes, errorText, modelName } from "../../lib/format";
import { glossaryEntry } from "../../lib/glossary";
import { modelIntent } from "../../lib/nav";
import { pickFirstModel, recommendEngine, summarizeMachine } from "../../lib/recommend";
import { setupRunning, startSetup, useSetup } from "../../lib/setupAll";
import { Badge, Button, Icon, Modal, Notice, Skeleton, Toggle } from "../ui";
import { GlossaryEntryView } from "./GlossaryEntryView";
import { HelpContext, useHelp } from "./HelpContext";
import { HelpTip } from "./HelpTip";
import { setupPlan, setupSentence } from "./SetupAll";
import { LanguageSelect } from "./LanguageSelect";
import { LoadedModel, loadedModels } from "./LoadedModel";

/** The guide's paths. Experts get none: answering closes the guide. */
type GuideLevel = Exclude<Experience, "expert">;

const STEPS: Record<GuideLevel, string[]> = {
  new: [msg("Your level"), msg("Your PC"), msg("Engine"), msg("First model"), msg("Try it")],
  some: [msg("Your level"), msg("This PC"), msg("First model")],
};

const FIT_TEXT: Record<string, string> = {
  fits: msg("Likely fits in GPU memory"),
  tight: msg("May fit with little room to spare"),
  offload: msg("May run more slowly with CPU offload"),
  too_big: msg("Likely too large"),
};

/** Where to pick the guide up after one of its buttons opened a page. */
export interface GuidePoint {
  step: number;
}

/**
 * The first-run guide. It asks the experience level first: "I run llama.cpp myself" saves it and
 * closes; the other two get a short path (newcomers with the words explained). Skippable at every
 * step, Settings can open it again, and buttons that open a page pause it instead of ending it.
 * It only reads (hardware, engines, suggestions) until the person presses a button that says what
 * it does.
 */
export function Onboarding({ onClose, onNavigate, startAt, initialChecks }: {
  /** Supplied only on first run. Reopening the guide keeps the current preference. */
  initialChecks?: boolean;
  onClose: () => void;
  /** Open a page. With a point, the guide can be picked up there (the shell offers it). */
  onNavigate: (page: string, resume?: GuidePoint, intent?: string) => void;
  /** Reopen at this step, on the level saved in settings. */
  startAt?: GuidePoint;
}) {
  const experience = useExperience();
  const [checks, setChecks] = useState(initialChecks);
  const savingLevel = useRef<Promise<void> | null>(null);
  const help = useHelp();
  const resumeLevel: GuideLevel | null = startAt && experience.chosen && experience.chosen !== "expert" ? experience.chosen : null;
  const [path, setPath] = useState<GuideLevel | null>(resumeLevel);
  const [step, setStep] = useState(resumeLevel ? startAt!.step : 0);
  const [hw, setHw] = useState<HardwareInfo | null>(null);
  const [installs, setInstalls] = useState<EngineInstall[]>([]);
  const [detected, setDetected] = useState<EngineStatus[] | null>(null);
  const [selected, setSelected] = useState(0);
  const [showSetup, setShowSetup] = useState(!!startAt);
  const [suggested, setSuggested] = useState<SuggestedEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState<string | null>(null);
  /** A glossary entry opened from a ? in the guide, shown inside it (a drawer would open behind). */
  const [term, setTerm] = useState<string | null>(null);
  const [library, setLibrary] = useState<LibraryFile[]>([]);
  const downloads = useDownloads();
  const readInstalls = () => api.enginesInstalled().then(setInstalls).catch(() => { /* Keep the last scan. */ });

  useEffect(() => {
    api.hardware().then(setHw).catch((e) => setError(errorText(e)));
    api.libraryScan().then((l) => setLibrary(l ?? [])).catch(() => setLibrary([]));
    void readInstalls();
    api.enginesDetect().then(setDetected).catch(() => {
      setDetected([]);
      setError(t("Could not check for loaded models. You can still follow the setup steps."));
    });
    api.suggestedModels().then(setSuggested).catch(() => setSuggested([]));
  }, []);

  const helpInGuide = useMemo(() => ({ ...help, openGlossary: (id?: string) => (id ? setTerm(id) : help.openGlossary?.()) }), [help]);

  async function finish(then?: string) {
    await savingLevel.current;
    await experience.finishGuide(path, checks);
    onClose();
    if (then && live) onNavigate(then, undefined, modelIntent({ engine_url: live.engine.base_url, model: live.model.id }));
    else if (then) onNavigate(then);
  }

  /** Open a page and keep the place: the shell offers "Back to the guide". */
  async function pause(page: string) {
    await savingLevel.current;
    await experience.finishGuide(path, checks);
    onClose();
    onNavigate(page, { step });
  }

  async function choose(next: Experience) {
    if (next === "expert") {
      await savingLevel.current;
      await experience.finishGuide("expert", checks);
      onClose();
      return;
    }
    setShowSetup(false);
    setPath(next);
    setStep(1);
    savingLevel.current = experience.setLevel(next);
  }

  async function queueDownload(entry: SuggestedEntry) {
    try {
      await queueFirstModel(entry);
      setQueued(entry.model.name);
    } catch (e) {
      setError(errorText(e));
    }
  }

  // Wait for the existing detection pass before suggesting another install or download.
  const running = detected ?? [];
  const choices = useMemo(() => loadedModels(detected ?? []), [detected]);
  const live = choices[selected];
  const steps = !path ? null : live && !showSetup ? [t("Your level"), t("Running here")].map(msg) : STEPS[path];
  const last = steps ? steps.length - 1 : 0;
  const newcomer = path === "new";
  const machine = hw ? summarizeMachine(hw) : null;
  const engine = hw ? recommendEngine(hw, installs, running) : null;
  const first = suggested ? pickFirstModel(suggested) : null;
  const glossary = term ? glossaryEntry(term) : undefined;
  // Which body to show: the level question, then the path's steps by name.
  const view = glossary ? "term" : !steps || step === 0 ? "level" : !detected ? "checking" : steps[step];

  function back() {
    if (step === 1 && live && showSetup) setShowSetup(false);
    else setStep(step - 1);
  }

  const footer = glossary ? (
    <>
      <span className="spacer" />
      <Button variant="primary" onClick={() => setTerm(null)} data-autofocus>{t("Back to the guide")}</Button>
    </>
  ) : (
    <>
      <Button variant="ghost" onClick={() => void finish()}>{t("Skip the guide")}</Button>
      <span className="spacer" />
      {steps && step > 0 && <Button variant="ghost" onClick={back}>{t("Back")}</Button>}
      {view === "Running here" ? (
        <Button iconEnd="chevronRight" onClick={() => setShowSetup(true)}>{t("Show setup steps")}</Button>
      ) : view !== "checking" && steps && step > 0 && (step < last ? (
        <Button variant="primary" onClick={() => setStep(step + 1)} data-autofocus>{t("Next")}</Button>
      ) : (
        <Button variant="primary" icon="check" onClick={() => void finish()} data-autofocus>{t("Done")}</Button>
      ))}
    </>
  );

  const machineList = machine && hw && (
    <dl className="dl">
      <dt>GPU {newcomer && <HelpTip term="vram" />}</dt>
      <dd>{machine.gpuName ?? t("None found")}{machine.vramGb > 0 && <>, {machine.unified ? t("{toFixed} GiB usable (shared with the system)", { toFixed: machine.vramGb.toFixed(1) }) : `${machine.vramGb.toFixed(1)} GiB VRAM`}</>}</dd>
      <dt>RAM</dt>
      <dd>{machine.ramGb.toFixed(0)} GiB</dd>
      <dt>CPU</dt>
      <dd>{t("{cpu_brand} ({cpu_cores} cores)", { cpu_brand: hw.cpu_brand, cpu_cores: hw.cpu_cores })}</dd>
      {view === "This PC" && (
        <>
          <dt>{t("Engines")}</dt>
          <dd>{engineLine(installs, running)}</dd>
        </>
      )}
    </dl>
  );

  const engineCard = engine && (
    <div className="recommend-card">
      <div className="row">
        <strong>{t("Start with {kind}", { kind: ENGINE_NAMES[engine.kind] })}</strong>
        {engine.running ? <Badge tone="ok" dot>{t("Running")}</Badge> : engine.present ? <Badge tone="ok">{t("Installed")}</Badge> : <Badge>{t("Not installed")}</Badge>}
      </div>
      <p className="small">{engine.reason}</p>
      <div className="row">
        {/* The guide does the step itself: the button says what it installs and from where. */}
        {!engine.present && <InstallEngineButton kind={engine.kind} onDone={() => void readInstalls()} />}
        <Button variant={engine.present ? "secondary" : "ghost"} icon="engine" onClick={() => void pause("engines")}>{t("Open Engines")}</Button>
      </div>
    </div>
  );

  // "Try it" with nothing loaded: load the first model here, or say where its download is.
  const files = library.filter(runnableFile);
  const firstFile = (first && files.find((f) => f.file_name === first.model.file.split("/").pop())) ?? files[0] ?? null;
  const pending = activeDownload(downloads);
  // The short way, for someone who does not want to go through the steps.
  const settingUp = setupRunning(useSetup());
  const plan = live || !detected || settingUp ? null : setupPlan({ advice: engine, first, files, downloads });
  const engineHere = installs.some((i) => i.installation.installed) || running.some((e) => e.running);

  const tryIt = live ? (
    <div className="recommend-card">
      <div className="row">
        <strong>{t("{kind} has {id} loaded", { kind: ENGINE_NAMES[live.engine.kind], id: modelName(live.model.id) })}</strong>
        <Badge tone="ok" dot>{t("Ready")}</Badge>
      </div>
      <div className="row">
        <Button variant="primary" icon="chat" onClick={() => void finish("chat")}>{t("Chat with it")}</Button>
        <Button icon="benchmarks" onClick={() => void finish("benchmarks")}>{t("Set up benchmark")}</Button>
      </div>
    </div>
  ) : firstFile && engineHere ? (
    <div className="recommend-card">
      <div className="row">
        <strong>{firstFile.file_name}</strong>
        <Badge tone="ok">{t("In your library")}</Badge>
      </div>
      <p className="small">{t("Run checks which engine can load this file. Confirm the choice, then select Chat with it.")}</p>
      <div className="row">
        <RunModelButton size="md" variant="primary" target={{ path: firstFile.path, file_name: firstFile.file_name, name: null }} label={firstFile.file_name} onLeave={() => void finish()} />
        <Button onClick={() => void pause("models")}>{t("Choose another model")}</Button>
      </div>
    </div>
  ) : (
    <Notice>
      {pending
        ? t("{pending}. When it finishes, choose \"Run it\" on the notice, then review the engine and confirm.", { pending: downloadLine(pending) })
        : !engineHere
          ? t("No model is loaded yet. Install an engine and download a model first; then Run loads it.")
          : t("No model is loaded yet. Download the first model the guide suggests, then Run loads it.")}{" "}
      {!engineHere && <button type="button" className="link-button" onClick={() => void pause("engines")}>{t("Open Engines")}</button>}
    </Notice>
  );

  return (
    <HelpContext.Provider value={helpInGuide}>
      <Modal title={t("Welcome to Anvil")} onClose={() => void finish()} width={660} footer={footer}>
        {steps && step > 0 && !glossary && view !== "checking" && (
          <ol className="steps" aria-label={t("Guide steps")}>
            {steps.map((s, i) => (
              <li key={s} aria-current={i === step ? "step" : undefined} className={i < step ? "done" : undefined}>
                <span className="step-dot" aria-hidden="true">{i < step ? <Icon name="check" size={12} /> : i + 1}</span>
                {t(s)}
              </li>
            ))}
          </ol>
        )}

        {error && <Notice tone="error">{error}</Notice>}

        {view === "term" && glossary && (
          <div className="stack onboarding-body">
            <GlossaryEntryView entry={glossary} onOpen={setTerm} />
          </div>
        )}

        {view === "level" && (
          <div className="stack onboarding-body">
            {/* Both words, so people find it whichever language the guide opened in. */}
            <label className="guide-language"><Icon name="globe" size={15} /><span>Language · Idioma</span><LanguageSelect /></label>
            {checks !== undefined && (
              <Toggle
                label={t("Check GitHub for Anvil and engine updates automatically")}
                hint={t("At startup, every 6 hours and when viewing engine updates. Change this in Settings. Sharing results is off by default.")}
                checked={checks}
                onChange={(e) => setChecks(e.target.checked)}
              />
            )}
            <p className="lead">{t("Use a model you already run or set up your first one. How much should Anvil explain?")}</p>
            <div className="stack" role="group" aria-label={t("Your experience with local models")}>
              {EXPERIENCE_CHOICES.map((c, i) => (
                <button
                  key={c.id}
                  type="button"
                  className="recommend-card level-choice"
                  aria-pressed={experience.chosen === c.id}
                  onClick={() => void choose(c.id)}
                  data-autofocus={i === 0 ? true : undefined}
                >
                  <strong>{t(c.label)}</strong>
                  <span className="small muted">{c.id === "expert" && <>{t("Closes this guide.")}{" "}</>}{t(c.effect)}</span>
                </button>
              ))}
            </div>
            <p className="small muted">{t("With a local model and tools off, your conversation stays on this computer. Downloads and online tools use the network. You can change your level in Settings.")}</p>
          </div>
        )}

        {view === "checking" && (
          <div className="stack onboarding-body" role="status">
            <p>{t("Checking for loaded models…")}</p>
            {machineList ?? <Skeleton height={110} />}
          </div>
        )}

        {view === "Running here" && (
          <div className="stack onboarding-body">
            {newcomer && <p>{rich("Your local model {help} is ready for a chat or a speed test {help2}.", { help: <HelpTip term="model" />, help2: <HelpTip term="benchmark" /> })}</p>}
            <LoadedModel choices={choices} selected={selected} onChange={setSelected} newcomer={newcomer} onOpen={(page) => void finish(page)} />
            {machineList}
          </div>
        )}

        {(view === "Your PC" || view === "This PC") && (
          <div className="stack onboarding-body">
            {!hw ? (
              <Skeleton height={110} />
            ) : (
              <>
                {machineList}
                {machine && <Notice>{machine.verdict}</Notice>}
                {newcomer && <p className="small muted">{t("Models run fastest when they fit entirely in GPU memory (VRAM). Using the CPU as well can slow replies. Memory estimates depend on your settings and other open apps.")}</p>}
                {plan && (
                  <div className="recommend-card">
                    <strong>{t("Set up everything in one go")}</strong>
                    <p className="small">{t("{plan} Home shows how far it is.", { plan: setupSentence(plan) })}</p>
                    <div className="row">
                      <Button icon="play" onClick={() => { void startSetup(plan); void finish("home"); }}>{t("Set it up for me")}</Button>
                      <span className="small muted">{t("Or select Next to go step by step.")}</span>
                    </div>
                  </div>
                )}
                {!newcomer && (engine ? engineCard : <Skeleton height={80} />)}
              </>
            )}
          </div>
        )}

        {view === "Engine" && (
          <div className="stack onboarding-body">
            <p>{rich("An {engine} {help} is the program that loads a model and answers requests. Other apps call it a runtime, backend or server.", { engine: <strong>{t("engine")}</strong>, help: <HelpTip term="engine" /> })}</p>
            {engine ? engineCard : <Skeleton height={80} />}
          </div>
        )}

        {view === "First model" && (
          <div className="stack onboarding-body">
            {newcomer && <p>{rich("A {model} {help} is the file with the AI itself. Its size and {quantization} {help2} help estimate the memory it needs. Longer chats need more memory.", { model: <strong>{t("model")}</strong>, help: <HelpTip term="model" />, help2: <HelpTip term="quantization" />, quantization: <strong>{t("quantization")}</strong> })}</p>}
            {files.length > 0 && (
              <div className="row">
                <Button icon="models" onClick={() => void pause("models")}>{t("Choose from library")}</Button>
                <span className="small muted">{t("You can use a model you already have.")}</span>
              </div>
            )}
            {suggested == null ? (
              <Skeleton height={90} />
            ) : !first ? (
              <Notice>{t("No suggestions are available. See Discover for models and fit estimates.")}</Notice>
            ) : (
              <div className="recommend-card">
                <div className="row">
                  <strong>{first.model.name}</strong>
                  <Badge>{first.model.params}</Badge>
                  <Badge>{first.model.quant}</Badge>
                  <Badge tone={first.fit === "fits" ? "ok" : first.fit === "too_big" ? "bad" : "warn"}>{t(FIT_TEXT[first.fit])}</Badge>
                </div>
                {newcomer && <p className="small">{t(first.model.summary)}</p>}
                <p className="small muted mono">{first.model.repo}/{first.model.file} ({formatBytes(first.model.bytes)})</p>
                <div className="row">
                  {first.downloaded ? (
                    <Badge tone="ok" dot>{t("Already in your library")}</Badge>
                  ) : queued ? (
                    <Badge tone="ok" dot>{t("Added to downloads")}</Badge>
                  ) : (
                    <Button variant="primary" icon="download" onClick={() => void queueDownload(first)}>
                      {t("Download {model} from Hugging Face", { model: formatBytes(first.model.bytes) })}
                    </Button>
                  )}
                  <Button variant="ghost" onClick={() => void pause("discover")}>{t("Browse other models")}</Button>
                </div>
              </div>
            )}
            {!newcomer && tryIt}
          </div>
        )}

        {view === "Try it" && (
          <div className="stack onboarding-body">
            <p>{rich("Try asking “What can I cook with rice, eggs and carrots?” You can also measure reply speed with the quick benchmark {help}.", { help: <HelpTip term="benchmark" /> })}</p>
            {tryIt}
          </div>
        )}
      </Modal>
    </HelpContext.Provider>
  );
}

/** "LM Studio on :1235 (0.3.31), llama.cpp installed" for the dense setup step. */
function engineLine(installs: EngineInstall[], running: EngineStatus[]): string {
  const up = running.filter((e) => e.running && e.kind !== "openai");
  const parts = up.map((e) => {
    const port = e.base_url.match(/:(\d+)/)?.[1];
    return `${ENGINE_NAMES[e.kind]}${port ? ` on :${port}` : ""}${e.version ? ` (${e.version})` : ""}`;
  });
  for (const i of installs) {
    if (i.installation.installed && !up.some((e) => e.kind === i.installation.kind)) parts.push(t("{kind} installed", { kind: ENGINE_NAMES[i.installation.kind] }));
  }
  return parts.length ? parts.join(", ") : t("None found yet");
}

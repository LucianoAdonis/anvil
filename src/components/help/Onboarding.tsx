import { useEffect, useMemo, useState } from "react";
import { api, ENGINE_NAMES, type EngineInstall, type EngineStatus, type HardwareInfo, type LibraryFile, type SuggestedEntry } from "../../lib/api";
import RunModelButton from "../engines/RunModelButton";
import { activeDownload, downloadLine, InstallEngineButton, queueFirstModel, useDownloads } from "./firstSteps";
import { EXPERIENCE_CHOICES, useExperience, type Experience } from "../../lib/experience";
import { bytes as formatBytes, errorText, modelName } from "../../lib/format";
import { glossaryEntry } from "../../lib/glossary";
import { pickFirstModel, recommendEngine, summarizeMachine } from "../../lib/recommend";
import { Badge, Button, Icon, Modal, Notice, Skeleton } from "../ui";
import { GlossaryEntryView } from "./GlossaryEntryView";
import { HelpContext, useHelp } from "./HelpContext";
import { HelpTip } from "./HelpTip";

/** The guide's paths. Experts get none: answering closes the guide. */
type GuideLevel = Exclude<Experience, "expert">;

const STEPS: Record<GuideLevel, string[]> = {
  new: ["Your level", "Your PC", "Engine", "First model", "Try it"],
  some: ["Your level", "This PC", "First model"],
};

const FIT_TEXT: Record<string, string> = {
  fits: "Fits in your GPU memory",
  tight: "Fits, with little room to spare",
  offload: "Partly runs from RAM, slower",
  too_big: "Too big for this PC",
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
export function Onboarding({ onClose, onNavigate, startAt }: {
  onClose: () => void;
  /** Open a page. With a point, the guide can be picked up there (the shell offers it). */
  onNavigate: (page: string, resume?: GuidePoint) => void;
  /** Reopen at this step, on the level saved in settings. */
  startAt?: GuidePoint;
}) {
  const experience = useExperience();
  const help = useHelp();
  const resumeLevel: GuideLevel | null = startAt && experience.chosen && experience.chosen !== "expert" ? experience.chosen : null;
  const [path, setPath] = useState<GuideLevel | null>(resumeLevel);
  const [step, setStep] = useState(resumeLevel ? startAt!.step : 0);
  const [hw, setHw] = useState<HardwareInfo | null>(null);
  const [installs, setInstalls] = useState<EngineInstall[]>([]);
  const [running, setRunning] = useState<EngineStatus[]>([]);
  const [suggested, setSuggested] = useState<SuggestedEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState<string | null>(null);
  /** A glossary entry opened from a ? in the guide, shown inside it (a drawer would open behind). */
  const [term, setTerm] = useState<string | null>(null);
  const [library, setLibrary] = useState<LibraryFile[]>([]);
  const downloads = useDownloads();
  const readInstalls = () => api.enginesInstalled().then(setInstalls).catch(() => {});

  useEffect(() => {
    api.hardware().then(setHw).catch((e) => setError(errorText(e)));
    api.libraryScan().then((l) => setLibrary(l ?? [])).catch(() => {});
    void readInstalls();
    api.enginesDetect().then(setRunning).catch(() => {});
    api.suggestedModels().then(setSuggested).catch(() => setSuggested([]));
  }, []);

  const helpInGuide = useMemo(() => ({ ...help, openGlossary: (id?: string) => (id ? setTerm(id) : help.openGlossary?.()) }), [help]);

  async function finish(then?: string) {
    await experience.finishGuide(path);
    onClose();
    if (then) onNavigate(then);
  }

  /** Open a page and keep the place: the shell offers "Back to the guide". */
  async function pause(page: string) {
    await experience.finishGuide(path);
    onClose();
    onNavigate(page, { step });
  }

  async function choose(next: Experience) {
    if (next === "expert") {
      await experience.finishGuide("expert");
      onClose();
      return;
    }
    setPath(next);
    setStep(1);
    void experience.setLevel(next);
  }

  async function queueDownload(entry: SuggestedEntry) {
    try {
      await queueFirstModel(entry);
      setQueued(entry.model.name);
    } catch (e) {
      setError(errorText(e));
    }
  }

  const steps = path ? STEPS[path] : null;
  const last = steps ? steps.length - 1 : 0;
  const newcomer = path === "new";
  const machine = hw ? summarizeMachine(hw) : null;
  const engine = hw ? recommendEngine(hw, installs, running) : null;
  const first = suggested ? pickFirstModel(suggested) : null;
  const live = running.find((e) => e.running && e.models.some((m) => m.loaded && !m.embedding));
  const liveModel = live?.models.find((m) => m.loaded && !m.embedding)?.id;
  const glossary = term ? glossaryEntry(term) : undefined;
  // Which body to show: the level question, then the path's steps by name.
  const view = glossary ? "term" : !steps || step === 0 ? "level" : steps[step];

  const footer = glossary ? (
    <>
      <span className="spacer" />
      <Button variant="primary" onClick={() => setTerm(null)} data-autofocus>Back to the guide</Button>
    </>
  ) : (
    <>
      <Button variant="ghost" onClick={() => void finish()}>Skip the guide</Button>
      <span className="spacer" />
      {steps && step > 0 && <Button variant="ghost" onClick={() => setStep(step - 1)}>Back</Button>}
      {steps && step > 0 && (step < last ? (
        <Button variant="primary" onClick={() => setStep(step + 1)} data-autofocus>Next</Button>
      ) : (
        <Button variant="primary" icon="check" onClick={() => void finish()} data-autofocus>Done</Button>
      ))}
    </>
  );

  const machineList = machine && hw && (
    <dl className="dl">
      <dt>GPU {newcomer && <HelpTip term="vram" />}</dt>
      <dd>{machine.gpuName ?? "None found"}{machine.vramGb > 0 && <>, {machine.vramGb.toFixed(1)} GiB {machine.unified ? "usable (shared with the system)" : "VRAM"}</>}</dd>
      <dt>RAM</dt>
      <dd>{machine.ramGb.toFixed(0)} GiB</dd>
      <dt>CPU</dt>
      <dd>{hw.cpu_brand} ({hw.cpu_cores} cores)</dd>
      {!newcomer && (
        <>
          <dt>Engines</dt>
          <dd>{engineLine(installs, running)}</dd>
        </>
      )}
    </dl>
  );

  const engineCard = engine && (
    <div className="recommend-card">
      <div className="row">
        <strong>Start with {ENGINE_NAMES[engine.kind]}</strong>
        {engine.running ? <Badge tone="ok" dot>Running</Badge> : engine.present ? <Badge tone="ok">Installed</Badge> : <Badge>Not installed</Badge>}
      </div>
      <p className="small">{engine.reason}</p>
      <div className="row">
        {/* The guide does the step itself: the button says what it installs and from where. */}
        {!engine.present && <InstallEngineButton kind={engine.kind} onDone={() => void readInstalls()} />}
        <Button variant={engine.present ? "secondary" : "ghost"} icon="engine" onClick={() => void pause("engines")}>Open Engines</Button>
      </div>
    </div>
  );

  // "Try it" with nothing loaded: load the first model here, or say where its download is.
  const firstFile = (first && library.find((f) => f.file_name === first.model.file.split("/").pop())) ?? library[0] ?? null;
  const pending = activeDownload(downloads);
  const engineHere = installs.some((i) => i.installation.installed) || running.some((e) => e.running);

  const tryIt = live ? (
    <div className="recommend-card">
      <div className="row">
        <strong>{ENGINE_NAMES[live.kind]} has {liveModel ? modelName(liveModel) : "a model"} loaded</strong>
        <Badge tone="ok" dot>Ready</Badge>
      </div>
      <div className="row">
        <Button variant="primary" icon="chat" onClick={() => void finish("chat")}>Chat with it</Button>
        <Button icon="benchmarks" onClick={() => void finish("benchmarks")}>Run the quick benchmark</Button>
      </div>
    </div>
  ) : firstFile && engineHere ? (
    <div className="recommend-card">
      <div className="row">
        <strong>{firstFile.file_name}</strong>
        <Badge tone="ok">In your library</Badge>
      </div>
      <p className="small">Run loads it in {engine?.present ? ENGINE_NAMES[engine.kind] : "an installed engine"}; then chat with it or run the quick benchmark.</p>
      <div className="row">
        <RunModelButton size="md" variant="primary" target={{ path: firstFile.path, file_name: firstFile.file_name, name: null }} label={firstFile.file_name} />
      </div>
    </div>
  ) : (
    <Notice>
      {pending
        ? `${downloadLine(pending)}. When it finishes, the "Run it" button on its notice loads it.`
        : !engineHere
          ? "No model is loaded yet. Install an engine and download a model first; then Run loads it."
          : "No model is loaded yet. Download the first model the guide suggests, then Run loads it."}{" "}
      {!engineHere && <button type="button" className="link-button" onClick={() => void pause("engines")}>Open Engines</button>}
    </Notice>
  );

  return (
    <HelpContext.Provider value={helpInGuide}>
      <Modal title="Welcome to Anvil" onClose={() => void finish()} width={660} footer={footer}>
        {steps && step > 0 && !glossary && (
          <ol className="steps" aria-label="Guide steps">
            {steps.map((s, i) => (
              <li key={s} aria-current={i === step ? "step" : undefined} className={i < step ? "done" : undefined}>
                <span className="step-dot" aria-hidden="true">{i < step ? <Icon name="check" size={12} /> : i + 1}</span>
                {s}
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
            <p className="lead">Anvil manages your local engines, one shared model library and benchmarks. How much should it explain?</p>
            <div className="stack" role="group" aria-label="Your experience with local models">
              {EXPERIENCE_CHOICES.map((c, i) => (
                <button
                  key={c.id}
                  type="button"
                  className="recommend-card level-choice"
                  aria-pressed={experience.chosen === c.id}
                  onClick={() => void choose(c.id)}
                  data-autofocus={i === 0 ? true : undefined}
                >
                  <strong>{c.label}</strong>
                  <span className="small muted">{c.id === "expert" ? "Closes this guide. " : ""}{c.effect}</span>
                </button>
              ))}
            </div>
            <p className="small muted">Change it any time in Settings. No telemetry, no account: Settings, About lists every network call and folder.</p>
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
                {newcomer && <p className="small muted">Models run fastest when they fit entirely in GPU memory (VRAM). What does not fit runs from RAM, which works but is several times slower.</p>}
                {!newcomer && (engine ? engineCard : <Skeleton height={80} />)}
              </>
            )}
          </div>
        )}

        {view === "Engine" && (
          <div className="stack onboarding-body">
            <p>An <strong>engine</strong> <HelpTip term="engine" /> is the program that loads a model and answers requests. Other apps call it a runtime, backend or server.</p>
            {engine ? engineCard : <Skeleton height={80} />}
          </div>
        )}

        {view === "First model" && (
          <div className="stack onboarding-body">
            {newcomer && <p>A <strong>model</strong> <HelpTip term="model" /> is the file with the AI itself. Its size and its <strong>quantization</strong> <HelpTip term="quantization" /> decide whether it fits.</p>}
            {suggested == null ? (
              <Skeleton height={90} />
            ) : !first ? (
              <Notice>No suggestions are available. Discover lists hundreds of models with a fit check for each.</Notice>
            ) : (
              <div className="recommend-card">
                <div className="row">
                  <strong>{first.model.name}</strong>
                  <Badge>{first.model.params}</Badge>
                  <Badge>{first.model.quant}</Badge>
                  <Badge tone={first.fit === "fits" ? "ok" : first.fit === "too_big" ? "bad" : "warn"}>{FIT_TEXT[first.fit]}</Badge>
                </div>
                {newcomer && <p className="small">{first.model.summary}</p>}
                <p className="small muted mono">{first.model.repo}/{first.model.file} ({formatBytes(first.model.bytes)})</p>
                <div className="row">
                  {first.downloaded ? (
                    <Badge tone="ok" dot>Already in your library</Badge>
                  ) : queued ? (
                    <Badge tone="ok" dot>Added to downloads</Badge>
                  ) : (
                    <Button variant="primary" icon="download" onClick={() => void queueDownload(first)}>
                      Download {formatBytes(first.model.bytes)} from Hugging Face
                    </Button>
                  )}
                  <Button variant="ghost" onClick={() => void pause("discover")}>Browse other models</Button>
                </div>
              </div>
            )}
            {!newcomer && tryIt}
          </div>
        )}

        {view === "Try it" && (
          <div className="stack onboarding-body">
            <p>Talk to the model in Chat, or run the quick benchmark <HelpTip term="benchmark" />: about a minute, and it tells you how fast this model writes on this PC and how long the first word takes.</p>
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
    if (i.installation.installed && !up.some((e) => e.kind === i.installation.kind)) parts.push(`${ENGINE_NAMES[i.installation.kind]} installed`);
  }
  return parts.length ? parts.join(", ") : "None found yet";
}

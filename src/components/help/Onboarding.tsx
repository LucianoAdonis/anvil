import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, type EngineInstall, type EngineStatus, type HardwareInfo, type SuggestedEntry } from "../../lib/api";
import { bytes as formatBytes, errorText } from "../../lib/format";
import { pickFirstModel, recommendEngine, summarizeMachine } from "../../lib/recommend";
import { Badge, Button, Icon, Modal, Notice, Skeleton } from "../ui";
import { HelpTip } from "./HelpTip";

const STEPS = ["Welcome", "Your PC", "Engine", "First model", "Benchmark"] as const;

const FIT_TEXT: Record<string, string> = {
  fits: "Fits in your GPU memory",
  tight: "Fits, with little room to spare",
  offload: "Partly runs from RAM, slower",
  too_big: "Too big for this PC",
};

/**
 * The first-run guide. Skippable at every step, and Settings can open it again. It only reads
 * (hardware, engines, suggestions) until the person presses a button that says what it does.
 */
export function Onboarding({ onClose, onNavigate }: { onClose: () => void; onNavigate: (page: string) => void }) {
  const [step, setStep] = useState(0);
  const [hw, setHw] = useState<HardwareInfo | null>(null);
  const [installs, setInstalls] = useState<EngineInstall[]>([]);
  const [running, setRunning] = useState<EngineStatus[]>([]);
  const [suggested, setSuggested] = useState<SuggestedEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState<string | null>(null);

  useEffect(() => {
    api.hardware().then(setHw).catch((e) => setError(errorText(e)));
    api.enginesInstalled().then(setInstalls).catch(() => {});
    api.enginesDetect().then(setRunning).catch(() => {});
    api.suggestedModels().then(setSuggested).catch(() => setSuggested([]));
  }, []);

  async function finish(then?: string) {
    try {
      const s = await api.settingsGet();
      await api.settingsSave({ ...s, onboarded: true });
    } catch {
      // Closing still works; the guide may show again next time.
    }
    onClose();
    if (then) onNavigate(then);
  }

  async function queueDownload(entry: SuggestedEntry) {
    try {
      await api.downloadEnqueue({ repo: entry.model.repo, path: entry.model.file, sha256: null, size: entry.model.bytes });
      setQueued(entry.model.name);
    } catch (e) {
      setError(errorText(e));
    }
  }

  const machine = hw ? summarizeMachine(hw) : null;
  const engine = hw ? recommendEngine(hw, installs, running) : null;
  const first = suggested ? pickFirstModel(suggested) : null;
  const live = running.find((e) => e.running && e.models.some((m) => m.loaded));

  const footer = (
    <>
      <Button variant="ghost" onClick={() => void finish()}>Skip the guide</Button>
      <span className="spacer" />
      {step > 0 && <Button variant="ghost" onClick={() => setStep(step - 1)}>Back</Button>}
      {step < STEPS.length - 1 ? (
        <Button variant="primary" onClick={() => setStep(step + 1)} data-autofocus>Next</Button>
      ) : (
        <Button variant="primary" icon="check" onClick={() => void finish()} data-autofocus>Done</Button>
      )}
    </>
  );

  return (
    <Modal title="Welcome to Anvil" onClose={() => void finish()} width={660} footer={footer}>
      <ol className="steps" aria-label="Guide steps">
        {STEPS.map((s, i) => (
          <li key={s} aria-current={i === step ? "step" : undefined} className={i < step ? "done" : undefined}>
            <span className="step-dot" aria-hidden="true">{i < step ? <Icon name="check" size={12} /> : i + 1}</span>
            {s}
          </li>
        ))}
      </ol>

      {error && <Notice tone="error">{error}</Notice>}

      {step === 0 && (
        <div className="stack onboarding-body">
          <p className="lead">Anvil runs AI models on your own PC. It finds the engines you have, installs new ones from their official source, keeps your models in one place and measures how fast they run.</p>
          <div className="promise-grid">
            <div className="promise">
              <h3><Icon name="check" size={15} /> What Anvil does</h3>
              <ul>
                <li>Reads your hardware to suggest models that fit.</li>
                <li>Downloads engines and models only from their official sources, after you press a button.</li>
                <li>Shows the exact command before it starts an engine.</li>
                <li>Keeps everything it writes in one folder you can move or delete.</li>
              </ul>
            </div>
            <div className="promise">
              <h3><Icon name="x" size={15} /> What Anvil never does</h3>
              <ul>
                <li>Change an engine's own settings or files without asking.</li>
                <li>Send telemetry or analytics. There is no account.</li>
                <li>Share benchmark results unless you turn sharing on and press Share.</li>
                <li>Run anything as administrator without telling you first.</li>
              </ul>
            </div>
          </div>
          <p className="small muted">The details, including every network call and every folder, are in Settings, About, "What Anvil changes on your PC".</p>
        </div>
      )}

      {step === 1 && (
        <div className="stack onboarding-body">
          {!hw ? (
            <Skeleton height={110} />
          ) : (
            <>
              <dl className="dl">
                <dt>GPU <HelpTip term="vram" /></dt>
                <dd>{machine?.gpuName ?? "None found"}{machine && machine.vramGb > 0 && <>, {machine.vramGb.toFixed(1)} GB {machine.unified ? "usable (shared with the system)" : "VRAM"}</>}</dd>
                <dt>RAM</dt>
                <dd>{machine?.ramGb.toFixed(0)} GB</dd>
                <dt>CPU</dt>
                <dd>{hw.cpu_brand} ({hw.cpu_cores} cores)</dd>
              </dl>
              <Notice>{machine?.verdict}</Notice>
              <p className="small muted">Models run fastest when they fit entirely in GPU memory (VRAM). What does not fit runs from RAM, which works but is several times slower.</p>
            </>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="stack onboarding-body">
          <p>An <strong>engine</strong> <HelpTip term="engine" /> is the program that loads a model and answers requests. Other apps call it a runtime, backend or server.</p>
          {!engine ? (
            <Skeleton height={80} />
          ) : (
            <div className="recommend-card">
              <div className="row">
                <strong>Start with {ENGINE_NAMES[engine.kind]}</strong>
                {engine.running ? <Badge tone="ok" dot>Running</Badge> : engine.present ? <Badge tone="ok">Installed</Badge> : <Badge>Not installed</Badge>}
              </div>
              <p className="small">{engine.reason}</p>
            </div>
          )}
          <p className="small muted">You can add others later. The Engines page shows each one's license and what it is good at.</p>
          <div className="row">
            <Button icon="engine" onClick={() => void finish("engines")}>Open Engines</Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="stack onboarding-body">
          <p>A <strong>model</strong> <HelpTip term="model" /> is the file with the AI itself. Its size and its <strong>quantization</strong> <HelpTip term="quantization" /> decide whether it fits.</p>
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
              <p className="small">{first.model.summary}</p>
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
                <Button variant="ghost" onClick={() => void finish("discover")}>Browse other models</Button>
              </div>
            </div>
          )}
        </div>
      )}

      {step === 4 && (
        <div className="stack onboarding-body">
          <p>A quick benchmark <HelpTip term="benchmark" /> takes about a minute and tells you how fast this model runs on this PC: words per second while writing, and the wait before the first word.</p>
          {live ? (
            <div className="recommend-card">
              <div className="row">
                <strong>{ENGINE_NAMES[live.kind]} is running {live.models.find((m) => m.loaded)?.id}</strong>
                <Badge tone="ok" dot>Ready</Badge>
              </div>
              <div className="row">
                <Button variant="primary" icon="benchmarks" onClick={() => void finish("benchmarks")}>Run the quick benchmark</Button>
              </div>
            </div>
          ) : (
            <Notice>No engine has a model loaded yet. Start one from Engines or Profiles, then open Benchmarks and press Run.</Notice>
          )}
          <p className="small muted">Results stay on this PC. Sharing them is a separate, opt-in setting.</p>
        </div>
      )}
    </Modal>
  );
}

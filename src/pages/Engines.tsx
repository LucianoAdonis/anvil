import { useEffect, useRef, useState } from "react";
import { api, engineMoreApi, engineOpsApi, type EngineStatus, type CatalogEntry, type StartedEngine, type EngineKind, type EnginePresence, type Thinking, ENGINE_NAMES } from "../lib/api";
import { errorText, modelName } from "../lib/format";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import EngineStatusPanel from "../components/engines/EngineStatusPanel";
import EngineUpdates from "../components/engines/EngineUpdates";
import EngineBuilds from "../components/engines/EngineBuilds";
import { Badge, Button, Card, Chip, Drawer, EmptyState, Icon, Menu, Modal, Notice, PageHeader, ProgressBar, Section, SkeletonCards, TableWrap, type MenuEntry } from "../components/ui";
import { engineProfilesIntent, optimizeIntent, useGoTo } from "../lib/nav";
import { HelpTip } from "../components/help/HelpTip";
import EngineKeyDialog from "../components/engines/EngineKeyDialog";
import EngineModels, { MODEL_OPS_KINDS } from "../components/engines/EngineModels";
import { presenceTone } from "../components/engines/presence";
import { dismissTimeout, isStarting, refreshEngines, startingLabel, trackStart, useEngineStatus, type StartingEngine } from "../lib/engineStatus";
import { scrollToAnchor, takeJump } from "../lib/jump";

type LaunchFormState = { kind: EngineKind; model: string; port: number };

const PLATFORM_LABEL = { windows: "Windows", macos: "macOS", linux: "Linux" } as const;

/** Port each launchable engine listens on unless the launch form says otherwise. */
const LAUNCH_PORT: Partial<Record<EngineKind, number>> = {
  // MLX-LM: 8090, not its own default 8080, which llamafile, llama-swap and Strata use (docs/MLX.md).
  strata: 8080, llamacpp: 8080, lmstudio: 1234, ollama: 11434, koboldcpp: 5001, llamafile: 8080, llamaswap: 8080, mlxlm: 8090,
};

/** Engines that serve a GGUF file picked from the library. */
const LIBRARY_MODEL: EngineKind[] = ["llamacpp", "koboldcpp", "llamafile"];

/** Engines that take the model as typed text; `required` ones cannot start without it. */
const TEXT_MODEL: Partial<Record<EngineKind, { label: string; placeholder: string; required: boolean }>> = {
  lmstudio: { label: "Model", placeholder: "Model key, for example qwen3.6-35b-a3b", required: false },
  mlxlm: { label: "Model", placeholder: "An MLX folder from the list, or a Hugging Face id such as mlx-community/Qwen3-1.7B-4bit", required: true },
  llamaswap: { label: "Config file", placeholder: "Path to llama-swap's YAML config", required: true },
};

function needsModel(kind: EngineKind) {
  return kind === "strata" || LIBRARY_MODEL.includes(kind);
}

/** Whether a quick launch of `kind` with `model` is ready only once a model is loaded. */
export function launchWantsModel(kind: EngineKind, model: string): boolean {
  if (kind === "lmstudio") return model.trim() !== "";
  return kind !== "ollama" && kind !== "llamaswap";
}

/** The current time, ticking every second while `on` (for "Starting (12 s)"). */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

/** Engines that profiles and the optimizer cover. */
const PROFILE_ENGINES: EngineKind[] = ["lmstudio", "llamacpp", "ollama", "strata"];

export default function Engines() {
  const goTo = useGoTo();
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  // Running servers, presence and Anvil's own starts: the shared engine state, polled while this
  // page is open and refreshed after every launch, load and stop (src/lib/engineStatus.ts).
  const engines = useEngineStatus();
  const running: EngineStatus[] = engines.detected ?? [];
  const started: StartedEngine[] = engines.started;
  const presence = engines.presence;
  const [loaded, setLoaded] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const detectError = actionError ?? engines.error;
  const setDetectError = setActionError;
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [log, setLog] = useState("");
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [consoleLog, setConsoleLog] = useState<string | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleTitle, setConsoleTitle] = useState("Console");
  const consoleProfile = useRef<string | null>(null);

  // Bumped after installs and launches so the status, builds and versions panels reload.
  const [panelsKey, setPanelsKey] = useState(0);
  const now = useNow(engines.starting.length > 0);
  const [keyFor, setKeyFor] = useState<{ kind: EngineKind; baseUrl: string | null } | null>(null);
  const [modelsFor, setModelsFor] = useState<EngineKind | null>(null);

  // Arriving from the Dashboard at a section (versions, status, a card).
  useEffect(() => {
    const a = takeJump("engines");
    if (a) scrollToAnchor(a);
  }, []);

  // Launch dialog: one open at a time.
  const [openFor, setOpenFor] = useState<EngineKind | null>(null);
  const [form, setForm] = useState<LaunchFormState>({ kind: "strata", model: "", port: 8080 });
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);

  function openLaunch(kind: EngineKind) {
    setForm({ kind, model: "", port: LAUNCH_PORT[kind] ?? 8080 });
    setLaunchError(null);
    setOpenFor(kind);
  }

  function closeLaunch() { setOpenFor(null); }

  // Guard against launching with no model selected (the backend would reject it anyway).
  function handleLaunch(kind: EngineKind) {
    if ((needsModel(kind) || TEXT_MODEL[kind]?.required) && !form.model.trim()) {
      setLaunchError(`Select a ${ENGINE_NAMES[kind]} model before starting.`);
      return;
    }
    // A second press while the first start is still running would start a second server (or
    // load a second copy of the model in LM Studio).
    if (launching || isStarting(kind)) return;
    setLaunching(true);
    setLaunchError(null);
    consoleProfile.current = `${kind}-quick`;
    api.engineLaunch({ engine: kind, model: form.model || null, port: form.port, context: null, parallel: null })
      .then((startedEngine) => {
        consoleProfile.current = startedEngine.profile;
        setPanelsKey((k) => k + 1);
        setConsoleTitle(`${ENGINE_NAMES[kind]} console`);
        setOpenFor(null);
        setConsoleOpen(true);
        // Poll until the server answers (with the model, when one was asked for): the card
        // shows "Starting" meanwhile, and every view updates when it is up.
        void trackStart(kind, { baseUrl: startedEngine.base_url, wantModel: launchWantsModel(kind, form.model) }).then(() => setPanelsKey((k) => k + 1));
        // Fetch logs using the profile returned by launch.
        api.engineLogs(startedEngine.profile).then((lines) => {
          setConsoleLog(lines.join("\n"));
        }).catch(() => {});
      })
      .catch((e) => setLaunchError(errorText(e)))
      .finally(() => setLaunching(false));
  }

  // Initial load on mount.
  useEffect(() => { void refresh(false); }, []);

  /** The catalog, and the shared engine state (`force`: a new answer, not one already on its way). */
  async function refresh(force = true) {
    setActionError(null);
    const [catalogRes] = await Promise.allSettled([
      api.engineCatalog(),
      refreshEngines({ force }),
    ]);
    if (catalogRes.status === "fulfilled") setCatalog(catalogRes.value);
    else setCatalogError(errorText(catalogRes.reason));
    setLoaded(true);
  }

  // Live engine output for the console of the engine launched from here.
  useEffect(() => {
    let unsub: (() => void) | undefined;
    let disposed = false;
    api.onEngineLog((e) => {
      if (e.profile === consoleProfile.current) setConsoleLog((prev) => (prev ? `${prev}\n${e.line}` : e.line));
    }).then((fn) => { if (disposed) fn(); else unsub = fn; }).catch(() => {});
    return () => { disposed = true; unsub?.(); };
  }, []);

  // Install progress and completion.
  useEffect(() => {
    let unlistenProgress: (() => void) | undefined;
    let unlistenDone: (() => void) | undefined;
    let disposed = false;

    async function subscribe() {
      try {
        const p = await api.onJobProgress((e) => {
          if (e.kind !== "install") return;
          const dataStr = typeof e.data === "string" ? e.data : JSON.stringify(e.data);
          setLog((prev) => (prev ? `${prev}\n${dataStr}` : dataStr));
        });
        if (disposed) p(); else unlistenProgress = p;

        const d = await api.onJobDone(async (e) => {
          if (e.kind !== "install") return;
          if (e.ok) {
            setDoneMsg("Installation complete.");
            setPanelsKey((k) => k + 1);
            const [cat] = await Promise.all([api.engineCatalog(), refreshEngines({ force: true })]);
            setCatalog(cat);
          } else {
            setDoneMsg(e.message);
          }
        });
        if (disposed) d(); else unlistenDone = d;
      } catch { /* events are unavailable outside Tauri */ }
    }

    void subscribe();
    return () => { disposed = true; unlistenProgress?.(); unlistenDone?.(); };
  }, []);

  // `tag` installs that release next to the versions already installed (Engine versions panel).
  async function handleInstall(kind: EngineKind, tag?: string) {
    setLog("");
    setDoneMsg(null);
    setConsoleTitle(tag ? `Installing ${ENGINE_NAMES[kind]} ${tag}` : `Installing ${ENGINE_NAMES[kind]}`);
    setConsoleOpen(true);
    const plan = catalog.find((c) => c.info.kind === kind)?.plan;
    try {
      if (plan?.release) await (tag ? engineMoreApi.installRelease(kind, tag) : engineMoreApi.installRelease(kind));
      else await (tag ? api.engineInstall(kind, tag) : api.engineInstall(kind));
    } catch (e) { setDetectError(errorText(e)); }
  }

  function createProfile(e: EngineStatus, modelId: string, contextLength: number | null) {
    const portMatch = e.base_url.match(/:(\d+)$/);
    const port = portMatch ? parseInt(portMatch[1], 10) : null;
    const name = `${e.kind}-${modelId}`.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 60);
    api.profileSave({
      name, engine: e.kind, model: modelId, port, context: contextLength ? Math.min(contextLength, 32768) : 8192, parallel: 1, gpu_layers: "max", kv_cache: null, flash_attention: null, thinking: "off" as Thinking, temperature: null,
    }).then(() => setDoneMsg(`Profile ${name} created.`)).catch((err) => setDetectError(errorText(err)));
  }

  const startedByKind = new Map<string, StartedEngine>();
  for (const s of started) startedByKind.set(s.engine, s);
  const runningKinds = new Set(running.filter((r) => r.running).map((r) => r.kind));

  // Sort catalog by rank ascending; null ranks go last.
  const sortedCatalog = [...catalog].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
  const openEntry = sortedCatalog.find((c) => c.info.kind === openFor) ?? null;
  const launchable = sortedCatalog.filter((c) => c.info.can_launch);
  const connectOnly = sortedCatalog.filter((c) => !c.info.can_launch);

  function cardFor(entry: CatalogEntry) {
    const kind = entry.info.kind;
    const startedFor = startedByKind.get(kind);
    const p = presence?.engines.find((e) => e.kind === kind);
    return (
      <PackageCard
        key={kind}
        entry={entry}
        presence={p}
        starting={engines.starting.find((s) => s.kind === kind)}
        now={now}
        onKey={() => setKeyFor({ kind, baseUrl: p?.base_url ?? running.find((r) => r.kind === kind)?.base_url ?? null })}
        onModels={MODEL_OPS_KINDS.includes(kind) && entry.installation.installed ? () => setModelsFor(kind) : undefined}
        running={runningKinds.has(kind) || !!startedFor}
        startedFor={startedFor}
        hasConsole={hasConsole}
        onInstall={() => void handleInstall(kind)}
        onLaunch={() => openLaunch(kind)}
        onStop={(profile) => { api.engineStop(profile).then(() => { void refreshEngines({ force: true }); setPanelsKey((k) => k + 1); }).catch((err) => setDetectError(errorText(err))); }}
        onConsole={() => setConsoleOpen(true)}
        onProfiles={PROFILE_ENGINES.includes(kind) ? () => goTo("profiles", engineProfilesIntent(kind)) : undefined}
        onOptimize={PROFILE_ENGINES.includes(kind) ? () => {
          const r = running.find((x) => x.running && x.kind === kind);
          const m = r?.models.find((x) => x.loaded && !x.embedding) ?? r?.models.find((x) => !x.embedding);
          goTo("optimize", optimizeIntent({ engine: kind, model: m?.id ?? "" }));
        } : undefined}
      />
    );
  }
  const hasConsole = !!(log || consoleLog);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Run"
        title="Engines"
        description="Install, launch and stop local inference engines. Anvil downloads only from each project's official source."
        actions={
          <>
            {hasConsole && <Button icon="terminal" onClick={() => setConsoleOpen(true)}>Console</Button>}
            <Button icon="refresh" onClick={() => void refresh()}>Refresh</Button>
          </>
        }
      />

      {detectError && <Notice tone="error">{detectError}</Notice>}
      {catalogError && <Notice tone="error">{catalogError}</Notice>}
      {engines.timedOut.map((t) => (
        <Notice key={t.kind} tone="warn">
          {t.message}{" "}
          <button type="button" className="link-button" onClick={() => setConsoleOpen(true)}>Open console</button>{" "}
          <button type="button" className="link-button" onClick={() => dismissTimeout(t.kind)}>Dismiss</button>
        </Notice>
      ))}
      {doneMsg && <Notice tone="success">{doneMsg}</Notice>}

      <EngineExplainer />

      <div id="engine-packages" />
      <Section title="Packages" hint="Anvil installs and starts these; sorted by fit for this PC">
        {!loaded && catalog.length === 0 ? (
          <SkeletonCards count={4} label="Loading engines" />
        ) : (
          <div className="grid-cards">
            {launchable.map((entry) => cardFor(entry))}
          </div>
        )}
      </Section>

      {connectOnly.length > 0 && (
        <Section title="Detect and connect" hint="Start these yourself; Anvil finds them on their ports and points your tools at them">
          <div className="grid-cards">
            {connectOnly.map((entry) => cardFor(entry))}
          </div>
        </Section>
      )}

      <div id="engine-running" />
      <Section title="Running now" hint={running.length ? `${running.length} detected on local ports` : undefined}>
        {running.length === 0 ? (
          <EmptyState icon="engine" title="No engines running">
            Launch an engine from a card above to see it here.
          </EmptyState>
        ) : (
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Engine</th>
                  <th>Address</th>
                  <th>Version</th>
                  <th>Loaded models</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {running.map((e) => {
                  const meta = engineMeta(e.kind);
                  const chatModels = e.models.filter((m) => m.loaded && !m.embedding);
                  const pr = presence?.engines.find((p) => p.base_url === e.base_url);
                  return (
                    <tr key={e.base_url}>
                      <td>
                        <div className="cell-flex">
                          <EngineIcon monogram={meta.monogram} color={meta.color} size={28} kind={e.kind} name={ENGINE_NAMES[e.kind]} />
                          <div className="stack" style={{ gap: 2 }}>
                            <span className="cell-main">{ENGINE_NAMES[e.kind]}</span>
                            {pr && <Badge tone={presenceTone(pr)} dot title={pr.detail}>{pr.label}</Badge>}
                          </div>
                        </div>
                      </td>
                      <td className="mono">{e.base_url}</td>
                      <td className="mono">{e.version ?? "unknown"}</td>
                      <td>
                        <div className="stack" style={{ gap: 6 }}>
                          {chatModels.length === 0 && <span className="muted">none</span>}
                          {chatModels.map((m) => (
                            <div key={m.id} className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                              <Chip accent title={m.id}>{modelName(m.id)}</Chip>
                              {m.context_length && <span className="small subtle num">{m.context_length.toLocaleString("en-US")} ctx</span>}
                              <Button
                                size="sm"
                                variant="ghost"
                                icon="plus"
                                aria-label={`Create profile for ${m.id}`}
                                title="Create a profile from this model"
                                onClick={() => createProfile(e, m.id, m.context_length)}
                              />
                              {PROFILE_ENGINES.includes(e.kind) && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  icon="zap"
                                  aria-label={`Optimize ${m.id}`}
                                  title="Open Optimize with this engine and model"
                                  onClick={() => goTo("optimize", optimizeIntent({ engine: e.kind, model: m.id, context: m.context_length }))}
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      </td>
                      <td className="muted">{e.note ?? "none"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <div id="engine-status"><EngineStatusPanel refreshKey={panelsKey} /></div>
      <div id="engine-versions"><EngineUpdates onUpdate={(kind) => void handleInstall(kind)} /></div>
      <div id="engine-builds"><EngineBuilds refreshKey={panelsKey} onInstall={(kind, tag) => void handleInstall(kind, tag)} /></div>

      {keyFor && <EngineKeyDialog kind={keyFor.kind} baseUrl={keyFor.baseUrl} onClose={() => setKeyFor(null)} onChanged={() => void refresh()} />}
      {modelsFor && <EngineModels kind={modelsFor} onClose={() => setModelsFor(null)} onChanged={() => { setPanelsKey((k) => k + 1); void refreshEngines({ force: true }); }} />}

      {openEntry && (
        <Modal title={`Launch ${openEntry.info.name}`} onClose={closeLaunch}>
          <LaunchForm
            key={openEntry.info.kind}
            kind={openEntry.info.kind}
            form={form}
            setForm={setForm}
            error={launchError}
            launching={launching || isStarting(openEntry.info.kind)}
            onLaunch={() => handleLaunch(openEntry.info.kind)}
            onCancel={closeLaunch}
          />
        </Modal>
      )}

      {consoleOpen && (
        <Drawer title={consoleTitle} subtitle="Engine output, newest at the bottom" onClose={() => setConsoleOpen(false)} width={680}>
          {log || consoleLog ? (
            <div className="stack">
              {log && <pre className="console">{log}</pre>}
              {consoleLog && <pre className="console" style={{ maxHeight: "none" }}>{consoleLog}</pre>}
            </div>
          ) : (
            <EmptyState icon="terminal" title="Waiting for output" compact>Lines appear here as the engine prints them.</EmptyState>
          )}
        </Drawer>
      )}
    </div>
  );
}

// Launch form, shown inside the launch dialog.
function LaunchForm({ kind, form, setForm, onLaunch, onCancel, error, launching }: {
  kind: EngineKind;
  form: LaunchFormState;
  setForm: React.Dispatch<React.SetStateAction<LaunchFormState>>;
  onLaunch: () => void;
  onCancel: () => void;
  error: string | null;
  launching: boolean;
}) {
  const [modelOptions, setModelOptions] = useState<{ id: string; name: string; disabled?: boolean }[]>([]);
  const [textSuggestions, setTextSuggestions] = useState<{ id: string; name: string }[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    setModelsLoaded(false);
    setLoadError(null);
    let cancelled = false;

    const applyOptions = (opts: { id: string; name: string; disabled?: boolean }[]) => {
      if (cancelled) return;
      setModelOptions(opts);
      // Auto-select the first usable option only when nothing is selected yet.
      if (form.model === "") {
        const first = opts.find((o) => !o.disabled) ?? null;
        if (first) setForm((f) => ({ ...f, model: first.id }));
      }
      setModelsLoaded(true);
    };

    if (kind === "strata") {
      api.strataModels().then((models) => applyOptions(models.map((m) => ({ id: m.id, name: `${m.name}${m.note ? ` (${m.note})` : ""}`, disabled: !m.runnable }))))
        .catch((e) => { if (!cancelled) { setModelOptions([]); setLoadError(errorText(e)); setModelsLoaded(true); } });
    } else if (LIBRARY_MODEL.includes(kind)) {
      api.libraryScan().then((files) => applyOptions(files.filter((f) => !f.file_name.includes("mmproj") && !f.file_name.includes("_shard")).map((f) => ({ id: f.path, name: `${f.file_name} (${f.size})` }))))
        .catch((e) => { if (!cancelled) { setModelOptions([]); setLoadError(errorText(e)); setModelsLoaded(true); } });
    } else if (kind === "mlxlm") {
      // MLX folders downloaded into the models folder are offered as suggestions for the text
      // input; a Hugging Face id typed by hand also works (mlx_lm.server downloads it).
      engineOpsApi.localModels("mlxlm").then((models) => {
        if (cancelled) return;
        setTextSuggestions(models.map((m) => ({ id: m.id, name: `${m.name}${m.quantization ? ` (${m.quantization})` : ""}` })));
        if (form.model === "" && models[0]) setForm((f) => ({ ...f, model: models[0].id }));
        setModelsLoaded(true);
      }).catch(() => { if (!cancelled) setModelsLoaded(true); });
      setModelOptions([]);
    } else {
      // LM Studio and llama-swap use a text input; Ollama needs no model. Always ready.
      setModelOptions([]);
      setModelsLoaded(true);
    }
    return () => { cancelled = true; };
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickModel = needsModel(kind);
  const text = TEXT_MODEL[kind];
  const hasModels = modelOptions.length > 0;
  const startDisabled = !modelsLoaded || (pickModel && (!hasModels || form.model === "")) || (!!text?.required && !form.model.trim());

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!startDisabled) onLaunch();
      }}
    >
      {error && <Notice tone="error">{error}</Notice>}
      <div className="form-3" style={{ gridTemplateColumns: "minmax(0, 1fr) 120px" }}>
        {pickModel && hasModels && (
          <label>Model
            <select value={form.model} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}>
              <option value="">Select a model</option>
              {modelOptions.map((o) => (
                <option key={o.id} value={o.id} disabled={o.disabled}>{o.name}</option>
              ))}
            </select>
          </label>
        )}
        {text && (
          <label>{text.label}
            <input type="text" value={form.model} placeholder={text.placeholder} list={textSuggestions.length ? `launch-models-${kind}` : undefined} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))} />
            {textSuggestions.length > 0 && (
              <datalist id={`launch-models-${kind}`}>
                {textSuggestions.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </datalist>
            )}
          </label>
        )}
        {!text && (kind === "ollama" || (pickModel && !hasModels)) && <div />}
        <label><span>Port <HelpTip term="port" /></span>
          <input type="number" value={form.port} onChange={(e) => setForm((f) => ({ ...f, port: parseInt(e.target.value, 10) || 8080 }))} />
        </label>
      </div>
      {pickModel && !hasModels && modelsLoaded && (
        <p className="muted small">
          {loadError ? `Could not load models: ${loadError}` : kind === "strata"
            ? "No runnable Strata models found; check that Strata is installed and has a model configured."
            : "No GGUF files found in your library."}
        </p>
      )}
      {pickModel && hasModels && form.model === "" && (
        <p className="muted small">Select a model to continue.</p>
      )}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" icon="play" disabled={startDisabled} loading={launching}>
          {modelsLoaded ? "Start" : "Loading models"}
        </Button>
      </div>
    </form>
  );
}

// What an engine is, and the other words for it, so people coming from other apps recognise it.
function EngineExplainer() {
  return (
    <Card as="section" className="engine-explainer" aria-labelledby="engine-explainer-title">
      <div className="engine-explainer-icon"><Icon name="engine" size={20} /></div>
      <div className="engine-explainer-body">
        <h2 id="engine-explainer-title">What is an engine? <HelpTip term="engine" /></h2>
        <p>
          The program that loads a model file into memory and answers requests over HTTP. Other apps call it a
          {" "}<strong>runtime</strong>, <strong>backend</strong>, <strong>inference server</strong> or <strong>loader</strong>; it is the same thing.
          Anvil installs and starts some engines itself, and connects to the others when they are running.
        </p>
        <div className="engine-explainer-terms" aria-label="Where each word comes from">
          <Chip title="LM Studio calls its llama.cpp and MLX engines runtimes">runtime: LM Studio</Chip>
          <Chip title="LocalAI installs backends on demand">backend: LocalAI</Chip>
          <Chip title="vLLM describes itself as an inference and serving engine">inference server: vLLM, SGLang</Chip>
          <Chip title="text-generation-webui picks a loader per model">loader: text-generation-webui</Chip>
        </div>
      </div>
    </Card>
  );
}

/** Text with `code` spans rendered as code. */
function withCode(text: string) {
  return text.split("`").map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part));
}

function PackageCard({ entry, presence, starting, now, onKey, onModels, running, startedFor, hasConsole, onInstall, onLaunch, onStop, onConsole, onProfiles, onOptimize }: {
  entry: CatalogEntry;
  presence?: EnginePresence;
  /** Started from Anvil and not answering yet. */
  starting?: StartingEngine;
  now: number;
  onKey: () => void;
  onModels?: () => void;
  running: boolean;
  startedFor: StartedEngine | undefined;
  hasConsole: boolean;
  onInstall: () => void;
  onLaunch: () => void;
  onStop: (profile: string) => void;
  onConsole: () => void;
  onProfiles?: () => void;
  onOptimize?: () => void;
}) {
  const { info, plan, installation } = entry;
  const kind = info.kind;
  const name = info.name;
  const menu: MenuEntry[] = [{ label: "Official download page", icon: "external", href: plan.official_url }];
  if (startedFor && hasConsole) menu.push({ label: "Open console", icon: "terminal", onSelect: onConsole });
  menu.push({ label: "API key for this server", icon: "settings", onSelect: onKey });
  if (onProfiles) menu.push({ label: `${name} profiles and defaults`, icon: "profiles", onSelect: onProfiles });
  if (onOptimize) menu.push({ label: `Optimize settings for ${name}`, icon: "zap", onSelect: onOptimize });
  const also = info.also_called ?? [];
  return (
    <Card as="article" aria-label={name} className="package">
      <div className="package-top">
        <EngineIcon monogram={info.monogram} color={info.color} size={52} kind={kind} name={name} />
        <div className="titles">
          <h3>{name}</h3>
          <p className="package-tagline">{info.tagline}</p>
        </div>
      </div>

      <div className="package-body">
        <div className="package-meta">
          {entry.rank === 1 && <Badge tone="accent">Recommended</Badge>}
          {installation.installed ? <Badge tone="ok" dot>Installed</Badge> : <Badge>Not installed</Badge>}
          {starting ? (
            <Badge tone="warn" dot>Starting</Badge>
          ) : presence ? (
            <Badge tone={presenceTone(presence)} dot title={presence.detail}>{presence.label}</Badge>
          ) : running && <Badge tone="ok" dot>Running</Badge>}
          {!info.can_launch && <Badge>Detect and connect</Badge>}
          <Chip title="License">{info.license}</Chip>
          <span className="small subtle">{info.platforms.map((p) => PLATFORM_LABEL[p]).join(", ")}</span>
        </div>
        {starting ? (
          <div className="stack engine-starting" style={{ gap: 4 }} role="status" aria-label={`${name} is starting`}>
            <ProgressBar label={`Starting ${name}`} value={null} />
            <span className="small subtle">{startingLabel(starting, now)}. The card updates when it answers.</span>
          </div>
        ) : presence && <p className="presence-detail small">{presence.detail}</p>}
        {presence?.server === "locked" && (
          <Button size="sm" variant="secondary" icon="settings" onClick={onKey}>Add API key</Button>
        )}
        {also.length > 0 && (
          <p className="package-aka small"><span className="subtle">Also called</span> {also.join(", ")}</p>
        )}
        {entry.rank === 1 && entry.reason && (
          <div className="package-reason">
            <Icon name="sparkles" size={14} />
            <span>{entry.reason}</span>
          </div>
        )}
        {info.connect_note && (
          <p className="package-connect small">
            <Icon name="link" size={14} />
            <span>{withCode(info.connect_note)}</span>
          </p>
        )}
        {/* MLX-LM's plan depends on the machine (Apple Silicon, uv, pipx, Homebrew, Python):
            say what was found, or why it cannot be installed here. */}
        {!installation.installed && ((plan.notes?.length ?? 0) > 0 || kind === "mlxlm") && (
          <div className="package-checks small" aria-label={`What Anvil checked for ${name}`}>
            <p>{plan.summary}</p>
            {plan.notes && plan.notes.length > 0 && <ul>{plan.notes.map((n) => <li key={n} className="subtle">{n}</li>)}</ul>}
          </div>
        )}
        {!installation.installed && plan.command && (
          <div className="cmd" title="Installer command Anvil runs">{plan.command.join(" ")}</div>
        )}
        {!installation.installed && plan.manual && (
          <div className="cmd" title="Run this yourself; Anvil does not run it">{plan.manual}</div>
        )}
      </div>

      <div className="package-foot">
        {!installation.installed && info.can_install && (plan.command || plan.release || plan.managed) && (
          <Button variant="primary" size="sm" icon="download" onClick={onInstall} title={`Install ${ENGINE_NAMES[kind]}`}>
            Install {ENGINE_NAMES[kind]}
          </Button>
        )}
        {installation.installed && info.can_launch && (
          <Button variant={startedFor ? "secondary" : "primary"} size="sm" icon="play" onClick={onLaunch} disabled={!!starting} loading={!!starting} title={starting ? `${name} is starting` : `Launch ${ENGINE_NAMES[kind]}`}>
            Launch {ENGINE_NAMES[kind]}
          </Button>
        )}
        {onModels && (
          <Button size="sm" icon="models" onClick={onModels} aria-label={`Show ${name} models`} title={`Show ${name} models`}>
            Models
          </Button>
        )}
        {startedFor && (
          <Button variant="danger" size="sm" icon="stop" onClick={() => onStop(startedFor.profile)} title={`Stop ${name}`}>
            Stop
          </Button>
        )}
        <a className="web" href={info.website} target="_blank" rel="noreferrer" title={`${name} website`}>
          <Icon name="globe" size={14} />
          <span className="web-label">Website</span>
        </a>
        <Menu label={`More actions for ${name}`} items={menu} />
      </div>
    </Card>
  );
}

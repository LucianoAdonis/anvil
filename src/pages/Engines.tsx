import { useEffect, useRef, useState } from "react";
import { api, engineMoreApi, engineOpsApi, type CatalogEntry, type EngineKind, type EngineLocalModel, type EnginePresence, type GgufInfo, type StartedEngine, type StartPreflight, type Thinking, type UpdateCheck, ENGINE_NAMES } from "../lib/api";
import { errorText, num } from "../lib/format";
import EngineIcon from "../components/EngineIcon";
import AnvilFeed from "../components/AnvilFeed";
import { UpdateReview } from "../components/engines/UpdateReview";
import { ServerDiagnosis, type Capture } from "../components/engines/ServerDiagnosis";
import { EngineChooser } from "../components/engines/EngineChooser";
import EngineStatusPanel from "../components/engines/EngineStatusPanel";
import EngineUpdates from "../components/engines/EngineUpdates";
import EngineVersions from "../components/engines/EngineVersions";
import LlamaCppBuilds from "../components/engines/LlamaCppBuilds";
import RouterPanel from "../components/engines/RouterPanel";
import RunningNow, { CheckedAgo } from "../components/engines/RunningNow";
import { cardRow, runningLine, runningRows, type RunningRow } from "../components/engines/running";
import { libraryChoices, lmsChoice, type ModelOption } from "../components/engines/launchModels";
import { DecisionNote, RefusalNote, StartedNote } from "../components/engines/StartDecisionNote";
import { Badge, Button, Card, Chip, Drawer, EmptyState, Icon, Menu, Modal, Notice, PageHeader, ProgressBar, Section, SkeletonCards, type MenuEntry } from "../components/ui";
import { engineProfilesIntent, optimizeIntent, useGoTo } from "../lib/nav";
import { HelpTip } from "../components/help/HelpTip";
import { ForNewcomers, useExperience } from "../lib/experience";
import { NoModelYet } from "../components/help/firstSteps";
import EngineKeyDialog from "../components/engines/EngineKeyDialog";
import EngineModels, { MODEL_OPS_KINDS } from "../components/engines/EngineModels";
import { presenceTone } from "../components/engines/presence";
import { dismissTimeout, isStarting, refreshEngines, startingLabel, trackStarted, useClock, useEngineStatus, type StartingEngine } from "../lib/engineStatus";
import { checkEngineUpdates, isOutdated, outdated, UPDATABLE, useEngineUpdates, VERSIONED } from "../lib/engineUpdates";
import { decisionPort, refusalAfter, type Refusal } from "../lib/startOutcome";
import { scrollToAnchor, takeJump } from "../lib/jump";
import { useLineBuffer } from "../lib/lineBuffer";
import { useTauriEvent } from "../lib/useTauriEvent";

/** `port: null` lets the start guard use the engine's default port, or the next free one. */
type LaunchFormState = { kind: EngineKind; model: string; port: number | null };
type LaunchOpts = { port?: number | null; replace?: boolean };

const PLATFORM_LABEL = { windows: "Windows", macos: "macOS", linux: "Linux" } as const;

/** The port each engine starts on when the form names none, as the start guard picks it
 * (anvil-core `start_guard::default_start_port`): llama-server's 9931 since llama.cpp 0.7.0;
 * llamafile, llama-swap and Strata 8080, moved to the next free port when another server holds
 * it; MLX-LM 8090 (docs/MLX.md). Shown until the preflight answers with the real one. */
const LAUNCH_PORT: Partial<Record<EngineKind, number>> = {
  strata: 8080, llamacpp: 9931, lmstudio: 1234, ollama: 11434, koboldcpp: 5001, llamafile: 8080, llamaswap: 8080, mlxlm: 8090,
};

/** How long the Launch dialog waits after a change before asking what Start would do. */
const PREFLIGHT_DEBOUNCE_MS = 300;

/** Engines that serve a GGUF file picked from the library. */
const LIBRARY_MODEL: EngineKind[] = ["llamacpp", "koboldcpp", "llamafile"];

/** Engines that serve the one model they were started with: a second server takes another port. */
const SINGLE_MODEL: EngineKind[] = ["llamacpp", "koboldcpp", "llamafile", "mlxlm", "strata"];

/** Engines that take the model as typed text; `required` ones cannot start without it. LM Studio
 * offers its own models in a list first, with typing a key as the fallback. */
const TEXT_MODEL: Partial<Record<EngineKind, { label: string; placeholder: string; required: boolean }>> = {
  lmstudio: { label: "Model", placeholder: "Model key, for example qwen3.6-35b-a3b", required: false },
  mlxlm: { label: "Model", placeholder: "An MLX folder from the list, or a Hugging Face id such as mlx-community/Qwen3-1.7B-4bit", required: true },
  llamaswap: { label: "Config file", placeholder: "Path to llama-swap's YAML config", required: true },
};

/** The picker's choice that switches LM Studio to a typed key. */
const TYPE_KEY = "\u0000type";

function needsModel(kind: EngineKind) {
  return kind === "strata" || LIBRARY_MODEL.includes(kind);
}

/** Whether a quick launch of `kind` with `model` is ready only once a model is loaded. */
export function launchWantsModel(kind: EngineKind, model: string): boolean {
  if (kind === "lmstudio") return model.trim() !== "";
  return kind !== "ollama" && kind !== "llamaswap";
}

/** Engines that profiles and the optimizer cover. */
const PROFILE_ENGINES: EngineKind[] = ["lmstudio", "llamacpp", "ollama", "strata"];

export default function Engines() {
  const goTo = useGoTo();
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  // Running servers, presence, Anvil's own starts and their run states: the shared engine state,
  // polled while this page is open and refreshed after every launch, load and stop
  // (src/lib/engineStatus.ts).
  const engines = useEngineStatus();
  const running = engines.detected ?? [];
  const presence = engines.presence;
  const rows = runningRows(engines);
  const [loaded, setLoaded] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const detectError = actionError ?? engines.error;
  const setDetectError = setActionError;
  const [catalogError, setCatalogError] = useState<string | null>(null);
  // Install progress: the last line of each install job (not every progress event appended).
  const [installLines, setInstallLines] = useState<Record<number, string>>({});
  const log = Object.values(installLines).join("\n");
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  /** What the last Stop did, in plain words. */
  const [stopMsg, setStopMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** The last start's answer: reused (nothing was started) or its note. */
  const [startNote, setStartNote] = useState<StartedEngine | null>(null);
  // The followed run's console: the last 2,000 lines, appended once per frame.
  const [consoleLog, pushConsoleLine, setConsoleLines] = useLineBuffer();
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleTitle, setConsoleTitle] = useState("Console");
  const consoleProfile = useRef<string | null>(null);
  /** The run a Stop or Restart is working on. */
  const [busyRun, setBusyRun] = useState<string | null>(null);
  /** Installs in progress: the button stays disabled with the installer's last line. */
  const [installing, setInstalling] = useState<Partial<Record<EngineKind, string>>>({});
  const installJobs = useRef(new Map<number, EngineKind>());
  const finishedJobs = useRef(new Set<number>());
  const [review, setReview] = useState<EngineKind[] | null>(null);
  const [diagnose, setDiagnose] = useState(false);
  const [baseline, setBaseline] = useState<Capture | null>(null);
  const [chooser, setChooser] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  // The host OS: the catalog shows engines for it, the rest behind "other systems".
  const [hostOs, setHostOs] = useState<"windows" | "macos" | "linux" | null>(null);
  useEffect(() => { api.appInfo().then((i) => setHostOs(i?.os ?? null)).catch(() => {}); }, []);
  const [otherOs, setOtherOs] = useState(false);
  const [connectOpen, setConnectOpen] = useState<boolean | null>(null);
  const { level } = useExperience();

  // Bumped after installs and launches so the status, builds and versions panels reload.
  const [panelsKey, setPanelsKey] = useState(0);
  const now = useClock(engines.starting.length > 0);
  const [keyFor, setKeyFor] = useState<{ kind: EngineKind; baseUrl: string | null } | null>(null);
  const [modelsFor, setModelsFor] = useState<EngineKind | null>(null);
  const [versionsFor, setVersionsFor] = useState<EngineKind | null>(null);
  const updates = useEngineUpdates();
  const behind = outdated(updates.checks);
  const behindHere = behind.filter((c) => UPDATABLE.includes(c.kind) && installing[c.kind] === undefined);

  // Arriving from the Dashboard at a section (versions, status, a card). Installing an engine
  // lands in the catalog, so it opens.
  useEffect(() => {
    const a = takeJump("engines");
    if (a === "engine-packages") setCatalogOpen(true);
    if (a) scrollToAnchor(a);
  }, []);

  // Launch dialog: one open at a time.
  const [openFor, setOpenFor] = useState<EngineKind | null>(null);
  const [form, setForm] = useState<LaunchFormState>({ kind: "strata", model: "", port: null });
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [launchRefusal, setLaunchRefusal] = useState<Refusal | null>(null);
  const [launching, setLaunching] = useState(false);

  // A refusal belongs to the model and port it was given for: a change asks again.
  useEffect(() => { setLaunchRefusal(null); }, [form.model, form.port]);

  function openLaunch(kind: EngineKind) {
    setForm({ kind, model: "", port: null });
    setLaunchError(null);
    setLaunchRefusal(null);
    setOpenFor(kind);
  }

  function closeLaunch() { setOpenFor(null); }

  /** The console drawer, following one run's output. */
  function openLogs(key: string, kind: EngineKind) {
    consoleProfile.current = key;
    setConsoleTitle(`${ENGINE_NAMES[kind]} console`);
    setConsoleLines(null);
    setConsoleOpen(true);
    api.engineLogs(key).then((lines) => {
      if (consoleProfile.current === key) setConsoleLines(lines);
    }).catch(() => { /* ignore: the console shows "Waiting for output" */ });
  }

  /** Start from the Launch dialog. The start guard decides in Rust; `opts` are "Use port N" and
   * "Replace" after a refusal. */
  async function launch(kind: EngineKind, opts: LaunchOpts = {}) {
    const model = form.model.trim();
    // Guard against launching with no model selected (the backend would reject it anyway).
    if ((needsModel(kind) || TEXT_MODEL[kind]?.required) && !model) {
      setLaunchError(`Select a ${ENGINE_NAMES[kind]} model before starting.`);
      return;
    }
    if (launching || isStarting(kind)) return;
    const port = opts.port !== undefined ? opts.port : form.port;
    setLaunching(true);
    setLaunchError(null);
    setLaunchRefusal(null);
    try {
      const started = await api.engineLaunch({ engine: kind, model: model || null, port, context: null, parallel: null, ...(opts.replace ? { replace: true } : {}) });
      setOpenFor(null);
      setStartNote(started);
      setStopMsg(null);
      setPanelsKey((k) => k + 1);
      if (started.reused) {
        // Nothing was started: no console to follow and nothing to wait for.
        void refreshEngines({ force: true });
        return;
      }
      openLogs(started.profile, kind);
      // The card shows "Starting" until Anvil's run is ready (its process alive and its server
      // reporting the model), or says why it stopped.
      void trackStarted(started, { wantModel: launchWantsModel(kind, model), model: model || null }).then(() => setPanelsKey((k) => k + 1));
    } catch (e) {
      const reason = errorText(e);
      const refusal = await refusalAfter({ engine: kind, model: model || null, port }, reason);
      if (refusal) setLaunchRefusal(refusal);
      else setLaunchError(reason);
    } finally {
      setLaunching(false);
    }
  }

  async function stopRun(row: RunningRow) {
    setBusyRun(row.key);
    setActionError(null);
    try {
      const out = await api.engineStop(row.key);
      setStopMsg({ ok: !!out?.stopped, text: out?.message ?? `Stopped ${ENGINE_NAMES[row.kind]}.` });
      setStartNote(null);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusyRun(null);
      setPanelsKey((k) => k + 1);
      void refreshEngines({ force: true });
    }
  }

  async function restartRun(row: RunningRow) {
    setBusyRun(row.key);
    setActionError(null);
    try {
      const started = await api.engineRestart(row.key);
      setStartNote(started);
      setStopMsg(null);
      if (!started.reused) void trackStarted(started, { wantModel: row.kind !== "ollama" && row.kind !== "llamaswap" });
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusyRun(null);
      setPanelsKey((k) => k + 1);
      void refreshEngines({ force: true });
    }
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

  // Live engine output for the console of the run it follows.
  useTauriEvent(api.onEngineLog, (e) => {
    if (e.profile === consoleProfile.current) pushConsoleLine(e.line);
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
          setInstallLines((m) => (m[e.job] === dataStr ? m : { ...m, [e.job]: dataStr }));
          const kind = installJobs.current.get(e.job);
          if (kind) setInstalling((m) => (kind in m ? { ...m, [kind]: dataStr } : m));
        });
        if (disposed) p(); else unlistenProgress = p;

        const d = await api.onJobDone(async (e) => {
          if (e.kind !== "install") return;
          finishedJobs.current.add(e.job);
          const kind = installJobs.current.get(e.job);
          if (kind) {
            installJobs.current.delete(e.job);
            setInstalling((m) => { const next = { ...m }; delete next[kind]; return next; });
          }
          if (e.ok) {
            setDoneMsg("Installation complete.");
            setPanelsKey((k) => k + 1);
            void checkEngineUpdates();
            const [cat] = await Promise.all([api.engineCatalog(), refreshEngines({ force: true })]);
            setCatalog(cat);
          } else if (kind) {
            // The Versions dialog reports its own downloads.
            setActionError(`Installing ${ENGINE_NAMES[kind]} failed: ${e.message}`);
          }
        });
        if (disposed) d(); else unlistenDone = d;
      } catch { /* events are unavailable outside Tauri */ }
    }

    void subscribe();
    return () => { disposed = true; unlistenProgress?.(); unlistenDone?.(); };
  }, []);

  async function handleInstall(kind: EngineKind) {
    // One install per engine at a time: a second press while it runs does nothing.
    if (installing[kind] !== undefined) return;
    setInstalling((m) => ({ ...m, [kind]: "Starting the installer" }));
    setInstallLines({});
    setDoneMsg(null);
    setConsoleTitle(`Installing ${ENGINE_NAMES[kind]}`);
    setConsoleOpen(true);
    const plan = catalog.find((c) => c.info.kind === kind)?.plan;
    try {
      const job = plan?.release ? await engineMoreApi.installRelease(kind) : await api.engineInstall(kind);
      if (typeof job === "number" && !finishedJobs.current.has(job)) installJobs.current.set(job, kind);
      else setInstalling((m) => { const next = { ...m }; delete next[kind]; return next; });
    } catch (e) {
      setInstalling((m) => { const next = { ...m }; delete next[kind]; return next; });
      setDetectError(errorText(e));
    }
  }

  function createProfile(row: RunningRow, modelId: string, contextLength: number | null) {
    const port = row.port ? parseInt(row.port, 10) : null;
    const name = `${row.kind}-${modelId}`.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 60);
    api.profileSave({
      name, engine: row.kind, model: modelId, port, context: contextLength ? Math.min(contextLength, 32768) : 8192, parallel: 1, gpu_layers: "max", kv_cache: null, flash_attention: null, thinking: "off" as Thinking, temperature: null,
    }).then(() => setDoneMsg(`Profile ${name} created.`)).catch((err) => setDetectError(errorText(err)));
  }

  // Sort catalog by rank ascending; null ranks go last.
  const sortedCatalog = [...catalog].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
  const openEntry = sortedCatalog.find((c) => c.info.kind === openFor) ?? null;
  const launchable = sortedCatalog.filter((c) => c.info.can_launch);
  // Engines on this PC (installed, or answering) first; the rest is the install catalog.
  const here = launchable.filter((c) => c.installation.installed || cardRow(rows, c.info.kind) !== null);
  const forHere = (c: CatalogEntry) => otherOs || !hostOs || !c.info.platforms?.length || c.info.platforms.includes(hostOs);
  const toInstallAll = launchable.filter((c) => !here.includes(c));
  const connectAll = sortedCatalog.filter((c) => !c.info.can_launch && !here.includes(c));
  const toInstall = toInstallAll.filter(forHere);
  const connectOnly = connectAll.filter(forHere);
  const otherCount = toInstallAll.length - toInstall.length + connectAll.length - connectOnly.length;
  // Detect and connect is for people who already run a server: closed for newcomers and while
  // nothing runs, open otherwise, and the user's choice wins.
  const connectShown = connectOpen ?? (level !== "new" && rows.length > 0);
  // Collapsed by default; open when nothing is installed yet (it is the only way forward).
  const catalogShown = catalogOpen || (loaded && catalog.length > 0 && here.length === 0);

  function cardFor(entry: CatalogEntry) {
    const kind = entry.info.kind;
    const p = presence?.engines.find((e) => e.kind === kind);
    const live = cardRow(rows, kind);
    return (
      <PackageCard
        key={kind}
        entry={entry}
        presence={p}
        starting={engines.starting.find((s) => s.kind === kind)}
        now={now}
        run={live?.row ?? null}
        runCount={live?.count ?? 0}
        busy={live ? busyRun === live.row.key : false}
        installing={installing[kind] ?? null}
        update={updates.checks?.find((c) => c.kind === kind && isOutdated(c)) ?? null}
        onVersions={VERSIONED.includes(kind) && entry.installation.installed ? () => setVersionsFor(kind) : undefined}
        onKey={() => setKeyFor({ kind, baseUrl: p?.base_url ?? running.find((r) => r.kind === kind)?.base_url ?? null })}
        onModels={MODEL_OPS_KINDS.includes(kind) && entry.installation.installed ? () => setModelsFor(kind) : undefined}
        onInstall={() => void handleInstall(kind)}
        onUpdate={() => setReview([kind])}
        onLaunch={() => openLaunch(kind)}
        onStop={(row) => void stopRun(row)}
        onRestart={(row) => void restartRun(row)}
        onLogs={(row) => openLogs(row.key, row.kind)}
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
        title="Engines"
        description="Install, launch and stop local inference engines. Anvil downloads only from each project's official source."
        actions={
          <>
            <Menu label="Engine tools" buttonLabel="Engine tools" items={[
              { label: "Diagnose servers", icon: "activity", onSelect: () => setDiagnose(true) },
              { label: "Review updates", icon: "layers", onSelect: () => setReview([]) },
              { label: "Choose engines", icon: "search", disabled: !catalog.length, onSelect: () => setChooser(true) },
            ]} />
            {hasConsole && <Button icon="terminal" onClick={() => setConsoleOpen(true)}>Console</Button>}
            <Button icon="refresh" onClick={() => void refresh()}>Refresh</Button>
          </>
        }
      />

      {detectError && <Notice tone="error">{detectError}</Notice>}
      {catalogError && <Notice tone="error">{catalogError}</Notice>}
      {engines.timedOut.map((t) => (
        <Notice key={t.id} tone={t.crashed ? "error" : "warn"}>
          {t.message}{" "}
          <button type="button" className="link-button" onClick={() => (t.key ? openLogs(t.key, t.kind) : setConsoleOpen(true))}>Open console</button>{" "}
          <button type="button" className="link-button" onClick={() => dismissTimeout(t.id)}>Dismiss</button>
        </Notice>
      ))}
      <StartedNote started={startNote} />
      {stopMsg && <Notice tone={stopMsg.ok ? "success" : "info"}>{stopMsg.text}</Notice>}
      {doneMsg && <Notice tone="success">{doneMsg}</Notice>}
      {behind.length > 0 && (
        <Notice tone="warn">
          {behind.length === 1 ? "One engine is" : `${behind.length} engines are`} behind the latest release:{" "}
          {behind.map((c) => `${c.name} (${c.installed}, latest ${c.latest})`).join(", ")}.{" "}
          {behindHere.length > 1 && (
            <button type="button" className="link-button" onClick={() => setReview(behindHere.map(c => c.kind))}>Update {behindHere.length === behind.length ? "all" : `the ${behindHere.length} Anvil can update`}</button>
          )}{" "}
          <button type="button" className="link-button" onClick={() => scrollToAnchor("engine-versions")}>See versions</button>
        </Notice>
      )}

      <div id="engine-running" />
      <Section title="Running now" hint={<CheckedAgo updatedAt={engines.updatedAt} />}>
        {engines.detected === null ? (
          <SkeletonCards count={1} lines={2} label="Checking engines" />
        ) : (
          <RunningNow
            rows={rows}
            busyKey={busyRun}
            onStop={(row) => void stopRun(row)}
            onRestart={(row) => void restartRun(row)}
            onLogs={(row) => openLogs(row.key, row.kind)}
            onCreateProfile={(row, m) => createProfile(row, m.id, m.context)}
            onOptimize={(row, m) => goTo("optimize", optimizeIntent({ engine: row.kind, model: m.id, context: m.context }))}
            canOptimize={(kind) => PROFILE_ENGINES.includes(kind)}
          />
        )}
      </Section>

      <ForNewcomers basic><EngineExplainer /></ForNewcomers>

      <div id="engine-packages" />
      {!loaded && catalog.length === 0 ? (
        <Section title="On this PC">
          <SkeletonCards count={4} label="Loading engines" />
        </Section>
      ) : here.length > 0 && (
        <Section title="On this PC" hint="Installed or answering; sorted by fit for this PC">
          <div className="grid-cards">
            {here.map((entry) => cardFor(entry))}
          </div>
        </Section>
      )}

      {toInstall.length > 0 && (
        <Section
          title="Install an engine"
          hint="Anvil installs and starts these"
          actions={
            <Button
              size="sm"
              variant="ghost"
              icon={catalogShown ? "chevronDown" : "chevronRight"}
              aria-expanded={catalogShown}
              aria-controls="engine-catalog"
              aria-label={catalogShown ? "Hide the engines to install" : `Show ${toInstall.length} engines to install`}
              onClick={() => setCatalogOpen(!catalogShown)}
            >
              {catalogShown ? "Hide" : `Show ${toInstall.length}`}
            </Button>
          }
        >
          {catalogShown && (
            <div id="engine-catalog" className="grid-cards">
              {toInstall.map((entry) => cardFor(entry))}
            </div>
          )}
        </Section>
      )}

      {connectOnly.length > 0 && (
        <Section
          title="Detect and connect"
          hint="Start these yourself; Anvil finds them on their ports and points your tools at them"
          actions={
            <Button
              size="sm"
              variant="ghost"
              icon={connectShown ? "chevronDown" : "chevronRight"}
              aria-expanded={connectShown}
              aria-controls="engine-connect"
              aria-label={connectShown ? "Hide the engines to connect" : `Show ${connectOnly.length} engines to connect`}
              onClick={() => setConnectOpen(!connectShown)}
            >
              {connectShown ? "Hide" : `Show ${connectOnly.length}`}
            </Button>
          }
        >
          {connectShown && (
            <div id="engine-connect" className="grid-cards">
              {connectOnly.map((entry) => cardFor(entry))}
            </div>
          )}
        </Section>
      )}
      {hostOs && (otherCount > 0 || otherOs) && (
        <button type="button" className="link-button small" aria-pressed={otherOs} onClick={() => setOtherOs(!otherOs)}>
          {otherOs ? `Hide engines for other systems` : `Show ${otherCount} ${otherCount === 1 ? "engine" : "engines"} for other systems`}
        </button>
      )}

      <AnvilFeed enginesOnly />
      <div id="llamacpp-router"><RouterPanel refreshKey={panelsKey} /></div>
      <div id="engine-status"><EngineStatusPanel refreshKey={panelsKey} /></div>
      <div id="engine-versions"><EngineUpdates onUpdate={(kind) => setReview([kind])} onVersions={setVersionsFor} busy={(kind) => installing[kind] !== undefined} /></div>
      <div id="engine-builds"><LlamaCppBuilds refreshKey={panelsKey} /></div>

      {review && (
        <UpdateReview updates={updates} catalog={catalog} os={hostOs} rows={rows} selected={review} installing={installing}
          onClose={() => setReview(null)}
          onInstall={kinds => { setReview(null); for (const kind of kinds) void handleInstall(kind); }} />
      )}
      {diagnose && <ServerDiagnosis snapshot={engines} baseline={baseline} onCapture={setBaseline} onClose={() => setDiagnose(false)}
        onKey={(kind, baseUrl) => { setDiagnose(false); setKeyFor({ kind, baseUrl }); }} />}
      {chooser && <EngineChooser catalog={sortedCatalog} servers={running} os={hostOs} onClose={() => setChooser(false)} />}
      {keyFor && <EngineKeyDialog kind={keyFor.kind} baseUrl={keyFor.baseUrl} onClose={() => setKeyFor(null)} onChanged={() => void refresh()} />}
      {modelsFor && <EngineModels kind={modelsFor} onClose={() => setModelsFor(null)} onChanged={() => { setPanelsKey((k) => k + 1); void refreshEngines({ force: true }); }} />}

      {versionsFor && (
        <EngineVersions
          kind={versionsFor}
          onClose={() => setVersionsFor(null)}
          onChanged={() => {
            setPanelsKey((k) => k + 1);
            void checkEngineUpdates();
            api.engineCatalog().then(setCatalog).catch(() => { /* ignore: the cards keep what they show */ });
          }}
        />
      )}

      {openEntry && (
        <Modal title={`Launch ${openEntry.info.name}`} onClose={closeLaunch}>
          <LaunchForm
            key={openEntry.info.kind}
            kind={openEntry.info.kind}
            form={form}
            setForm={setForm}
            error={launchError}
            refusal={launchRefusal}
            launching={launching || isStarting(openEntry.info.kind)}
            onLaunch={(opts) => void launch(openEntry.info.kind, opts)}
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

// Launch form, shown inside the launch dialog. It asks the start guard what Start would do
// (debounced as the model or the port changes) and says so in one line before anything runs.
function LaunchForm({ kind, form, setForm, onLaunch, onCancel, error, refusal, launching }: {
  kind: EngineKind;
  form: LaunchFormState;
  setForm: React.Dispatch<React.SetStateAction<LaunchFormState>>;
  onLaunch: (opts?: LaunchOpts) => void;
  onCancel: () => void;
  error: string | null;
  /** Start was pressed and refused (the guard's answer after the press). */
  refusal: Refusal | null;
  launching: boolean;
}) {
  const goTo = useGoTo();
  const [modelOptions, setModelOptions] = useState<ModelOption[]>([]);
  const [textSuggestions, setTextSuggestions] = useState<{ id: string; name: string }[]>([]);
  /** LM Studio's own models (`lms ls`), offered in a list; null until read. */
  const [lmsModels, setLmsModels] = useState<EngineLocalModel[] | null>(null);
  const [typeKey, setTypeKey] = useState(false);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<StartPreflight | null>(null);
  const [info, setInfo] = useState<GgufInfo | null>(null);

  useEffect(() => {
    setModelsLoaded(false);
    setLoadError(null);
    let cancelled = false;

    const applyOptions = (opts: ModelOption[]) => {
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
      api.libraryScan().then((files) => applyOptions(libraryChoices(files)))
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
    } else if (kind === "lmstudio") {
      // LM Studio's own models in a list; a typed key when the list cannot be read.
      Promise.resolve().then(() => engineOpsApi.localModels("lmstudio"))
        .then((models) => { if (!cancelled) setLmsModels((models ?? []).filter((m) => !m.embedding)); })
        .catch(() => { if (!cancelled) setLmsModels([]); })
        .finally(() => { if (!cancelled) setModelsLoaded(true); });
      setModelOptions([]);
    } else {
      // llama-swap uses a text input; Ollama needs no model. Always ready.
      setModelOptions([]);
      setModelsLoaded(true);
    }
    return () => { cancelled = true; };
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickModel = needsModel(kind);
  const model = form.model.trim();

  // What Start would do, asked again (debounced) as the model or the port changes.
  useEffect(() => {
    if (!modelsLoaded || (pickModel && !model)) {
      setPreflight(null);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      Promise.resolve()
        .then(() => api.enginePreflight({ engine: kind, model: model || null, port: form.port }))
        .then((p) => { if (!cancelled) setPreflight(p ?? null); })
        .catch(() => { if (!cancelled) setPreflight(null); });
    }, PREFLIGHT_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(t); };
  }, [kind, model, form.port, modelsLoaded, pickModel]);

  // The chosen GGUF file's trained context and architecture, from its header.
  useEffect(() => {
    setInfo(null);
    if (!LIBRARY_MODEL.includes(kind) || !model) return;
    let cancelled = false;
    Promise.resolve().then(() => api.ggufInfo(model)).then((i) => { if (!cancelled && i) setInfo(i); }).catch(() => { /* ignore: the size estimate is optional */ });
    return () => { cancelled = true; };
  }, [kind, model]);

  const text = TEXT_MODEL[kind];
  const hasModels = modelOptions.length > 0;
  const lmsList = kind === "lmstudio" && !typeKey && (lmsModels?.length ?? 0) > 0;
  const shownRefusal = refusal ?? (preflight?.action === "refuse" ? { reason: preflight.reason, suggestedPort: preflight.suggested_port, canReplace: preflight.can_replace } : null);
  const autoPort = preflight ? (decisionPort(preflight) ?? preflight.examined_port) : LAUNCH_PORT[kind] ?? 8080;
  const startDisabled = !modelsLoaded || (pickModel && (!hasModels || model === "")) || (!!text?.required && !model) || !!shownRefusal;
  const action = preflight?.action;
  const startLabel = !modelsLoaded ? "Loading models" : action === "reuse" ? "Use it" : action === "load" ? "Load" : "Start";

  function usePort(port: number) {
    setForm((f) => ({ ...f, port }));
    onLaunch({ port });
  }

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
        {lmsList && (
          <label>Model
            <select
              value={form.model}
              onChange={(e) => {
                const v = e.target.value;
                if (v === TYPE_KEY) {
                  setTypeKey(true);
                  setForm((f) => ({ ...f, model: "" }));
                } else {
                  setForm((f) => ({ ...f, model: v }));
                }
              }}
            >
              <option value="">Start the server only</option>
              {(lmsModels ?? []).map((m) => <option key={m.id} value={m.id}>{lmsChoice(m)}</option>)}
              <option value={TYPE_KEY}>Type a model key</option>
            </select>
          </label>
        )}
        {text && !lmsList && (
          <label>{kind === "lmstudio" && typeKey ? "Model key" : text.label}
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
          <input
            type="number"
            min={1}
            max={65535}
            value={form.port ?? ""}
            placeholder={String(autoPort)}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              setForm((f) => ({ ...f, port: Number.isFinite(v) && v > 0 && v < 65536 ? v : null }));
            }}
          />
        </label>
      </div>
      {kind === "lmstudio" && typeKey && (lmsModels?.length ?? 0) > 0 && (
        <button type="button" className="link-button small" style={{ alignSelf: "flex-start" }} onClick={() => { setTypeKey(false); setForm((f) => ({ ...f, model: "" })); }}>
          Pick from LM Studio's models
        </button>
      )}
      {info && (info.context_length || info.architecture) && (
        <p className="small subtle" title="From the GGUF file's header">
          {[info.architecture, info.context_length ? `trained context ${num(info.context_length)} tokens` : null].filter(Boolean).join(", ")}
        </p>
      )}
      {pickModel && !hasModels && modelsLoaded && (loadError || kind === "strata" ? (
        <p className="muted small">
          {loadError ? `Could not load models: ${loadError}` : "No runnable Strata models found; check that Strata is installed and has a model configured."}
        </p>
      ) : (
        <NoModelYet onBrowse={() => { onCancel(); goTo("discover"); }} />
      ))}
      {pickModel && hasModels && form.model === "" && (
        <p className="muted small">Select a model to continue.</p>
      )}
      {shownRefusal ? (
        <RefusalNote refusal={shownRefusal} busy={launching} onUsePort={usePort} onReplace={() => onLaunch({ replace: true })} />
      ) : preflight && (
        <DecisionNote decision={preflight} model={!!model} />
      )}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" icon={action === "reuse" ? "check" : "play"} disabled={startDisabled} loading={launching}>
          {startLabel}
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

function PackageCard({ entry, presence, starting, now, run, runCount, busy, installing, update, onVersions, onKey, onModels, onInstall, onUpdate, onLaunch, onStop, onRestart, onLogs, onProfiles, onOptimize }: {
  entry: CatalogEntry;
  presence?: EnginePresence;
  /** Started from Anvil and not ready yet. */
  starting?: StartingEngine;
  now: number;
  /** The server of this engine that runs now (Anvil's newest run first), if any. */
  run: RunningRow | null;
  /** How many servers of this engine run (the Running now table lists each). */
  runCount: number;
  /** A Stop or Restart of `run` is on its way. */
  busy: boolean;
  /** The installer's last line while an install runs. */
  installing: string | null;
  /** Set when the installed version is behind the latest release. */
  update: UpdateCheck | null;
  /** Opens the versions kept of this engine. */
  onVersions?: () => void;
  onKey: () => void;
  onModels?: () => void;
  onInstall: () => void;
  onUpdate: () => void;
  onLaunch: () => void;
  onStop: (row: RunningRow) => void;
  onRestart: (row: RunningRow) => void;
  onLogs: (row: RunningRow) => void;
  onProfiles?: () => void;
  onOptimize?: () => void;
}) {
  const { info, plan, installation } = entry;
  const kind = info.kind;
  const name = info.name;
  const canLaunch = installation.installed && info.can_launch;
  const { showGuidance } = useExperience();
  const menu: MenuEntry[] = [{ label: "Official download page", icon: "external", href: plan.official_url }];
  // A single-model engine serves one model per server: another one starts on a free port.
  if (run && canLaunch && SINGLE_MODEL.includes(kind)) menu.push({ label: "Launch another server", icon: "play", onSelect: onLaunch });
  if (onVersions) menu.push({ label: `${name} versions`, icon: "layers", onSelect: onVersions });
  menu.push({ label: "API key for this server", icon: "settings", onSelect: onKey });
  if (onProfiles) menu.push({ label: `${name} profiles and defaults`, icon: "profiles", onSelect: onProfiles });
  if (onOptimize) menu.push({ label: `Optimize settings for ${name}`, icon: "zap", onSelect: onOptimize });
  const also = info.also_called ?? [];
  return (
    <Card as="article" aria-label={name} className="package">
      <div className="package-top">
        <EngineIcon monogram={info.monogram} color={info.color} size={32} kind={kind} name={name} />
        <div className="titles">
          <h3>{name}</h3>
          <p className="package-tagline">{info.tagline}</p>
        </div>
      </div>

      <div className="package-body">
        <div className="package-meta">
          {entry.rank === 1 && <Badge tone="accent">Recommended</Badge>}
          {/* A server Anvil only connects to can answer without an install Anvil knows of:
              "Not installed" next to "Model loaded" reads as a contradiction, so leave it out. */}
          {installation.installed ? <Badge tone="ok" dot>Installed</Badge> : !(run || (presence && presence.server !== "off")) && <Badge>Not installed</Badge>}
          {update && <Badge tone="warn" title={`${update.installed} is ${update.running ? "running" : "installed"}; ${update.latest} is the latest release`}>Outdated: {update.latest} is out</Badge>}
          {starting ? (
            <Badge tone="warn" dot>Starting</Badge>
          ) : presence ? (
            <Badge tone={presenceTone(presence)} dot title={presence.detail}>{presence.label}</Badge>
          ) : run && <Badge tone={run.state === "starting" ? "warn" : "ok"} dot>{run.state === "starting" ? "Starting" : "Running"}</Badge>}
          {!info.can_launch && <Badge>Detect and connect</Badge>}
          {info.untested && <Badge tone="warn" title="Added from the project's docs and code; not yet checked against a real server in Anvil">Untested</Badge>}
          <Chip title="License">{info.license}</Chip>
          <span className="small subtle">{info.platforms.map((p) => PLATFORM_LABEL[p]).join(", ")}</span>
        </div>
        {starting ? (
          <div className="stack engine-starting" style={{ gap: 4 }} role="status" aria-label={`${name} is starting`}>
            <ProgressBar label={`Starting ${name}`} value={null} />
            <span className="small subtle">{startingLabel(starting, now)}. The card updates when it is ready.</span>
          </div>
        ) : (
          <>
            {run && (
              <p className="small mono" title={run.baseUrl}>
                {runningLine(run)}{runCount > 1 ? `, ${runCount - 1} more in Running now` : ""}
              </p>
            )}
            {/* The sentence about the app and its server; the line above has the data. */}
            {presence && (!run || showGuidance) && <p className="presence-detail small">{presence.detail}</p>}
          </>
        )}
        {presence?.server === "locked" && (
          <Button size="sm" variant="secondary" icon="settings" onClick={onKey}>Add API key</Button>
        )}
        {installing !== null && (
          <div className="stack" style={{ gap: 4 }} role="status" aria-label={`Installing ${name}`}>
            <ProgressBar label={`Installing ${name}`} value={null} />
            <span className="small subtle truncate" title={installing}>{installing}</span>
          </div>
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
          <Button variant={entry.rank === 1 ? "primary" : "secondary"} className={entry.rank === 1 ? "btn-keep" : undefined} size="sm" icon="download" onClick={onInstall} loading={installing !== null} title={installing !== null ? `Installing ${ENGINE_NAMES[kind]}` : `Install ${ENGINE_NAMES[kind]}`}>
            {installing !== null ? `Installing ${ENGINE_NAMES[kind]}` : `Install ${ENGINE_NAMES[kind]}`}
          </Button>
        )}
        {update && (UPDATABLE.includes(kind) ? (
          <Button size="sm" icon="download" onClick={onUpdate} loading={installing !== null} title={`Update ${name} to ${update.latest}`}>
            {installing !== null ? "Updating" : "Update"}
          </Button>
        ) : (
          <a className="web" href={update.release_url} target="_blank" rel="noreferrer" title={`${name} ${update.latest} release page`}>
            <Icon name="download" size={14} />
            <span className="web-label">Get {update.latest}</span>
          </a>
        ))}
        {run?.mine ? (
          <>
            {run.canRestart && (
              <Button size="sm" icon="refresh" onClick={() => onRestart(run)} disabled={busy} title={`Restart ${name} with the same settings`}>Restart</Button>
            )}
            <Button variant="danger" size="sm" icon="stop" onClick={() => onStop(run)} loading={busy} title={`Stop ${name}`}>Stop</Button>
            <Button size="sm" variant="ghost" icon="terminal" onClick={() => onLogs(run)} title={`${name} console`}>Logs</Button>
          </>
        ) : canLaunch && !run && !starting && (
          <Button size="sm" icon="play" onClick={onLaunch} title={`Launch ${ENGINE_NAMES[kind]}`}>
            Launch {ENGINE_NAMES[kind]}
          </Button>
        )}
        {onModels && (
          <Button size="sm" icon="models" onClick={onModels} aria-label={`Show ${name} models`} title={`Show ${name} models`}>
            Models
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

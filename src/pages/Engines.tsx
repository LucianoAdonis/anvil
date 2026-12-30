import { msg, rich, t } from "../lib/i18n";
import { FromData, fromData } from "../lib/fromData";
import { useEffect, useRef, useState } from "react";
import { api, engineOpsApi, type CatalogEntry, type EngineKind, type EngineLocalModel, type EnginePresence, type GgufInfo, type StartedEngine, type StartPreflight, type UpdateCheck, ENGINE_NAMES } from "../lib/api";
import { errorText, num } from "../lib/format";
import EngineIcon from "../components/EngineIcon";
import AnvilFeed from "../components/AnvilFeed";
import { InstallActivity, useInstallActivity } from "../components/engines/InstallActivity";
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
import { Badge, Button, Card, Chip, Drawer, Icon, Menu, Modal, Notice, PageHeader, ProgressBar, Section, SkeletonCards, type MenuEntry } from "../components/ui";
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
import { benchable } from "../components/bench/startLogic";
import { EngineConsole, useEngineConsole } from "../components/engines/EngineConsole";

/** `port: null` lets the start guard use the engine's default port, or the next free one. */
type LaunchFormState = { kind: EngineKind; model: string; port: number | null };
type LaunchOpts = { port?: number | null; replace?: boolean };

const PLATFORM_LABEL = { windows: msg("Windows"), macos: "macOS", linux: msg("Linux") } as const;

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
  lmstudio: { label: msg("Model"), placeholder: msg("Model key, for example qwen3.6-35b-a3b"), required: false },
  mlxlm: { label: msg("Model"), placeholder: msg("An MLX folder from the list, or a Hugging Face id such as mlx-community/Qwen3-1.7B-4bit"), required: true },
  llamaswap: { label: msg("Config file"), placeholder: msg("Path to llama-swap's YAML config"), required: true },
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
  const catalogRequest = useRef(0);
  const [catalogRefreshing, setCatalogRefreshing] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [showInstalls, setShowInstalls] = useState(false);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  /** What the last Stop did, in plain words. */
  const [stopMsg, setStopMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** The last start's answer: reused (nothing was started) or its note. */
  const [startNote, setStartNote] = useState<StartedEngine | null>(null);
  // The followed run's console: the last 2,000 lines, appended once per frame.
  const consoleView = useEngineConsole();
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleTitle, setConsoleTitle] = useState("Console");
  /** The run a Stop or Restart is working on. */
  const [busyRun, setBusyRun] = useState<string | null>(null);
  const [review, setReview] = useState<EngineKind[] | null>(null);
  const [diagnose, setDiagnose] = useState(false);
  const [baseline, setBaseline] = useState<Capture | null>(null);
  const [chooser, setChooser] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  // The host OS: the catalog shows engines for it, the rest behind "other systems".
  const [hostOs, setHostOs] = useState<"windows" | "macos" | "linux" | null>(null);
  useEffect(() => { api.appInfo().then((i) => setHostOs(i?.os ?? null)).catch(() => setHostOs(null)); }, []);
  const [otherOs, setOtherOs] = useState(false);
  const [connectOpen, setConnectOpen] = useState<boolean | null>(null);
  const { level } = useExperience();

  // Bumped after installs and launches so the status, builds and versions panels reload.
  const [panelsKey, setPanelsKey] = useState(0);
  const now = useClock(engines.starting.length > 0);
  const [keyFor, setKeyFor] = useState<{ kind: EngineKind; baseUrl: string | null } | null>(null);
  const [modelsFor, setModelsFor] = useState<EngineKind | null>(null);
  const [versionsFor, setVersionsFor] = useState<EngineKind | null>(null);
  const { begin, activity, installing } = useInstallActivity((kind, ok, message) => {
    if (ok) {
      setDoneMsg(t("{kind} installation complete.", { kind: ENGINE_NAMES[kind] }));
      setPanelsKey(k => k + 1);
      void checkEngineUpdates();
      void refresh();
    } else setActionError(t("Installing {kind} failed: {message}", { kind: ENGINE_NAMES[kind], message }));
  });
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
    setShowInstalls(false);
    setConsoleTitle(t("{kind} console", { kind: ENGINE_NAMES[kind] }));
    setConsoleOpen(true);
    void consoleView.read(key);
  }

  /** Start from the Launch dialog. The start guard decides in Rust; `opts` are "Use port N" and
   * "Replace" after a refusal. */
  async function launch(kind: EngineKind, opts: LaunchOpts = {}) {
    const model = form.model.trim();
    // Guard against launching with no model selected (the backend would reject it anyway).
    if ((needsModel(kind) || TEXT_MODEL[kind]?.required) && !model) {
      setLaunchError(t("Select a {kind} model before starting.", { kind: ENGINE_NAMES[kind] }));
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
      setStopMsg({ ok: !!out?.stopped, text: out?.message ?? t("Stopped {kind}.", { kind: ENGINE_NAMES[row.kind] }) });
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
    const request = ++catalogRequest.current;
    setCatalogRefreshing(true);
    setActionError(null);
    const [catalogRes] = await Promise.allSettled([
      api.engineCatalog(),
      refreshEngines({ force }),
    ]);
    if (request !== catalogRequest.current) return;
    if (catalogRes.status === "fulfilled") {
      setCatalog(catalogRes.value);
      setCatalogError(null);
    } else setCatalogError(errorText(catalogRes.reason));
    setCatalogRefreshing(false);
    setLoaded(true);
  }

  function showActivity() {
    setShowInstalls(true);
    setConsoleOpen(true);
  }

  function handleInstall(kind: EngineKind) {
    if (installing[kind] !== undefined || catalogRefreshing || catalogError !== null) return;
    setActionError(null);
    setDoneMsg(null);
    showActivity();
    const plan = catalog.find(c => c.info.kind === kind)?.plan;
    void begin(kind, !!plan?.release);
  }

  const creating = useRef(false);
  async function createProfile(row: RunningRow, modelId: string, contextLength: number | null) {
    if (creating.current) return;
    creating.current = true;
    setActionError(null);
    setDoneMsg(null);
    try {
      const existing = await api.profilesList();
      const taken = new Set([...existing.map(p => p.name), ...rows.filter(r => r.mine).map(r => r.key)].map(n => n.toLowerCase()));
      const slug = modelId.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
      const prefix = /^quick(-|$)/.test(slug) ? "starter-" : "";
      const stem = (prefix + row.kind + "-" + slug).slice(0, 60).replace(/\.+$/, "");
      let name = stem;
      for (let n = 2; taken.has(name); n++) {
        const suffix = "-" + n;
        name = stem.slice(0, 60 - suffix.length) + suffix;
      }
      await api.profileSave({
        name, engine: row.kind, model: modelId, port: row.port ? parseInt(row.port, 10) : null,
        context: contextLength ? Math.min(contextLength, 32768) : 8192, parallel: 1, gpu_layers: "max", kv_cache: null,
        flash_attention: null, thinking: "off", temperature: null,
      });
      setDoneMsg(t("Profile {name} created.", { name }));
    } catch (err) { setDetectError(t("Could not create a starter profile. {why}", { why: errorText(err) })); }
    finally { creating.current = false; }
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
        onInstall={!catalogRefreshing && catalogError === null ? () => handleInstall(kind) : undefined}
        onUpdate={() => setReview([kind])}
        onLaunch={() => openLaunch(kind)}
        onStop={(row) => void stopRun(row)}
        onRestart={(row) => void restartRun(row)}
        onLogs={(row) => openLogs(row.key, row.kind)}
        onProfiles={PROFILE_ENGINES.includes(kind) ? () => goTo("profiles", engineProfilesIntent(kind)) : undefined}
        onOptimize={PROFILE_ENGINES.includes(kind) ? () => {
          const r = running.find((x) => x.running && x.kind === kind);
          const m = r?.models.find((x) => x.loaded && benchable(x)) ?? r?.models.find(benchable);
          goTo("optimize", optimizeIntent({ engine: kind, model: m?.id ?? "" }));
        } : undefined}
      />
    );
  }
  const hasConsole = !!consoleView.text || !!consoleView.error || !!activity.length;

  return (
    <div className="page">
      <PageHeader
        title={t("Engines")}
        description={t("Install, launch and stop local inference engines. Anvil downloads only from each project's official source.")}
        actions={
          <>
            <Menu label={t("Engine tools")} buttonLabel={t("Engine tools")} items={[
              { label: t("Diagnose servers"), icon: "activity", onSelect: () => setDiagnose(true) },
              ...(activity.length ? [{ label: t("Install activity"), icon: "download" as const, onSelect: showActivity }] : []),
              { label: t("Review updates"), icon: "layers", onSelect: () => setReview([]) },
              { label: t("Choose engines"), icon: "search", disabled: !catalog.length, onSelect: () => setChooser(true) },
            ]} />
            {hasConsole && <Button icon="terminal" onClick={() => setConsoleOpen(true)}>{t("Console")}</Button>}
            <Button icon="refresh" onClick={() => void refresh()}>{t("Refresh")}</Button>
          </>
        }
      />

      {detectError && <Notice tone="error">{detectError}</Notice>}
      {catalogError && <Notice tone="error">{catalogError}</Notice>}
      {engines.timedOut.map((late) => (
        <Notice key={late.id} tone={late.crashed ? "error" : "warn"}>
          {late.message}{" "}
          <button type="button" className="link-button" onClick={() => (late.key ? openLogs(late.key, late.kind) : setConsoleOpen(true))}>{t("Open console")}</button>{" "}
          <button type="button" className="link-button" onClick={() => dismissTimeout(late.id)}>{t("Dismiss")}</button>
        </Notice>
      ))}
      <StartedNote started={startNote} />
      {stopMsg && <Notice tone={stopMsg.ok ? "success" : "info"}>{stopMsg.text}</Notice>}
      {doneMsg && <Notice tone="success">{doneMsg}</Notice>}
      {behind.length > 0 && (
        <Notice tone="warn">
          {behind.length === 1 ? t("One engine is behind the latest release:") : t("{behind} engines are behind the latest release:", { behind: behind.length })}{" "}
          {behind.map((c) => t("{name} ({installed}, latest {latest})", { name: c.name, installed: c.installed!, latest: c.latest! })).join(", ")}.{" "}
          {behindHere.length > 1 && (
            <button type="button" className="link-button" onClick={() => setReview(behindHere.map(c => c.kind))}>{behindHere.length === behind.length ? t("Update all") : t("Update the {n} Anvil can update", { n: behindHere.length })}</button>
          )}{" "}
          <button type="button" className="link-button" onClick={() => scrollToAnchor("engine-versions")}>{t("See versions")}</button>
        </Notice>
      )}

      <div id="engine-running" />
      <Section title={t("Running now")} hint={<CheckedAgo updatedAt={engines.updatedAt} />}>
        {engines.detected === null ? (
          <SkeletonCards count={1} lines={2} label={t("Checking engines")} />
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
        <Section title={t("On this PC")}>
          <SkeletonCards count={4} label={t("Loading engines")} />
        </Section>
      ) : here.length > 0 && (
        <Section title={t("On this PC")} hint={t("Installed or answering; sorted by fit for this PC")}>
          <div className="grid-cards">
            {here.map((entry) => cardFor(entry))}
          </div>
        </Section>
      )}

      {toInstall.length > 0 && (
        <Section
          title={t("Install an engine")}
          hint={t("Anvil installs and starts these")}
          actions={
            <Button
              size="sm"
              variant="ghost"
              icon={catalogShown ? "chevronDown" : "chevronRight"}
              aria-expanded={catalogShown}
              aria-controls="engine-catalog"
              aria-label={catalogShown ? t("Hide the engines to install") : t("Show {toInstall} engines to install", { toInstall: toInstall.length })}
              onClick={() => setCatalogOpen(!catalogShown)}
            >
              {catalogShown ? t("Hide") : t("Show {toInstall}", { toInstall: toInstall.length })}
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
          title={t("Detect and connect")}
          hint={t("Start these yourself; Anvil finds them on their ports and points your tools at them")}
          actions={
            <Button
              size="sm"
              variant="ghost"
              icon={connectShown ? "chevronDown" : "chevronRight"}
              aria-expanded={connectShown}
              aria-controls="engine-connect"
              aria-label={connectShown ? t("Hide the engines to connect") : t("Show {connectOnly} engines to connect", { connectOnly: connectOnly.length })}
              onClick={() => setConnectOpen(!connectShown)}
            >
              {connectShown ? t("Hide") : t("Show {connectOnly}", { connectOnly: connectOnly.length })}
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
          {otherOs ? t("Hide engines for other systems") : otherCount === 1 ? t("Show 1 engine for other systems") : t("Show {otherCount} engines for other systems", { otherCount })}
        </button>
      )}

      <AnvilFeed enginesOnly />
      <div id="llamacpp-router"><RouterPanel refreshKey={panelsKey} /></div>
      <div id="engine-status"><EngineStatusPanel refreshKey={panelsKey} /></div>
      <div id="engine-versions"><EngineUpdates onUpdate={(kind) => setReview([kind])} onVersions={setVersionsFor} busy={(kind) => installing[kind] !== undefined} /></div>
      <div id="engine-builds"><LlamaCppBuilds refreshKey={panelsKey} /></div>

      {review && (
        <UpdateReview updates={updates} catalog={catalog}
          catalogState={catalogRefreshing ? "refreshing" : catalogError !== null ? "failed" : "ready"} os={hostOs} rows={rows} selected={review} installing={installing}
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
            void refresh(false);
          }}
        />
      )}

      {openEntry && (
        <Modal title={t("Launch {name}", { name: openEntry.info.name })} onClose={closeLaunch}>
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
        <Drawer title={showInstalls ? t("Install activity") : consoleTitle}
          subtitle={showInstalls ? t("Latest installer outcome for each engine since opening this page") : t("Engine output, newest at the bottom")}
          onClose={() => setConsoleOpen(false)} width={680}>
          {showInstalls ? <InstallActivity entries={activity} /> : <EngineConsole text={consoleView.text} issue={consoleView.error} />}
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
    const timer = setTimeout(() => {
      Promise.resolve()
        .then(() => api.enginePreflight({ engine: kind, model: model || null, port: form.port }))
        .then((p) => { if (!cancelled) setPreflight(p ?? null); })
        .catch(() => { if (!cancelled) setPreflight(null); });
    }, PREFLIGHT_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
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
  const startLabel = !modelsLoaded ? t("Loading models") : action === "reuse" ? t("Use it") : action === "load" ? t("Load") : t("Start");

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
          <label>{t("Model")}
            <select value={form.model} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}>
              <option value="">{t("Select a model")}</option>
              {modelOptions.map((o) => (
                <option key={o.id} value={o.id} disabled={o.disabled}>{o.name}</option>
              ))}
            </select>
          </label>
        )}
        {lmsList && (
          <label>{t("Model")}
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
              <option value="">{t("Start the server only")}</option>
              {(lmsModels ?? []).map((m) => <option key={m.id} value={m.id}>{lmsChoice(m)}</option>)}
              <option value={TYPE_KEY}>{t("Type a model key")}</option>
            </select>
          </label>
        )}
        {text && !lmsList && (
          <label>{kind === "lmstudio" && typeKey ? t("Model key") : t(text.label)}
            <input type="text" value={form.model} placeholder={t(text.placeholder)} list={textSuggestions.length ? `launch-models-${kind}` : undefined} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))} />
            {textSuggestions.length > 0 && (
              <datalist id={`launch-models-${kind}`}>
                {textSuggestions.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </datalist>
            )}
          </label>
        )}
        {!text && (kind === "ollama" || (pickModel && !hasModels)) && <div />}
        <label><span>{rich("Port {help}", { help: <HelpTip term="port" /> })}</span>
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
          {t("Pick from LM Studio's models")}
        </button>
      )}
      {info && (info.context_length || info.architecture) && (
        <p className="small subtle" title={t("From the GGUF file's header")}>
          {[info.architecture, info.context_length ? t("trained context {context_length} tokens", { context_length: num(info.context_length) }) : null].filter(Boolean).join(", ")}
        </p>
      )}
      {pickModel && !hasModels && modelsLoaded && (loadError || kind === "strata" ? (
        <p className="muted small">
          {loadError ? t("Could not load models: {loadError}", { loadError }) : t("No runnable Strata models found; check that Strata is installed and has a model configured.")}
        </p>
      ) : (
        <NoModelYet onBrowse={() => { onCancel(); goTo("discover"); }} />
      ))}
      {pickModel && hasModels && form.model === "" && (
        <p className="muted small">{t("Select a model to continue.")}</p>
      )}
      {shownRefusal ? (
        <RefusalNote refusal={shownRefusal} busy={launching} onUsePort={usePort} onReplace={() => onLaunch({ replace: true })} />
      ) : preflight && (
        <DecisionNote decision={preflight} model={!!model} />
      )}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <Button onClick={onCancel}>{t("Cancel")}</Button>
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
        <h2 id="engine-explainer-title">{rich("What is an engine? {help}", { help: <HelpTip term="engine" /> })}</h2>
        <p>
          {rich("The program that loads a model file into memory and answers requests over HTTP. Other apps call it a {runtime}, {backend}, {b} or {loader}; it is the same thing. Anvil installs and starts some engines itself, and connects to the others when they are running.", { runtime: <strong>{t("runtime")}</strong>, backend: <strong>{t("backend")}</strong>, b: <strong>{t("inference server")}</strong>, loader: <strong>{t("loader")}</strong> })}
        </p>
        <div className="engine-explainer-terms" aria-label={t("Where each word comes from")}>
          <Chip title={t("LM Studio calls its llama.cpp and MLX engines runtimes")}>{t("runtime: LM Studio")}</Chip>
          <Chip title={t("LocalAI installs backends on demand")}>{t("backend: LocalAI")}</Chip>
          <Chip title={t("vLLM describes itself as an inference and serving engine")}>{t("inference server: vLLM, SGLang")}</Chip>
          <Chip title={t("text-generation-webui picks a loader per model")}>{t("loader: text-generation-webui")}</Chip>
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
  onInstall?: () => void;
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
  const menu: MenuEntry[] = [{ label: t("Official download page"), icon: "external", href: plan.official_url }];
  // A single-model engine serves one model per server: another one starts on a free port.
  if (run && canLaunch && SINGLE_MODEL.includes(kind)) menu.push({ label: t("Launch another server"), icon: "play", onSelect: onLaunch });
  if (onVersions) menu.push({ label: t("{name} versions", { name }), icon: "layers", onSelect: onVersions });
  menu.push({ label: t("API key for this server"), icon: "settings", onSelect: onKey });
  if (onProfiles) menu.push({ label: t("{name} profiles and defaults", { name }), icon: "profiles", onSelect: onProfiles });
  if (onOptimize) menu.push({ label: t("Optimize settings for {name}", { name }), icon: "zap", onSelect: onOptimize });
  const also = info.also_called ?? [];
  return (
    <Card as="article" aria-label={name} className="package">
      <div className="package-top">
        <EngineIcon monogram={info.monogram} color={info.color} size={32} kind={kind} name={name} />
        <div className="titles">
          <h3>{name}</h3>
          <p className="package-tagline"><FromData text={info.tagline} /></p>
        </div>
      </div>

      <div className="package-body">
        <div className="package-meta">
          {entry.rank === 1 && <Badge tone="accent">{t("Recommended")}</Badge>}
          {/* A server Anvil only connects to can answer without an install Anvil knows of:
              "Not installed" next to "Model loaded" reads as a contradiction, so leave it out. */}
          {installation.installed ? <Badge tone="ok" dot>{t("Installed")}</Badge> : !(run || (presence && presence.server !== "off")) && <Badge>{t("Not installed")}</Badge>}
          {update && <Badge tone="warn" title={update.running ? t("{installed} is running; {latest} is the latest release", { installed: update.installed!, latest: update.latest! }) : t("{installed} is installed; {latest} is the latest release", { installed: update.installed!, latest: update.latest! })}>{t("Outdated: {latest} is out", { latest: update.latest! })}</Badge>}
          {starting ? (
            <Badge tone="warn" dot>{t("Starting")}</Badge>
          ) : presence ? (
            <Badge tone={presenceTone(presence)} dot title={fromData(presence.detail)}><FromData text={presence.label} /></Badge>
          ) : run && <Badge tone={run.state === "starting" ? "warn" : "ok"} dot>{run.state === "starting" ? t("Starting") : t("Running")}</Badge>}
          {!info.can_launch && <Badge>{t("Detect and connect")}</Badge>}
          {info.untested && <Badge tone="warn" title={t("Added from the project's docs and code; not yet checked against a real server in Anvil")}>{t("Untested")}</Badge>}
          <Chip title={t("License")}>{info.license}</Chip>
          <span className="small subtle">{info.platforms.map((p) => t(PLATFORM_LABEL[p])).join(", ")}</span>
        </div>
        {starting ? (
          <div className="stack engine-starting" style={{ gap: 4 }} role="status" aria-label={t("{name} is starting", { name })}>
            <ProgressBar label={t("Starting {name}", { name })} value={null} />
            <span className="small subtle">{t("{now}. The card updates when it is ready.", { now: startingLabel(starting, now) })}</span>
          </div>
        ) : (
          <>
            {run && (
              <p className="small mono" title={run.baseUrl}>
                {runningLine(run)}{runCount > 1 ? t(", {runCount} more in Running now", { runCount: runCount - 1 }) : ""}
              </p>
            )}
            {/* The sentence about the app and its server; the line above has the data. */}
            {presence && (!run || showGuidance) && <p className="presence-detail small"><FromData text={presence.detail} /></p>}
          </>
        )}
        {presence?.server === "locked" && (
          <Button size="sm" variant="secondary" icon="settings" onClick={onKey}>{t("Add API key")}</Button>
        )}
        {installing !== null && (
          <div className="stack" style={{ gap: 4 }} role="status" aria-label={t("Installing {name}", { name })}>
            <ProgressBar label={t("Installing {name}", { name })} value={null} />
            <span className="small subtle truncate" title={installing}>{installing}</span>
          </div>
        )}
        {also.length > 0 && (
          <p className="package-aka small"><span className="subtle">{t("Also called")}</span> {also.join(", ")}</p>
        )}
        {entry.rank === 1 && entry.reason && (
          <div className="package-reason">
            <Icon name="sparkles" size={14} />
            <span><FromData text={entry.reason} /></span>
          </div>
        )}
        {info.connect_note && (
          <p className="package-connect small">
            <Icon name="link" size={14} />
            <span><FromData text={info.connect_note}>{withCode}</FromData></span>
          </p>
        )}
        {/* MLX-LM's plan depends on the machine (Apple Silicon, uv, pipx, Homebrew, Python):
            say what was found, or why it cannot be installed here. */}
        {!installation.installed && ((plan.notes?.length ?? 0) > 0 || kind === "mlxlm") && (
          <div className="package-checks small" aria-label={t("What Anvil checked for {name}", { name })}>
            <p>{plan.summary}</p>
            {plan.notes && plan.notes.length > 0 && <ul>{plan.notes.map((n) => <li key={n} className="subtle">{n}</li>)}</ul>}
          </div>
        )}
        {!installation.installed && plan.command && (
          <div className="cmd" title={t("Installer command Anvil runs")}>{plan.command.join(" ")}</div>
        )}
        {!installation.installed && plan.manual && (
          <div className="cmd" title={t("Run this yourself; Anvil does not run it")}>{plan.manual}</div>
        )}
      </div>

      <div className="package-foot">
        {!installation.installed && info.can_install && (plan.command || plan.release || plan.managed) && (
          <Button variant={entry.rank === 1 ? "primary" : "secondary"} className={entry.rank === 1 ? "btn-keep" : undefined} size="sm" icon="download" onClick={onInstall} disabled={!onInstall} loading={installing !== null} title={installing !== null ? t("Installing {kind}", { kind: ENGINE_NAMES[kind] }) : t("Install {kind}", { kind: ENGINE_NAMES[kind] })}>
            {installing !== null ? t("Installing {kind}", { kind: ENGINE_NAMES[kind] }) : t("Install {kind}", { kind: ENGINE_NAMES[kind] })}
          </Button>
        )}
        {update && (UPDATABLE.includes(kind) ? (
          <Button size="sm" icon="download" onClick={onUpdate} loading={installing !== null} title={t("Update {name} to {latest}", { name, latest: update.latest! })}>
            {installing !== null ? t("Updating") : t("Update")}
          </Button>
        ) : (
          <a className="web" href={update.release_url} target="_blank" rel="noreferrer" title={t("{name} {latest} release page", { name, latest: update.latest! })}>
            <Icon name="download" size={14} />
            <span className="web-label">{t("Get {latest}", { latest: update.latest! })}</span>
          </a>
        ))}
        {run?.mine ? (
          <>
            {run.canRestart && (
              <Button size="sm" icon="refresh" onClick={() => onRestart(run)} disabled={busy} title={t("Restart {name} with the same settings", { name })}>{t("Restart")}</Button>
            )}
            <Button variant="danger" size="sm" icon="stop" onClick={() => onStop(run)} loading={busy} title={t("Stop {name}", { name })}>{t("Stop")}</Button>
            <Button size="sm" variant="ghost" icon="terminal" onClick={() => onLogs(run)} title={t("{name} console", { name })}>{t("Logs")}</Button>
          </>
        ) : canLaunch && !run && !starting && (
          <Button size="sm" icon="play" onClick={onLaunch} title={t("Launch {kind}", { kind: ENGINE_NAMES[kind] })}>
            {t("Launch {kind}", { kind: ENGINE_NAMES[kind] })}
          </Button>
        )}
        {onModels && (
          <Button size="sm" icon="models" onClick={onModels} aria-label={t("Show {name} models", { name })} title={t("Show {name} models", { name })}>
            {t("Models")}
          </Button>
        )}
        <a className="web" href={info.website} target="_blank" rel="noreferrer" title={t("{name} website", { name })}>
          <Icon name="globe" size={14} />
          <span className="web-label">{t("Website")}</span>
        </a>
        <Menu label={t("More actions for {name}", { name })} items={menu} />
      </div>
    </Card>
  );
}

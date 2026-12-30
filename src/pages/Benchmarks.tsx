import { useState, useEffect, useMemo, useRef } from "react";
import { api, benchApi, ENGINE_NAMES } from "../lib/api";
import type { EngineRun, EngineStatus, Suite, Profile, BenchResult, BenchProgress, BenchProgressExtra, JobDoneEvent, JobProgressEvent, RunTypeInfo } from "../lib/api";
import { tps, errorText, modelName, dateTime } from "../lib/format";
import { markClass, markLabel, slotsOf, chatDecode } from "../lib/timing";
import { usePosted } from "../lib/usePosted";
import { TrialStudy } from "../components/bench/TrialStudy";
import CapacityGuide from "../components/bench/CapacityGuide";
import { probeTarget } from "../components/bench/capabilityView";
import CapabilityTable from "../components/bench/CapabilityTable";
import Preflight from "../components/bench/Preflight";
import CompareView from "../components/bench/CompareView";
import { HistoryLinks, HistoryTools, HistoryPager } from "../components/bench/history/HistoryTools";
import { useRunHistory } from "../components/bench/history/useRunHistory";
import { RepeatTest } from "../components/bench/RepeatTest";
import LiveProgress, { EMPTY_LIVE, type LiveState } from "../components/bench/LiveProgress";
import CardDialog from "../components/bench/CardDialog";
import { canMakeCard, joinProblem } from "../components/bench/cardFromResult";
import ResultDetail from "../components/bench/ResultDetail";
import { DEFAULT_RUN_OPTIONS, hostedAddressProblem, hostedSpend, hostedTarget, paidRunQuestion, parseLevels, RunTypeOptions, RunTypeSelect, type RunOptionsValue } from "../components/bench/RunOptions";
import { ThinkingCell } from "../components/bench/Thinking";
import { outputText, pct, progressFraction, progressLine, repeatUnavailable, resultMarks, spreadTitle, TOOL_VERDICT } from "../components/bench/logic";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { Badge, Button, Card, CardHeader, Chip, Drawer, EmptyState, Icon, Menu, Notice, PageHeader, Section, TableWrap, type Tone } from "../components/ui";
import { EXPORT_LABEL, exportResults, type ResultExportFormat } from "../components/bench/exportResults";
import { HelpTip } from "../components/help/HelpTip";
import StartModel from "../components/bench/StartModel";
import { publishDetected, useEngineStatus } from "../lib/engineStatus";
import { useTauriEvent } from "../lib/useTauriEvent";
import { benchable, engineToOffer, nothingReady } from "../components/bench/startLogic";
import { checkContext, loadContextFor, scenarioContext, suiteContext, tokensText } from "../components/bench/context";
import { parseModelIntent, useGoTo } from "../lib/nav";
import { modelToOffer } from "../components/bench/modelToOffer";
import { INTENT_EVENT, takeIntent } from "../lib/intents";
import { useExperience } from "../lib/experience";
import QueueCard from "../components/bench/QueueCard";
import ShareDialog, { canShare, sharePreviewSkipped } from "../components/bench/ShareDialog";
import { ToBest } from "../components/bench/ToBest";
import { MarkNote, TimingKey } from "../components/bench/TimingKey";
import { addToQueue, getQueue, isQueueActive, useBenchQueue } from "../lib/benchQueue";

const VERDICT_TONE: Record<string, Tone> = { valid: "ok", noisy: "warn", invalid: "bad" };

const FALLBACK_RUN_TYPES: RunTypeInfo[] = [{ id: "suite", name: "Speed suite", description: "The chosen suite once." }];

export default function Benchmarks() {
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [suites, setSuites] = useState<Suite[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [results, setResults] = useState<BenchResult[]>([]);
  const [runTypes, setRunTypes] = useState<RunTypeInfo[]>(FALLBACK_RUN_TYPES);
  const [error, setError] = useState<string | null>(null);
  const [enginesLoaded, setEnginesLoaded] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const [readyMessage, setReadyMessage] = useState<string | null>(null);
  const goTo = useGoTo();
  const { showGuidance } = useExperience();

  // Form state
  const [engineUrl, setEngineUrl] = useState<string | null>(null);
  const [modelId, setModelId] = useState("");
  // What Anvil had started when the page opened; the shared poll may not have answered yet.
  const firstRuns = useRef<EngineRun[]>([]);
  const [fromShortcut, setFromShortcut] = useState(false);
  const [selectedSuiteId, setSelectedSuiteId] = useState("quick");
  const [thinking, setThinking] = useState<"off" | "on" | "default">("off");
  const [selectedProfileName, setSelectedProfileName] = useState("");
  const [runOpts, setRunOpts] = useState<RunOptionsValue>(DEFAULT_RUN_OPTIONS);

  // Run state
  const [running, setRunning] = useState(false);
  const [jobId, setJobId] = useState<number | null>(null);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [capRefresh, setCapRefresh] = useState(0);

  // View state
  const [repeat, setRepeat] = useState<BenchResult | null>(null);
  const [activeRepeat, setActiveRepeat] = useState<BenchResult | null>(null);
  const [requestedResult, setRequestedResult] = useState<{ id: string; repeat: boolean } | null>(null);
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const [markdownContent, setMarkdownContent] = useState<string | null>(null);
  const history = useRunHistory(results);
  const { checkedIds, toggleCheck } = history;
  const [comparing, setComparing] = useState<[string, string] | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);

  // Share state
  const [carding, setCarding] = useState<BenchResult[] | null>(null);
  const [shareInfo, setShareInfo] = useState<{ available: boolean; enabled: boolean }>({ available: false, enabled: false });
  const [shareStatuses, setShareStatuses] = useState<Map<string, "Shared" | "Already shared" | string>>(new Map());

  // The guide can also open over this page. Keep the suite and thinking choices, but a
  // profile or hosted target from the previous form must not override a new shortcut.
  useEffect(() => {
    function takePick() {
      const intent = takeIntent("benchmarks");
      if (intent?.startsWith("result:") || intent?.startsWith("repeat:")) {
        setRepeat(null);
        setComparing(null);
        setSelectedResultId(null);
        setRequestedResult({ id: intent.slice(intent.indexOf(":") + 1), repeat: intent.startsWith("repeat:") });
        return;
      }
      const pick = parseModelIntent(intent);
      if (!pick) return;
      setRequestedResult(null);
      setFromShortcut(true);
      setEngineUrl(pick.engine_url);
      setModelId(pick.model);
      setSelectedProfileName("");
      setRunOpts((v) => ({ ...v, runType: "suite", hostedUrl: "", hostedModel: "", apiKey: "" }));
      setReadyMessage(null);
    }
    takePick();
    window.addEventListener(INTENT_EVENT, takePick);
    return () => window.removeEventListener(INTENT_EVENT, takePick);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        setError(null);
        const [engs, svs, prfs, res, runs] = await Promise.all([
          api.enginesDetect(),
          api.suites(),
          api.profilesList(),
          api.resultsList(),
          api.engineRuns().catch(() => []),
        ]);
        if (cancelled) return;
        firstRuns.current = runs;
        publishDetected(engs);
        setEngines(engs);
        setEnginesLoaded(true);
        setSuites(svs);
        setProfiles(prfs);
        setResults(res);

        if (engs.length > 0) {
          setEngineUrl((cur) => cur ?? engineToOffer(engs)?.base_url ?? null);
        }
      } catch (e: unknown) {
        if (!cancelled) setError(errorText(e));
      }
    }
    load();
    benchApi.runTypes().then((t) => !cancelled && t.length && setRunTypes(t)).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadSettings() {
      try {
        const [settings, share] = await Promise.all([
          api.settingsGet(),
          api.shareInfo(),
        ]);
        if (cancelled) return;
        setSelectedSuiteId(settings.default_suite || "quick");
        setThinking((settings.default_thinking as "off" | "on" | "default") || "off");
        setShareInfo({ available: share.available, enabled: share.enabled });
      } catch {
        // ignore failures
      }
    }
    loadSettings();
    return () => { cancelled = true; };
  }, []);

  /** A refreshed engine list; keeps the selection when it is still there. */
  const applyEngines = (engs: EngineStatus[]) => {
    setEngines(engs);
    if (fromShortcut) return;
    setEngineUrl((cur) =>
      engs.some((e) => e.base_url === cur) ? cur : engineToOffer(engs)?.base_url ?? "",
    );
  };

  const availableEngines = fromShortcut ? engines.filter((e) => e.running) : engines;
  const currentEngine = availableEngines.find((e) => e.base_url === engineUrl);
  const nonEmbeddingModels = useMemo(() => currentEngine?.models.filter(benchable) ?? [], [currentEngine]);
  // Keep the request in memory so it can recover on the next poll, but expose only a valid
  // target to the form, the queue and the capability probe.
  const selectedEngineUrl = currentEngine?.base_url ?? "";
  const selectedModel = fromShortcut && !nonEmbeddingModels.some((m) => m.id === modelId && m.loaded) ? "" : modelId;
  const missingTarget = enginesLoaded && fromShortcut && !!modelId && !selectedModel;
  const noModelReady = enginesLoaded && nothingReady(availableEngines);

  // An engine started or stopped elsewhere (Engines, the Dashboard, the status bar's poll) shows
  // up here too: the shared engine state is the same answer every view reads.
  const shared = useEngineStatus({ watch: false });

  useEffect(() => {
    if (fromShortcut) return;
    if (nonEmbeddingModels.length > 0 && !nonEmbeddingModels.some((m) => m.id === selectedModel)) {
      setModelId(modelToOffer(nonEmbeddingModels, selectedEngineUrl, shared.runs ?? firstRuns.current)?.id ?? "");
    } else if (nonEmbeddingModels.length === 0 && selectedModel) {
      setModelId("");
    }
  }, [fromShortcut, nonEmbeddingModels, selectedModel]); // eslint-disable-line react-hooks/exhaustive-deps

  // With nothing to benchmark, the shared poll (kept running by the status bar) brings an engine
  // that starts; the effect below applies it. No second sweep of our own.

  // A poll could have lost the target mid-run. Check again when the run ends.
  const shortcutRunning = fromShortcut && running;
  useEffect(() => {
    if (!enginesLoaded || running || !shared.detected || shared.detected === engines) return;
    applyEngines(shared.detected);
  }, [shared.detected, shortcutRunning]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentSuite = suites.find((s) => s.id === selectedSuiteId);
  const currentModel = currentEngine?.models.find((m) => m.id === selectedModel);
  const ctxCheck = currentSuite && !hostedTarget(runOpts) ? checkContext(currentSuite, currentModel, currentEngine?.kind) : null;
  const currentRunType = runTypes.find((t) => t.id === runOpts.runType);
  const usesSuite = runOpts.runType === "suite" || runOpts.runType === "thinking-pair";

  const openResult = (id: string) => {
    setSelectedResultId(id);
    setComparing(null);
  };

  const openComparison = (a: string, b: string) => {
    setSelectedResultId(null);
    setComparing([a, b]);
  };

  // Dashboard and the palette only have summaries. Require one complete record before opening.
  useEffect(() => {
    if (requestedResult == null || !enginesLoaded) return;
    setRequestedResult(null);
    const matches = results.filter((r) => r.id === requestedResult.id);
    if (!requestedResult.id || matches.length !== 1) {
      setError("That saved result is unavailable. It may have been deleted since the last refresh.");
      return;
    }
    setError(null);
    if (requestedResult.repeat) setRepeat(matches[0]);
    else setSelectedResultId(requestedResult.id);
  }, [requestedResult, enginesLoaded, results]);

  // Switching from a result to its comparison must never show a late report for the previous view.
  useEffect(() => {
    let active = true;
    setMarkdownContent(null);
    const id = comparing?.[0] ?? selectedResultId;
    if (id) {
      api.resultMarkdown(id, comparing?.[1] ?? null)
        .then((text) => { if (active) setMarkdownContent(text); })
        .catch(() => { /* The interactive report remains usable. */ });
    }
    return () => { active = false; };
  }, [selectedResultId, comparing]);

  // Follow the running job's progress and end. useTauriEvent unsubscribes even when the page is
  // left before `listen` resolved (listeners used to pile up, one per run).
  const following = running && jobId !== null;
  useTauriEvent(following ? api.onJobProgress<unknown> : null, (e: JobProgressEvent<unknown>) => {
    if (e.job !== jobId) return;
    const data = e.data as BenchProgress | BenchProgressExtra;
    if (data.type === "gpu") {
      setLive((prev) => ({ ...prev, gpu: [...prev.gpu.slice(-119), data.sample] }));
      return;
    }
    if (data.type === "phase") {
      setLive((prev) => ({ ...prev, phase: data.label, fraction: 0 }));
    }
    const fraction = progressFraction(data);
    if (fraction != null) setLive((prev) => ({ ...prev, fraction }));
    const line = progressLine(data);
    if (line) setLogLines((prev) => [...prev, line]);
  }, [following, jobId]);
  useTauriEvent(following ? api.onJobDone : null, (e: JobDoneEvent) => {
    if (e.job === jobId && e.kind === "bench") {
      setRunning(false);
      setLogLines((prev) => [...prev, e.message]);
      setDoneMessage(e.message);
      setCapRefresh((n) => n + 1);
      setActiveRepeat(null);
      // Resolve only IDs returned by this specific job. A pair may link its second result.
      api.resultsList().then((res) => {
        setResults(res);
        if (!e.ok || !e.value || getQueue().items.some((i) => i.job === e.job)) return;
        const saved = e.value.split(",").map((id) => res.find((r) => r.id === id));
        const linked = saved.find((r) => r?.repeat_of && res.some((x) => x.id === r.repeat_of));
        if (linked?.repeat_of) openComparison(linked.repeat_of, linked.id);
        else if (saved[0]) openResult(saved[0].id);
      }).catch((e) => setError(errorText(e)));
    }
  }, [following, jobId]);

  // A run keeps going when you leave the page: follow it again on return instead of offering
  // a second, overlapping run.
  useEffect(() => {
    let live = true;
    api.benchActive?.()
      .then((id) => {
        if (!live || id == null) return;
        setRunning(true);
        setJobId(id);
        setLogLines(["A benchmark started earlier is still running; following it again."]);
      })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const startJob = (id: number) => {
    setError(null);
    setDoneMessage(null);
    setLogLines([]);
    setLive(EMPTY_LIVE);
    setRunning(true);
    setJobId(id);
  };

  const hosted = hostedTarget(runOpts);
  // A code check on a hosted model costs the user money: prices, a limit and a question first.
  const spending = hosted && runOpts.runType === "code-check" ? hostedSpend(runOpts) : null;
  const paid = hosted && spending ? { ...spending, problem: hostedAddressProblem(hosted.base_url) ?? spending.problem } : null;
  const noKey = !!paid && !paid.problem && !runOpts.apiKey.trim();

  // The queue runs outside this page; while it runs, show its current job in the live view.
  const queue = useBenchQueue();
  const queueActive = isQueueActive(queue);
  useEffect(() => {
    if (queue.currentJob != null && queue.currentJob !== jobId) startJob(queue.currentJob);
  }, [queue.currentJob]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleAddToQueue = () => {
    if (!currentEngine || !selectedModel || hosted) return;
    const levels = parseLevels(runOpts.levels);
    addToQueue({
      runType: runOpts.runType,
      engine: currentEngine.kind,
      baseUrl: currentEngine.base_url,
      model: selectedModel,
      suite: usesSuite ? selectedSuiteId : null,
      thinking,
      profile: selectedProfileName || null,
      levels: runOpts.runType === "parallel-sweep" || runOpts.runType === "multi-agent" ? (levels.length ? levels : null) : null,
      agentTurns: runOpts.runType === "multi-agent" ? runOpts.agentTurns : null,
      passes: runOpts.runType === "code-check" ? runOpts.passes : null,
      label: runOpts.label || null,
    });
  };

  // Engines about to be tested: "Before you run" sets their own servers aside.
  const testedKinds = [...new Set([...(currentEngine ? [currentEngine.kind] : []), ...queue.items.filter((i) => i.state === "pending" || i.state === "running").map((i) => i.engine)])];

  const handleRun = async () => {
    if (!hosted && (!currentEngine || !selectedModel)) return;
    if (usesSuite && ctxCheck && ctxCheck.short.length > 0 && ctxCheck.loaded != null) {
      const ok = window.confirm(
        `${selectedModel} is loaded with ${tokensText(ctxCheck.loaded)} of context, but ${ctxCheck.short.map((x) => x.id).join(", ")} need${ctxCheck.short.length === 1 ? "s" : ""} ${tokensText(ctxCheck.needed)}. Those requests will fail or be cut. Run anyway?`,
      );
      if (!ok) return;
    }
    if (hosted && paid && (paid.problem || !window.confirm(paidRunQuestion(hosted.base_url, hosted.model, runOpts.passes, paid.spend)))) return;
    setReadyMessage(null);
    setError(null);
    setDoneMessage(null);
    setLogLines([]);
    setLive(EMPTY_LIVE);
    setRunning(true);

    try {
      const profileObj = profiles.find((p) => p.name === selectedProfileName) ?? null;
      // If a profile is chosen, thinking is sent as null. Otherwise send the selected thinking value.
      const thinkingToSend = selectedProfileName ? null : (thinking as "off" | "on" | "default");

      let id: number;
      if (runOpts.runType === "suite" && currentEngine) {
        id = await api.benchRun({
          base_url: currentEngine.base_url,
          model: selectedModel,
          suite: selectedSuiteId,
          engine: currentEngine.kind,
          engine_version: currentEngine.version,
          profile: profileObj,
          thinking: thinkingToSend,
        });
      } else {
        const levels = parseLevels(runOpts.levels);
        id = await benchApi.runTyped({
          run_type: runOpts.runType,
          base_url: hosted?.base_url ?? currentEngine!.base_url,
          model: hosted?.model ?? selectedModel,
          api_key: runOpts.apiKey || null,
          engine: hosted ? "openai" : currentEngine!.kind,
          engine_version: hosted ? null : currentEngine!.version,
          profile: profileObj,
          thinking: thinkingToSend,
          suite: usesSuite ? selectedSuiteId : null,
          levels: levels.length ? levels : null,
          agent_turns: runOpts.runType === "multi-agent" ? runOpts.agentTurns : null,
          passes: runOpts.runType === "code-check" ? runOpts.passes : null,
          ...(paid ? { spend: paid.spend } : {}),
          label: runOpts.label || null,
          gpu_sampling: true,
        });
      }
      setJobId(id);
    } catch (e: unknown) {
      setError(errorText(e));
      setRunning(false);
    }
  };

  const handleCancel = async () => {
    if (jobId !== null) {
      try {
        await api.jobCancel(jobId);
      } catch {
        // ignore
      } finally {
        setRunning(false);
        setActiveRepeat(null);
      }
    }
  };

  // Selected results that fit on one card together (same machine, same thinking state).
  const latestCard = results.find(canMakeCard);
  const checkedCards = results.filter((r) => checkedIds.has(r.id));
  const cardProblem = checkedCards.reduce<string | null>((problem, r, i) =>
    problem ?? (canMakeCard(r) ? joinProblem(checkedCards.slice(0, i), r) : "Choose valid local runs with hardware and a single-request speed."), null);

  const handleCompare = () => {
    const selected = results.filter((r) => checkedIds.has(r.id));
    if (selected.length !== 2) return;
    const [a, b] = selected;
    // History is newest first. Keep the saved baseline on the left for a linked pair.
    if (a.repeat_of === b.id) openComparison(b.id, a.id);
    else openComparison(a.id, b.id);
  };

  const handleImport = async (file: File | undefined) => {
    if (!file) return;
    setImportMessage(null);
    try {
      const r = await benchApi.resultImportLlmbench(await file.text());
      setResults((prev) => [r, ...prev.filter((x) => x.id !== r.id)]);
      setImportMessage(`Imported ${r.id}`);
    } catch (e: unknown) {
      setImportMessage(`Import failed: ${errorText(e)}`);
    }
  };

  // Export every match across pages, unless the user explicitly selected a set.
  const chosen = checkedIds.size > 0 ? checkedCards : history.matching;
  const exportLabel = checkedIds.size > 0 ? `Export ${checkedIds.size} selected`
    : history.filtered ? `Export ${chosen.length} ${chosen.length === 1 ? "match" : "matches"}` : "Export all";
  const handleExport = async (format: ResultExportFormat) => {
    try {
      const files = await exportResults(chosen, format);
      setImportMessage(`Exported ${chosen.length} result${chosen.length === 1 ? "" : "s"} as ${EXPORT_LABEL[format]}${files > 1 ? ` (${files} files)` : ""}`);
    } catch (e: unknown) {
      setImportMessage(`Export failed: ${errorText(e)}`);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm("Delete this result?")) return;
    try {
      await api.resultDelete(id);
      setResults((prev) => prev.filter((r) => r.id !== id));
      // If the deleted result was selected or checked, update state
      if (selectedResultId === id) {
        setSelectedResultId(null);
        setMarkdownContent(null);
      }
      history.forget(id);
    } catch (e: unknown) {
      setImportMessage(`Delete failed. ${errorText(e)}`);
    }
  };

  // Sharing always goes through the dialog (the exact payload, the public name, a count for
  // several), unless the user chose to skip the preview for this session.
  const [sharing, setSharing] = useState<BenchResult[] | null>(null);
  const loadResults = () => api.resultsList().then(setResults).catch(() => {});
  const sendShares = async (list: BenchResult[], model: string | null) => {
    for (const r of list) {
      try {
        const outcome = await api.resultShare(r.id, list.length === 1 ? model : null);
        setShareStatuses((prev) => new Map(prev).set(r.id, outcome.status === "duplicate" ? "Already shared" : outcome.status === "queued" ? "Shared (waiting for review)" : "Shared"));
      } catch (err: unknown) {
        setShareStatuses((prev) => new Map(prev).set(r.id, errorText(err)));
      }
    }
    void loadResults();
  };

  const handleShare = (r: BenchResult, e: React.MouseEvent) => {
    e.stopPropagation();
    if (sharePreviewSkipped()) void sendShares([r], null);
    else setSharing([r]);
  };

  const handleWithdraw = async (r: BenchResult, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await api.resultWithdraw(r.id);
      setShareStatuses((prev) => new Map(prev).set(r.id, "Withdrawn"));
    } catch (err: unknown) {
      setShareStatuses((prev) => new Map(prev).set(r.id, errorText(err)));
    }
    void loadResults();
  };

  // Results that can go to the community: see canShare; not shared in this session either.
  const shareable = (r: BenchResult) => canShare(r) && !shareStatuses.has(r.id);
  const checkedShareable = results.filter((r) => checkedIds.has(r.id) && shareable(r));

  const handleShareSelected = () => setSharing(checkedShareable);

  const selectedResult = results.find((r) => r.id === selectedResultId) ?? null;
  const latestBaseline = results.find((r) => !repeatUnavailable(r));
  const repeatBusy = running || queueActive;
  const compareA = comparing ? results.find((r) => r.id === comparing[0]) : undefined;
  const compareB = comparing ? results.find((r) => r.id === comparing[1]) : undefined;

  // Chart bars follow the visible page. Timing marks always refer to all saved peers.
  const chartResults = history.chart;
  const maxDecodeTps = Math.max(0, ...chartResults.map(r => chatDecode(r) ?? 0));
  const marks = history.index.marks;
  const anyMarked = chartResults.some(r => marks.get(r.id)?.mark);
  // A run that just finished posts its figure: one flash in its timing colour, in place.
  const posted = usePosted(results.map((r) => r.id));
  const selectedEngineMeta = currentEngine ? engineMeta(currentEngine.kind) : null;

  return (
    <div className="page">
      <PageHeader
        title="Benchmarks"
        description={showGuidance ? "Measure how fast a model replies on this computer. Repeat a saved test after a change to see what improved or regressed." : undefined}
        actions={<>
          {latestBaseline && <Button icon="refresh" disabled={repeatBusy} onClick={() => setRepeat(latestBaseline)}>Repeat a test</Button>}
          {latestCard && <Button icon="image" onClick={() => setCarding([latestCard])} title="Start with the latest eligible run, then choose results to include">
            Make a card
          </Button>}
        </>}
      />

      {error && <Notice tone="error">{error}</Notice>}

      {/* With nothing to benchmark yet, loading a model is the step: the checklist waits below it. */}
      {!noModelReady && <Preflight tested={testedKinds} />}

      {readyMessage && <Notice tone="success">{readyMessage}</Notice>}

      {(noModelReady || startOpen) && !running && (
        <StartModel
          context={loadContextFor(currentSuite)}
          reason={noModelReady ? "none-ready" : "asked"}
          onEngines={applyEngines}
          onReady={(ready, engs) => {
            applyEngines(engs);
            setFromShortcut(false);
            setEngineUrl(ready.base_url);
            setModelId(ready.model);
            setStartOpen(false);
            const kind = engs.find((e) => e.base_url === ready.base_url)?.kind;
            setReadyMessage(`${ready.model} is ready${kind ? ` in ${ENGINE_NAMES[kind]}` : ""} and selected below.${ready.note ? ` ${ready.note}` : ""} Press Run when you are ready.`);
          }}
          onGoEngines={() => goTo("engines")}
          onClose={noModelReady ? undefined : () => setStartOpen(false)}
        />
      )}

      {noModelReady && (
        <details className="preflight-later">
          <summary>Before you run: programs to close first</summary>
          <Preflight tested={testedKinds} />
        </details>
      )}

      <div className="split">
        <Card>
          <CardHeader
            title="New run"
            icon={selectedEngineMeta ? <EngineIcon {...selectedEngineMeta} size={26} /> : undefined}
            actions={
              !noModelReady && !startOpen && !running ? (
                <Button size="sm" variant="ghost" icon="play" onClick={() => setStartOpen(true)}>Load a model</Button>
              ) : undefined
            }
          />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleRun();
            }}
            className="stack"
          >
            {missingTarget && !hosted && (
              <Notice tone="warn">{modelName(modelId)} is no longer available on the chosen engine. Check the engine and choose a model, or load it again.</Notice>
            )}
            <div className="form-2">
              <RunTypeSelect types={runTypes} value={runOpts} onChange={setRunOpts} disabled={running} />
              <label>
                Profile
                <select value={selectedProfileName} onChange={(e) => setSelectedProfileName(e.target.value)} disabled={running}>
                  <option value="">none</option>
                  {profiles.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Engine <HelpTip term="engine" /></span>
                <select value={selectedEngineUrl} onChange={(e) => {
                  setEngineUrl(e.target.value);
                  if (fromShortcut) setModelId("");
                }} disabled={running}>
                  {fromShortcut && !selectedEngineUrl && <option value="" disabled>Choose an engine</option>}
                  {availableEngines.map((eng) => (
                    <option key={eng.base_url} value={eng.base_url}>
                      {`${ENGINE_NAMES[eng.kind]} ${eng.base_url}`}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Model
                <select value={selectedModel} onChange={(e) => {
                  setFromShortcut(false);
                  setModelId(e.target.value);
                }} disabled={running || nonEmbeddingModels.length === 0}>
                  {fromShortcut && !selectedModel && <option value="" disabled>Choose a model</option>}
                  {nonEmbeddingModels.map((m) => (
                    <option key={m.id} value={m.id} title={m.id}>
                      {modelName(m.id)}
                    </option>
                  ))}
                </select>
              </label>
              {usesSuite && (
                <label>
                  <span>Suite <HelpTip term="benchmark" /></span>
                  <select value={selectedSuiteId} onChange={(e) => setSelectedSuiteId(e.target.value)} disabled={running}>
                    {suites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {`${s.id} (needs ${tokensText(suiteContext(s))} context)`}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {runOpts.runType !== "thinking-pair" && (
                <label>
                  <span>Thinking <HelpTip term="thinking" /></span>
                  <select
                    value={thinking}
                    onChange={(e) => setThinking(e.target.value as "off" | "on" | "default")}
                    disabled={running || !!selectedProfileName}
                  >
                    <option value="off">off</option>
                    <option value="on">on</option>
                    <option value="default">default</option>
                  </select>
                </label>
              )}
              <RunTypeOptions value={runOpts} onChange={setRunOpts} disabled={running} />
            </div>
            {selectedProfileName && runOpts.runType !== "thinking-pair" && <p className="small muted">Thinking comes from the profile.</p>}
            {noKey && <Notice tone="warn">No API key. Most providers refuse a run without one.</Notice>}
            {paid && (paid.problem ? <Notice tone="warn">{paid.problem}</Notice> : (
              <p className="small muted">
                The hosted model gets the same ten projects as a local one. Its provider charges your account and decides how much it thinks, so the profile and thinking above are not used.
                {paid.spend.price ? "" : " Fill in the prices from its price page to see the cost and to set a limit."} When it finishes, tick this result and a local code check in the history and compare them.
              </p>
            ))}
            {currentEngine?.kind === "strata" && !hosted && (
              <p className="small muted">
                Strata runs this with its own run config: MTP drafting and the context are whatever that config sets, so there is nothing to switch on here. To test another context, start Strata with a run config made for it. With one slot (its default) Strata serves one request at a time, so the parallel tests and the multi-agent levels show requests queueing, not a fault.
              </p>
            )}
            {usesSuite && ctxCheck && ctxCheck.short.length > 0 && ctxCheck.loaded != null && (
              <Notice tone="warn">
                {selectedModel} is loaded with {tokensText(ctxCheck.loaded)} of context; this suite needs {tokensText(ctxCheck.needed)} per request.{" "}
                {ctxCheck.short.map((x) => x.id).join(", ")} will fail or be cut. Reload the model with at least {tokensText(loadContextFor(currentSuite))}, or pick a smaller suite.
              </Notice>
            )}
            {usesSuite && ctxCheck && ctxCheck.loaded == null && currentModel && !currentModel.loaded && (
              <p className="small muted">{selectedModel} is not loaded yet; the engine loads it with its own default context, which may be smaller than the {tokensText(ctxCheck.needed)} this suite needs.</p>
            )}
            <div className="row">
              <Button type="submit" variant="primary" icon="play" disabled={running || queueActive || !!paid?.problem || (!hosted && (!selectedEngineUrl || !selectedModel))} aria-describedby={!running && !queueActive && !hosted && (!selectedEngineUrl || !selectedModel) ? "run-blocked" : undefined}>
                Run
              </Button>
              <Button
                icon="plus"
                onClick={handleAddToQueue}
                disabled={!!hosted || !selectedEngineUrl || !selectedModel}
                title={hosted ? "Hosted runs are not queued: their API key is never stored" : "Save this run with its engine, model and settings, to run later with others"}
              >
                Add to queue
              </Button>
              {running && (
                <Button variant="danger" icon="stop" onClick={handleCancel}>
                  Cancel
                </Button>
              )}
              {!running && !queueActive && !hosted && (!selectedEngineUrl || !selectedModel) && (
                <span id="run-blocked" className="small muted">
                  {selectedEngineUrl ? "Choose a model first." : fromShortcut && !noModelReady ? "Choose an engine and model first." : "Load a model first: no engine is ready."}
                </span>
              )}
            </div>
          </form>
        </Card>

        <Card>
          {running || doneMessage ? (
            <>
              <CardHeader title="Progress" actions={running ? <Badge tone="accent" dot>Running</Badge> : <Badge tone="ok" dot>Finished</Badge>} />
              {activeRepeat && <p className="small" role="status">Repeating {activeRepeat.suite} on {activeRepeat.model} · baseline {dateTime(activeRepeat.created_at)}</p>}
              {doneMessage && <p className="small" style={{ marginBottom: 10 }}>{doneMessage}</p>}
              <LiveProgress live={live} lines={logLines} />
            </>
          ) : (
            <>
              <CardHeader title={currentRunType?.name ?? "Run type"} />
              <div className="stack">
                {runOpts.runType !== "suite" && currentRunType && <p className="muted">{currentRunType.description}</p>}
                {usesSuite && currentSuite && (
                  <>
                    <p className="muted">{currentSuite.name} suite: {currentSuite.description}</p>
                    <p className="small suite-need" aria-label="Context this suite needs">
                      <Icon name="layers" size={14} />
                      <span>
                        Needs at least <strong className="num">{tokensText(suiteContext(currentSuite))}</strong> of context loaded per request
                        {ctxCheck?.loaded != null ? (
                          <>; {selectedModel} has <span className={`num${ctxCheck.short.length ? " bad-text" : ""}`}>{tokensText(ctxCheck.loaded)}</span>.</>
                        ) : "."}
                      </span>
                    </p>
                    {currentSuite.scenarios.length > 0 && (
                      <TableWrap>
                        <table className="suite-table" aria-label={`${currentSuite.name} suite scenarios`}>
                          <thead>
                            <tr>
                              <th>Test</th>
                              <th className="num">Prompt</th>
                              <th className="num">Output</th>
                              <th className="num">Context</th>
                            </tr>
                          </thead>
                          <tbody>
                            {currentSuite.scenarios.map((sc) => {
                              const short = ctxCheck?.short.some((x) => x.id === sc.id);
                              return (
                                <tr key={sc.id} className={short ? "short" : undefined}>
                                  <td title={sc.description}>
                                    <Chip>{sc.id}</Chip>
                                    <div className="cell-sub">{sc.concurrency > 1 ? `${sc.concurrency} at once, ` : ""}{sc.repeats} runs{sc.fixed_output ? ", fixed length" : ""}</div>
                                  </td>
                                  <td className="num">{tokensText(sc.prompt_tokens)}</td>
                                  <td className="num" title={sc.fixed_output ? "Exactly this many tokens where the engine can ignore the end of text (llama.cpp, vLLM, SGLang and others); elsewhere up to this many, and shorter answers are flagged" : "Most tokens the answer may use"}>{tokensText(sc.max_tokens)}</td>
                                  <td className="num" title={short ? "More than the loaded context" : "Prompt plus output, with 10% headroom"}>{tokensText(scenarioContext(sc))}{short ? " !" : ""}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </TableWrap>
                    )}
                    <p className="small subtle">
                      Prompt sizes are nominal: llama.cpp prompts are sized with the server's tokenizer, other engines' by estimate (about 4 characters per token), and each result shows the tokens the server counted. The context column adds 10% for tokenizer differences.
                      {ctxCheck?.splitNote ? " This engine splits its context between parallel slots: for the parallel tests, load it with the context times the slot count." : ""}
                    </p>
                  </>
                )}
              </div>
            </>
          )}
        </Card>
      </div>

      <QueueCard runTypes={runTypes} manualRunning={running && !queueActive} onOpenResult={(id) => void openResult(id)} />

      <div className="section">
        <CapabilityTable
          probe={hosted ? null : probeTarget(engines, selectedEngineUrl, selectedModel)}
          running={running || queueActive}
          onStart={startJob}
          refreshKey={capRefresh}
        />
      </div>

      <Section
        title="Results"
        hint={results.length ? `${results.length} saved` : undefined}
        actions={
          <>
            {importMessage && <span className="small muted import-message">{importMessage}</span>}
            <label className="btn file-button" title="Import a result file written by llmbench">
              <Icon name="download" size={16} />
              <span className="btn-label">Import llmbench result</span>
              <input type="file" accept=".json,application/json" onChange={(e) => handleImport(e.target.files?.[0])} />
            </label>
            <Menu
              label={`${exportLabel} results`}
              buttonLabel={exportLabel}
              size="md"
              icon="share"
              items={(["json", "markdown", "llmbench"] as const).map((fmt) => ({
                label: fmt === "llmbench" ? "As llmbench files" : `As ${EXPORT_LABEL[fmt]}`,
                icon: "download",
                disabled: chosen.length === 0,
                onSelect: () => void handleExport(fmt),
              }))}
            />
            {shareInfo.available && shareInfo.enabled && checkedShareable.length > 0 && (
              <Button icon="share" onClick={handleShareSelected} title="Review, then send the selected results to the community list">
                {`Share ${checkedShareable.length} selected`}
              </Button>
            )}
            {checkedCards.length > 1 && (cardProblem ? (
              <span className="small muted" role="status">Card unavailable. {cardProblem}</span>
            ) : (
              <Button icon="image" onClick={() => setCarding(checkedCards)} title="Put the selected results on one card to share">
                {`Card of ${checkedCards.length} selected`}
              </Button>
            ))}
            <Button icon="compare" onClick={handleCompare} disabled={checkedIds.size !== 2} title="Select two results to compare">
              Compare
            </Button>
          </>
        }
      >
        {showGuidance && shareInfo.available && !shareInfo.enabled && results.some((r) => r.validity !== "invalid") && (
          <Notice tone="info">
            <span>Sharing with the community is off, so results have no Share button. Settings lists what sharing sends.</span>{" "}
            <Button size="sm" variant="ghost" icon="settings" onClick={() => goTo("settings", "sharing")}>Open Settings</Button>
          </Notice>
        )}
        {results.length === 0 ? (
          <EmptyState icon="benchmarks" title="No results yet">
            Run a suite above. Each run is saved with its machine summary, thinking state and a validity verdict.
          </EmptyState>
        ) : (
          <div className="stack-lg">
            <HistoryTools history={history} />
            <TrialStudy selected={checkedCards} onCompare={openComparison} />
            <CapacityGuide selected={checkedCards} onOpen={openResult} />
            {history.matching.length === 0 && (
              <EmptyState compact icon="search" title="No matching results">
                {history.filters.focus && !history.hasFilters
                  ? "Go back to history to browse all saved runs."
                  : "Change the search or clear filters to see saved runs."}
              </EmptyState>
            )}
            {history.showChart && maxDecodeTps > 0 && (
              <Card>
                <CardHeader title="Chat decode speed" actions={<span className="small subtle">Median tok/s, higher is faster</span>} />
                {/* The caution hatch noisy bars are filled with (styles.css .bar-noisy). */}
                <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true" focusable="false">
                  <defs>
                    <pattern id="hatch-noisy" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                      <rect width="3" height="6" fill="var(--text)" />
                      <rect x="3" width="3" height="6" fill="var(--text)" opacity="0.35" />
                    </pattern>
                  </defs>
                </svg>
                <div className="stack" style={{ gap: 10 }}>
                  {chartResults.map((r) => {
                    const median = chatDecode(r) ?? 0;
                    const pctWidth = (median / maxDecodeTps) * 100;
                    const requested = r.thinking_requested || r.thinking || "default";
                    const observed = r.thinking_observed?.state || "unknown";
                    const context = `${ENGINE_NAMES[r.engine] ?? r.engine} · thinking ${requested} · seen ${observed} · slots ${slotsOf(r) ?? "n/a"}`;
                    const t = marks.get(r.id);
                    return (
                      <div key={`chart-${r.id}`} className="history-chart-row">
                        <button type="button" className="history-chart-run" aria-label={`Open chart result ${r.id}`}
                          title={`${r.model} · ${context} · ${dateTime(r.created_at)} · ${r.id}`} onClick={() => openResult(r.id)}>
                          <span className="small truncate cell-main">{r.model}</span>
                          <span className="small subtle truncate">{context}</span>
                          <span className="small subtle truncate">{r.label || dateTime(r.created_at)}</span>
                        </button>
                        <svg className="chart" height="14" role="img" aria-label={`${r.model}: ${tps(median)} tokens per second`}>
                          <rect className="track" x="0" y="0" width="100%" height="14" />
                          <rect data-testid="decode-bar" className={`bar-${t?.mark ?? r.validity}`} x="0" y="0" width={`${pctWidth}%`} height="14" />
                        </svg>
                        <div className={`fig small ${markClass(t)}${posted.has(r.id) ? " posted" : ""}`} style={{ textAlign: "right" }} title={markLabel(t)}><span>{tps(median)}</span><MarkNote t={t} /></div>
                      </div>
                    );
                  })}
                </div>
                <div className="legend" style={{ marginTop: 14 }}>
                  {anyMarked && <TimingKey />}
                  <span><i style={{ background: "var(--text-2)" }} />{anyMarked ? "No race (one run, or unlike runs)" : "Valid run"}</span>
                  <span><i className="swatch-hatch" />Noisy run</span>
                  <span><i className="outline" />Invalid run</span>
                </div>
              </Card>
            )}

            {history.shown.length > 0 && <TableWrap>
              <table className="results-table" aria-label="Saved results">
                <thead>
                  <tr>
                    <th style={{ width: 44 }}><span className="sr-only">Compare</span></th>
                    <th>Model</th>
                    <th>Engine</th>
                    <th>Suite</th>
                    <th>Thinking</th>
                    <th className="num">Slots</th>
                    <th className="num">Prefill <span className="th-unit">tok/s</span></th>
                    <th className="num">Chat decode <span className="th-unit">tok/s</span></th>
                    <th className="num" title="Gap to the fastest like-for-like run across all saved results">To best <span className="th-unit">tok/s</span></th>
                    <th className="num">Accuracy</th>
                    <th>Verdict</th>
                    <th><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {history.shown.map((r) => {
                    const chatScenario = r.scenarios.find((sc) => sc.id === "chat");
                    const decodeTpsMedian = chatScenario?.decode_tps.median ?? null;
                    const prefillTpsMedian = chatScenario?.prefill_tps.median ?? null;
                    const t = marks.get(r.id);
                    const slots = slotsOf(r);
                    const shareStatus = shareStatuses.get(r.id);
                    const showShare = shareInfo.available && shareInfo.enabled && shareable(r);
                    const shareFailed = !!shareStatus && !["Shared", "Already shared", "Withdrawn", "Shared (waiting for review)"].includes(shareStatus);
                    const meta = engineMeta(r.engine);
                    return (
                      <tr
                        key={r.id}
                        className={`selectable ${checkedIds.has(r.id) || selectedResultId === r.id ? "selected" : ""}`}
                        tabIndex={0}
                        onClick={() => openResult(r.id)}
                        onKeyDown={(e) => {
                          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                            e.preventDefault();
                            openResult(r.id);
                          }
                        }}
                      >
                        <td>
                          <div className="history-select" onClick={e => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={`Select ${r.id} to compare`}
                              checked={checkedIds.has(r.id)}
                              onChange={() => toggleCheck(r.id)}
                            />
                            <Button size="sm" icon="pin" variant="ghost" className="history-pin"
                              aria-label={`Pin result ${r.id}`} aria-pressed={history.pins.has(r.id)}
                              title={history.pins.has(r.id) ? "Unpin result" : "Pin result on this device"}
                              onClick={() => history.togglePin(r.id)} />
                          </div>
                        </td>
                        <td className="history-model">
                          <div className="cell-main truncate" title={r.model}>{r.model}</div>
                          {r.label && <div className="cell-sub truncate" title={r.label}>{r.label}</div>}
                          <div className="cell-sub truncate" title={r.id}>{dateTime(r.created_at)} · <span className="mono">{r.id}</span></div>
                          <HistoryLinks history={history} result={r} onCompare={openComparison} />
                        </td>
                        <td>
                          <div className="cell-flex" style={{ whiteSpace: "nowrap" }}>
                            <EngineIcon {...meta} size={22} />
                            <div>
                              <div>{ENGINE_NAMES[r.engine] ?? r.engine}</div>
                              {r.engine_version && <div className="cell-sub">{r.engine_version}</div>}
                            </div>
                          </div>
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <div>{r.suite}</div>
                          {((r.run_type && r.run_type !== "suite" && r.run_type !== r.suite) || r.source === "llmbench") && <div className="cell-sub">{r.run_type ?? "suite"}{r.source === "llmbench" ? " (llmbench)" : ""}</div>}
                        </td>
                        <td><ThinkingCell r={r} /></td>
                        <td className="num fig">{slots ?? <span className="subtle" title="Not recorded with this result">n/a</span>}</td>
                        <td className="num fig">{prefillTpsMedian != null ? tps(prefillTpsMedian) : ""}</td>
                        <td
                          className={`num fig fig-lead ${markClass(t)}`}
                          title={[markLabel(t), spreadTitle(chatScenario?.decode_tps), chatScenario ? `${outputText(chatScenario)} tokens out` : null].filter(Boolean).join(". ") || undefined}
                        >
                          <span className={posted.has(r.id) ? "posted" : undefined}>{tps(decodeTpsMedian)}</span>
                          <MarkNote t={t} />
                        </td>
                        <td className="num fig"><ToBest t={t} posted={posted.has(r.id)} /></td>
                        <td className="num">{r.quality ? pct(r.quality.accuracy) : r.tool_check ? <span title={TOOL_VERDICT[r.tool_check.verdict]}>tools {r.tool_check.modes.map((m) => `${m.passed}/${m.total}`).join(" · ")}</span> : r.code_check ? <span title="Code check: tasks solved">code {r.code_check.solved}/{r.code_check.tasks}</span> : ""}</td>
                        <td>
                          {/* Marks stack under the verdict, so they never widen the column at the model's cost. */}
                          <div className="stack" style={{ gap: 4, alignItems: "flex-start" }}>
                            <Badge tone={VERDICT_TONE[r.validity] ?? "neutral"} title={r.validity_notes.join("; ") || undefined}>{r.validity}</Badge>
                            {resultMarks(r).map((m) => (
                              <Badge key={m.label} tone={m.tone} title={m.title}>{m.label}</Badge>
                            ))}
                          </div>
                        </td>
                        <td className="actions">
                          <div className="row">
                            {showShare && (
                              <Button size="sm" icon="share" onClick={(e) => handleShare(r, e)}>
                                Share
                              </Button>
                            )}
                            {r.shared && (
                              <>
                                <Badge tone="ok" title={`Shared ${r.shared.at.slice(0, 16).replace("T", " ")} as ${r.shared.model}`}>Shared</Badge>
                                {shareInfo.available && (
                                  <Button size="sm" variant="ghost" onClick={(e) => void handleWithdraw(r, e)} title="Take this result off the community list">
                                    Withdraw
                                  </Button>
                                )}
                              </>
                            )}
                            {shareStatus && !r.shared && (
                              // Errors stay in the tooltip, so a long server message never widens the table.
                              <span className="small" title={shareFailed ? shareStatus : undefined} style={{ color: shareFailed ? "var(--bad)" : shareStatus === "Shared" ? "var(--ok)" : "var(--text-2)" }}>
                                {shareFailed ? "Share failed" : shareStatus}
                              </span>
                            )}
                            {canMakeCard(r) && (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon="image"
                                aria-label={`Make a card of ${r.id}`}
                                title="Make a card to share"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCarding([r]);
                                }}
                              />
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              icon="trash"
                              aria-label={`Delete result ${r.id}`}
                              title="Delete result"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDelete(r.id);
                              }}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>}
            {history.pages > 1 && <HistoryPager history={history} />}
          </div>
        )}
      </Section>

      {sharing && sharing.length > 0 && (
        <ShareDialog
          results={sharing}
          onClose={() => setSharing(null)}
          onShare={(model) => {
            const list = sharing;
            setSharing(null);
            void sendShares(list, model);
          }}
        />
      )}

      {repeat && (
        <RepeatTest
          baseline={repeat}
          results={results}
          busy={repeatBusy}
          onClose={() => setRepeat(null)}
          onStarted={(job, original) => {
            setSelectedResultId(null);
            setComparing(null);
            setRepeat(null);
            setActiveRepeat(original);
            startJob(job);
          }}
        />
      )}

      {selectedResult && !repeat && (
        <Drawer title="Result" subtitle={selectedResult.model} width={820} onClose={() => { setSelectedResultId(null); setMarkdownContent(null); }}>
          <div className="row repeat-tools">
            {repeatUnavailable(selectedResult) ? <p className="small muted">{repeatUnavailable(selectedResult)}</p> : (
              <Button icon="refresh" disabled={repeatBusy} onClick={() => setRepeat(selectedResult)}>Repeat this test</Button>
            )}
            {selectedResult.repeat_of && (results.some((r) => r.id === selectedResult.repeat_of)
              ? <Button icon="compare" onClick={() => openComparison(selectedResult.repeat_of!, selectedResult.id)}>Compare with baseline</Button>
              : <span className="small muted">The original baseline is no longer available.</span>)}
          </div>
          <ResultDetail result={selectedResult} results={results} markdown={markdownContent} onMakeCard={(r) => setCarding([r])} />
        </Drawer>
      )}

      {carding && <CardDialog initial={carding} results={results} onClose={() => setCarding(null)} />}

      {comparing && !repeat && (
        <Drawer title={compareA && compareB?.repeat_of === compareA.id ? "Repeat comparison" : "Comparison"} subtitle={`${comparing[0]} and ${comparing[1]}`} width={820} onClose={() => { setComparing(null); setMarkdownContent(null); }}>
          <div className="stack">
            {compareA && compareB?.repeat_of === compareA.id && (
              <div className="row">
                <Button icon="refresh" disabled={repeatBusy} onClick={() => setRepeat(compareA)}>Repeat this test</Button>
                <Button onClick={() => openResult(compareB.id)}>Open new result</Button>
              </div>
            )}
            {compareA && compareB && <CompareView a={compareA} b={compareB} />}
            {markdownContent && (
              <details>
                <summary>Markdown comparison</summary>
                <pre className="markdown">{markdownContent}</pre>
              </details>
            )}
          </div>
        </Drawer>
      )}
    </div>
  );
}

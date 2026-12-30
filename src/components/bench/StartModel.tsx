import { useEffect, useRef, useState } from "react";
import { api, appuxApi, engineOpsApi, ENGINE_NAMES, type EngineKind, type EngineLocalModel, type EngineRun, type EngineStatus, type LoadOptions } from "../../lib/api";
import { errorText } from "../../lib/format";
import { publishDetected } from "../../lib/engineStatus";
import { outcomeLine, refusalAfter, withConsoleHint, type Refusal } from "../../lib/startOutcome";
import { RefusalNote } from "../engines/StartDecisionNote";
import { Button, Card, CardHeader, Icon, Notice, ProgressBar } from "../ui";
import { tokensText } from "./context";
import { benchable, crashedRun, elapsedText, findReady, LOAD_TIMEOUT_MS, POLL_MS, START_KINDS, stillStarting, type ReadyModel } from "./startLogic";
import { rich, t } from "../../lib/i18n";

/** `launchedUrl` and `key`: the server Anvil started for this load and its run (none when the
 * model was already served); `note`: what the start guard said about it. */
type Phase =
  | { kind: "pick" }
  | { kind: "loading"; started: number; launchedUrl: string | null; key: string | null; loadDone: boolean; note: string | null }
  | { kind: "failed"; message: string };

/** Engines whose loads go through the start guard, so a refused one can offer another port. */
const GUARDED: EngineKind[] = ["lmstudio", "llamacpp"];

/** Load a model into an installed engine from the Benchmarks page: pick an engine and a model,
 * see the exact command, then wait (with progress) until the engine reports the model loaded. */
export default function StartModel({
  context,
  reason,
  onEngines,
  onReady,
  onGoEngines,
  onClose,
}: {
  /** Context to load with (the suite's need, rounded up). */
  context: number;
  /** Why the card shows: nothing ready, or the user asked for it. */
  reason: "none-ready" | "asked";
  /** Called with every refreshed engine list while waiting, so the page stays current. */
  onEngines: (engines: EngineStatus[]) => void;
  onReady: (ready: ReadyModel, engines: EngineStatus[]) => void;
  onGoEngines: () => void;
  onClose?: () => void;
}) {
  const [kinds, setKinds] = useState<EngineKind[] | null>(null);
  const [kind, setKind] = useState<EngineKind | "">("");
  const [models, setModels] = useState<EngineLocalModel[] | null>(null);
  const [model, setModel] = useState("");
  const [ctx, setCtx] = useState(String(context));
  const [steps, setSteps] = useState<string[] | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "pick" });
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // "Use port N" or "Replace" after a refusal: the preview shows that command, Load runs it.
  const [choice, setChoice] = useState<LoadOptions>({});
  const [now, setNow] = useState(Date.now());
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => setCtx(String(context)), [context]);

  // Installed engines Anvil can load models into.
  useEffect(() => {
    api.enginesInstalled()
      .then((list) => {
        if (!alive.current) return;
        const k = START_KINDS.filter((x) => list.some((i) => i.installation.kind === x && i.installation.installed));
        setKinds(k);
        setKind((cur) => cur || k[0] || "");
      })
      .catch(() => alive.current && setKinds([]));
  }, []);

  // That engine's models on disk.
  useEffect(() => {
    if (!kind) return;
    setModels(null);
    setModel("");
    engineOpsApi.localModels(kind)
      .then((list) => {
        if (!alive.current) return;
        const chat = list.filter(benchable);
        setModels(chat);
        setModel(chat[0]?.id ?? "");
      })
      .catch((e) => {
        if (!alive.current) return;
        setModels([]);
        setPreviewError(errorText(e));
      });
  }, [kind]);

  const ctxNum = Number(ctx) > 0 ? Math.round(Number(ctx)) : null;

  // A refusal, and the port or Replace chosen after it, were for that engine, model and context.
  useEffect(() => { setRefusal(null); setChoice({}); }, [kind, model, ctxNum]);
  const chose = choice.port != null || !!choice.replace;

  // The exact commands, refreshed when the choice changes. A start the guard refuses says why,
  // with a free port and, for Anvil's own server, Replace.
  useEffect(() => {
    if (!kind || !model) { setSteps(null); return; }
    let cancelled = false;
    setPreviewError(null);
    Promise.resolve()
      .then(() => (chose || kind === "llamacpp" ? appuxApi.loadPreview(kind, model, ctxNum, kind === "llamacpp" ? { ...choice, ownServer: true } : choice) : appuxApi.loadPreview(kind, model, ctxNum)))
      .then((s) => { if (!cancelled) { setSteps(s); setRefusal(null); } })
      .catch(async (e) => {
        const reason = errorText(e);
        const refused = GUARDED.includes(kind) ? await refusalAfter({ engine: kind, model, port: choice.port ?? null, replace: choice.replace, ...(kind === "llamacpp" ? { own_server: true } : {}) }, reason) : null;
        if (cancelled) return;
        setSteps(null);
        if (refused) setRefusal(refused);
        else setPreviewError(reason);
      });
    return () => { cancelled = true; };
  }, [kind, model, ctxNum, choice.port, choice.replace]); // eslint-disable-line react-hooks/exhaustive-deps

  // While loading: tick the clock and poll the engines until the model answers.
  const loading = phase.kind === "loading" ? phase : null;
  useEffect(() => {
    if (!loading || !kind) return;
    let stopped = false;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = async () => {
      if (stopped) return;
      try {
        const engines = await api.enginesDetect();
        if (stopped || !alive.current) return;
        // A server Anvil started for this load says first whether it already exited or is still
        // starting, so another server answering on the port never reads as this load being ready.
        const runs: EngineRun[] = loading.launchedUrl || loading.key ? await api.engineRuns().catch(() => []) : [];
        if (stopped || !alive.current) return;
        publishDetected(engines);
        onEngines(engines);
        const crashed = crashedRun(runs, loading.launchedUrl, loading.key);
        if (crashed) {
          stopped = true;
          setPhase({ kind: "failed", message: withConsoleHint(crashed) });
          return;
        }
        const ready = stillStarting(runs, loading.launchedUrl, loading.key) ? null : findReady(engines, kind, model, loading.launchedUrl);
        if (ready && (loading.loadDone || kind === "llamacpp")) {
          stopped = true;
          setPhase({ kind: "pick" });
          onReady({ ...ready, note: loading.note }, engines);
          return;
        }
      } catch {
        // detection failed once; try again on the next poll
      }
      if (Date.now() - loading.started > LOAD_TIMEOUT_MS && !stopped) {
        stopped = true;
        setPhase({ kind: "failed", message: t("{engine_names} did not report {model} as loaded within {LOAD_TIMEOUT_MS}. Check the engine on the Engines page.", { engine_names: ENGINE_NAMES[kind], model, LOAD_TIMEOUT_MS: elapsedText(LOAD_TIMEOUT_MS) }) });
      }
    };
    void poll();
    const id = setInterval(() => void poll(), POLL_MS);
    return () => { stopped = true; clearInterval(id); clearInterval(tick); };
    // Restart the loop when the load call returns (loadDone, launchedUrl change).
  }, [loading?.started, loading?.loadDone, loading?.launchedUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    if (!kind || !model) return;
    const started = Date.now();
    setNow(started);
    setRefusal(null);
    if (!chose && models?.find((m) => m.id === model)?.loaded) {
      // Already in memory: nothing to run, only find it among the running engines.
      setPhase({ kind: "loading", started, launchedUrl: null, key: null, loadDone: true, note: null });
      return;
    }
    setPhase({ kind: "loading", started, launchedUrl: null, key: null, loadDone: false, note: null });
    try {
      // llama.cpp: a server of its own, not the router, so other loaded models do not change the numbers.
      const own = kind === "llamacpp";
      const out = chose || own ? await engineOpsApi.load(kind, model, ctxNum, own ? { ...choice, ownServer: true } : choice) : await engineOpsApi.load(kind, model, ctxNum);
      if (!alive.current) return;
      // Already served: nothing of Anvil's to follow, only find the model. Otherwise the server
      // and run this load started.
      const note = out.reused || out.note ? outcomeLine(out).text : null;
      const mine = out.reused ? { launchedUrl: null, key: null } : { launchedUrl: out.base_url, key: out.key ?? null };
      setPhase((p) => (p.kind === "loading" && p.started === started ? { ...p, ...mine, loadDone: true, note } : p));
    } catch (e) {
      if (!alive.current) return;
      const reason = errorText(e);
      const refused = GUARDED.includes(kind) ? await refusalAfter({ engine: kind, model, port: choice.port ?? null, replace: choice.replace, ...(kind === "llamacpp" ? { own_server: true } : {}) }, reason) : null;
      if (!alive.current) return;
      setPhase((p) => (p.kind === "loading" && p.started === started ? (refused ? { kind: "pick" } : { kind: "failed", message: reason }) : p));
      if (refused) setRefusal(refused);
    }
  }

  const chosen = models?.find((m) => m.id === model);
  const name = kind ? ENGINE_NAMES[kind] : "";

  return (
    <Card className="start-model" aria-label={t("Start a model")}>
      <CardHeader
        title={t("Start a model")}
        icon={<span className="stat-icon"><Icon name="play" size={15} /></span>}
        actions={
          <>
            <Button size="sm" variant="ghost" icon="engine" onClick={onGoEngines}>{t("Go to Engines")}</Button>
            {onClose && !loading && <Button size="sm" variant="ghost" icon="x" aria-label={t("Close Start a model")} onClick={onClose} />}
          </>
        }
      />
      <p className="small muted" style={{ margin: "0 0 12px" }}>
        {reason === "none-ready" ? t("No running engine has a chat model yet. Load one here and it is selected for the next run. Anvil shows the command before it runs anything.") : t("Load one here and it is selected for the next run. Anvil shows the command before it runs anything.")}
      </p>

      {kinds && kinds.length === 0 && (
        <Notice tone="warn">{t("No engine that Anvil can load models into is installed. Install LM Studio, Ollama or llama.cpp on the Engines page.")}</Notice>
      )}

      {kinds && kinds.length > 0 && !loading && (
        <form className="stack" onSubmit={(e) => e.preventDefault()}>
          <div className="form-3">
            <label>
              {t("Engine")}
              <select value={kind} onChange={(e) => setKind(e.target.value as EngineKind)}>
                {kinds.map((k) => <option key={k} value={k}>{ENGINE_NAMES[k]}</option>)}
              </select>
            </label>
            <label>
              {t("Model")}
              <select value={model} onChange={(e) => setModel(e.target.value)} disabled={!models || models.length === 0}>
                {models === null && <option value="">{t("Reading models...")}</option>}
                {models?.length === 0 && <option value="">{t("No models on disk")}</option>}
                {models?.map((m) => <option key={m.id} value={m.id}>{m.loaded ? t("{name} (loaded)", { name: m.name }) : m.name}</option>)}
              </select>
            </label>
            <label>
              {t("Context (tokens)")}
              <input type="number" min={512} step={1024} value={ctx} onChange={(e) => setCtx(e.target.value)} aria-describedby="start-ctx-hint" />
            </label>
          </div>
          <span id="start-ctx-hint" className="small subtle">
            {kind === "ollama" ? t("{context} covers the selected suite with 10% headroom. Ollama loads with this as num_ctx.", { context: tokensText(context) }) : t("{context} covers the selected suite with 10% headroom.", { context: tokensText(context) })}
          </span>
          {models?.length === 0 && (
            <p className="small muted">
              {kind === "llamacpp" ? t("Download a GGUF file on Discover or Models first.") : t("Pull a model in Engines > {name} > Models first.", { name })}
            </p>
          )}
          {chosen?.loaded && <p className="small muted">{t("{name} is already loaded; Anvil only selects it.", { name: chosen.name })}</p>}
          {!chosen?.loaded && steps && steps.length > 0 && (
            <div className="stack" style={{ gap: 6 }}>
              <span className="small subtle">{t("Anvil will run:")}</span>
              {steps.map((s) => <div key={s} className="cmd" title={t("What Anvil will run")}>{s}</div>)}
            </div>
          )}
          {previewError && <Notice tone="error">{previewError}</Notice>}
          {refusal && <RefusalNote refusal={refusal} onUsePort={(port) => setChoice({ port })} onReplace={() => setChoice({ replace: true })} />}
          {choice.replace && !refusal && <p className="small muted">{t("Anvil stops its own server that is in the way first.")}</p>}
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <Button variant="primary" icon="play" onClick={() => void start()} disabled={!model || (!chosen?.loaded && (!steps || steps.length === 0))}>
              {chosen?.loaded ? t("Use it") : t("Load in {name}", { name })}
            </Button>
          </div>
        </form>
      )}

      {loading && (
        <div className="stack" style={{ gap: 8 }} aria-live="polite">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <span className="small">
              {(loading.loadDone || kind === "llamacpp") ? rich("Waiting for {name} to answer in {name2}", { name: <strong>{chosen?.name ?? model}</strong>, name2: name }) : rich("Loading {name} into {name2}", { name: <strong>{chosen?.name ?? model}</strong>, name2: name })}
            </span>
            <span className="small subtle num">{elapsedText(now - loading.started)}</span>
          </div>
          <ProgressBar label={t("Loading {name}", { name: chosen?.name ?? model })} value={null} />
          {loading.note && <span className="small muted">{loading.note}</span>}
          <span className="small subtle">
            {kind === "llamacpp" ? t("llama-server is starting and reading the file. The engine list refreshes every 2 seconds.") : t("Large models take a minute or more to read from disk. The engine list refreshes every 2 seconds.")}
          </span>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <Button size="sm" variant="ghost" onClick={() => setPhase({ kind: "pick" })}>{t("Stop waiting")}</Button>
          </div>
        </div>
      )}

      {phase.kind === "failed" && (
        <div className="stack" style={{ gap: 8, marginTop: 10 }}>
          <Notice tone="error">{phase.message}</Notice>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <Button size="sm" onClick={() => setPhase({ kind: "pick" })}>{t("Try again")}</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { ENGINE_NAMES, api, type EngineKind, type EngineStatus, type IntegrationEndpoint, type IntegrationTarget, type Thinking } from "../../lib/api";
import { errorText } from "../../lib/format";
import { benchable, sameServer } from "../bench/startLogic";
import { Badge, Button, CardHeader, Icon, Notice } from "../ui";
import "./integrationTools.css";
import { t } from "../../lib/i18n";

const DEFAULT_CONTEXT = 32768;

function preferred(engine: EngineStatus) {
  const chats = engine.models.filter(m => !m.embedding);
  return chats.find(m => benchable(m) && m.loaded) ?? chats.find(benchable) ?? chats[0];
}

interface Answer {
  input: IntegrationEndpoint;
  target?: IntegrationTarget;
  error?: string;
}

/** Only an explicit choice includes a typed credential. Target inspection never sees it. */
export function useIntegrationEndpoint() {
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [detecting, setDetecting] = useState(true);
  const [detectError, setDetectError] = useState("");
  const [index, setIndex] = useState(-1);
  const [baseUrl, setBaseUrl] = useState("");
  const [kind, setKind] = useState<EngineKind>("lmstudio");
  const [model, setModel] = useState("");
  const [context, setContext] = useState(String(DEFAULT_CONTEXT));
  const [thinking, setThinking] = useState<Thinking>("off");
  const [output, setOutput] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [includeKey, setIncludeKey] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const edited = useRef(false);
  const selected = engines[index];
  const observed = selected ?? engines.find(e => e.kind === kind && sameServer(e.base_url, baseUrl));
  const found = observed?.models.find(m => !m.embedding && m.id === model);
  const detected = found?.loaded ? found.context_length : null;

  function clearKey() { setApiKey(""); setIncludeKey(false); }
  function changeTarget() {
    edited.current = true;
    clearKey();
    setAcknowledged(false);
  }
  function chooseModel(id: string, engine = selected) {
    changeTarget();
    setModel(id);
    if (!engine) return;
    const chosen = engine?.models.find(m => m.id === id);
    setContext(String((chosen?.loaded && chosen.context_length) || DEFAULT_CONTEXT));
    setOutput("");
  }
  function pick(list: EngineStatus[], i: number) {
    const engine = list[i];
    setIndex(i);
    changeTarget();
    if (!engine) return;
    setKind(engine.kind);
    setBaseUrl(engine.base_url);
    chooseModel(preferred(engine)?.id ?? "", engine);
  }
  useEffect(() => {
    let live = true;
    api.enginesDetect().then(list => {
      if (!live) return;
      const running = list.filter(e => e.running);
      setEngines(running);
      if (!edited.current && running.length) {
        const loaded = running.findIndex(e => e.models.some(m => benchable(m) && m.loaded));
        pick(running, Math.max(0, loaded));
      }
    }, e => { if (live) setDetectError(errorText(e)); }).finally(() => { if (live) setDetecting(false); });
    return () => { live = false; };
    // Apply initial detection once, without replacing a target typed in the meantime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const input = useMemo<IntegrationEndpoint>(() => ({
    engine: kind, base_url: baseUrl.trim(), model, api_key: null, context: Number(context),
    max_output: output === "" ? null : Number(output), thinking,
  }), [kind, baseUrl, model, context, output, thinking]);

  const complete = !!input.base_url && !!model.trim();
  const numericIssue = !Number.isSafeInteger(input.context) || Number(input.context) < 512
    ? t("Context must be a whole number of at least 512 tokens.")
    : input.max_output != null && (!Number.isSafeInteger(input.max_output) || input.max_output < 1 || input.max_output >= Number(input.context))
      ? t("Choose a whole number of output tokens below the context limit.") : "";
  useEffect(() => {
    if (!complete || numericIssue) return;
    let live = true;
    api.integrationTarget(input).then(target => {
      if (live) setAnswer({ input, target });
    }, e => { if (live) setAnswer({ input, error: errorText(e) }); });
    return () => { live = false; };
  }, [complete, input, numericIssue]);
  const current = answer?.input === input ? answer : null;
  const target = current?.target;
  const cloud = !!target?.cloud_tag || !!found?.remote;
  const risky = !!target && (!target.loopback || cloud);
  const key = includeKey && apiKey.trim() ? apiKey.trim() : null;
  const endpoint = useMemo(() => key ? { ...input, api_key: key } : input, [input, key]);
  const ready = !!target && (!risky || acknowledged);

  return {
    engines, selected, found, index, detecting, detectError, kind, baseUrl, model, context, thinking, apiKey, includeKey,
    detected, output, target, endpoint, ready, complete, issue: numericIssue || current?.error, risky, cloud, acknowledged,
    setContext, setOutput, setThinking, setIncludeKey, setAcknowledged, clearKey,
    changeKey(value: string) { setApiKey(value); setIncludeKey(false); },
    changeEngine(i: number) { pick(engines, i); },
    chooseModel,
    changeAddress(value: string) { changeTarget(); setIndex(-1); setBaseUrl(value); },
    changeKind(value: EngineKind) { changeTarget(); setKind(value); },
    markEdited() { edited.current = true; },
  };
}

type Selection = ReturnType<typeof useIntegrationEndpoint>;

export function EndpointPanel({ selection: x }: { selection: Selection }) {
  const chats = x.selected?.models.filter(m => !m.embedding) ?? [];
  const contextMismatch = x.detected && x.detected !== Number(x.context);
  return <section className="card integration-tools" aria-label={t("Endpoint")} onChangeCapture={x.markEdited}>
    <CardHeader title={t("Engine and model")} level={2} icon={<span className="stat-icon"><Icon name="engine" size={15} /></span>} />
    {x.detectError && <Notice tone="warn">{t("Detection failed. Enter a target manually. {detectError}", { detectError: x.detectError })}</Notice>}
    {!x.detecting && !x.detectError && !x.engines.length && <Notice tone="warn">{t("No engine is running. Start one from Engines or Profiles, or type its address below.")}</Notice>}
    <div className="form">
      {!!x.engines.length && <label>
        {t("Engine")}
        <select aria-label={t("Engine")} value={x.index} onChange={e => x.changeEngine(Number(e.target.value))}>
          {x.engines.map((e, i) => <option key={i} value={i}>{t("{engine_names} at {base_url}", { engine_names: ENGINE_NAMES[e.kind], base_url: e.base_url })}</option>)}
          <option value={-1}>{t("Enter manually")}</option>
        </select>
      </label>}
      {!x.selected && <label>
        {t("Engine kind")}
        <select aria-label={t("Engine kind")} value={x.kind} onChange={e => x.changeKind(e.target.value as EngineKind)}>
          {(Object.keys(ENGINE_NAMES) as EngineKind[]).map(k => <option key={k} value={k}>{ENGINE_NAMES[k]}</option>)}
        </select>
      </label>}
      <label>
        {t("Address")}
        <input aria-label={t("Base URL")} value={x.baseUrl} spellCheck={false} autoComplete="off"
          onChange={e => x.changeAddress(e.target.value)} placeholder="http://127.0.0.1:1234" />
      </label>
      <label>
        {t("Model")}
        {chats.length ? <select aria-label={t("Model")} value={x.model} onChange={e => x.chooseModel(e.target.value)}>
          {chats.map(m => <option key={m.id} value={m.id}>
            {m.id}{!benchable(m) ? ` ${t("(remote)")}` : m.loaded ? ` ${t("(loaded)")}` : ""}
          </option>)}
        </select> : <input aria-label={t("Model")} value={x.model} onChange={e => x.chooseModel(e.target.value)} placeholder={t("model id")} />}
      </label>
      <label>
        {t("Context")}
        <input aria-label={t("Context")} type="number" min={512} value={x.context} onChange={e => x.setContext(e.target.value)} />
      </label>
      <label>
        {t("Maximum output")}
        <input aria-label={t("Maximum output")} type="number" min={1} value={x.output} placeholder={t("Automatic")}
          onChange={e => x.setOutput(e.target.value)} />
      </label>
      <label>
        {t("Thinking")}
        <select aria-label={t("Thinking")} value={x.thinking} onChange={e => x.setThinking(e.target.value as Thinking)}>
          <option value="off">{t("off")}</option><option value="on">{t("on")}</option><option value="default">{t("default")}</option>
        </select>
      </label>
      <label>
        {t("API key")}
        <input aria-label={t("API key")} type="password" value={x.apiKey} onChange={e => x.changeKey(e.target.value)}
          placeholder={t("Optional")} autoComplete="off" spellCheck={false} />
      </label>
    </div>
    {x.apiKey.trim() && <div className="integration-warning">
      <label className="row">
        <input type="checkbox" checked={x.includeKey} onChange={e => x.setIncludeKey(e.target.checked)} />
        {t("Include my key in plain text in generated settings")}
      </label>
      <p className="small">{t("Copies, scripts and saved files can expose this key. Editing the address, engine or model clears it.")}</p>
      <Button size="sm" onClick={x.clearKey}>{t("Clear key")}</Button>
    </div>}
    {x.issue && <Notice tone="error">{x.issue}</Notice>}
    {x.complete && !x.issue && !x.target && <p role="status" className="small muted">{t("Checking settings locally…")}</p>}
    {x.target && <>
      <div className="row small integration-budget" aria-label={t("Token budget")}>
        <Badge tone={x.risky ? "warn" : "ok"}>{x.target.loopback ? t("Loopback") : t("Network address")}</Badge>
        <span>{x.found ? x.found.remote || x.cloud ? t("Hosted model") : x.found.loaded ? t("Loaded model") : t("Model not loaded") : t("Model not verified")}</span>
        <span>{t("{max_input} input + {max_output} output tokens", { max_input: x.target.max_input, max_output: x.target.max_output })}</span>
        {x.output && <Button size="sm" onClick={() => x.setOutput("")}>{t("Use automatic output")}</Button>}
      </div>
      <p className="small muted">{t("This is a configuration preview. Tools may cap the reply or leave thinking to the server.")}</p>
      <details>
        <summary>{t("Client addresses")}</summary>
        <dl className="integration-targets small">
          <dt>{t("OpenAI base")}</dt><dd>{x.target.openai}</dd>
          <dt>{t("Anthropic base")}</dt><dd>{x.target.anthropic}</dd>
          <dt>{t("Docker base")}</dt><dd>{x.target.docker}</dd>
        </dl>
        <p className="small muted">{t("Addresses are derived locally. Client support and reachability have not been tested.")}</p>
      </details>
      {!!contextMismatch && <Notice tone="warn">
        {t("This model reports a context of {detected} tokens per request. A larger value can cause the client to compact too late.", { detected: x.detected ?? "" })}{" "}
        <Button size="sm" onClick={() => { x.setContext(String(x.detected)); x.setOutput(""); }}>{t("Use loaded context")}</Button>
      </Notice>}
      {x.risky && <div className="integration-warning">
        {!x.target.loopback && <p>{x.target.https ? t("This address is outside loopback. Check the destination before sharing data.") : t("This address is outside loopback. HTTP sends prompts and keys without encryption.")}</p>}
        {x.cloud && <p>{t("The model can forward requests to a hosted provider, even through a local address.")}</p>}
        <label className="row">
          <input type="checkbox" checked={x.acknowledged} onChange={e => x.setAcknowledged(e.target.checked)} />
          {t("I reviewed where this client may send data")}
        </label>
      </div>}
    </>}
  </section>;
}

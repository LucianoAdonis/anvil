// A short, isolated tool run. Server and endpoint discovery are explicit and
// a settings change invalidates the list of reviewed commands.
import { useState } from "react";
import { api, ENGINE_NAMES, toolsApi, type EngineStatus, type ToolLaunchPreview, type ToolSupport } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Icon, Modal, Notice, TextArea, Toggle } from "../ui";
import { RISK_TEXT } from "./ServerSetup";
import { ToolCalls } from "./ToolCalls";
import { useToolRun } from "./useToolRun";
import type { AccessRow } from "./access";
import { t } from "../../lib/i18n";

function destination(engine: EngineStatus | null, model: string) {
  if (!engine) return null;
  try {
    const url = new URL(engine.base_url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    const local = ["localhost", "[::1]"].includes(url.hostname) || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
    const cloud = engine.models.some(m => m.id === model && m.remote) || /[:-]cloud$/i.test(model.trim());
    return { host: url.host, remote: !local || cloud };
  } catch { return null; }
}

interface Review {
  revision: string;
  previews: ToolLaunchPreview[];
}

export function TryTools({ rows, revision, busy }: { rows: AccessRow[]; revision: string; busy: boolean }) {
  const [engines, setEngines] = useState<EngineStatus[] | null>(null);
  const [engineUrl, setEngineUrl] = useState("");
  const [model, setModel] = useState("");
  const [selection, setSelection] = useState({ revision, ids: [] as string[] });
  const [prompt, setPrompt] = useState("What time is it in Tokyo right now?");
  const [steps, setSteps] = useState(4);
  const [manual, setManual] = useState(true);
  const [consent, setConsent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [last, setLast] = useState("");
  const [answer, setAnswer] = useState<ToolSupport | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const run = useToolRun();

  const enabled = rows.filter(r => r.ready);
  const readers = enabled.filter(r => r.entry && r.network === "local" && r.risk === "read"
    && !r.setting.extra_args.length && !r.setting.auto_approve.length && !Object.keys(r.setting.env).length);
  const selected = enabled.filter(r => selection.revision === revision && selection.ids.includes(r.id));
  const ids = selected.map(s => s.id);
  const engine = engines?.find(e => e.base_url === engineUrl) ?? null;
  const loaded = engine?.models.filter(m => m.loaded && !m.embedding) ?? [];
  const target = destination(engine, model);
  const force = !!target?.remote || manual;
  const locked = pending || busy || run.running;
  const valid = target && loaded.some(m => m.id === model) && prompt.trim() && ids.length > 0 && revision;
  const preview = review?.revision === revision && review.previews.length === selected.length
    && review.previews.every((p,i) => p.id === selected[i].id && p.network === selected[i].network) ? review : null;

  function choose(value: string) {
    setEngineUrl(value);
    setAnswer(null);
    setError("");
    setModel("");
  }

  async function detect() {
    setPending(true);
    setEngines(null);
    choose("");
    try {
      const list = (await api.enginesDetect()).filter(e => e.running && destination(e, ""));
      setEngines(list);
      if (list.length === 1) choose(list[0].base_url);
    } catch { setError(t("Could not check the configured engines. Review them on the Engines page.")); }
    finally { setPending(false); }
  }

  async function support() {
    if (!engine || !model) return;
    setPending(true);
    setError("");
    setAnswer(null);
    try { setAnswer(await toolsApi.modelSupport(engine.base_url, engine.kind, model)); }
    catch { setError(t("Tool support is unknown. The engine did not confirm it.")); }
    finally { setPending(false); }
  }

  async function inspect() {
    if (!valid || locked) return;
    setPending(true);
    setReview(null);
    setConsent(false);
    setError("");
    try {
      const previews = await Promise.all(ids.map(id => toolsApi.launchPreview(id)));
      if (previews.some((p,i) => p.id !== ids[i] || !p.line || p.revision !== revision || p.network !== selected[i].network)) {
        throw new Error(t("Server settings changed. Reload settings and review again."));
      }
      setReview({ revision, previews });
    } catch (e) { setError(errorText(e)); }
    finally { setPending(false); }
  }

  function start() {
    if (locked || !target || !valid || !preview || (target.remote && !consent)) return;
    setReview(null);
    setLast(`${model} · ${target.host} · ${ids.join(", ")} · ${t("up to {steps} steps", { steps })} · ${force ? t("ask every time") : t("saved approvals")}`);
    void run.start({
      base_url: engineUrl, model, remote_model: target.remote, confirm_all: force, tools_revision: revision,
      messages: [{ role: "user", content: prompt }], servers: ids, thinking: "off", max_tokens: 2048,
      temperature: null, max_steps: steps, context_tokens: loaded.find(m => m.id === model)?.context_length ?? null,
    });
  }

  return <div className="stack tool-review">
    <fieldset className="stack" disabled={locked}>
      <div className="row">
        <Button onClick={detect} disabled={locked} icon="refresh">{t("Check running engines")}</Button>
        <span className="small muted">{t("Checks your configured endpoints. Only loaded chat models are listed.")}</span>
      </div>
      {engines && !engines.length && <Notice>{t("No usable engines found. Review the addresses in Engines.")}</Notice>}
      {!!engines?.length && <div className="row">
        <label>
          {t("Engine")}
          <select aria-label={t("Tryout engine")} value={engineUrl} onChange={e => choose(e.target.value)}>
            <option value="">{t("Choose an engine")}</option>
            {engines.map(e => <option key={e.base_url} value={e.base_url}>{ENGINE_NAMES[e.kind]} · {destination(e,"")?.host}</option>)}
          </select>
        </label>
        <label>
          {t("Model")}
          <select aria-label={t("Tryout model")} value={model} onChange={e => { setModel(e.target.value); setAnswer(null); setError(""); }}>
            <option value="">{t("Choose a loaded model")}</option>
            {loaded.map(m => <option key={m.id} value={m.id}>{destination(engine, m.id)?.remote ? t("{id} (off device)", { id: m.id }) : m.id}</option>)}
          </select>
        </label>
        <Button size="sm" disabled={!model || locked} onClick={support}>{t("Check tool support")}</Button>
      </div>}
      {engine && !loaded.length && <Notice>{t("No loaded chat models here.")}</Notice>}
      {answer && <Notice tone={answer.supported === true ? "info" : "warn"}>{answer.note}</Notice>}
      {target?.remote && model && <Notice tone="warn">{t("This model can receive your prompt and tool results off this PC. Every MCP call will ask first.")}</Notice>}
      <div className="row">
        <strong>{t("Servers for this run")}</strong>
        <Button size="sm" disabled={locked || !readers.length}
          onClick={() => setSelection({ revision, ids: readers.map(r => r.id) })}>
          {t("Select local readers")}
        </Button>
        <Button size="sm" variant="ghost" disabled={locked || !ids.length} onClick={() => setSelection({ revision, ids: [] })}>{t("Clear selection")}</Button>
      </div>
      <div className="chat-tools-pick" role="group" aria-label={t("Servers for the tryout")}>
        {!enabled.length && <span className="small muted">{t("Enable a server and resolve any setup problems first.")}</span>}
        {enabled.map(r => <label key={r.id}>
          <input type="checkbox" checked={ids.includes(r.id)} onChange={e => setSelection({ revision, ids: e.target.checked ? [...ids, r.id] : ids.filter(id => id !== r.id) })} />
          {r.name} · {t(r.network)} · {t(RISK_TEXT[r.risk])}
        </label>)}
      </div>
      {selection.ids.length > 0 && selection.revision !== revision && <Notice>{t("Server settings changed. Select servers again before running.")}</Notice>}
      <div className="row">
        <label>
          {t("Maximum steps")}
          <select value={steps} onChange={e => setSteps(Number(e.target.value))}>
            {[1, 2, 4, 8, 12, 16].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <Toggle label={t("Ask before every MCP call")} checked={force} disabled={!!target?.remote || locked} onChange={e => setManual(e.target.checked)} />
      </div>
      <TextArea label={t("Prompt")} rows={2} value={prompt} onChange={e => setPrompt(e.target.value)} />
    </fieldset>
    {error && <Notice tone="error">{error}</Notice>}
    <div className="row">
      {run.running ? <Button icon="stop" onClick={run.stop}>{t("Stop")}</Button> :
        <Button variant="primary" disabled={!valid || locked} onClick={inspect}>{t("Review tryout")}</Button>}
      {pending && <span role="status">{t("Checking…")}</span>}
      {run.status && <span className="tools-status" role="status"><Icon name="refresh" size={12} className="spin" /> {run.status}</span>}
    </div>
    {preview && target && <Modal title={t("Review tryout")} width={680} onClose={() => setReview(null)} footer={<>
      <Button onClick={() => setReview(null)}>{t("Cancel")}</Button>
      <Button variant="primary" icon="play" disabled={locked || !valid || (target.remote && !consent)} onClick={start}>{t("Run with tools")}</Button>
    </>}>
      <div className="stack tool-review">
        <strong>{model}{" · "}{target.host}{" · "}{t("{steps} step limit", { steps })}{" · "}{t("thinking off")}</strong>
        <p>{prompt}</p>
        <Notice tone="warn">{force ? t("Starting servers runs their code and can download dependencies. Tool approvals apply after startup. Every MCP call will ask first.") : t("Starting servers runs their code and can download dependencies. Tool approvals apply after startup. Local reads and saved exceptions may run automatically.")}</Notice>
        {preview.previews.map((p,i) => <div key={p.id} className="stack">
          <strong>{p.id} · {t(p.network)} · {t(RISK_TEXT[selected[i].risk])}</strong>
          <pre className="console">{p.line}</pre>
          {!!p.env.length && <p className="small">{t("Environment names")}{" · "}{p.env.join(", ")}</p>}
          {!force && !!p.exceptions.length && <p className="small warn-text">{t("Can skip approval")}{" · "}{p.exceptions.join(", ")}</p>}
        </div>)}
        {target.remote && <label><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{" "}{t("Send this prompt and approved results off this PC")}</label>}
      </div>
    </Modal>}
    {last && <p className="small muted">{run.running ? t("Running") : t("Last tryout")}{" · "}{last}</p>}
    <ToolCalls events={run.events} onDecide={run.running ? run.decide : undefined} live={run.running} />
    {run.error && <Notice tone="error">{errorText(run.error)}</Notice>}
    {run.done?.outcome && <div className="card" aria-label={t("Answer")}>
      <p style={{ whiteSpace: "pre-wrap" }}>{run.done.outcome.answer}</p>
      <p className="small muted">{run.done.outcome.steps === 1 ? t("{steps} step", { steps: run.done.outcome.steps }) : t("{steps} steps", { steps: run.done.outcome.steps })}{" · "}{run.done.outcome.reason === "max_steps" ? t("stopped at the step limit") : run.done.outcome.reason}</p>
    </div>}
  </div>;
}

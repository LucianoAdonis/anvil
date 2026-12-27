// Try the tool loop on the Tools page: a running engine and model, the enabled servers, one
// prompt. Shows every tool call with Allow / Deny and the final answer.
import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, toolsApi, type EngineStatus, type ToolSupport } from "../../lib/api";
import { Button, Icon, Notice, TextArea } from "../ui";
import { ToolCalls } from "./ToolCalls";
import { useToolRun } from "./useToolRun";

export function TryTools({ enabled }: { enabled: string[] }) {
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [engineUrl, setEngineUrl] = useState("");
  const [model, setModel] = useState("");
  const [servers, setServers] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("What time is it in Tokyo right now?");
  const [support, setSupport] = useState<ToolSupport | null>(null);
  const run = useToolRun();

  useEffect(() => {
    api.enginesDetect().then((list) => {
      const running = list.filter((e) => e.running);
      setEngines(running);
      const first = running[0];
      if (first) {
        setEngineUrl(first.base_url);
        setModel(first.models.find((m) => m.loaded && !m.embedding)?.id ?? "");
      }
    }).catch(() => {});
  }, []);

  useEffect(() => setServers(enabled), [enabled]);

  const engine = engines.find((e) => e.base_url === engineUrl) ?? null;
  useEffect(() => {
    setSupport(null);
    if (!engine || !model) return;
    let live = true;
    toolsApi.modelSupport(engine.base_url, engine.kind, model).then((s) => { if (live) setSupport(s); }).catch(() => {});
    return () => { live = false; };
  }, [engine, model]);

  const answer = run.done?.outcome?.answer ?? "";
  return (
    <div className="stack">
      <div className="row" style={{ gap: 8 }}>
        <label className="compact-select">
          <span>Engine</span>
          <select aria-label="Tryout engine" value={engineUrl} onChange={(e) => { setEngineUrl(e.target.value); setModel(""); }} disabled={engines.length === 0}>
            {engines.map((e) => <option key={e.base_url} value={e.base_url}>{ENGINE_NAMES[e.kind]}</option>)}
          </select>
        </label>
        <label className="compact-select">
          <span>Model</span>
          <select aria-label="Tryout model" value={model} onChange={(e) => setModel(e.target.value)}>
            {(engine?.models ?? []).filter((m) => !m.embedding).map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
          </select>
        </label>
      </div>
      {engines.length === 0 && <Notice tone="info">Start an engine with a model loaded to try tools here.</Notice>}
      {support && support.supported !== true && <Notice tone="warn">{support.note}</Notice>}
      <div className="chat-tools-pick" role="group" aria-label="Servers for the tryout">
        {enabled.length === 0 && <span className="small muted">Enable a server above first.</span>}
        {enabled.map((id) => (
          <label key={id}>
            <input type="checkbox" checked={servers.includes(id)} onChange={(e) => setServers((prev) => (e.target.checked ? [...prev, id] : prev.filter((x) => x !== id)))} />
            {id}
          </label>
        ))}
      </div>
      <TextArea label="Prompt" rows={2} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      <div className="row">
        {run.running ? (
          <Button icon="stop" onClick={run.stop}>Stop</Button>
        ) : (
          <Button
            variant="primary"
            icon="play"
            disabled={!engine || !model || !prompt.trim() || servers.length === 0}
            onClick={() => void run.start({ base_url: engineUrl, model, remote_model: engine?.models.some((m) => m.id === model && m.remote) ?? false, messages: [{ role: "user", content: prompt }], servers, thinking: "off", max_tokens: 2048, temperature: null, max_steps: 8 })}
          >
            Run with tools
          </Button>
        )}
        {run.status && <span className="tools-status" role="status"><Icon name="refresh" size={12} className="spin" /> {run.status}</span>}
      </div>
      <ToolCalls events={run.events} onDecide={run.running ? run.decide : undefined} live={run.running} />
      {run.error && <Notice tone="error">{run.error}</Notice>}
      {answer && (
        <div className="card" aria-label="Answer">
          <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{answer}</p>
          {run.done?.outcome && <p className="small muted" style={{ marginBottom: 0 }}>{run.done.outcome.steps} step{run.done.outcome.steps === 1 ? "" : "s"}{run.done.outcome.reason === "max_steps" ? ", stopped at the step limit" : ""}.</p>}
        </div>
      )}
    </div>
  );
}

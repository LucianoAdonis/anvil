import { useEffect, useMemo, useState } from "react";
import {
  api,
  ENGINE_NAMES,
  type EngineKind,
  type EngineStatus,
  type GeneratedFile,
  type Integration,
  type IntegrationEndpoint,
  type PresetsView,
  type StrataPreset,
  type Thinking,
  type ToolId,
  type ToolInfo,
  type WriteOutcome,
} from "../lib/api";
import { errorText } from "../lib/format";

const DEFAULT_CONTEXT = 32768;

/** Snippets meant for a terminal, not a file on disk. */
function isSaveable(f: GeneratedFile): boolean {
  return !["bash", "powershell"].includes(f.language) && /[./\\]/.test(f.path_hint) && !f.path_hint.includes(" ");
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      onClick={async () => {
        setDone(await copyText(text));
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

function FileBlock({
  file,
  index,
  onSave,
}: {
  file: GeneratedFile;
  index: number;
  onSave: ((index: number, path: string) => Promise<WriteOutcome>) | null;
}) {
  const [saving, setSaving] = useState(false);
  const [path, setPath] = useState(file.path_hint);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!onSave) return;
    setError(null);
    setResult(null);
    try {
      const r = await onSave(index, path);
      if (r.unchanged) setResult(`${r.path} already holds this; nothing written.`);
      else
        setResult(
          `Saved ${r.path}${r.merged ? " (merged into the existing file)" : ""}${r.backup ? `. Previous file kept at ${r.backup}` : ""}.`,
        );
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <div className="card" aria-label={`File ${file.path_hint}`}>
      <div className="toolbar">
        <code className="mono">{file.path_hint}</code>
        <span className="pill neutral">{file.language}</span>
        {file.merge && <span className="pill neutral">merges</span>}
        <CopyButton text={file.content} />
        {onSave && isSaveable(file) && (
          <button onClick={() => setSaving((s) => !s)}>Save to file</button>
        )}
      </div>
      <pre className="log" style={{ whiteSpace: "pre-wrap", overflowX: "auto" }}>{file.content}</pre>
      {saving && (
        <div className="toolbar">
          <label>
            Save to{" "}
            <input aria-label="Save path" value={path} onChange={(e) => setPath(e.target.value)} size={48} />
          </label>
          <button className="primary" onClick={save} disabled={!path.trim()}>
            Save
          </button>
          <span className="muted">
            {file.merge
              ? "JSON is merged into an existing file; the old file is backed up first."
              : "An existing file is backed up first, then replaced."}
          </span>
        </div>
      )}
      {result && <div className="notice">{result}</div>}
      {error && <div className="notice error">{error}</div>}
    </div>
  );
}

function IntegrationView({
  integration,
  onSave,
}: {
  integration: Integration;
  onSave: ((index: number, path: string) => Promise<WriteOutcome>) | null;
}) {
  const envText = integration.env.map((e) => `${e.name}=${e.value}`).join("\n");
  return (
    <section aria-label={integration.title}>
      <h2>{integration.title}</h2>
      {integration.env.length > 0 && (
        <div className="card">
          <div className="toolbar">
            <h3 style={{ margin: 0 }}>Environment</h3>
            <CopyButton text={envText} label="Copy all" />
          </div>
          <table>
            <tbody>
              {integration.env.map((e) => (
                <tr key={e.name}>
                  <td className="mono">{e.name}</td>
                  <td className="mono">{e.value}</td>
                  <td>
                    <CopyButton text={e.value} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {integration.files.map((f, i) => (
        <FileBlock key={`${integration.title}-${i}`} file={f} index={i} onSave={onSave} />
      ))}
      {integration.run && (
        <p>
          Try it: <code className="mono">{integration.run}</code>
        </p>
      )}
      {integration.notes.length > 0 && (
        <div className="card">
          <h3>Notes and caveats</h3>
          <ul>
            {integration.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function TolerantTemplate() {
  const [path, setPath] = useState("");
  const [template, setTemplate] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="card" aria-label="Tolerant template">
      <h3>Tolerant template</h3>
      <p className="muted">
        Qwen chat templates stop Claude Code with "System message must be at the beginning". Anvil can make a copy of a
        model's template that merges every system message into the first one. Paste it into the model's Prompt Template
        setting in LM Studio, or pass it to llama-server with --chat-template-file.
      </p>
      <div className="toolbar">
        <input aria-label="GGUF path" placeholder="C:/models/Qwen3.6.gguf" value={path} onChange={(e) => setPath(e.target.value)} size={48} />
        <button
          disabled={!path.trim()}
          onClick={async () => {
            setError(null);
            setTemplate(null);
            try {
              setTemplate(await api.integrationTolerantTemplate(path.trim()));
            } catch (e) {
              setError(errorText(e));
            }
          }}
        >
          Make tolerant template
        </button>
      </div>
      {error && <div className="notice error">{error}</div>}
      {template && (
        <>
          <CopyButton text={template} />
          <pre className="log" style={{ whiteSpace: "pre-wrap", maxHeight: 300, overflow: "auto" }}>{template}</pre>
        </>
      )}
    </div>
  );
}

function Presets({ engine, model }: { engine: EngineKind | null; model: string }) {
  const [view, setView] = useState<PresetsView | null>(null);
  const [filter, setFilter] = useState<EngineKind | "all">("all");
  const [modelFor, setModelFor] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [strata, setStrata] = useState<StrataPreset[] | null>(null);

  useEffect(() => {
    api.presetsList().then(setView).catch((e) => setError(errorText(e)));
  }, []);

  useEffect(() => {
    if (engine) setFilter(engine);
  }, [engine]);

  const shown = (view?.presets ?? []).filter((p) => filter === "all" || p.engine === filter);
  const engines = Array.from(new Set((view?.presets ?? []).map((p) => p.engine)));

  async function apply(id: string, presetEngine: EngineKind) {
    setMessage(null);
    setError(null);
    const m = (modelFor[id] ?? (presetEngine === engine ? model : "")).trim();
    try {
      const p = await api.presetApply(id, m, null);
      setMessage(`Created profile ${p.name} for ${p.model}. Start it from Profiles.`);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <section aria-label="Presets">
      <h2>Presets</h2>
      <p className="muted">
        Recommended profiles from measurements on the reference PC. Every preset starts with thinking off.
      </p>
      <div className="toolbar">
        <label>
          Engine{" "}
          <select aria-label="Preset engine" value={filter} onChange={(e) => setFilter(e.target.value as EngineKind | "all")}>
            <option value="all">All</option>
            {engines.map((k) => (
              <option key={k} value={k}>
                {ENGINE_NAMES[k]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {message && <div className="notice">{message}</div>}
      {error && <div className="notice error">{error}</div>}
      <div className="cards">
        {shown.map((p) => (
          <article key={p.id} className="card" aria-label={p.title}>
            <h3>{p.title}</h3>
            <p>{p.summary}</p>
            <div className="row">
              <span className="pill neutral">{p.context.toLocaleString("en-US")} ctx</span>
              <span className="pill neutral">{p.parallel} {p.parallel === 1 ? "slot" : "slots"}</span>
              <span className="pill ok">thinking {p.thinking}</span>
              {p.kv_cache && <span className="pill neutral">KV {p.kv_cache}</span>}
            </div>
            <details>
              <summary>Why</summary>
              <ul>
                {p.why.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </details>
            <div className="row">
              <input
                aria-label={`Model for ${p.id}`}
                placeholder="model id"
                value={modelFor[p.id] ?? (p.engine === engine ? model : "")}
                onChange={(e) => setModelFor({ ...modelFor, [p.id]: e.target.value })}
              />
              <button className="primary" onClick={() => apply(p.id, p.engine)}>
                Create profile
              </button>
            </div>
          </article>
        ))}
      </div>

      {(view?.guides ?? []).length > 0 && (
        <div className="cards" style={{ marginTop: 14 }}>
          {view!.guides.map((g) => (
            <article key={g.id} className="card" aria-label={g.title}>
              <h3>{g.title}</h3>
              <ol>
                {g.steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
              {g.id === "strata" && (
                <>
                  <button
                    onClick={() =>
                      api
                        .strataPresets()
                        .then(setStrata)
                        .catch((e) => setError(errorText(e)))
                    }
                  >
                    List Strata presets
                  </button>
                  {strata && (
                    <table>
                      <thead>
                        <tr>
                          <th>Preset</th>
                          <th>Model</th>
                          <th>Context</th>
                          <th>Use</th>
                          <th>Writing tok/s</th>
                        </tr>
                      </thead>
                      <tbody>
                        {strata.map((s) => (
                          <tr key={s.name}>
                            <td className="mono">
                              {s.name} {s.active && <span className="pill ok">active</span>}
                            </td>
                            <td>{s.model ?? "none"}</td>
                            <td>{s.context ?? "none"}</td>
                            <td>{s.use_case ?? "none"}</td>
                            <td>{s.decode_tok_s ?? "none"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export default function Integrations() {
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [engineIndex, setEngineIndex] = useState(0);
  const [baseUrl, setBaseUrl] = useState("");
  const [engineKind, setEngineKind] = useState<EngineKind>("lmstudio");
  const [model, setModel] = useState("");
  const [context, setContext] = useState(DEFAULT_CONTEXT);
  const [thinking, setThinking] = useState<Thinking>("off");
  const [apiKey, setApiKey] = useState("");
  const [tool, setTool] = useState<ToolId | null>(null);
  const [integration, setIntegration] = useState<Integration | null>(null);
  const [strata, setStrata] = useState<Integration | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.integrationsList().then(setTools).catch((e) => setError(errorText(e)));
    api
      .enginesDetect()
      .then((list) => {
        const running = list.filter((e) => e.running);
        setEngines(running);
        if (running.length > 0) pickEngine(running, 0);
      })
      .catch((e) => setError(errorText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pickEngine(list: EngineStatus[], i: number) {
    const e = list[i];
    if (!e) return;
    setEngineIndex(i);
    setEngineKind(e.kind);
    setBaseUrl(e.base_url);
    const chat = e.models.filter((m) => !m.embedding);
    const m = chat.find((x) => x.loaded) ?? chat[0];
    pickModel(m?.id ?? "", e);
  }

  function pickModel(id: string, e: EngineStatus | undefined = engines[engineIndex]) {
    setModel(id);
    const found = e?.models.find((m) => m.id === id);
    if (found?.loaded && found.context_length) setContext(found.context_length);
    else setContext(DEFAULT_CONTEXT);
  }

  const endpoint: IntegrationEndpoint = useMemo(
    () => ({
      engine: engineKind,
      base_url: baseUrl,
      model,
      api_key: apiKey.trim() ? apiKey.trim() : null,
      context: context > 0 ? context : null,
      max_output: null,
      thinking,
    }),
    [engineKind, baseUrl, model, apiKey, context, thinking],
  );

  const ready = baseUrl.trim() !== "" && model.trim() !== "";

  useEffect(() => {
    setStrata(null);
    if (!tool || !ready) {
      setIntegration(null);
      return;
    }
    let live = true;
    api
      .integrationRender(tool, endpoint)
      .then((r) => live && setIntegration(r))
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [tool, endpoint, ready]);

  const current = engines[engineIndex];
  const chatModels = current ? current.models.filter((m) => !m.embedding) : [];
  const info = tools.find((t) => t.id === tool);

  return (
    <div>
      <h1 className="big">Integrations</h1>
      <p className="lead">Point Claude Code, editors and scripts at a local model. Copy the settings or save them to a file you choose.</p>
      {error && <div className="notice error">{error}</div>}

      <section className="card" aria-label="Endpoint">
        <h3>Engine and model</h3>
        {engines.length === 0 && <p className="muted">No engine is running. Start one from Engines or Profiles, or type its address below.</p>}
        <div className="toolbar">
          {engines.length > 0 && (
            <label>
              Engine{" "}
              <select aria-label="Engine" value={engineIndex} onChange={(e) => pickEngine(engines, Number(e.target.value))}>
                {engines.map((e, i) => (
                  <option key={`${e.kind}-${e.base_url}`} value={i}>
                    {ENGINE_NAMES[e.kind]} at {e.base_url}
                  </option>
                ))}
              </select>
            </label>
          )}
          {engines.length === 0 && (
            <label>
              Engine{" "}
              <select aria-label="Engine kind" value={engineKind} onChange={(e) => setEngineKind(e.target.value as EngineKind)}>
                {(Object.keys(ENGINE_NAMES) as EngineKind[]).map((k) => (
                  <option key={k} value={k}>
                    {ENGINE_NAMES[k]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Address <input aria-label="Base URL" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://127.0.0.1:1234" />
          </label>
          {chatModels.length > 0 ? (
            <label>
              Model{" "}
              <select aria-label="Model" value={model} onChange={(e) => pickModel(e.target.value)}>
                {chatModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                    {m.loaded ? " (loaded)" : ""}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              Model <input aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)} placeholder="model id" />
            </label>
          )}
          <label>
            Context{" "}
            <input aria-label="Context" type="number" min={512} value={context} onChange={(e) => setContext(Number(e.target.value))} />
          </label>
          <label>
            Thinking{" "}
            <select aria-label="Thinking" value={thinking} onChange={(e) => setThinking(e.target.value as Thinking)}>
              <option value="off">off</option>
              <option value="on">on</option>
              <option value="default">default</option>
            </select>
          </label>
          <label>
            API key <input aria-label="API key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="not needed locally" />
          </label>
        </div>
        <p className="muted">Context should match what the model is loaded with; tools use it to decide when to compact.</p>
      </section>

      <h2>Tools</h2>
      <div className="cards" role="group" aria-label="Tools">
        {tools.map((t) => (
          <button
            key={t.id}
            className="card"
            aria-pressed={tool === t.id}
            aria-label={t.name}
            onClick={() => setTool(t.id)}
            style={{ textAlign: "left", cursor: "pointer" }}
          >
            <div className="row">
              <span
                aria-hidden="true"
                style={{ background: t.color, color: "#fff", borderRadius: 8, width: 34, height: 34, display: "inline-grid", placeItems: "center", fontWeight: 700 }}
              >
                {t.monogram}
              </span>
              <strong>{t.name}</strong>
              <span className="pill neutral">{t.protocol === "anthropic" ? "Anthropic API" : "OpenAI API"}</span>
            </div>
            <p className="muted">{t.tagline}</p>
          </button>
        ))}
      </div>

      {tool && !ready && <p className="muted">Pick an engine address and a model to see the settings.</p>}

      {integration && (
        <IntegrationView
          integration={integration}
          onSave={(i, path) => api.integrationWrite(integration.tool, endpoint, path, i)}
        />
      )}

      {integration && info && info.docs.length > 0 && (
        <p className="muted">
          Format checked against:{" "}
          {info.docs.map((d, i) => (
            <span key={d}>
              {i > 0 && ", "}
              <a href={d} target="_blank" rel="noreferrer">
                {d}
              </a>
            </span>
          ))}
        </p>
      )}

      {integration && info?.strata_harness && (
        <div className="toolbar">
          <button
            onClick={() =>
              api
                .integrationStrata(info.id, endpoint)
                .then(setStrata)
                .catch((e) => setError(errorText(e)))
            }
          >
            Show Strata's tested setup
          </button>
          <span className="muted">Runs strata connect {info.strata_harness} (read-only).</span>
        </div>
      )}
      {strata && <IntegrationView integration={strata} onSave={null} />}

      {tool === "claude-code" && <TolerantTemplate />}

      <Presets engine={engines.length > 0 ? engineKind : null} model={model} />
    </div>
  );
}

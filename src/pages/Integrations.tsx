import { tokensText } from "../components/bench/context";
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
import { isMcpClient, McpClientConfig } from "../components/tools/McpClientConfig";
import { Badge, Button, Card, CardHeader, Chip, Icon, Modal, Notice, PageHeader, Section, Skeleton, TableWrap } from "../components/ui";
import { engineProfilesIntent, useGoTo } from "../lib/nav";
import { ForNewcomers, useExperience } from "../lib/experience";
import IntegrationIcon from "../components/IntegrationIcon";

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
    <Button
      size="sm"
      variant="ghost"
      icon={done ? "check" : "copy"}
      onClick={async () => {
        setDone(await copyText(text));
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied" : label}
    </Button>
  );
}

export function FileBlock({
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
    <div className="card code-file" aria-label={`File ${file.path_hint}`}>
      <div className="code-head">
        <Icon name="file" size={15} />
        <code className="mono">{file.path_hint}</code>
        <Chip>{file.language}</Chip>
        {file.merge && <Badge>merges</Badge>}
        <span className="spacer" />
        <CopyButton text={file.content} />
        {onSave && isSaveable(file) && (
          <Button size="sm" icon="download" aria-expanded={saving} onClick={() => setSaving((s) => !s)}>Save to file</Button>
        )}
      </div>
      <pre className="console">{file.content}</pre>
      {saving && (
        <div className="code-save">
          <input aria-label="Save path" value={path} onChange={(e) => setPath(e.target.value)} />
          <Button variant="primary" size="sm" onClick={save} disabled={!path.trim()}>
            Save
          </Button>
          <span className="small muted" style={{ flexBasis: "100%" }}>
            {file.merge
              ? "JSON is merged into an existing file; the old file is backed up first."
              : "An existing file is backed up first, then replaced."}
          </span>
        </div>
      )}
      {result && <Notice tone="success">{result}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

function IntegrationView({
  integration,
  onSave,
  showTitle = true,
}: {
  integration: Integration;
  onSave: ((index: number, path: string) => Promise<WriteOutcome>) | null;
  showTitle?: boolean;
}) {
  const envText = integration.env.map((e) => `${e.name}=${e.value}`).join("\n");
  return (
    <section aria-label={integration.title} className={showTitle ? "section stack" : "stack"}>
      {showTitle && (
        <div className="section-head" style={{ marginBottom: 0 }}>
          <h2>{integration.title}</h2>
        </div>
      )}
      {integration.env.length > 0 && (
        <Card flush>
          <div className="code-head" style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", borderBottom: "1px solid var(--line)" }}>
            <h3 className="card-title-sm" style={{ margin: 0 }}>Environment</h3>
            <span className="spacer" />
            <CopyButton text={envText} label="Copy all" />
          </div>
          <table>
            <tbody>
              {integration.env.map((e) => (
                <tr key={e.name}>
                  <td className="mono cell-main">{e.name}</td>
                  <td className="mono">{e.value}</td>
                  <td className="actions">
                    <CopyButton text={e.value} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {integration.files.map((f, i) => (
        <FileBlock key={`${integration.title}-${i}`} file={f} index={i} onSave={onSave} />
      ))}
      {integration.run && (
        <p className="row">
          <span className="small muted">Try it:</span> <code className="mono">{integration.run}</code>
        </p>
      )}
      {integration.notes.length > 0 && (
        <Notice tone="warn">
          <strong>Notes and caveats</strong>
          <ul style={{ marginTop: 4 }}>
            {integration.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </Notice>
      )}
    </section>
  );
}

function TolerantTemplate() {
  const [path, setPath] = useState("");
  const [template, setTemplate] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="card section" aria-label="Tolerant template">
      <CardHeader title="Tolerant template" icon={<span className="stat-icon"><Icon name="file" size={15} /></span>} />
      <p className="small muted">
        Qwen chat templates stop Claude Code with "System message must be at the beginning". Anvil can make a copy of a
        model's template that merges every system message into the first one. Paste it into the model's Prompt Template
        setting in LM Studio, or pass it to llama-server with --chat-template-file.
      </p>
      <div className="row" style={{ marginTop: 12, flexWrap: "nowrap" }}>
        <input aria-label="GGUF path" placeholder="C:/models/Qwen3.6.gguf" value={path} onChange={(e) => setPath(e.target.value)} style={{ flex: 1 }} />
        <Button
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
        </Button>
      </div>
      {error && <div style={{ marginTop: 12 }}><Notice tone="error">{error}</Notice></div>}
      {template && (
        <div className="stack" style={{ marginTop: 12, gap: 6 }}>
          <div><CopyButton text={template} /></div>
          <pre className="console" style={{ maxHeight: 300 }}>{template}</pre>
        </div>
      )}
    </div>
  );
}

/** Advice for apps Anvil does not configure itself (Bionic, Strata, LM Studio), folded by default. */
function Guides() {
  const [view, setView] = useState<PresetsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [strata, setStrata] = useState<StrataPreset[] | null>(null);

  useEffect(() => {
    api.presetsList().then(setView).catch((e) => setError(errorText(e)));
  }, []);

  if (!view?.guides.length && !error) return null;
  return (
    <Section title="Guides" hint="For apps Anvil does not configure itself">
      {error && <Notice tone="error">{error}</Notice>}
      <div className="guide-list">
        {(view?.guides ?? []).map((g) => (
          <details key={g.id} aria-label={g.title}>
            <summary>{g.title}</summary>
            <ol className="small" style={{ margin: "8px 0 0", paddingLeft: 18, display: "grid", gap: 4 }}>
              {g.steps.map((st, i) => (
                <li key={i}>{st}</li>
              ))}
            </ol>
            {g.id === "strata" && (
              <div className="stack" style={{ marginTop: 12 }}>
                <div>
                  <Button
                    size="sm"
                    icon="layers"
                    onClick={() =>
                      api
                        .strataPresets()
                        .then(setStrata)
                        .catch((e) => setError(errorText(e)))
                    }
                  >
                    List Strata presets
                  </Button>
                </div>
                {strata && (
                  <TableWrap>
                    <table>
                      <thead>
                        <tr>
                          <th>Preset</th>
                          <th>Model</th>
                          <th>Context</th>
                          <th>Use</th>
                          <th className="num">Writing tok/s</th>
                        </tr>
                      </thead>
                      <tbody>
                        {strata.map((x) => (
                          <tr key={x.name}>
                            <td className="mono">
                              {x.name} {x.active && <Badge tone="ok">active</Badge>}
                            </td>
                            <td>{x.model ?? "none"}</td>
                            <td className="num">{x.context ?? "none"}</td>
                            <td>{x.use_case ?? "none"}</td>
                            <td className="num">{x.decode_tok_s ?? "none"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </div>
            )}
          </details>
        ))}
      </div>
    </Section>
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
  const [open, setOpen] = useState(false);
  const goTo = useGoTo();
  const { showGuidance } = useExperience();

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
    <div className="page">
      <PageHeader
        title="Integrations"
        description={showGuidance ? "Point Claude Code, editors and scripts at a local model." : undefined}
      />
      {error && <Notice tone="error">{error}</Notice>}

      <section className="card" aria-label="Endpoint">
        <CardHeader title="Engine and model" level={2} icon={<span className="stat-icon"><Icon name="engine" size={15} /></span>} />
        {engines.length === 0 && (
          <div style={{ marginBottom: 12 }}>
            <Notice tone="warn">No engine is running. Start one from Engines or Profiles, or type its address below.</Notice>
          </div>
        )}
        <div className="form">
          {engines.length > 0 && (
            <label>
              Engine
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
              Engine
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
            Address
            <input aria-label="Base URL" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://127.0.0.1:1234" />
          </label>
          {chatModels.length > 0 ? (
            <label>
              Model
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
              Model
              <input aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)} placeholder="model id" />
            </label>
          )}
          <label>
            Context
            <input aria-label="Context" type="number" min={512} value={context} onChange={(e) => setContext(Number(e.target.value))} />
          </label>
          <label>
            Thinking
            <select aria-label="Thinking" value={thinking} onChange={(e) => setThinking(e.target.value as Thinking)}>
              <option value="off">off</option>
              <option value="on">on</option>
              <option value="default">default</option>
            </select>
          </label>
          <label>
            API key
            <input aria-label="API key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="not needed locally" />
          </label>
        </div>
        <p className="small subtle" style={{ marginTop: 10 }}>Context should match what the model is loaded with; tools use it to decide when to compact.</p>
      </section>

      <Section title="Tools" hint="Pick one; its settings open in a window to copy or save">
        <div className="tool-tiles" role="group" aria-label="Tools">
          {tools.map((t) => (
            <button
              key={t.id}
              type="button"
              className="card interactive tile-button"
              aria-pressed={tool === t.id}
              aria-label={t.name}
              onClick={() => {
                setTool(t.id);
                setOpen(ready);
              }}
            >
              <div className="row" style={{ flexWrap: "nowrap", width: "100%" }}>
                <span aria-hidden="true" style={{ display: "inline-flex" }}><IntegrationIcon id={t.id} name={t.name} monogram={t.monogram} color={t.color} size={34} /></span>
                <strong style={{ flex: 1 }}>{t.name}</strong>
                <Badge tone={t.protocol === "anthropic" ? "accent" : "neutral"}>{t.protocol === "anthropic" ? "Anthropic API" : "OpenAI API"}</Badge>
              </div>
              <p className="small muted">{t.tagline}</p>
            </button>
          ))}
        </div>
      </Section>

      {tool && !ready && <div className="section"><Notice>Pick an engine address and a model to see the settings.</Notice></div>}
      {tool && ready && !open && info && (
        <div className="section">
          <Notice>
            <span className="row" style={{ gap: 8 }}>
              {info.name} is ready for {model}.
              <Button size="sm" icon="file" onClick={() => setOpen(true)}>Show {info.name} settings</Button>
            </span>
          </Notice>
        </div>
      )}

      <ForNewcomers>
      <Section title="Ready-made profiles" hint="Built-in defaults are on the Profiles page">
        <Card>
          <div className="row" style={{ gap: 12 }}>
            <span className="small muted" style={{ flex: "1 1 260px" }}>
              Max quality, agents in parallel, coding agent, fast chat, long documents, batch JSON and low memory, per engine, with
              the exact command and the VRAM each needs. Apply one, then come back here to point a tool at it.
            </span>
            <Button icon="profiles" onClick={() => goTo("profiles", engines.length > 0 ? engineProfilesIntent(engineKind) : undefined)}>
              Open built-in defaults
            </Button>
          </div>
        </Card>
      </Section>
      </ForNewcomers>

      <Guides />

      {open && tool && ready && (
        <Modal
          className="modal-wide"
          title={
            info ? (
              <span className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
                <span aria-hidden="true" style={{ display: "inline-flex" }}><IntegrationIcon id={info.id} name={info.name} monogram={info.monogram} color={info.color} size={28} /></span>
                {integration?.title ?? info.name}
              </span>
            ) : (integration?.title ?? "Settings")
          }
          onClose={() => {
            setOpen(false);
            setStrata(null);
          }}
        >
          <div className="stack">
            {error && <Notice tone="error">{error}</Notice>}
            <div className="endpoint-summary small" aria-label="Endpoint in use">
              <Chip>{ENGINE_NAMES[engineKind]}</Chip>
              <Chip>{baseUrl}</Chip>
              <Chip>{model}</Chip>
              <Chip>{context > 0 ? `${tokensText(context)} ctx` : "no context"}</Chip>
              <Chip>thinking {thinking}</Chip>
              <span className="spacer" />
              <button type="button" className="link-button small" onClick={() => setOpen(false)}>Change</button>
            </div>
            {!integration ? (
              <Skeleton height={180} />
            ) : (
              <IntegrationView
                integration={integration}
                showTitle={false}
                onSave={(i, path) => api.integrationWrite(integration.tool, endpoint, path, i)}
              />
            )}

            {integration && info && info.docs.length > 0 && (
              <p className="small muted" style={{ margin: 0 }}>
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
              <div className="row">
                <Button
                  icon="layers"
                  onClick={() =>
                    api
                      .integrationStrata(info.id, endpoint)
                      .then(setStrata)
                      .catch((e) => setError(errorText(e)))
                  }
                >
                  Show Strata's tested setup
                </Button>
                <span className="small muted">Runs strata connect {info.strata_harness} (read-only).</span>
              </div>
            )}
            {strata && <IntegrationView integration={strata} onSave={null} />}
            {integration && tool && isMcpClient(tool) && <McpClientConfig client={tool} />}

            {tool === "claude-code" && <TolerantTemplate />}
          </div>
        </Modal>
      )}
    </div>
  );
}

import { FromData, fromData } from "../lib/fromData";
import { tokensText } from "../components/bench/context";
import { useEffect, useRef, useState } from "react";
import { CheckEnvironment } from "../components/integrations/CheckEnvironment";
import { CopyButton, FileBlock, ReceiptContext, SaveHistory, type Receipt } from "../components/integrations/ConfigFile";
import { EndpointPanel, useIntegrationEndpoint } from "../components/integrations/EndpointPanel";
import {
  api,
  ENGINE_NAMES,
  type Integration,
  type IntegrationEndpoint,
  type PresetsView,
  type StrataPreset,
  type ToolId,
  type ToolInfo,
} from "../lib/api";
import { errorText } from "../lib/format";
import { isMcpClient, McpClientConfig } from "../components/tools/McpClientConfig";
import { Badge, Button, Card, CardHeader, Chip, Icon, Modal, Notice, PageHeader, Section, Skeleton, TableWrap } from "../components/ui";
import { engineProfilesIntent, useGoTo } from "../lib/nav";
import { ForNewcomers, useExperience } from "../lib/experience";
import IntegrationIcon from "../components/IntegrationIcon";
import { t } from "../lib/i18n";

function IntegrationView({
  integration, endpoint, showTitle = true,
}: {
  integration: Integration;
  endpoint?: IntegrationEndpoint;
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
            <h3 className="card-title-sm" style={{ margin: 0 }}>{t("Environment")}</h3>
            <span className="spacer" />
            <CopyButton text={envText} label={t("Copy all")} />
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
      {!!integration.env.length && endpoint && <CheckEnvironment tool={integration.tool} endpoint={endpoint} />}
      {integration.files.map((f, i) => (
        <FileBlock key={`${integration.title}-${i}`} file={f} index={i} sensitive={!!endpoint?.api_key}
          onReview={endpoint ? (n, path) => api.integrationReview(integration.tool, endpoint, path, n) : undefined}
          onSave={endpoint ? (n, path, revision) => api.integrationWrite(integration.tool, endpoint, path, n, revision) : null} />
      ))}
      {integration.run && (
        <p className="row">
          <span className="small muted">{t("Try it:")}</span> <code className="mono">{integration.run}</code>
        </p>
      )}
      {integration.notes.length > 0 && (
        <Notice tone="warn">
          <strong>{t("Notes and caveats")}</strong>
          <ul style={{ marginTop: 4 }}>
            {integration.notes.map((n, i) => (
              <li key={i}><FromData text={n} /></li>
            ))}
          </ul>
        </Notice>
      )}
    </section>
  );
}

function TolerantTemplate() {
  const request = useRef(0);
  const [reading, setReading] = useState(false);
  const [path, setPath] = useState("");
  const [template, setTemplate] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="card section" aria-label={t("Tolerant template")}>
      <CardHeader title={t("Tolerant template")} icon={<span className="stat-icon"><Icon name="file" size={15} /></span>} />
      <p className="small muted">
        {t("Qwen chat templates stop Claude Code with \"System message must be at the beginning\". Anvil can make a copy of a model's template that merges every system message into the first one. Paste it into the model's Prompt Template setting in LM Studio, or pass it to llama-server with --chat-template-file.")}
      </p>
      <div className="row" style={{ marginTop: 12, flexWrap: "nowrap" }}>
        <input aria-label={t("GGUF path")} placeholder="C:/models/Qwen3.6.gguf" value={path} onChange={(e) => {
          request.current++;
          setReading(false);
          setTemplate(null);
          setError(null);
          setPath(e.target.value);
        }} style={{ flex: 1 }} />
        <Button
          disabled={!path.trim() || reading}
          loading={reading}
          onClick={async () => {
            const id = ++request.current;
            setReading(true);
            setError(null);
            setTemplate(null);
            try {
              const result = await api.integrationTolerantTemplate(path.trim());
              if (request.current === id) setTemplate(result);
            } catch (e) {
              if (request.current === id) setError(errorText(e));
            } finally { if (request.current === id) setReading(false); }
          }}
        >
          {t("Make tolerant template")}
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
    <Section title={t("Guides")} hint={t("For apps Anvil does not configure itself")}>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="guide-list">
        {(view?.guides ?? []).map((g) => (
          <details key={g.id} aria-label={fromData(g.title)}>
            <summary>{fromData(g.title)}</summary>
            <ol className="small" style={{ margin: "8px 0 0", paddingLeft: 18, display: "grid", gap: 4 }}>
              {g.steps.map((st, i) => (
                <li key={i}><FromData text={st} /></li>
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
                    {t("List Strata presets")}
                  </Button>
                </div>
                {strata && (
                  <TableWrap>
                    <table>
                      <thead>
                        <tr>
                          <th>{t("Preset")}</th>
                          <th>{t("Model")}</th>
                          <th>{t("Context")}</th>
                          <th>{t("Use")}</th>
                          <th className="num">{t("Writing tok/s")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {strata.map((x) => (
                          <tr key={x.name}>
                            <td className="mono">
                              {x.name} {x.active && <Badge tone="ok">{t("active")}</Badge>}
                            </td>
                            <td>{x.model ?? t("none")}</td>
                            <td className="num">{x.context ?? t("none")}</td>
                            <td>{x.use_case ?? t("none")}</td>
                            <td className="num">{x.decode_tok_s ?? t("none")}</td>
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
  const selection = useIntegrationEndpoint();
  const { engines, endpoint, ready, target, kind: engineKind, model, thinking } = selection;
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [tool, setTool] = useState<ToolId | null>(null);
  const [response, setResponse] = useState<{ endpoint: IntegrationEndpoint; tool: ToolId; setup?: Integration; error?: string } | null>(null);
  const [strata, setStrata] = useState<Integration | null>(null);
  const [strataError, setStrataError] = useState("");
  const [strataBusy, setStrataBusy] = useState(false);
  const extraRequest = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [open, setOpen] = useState(false);
  const goTo = useGoTo();
  const { showGuidance } = useExperience();

  useEffect(() => {
    let live = true;
    api.integrationsList().then(list => { if (live) setTools(list); }, e => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    extraRequest.current++;
    setStrata(null);
    setStrataError("");
    setStrataBusy(false);
    setResponse(null);
    if (!tool || !ready) return;
    let live = true;
    api.integrationRender(tool, endpoint).then(setup => {
      if (!live) return;
      if (setup.tool !== tool) setResponse({ endpoint, tool, error: t("The settings belong to another tool. Try again.") });
      else setResponse({ endpoint, tool, setup });
    }, e => {
      if (live) setResponse({ endpoint, tool, error: endpoint.api_key ? t("Could not generate settings with this key. Check the key and try again.") : errorText(e) });
    });
    return () => { live = false; };
  }, [tool, endpoint, ready, retry]);

  function close() {
    setOpen(false);
    setStrata(null);
    setStrataError("");
    setStrataBusy(false);
    extraRequest.current++;
    selection.clearKey();
  }

  async function showStrata(id: ToolId) {
    const request = ++extraRequest.current;
    setStrataError("");
    setStrataBusy(true);
    try {
      const result = await api.integrationStrata(id, { ...endpoint, api_key: null });
      if (request !== extraRequest.current) return;
      if (result?.tool === id) setStrata(result);
      else setStrataError(t("Strata has no setup for this tool."));
    } catch (e) {
      if (request === extraRequest.current) setStrataError(errorText(e));
    } finally { if (request === extraRequest.current) setStrataBusy(false); }
  }

  const current = response?.tool === tool && response?.endpoint === endpoint ? response : null;
  const integration = current?.setup;
  const info = tools.find((item) => item.id === tool);

  return (
    <ReceiptContext.Provider value={entry => setReceipts(list => [entry, ...list])}>
    <div className="page">
      <PageHeader
        title={t("Integrations")}
        description={showGuidance ? t("Point Claude Code, editors and scripts at a local model.") : undefined}
      />
      {error && <Notice tone="error">{error}</Notice>}

      <EndpointPanel selection={selection} />
      <SaveHistory receipts={receipts} />

      <Section title={t("Tools")} hint={t("Pick one; its settings open in a window to copy or save")}>
        <div className="tool-tiles" role="group" aria-label={t("Tools")}>
          {tools.map((item) => (
            <button
              key={item.id}
              type="button"
              className="card interactive tile-button"
              aria-pressed={tool === item.id}
              aria-label={item.name}
              onClick={() => {
                setTool(item.id);
                setOpen(ready);
              }}
            >
              <div className="row" style={{ flexWrap: "nowrap", width: "100%" }}>
                <span aria-hidden="true" style={{ display: "inline-flex" }}><IntegrationIcon id={item.id} name={item.name} monogram={item.monogram} color={item.color} size={34} /></span>
                <strong style={{ flex: 1 }}>{item.name}</strong>
                <Badge tone={item.protocol === "anthropic" ? "accent" : "neutral"}>{item.protocol === "anthropic" ? t("Anthropic API") : t("OpenAI API")}</Badge>
              </div>
              <p className="small muted">{fromData(item.tagline)}</p>
            </button>
          ))}
        </div>
      </Section>

      {tool && !selection.complete && <div className="section"><Notice>{t("Pick an engine address and a model to see the settings.")}</Notice></div>}
      {tool && ready && !open && info && (
        <div className="section">
          <Notice>
            <span className="row" style={{ gap: 8 }}>
              {t("{name} settings for {model}.", { name: info.name, model })}
              <Button size="sm" icon="file" onClick={() => setOpen(true)}>{t("Show {name} settings", { name: info.name })}</Button>
            </span>
          </Notice>
        </div>
      )}

      <ForNewcomers>
      <Section title={t("Ready-made profiles")} hint={t("Built-in defaults are on the Profiles page")}>
        <Card>
          <div className="row" style={{ gap: 12 }}>
            <span className="small muted" style={{ flex: "1 1 260px" }}>
              {t("Max quality, agents in parallel, coding agent, fast chat, long documents, batch JSON and low memory, per engine, with the exact command and the VRAM each needs. Apply one, then come back here to point a tool at it.")}
            </span>
            <Button icon="profiles" onClick={() => goTo("profiles", engines.length > 0 ? engineProfilesIntent(engineKind) : undefined)}>
              {t("Open built-in defaults")}
            </Button>
          </div>
        </Card>
      </Section>
      </ForNewcomers>

      <Guides />

      {open && tool && ready && (
        <Modal
          className="modal-wide"
          title={info ? (
              <span className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
                <span aria-hidden="true" style={{ display: "inline-flex" }}><IntegrationIcon id={info.id} name={info.name} monogram={info.monogram} color={info.color} size={28} /></span>
                {integration?.title ?? info.name}
              </span>
            ) : (integration?.title ?? t("Settings"))}
          onClose={close}
        >
          <div className="stack">
            {error && <Notice tone="error">{error}</Notice>}
            <div className="endpoint-summary small" aria-label={t("Endpoint in use")}>
              <Chip>{ENGINE_NAMES[engineKind]}</Chip>
              <Chip>{endpoint.base_url}</Chip>
              <Chip>{model}</Chip>
              <Chip>{t("{context} ctx", { context: tokensText(endpoint.context ?? 0) })}</Chip>
              <Chip>{t("thinking {thinking}", { thinking })}</Chip>
              <span className="spacer" />
              <button type="button" className="link-button small" onClick={close}>{t("Change")}</button>
            </div>
            {endpoint.api_key && <Notice tone="warn">{t("These settings may contain your API key in plain text. Check the destination before copying or saving.")}</Notice>}
            {info?.protocol === "anthropic" && !target?.anthropic_supported && <Notice tone="warn">
              {t("This engine has no confirmed Anthropic endpoint. Check support for /v1/messages, or use an OpenAI client.")}
            </Notice>}
            {current?.error ? <Notice tone="error">{current.error} <Button size="sm" onClick={() => setRetry(n => n + 1)}>{t("Retry")}</Button></Notice> : !integration ? (
              <Skeleton height={180} />
            ) : (
              <IntegrationView
                integration={integration}
                showTitle={false}
                endpoint={endpoint}
              />
            )}

            {integration && info && info.docs.length > 0 && (
              <p className="small muted" style={{ margin: 0 }}>
                {t("Format checked against:")}{" "}
                {info.docs.map((d, i) => (
                  <span key={d}>
                    {i > 0 ? null : <a href={d} target="_blank" rel="noreferrer">
                      {d}
                    </a>}
                  </span>
                ))}
              </p>
            )}

            {integration && info?.strata_harness && (
              <div className="row">
                <Button
                  icon="layers"
                  loading={strataBusy}
                  onClick={() => void showStrata(info.id)}
                >
                  {t("Show Strata's tested setup")}
                </Button>
                <span className="small muted">{t("Runs strata connect {strata_harness} (read-only).", { strata_harness: info.strata_harness })}</span>
              </div>
            )}
            {strataError && <Notice tone="error">{strataError}</Notice>}
            {strata && <IntegrationView integration={strata} />}
            {integration && tool && isMcpClient(tool) && <McpClientConfig client={tool} />}

            {tool === "claude-code" && <TolerantTemplate />}
          </div>
        </Modal>
      )}
    </div>
    </ReceiptContext.Provider>
  );
}

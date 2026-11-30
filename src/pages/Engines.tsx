import { useEffect, useRef, useState } from "react";
import { api, type EngineStatus, type CatalogEntry, type StartedEngine, type EngineKind, type Thinking, type EngineVersionInfo, ENGINE_NAMES } from "../lib/api";
import { errorText } from "../lib/format";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { Badge, Button, Card, Chip, Drawer, EmptyState, Icon, Menu, Modal, Notice, PageHeader, Section, SkeletonCards, TableWrap, type MenuEntry } from "../components/ui";

type LaunchFormState = { kind: EngineKind; model: string; port: number };

const PLATFORM_LABEL = { windows: "Windows", macos: "macOS", linux: "Linux" } as const;

export default function Engines() {
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [running, setRunning] = useState<EngineStatus[]>([]);
  const [started, setStarted] = useState<StartedEngine[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [startedError, setStartedError] = useState<string | null>(null);
  const [log, setLog] = useState("");
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [consoleLog, setConsoleLog] = useState<string | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleTitle, setConsoleTitle] = useState("Console");
  const consoleProfile = useRef<string | null>(null);

  // Engine version checking.
  const [versions, setVersions] = useState<EngineVersionInfo[]>([]);

  // Launch dialog: one open at a time.
  const [openFor, setOpenFor] = useState<EngineKind | null>(null);
  const [form, setForm] = useState<LaunchFormState>({ kind: "strata", model: "", port: 8080 });
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);

  function openLaunch(kind: EngineKind) {
    const defaults: Record<EngineKind, number> = { strata: 8080, llamacpp: 8080, lmstudio: 1234, ollama: 11434, openai: 8080 };
    setForm({ kind, model: "", port: defaults[kind] ?? 8080 });
    setLaunchError(null);
    setOpenFor(kind);
  }

  function closeLaunch() { setOpenFor(null); }

  // Guard against launching with no model selected (the backend would reject it anyway).
  function handleLaunch(kind: EngineKind) {
    const needsModel = kind === "strata" || kind === "llamacpp";
    if (needsModel && !form.model) {
      setLaunchError(`Select a ${ENGINE_NAMES[kind]} model before starting.`);
      return;
    }
    setLaunching(true);
    setLaunchError(null);
    consoleProfile.current = `${kind}-quick`;
    api.engineLaunch({ engine: kind, model: form.model || null, port: form.port, context: null, parallel: null })
      .then((startedEngine) => {
        consoleProfile.current = startedEngine.profile;
        setConsoleTitle(`${ENGINE_NAMES[kind]} console`);
        setOpenFor(null);
        setConsoleOpen(true);
        setStarted((list) => [...list.filter((s) => s.profile !== startedEngine.profile), startedEngine]);
        // Fetch logs using the profile returned by launch.
        api.engineLogs(startedEngine.profile).then((lines) => {
          setConsoleLog(lines.join("\n"));
        }).catch(() => {});
      })
      .catch((e) => setLaunchError(errorText(e)))
      .finally(() => setLaunching(false));
  }

  // Initial load on mount.
  useEffect(() => { void refresh(); }, []);

  // Check engine versions on mount and every minute.
  useEffect(() => {
    void checkVersions();
    const id = setInterval(() => { void checkVersions(); }, 60_000);
    return () => clearInterval(id);
  }, []);

  async function checkVersions() {
    try {
      setVersions(await api.engineCheckUpdate());
    } catch { /* version checks are best-effort */ }
  }

  async function refresh() {
    setDetectError(null);
    const [catalogRes, detectRes, startedRes] = await Promise.allSettled([
      api.engineCatalog(),
      api.enginesDetect(),
      api.enginesStarted(),
    ]);
    if (catalogRes.status === "fulfilled") setCatalog(catalogRes.value);
    else setCatalogError(errorText(catalogRes.reason));
    if (detectRes.status === "fulfilled") setRunning(detectRes.value);
    else setDetectError(errorText(detectRes.reason));
    if (startedRes.status === "fulfilled") setStarted(startedRes.value);
    else setStartedError(errorText(startedRes.reason));
    setLoaded(true);
  }

  // Live engine output for the console of the engine launched from here.
  useEffect(() => {
    let unsub: (() => void) | undefined;
    let disposed = false;
    api.onEngineLog((e) => {
      if (e.profile === consoleProfile.current) setConsoleLog((prev) => (prev ? `${prev}\n${e.line}` : e.line));
    }).then((fn) => { if (disposed) fn(); else unsub = fn; }).catch(() => {});
    return () => { disposed = true; unsub?.(); };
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
          setLog((prev) => (prev ? `${prev}\n${dataStr}` : dataStr));
        });
        if (disposed) p(); else unlistenProgress = p;

        const d = await api.onJobDone(async (e) => {
          if (e.kind !== "install") return;
          if (e.ok) {
            setDoneMsg("Installation complete.");
            const [detected, startedList, cat] = await Promise.all([api.enginesDetect(), api.enginesStarted(), api.engineCatalog()]);
            setRunning(detected);
            setStarted(startedList);
            setCatalog(cat);
          } else {
            setDoneMsg(e.message);
          }
        });
        if (disposed) d(); else unlistenDone = d;
      } catch { /* events are unavailable outside Tauri */ }
    }

    void subscribe();
    return () => { disposed = true; unlistenProgress?.(); unlistenDone?.(); };
  }, []);

  async function handleInstall(kind: EngineKind) {
    setLog("");
    setDoneMsg(null);
    setConsoleTitle(`Installing ${ENGINE_NAMES[kind]}`);
    setConsoleOpen(true);
    try { await api.engineInstall(kind); } catch (e) { setDetectError(errorText(e)); }
  }

  function createProfile(e: EngineStatus, modelId: string, contextLength: number | null) {
    const portMatch = e.base_url.match(/:(\d+)$/);
    const port = portMatch ? parseInt(portMatch[1], 10) : null;
    const name = `${e.kind}-${modelId}`.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 60);
    api.profileSave({
      name, engine: e.kind, model: modelId, port, context: contextLength ? Math.min(contextLength, 32768) : 8192, parallel: 1, gpu_layers: "max", kv_cache: null, flash_attention: null, thinking: "off" as Thinking, temperature: null,
    }).then(() => setDoneMsg(`Profile ${name} created.`)).catch((err) => setDetectError(errorText(err)));
  }

  const startedByKind = new Map<string, StartedEngine>();
  for (const s of started) startedByKind.set(s.engine, s);
  const runningKinds = new Set(running.filter((r) => r.running).map((r) => r.kind));
  const versionByKind = new Map(versions.map((v) => [v.kind, v]));

  // Sort catalog by rank ascending; null ranks go last.
  const sortedCatalog = [...catalog].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
  const openEntry = sortedCatalog.find((c) => c.info.kind === openFor) ?? null;
  const hasConsole = !!(log || consoleLog);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Run"
        title="Engines"
        description="Install, launch and stop local inference engines. Anvil downloads only from each project's official source."
        actions={
          <>
            {hasConsole && <Button icon="terminal" onClick={() => setConsoleOpen(true)}>Console</Button>}
            <Button icon="refresh" onClick={() => void refresh()}>Refresh</Button>
          </>
        }
      />

      {detectError && <Notice tone="error">{detectError}</Notice>}
      {catalogError && <Notice tone="error">{catalogError}</Notice>}
      {startedError && <Notice tone="error">{startedError}</Notice>}
      {doneMsg && <Notice tone="success">{doneMsg}</Notice>}

      <Section title="Packages" hint="Sorted by fit for this PC">
        {!loaded && catalog.length === 0 ? (
          <SkeletonCards count={4} label="Loading engines" />
        ) : (
          <div className="grid-cards">
            {sortedCatalog.map((entry) => {
              const kind = entry.info.kind;
              const name = entry.info.name;
              const startedFor = startedByKind.get(kind);
              const isRunning = runningKinds.has(kind) || !!startedFor;
              const version = versionByKind.get(kind);
              const menu: MenuEntry[] = [
                { label: "Official download page", icon: "external", href: entry.plan.official_url },
              ];
              if (startedFor && hasConsole) menu.push({ label: "Open console", icon: "terminal", onSelect: () => setConsoleOpen(true) });
              return (
                <Card as="article" key={kind} aria-label={name} className="package">
                  <div className="package-top">
                    <EngineIcon monogram={entry.info.monogram} color={entry.info.color} size={52} />
                    <div className="titles">
                      <h3>{name}</h3>
                      <p className="package-tagline">{entry.info.tagline}</p>
                    </div>
                  </div>

                  <div className="package-body">
                    <div className="package-meta">
                      {entry.rank === 1 && <Badge tone="accent">Recommended</Badge>}
                      {entry.installation.installed ? <Badge tone="ok" dot>Installed</Badge> : <Badge>Not installed</Badge>}
                      {isRunning && <Badge tone="ok" dot>Running</Badge>}
                      {version?.update_available && <Badge tone="warn">Update {version.latest_version}</Badge>}
                      <Chip title="License">{entry.info.license}</Chip>
                      <span className="small subtle">{entry.info.platforms.map((p) => PLATFORM_LABEL[p]).join(", ")}</span>
                    </div>
                    {entry.rank === 1 && entry.reason && (
                      <div className="package-reason">
                        <Icon name="sparkles" size={14} />
                        <span>{entry.reason}</span>
                      </div>
                    )}
                    {!entry.installation.installed && entry.plan.command && (
                      <div className="cmd" title="Installer command Anvil runs">{entry.plan.command.join(" ")}</div>
                    )}
                  </div>

                  <div className="package-foot">
                    {!entry.installation.installed && entry.info.can_install && (
                      <Button variant="primary" size="sm" icon="download" onClick={() => void handleInstall(kind)}>
                        Install {ENGINE_NAMES[kind]}
                      </Button>
                    )}
                    {entry.installation.installed && entry.info.can_launch && (
                      <Button variant={startedFor ? "secondary" : "primary"} size="sm" icon="play" onClick={() => openLaunch(kind)}>
                        Launch {ENGINE_NAMES[kind]}
                      </Button>
                    )}
                    {startedFor && (
                      <Button variant="danger" size="sm" icon="stop" onClick={() => { api.engineStop(startedFor.profile).then(() => void refresh()).catch((err) => setDetectError(errorText(err))); }}>
                        Stop
                      </Button>
                    )}
                    <a className="web" href={entry.info.website} target="_blank" rel="noreferrer">
                      <Icon name="globe" size={14} />
                      Website
                    </a>
                    <Menu label={`More actions for ${name}`} items={menu} />
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </Section>

      <Section title="Running now" hint={running.length ? `${running.length} detected on local ports` : undefined}>
        {running.length === 0 ? (
          <EmptyState icon="engine" title="No engines running">
            Launch an engine from a card above to see it here.
          </EmptyState>
        ) : (
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Engine</th>
                  <th>Address</th>
                  <th>Version</th>
                  <th>Loaded models</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {running.map((e) => {
                  const meta = engineMeta(e.kind);
                  const chatModels = e.models.filter((m) => m.loaded && !m.embedding);
                  return (
                    <tr key={e.base_url}>
                      <td>
                        <div className="cell-flex">
                          <EngineIcon monogram={meta.monogram} color={meta.color} size={28} />
                          <span className="cell-main">{ENGINE_NAMES[e.kind]}</span>
                        </div>
                      </td>
                      <td className="mono">{e.base_url}</td>
                      <td className="mono">{e.version ?? "unknown"}</td>
                      <td>
                        <div className="stack" style={{ gap: 6 }}>
                          {chatModels.length === 0 && <span className="muted">none</span>}
                          {chatModels.map((m) => (
                            <div key={m.id} className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                              <Chip accent>{m.id}</Chip>
                              {m.context_length && <span className="small subtle num">{m.context_length.toLocaleString("en-US")} ctx</span>}
                              <Button
                                size="sm"
                                variant="ghost"
                                icon="plus"
                                aria-label={`Create profile for ${m.id}`}
                                title="Create a profile from this model"
                                onClick={() => createProfile(e, m.id, m.context_length)}
                              />
                            </div>
                          ))}
                        </div>
                      </td>
                      <td className="muted">{e.note ?? "none"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      {versions.length > 0 && (
        <Section title="Engine versions">
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Engine</th>
                  <th>Installed</th>
                  <th>Latest</th>
                  <th>Status</th>
                  <th><span className="sr-only">Release notes</span></th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.kind}>
                    <td className="cell-main">{v.name}</td>
                    <td className="mono">{v.installed_version ?? "none"}</td>
                    <td className="mono">{v.latest_version ?? "none"}</td>
                    <td>
                      {v.update_available ? (
                        <Badge tone="warn" dot>Update available</Badge>
                      ) : v.installed_version ? (
                        <Badge tone="ok" dot>Up to date</Badge>
                      ) : (
                        <span className="muted">Not installed</span>
                      )}
                    </td>
                    <td className="actions">
                      {v.update_available && (
                        <a href={v.release_url} target="_blank" rel="noreferrer">Release page</a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Section>
      )}

      {openEntry && (
        <Modal title={`Launch ${openEntry.info.name}`} onClose={closeLaunch}>
          <LaunchForm
            key={openEntry.info.kind}
            kind={openEntry.info.kind}
            form={form}
            setForm={setForm}
            error={launchError}
            launching={launching}
            onLaunch={() => handleLaunch(openEntry.info.kind)}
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

// Launch form, shown inside the launch dialog.
function LaunchForm({ kind, form, setForm, onLaunch, onCancel, error, launching }: {
  kind: EngineKind;
  form: LaunchFormState;
  setForm: React.Dispatch<React.SetStateAction<LaunchFormState>>;
  onLaunch: () => void;
  onCancel: () => void;
  error: string | null;
  launching: boolean;
}) {
  const [modelOptions, setModelOptions] = useState<{ id: string; name: string; disabled?: boolean }[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    setModelsLoaded(false);
    setLoadError(null);
    let cancelled = false;

    const applyOptions = (opts: { id: string; name: string; disabled?: boolean }[]) => {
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
    } else if (kind === "llamacpp") {
      api.libraryScan().then((files) => applyOptions(files.filter((f) => !f.file_name.includes("mmproj") && !f.file_name.includes("_shard")).map((f) => ({ id: f.path, name: `${f.file_name} (${f.size})` }))))
        .catch((e) => { if (!cancelled) { setModelOptions([]); setLoadError(errorText(e)); setModelsLoaded(true); } });
    } else {
      // LM Studio uses a text input, Ollama needs no model; always ready.
      setModelOptions([]);
      setModelsLoaded(true);
    }
    return () => { cancelled = true; };
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const needsModel = kind === "strata" || kind === "llamacpp";
  const hasModels = modelOptions.length > 0;
  const startDisabled = !modelsLoaded || (needsModel && (!hasModels || form.model === ""));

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
        {kind !== "ollama" && kind !== "lmstudio" && hasModels && (
          <label>Model
            <select value={form.model} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}>
              <option value="">Select a model</option>
              {modelOptions.map((o) => (
                <option key={o.id} value={o.id} disabled={o.disabled}>{o.name}</option>
              ))}
            </select>
          </label>
        )}
        {kind === "lmstudio" && (
          <label>Model
            <input type="text" value={form.model} placeholder="Model key, for example qwen3.6-35b-a3b" onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))} />
          </label>
        )}
        {(kind === "ollama" || (needsModel && !hasModels)) && <div />}
        <label>Port
          <input type="number" value={form.port} onChange={(e) => setForm((f) => ({ ...f, port: parseInt(e.target.value, 10) || 8080 }))} />
        </label>
      </div>
      {needsModel && !hasModels && modelsLoaded && (
        <p className="muted small">
          {loadError ? `Could not load models: ${loadError}` : kind === "strata"
            ? "No runnable Strata models found; check that Strata is installed and has a model configured."
            : "No GGUF files found in your library."}
        </p>
      )}
      {needsModel && hasModels && form.model === "" && (
        <p className="muted small">Select a model to continue.</p>
      )}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" icon="play" disabled={startDisabled} loading={launching}>
          {modelsLoaded ? "Start" : "Loading models"}
        </Button>
      </div>
    </form>
  );
}

import { useEffect, useState } from "react";
import { api, type EngineStatus, type CatalogEntry, type StartedEngine, type EngineKind, type Thinking, type EngineVersionInfo, ENGINE_NAMES } from "../lib/api";
import { errorText } from "../lib/format";
import EngineIcon from "../components/EngineIcon";

type LaunchFormState = { kind: EngineKind; model: string; port: number };

export default function Engines() {
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [running, setRunning] = useState<EngineStatus[]>([]);
  const [started, setStarted] = useState<StartedEngine[]>([]);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [startedError, setStartedError] = useState<string | null>(null);
  const [log, setLog] = useState("");
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [consoleLog, setConsoleLog] = useState<string | null>(null);

  // Feature 2: Engine version checking.
  const [versions, setVersions] = useState<EngineVersionInfo[]>([]);

  // Launch form state: one open at a time (single source of truth for which card is open).
  const [openFor, setOpenFor] = useState<EngineKind | null>(null);
  const [form, setForm] = useState<LaunchFormState>({ kind: "strata", model: "", port: 8080 });

  function openLaunch(kind: EngineKind) {
    const defaults: Record<EngineKind, number> = { strata: 8080, llamacpp: 8080, lmstudio: 1234, ollama: 11434, openai: 8080 };
    setForm({ kind, model: "", port: defaults[kind] ?? 8080 });
    setOpenFor(kind);
  }

  function closeLaunch() { setOpenFor(null); }

  // Guard against launching with no model selected (the backend would reject it anyway).
  function handleLaunch(kind: EngineKind) {
    const needsModel = kind === "strata" || kind === "llamacpp";
    if (needsModel && !form.model) {
      setError(`Select a ${ENGINE_NAMES[kind]} model before starting.`);
      return;
    }
    api.engineLaunch({ engine: kind, model: form.model || null, port: form.port, context: null, parallel: null })
      .then((started) => {
        // Fetch logs using the profile returned by launch
        api.engineLogs(started.profile).then((lines) => {
          setConsoleLog(lines.join("\n"));
        }).catch(() => {});
      })
      .catch((e) => setError(errorText(e)));
  }

  // Initial load on mount.
  useEffect(() => { void refresh(); }, []);

  // Feature 2: Check engine versions on mount and periodically.
  useEffect(() => {
    void checkVersions();
    const id = setInterval(() => { void checkVersions(); }, 60_000); // every minute
    return () => clearInterval(id);
  }, []);

  async function checkVersions() {
    try {
      const v = await api.engineCheckUpdate();
      setVersions(v);
    } catch (_e) { /* ignore version check errors */ }
  }

  async function refresh() {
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
  }

  // Subscribe once to job events for install progress/done notifications.
  useEffect(() => {
    let unlistenProgress: (() => void) | undefined;
    let unlistenDone: (() => void) | undefined;

    async function subscribe() {
      try {
        unlistenProgress = await api.onJobProgress((e) => {
          const dataStr = typeof e.data === "string" ? e.data : JSON.stringify(e.data);
          setLog((prev) => (prev ? `${prev}\n${dataStr}` : dataStr));
        });

        unlistenDone = await api.onJobDone(async (e) => {
          if (e.ok) {
            setDoneMsg("Installation complete.");
            const [detected, startedList] = await Promise.all([api.enginesDetect(), api.enginesStarted()]);
            setRunning(detected);
            setStarted(startedList);
          } else {
            setDoneMsg(e.message);
          }
        });
      } catch (e) { /* ignore */ }
    }

    subscribe();
    return () => { if (unlistenProgress) unlistenProgress(); if (unlistenDone) unlistenDone(); };
  }, []);

  async function handleInstall(kind: EngineKind) {
    setLog("");
    setDoneMsg(null);
    try { await api.engineInstall(kind); } catch (e) { setError(errorText(e)); }
  }

  const startedByKind = new Map<string, StartedEngine>();
  for (const s of started) startedByKind.set(s.engine, s);

  // Sort catalog by rank ascending; null ranks go last.
  const sortedCatalog = [...catalog].sort((a, b) => {
    const ra = a.rank ?? Infinity;
    const rb = b.rank ?? Infinity;
    return ra - rb;
  });

  function setError(msg: string) { setDetectError(msg); }

  return (
    <div>
      <h1 className="big">Engines</h1>
      <p className="lead">Install and launch local inference engines.</p>

      <section className="toolbar">
        <button onClick={refresh}>Refresh</button>
      </section>

      {detectError && <div className="notice error">{detectError}</div>}
      {catalogError && <div className="notice error">{catalogError}</div>}
      {startedError && <div className="notice error">{startedError}</div>}
      {doneMsg && <div className="notice">{doneMsg}</div>}

      {/* Engine catalog cards */}
      <section>
        <h2>Engines</h2>
        <div className="cards">
          {sortedCatalog.map((entry) => (
            <article key={entry.info.kind} aria-label={entry.info.name} className="card">
              <EngineIcon monogram={entry.info.monogram} color={entry.info.color} />
              <h3>{entry.info.name}</h3>
              <p className="muted">{entry.info.tagline}</p>
              {entry.installation.installed ? (
                <span className="pill ok">installed</span>
              ) : (
                <span className="pill warn">not installed</span>
              )}
              {entry.rank === 1 && entry.reason && (
                <>
                  {" "}
                  <span className="pill ok">Recommended</span>
                  <p className="muted">{entry.reason}</p>
                </>
              )}
              {entry.plan.command && (
                <p><code className="mono">{entry.plan.command.join(" ")}</code></p>
              )}
              <a href={entry.info.website} target="_blank" rel="noreferrer">Website</a>

              {/* Install button */}
              {!entry.installation.installed && entry.info.can_install && (
                <button onClick={() => handleInstall(entry.info.kind)}>
                  Install {ENGINE_NAMES[entry.info.kind]}
                </button>
              )}

              {/* Stop button if already running */}
              {startedByKind.has(entry.info.kind) && (
                <button className="danger" onClick={() => api.engineStop(startedByKind.get(entry.info.kind)!.profile)}>
                  Stop
                </button>
              )}

              {/* Launch form */}
              {openFor === entry.info.kind ? (
                <LaunchForm
                  key={entry.info.kind}
                  kind={entry.info.kind}
                  profileName={`${entry.info.kind}-quick`}
                  form={form}
                  setForm={setForm}
                  onLog={(line) => setConsoleLog(prev => (prev ? prev + "\n" + line : line))}
                  onLaunch={() => handleLaunch(entry.info.kind)}
                  onCancel={closeLaunch}
                />
              ) : null}

              {/* Launch button */}
              {openFor === entry.info.kind ? null :
               entry.installation.installed && entry.info.can_launch && (
                <button onClick={() => openLaunch(entry.info.kind)}>
                  Launch {ENGINE_NAMES[entry.info.kind]}
                </button>
              )}
            </article>
          ))}
        </div>
      </section>

      {/* Running engines table */}
      <section style={{ marginTop: 24 }}>
        <h2>Running now</h2>
        {running.length === 0 ? (
          <div className="empty-state">
            <p className="big">No engines running</p>
            <p>Launch an engine from a card above to see it here.</p>
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Engine</th>
                <th>Address</th>
                <th>Version</th>
                <th>Models</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {running.map((e) => (
                <tr key={e.base_url}>
                  <td>{ENGINE_NAMES[e.kind]}</td>
                  <td className="mono">{e.base_url}</td>
                  <td className="mono">{e.version ?? "—"}</td>
                  <td>
                    {e.models.filter((m) => m.loaded && !m.embedding).map((m) => (
                      <span key={m.id} style={{ display: "inline-block", marginRight: 8 }}>
                        <span className="pill ok">loaded</span>{" "}
                        <code className="mono">{m.id}</code>
                        {m.context_length && ` · ${m.context_length}`}
                      </span>
                    ))}
                  </td>
                  <td className="muted">{e.note ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {/* Create profile buttons for loaded models */}
        {running.map((e) => (
          e.models.filter((m) => m.loaded && !m.embedding).map((m) => {
            const portMatch = e.base_url.match(/:(\d+)$/);
            const port = portMatch ? parseInt(portMatch[1], 10) : null;
            const name = `${e.kind}-${m.id}`.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 60);
            return (
              <div key={m.id} className="row" style={{ marginTop: 8 }}>
                <button onClick={() => {
                  api.profileSave({
                    name, engine: e.kind, model: m.id, port, context: m.context_length ? Math.min(m.context_length, 32768) : 8192, parallel: 1, gpu_layers: "max", kv_cache: null, flash_attention: null, thinking: "off" as Thinking, temperature: null,
                  }).then(() => setDoneMsg(`Profile ${name} created.`)).catch((err) => setError(errorText(err)));
                }}>
                  Create profile for {m.id}
                </button>
              </div>
            );
          })
        ))}
      </section>

      {/* Feature 2: Engine version summary */}
      {versions.length > 0 && (
        <section style={{ marginTop: 24 }}>
          <h2>Engine versions</h2>
          <table>
            <thead>
              <tr>
                <th>Engine</th>
                <th>Installed</th>
                <th>Latest</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.kind}>
                  <td>{v.name}</td>
                  <td className="mono">{v.installed_version ?? "\u2014"}</td>
                  <td className="mono">{v.latest_version ?? "\u2014"}</td>
                  <td>
                    {v.update_available ? (
                      <span className="pill warn">Update available</span>
                    ) : v.installed_version ? (
                      <span className="pill ok">Up to date</span>
                    ) : (
                      <span className="muted">Not installed</span>
                    )}
                  </td>
                  <td>
                    {v.update_available && (
                      <a href={v.release_url} target="_blank" rel="noreferrer">
                        Release page \u2192
                      </a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {log && <div className="log">{log}</div>}
      {consoleLog && <pre className="log" style={{ marginTop: 8, whiteSpace: "pre-wrap", maxHeight: 400, overflow: "auto" }}>{consoleLog}</pre>}
    </div>
  );
}

// Launch form component rendered inside each card.
function LaunchForm({ kind, profileName, form, setForm, onLaunch, onCancel, onLog }: {
  kind: EngineKind;
  profileName: string;
  form: LaunchFormState;
  setForm: React.Dispatch<React.SetStateAction<LaunchFormState>>;
  onLaunch: () => void;
  onCancel: () => void;
  onLog: (line: string) => void;
}) {
  const [modelOptions, setModelOptions] = useState<{ id: string; name: string; disabled?: boolean }[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Subscribe to new logs; initial fetch happens in onLaunch.
  useEffect(() => {
    let unsub: (() => void) | undefined;
    api.onEngineLog((e) => {
      if (e.profile === profileName) onLog(e.line);
    }).then((fn) => { unsub = fn; }).catch(() => {});
    return () => { if (unsub) unsub(); };
  }, [profileName]); // eslint-disable-line react-hooks/exhaustive-deps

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
      // lmstudio uses a text input, ollama needs no model; always ready.
      setModelOptions([]);
      setModelsLoaded(true);
    }
    return () => { cancelled = true; };
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const needsModel = kind === "strata" || kind === "llamacpp";
  const hasModels = modelOptions.length > 0;
  const startDisabled = !modelsLoaded || (needsModel && (!hasModels || form.model === ""));

  return (
    <div className="form" style={{ marginTop: 12 }}>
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
      {(kind === "lmstudio") && (
        <label>Model
          <input type="text" value={form.model} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))} />
        </label>
      )}
      <label>Port
        <input type="number" value={form.port} onChange={(e) => setForm((f) => ({ ...f, port: parseInt(e.target.value, 10) || 8080 }))} />
      </label>
      {needsModel && !hasModels && (
        <p className="muted" style={{ gridColumn: "1 / -1", fontSize: 12 }}>
          {loadError ? `Could not load models: ${loadError}` : kind === "strata"
            ? "No runnable Strata models found; check that Strata is installed and has a model configured."
            : "No GGUF files found in your library."}
        </p>
      )}
      {needsModel && hasModels && form.model === "" && (
        <p className="muted" style={{ gridColumn: "1 / -1", fontSize: 12 }}>Select a model to continue.</p>
      )}
      <div className="row" style={{ gridColumn: "1 / -1" }}>
        <button className="primary" onClick={onLaunch} disabled={startDisabled}>
          {modelsLoaded ? "Start" : "Loading models…"}
        </button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import { api, type EngineStatus, type CatalogEntry, type StartedEngine, type EngineKind, type Thinking, type EngineVersionInfo, ENGINE_NAMES } from "../lib/api";
import { errorText } from "../lib/format";
import EngineIcon from "../components/EngineIcon";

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

  // Launch form state per card.
  type LaunchForm = { kind: string; model: string; port: number };
  const [launchingKind, setLaunchingKind] = useState<string | null>(null);
  const [form, setForm] = useState<LaunchForm>({ kind: "", model: "", port: 8080 });
  const [showStrataForm, setShowStrataForm] = useState(false);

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

  async function handleInstall(kind: string) {
    setLog("");
    setDoneMsg(null);
    try { await api.engineInstall(kind as any); } catch (e) { setError(errorText(e)); }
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
                  Install {ENGINE_NAMES[entry.info.kind as EngineKind]}
                </button>
              )}

              {/* Stop button if already running */}
              {startedByKind.has(entry.info.kind) && (
                <button className="danger" onClick={() => api.engineStop(startedByKind.get(entry.info.kind)!.profile)}>
                  Stop
                </button>
              )}

              {/* Launch form */}
              {(showStrataForm && entry.info.kind === "strata") || (launchingKind === entry.info.kind && entry.info.kind !== "strata") ? (
                <LaunchForm
                  kind={entry.info.kind}
                  profileName={`${entry.info.kind}-${form.port}`}
                  form={form}
                  setForm={setForm}
                  onLog={(line) => setConsoleLog(prev => (prev ? prev + "\n" + line : line))}
                  onLaunch={() => {
                    api.engineLaunch({ engine: entry.info.kind, model: form.model || null, port: form.port, context: null, parallel: null })
                      .then((started) => {
                        // Fetch logs using the profile returned by launch
                        api.engineLogs(started.profile).then((lines) => {
                          setConsoleLog(lines.join("\n"));
                        }).catch(() => {});
                      })
                      .catch((e) => setError(errorText(e)));
                  }}

                />
              ) : null}

              {/* Launch button */}
              {(showStrataForm && entry.info.kind === "strata") || (launchingKind === entry.info.kind && entry.info.kind !== "strata") ? null :
               entry.installation.installed && entry.info.can_launch && (
                <button onClick={() => {
                  const defaults: Record<string, number> = { strata: 8080, llamacpp: 8080, lmstudio: 1234, ollama: 11434 };
                  setForm({ kind: entry.info.kind as any, model: "", port: defaults[entry.info.kind] ?? 8080 });
                  if (entry.info.kind === "strata") setShowStrataForm(true); else setLaunchingKind(entry.info.kind);
                }}>
                  Launch {ENGINE_NAMES[entry.info.kind as EngineKind]}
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
          <p className="muted">No engine is currently running.</p>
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
                  <td>{ENGINE_NAMES[e.kind as EngineKind]}</td>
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
                    name, engine: e.kind as EngineKind, model: m.id, port, context: m.context_length ? Math.min(m.context_length, 32768) : 8192, parallel: 1, gpu_layers: "max", kv_cache: null, flash_attention: null, thinking: "off" as Thinking, temperature: null,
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
function LaunchForm({ kind, profileName, form, setForm, onLaunch, onLog }: {
  kind: string;
  profileName: string;
  form: { kind: string; model: string; port: number };
  setForm: React.Dispatch<React.SetStateAction<{ kind: string; model: string; port: number }>>;
  onLaunch: () => void;
  onLog: (line: string) => void;
}) {
  const [modelOptions, setModelOptions] = useState<{ id: string; name: string; disabled?: boolean }[]>([]);

  // Subscribe to new logs; initial fetch happens in onLaunch.
  useEffect(() => {
    const unsubPromise = api.onEngineLog((e) => {
      if (e.profile === profileName) onLog(e.line);
    });
    return () => {
      unsubPromise.then((fn) => { if (typeof fn === "function") fn(); }).catch(() => {});
    };
  }, [profileName]);

  useEffect(() => {
    if (kind === "strata") {
      api.strataModels().then((models) => {
        const opts = models.map((m) => ({ id: m.id, name: `${m.name}${m.note ? ` (${m.note})` : ""}`, disabled: !m.runnable }));
        setModelOptions(opts);
        if (form.model === "") {
          const first = opts.find((o) => !o.disabled) ?? opts[0];
          if (first) setForm((f: { kind: string; model: string; port: number }) => ({ ...f, model: first.id }));
        }
      }).catch(() => {});
    } else if (kind === "llamacpp") {
      api.libraryScan().then((files) => {
        const filtered = files.filter((f) => !f.file_name.includes("mmproj") && !f.file_name.includes("_shard"));
        setModelOptions(filtered.map((f) => ({ id: f.path, name: f.file_name + " (" + f.size + ")" })));
        if (form.model === "" && filtered.length > 0) {
          setForm((f: { kind: string; model: string; port: number }) => ({ ...f, model: filtered[0].path }));
        }
      }).catch(() => {});
    } else if (kind === "lmstudio") {
      setModelOptions([]); // text input used instead
    }
  }, [kind]);

  return (
    <div className="form" style={{ marginTop: 12 }}>
      {(kind !== "ollama") && modelOptions.length > 0 && (
        <label>Model
          <select value={form.model} onChange={(e) => setForm((f: { kind: string; model: string; port: number }) => ({ ...f, model: e.target.value }))}>
            <option value="">— select —</option>
            {modelOptions.map((o) => (
              <option key={o.id} value={o.id} disabled={o.disabled}>{o.name}</option>
            ))}
          </select>
        </label>
      )}
      {(kind === "lmstudio") && (
        <label>Model
          <input type="text" value={form.model} onChange={(e) => setForm((f: { kind: string; model: string; port: number }) => ({ ...f, model: e.target.value }))} />
        </label>
      )}
      <label>Port
        <input type="number" value={form.port} onChange={(e) => setForm((f: { kind: string; model: string; port: number }) => ({ ...f, port: parseInt(e.target.value, 10) || 8080 }))} />
      </label>
      <button className="primary" onClick={onLaunch}>Start</button>
    </div>
  );
}

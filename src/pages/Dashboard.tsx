import { useEffect, useState } from "react";
import { api, type EngineHealthInfo, type EngineVersionInfo, type EngineKind, ENGINE_NAMES } from "../lib/api";
import { errorText } from "../lib/format";
import EngineIcon from "../components/EngineIcon";

export default function Dashboard() {
  const [health, setHealth] = useState<EngineHealthInfo[]>([]);
  const [versions, setVersions] = useState<EngineVersionInfo[]>([]);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    setDetectError(null);
    setVersionError(null);
    try {
      const [healthRes, versionsRes] = await Promise.allSettled([
        api.engineHealth(),
        api.engineCheckUpdate(),
      ]);
      if (healthRes.status === "fulfilled") setHealth(healthRes.value);
      else setDetectError(errorText(healthRes.reason));
      if (versionsRes.status === "fulfilled") setVersions(versionsRes.value);
      else setVersionError(errorText(versionsRes.reason));
    } catch (e) {
      setDetectError(errorText(e));
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => { void refresh(); }, []);

  // Auto-refresh every 10 seconds while on the page.
  useEffect(() => {
    const id = setInterval(() => { void refresh(); }, 10_000);
    return () => clearInterval(id);
  }, []);

  function stopProfile(profile: string) {
    api.engineStop(profile).then(() => { void refresh(); }).catch((e) => setDetectError(errorText(e)));
  }

  // Build a lookup for version info by kind.
  const versionMap = new Map<string, EngineVersionInfo>();
  for (const v of versions) versionMap.set(v.kind, v);

  return (
    <div>
      <h1 className="big">Dashboard</h1>
      <p className="lead">Monitor all engines at a glance — health checks, resource usage, and update status.</p>

      <section className="toolbar">
        <button onClick={refresh} disabled={refreshing}>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </section>

      {detectError && <div className="notice error">{detectError}</div>}
      {versionError && <div className="notice error">{versionError}</div>}

      {/* Engine cards grid — Stability Matrix style */}
      <section>
        <h2>Engines</h2>
        {health.length === 0 ? (
          <p className="muted">No engines detected. Install and launch an engine from the Engines page.</p>
        ) : (
          <div className="cards">
            {health.map((h) => {
              const vInfo = versionMap.get(h.kind);
              return (
                <article key={h.base_url} aria-label={`${h.name} dashboard`} className="card" style={{ position: "relative" }}>
                  {/* Header row */}
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <EngineIcon monogram={ENGINE_NAMES[h.kind as EngineKind].slice(0, 2)} color="#3d6a8a" />
                    <h3 style={{ margin: 0 }}>{h.name}</h3>
                  </div>

                  {/* Status badge */}
                  {h.running ? (
                    <span className="pill ok">Running</span>
                  ) : (
                    <span className="pill bad">Stopped</span>
                  )}

                  {/* Version info with update badge */}
                  {vInfo && (
                    <div style={{ marginTop: 8, fontSize: 12 }}>
                      {vInfo.installed_version ? (
                        <>
                          <span className="muted">v{vInfo.installed_version}</span>
                          {vInfo.update_available && vInfo.latest_version && (
                            <span style={{ marginLeft: 6 }} className="pill warn">
                              Update available → v{vInfo.latest_version}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="muted">Not installed</span>
                      )}
                    </div>
                  )}

                  {/* Health details */}
                  {h.running && (
                    <>
                      <div style={{ marginTop: 10, fontSize: 12 }}>
                        <p className="muted" style={{ margin: "4px 0" }}>
                          <strong>Endpoint:</strong>{" "}
                          <code className="mono">{h.base_url}</code>
                        </p>
                        {h.model_loaded && (
                          <p className="muted" style={{ margin: "4px 0" }}>
                            <strong>Model:</strong>{" "}
                            <span title={h.model_loaded}>{truncate(h.model_loaded, 35)}</span>
                          </p>
                        )}
                        {h.context_length && (
                          <p className="muted" style={{ margin: "4px 0" }}>
                            <strong>Context:</strong> {h.context_length.toLocaleString()} tokens
                          </p>
                        )}
                      </div>

                      {/* Health indicator */}
                      <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 6 }}>
                        {h.response_time_ms !== null ? (
                          <>
                            <span className="pill ok">Healthy</span>
                            <span className="muted" style={{ fontSize: 11 }}>
                              API responding
                            </span>
                          </>
                        ) : (
                          <span className="pill warn">Slow response</span>
                        )}
                      </div>

                      {/* Stop button */}
                      <button className="danger" style={{ marginTop: 10, width: "100%" }} onClick={() => stopProfile(`${h.kind}-quick`)}>
                        Stop {ENGINE_NAMES[h.kind as EngineKind]}
                      </button>
                    </>
                  )}

                  {/* Launch button for stopped engines */}
                  {!h.running && (
                    <a href={`https://anvil-app.local/engines`} style={{ marginTop: 10, display: "block", fontSize: 12 }}>
                      Go to Engines page →
                    </a>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Version summary table */}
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
                  <td className="mono">{v.installed_version ?? "—"}</td>
                  <td className="mono">{v.latest_version ?? "—"}</td>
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
                        Release page →
                      </a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

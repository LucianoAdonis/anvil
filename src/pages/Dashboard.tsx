import { useEffect, useState } from "react";
import type { PageId } from "../App";
import { api, type EngineHealthInfo, type EngineVersionInfo, type StartedEngine } from "../lib/api";
import { errorText } from "../lib/format";
import EngineIcon from "../components/EngineIcon";

// Map kind id (or display name) to monogram + color for engine icons.
const ENGINE_META: Record<string, { monogram: string; color: string }> = {
  lmstudio: { monogram: "LM", color: "#4f46e5" },
  llamacpp: { monogram: "LC", color: "#0f766e" },
  ollama: { monogram: "OL", color: "#334155" },
  strata: { monogram: "ST", color: "#b45309" },
};

// engineHealth returns display names ("LM Studio") while engineCheckUpdate and the
// profile naming scheme use kind ids ("lmstudio"). Normalize both to the id form.
function kindId(nameOrId: string): string {
  const direct = nameOrId.toLowerCase();
  if (["lmstudio", "llamacpp", "ollama", "strata"].includes(direct)) return direct;
  const byName: Record<string, string> = {
    "LM Studio": "lmstudio",
    "llama.cpp": "llamacpp",
    Ollama: "ollama",
    Strata: "strata",
  };
  return byName[nameOrId] ?? direct;
}

export default function Dashboard({ onNavigate }: { onNavigate?: (p: PageId) => void }) {
  const [health, setHealth] = useState<EngineHealthInfo[]>([]);
  const [versions, setVersions] = useState<EngineVersionInfo[]>([]);
  const [started, setStarted] = useState<StartedEngine[]>([]);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    setDetectError(null);
    setVersionError(null);
    try {
      const [healthRes, versionsRes, startedRes] = await Promise.allSettled([
        api.engineHealth(),
        api.engineCheckUpdate(),
        api.enginesStarted(),
      ]);
      if (healthRes.status === "fulfilled") setHealth(healthRes.value);
      else setDetectError(errorText(healthRes.reason));
      if (versionsRes.status === "fulfilled") setVersions(versionsRes.value);
      else setVersionError(errorText(versionsRes.reason));
      // Started engines are best-effort: a failure here must not hide the health cards.
      if (startedRes.status === "fulfilled") setStarted(startedRes.value);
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

  // Build a lookup for version info by kind id (health cards carry display names).
  const versionMap = new Map<string, EngineVersionInfo>();
  for (const v of versions) versionMap.set(v.kind, v);

  // Real started-profile name per engine kind, so Stop targets the actual profile.
  const startedByKind = new Map<string, StartedEngine>();
  for (const s of started) startedByKind.set(s.engine, s);

  return (
    <div>
      <h1 className="big">Dashboard</h1>
      <p className="lead">Monitor all engines at a glance: health checks, resource usage, and update status.</p>

      <section className="toolbar">
        <button onClick={refresh} disabled={refreshing}>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </section>

      {detectError && <div className="notice error">{detectError}</div>}
      {versionError && <div className="notice error">{versionError}</div>}

      {/* Engine cards grid, Stability Matrix style */}
      <section>
        <h2>Engines</h2>
        {health.length === 0 ? (
          <div className="empty-state">
            <p className="big">No engines detected</p>
            <p>Install and launch an engine from the Engines page to see it here.</p>
          </div>
        ) : (
          <div className="cards">
            {health.map((h) => {
              const id = kindId(h.kind);
              const vInfo = versionMap.get(id);
              const startedFor = startedByKind.get(id);
              return (
                <article key={h.base_url} aria-label={`${h.name} dashboard`} className="card" style={{ position: "relative", display: "flex", flexDirection: "column" }}>
                  {/* Header row */}
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
                    {(() => {
                      const meta = ENGINE_META[id] ?? { monogram: h.name.slice(0, 2), color: "#3d6a8a" };
                      return <EngineIcon monogram={meta.monogram} color={meta.color} />;
                    })()}
                    <h3 style={{ margin: 0 }}>{h.name}</h3>
                  </div>

                  {/* Status badge with dot */}
                  <span className={`pill ${h.running ? "ok" : "bad"}`} style={{ alignSelf: "flex-start" }}>
                    <span className="status-dot" style={{ background: h.running ? "var(--ok)" : "var(--bad)" }} aria-hidden="true" />
                    {h.running ? "Running" : "Stopped"}
                  </span>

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

                      {/* Stop button (only for engines started by this app) */}
                      {startedFor && (
                        <button className="danger" style={{ marginTop: 10, width: "100%" }} onClick={() => stopProfile(startedFor.profile)}>
                          Stop {h.name}
                        </button>
                      )}
                    </>
                  )}

                  {/* Launch button for stopped engines */}
                  {!h.running && onNavigate && (
                    <button type="button" style={{ marginTop: 10, fontSize: 12 }} onClick={() => onNavigate("engines")}>
                      Go to Engines page →
                    </button>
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

import { useEffect, useState } from "react";
import type { PageId } from "../App";
import { api, type EngineHealthInfo, type EngineVersionInfo, type StartedEngine } from "../lib/api";
import { errorText, version as fmtVersion } from "../lib/format";
import EngineIcon from "../components/EngineIcon";
import { engineMeta, kindId } from "../components/engineMeta";
import { Badge, Button, Card, Chip, EmptyState, Notice, PageHeader, Section, SkeletonCards, TableWrap } from "../components/ui";

export default function Dashboard({ onNavigate }: { onNavigate?: (p: PageId) => void }) {
  const [health, setHealth] = useState<EngineHealthInfo[]>([]);
  const [versions, setVersions] = useState<EngineVersionInfo[]>([]);
  const [started, setStarted] = useState<StartedEngine[]>([]);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);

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
      setLoaded(true);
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

  // Version info by kind id (health cards carry display names).
  const versionMap = new Map<string, EngineVersionInfo>();
  for (const v of versions) versionMap.set(v.kind, v);

  // Real started-profile name per engine kind, so Stop targets the actual profile.
  const startedByKind = new Map<string, StartedEngine>();
  for (const s of started) startedByKind.set(s.engine, s);

  const upCount = health.filter((h) => h.running).length;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Overview"
        title="Dashboard"
        description="Every engine at a glance: health checks, loaded models and update status. Refreshes every 10 seconds."
        actions={
          <Button icon="refresh" loading={refreshing} onClick={() => void refresh()}>
            {refreshing ? "Refreshing" : "Refresh"}
          </Button>
        }
      />

      {detectError && <Notice tone="error">{detectError}</Notice>}
      {versionError && <Notice tone="error">{versionError}</Notice>}

      <Section title="Engines" hint={health.length ? `${upCount} of ${health.length} up` : undefined}>
        {!loaded ? (
          <SkeletonCards count={3} label="Checking engines" />
        ) : health.length === 0 ? (
          <EmptyState
            icon="engine"
            title="No engines detected"
            action={onNavigate && <Button icon="engine" onClick={() => onNavigate("engines")}>Open Engines</Button>}
          >
            Install and launch an engine from the Engines page to see it here.
          </EmptyState>
        ) : (
          <div className="grid-cards">
            {health.map((h) => {
              const id = kindId(h.kind);
              const vInfo = versionMap.get(id);
              const startedFor = startedByKind.get(id);
              const meta = engineMeta(id);
              return (
                <Card as="article" key={h.base_url} aria-label={`${h.name} dashboard`} className="package">
                  <div className="package-top">
                    <EngineIcon monogram={meta.monogram} color={meta.color} size={44} />
                    <div className="titles">
                      <h3>{h.name}</h3>
                      <div className="row" style={{ marginTop: 6, gap: 6 }}>
                        <Badge tone={h.running ? "ok" : "neutral"} dot>{h.running ? "Running" : "Stopped"}</Badge>
                        {vInfo?.installed_version && <Chip>{fmtVersion(vInfo.installed_version)}</Chip>}
                        {vInfo?.update_available && vInfo.latest_version && (
                          <Badge tone="warn" title={`Latest is ${fmtVersion(vInfo.latest_version)}`}>Update to {fmtVersion(vInfo.latest_version)}</Badge>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="package-body">
                    {h.running ? (
                      <dl className="dl">
                        <dt>Endpoint</dt>
                        <dd className="mono">{h.base_url}</dd>
                        {h.model_loaded && (
                          <>
                            <dt>Model</dt>
                            <dd className="truncate" title={h.model_loaded}>{h.model_loaded}</dd>
                          </>
                        )}
                        {h.context_length ? (
                          <>
                            <dt>Context</dt>
                            <dd className="num">{h.context_length.toLocaleString("en-US")} tokens</dd>
                          </>
                        ) : null}
                        <dt>Health</dt>
                        <dd>
                          {h.response_time_ms !== null ? (
                            <span className="row" style={{ gap: 6 }}>
                              <Badge tone="ok">Healthy</Badge>
                              <span className="small muted num">{h.response_time_ms} ms</span>
                            </span>
                          ) : (
                            <Badge tone="warn">Slow response</Badge>
                          )}
                        </dd>
                      </dl>
                    ) : (
                      <p className="muted small">Not answering on its usual port.</p>
                    )}
                  </div>

                  <div className="package-foot">
                    {h.running && startedFor && (
                      <Button variant="danger" size="sm" icon="stop" onClick={() => stopProfile(startedFor.profile)}>
                        Stop {h.name}
                      </Button>
                    )}
                    {!h.running && onNavigate && (
                      <Button size="sm" iconEnd="chevronRight" onClick={() => onNavigate("engines")}>
                        Go to Engines
                      </Button>
                    )}
                    {h.running && !startedFor && <span className="small subtle">Started outside Anvil</span>}
                  </div>
                </Card>
              );
            })}
          </div>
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
                        <a href={v.release_url} target="_blank" rel="noreferrer">
                          Release page
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Section>
      )}
    </div>
  );
}

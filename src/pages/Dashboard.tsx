import { useEffect, useState } from "react";
import type { PageId } from "../App";
import { api, engineOpsApi, ENGINE_NAMES, type EngineHealthInfo, type EnginePresence, type EngineVersionInfo, type LibraryFile, type PresenceView, type StartedEngine, type UpdateCheck } from "../lib/api";
import { errorText, version as fmtVersion } from "../lib/format";
import { setJump } from "../lib/jump";
import EngineIcon from "../components/EngineIcon";
import { engineMeta, kindId } from "../components/engineMeta";
import { presenceTone } from "../components/engines/presence";
import { Badge, Button, Card, Chip, EmptyState, Notice, PageHeader, Section, SkeletonCards, TableWrap, type Tone } from "../components/ui";

/** Dashboard cards the user can hide. */
const CARDS = [
  { id: "engines", label: "Engines" },
  { id: "loaded", label: "Loaded models" },
  { id: "versions", label: "Engine versions" },
  { id: "library", label: "Model library" },
] as const;
type CardId = (typeof CARDS)[number]["id"];
const HIDDEN_KEY = "anvil.dashboard.hidden";

function readHidden(): CardId[] {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is CardId => CARDS.some((c) => c.id === x)) : [];
  } catch {
    return [];
  }
}

function writeHidden(ids: CardId[]) {
  try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(ids)); } catch { /* storage unavailable: the choice lasts this session */ }
}

/** One row of the versions card: the Engines page's update check, with the older version check
 * filling in engines it does not cover. */
interface VersionRow { kind: string; name: string; installed: string | null; latest: string | null; state: "update_available" | "up_to_date" | "not_installed" | "unknown"; releaseUrl: string; source: string | null }

function versionRows(updates: UpdateCheck[], legacy: EngineVersionInfo[]): VersionRow[] {
  const rows: VersionRow[] = updates.map((u) => ({
    kind: u.kind, name: u.name, installed: u.installed, latest: u.latest, releaseUrl: u.release_url, source: u.source,
    state: u.state === "update_available" ? "update_available" : u.state === "up_to_date" ? "up_to_date" : u.state === "not_installed" ? "not_installed" : "unknown",
  }));
  for (const v of legacy) {
    const id = kindId(v.kind);
    const have = rows.find((r) => r.kind === id);
    const state: VersionRow["state"] = v.update_available ? "update_available" : v.installed_version ? (v.latest_version ? "up_to_date" : "unknown") : "not_installed";
    if (!have) {
      rows.push({ kind: id, name: v.name, installed: v.installed_version, latest: v.latest_version, state, releaseUrl: v.release_url, source: null });
    } else {
      have.installed ??= v.installed_version;
      have.latest ??= v.latest_version;
      if (have.state === "unknown" && state !== "unknown") have.state = state;
    }
  }
  return rows;
}

const VERSION_BADGE: Record<VersionRow["state"], [Tone, string]> = {
  update_available: ["warn", "Update available"],
  up_to_date: ["ok", "Up to date"],
  not_installed: ["neutral", "Not installed"],
  unknown: ["neutral", "Installed, latest unknown"],
};

/** An engine card: from presence when the backend has it, else from the health check. */
interface EngineCardData {
  key: string;
  kind: string;
  name: string;
  baseUrl: string | null;
  label: string;
  tone: Tone;
  detail: string | null;
  models: { id: string; context_length: number | null }[];
  responseMs: number | null;
  up: boolean;
}

function fromPresence(p: EnginePresence, health: EngineHealthInfo[]): EngineCardData {
  const h = health.find((x) => x.base_url === p.base_url);
  return {
    key: p.base_url ?? `app:${p.kind}`, kind: p.kind, name: ENGINE_NAMES[p.kind], baseUrl: p.base_url, label: p.label, tone: presenceTone(p),
    detail: p.detail, models: p.loaded, responseMs: h?.response_time_ms ?? null, up: p.server !== "off",
  };
}

function fromHealth(h: EngineHealthInfo): EngineCardData {
  return {
    key: h.base_url, kind: kindId(h.kind), name: h.name, baseUrl: h.base_url,
    label: !h.running ? "Stopped" : h.model_loaded ? "Running, model loaded" : "Server on, no model",
    tone: !h.running ? "neutral" : h.model_loaded ? "ok" : "warn",
    detail: null, models: h.model_loaded ? [{ id: h.model_loaded, context_length: h.context_length }] : [], responseMs: h.response_time_ms, up: h.running,
  };
}

export default function Dashboard({ onNavigate }: { onNavigate?: (p: PageId) => void }) {
  const [health, setHealth] = useState<EngineHealthInfo[]>([]);
  const [presence, setPresence] = useState<PresenceView | null>(null);
  const [versions, setVersions] = useState<EngineVersionInfo[]>([]);
  const [updates, setUpdates] = useState<UpdateCheck[]>([]);
  const [library, setLibrary] = useState<LibraryFile[] | null>(null);
  const [started, setStarted] = useState<StartedEngine[]>([]);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [versionsLoaded, setVersionsLoaded] = useState(false);
  const [hidden, setHidden] = useState<CardId[]>(readHidden);
  const [customizing, setCustomizing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    setDetectError(null);
    try {
      const [healthRes, startedRes, presenceRes] = await Promise.allSettled([
        api.engineHealth(),
        api.enginesStarted(),
        Promise.resolve().then(() => engineOpsApi.presence()),
      ]);
      if (healthRes.status === "fulfilled") setHealth(healthRes.value);
      else setDetectError(errorText(healthRes.reason));
      // Started engines and presence are best-effort: a failure here must not hide the health cards.
      if (startedRes.status === "fulfilled") setStarted(startedRes.value);
      if (presenceRes.status === "fulfilled") setPresence(presenceRes.value);
    } catch (e) {
      setDetectError(errorText(e));
    } finally {
      setRefreshing(false);
      setLoaded(true);
    }
  }

  // Versions and the library change rarely: read them on open and on a manual refresh only.
  async function refreshSlow() {
    setVersionError(null);
    const [versionsRes, updatesRes, libraryRes] = await Promise.allSettled([
      api.engineCheckUpdate(),
      Promise.resolve().then(() => api.engineUpdates()),
      Promise.resolve().then(() => api.libraryScan()),
    ]);
    if (versionsRes.status === "fulfilled") setVersions(versionsRes.value);
    else setVersionError(errorText(versionsRes.reason));
    if (updatesRes.status === "fulfilled") setUpdates(updatesRes.value);
    setLibrary(libraryRes.status === "fulfilled" ? libraryRes.value : []);
    setVersionsLoaded(true);
  }

  useEffect(() => { void refresh(); void refreshSlow(); }, []);

  // Auto-refresh every 10 seconds while on the page.
  useEffect(() => {
    const id = setInterval(() => { void refresh(); }, 10_000);
    return () => clearInterval(id);
  }, []);

  function stopProfile(profile: string) {
    api.engineStop(profile).then(() => { void refresh(); }).catch((e) => setDetectError(errorText(e)));
  }

  function go(page: PageId, anchor?: string) {
    if (!onNavigate) return;
    if (anchor) setJump(page, anchor);
    onNavigate(page);
  }

  function toggle(id: CardId) {
    const next = hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id];
    setHidden(next);
    writeHidden(next);
  }
  const shown = (id: CardId) => !hidden.includes(id);

  // Real started-profile name per engine kind, so Stop targets the actual profile.
  const startedByKind = new Map<string, StartedEngine>();
  for (const s of started) startedByKind.set(s.engine, s);

  const cards: EngineCardData[] = presence ? presence.engines.map((p) => fromPresence(p, health)) : health.map(fromHealth);
  const upCount = cards.filter((c) => c.up).length;
  const rows = versionRows(updates, versions);
  const versionByKind = new Map(rows.map((r) => [r.kind, r]));
  const loadedModels = cards.flatMap((c) => c.models.map((m) => ({ ...m, engine: c.name, kind: c.kind, baseUrl: c.baseUrl })));
  const idle = cards.filter((c) => c.up && c.models.length === 0);
  const ggufs = (library ?? []).filter((f) => !f.mmproj && !f.extra_shard);
  const libraryBytes = ggufs.reduce((a, f) => a + f.size, 0);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Overview"
        title="Dashboard"
        description="Every engine at a glance: what is loaded, which servers are idle, and update status. Click a card to open its section. Refreshes every 10 seconds."
        actions={
          <>
            <Button icon="settings" variant="ghost" aria-expanded={customizing} onClick={() => setCustomizing((c) => !c)}>
              Customize
            </Button>
            <Button icon="refresh" loading={refreshing} onClick={() => { void refresh(); void refreshSlow(); }}>
              {refreshing ? "Refreshing" : "Refresh"}
            </Button>
          </>
        }
      />

      {customizing && (
        <Card as="section" aria-label="Choose dashboard cards">
          <div className="stack" style={{ gap: 8 }}>
            <p className="small muted">Pick the cards to show. The choice is kept on this computer.</p>
            <div className="dash-customize">
              {CARDS.map((c) => (
                <label key={c.id}>
                  <input type="checkbox" checked={shown(c.id)} onChange={() => toggle(c.id)} /> {c.label}
                </label>
              ))}
            </div>
          </div>
        </Card>
      )}

      {detectError && <Notice tone="error">{detectError}</Notice>}
      {versionError && <Notice tone="error">{versionError}</Notice>}

      {shown("engines") && (
        <Section
          title="Engines"
          hint={cards.length ? `${upCount} of ${cards.length} up` : undefined}
          actions={onNavigate && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => go("engines", "engine-status")}>Engine status</Button>}
        >
          {!loaded ? (
            <SkeletonCards count={3} label="Checking engines" />
          ) : cards.length === 0 ? (
            <EmptyState
              icon="engine"
              title="No engines detected"
              action={onNavigate && <Button icon="engine" onClick={() => go("engines", "engine-packages")}>Open Engines</Button>}
            >
              Nothing answers on the usual ports and no engine app is open. Install one from the Engines page (llama.cpp works with any
              GGUF file; LM Studio and Ollama also download models for you), then press Launch on its card. Servers you started elsewhere
              show up here by themselves; add their address in Settings if they use an unusual port.
            </EmptyState>
          ) : (
            <div className="grid-cards">
              {cards.map((c) => {
                const vInfo = versionByKind.get(c.kind);
                const startedFor = startedByKind.get(c.kind);
                const meta = engineMeta(c.kind);
                return (
                  <Card
                    as="article"
                    key={c.key}
                    aria-label={`${c.name} dashboard`}
                    className="package dash-card"
                    onClick={(e: React.MouseEvent) => { if (!(e.target as HTMLElement).closest("button, a")) go("engines", "engine-status"); }}
                  >
                    <div className="package-top">
                      <EngineIcon {...meta} size={44} name={c.name} />
                      <div className="titles">
                        <h3>{c.name}</h3>
                        <div className="row" style={{ marginTop: 6, gap: 6 }}>
                          <Badge tone={c.tone} dot title={c.detail ?? undefined}>{c.label}</Badge>
                          {vInfo?.installed && <Chip>{fmtVersion(vInfo.installed)}</Chip>}
                          {vInfo?.state === "update_available" && vInfo.latest && (
                            <Badge tone="warn" title={`Latest is ${fmtVersion(vInfo.latest)}`}>Update to {fmtVersion(vInfo.latest)}</Badge>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="package-body">
                      {c.detail && <p className="presence-detail small">{c.detail}</p>}
                      {c.up ? (
                        <dl className="dl">
                          <dt>Endpoint</dt>
                          <dd className="mono">{c.baseUrl}</dd>
                          {c.models.map((m) => (
                            <div key={m.id} style={{ display: "contents" }}>
                              <dt>Model</dt>
                              <dd className="truncate" title={m.id}>{m.id}{m.context_length ? <span className="small subtle num"> · {m.context_length.toLocaleString("en-US")} ctx</span> : null}</dd>
                            </div>
                          ))}
                          {c.models.length === 0 && (
                            <>
                              <dt>Model</dt>
                              <dd className="muted">None loaded</dd>
                            </>
                          )}
                          <dt>Health</dt>
                          <dd>
                            {c.responseMs !== null ? (
                              <span className="row" style={{ gap: 6 }}>
                                <Badge tone="ok">Healthy</Badge>
                                <span className="small muted num">{c.responseMs} ms</span>
                              </span>
                            ) : presence ? (
                              <span className="small muted">Answering</span>
                            ) : (
                              <Badge tone="warn">Slow response</Badge>
                            )}
                          </dd>
                        </dl>
                      ) : !c.detail ? (
                        <p className="muted small">Not answering on its usual port.</p>
                      ) : null}
                    </div>

                    <div className="package-foot">
                      {c.up && startedFor && (
                        <Button variant="danger" size="sm" icon="stop" onClick={() => stopProfile(startedFor.profile)}>
                          Stop {c.name}
                        </Button>
                      )}
                      {onNavigate && (
                        <Button size="sm" iconEnd="chevronRight" onClick={() => go("engines", c.up && c.models.length === 0 ? "engine-packages" : "engine-status")}>
                          {c.up && c.models.length === 0 ? "Load a model" : "Go to Engines"}
                        </Button>
                      )}
                      {c.up && !startedFor && <span className="small subtle">Started outside Anvil</span>}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </Section>
      )}

      {shown("loaded") && loaded && (
        <Section
          title="Loaded models"
          hint={loadedModels.length ? `${loadedModels.length} in memory` : undefined}
          actions={onNavigate && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => go("engines", "engine-running")}>Open in Engines</Button>}
        >
          {loadedModels.length === 0 ? (
            <EmptyState icon="models" title="No model is loaded" compact action={onNavigate && <Button size="sm" icon="models" onClick={() => go("engines", "engine-packages")}>Load a model</Button>}>
              {idle.length > 0
                ? `${idle.map((c) => c.name).join(" and ")} ${idle.length === 1 ? "answers" : "answer"} with nothing in memory, so chat and benchmarks have nothing to talk to. Open Models on the engine's card and press Load, or use Run on the Models page.`
                : "Start an engine and load a model: Models on an engine card lists what is downloaded, with Load and Unload."}
            </EmptyState>
          ) : (
            <div className="stack" style={{ gap: 6 }}>
              {loadedModels.map((m) => (
                <div key={`${m.baseUrl}-${m.id}`} className="row" style={{ gap: 8 }}>
                  <EngineIcon {...engineMeta(m.kind)} size={22} name={m.engine} />
                  <Chip accent>{m.id}</Chip>
                  <span className="small subtle">{m.engine}{m.baseUrl ? ` · ${m.baseUrl}` : ""}{m.context_length ? ` · ${m.context_length.toLocaleString("en-US")} ctx` : ""}</span>
                </div>
              ))}
            </div>
          )}
        </Section>
      )}

      {shown("versions") && (
        <Section
          title="Engine versions"
          actions={onNavigate && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => go("engines", "engine-versions")}>Versions and updates</Button>}
        >
          {!versionsLoaded ? (
            <SkeletonCards count={1} lines={3} label="Checking versions" />
          ) : rows.length === 0 ? (
            <EmptyState icon="download" title="No version information yet" compact action={onNavigate && <Button size="sm" onClick={() => go("engines", "engine-versions")}>Open Engines</Button>}>
              Anvil could not read installed or latest versions (offline, or GitHub rate limit). Press Refresh, or check on the Engines page.
            </EmptyState>
          ) : (
            <TableWrap>
              <table>
                <thead>
                  <tr>
                    <th>Engine</th>
                    <th>Installed</th>
                    <th>Latest</th>
                    <th>Status</th>
                    <th><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((v) => {
                    const [tone, text] = VERSION_BADGE[v.state];
                    return (
                      <tr key={v.kind}>
                        <td className="cell-main">{v.name}</td>
                        <td className="mono">{v.installed ?? "none"}</td>
                        <td className="mono" title={v.source ?? undefined}>{v.latest ?? "none"}</td>
                        <td><Badge tone={tone} dot>{text}</Badge></td>
                        <td className="actions">
                          <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                            {onNavigate && v.state === "not_installed" && (
                              <Button size="sm" icon="download" onClick={() => go("engines", "engine-packages")} aria-label={`Install ${v.name}`}>Install</Button>
                            )}
                            {onNavigate && v.state === "update_available" && (
                              <Button size="sm" variant="primary" icon="download" onClick={() => go("engines", "engine-versions")} aria-label={`Update ${v.name}`}>Update</Button>
                            )}
                            {(v.state === "update_available" || v.state === "unknown") && (
                              <a href={v.releaseUrl} target="_blank" rel="noreferrer">Release page</a>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Section>
      )}

      {shown("library") && versionsLoaded && (
        <Section
          title="Model library"
          actions={onNavigate && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => go("models")}>Open Models</Button>}
        >
          {ggufs.length === 0 ? (
            <EmptyState icon="models" title="No model files found" compact action={onNavigate && <Button size="sm" icon="download" onClick={() => go("discover")}>Find a model</Button>}>
              Anvil looks in its own library, the engines' model folders and the folders listed in Settings. Download a GGUF on the
              Discover page, or add the folder where your models already are.
            </EmptyState>
          ) : (
            <Card
              as="article"
              aria-label="Model library summary"
              className="dash-card"
              onClick={() => go("models")}
            >
              <div className="row" style={{ gap: 16 }}>
                <span><strong className="num">{ggufs.length}</strong> <span className="muted">GGUF file{ggufs.length === 1 ? "" : "s"}</span></span>
                <span><strong className="num">{(libraryBytes / 1e9).toFixed(1)}</strong> <span className="muted">GB on disk</span></span>
                <span className="small subtle">Run any of them from the Models page.</span>
              </div>
            </Card>
          )}
        </Section>
      )}

      {hidden.length === CARDS.length && (
        <EmptyState icon="dashboard" title="Every card is hidden" action={<Button onClick={() => { setHidden([]); writeHidden([]); }}>Show all cards</Button>}>
          Use Customize to choose which cards appear here.
        </EmptyState>
      )}
    </div>
  );
}


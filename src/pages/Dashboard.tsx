import { fromData } from "../lib/fromData";
import { tokensText } from "../components/bench/context";
import { useEffect, useState } from "react";
import type { PageId } from "../App";
import { api, ENGINE_NAMES, type EnginePresence, type EngineStatus, type StartedEngine, type UpdateCheck } from "../lib/api";
import { errorText, runName, version as fmtVersion } from "../lib/format";
import { refreshEngines, startingLabel, useEngineStatus } from "../lib/engineStatus";
import { checkEngineUpdates, checkEngineUpdatesOnOpen, useEngineUpdates } from "../lib/engineUpdates";
import Assets from "../components/dashboard/Assets";
import RunReview, { Coverage } from "../components/dashboard/RunReview";
import { activeRun, ambiguousPort, cleanServer, currentTarget, liveServer, modelText, sameLocal } from "../components/dashboard/view";
import { useLocalContext, type Open } from "../components/dashboard/local";
import { setIntent } from "../lib/intents";
import { selectProfileIntent } from "../lib/nav";
import { setJump } from "../lib/jump";
import { ForNewcomers, useExperience } from "../lib/experience";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { presenceTone } from "../components/engines/presence";
import { Badge, Button, Card, Chip, EmptyState, Notice, PageHeader, Section, SkeletonCards, TableWrap, type Tone } from "../components/ui";
import { msg, t } from "../lib/i18n";

/** Dashboard cards the user can hide. */
const CARDS = [
  { id: "engines", label: msg("Engines") },
  { id: "loaded", label: msg("Loaded models") },
  { id: "reviews", label: msg("Saved run review") },
  { id: "profiles", label: msg("Profile file checks") },
  { id: "versions", label: msg("Engine versions") },
  { id: "library", label: msg("Model library") },
] as const;
type CardId = (typeof CARDS)[number]["id"];
const HIDDEN_KEY = "anvil.dashboard.hidden";

const PRIVACY_KEY = "anvil.dashboard.private";
function readPrivacy() {
  try { return localStorage.getItem(PRIVACY_KEY) === "true"; } catch { return false; }
}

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

/** One row of the versions card: the Engines page's update check. */
interface VersionRow { kind: string; name: string; installed: string | null; latest: string | null; state: "update_available" | "held" | "up_to_date" | "not_installed" | "unknown"; releaseUrl: string; source: string | null }

function versionRows(updates: UpdateCheck[]): VersionRow[] {
  return updates.map((u) => ({
    kind: u.kind, name: ENGINE_NAMES[u.kind] ?? t("Engine"), installed: u.installed, latest: u.latest, releaseUrl: u.release_url, source: u.source,
    state: u.state === "update_available" && u.held ? "held" : u.state === "update_available" ? "update_available" : u.state === "up_to_date" ? "up_to_date" : u.state === "not_installed" ? "not_installed" : "unknown",
  }));
}

const VERSION_BADGE: Record<VersionRow["state"], [Tone, string]> = {
  update_available: ["warn", msg("Update available")],
  held: ["neutral", msg("Older version in use, newer one kept")],
  up_to_date: ["ok", msg("Up to date")],
  not_installed: ["neutral", msg("Not installed")],
  unknown: ["neutral", msg("Installed, latest unknown")],
};

/** An engine card: from presence when the backend has it, else from detection. Both come from
 * the shared engine state (src/lib/engineStatus.ts), the same answer the Engines page shows. */
export interface EngineCardData {
  key: string;
  kind: string;
  name: string;
  baseUrl: string | null;
  label: string;
  tone: Tone;
  detail: string | null;
  locked: boolean;
  models: { id: string; context_length: number | null }[];
  up: boolean;
}

function fromPresence(p: EnginePresence): EngineCardData {
  return {
    key: p.base_url ?? `app:${p.kind}`, kind: p.kind, name: ENGINE_NAMES[p.kind], baseUrl: p.base_url, label: p.label, tone: presenceTone(p),
    detail: p.app === "background" ? t("The app is running in the background.") : p.app === "headless" ? t("Running as a service.") :
      p.app === "window_open" ? t("The app window is open.") : null,
    locked: p.server === "locked", models: p.loaded, up: p.server !== "off",
  };
}

function fromDetected(d: EngineStatus): EngineCardData {
  const loaded = d.models.filter((m) => m.loaded && !m.embedding);
  const locked = d.running && !d.models.length && /key|token|401|auth/i.test(d.note ?? "");
  return {
    key: d.base_url, kind: d.kind, name: ENGINE_NAMES[d.kind], baseUrl: d.base_url,
    label: !d.running ? t("Stopped") : locked ? t("Needs an API key") : loaded.length ? t("Model loaded") : t("Server on, no model"),
    tone: !d.running ? "neutral" : loaded.length ? "ok" : "warn",
    detail: null, locked, models: loaded.map((m) => ({ id: m.id, context_length: m.context_length })), up: d.running,
  };
}

/** The engine cards for a snapshot of the shared state. */
export function engineCards(presence: { engines: EnginePresence[] } | null, detected: EngineStatus[] | null): EngineCardData[] {
  return presence ? presence.engines.map(fromPresence) : (detected ?? []).filter((d) => d.running).map(fromDetected);
}

export default function Dashboard({ onNavigate }: { onNavigate?: (p: PageId) => void }) {
  const engines = useEngineStatus();
  const presence = engines.presence;
  const { checks: updates, error: versionError, checking } = useEngineUpdates();
  const local = useLocalContext();
  const [privateView, setPrivateView] = useState(readPrivacy);
  const [stopping, setStopping] = useState(false);
  function togglePrivacy() {
    setPrivateView(!privateView);
    try { localStorage.setItem(PRIVACY_KEY, String(!privateView)); } catch { /* This view only. */ }
  }
  const [actionError, setActionError] = useState<string | null>(null);
  const detectError = actionError ?? engines.error;
  const refreshing = engines.refreshing;
  const loaded = engines.detected !== null;
  const versionsLoaded = updates !== null || !!versionError;
  const unavailable = !!engines.error || refreshing;
  const [hidden, setHidden] = useState<CardId[]>(readHidden);
  const [customizing, setCustomizing] = useState(false);
  const { showGuidance } = useExperience();

  function refresh() {
    setActionError(null);
    void refreshEngines({ force: true });
  }

  // Release checks and local snapshots run independently of the live engine poll.
  useEffect(checkEngineUpdatesOnOpen, []);

  async function stopProfile(server: EngineStatus, owner: StartedEngine) {
    if (unavailable || stopping || privateView || !owner.launch_id || (owner.pid ?? 0) <= 0) return;
    if (!window.confirm(t("Stop {profile} at {base_url}? Active requests may be interrupted.", { profile: owner.profile, base_url: cleanServer(server.base_url) }))) return;
    setStopping(true);
    setActionError(null);
    try {
      // Recheck the local process registry after confirmation. A cached run key
      // can disappear, move to another port or be assigned to another process.
      const found = activeRun(server, await api.enginesStarted(), engines.runs);
      if (!found || found.profile !== owner.profile || found.pid !== owner.pid || found.launch_id !== owner.launch_id) {
        setActionError(t("The running profile changed. Review the current server before stopping it."));
        return;
      }
      const outcome = await api.engineStopConfirmed(owner.profile, owner.launch_id);
      if (!outcome.stopped) setActionError(outcome.message);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setStopping(false);
      void refreshEngines({ force: true });
    }
  }

  const open: Open = onNavigate && ((page, intent) => {
    if (intent) setIntent(page, intent);
    onNavigate(page);
  });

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

  const cards: EngineCardData[] = engineCards(presence, engines.detected);
  const upCount = cards.filter((c) => c.up).length;
  const rows = versionRows(updates ?? []);
  const versionByKind = new Map((checking || versionError ? [] : rows).map((r) => [r.kind, r]));
  const loadedModels = cards.flatMap((c, index) => c.models.map((m, i) => ({ ...m, index, i, engine: c.name, kind: c.kind, baseUrl: c.baseUrl })));
  const idle = cards.filter((c) => c.up && !c.locked && c.models.length === 0);
  const lockedOnly = !idle.length && cards.some((c) => c.locked);
  const snapshots = [
    { label: t("History"), data: local.history, show: shown("reviews") || shown("loaded") },
    { label: t("Library"), data: local.files, show: shown("library") || shown("profiles") },
    { label: t("Profiles"), data: local.profiles, show: shown("profiles") || shown("engines") || shown("library") },
  ].filter((s) => s.show);
  const engineTime = engines.updatedAt && !engines.error ? new Date(engines.updatedAt).toLocaleTimeString() : null;
  const address = (base: string | null, index: number) => privateView ? t("Server {index}", { index: index + 1 }) : cleanServer(base);
  const model = (id: string, index: number, i: number) => privateView ? t("Model {index}.{i}", { index: index + 1, i: i + 1 }) : modelText(id);

  return (
    <div className="page">
      <PageHeader
        title={t("Dashboard")}
        description={showGuidance ? t("Engines refresh every 10 seconds. Refresh to rescan local files, profiles, saved results and available releases.") : undefined}
        actions={
          <>
            <Button variant="ghost" aria-pressed={privateView} onClick={togglePrivacy}>
              {privateView ? t("Show private details") : t("Hide private details")}
            </Button>
            <Button icon="settings" variant="ghost" aria-expanded={customizing} onClick={() => setCustomizing((c) => !c)}>
              {t("Customize")}
            </Button>
            <Button icon="refresh" loading={refreshing} onClick={() => { refresh(); local.reload(); void checkEngineUpdates(true); }}>
              {refreshing ? t("Refreshing") : t("Refresh")}
            </Button>
          </>
        }
      />

      {customizing && (
        <Card as="section" aria-label={t("Choose dashboard cards")}>
          <div className="stack" style={{ gap: 8 }}>
            <p className="small muted">{t("Pick the cards to show. The choice is kept on this computer.")}</p>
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

      {privateView && (
        <Notice>{t("Private details are hidden on Dashboard only. Other pages and the status bar may show identifiers. Reveal details here to stop a server.")}</Notice>
      )}
      {!!snapshots.length && (
        <div className="dash-context small muted" aria-label={t("Last checks")}>
          {(shown("engines") || shown("loaded")) && engineTime && <span>{t("Engines {engineTime}", { engineTime })}</span>}
          {snapshots.map(({ label, data }) => (
            <span key={label}>{label} {data.loading ? t("checking") : data.failed ? t("unavailable") : data.updated}</span>
          ))}
        </div>
      )}
      {snapshots.filter(({ data }) => data.failed).map(({ label, data }) => (
        <Notice key={label} tone="warn">
          {data.updated ? `${t("{label} could not be read. Showing the earlier reading from {updated}.", { label, updated: data.updated })} ` : `${t("{label} could not be read.", { label })} `}
          <Button size="sm" loading={data.loading} onClick={data.retry}>{t("Retry {label}", { label: label.toLowerCase() })}</Button>
        </Notice>
      ))}
      {detectError && <Notice tone="error">
        {engines.error ? t("{detectError} Current server status is unavailable. Any earlier readings may be out of date.", { detectError: privateView ? t("Engine check or action failed.") : detectError }) : privateView ? t("Engine check or action failed.") : detectError}
      </Notice>}
      {versionError && <Notice tone="error">{t("{versionError} Earlier versions may be out of date.", { versionError: privateView ? t("Release check failed.") : versionError })}</Notice>}

      {shown("engines") && (
        <Section
          title={t("Engines")}
          hint={cards.length ? t("{upCount} of {n} up", { upCount, n: cards.length }) : undefined}
          actions={onNavigate && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => go("engines", "engine-status")}>{t("Engine status")}</Button>}
        >
          {!loaded ? (
            <SkeletonCards count={3} label={t("Checking engines")} />
          ) : engines.error && !cards.length ? null : cards.length === 0 ? (
            <EmptyState
              icon="engine"
              title={t("No engines detected")}
              action={onNavigate && <Button icon="engine" onClick={() => go("engines", "engine-packages")}>{t("Open Engines")}</Button>}
            >
              {t("Nothing answers on the usual ports and no engine app is open.")}{" "}
              <ForNewcomers>{t("Install an engine from the Engines page, then press Launch on its card. Servers you started elsewhere show up here by themselves.")}{" "}</ForNewcomers>
              {t("For a server on an unusual port, add its address in Settings.")}
            </EmptyState>
          ) : (
            <div className="grid-cards">
              {cards.map((c, index) => {
                const vInfo = versionByKind.get(c.kind);
                const server = c.up ? liveServer(c.kind, c.baseUrl, engines.detected) : null;
                const startedFor = server && activeRun(server, engines.started, engines.runs);
                const profile = startedFor && local.profiles.ready && local.profiles.rows?.find((p) => p.name === startedFor.profile && p.engine === c.kind);
                const label = c.locked ? t("Needs an API key") : privateView ? (!c.up ? t("Stopped") : c.models.length ? t("Model loaded") : t("Server on, no model")) : fromData(c.label);
                const meta = engineMeta(c.kind);
                // Before the first server answer the app-only card has no address.
                // Use a unique placeholder only for display, never to identify a process.
                const starting = engines.starting.find((st) => st.kind === c.kind &&
                  (st.baseUrl && (c.baseUrl || c.up)
                    ? sameLocal(st.baseUrl, c.baseUrl)
                    : cards.filter((o) => o.kind === c.kind).length === 1));
                return (
                  <Card
                    as="article"
                    key={c.key + index}
                    aria-label={t("{name} dashboard", { name: c.name })}
                    className="package dash-card"
                    onClick={(e: React.MouseEvent) => { if (!(e.target as HTMLElement).closest("button, a")) go("engines", "engine-status"); }}
                  >
                    <div className="package-top">
                      <EngineIcon {...meta} size={32} name={c.name} />
                      <div className="titles">
                        <h3>{c.name}</h3>
                        <div className="row" style={{ marginTop: 6, gap: 6 }}>
                          {starting ? <Badge tone="warn" dot>{t("Starting")}</Badge> : <Badge tone={c.tone} dot>{label}</Badge>}
                          {!privateView && vInfo?.installed && <Chip>{fmtVersion(vInfo.installed)}</Chip>}
                          {!privateView && vInfo?.state === "update_available" && vInfo.latest && (
                            <Badge tone="warn" title={t("Latest is {latest}", { latest: fmtVersion(vInfo.latest) })}>{t("Update to {latest}", { latest: fmtVersion(vInfo.latest) })}</Badge>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="package-body">
                      {!privateView && starting && <p className="presence-detail small" role="status">{startingLabel(starting)}.</p>}
                      {!starting && c.detail && <p className="presence-detail small">{c.detail}</p>}
                      {c.up ? (
                        <dl className="dl">
                          <dt>{t("Endpoint")}</dt>
                          <dd className="mono">{address(c.baseUrl, index)}</dd>
                          {c.models.map((m, i) => (
                            <div key={i} style={{ display: "contents" }}>
                              <dt>{t("Model")}</dt>
                              <dd className="truncate" title={model(m.id, index, i)}>{model(m.id, index, i)}{m.context_length ? <span className="small subtle num">{" · "}{t("{context_length} ctx", { context_length: tokensText(m.context_length) })}</span> : null}</dd>
                            </div>
                          ))}
                          {c.models.length === 0 && (
                            <>
                              <dt>{t("Model")}</dt>
                              <dd className="muted">{c.locked ? t("Unknown") : t("None loaded")}</dd>
                            </>
                          )}
                          {startedFor && (
                            <>
                              <dt>{t("Anvil run")}</dt>
                              <dd>{privateView ? t("Managed") : runName(startedFor.profile)}</dd>
                            </>
                          )}
                          <dt>{t("Health")}</dt>
                          <dd><span className="small muted">{engines.error ? t("Last seen answering") : t("Answering")}</span></dd>
                        </dl>
                      ) : (
                        <p className="muted small">{t("Not answering on its usual port.")}</p>
                      )}
                    </div>

                    <div className="package-foot">
                      {profile && open && <Button size="sm" onClick={() => open("profiles", selectProfileIntent(profile.name))}>{t("Saved profile")}</Button>}
                      {!privateView && startedFor?.launch_id && (startedFor.pid ?? 0) > 0 && server && !starting && (
                        <Button variant="danger" size="sm" icon="stop" disabled={unavailable || stopping} onClick={() => void stopProfile(server, startedFor)}>
                          {t("Stop {name}", { name: c.name })}
                        </Button>
                      )}
                      {onNavigate && (
                        <Button size="sm" iconEnd="chevronRight" onClick={() => go("engines", c.up && !c.locked && c.models.length === 0 ? "engine-packages" : "engine-status")}>
                          {c.up && !c.locked && c.models.length === 0 ? t("Load a model") : t("Go to Engines")}
                        </Button>
                      )}
                      {c.up && !startedFor && <span className="small subtle">{t("No confirmed Anvil run")}</span>}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </Section>
      )}

      {shown("loaded") && loaded && (!engines.error || !!loadedModels.length) && (
        <Section
          title={t("Loaded models")}
          hint={loadedModels.length ? t("{n} in memory", { n: loadedModels.length }) : undefined}
          actions={onNavigate && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => go("engines", "engine-running")}>{t("Open in Engines")}</Button>}
        >
          {!loadedModels.length && lockedOnly ? (
            <EmptyState icon="engine" title={t("Model status unknown")} compact action={onNavigate && <Button size="sm" onClick={() => go("engines", "engine-status")}>{t("Check access")}</Button>}>
              {t("The server needs a key before it can list models.")}
            </EmptyState>
          ) : loadedModels.length === 0 ? (
            <EmptyState icon="models" title={t("No model is loaded")} compact action={onNavigate && <Button size="sm" icon="models" onClick={() => go("engines", "engine-packages")}>{t("Load a model")}</Button>}>
              {idle.length > 0 ? idle.length === 1 ? t("{idle} answers with nothing in memory, so chat and benchmarks have nothing to talk to. Open Models on the engine's card and press Load, or use Run on the Models page.", { idle: idle.map((c) => c.name).join(" and ") }) : t("{idle} answer with nothing in memory, so chat and benchmarks have nothing to talk to. Open Models on the engine's card and press Load, or use Run on the Models page.", { idle: idle.map((c) => c.name).join(" and ") }) : t("Start an engine and load a model. The Models menu on its card lists available downloads.")}
            </EmptyState>
          ) : (
            <Card as="article" aria-label={t("Loaded model history")}>
              <div className="stack">
                <p className="small muted">{t("Matches use engine, local port and public model ID. A matching name cannot confirm the weights or settings.")}</p>
                {loadedModels.map((m, index) => {
                  const server = !engines.error && currentTarget(m.kind, m.baseUrl, m.id, engines.detected);
                  return (
                    <div key={index} className="dash-loaded">
                      <div className="dash-context">
                        <EngineIcon {...engineMeta(m.kind)} size={22} name={m.engine} />
                        <Chip accent>{model(m.id, m.index, m.i)}</Chip>
                        <span className="small subtle">{m.engine}{" · "}{address(m.baseUrl, m.index)}{m.context_length ? ` · ${t("{context_length} ctx", { context_length: tokensText(m.context_length) })}` : ""}</span>
                      </div>
                      <Coverage server={server || null} id={m.id} ambiguous={!!server && ambiguousPort(server, engines.detected)} history={local.history} hidden={privateView} open={open} unavailable={unavailable} />
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
        </Section>
      )}

      {shown("reviews") && <RunReview history={local.history} hidden={privateView} open={open} />}
      <Assets local={local} hidden={privateView} open={open} showProfiles={shown("profiles")} showFiles={shown("library")} />

      {shown("versions") && (
        <Section
          title={t("Engine versions")}
          actions={onNavigate && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => go("engines", "engine-versions")}>{t("Versions and updates")}</Button>}
        >
          {!versionsLoaded ? (
            <SkeletonCards count={1} lines={3} label={t("Checking versions")} />
          ) : rows.length === 0 ? (
            <EmptyState icon="download" title={t("No version information yet")} compact action={onNavigate && <Button size="sm" onClick={() => go("engines", "engine-versions")}>{t("Open Engines")}</Button>}>
              {t("Anvil could not read installed or latest versions (offline, or GitHub rate limit). Press Refresh, or check on the Engines page.")}
            </EmptyState>
          ) : (
            <TableWrap>
              <table>
                <thead>
                  <tr>
                    <th>{t("Engine")}</th>
                    <th>{t("Installed")}</th>
                    <th>{t("Latest")}</th>
                    <th>{t("Status")}</th>
                    <th><span className="sr-only">{t("Actions")}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((v) => {
                    const [tone, text] = VERSION_BADGE[v.state];
                    return (
                      <tr key={v.kind}>
                        <td className="cell-main">{v.name}</td>
                        <td className="mono">{privateView ? t("Hidden") : v.installed ?? t("none")}</td>
                        <td className="mono" title={privateView ? undefined : v.source ?? undefined}>{privateView ? t("Hidden") : v.latest ?? t("none")}</td>
                        <td><Badge tone={checking || versionError ? "neutral" : tone} dot>{checking ? t("Checking") : versionError ? t("Earlier reading") : t(text)}</Badge></td>
                        <td className="actions">
                          <div className="row" style={{ gap: 12, justifyContent: "flex-end" }}>
                            {onNavigate && !checking && !versionError && v.state === "not_installed" && (
                              <Button size="sm" icon="download" onClick={() => go("engines", "engine-packages")} aria-label={t("Install {name}", { name: v.name })}>{t("Install")}</Button>
                            )}
                            {onNavigate && !checking && !versionError && v.state === "update_available" && (
                              <Button size="sm" icon="download" onClick={() => go("engines", "engine-versions")} aria-label={t("Update {name}", { name: v.name })}>{t("Update")}</Button>
                            )}
                            {!privateView && !checking && !versionError && (v.state === "update_available" || v.state === "unknown") && (
                              <a href={v.releaseUrl} target="_blank" rel="noreferrer">{t("Release page")}</a>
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

      {hidden.length === CARDS.length && (
        <EmptyState icon="dashboard" title={t("Every card is hidden")} action={<Button onClick={() => { setHidden([]); writeHidden([]); }}>{t("Show all cards")}</Button>}>
          {t("Use Customize to choose which cards appear here.")}
        </EmptyState>
      )}
    </div>
  );
}


import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, KEPT_ENGINES, type EngineBuild, type EngineKind, type MlxVersionState, type ReleaseSummary, type StrataEngine } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Notice, Section, TableWrap } from "../ui";

// Engine versions side by side (llama.cpp, KoboldCpp, llamafile, llama-swap). An update can drop
// support for a model that worked, so every version stays installed until the user removes it:
// switch the one Anvil launches with one click (rollback), pin a profile to a version on the
// Profiles page, install an older release next to the current one, remove old versions.
// External llama.cpp builds are listed but never removed. Strata keeps its own engine versions
// (Anvil drives `strata components`), and MLX-LM has one install whose version can be picked.
export default function EngineBuilds({ refreshKey = 0, onInstall }: { refreshKey?: number; onInstall?: (kind: EngineKind, tag: string) => void }) {
  const [builds, setBuilds] = useState<Partial<Record<EngineKind, EngineBuild[]>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [strata, setStrata] = useState<StrataEngine[]>([]);
  const [mlx, setMlx] = useState<MlxVersionState | null>(null);

  async function load() {
    // Strata and MLX-LM answer by running their own tools; a failure there hides their part only.
    void api.strataEngines().then((l) => setStrata(l ?? [])).catch(() => setStrata([]));
    void api.mlxVersionState().then(setMlx).catch(() => setMlx(null));
    try {
      const lists = await Promise.all(KEPT_ENGINES.map((k) => api.engineBuilds(k).then((l) => [k, l] as const)));
      setBuilds(Object.fromEntries(lists));
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function strataAction(run: () => Promise<string>) {
    setError(null);
    try {
      setMessage(await run());
      setStrata(await api.strataEngines());
    } catch (e) {
      setError(errorText(e));
    }
  }

  useEffect(() => {
    void load();
  }, [refreshKey]);

  async function use(b: EngineBuild) {
    setError(null);
    try {
      await api.engineBuildUse(b.kind, b.id);
      setMessage(`${ENGINE_NAMES[b.kind]} ${b.tag} is now the version Anvil launches. Pinned profiles keep theirs. Restart running engines to use it.`);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function remove(b: EngineBuild) {
    if (!window.confirm(`Delete ${ENGINE_NAMES[b.kind]} ${b.tag} from ${b.dir}? It was installed by Anvil; the other versions stay.`)) return;
    setError(null);
    try {
      await api.engineBuildRemove(b.kind, b.id);
      setMessage(`Removed ${ENGINE_NAMES[b.kind]} ${b.tag}.`);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  const kinds = KEPT_ENGINES.filter((k) => (builds?.[k]?.length ?? 0) > 0);
  const showMlx = !!mlx?.installed;
  if (builds !== null && kinds.length === 0 && strata.length === 0 && !showMlx && !error) return null;

  return (
    <Section
      title="Engine versions"
      hint="Updates install next to the versions you have, so you can switch back with one click when an update stops running a model. Pin a profile to a llama.cpp, KoboldCpp, llamafile or llama-swap version on the Profiles page."
    >
      <div className="engine-builds stack">
        {error && <Notice tone="error">{error}</Notice>}
        {message && <Notice tone="success">{message}</Notice>}
        {kinds.map((kind) => (
          <div key={kind} className="stack" style={{ gap: 8 }}>
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <h3 style={{ margin: 0 }}>{ENGINE_NAMES[kind]}</h3>
              {onInstall && <OlderVersions kind={kind} have={(builds?.[kind] ?? []).map((b) => b.tag)} onInstall={onInstall} />}
            </div>
            <TableWrap>
              <table aria-label={`${ENGINE_NAMES[kind]} versions`}>
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Folder</th>
                    <th>Status</th>
                    <th><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {(builds?.[kind] ?? []).map((b) => {
                    const pinned = b.pinned_by ?? [];
                    return (
                      <tr key={b.id}>
                        <td className="mono cell-main">{b.tag}</td>
                        <td className="mono small muted">{b.dir}</td>
                        <td>
                          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                            {b.active && <Badge tone="ok" dot>active</Badge>}
                            {!b.managed && <Badge>external</Badge>}
                            {pinned.length > 0 && <Badge tone="accent" title={pinned.join(", ")}>pinned by {pinned.length === 1 ? pinned[0] : `${pinned.length} profiles`}</Badge>}
                          </div>
                        </td>
                        <td className="actions">
                          <div className="row">
                            {!b.active && <Button size="sm" icon="check" onClick={() => void use(b)}>Use {b.tag}</Button>}
                            {!b.active && b.managed && pinned.length === 0 && (
                              <Button size="sm" variant="danger" icon="trash" onClick={() => void remove(b)}>
                                Remove {b.tag}
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          </div>
        ))}
        {strata.length > 0 && (
          <div className="stack" style={{ gap: 8 }}>
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <h3 style={{ margin: 0 }}>Strata engine</h3>
              {strata.some((e) => e.pinned) && (
                <Button size="sm" variant="ghost" icon="refresh" onClick={() => void strataAction(() => api.strataEngineUse("", "newest"))}>
                  Follow updates
                </Button>
              )}
            </div>
            <p className="small muted" style={{ margin: 0 }}>Strata keeps these itself. Picking one holds it until you choose Follow updates; Strata refuses to switch while a model is serving.</p>
            <TableWrap>
              <table aria-label="Strata engine versions">
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Backend</th>
                    <th>Status</th>
                    <th><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {strata.map((e) => (
                    <tr key={`${e.family}/${e.folder}`}>
                      <td className="mono cell-main">{e.version}</td>
                      <td className="mono small muted">{e.backend}</td>
                      <td>
                        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                          {e.active && <Badge tone="ok" dot>active</Badge>}
                          {e.newest && <Badge>newest</Badge>}
                          {e.pinned && <Badge tone="accent">held</Badge>}
                          {e.running && <Badge tone="warn">serving</Badge>}
                          {!e.fits && <Badge tone="bad" title={e.why_not ?? undefined}>not for this computer</Badge>}
                        </div>
                      </td>
                      <td className="actions">
                        <div className="row">
                          {!e.active && e.fits && (
                            <Button size="sm" icon="check" onClick={() => void strataAction(() => api.strataEngineUse(e.family, e.folder))}>Use {e.version}</Button>
                          )}
                          {e.can_delete && (
                            <Button
                              size="sm"
                              variant="danger"
                              icon="trash"
                              onClick={() => {
                                if (window.confirm(`Delete Strata engine ${e.version}? Strata removes it; models and settings stay.`)) void strataAction(() => api.strataEngineRemove(e.family, e.folder));
                              }}
                            >
                              Remove {e.version}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </div>
        )}
        {showMlx && mlx && (
          <div className="stack" style={{ gap: 8 }}>
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <h3 style={{ margin: 0 }}>MLX-LM</h3>
              <div className="row" style={{ gap: 8 }}>
                {mlx.pinned && onInstall && (
                  <Button size="sm" variant="ghost" icon="refresh" onClick={() => onInstall("mlxlm", "latest")}>Follow updates</Button>
                )}
                {mlx.can_choose && onInstall && <OlderVersions kind="mlxlm" have={mlx.installed ? [mlx.installed] : []} onInstall={onInstall} />}
              </div>
            </div>
            <p className="small muted" style={{ margin: 0 }}>
              {`Version ${mlx.installed}`}
              {mlx.pinned ? `, held at ${mlx.pinned} (updates leave it alone)` : ""}
              {". "}
              {mlx.can_choose
                ? "MLX-LM has one install, so picking a version replaces the one you have."
                : "It came from Homebrew, which keeps one version; install it with uv to pick a version."}
            </p>
          </div>
        )}
      </div>
    </Section>
  );
}

// Install an older (or a specific) release next to the current version. The release list is read
// from the engine's GitHub releases only when asked, to spare the API limit.
function OlderVersions({ kind, have: haveTags, onInstall }: { kind: EngineKind; have: string[]; onInstall: (kind: EngineKind, tag: string) => void }) {
  const [releases, setReleases] = useState<ReleaseSummary[] | null>(null);
  const [tag, setTag] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const have = new Set(haveTags);

  async function open() {
    setBusy(true);
    setError(null);
    try {
      const list = await api.engineReleases(kind);
      setReleases(list);
      setTag(list.find((r) => !have.has(r.tag))?.tag ?? "");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (releases === null) {
    return (
      <div className="row" style={{ gap: 8 }}>
        {error && <span className="small" role="alert">{error}</span>}
        <Button size="sm" variant="ghost" icon="download" disabled={busy} onClick={() => void open()}>
          {busy ? "Reading releases…" : `Install another ${ENGINE_NAMES[kind]} version`}
        </Button>
      </div>
    );
  }
  return (
    <div className="row" style={{ gap: 8 }}>
      <select aria-label={`${ENGINE_NAMES[kind]} release to install`} value={tag} onChange={(ev) => setTag(ev.target.value)}>
        {releases.map((r) => (
          <option key={r.tag} value={r.tag} disabled={have.has(r.tag)}>
            {r.tag}
            {r.published_at ? ` (${r.published_at.slice(0, 10)})` : ""}
            {have.has(r.tag) ? " installed" : ""}
          </option>
        ))}
      </select>
      <Button size="sm" icon="download" disabled={!tag || have.has(tag)} onClick={() => onInstall(kind, tag)}>
        Install {tag || "version"}
      </Button>
    </div>
  );
}

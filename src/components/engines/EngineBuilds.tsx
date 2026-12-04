import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, KEPT_ENGINES, type EngineBuild, type EngineKind, type ReleaseSummary } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Notice, Section, TableWrap } from "../ui";

// Engine versions side by side (llama.cpp, KoboldCpp, llamafile, llama-swap). An update can drop
// support for a model that worked, so every version stays installed until the user removes it:
// switch the one Anvil launches with one click (rollback), pin a profile to a version on the
// Profiles page, install an older release next to the current one, remove old versions.
// External llama.cpp builds are listed but never removed.
export default function EngineBuilds({ refreshKey = 0, onInstall }: { refreshKey?: number; onInstall?: (kind: EngineKind, tag: string) => void }) {
  const [builds, setBuilds] = useState<Partial<Record<EngineKind, EngineBuild[]>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function load() {
    try {
      const lists = await Promise.all(KEPT_ENGINES.map((k) => api.engineBuilds(k).then((l) => [k, l] as const)));
      setBuilds(Object.fromEntries(lists));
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
  if (builds !== null && kinds.length === 0 && !error) return null;

  return (
    <Section
      title="Engine versions"
      hint="Updates install next to the versions you have, so you can switch back with one click when an update stops running a model. Pin a profile to a version on the Profiles page."
    >
      <div className="engine-builds stack">
        {error && <Notice tone="error">{error}</Notice>}
        {message && <Notice tone="success">{message}</Notice>}
        {kinds.map((kind) => (
          <div key={kind} className="stack" style={{ gap: 8 }}>
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <h3 style={{ margin: 0 }}>{ENGINE_NAMES[kind]}</h3>
              {onInstall && <OlderVersions kind={kind} installed={builds?.[kind] ?? []} onInstall={onInstall} />}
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
      </div>
    </Section>
  );
}

// Install an older (or a specific) release next to the current version. The release list is read
// from the engine's GitHub releases only when asked, to spare the API limit.
function OlderVersions({ kind, installed, onInstall }: { kind: EngineKind; installed: EngineBuild[]; onInstall: (kind: EngineKind, tag: string) => void }) {
  const [releases, setReleases] = useState<ReleaseSummary[] | null>(null);
  const [tag, setTag] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const have = new Set(installed.map((b) => b.tag));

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

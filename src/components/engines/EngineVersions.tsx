import { useCallback, useEffect, useRef, useState } from "react";
import { api, ENGINE_NAMES, engineMoreApi, type EngineKind, type EngineVersion, type EngineVersions as Versions, type JobProgressEvent, type ReleaseRow } from "../../lib/api";
import { bytes, date, errorText } from "../../lib/format";
import { useTauriEvent } from "../../lib/useTauriEvent";
import { Badge, Button, Modal, Notice, ProgressBar, SkeletonCards, TableWrap } from "../ui";

/** How many releases show before "Show all". */
const FIRST = 8;

/** Several versions of one engine: the ones on this PC (switch, remove) and recent releases to
 *  download, one or many at once. A download never switches: the version in use stays in use. */
export default function EngineVersions({ kind, onClose, onChanged }: { kind: EngineKind; onClose: () => void; onChanged: () => void }) {
  const name = ENGINE_NAMES[kind];
  const [here, setHere] = useState<Versions | null>(null);
  const [releases, setReleases] = useState<ReleaseRow[] | null>(null);
  const [releasesError, setReleasesError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [folder, setFolder] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [job, setJob] = useState<number | null>(null);
  const jobRef = useRef<number | null>(null);
  /** Jobs that ended before their id came back from the command. */
  const ended = useRef(new Map<number, { ok: boolean; message: string }>());

  const load = useCallback(async () => {
    try {
      setHere(await engineMoreApi.versions(kind));
    } catch (e) {
      setError(errorText(e));
    }
  }, [kind]);

  const loadReleases = useCallback(async (force: boolean) => {
    setReleasesError(null);
    try {
      setReleases(await engineMoreApi.releases(kind, force));
    } catch (e) {
      setReleasesError(errorText(e));
    }
  }, [kind]);

  const canDownload = here?.can_download ?? false;
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (canDownload) void loadReleases(false); }, [canDownload, loadReleases]);

  function settle(e: { ok: boolean; message: string }) {
    jobRef.current = null;
    setJob(null);
    setLine(null);
    if (e.ok) {
      setMessage(`Downloaded. ${name} still starts the version marked "In use"; press Use to switch.`);
      setPicked([]);
      setTyped("");
    } else if (e.message.startsWith("stopped")) {
      setMessage(e.message.replace(/^stopped/, "Stopped"));
    } else {
      setError(e.message);
    }
    void load();
    onChanged();
  }
  useTauriEvent<JobProgressEvent>(api.onJobProgress, (e) => {
    if (e.kind === "install" && e.job === jobRef.current) setLine(typeof e.data === "string" ? e.data : null);
  }, []);
  useTauriEvent(api.onJobDone, (e) => {
    if (e.kind !== "install") return;
    if (e.job === jobRef.current) settle(e);
    else ended.current.set(e.job, e);
  }, []);

  async function act(f: () => Promise<string | null>) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      setMessage(await f());
      await load();
      onChanged();
    } catch (e) {
      setError(errorText(e));
      await load();
    } finally {
      setBusy(false);
    }
  }

  const label = (v: EngineVersion) => `${name} ${v.version}`;
  const use = (v: EngineVersion) => act(async () => {
    await engineMoreApi.versionUse(kind, v.id);
    return `Anvil starts ${label(v)} from now on. Restart ${name} if it is running.`;
  });
  const remove = (list: EngineVersion[]) => {
    const what = list.map((v) => v.version).join(", ");
    if (!window.confirm(`Delete ${name} ${what} from this computer? You can download ${list.length === 1 ? "it" : "them"} again here.`)) return;
    void act(async () => {
      await engineMoreApi.versionsRemove(kind, list.map((v) => v.id));
      return `Removed ${name} ${what}.`;
    });
  };

  const have = new Set((here?.versions ?? []).map((v) => v.version));
  const extra = typed.trim();
  const wanted = extra && !picked.includes(extra) ? [...picked, extra] : picked;
  const size = (releases ?? []).filter((r) => wanted.includes(r.tag)).reduce((a, r) => a + (r.size ?? 0), 0);

  async function download() {
    setError(null);
    setMessage(null);
    setLine("Starting");
    try {
      const id = await engineMoreApi.versionsDownload(kind, wanted);
      const early = ended.current.get(id);
      if (early) {
        settle(early);
        return;
      }
      jobRef.current = id;
      setJob(id);
    } catch (e) {
      setLine(null);
      setError(errorText(e));
    }
  }

  const removable = (here?.versions ?? []).filter((v) => v.managed && !v.in_use);
  const shownReleases = showAll ? releases ?? [] : (releases ?? []).slice(0, FIRST);
  const working = line !== null;

  const footer = working ? (
    <div className="row" role="status" aria-label={`Downloading ${name}`} style={{ flex: 1, minWidth: 0 }}>
      <div className="stack" style={{ gap: 4, flex: 1, minWidth: 0 }}>
        <ProgressBar label={`Downloading ${name}`} value={null} />
        <span className="small subtle truncate">{line}</span>
      </div>
      {job !== null && <Button icon="stop" onClick={() => void api.jobCancel(job)}>Stop</Button>}
    </div>
  ) : (
    <>
      <Button variant="ghost" onClick={onClose}>Close</Button>
      {canDownload && (
        <Button variant="primary" icon="download" disabled={wanted.length === 0 || busy} onClick={() => void download()}>
          {wanted.length === 0 ? "Download" : `Download ${wanted.length === 1 ? wanted[0] : `${wanted.length} versions`}${size > 0 ? ` (${bytes(size)})` : ""}`}
        </Button>
      )}
    </>
  );

  return (
    <Modal title={`${name} versions`} onClose={onClose} width={720} footer={footer}>
      <div className="stack engine-versions">
        {error && <Notice tone="error">{error}</Notice>}
        {message && <Notice tone="success">{message}</Notice>}

        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3>On this PC</h3>
          {removable.length > 1 && (
            <Button size="sm" variant="danger" icon="trash" disabled={busy || working} onClick={() => remove(removable)}>Remove the {removable.length} not in use</Button>
          )}
        </div>
        {!here ? (
          !error && <SkeletonCards count={1} lines={2} label="Reading versions" />
        ) : here.versions.length === 0 ? (
          <p className="muted small">None yet.</p>
        ) : (
          <TableWrap>
            <table>
              <thead>
                <tr><th>Version</th><th>Where</th><th><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {here.versions.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <div className="cell-flex">
                        <span className="mono cell-main">{v.version}</span>
                        {v.in_use && <Badge tone="ok" dot>In use</Badge>}
                      </div>
                    </td>
                    <td className="mono small muted path">{v.dir}</td>
                    <td className="actions">
                      <div className="row">
                        {!v.in_use && <Button size="sm" icon="check" disabled={busy} aria-label={`Use ${v.version}`} onClick={() => void use(v)}>Use</Button>}
                        {!v.in_use && v.managed && <Button size="sm" variant="danger" icon="trash" disabled={busy || working} aria-label={`Remove ${v.version}`} onClick={() => remove([v])}>Remove</Button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {kind === "strata" && (
          <p className="small muted">
            Strata keeps each version it installs, and Anvil can start any of them. In a terminal, <code>strata</code> still starts the newest.
            Its installer refuses releases older than the newest it has seen, so older ones cannot be downloaded here.
          </p>
        )}

        {canDownload && (
          <>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h3>Download more</h3>
              <Button size="sm" variant="ghost" icon="refresh" onClick={() => void loadReleases(true)}>Refresh</Button>
            </div>
            {releasesError ? (
              <Notice tone="error">{releasesError}</Notice>
            ) : !releases ? (
              <SkeletonCards count={1} lines={3} label="Reading releases" />
            ) : (
              <TableWrap>
                <table>
                  <thead>
                    <tr><th>Release</th><th>Date</th><th>Size</th><th><span className="sr-only">Notes</span></th></tr>
                  </thead>
                  <tbody>
                    {shownReleases.map((r) => {
                      const got = have.has(r.tag);
                      return (
                        <tr key={r.tag}>
                          <td>
                            <label className="release-pick">
                              <input
                                type="checkbox"
                                checked={picked.includes(r.tag)}
                                disabled={got || r.size === null || working}
                                onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r.tag] : p.filter((t) => t !== r.tag)))}
                              />
                              <span className="mono cell-main">{r.tag}</span>
                              {r.recommended && <Badge tone="accent">{kind === "llamacpp" ? "Recommended" : "Latest"}</Badge>}
                              {got && <Badge>On this PC</Badge>}
                              {r.prerelease && kind !== "llamacpp" && <Badge>Pre-release</Badge>}
                            </label>
                          </td>
                          <td className="small muted">{date(r.published_at)}</td>
                          <td className="small">{r.size === null ? "No build for this PC" : r.size > 0 ? bytes(r.size) : ""}</td>
                          <td className="actions"><a href={r.notes_url} target="_blank" rel="noreferrer" aria-label={`Release notes for ${r.tag}`}>Notes</a></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            )}
            {!showAll && (releases?.length ?? 0) > FIRST && (
              <button type="button" className="link-button small" onClick={() => setShowAll(true)}>Show all {releases!.length}</button>
            )}
            <label className="field">
              <span>An older release, by its name</span>
              <input className="mono" value={typed} disabled={working} spellCheck={false} placeholder={kind === "llamacpp" ? "b11541" : releases?.[releases.length - 1]?.tag ?? ""} onChange={(e) => setTyped(e.target.value)} />
            </label>
          </>
        )}

        {here?.can_add_folder && (
          <form
            className="row engine-versions-folder"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                const n = await engineMoreApi.versionsAddFolder(kind, folder);
                setFolder("");
                return `Found ${n} ${n === 1 ? "version" : "versions"} of ${name} in that folder.`;
              });
            }}
          >
            <label className="field" style={{ flex: 1 }}>
              <span>A folder where you keep {name} yourself</span>
              <input className="mono" value={folder} spellCheck={false} onChange={(e) => setFolder(e.target.value)} />
            </label>
            <Button type="submit" icon="folder" disabled={!folder.trim() || busy}>Add folder</Button>
          </form>
        )}
        {kind === "llamacpp" && <p className="small muted">Builds you compile or unpack yourself: add their folder in Settings.</p>}
      </div>
    </Modal>
  );
}

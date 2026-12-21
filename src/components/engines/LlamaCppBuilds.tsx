import { useEffect, useRef, useState } from "react";
import { api, type LlamaCppBuild } from "../../lib/api";
import { errorText } from "../../lib/format";
import { diskFor } from "../library/downloadCheck";
import { moveTargets } from "../library/MoveModel";
import { Badge, Button, Modal, Notice, Section, TableWrap } from "../ui";

// llama.cpp builds side by side: switch the one Anvil launches with one click (rollback),
// move Anvil-installed builds to another disk (they stay listed and usable) or remove old ones.
// External builds are listed but never moved or removed.
export default function LlamaCppBuilds({ refreshKey = 0 }: { refreshKey?: number }) {
  const [builds, setBuilds] = useState<LlamaCppBuild[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [moving, setMoving] = useState<LlamaCppBuild | null>(null);
  const [dest, setDest] = useState("");
  const [moveJob, setMoveJob] = useState<number | null>(null);
  const jobRef = useRef<number | null>(null);
  const movingRef = useRef<LlamaCppBuild | null>(null);
  movingRef.current = moving;

  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    api
      .onJobDone((e) => {
        if (e.kind !== "move" || e.job !== jobRef.current) return;
        jobRef.current = null;
        setMoveJob(null);
        const b = movingRef.current;
        setMoving(null);
        if (e.ok) {
          setMessage(`Moved llama.cpp ${b?.tag ?? ""} to ${e.value ?? dest}. Its folder was added to your llama.cpp build folders${b?.active ? "; it is still the build Anvil launches" : ""}.`);
          void load();
        } else {
          setError(e.message === "stopped" ? "Stopped. The build is still where it was." : e.message);
        }
      })
      .then((f) => (gone ? f() : (off = f)))
      .catch(() => {});
    return () => {
      gone = true;
      off?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openMove(b: LlamaCppBuild) {
    setError(null);
    setMessage(null);
    setDest("");
    setMoving(b);
    // Suggest the disk with the most free space other than the build's own.
    api
      .hardware()
      .then((hw) => {
        const here = diskFor(hw.disks, b.dir);
        const best = moveTargets(hw.disks).filter((d) => d.mount !== here?.mount).sort((x, y) => y.available_bytes - x.available_bytes)[0];
        if (!best) return;
        const sep = best.mount.includes("\\") || /^[A-Za-z]:/.test(best.mount) ? "\\" : "/";
        const base = best.mount.endsWith(sep) ? best.mount : `${best.mount}${sep}`;
        setDest((cur) => cur || `${base}Anvil${sep}engines${sep}llamacpp`);
      })
      .catch(() => {});
  }

  async function startMove() {
    if (!moving) return;
    setError(null);
    try {
      const id = await api.llamacppMoveBuild(moving.id, dest);
      jobRef.current = id;
      setMoveJob(id);
    } catch (e) {
      setError(errorText(e));
      setMoving(null);
    }
  }

  async function load() {
    try {
      setBuilds(await api.llamacppBuilds());
    } catch (e) {
      setError(errorText(e));
    }
  }

  useEffect(() => {
    void load();
  }, [refreshKey]);

  async function use(b: LlamaCppBuild) {
    setError(null);
    try {
      await api.llamacppSetActive(b.id);
      setMessage(`llama.cpp ${b.tag} is now the build Anvil launches. Restart running engines to use it.`);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function remove(b: LlamaCppBuild) {
    if (!window.confirm(`Delete llama.cpp ${b.tag} from ${b.dir}? It was installed by Anvil; the other builds stay.`)) return;
    setError(null);
    try {
      await api.llamacppRemoveBuild(b.id);
      setMessage(`Removed llama.cpp ${b.tag}.`);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  if (builds !== null && builds.length === 0) return null;

  return (
    <Section title="llama.cpp builds" hint="Updates install next to the current build, so you can switch back with one click. Builds you compile or unpack yourself: add their folder in Settings.">
      <div className="llamacpp-builds">
        {error && <Notice tone="error">{error}</Notice>}
        {message && <Notice tone="success">{message}</Notice>}
        {builds && (
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Build</th>
                  <th>Folder</th>
                  <th>Status</th>
                  <th><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {builds.map((b) => (
                  <tr key={b.id}>
                    <td className="mono cell-main">{b.tag}</td>
                    <td className="mono small muted">{b.dir}</td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        {b.active && <Badge tone="ok" dot>active</Badge>}
                        {!b.managed && <Badge>external</Badge>}
                      </div>
                    </td>
                    <td className="actions">
                      <div className="row">
                        {!b.active && <Button size="sm" icon="check" onClick={() => void use(b)}>Use {b.tag}</Button>}
                        {b.managed && <Button size="sm" icon="folder" onClick={() => openMove(b)}>Move {b.tag}</Button>}
                        {!b.active && b.managed && (
                          <Button size="sm" variant="danger" icon="trash" onClick={() => void remove(b)}>
                            Remove {b.tag}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
      {moving && (
        <Modal
          title={`Move llama.cpp ${moving.tag}`}
          onClose={moveJob !== null ? () => {} : () => setMoving(null)}
          width={540}
          footer={
            moveJob !== null ? (
              <Button variant="secondary" icon="stop" onClick={() => void api.jobCancel(moveJob)}>Stop</Button>
            ) : (
              <>
                <Button variant="ghost" onClick={() => setMoving(null)}>Cancel</Button>
                <Button variant="primary" icon="folder" disabled={!dest.trim()} onClick={() => void startMove()}>Move</Button>
              </>
            )
          }
        >
          <div className="stack small">
            <p style={{ margin: 0, overflowWrap: "anywhere" }}>Now at {moving.dir}. It moves into a folder named {moving.id} inside the folder below, and stays listed here{moving.active ? " and active" : ""}.</p>
            <label className="field">
              <span>Folder</span>
              <input className="mono" value={dest} disabled={moveJob !== null} onChange={(e) => setDest(e.target.value)} spellCheck={false} placeholder={"D:\\Anvil\\engines\\llamacpp"} />
            </label>
            <p className="muted" style={{ margin: 0 }}>Stop engines that use this build first. Once moved, Anvil lists it as an external build, so remove it from that folder yourself when you no longer need it.</p>
            {moveJob !== null && <p className="muted" style={{ margin: 0 }}>Moving…</p>}
          </div>
        </Modal>
      )}
    </Section>
  );
}

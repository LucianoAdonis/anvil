import { t } from "../../lib/i18n";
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
          setMessage(t("Moved llama.cpp {tag} to {dest}. Its folder was added to your llama.cpp build folders{active}.", { tag: b?.tag ?? "", dest: e.value ?? dest, active: b?.active ? t("; it is still the build Anvil launches") : "" }));
          void load();
        } else {
          setError(e.message === "stopped" ? t("Stopped. The build is still where it was.") : e.message);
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
        setDest((cur) => cur || t("{base}Anvil{sep}engines{sep}llamacpp", { base, sep }));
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
      setMessage(t("llama.cpp {tag} is now the build Anvil launches. Restart running engines to use it.", { tag: b.tag }));
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function remove(b: LlamaCppBuild) {
    if (!window.confirm(t("Delete llama.cpp {tag} from {dir}? It was installed by Anvil; the other builds stay.", { tag: b.tag, dir: b.dir }))) return;
    setError(null);
    try {
      await api.llamacppRemoveBuild(b.id);
      setMessage(t("Removed llama.cpp {tag}.", { tag: b.tag }));
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  if (builds !== null && builds.length === 0) return null;

  return (
    <Section title={t("llama.cpp builds")} hint={t("Updates install next to the current build, so you can switch back with one click. Builds you compile or unpack yourself: add their folder in Settings.")}>
      <div className="llamacpp-builds">
        {error && <Notice tone="error">{error}</Notice>}
        {message && <Notice tone="success">{message}</Notice>}
        {builds && (
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>{t("Build")}</th>
                  <th>{t("Folder")}</th>
                  <th>{t("Status")}</th>
                  <th><span className="sr-only">{t("Actions")}</span></th>
                </tr>
              </thead>
              <tbody>
                {builds.map((b) => (
                  <tr key={b.id}>
                    <td className="mono cell-main">{b.tag}</td>
                    <td className="mono small muted">{b.dir}</td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        {b.active && <Badge tone="ok" dot>{t("active")}</Badge>}
                        {!b.managed && <Badge>{t("external")}</Badge>}
                      </div>
                    </td>
                    <td className="actions">
                      <div className="row">
                        {!b.active && <Button size="sm" icon="check" onClick={() => void use(b)}>{t("Use {tag}", { tag: b.tag })}</Button>}
                        {b.managed && <Button size="sm" icon="folder" onClick={() => openMove(b)}>{t("Move {tag}", { tag: b.tag })}</Button>}
                        {!b.active && b.managed && (
                          <Button size="sm" variant="danger" icon="trash" onClick={() => void remove(b)}>
                            {t("Remove {tag}", { tag: b.tag })}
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
          title={t("Move llama.cpp {tag}", { tag: moving.tag })}
          onClose={moveJob !== null ? () => {} : () => setMoving(null)}
          width={540}
          footer={
            moveJob !== null ? (
              <Button variant="secondary" icon="stop" onClick={() => void api.jobCancel(moveJob)}>{t("Stop")}</Button>
            ) : (
              <>
                <Button variant="ghost" onClick={() => setMoving(null)}>{t("Cancel")}</Button>
                <Button variant="primary" icon="folder" disabled={!dest.trim()} onClick={() => void startMove()}>{t("Move")}</Button>
              </>
            )
          }
        >
          <div className="stack small">
            <p style={{ margin: 0, overflowWrap: "anywhere" }}>{moving.active ? t("Now at {dir}. It moves into a folder named {id} inside the folder below, and stays listed here and active.", { dir: moving.dir, id: moving.id }) : t("Now at {dir}. It moves into a folder named {id} inside the folder below, and stays listed here.", { dir: moving.dir, id: moving.id })}</p>
            <label className="field">
              <span>{t("Folder")}</span>
              <input className="mono" value={dest} disabled={moveJob !== null} onChange={(e) => setDest(e.target.value)} spellCheck={false} placeholder={"D:\\Anvil\\engines\\llamacpp"} />
            </label>
            <p className="muted" style={{ margin: 0 }}>{t("Stop engines that use this build first. Once moved, Anvil lists it as an external build, so remove it from that folder yourself when you no longer need it.")}</p>
            {moveJob !== null && <p className="muted" style={{ margin: 0 }}>{t("Moving…")}</p>}
          </div>
        </Modal>
      )}
    </Section>
  );
}

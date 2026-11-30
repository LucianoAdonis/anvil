import { useEffect, useState } from "react";
import { api, type AdoptCandidate, type AdoptMode, type AdoptStatus } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";

const STATUS: Record<AdoptStatus, [string, string]> = {
  ready: ["pill ok", "ready"],
  in_library: ["pill", "in the library"],
  conflict: ["pill bad", "different file in the library"],
  duplicate: ["pill warn", "second copy"],
  other_drive: ["pill", "other drive"],
};

// Adopt the folders engines already use (LM Studio, C:\ai\models, extra folders) into the
// Anvil library without copying: a verified hard link in the library, or, after confirmation,
// a move into the library with a hard link put back.
export default function AdoptFolders({ onAdopted }: { onAdopted?: () => void }) {
  const [plan, setPlan] = useState<AdoptCandidate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});
  const [hashes, setHashes] = useState<Record<string, string>>({});

  async function load() {
    setError(null);
    try {
      setPlan(await api.libraryAdoptPlan());
    } catch (e) {
      setError(errorText(e));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function adoptOne(c: AdoptCandidate, mode: AdoptMode, confirmed: boolean): Promise<boolean> {
    try {
      const o = await api.libraryAdopt(c.path, mode, confirmed);
      setResults((r) => ({ ...r, [c.path]: o.verified ? (mode === "link" ? "linked into the library (verified)" : "moved and linked back (verified)") : "done, not verified" }));
      return true;
    } catch (e) {
      setResults((r) => ({ ...r, [c.path]: errorText(e) }));
      return false;
    }
  }

  async function adopt(c: AdoptCandidate, mode: AdoptMode) {
    let confirmed = false;
    if (mode === "move_and_link_back") {
      confirmed = window.confirm(
        `Move ${c.file_name} into the Anvil library and put a hard link back in ${c.root}?\n\n` +
          "The move is a rename on the same drive (no copy). The engine keeps finding the file at its old path. If the link back fails, the move is undone.",
      );
      if (!confirmed) return;
    }
    setBusy(c.path);
    await adoptOne(c, mode, confirmed);
    setBusy(null);
    onAdopted?.();
    await load();
  }

  async function adoptAll() {
    const ready = (plan ?? []).filter((c) => c.status === "ready");
    if (!window.confirm(`Add ${ready.length} files to the library with hard links? Nothing in the engine folders changes.`)) return;
    setBusy("all");
    for (const c of ready) await adoptOne(c, "link", false);
    setBusy(null);
    onAdopted?.();
    await load();
  }

  async function hash(c: AdoptCandidate) {
    setHashes((h) => ({ ...h, [c.path]: "hashing..." }));
    try {
      const sha = await api.libraryHash(c.path);
      setHashes((h) => ({ ...h, [c.path]: sha }));
    } catch (e) {
      setHashes((h) => ({ ...h, [c.path]: errorText(e) }));
    }
  }

  const ready = (plan ?? []).filter((c) => c.status === "ready");
  const readyBytes = ready.reduce((n, c) => n + c.size, 0);
  const roots = [...new Set((plan ?? []).map((c) => c.root))];

  return (
    <section className="adopt">
      <h2>Engine folders</h2>
      <p className="lead">
        Bring the models engines already keep into the Anvil library without a second copy. A hard link makes the same file
        appear in both places; nothing is copied and nothing is deleted.
      </p>
      {error && <div className="notice error">{error}</div>}
      <div className="toolbar">
        <button className="primary" onClick={() => void adoptAll()} disabled={busy !== null || ready.length === 0}>
          {busy === "all" ? "Linking..." : `Add ${ready.length} to the library`}
        </button>
        <button onClick={() => void load()}>Rescan folders</button>
      </div>
      {plan === null ? (
        <p className="muted">Scanning engine folders...</p>
      ) : plan.length === 0 ? (
        <p className="muted">Every model is already in the library.</p>
      ) : (
        <>
          <p className="muted">{`${ready.length} files (${bytes(readyBytes)}) can join the library without copying.`}</p>
          {roots.map((root) => (
            <div key={root}>
              <h3 className="mono">{root}</h3>
              <table>
                <thead>
                  <tr>
                    <th>File</th>
                    <th className="num">Size</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {plan
                    .filter((c) => c.root === root)
                    .map((c) => (
                      <tr key={c.path} aria-label={c.path}>
                        <td>
                          {c.file_name}
                          <div className="muted mono">{c.repo ?? c.path}</div>
                          {hashes[c.path] && <div className="muted mono">sha256 {hashes[c.path]}</div>}
                          {results[c.path] && <div className="muted">{results[c.path]}</div>}
                        </td>
                        <td className="num mono">{bytes(c.size)}</td>
                        <td>
                          <span className={STATUS[c.status][0]}>{STATUS[c.status][1]}</span>
                        </td>
                        <td>
                          {c.status === "ready" && (
                            <>
                              <button onClick={() => void adopt(c, "link")} disabled={busy !== null}>
                                Link {c.file_name}
                              </button>{" "}
                              <button onClick={() => void adopt(c, "move_and_link_back")} disabled={busy !== null}>
                                Move {c.file_name}
                              </button>{" "}
                            </>
                          )}
                          <button onClick={() => void hash(c)}>Hash {c.file_name}</button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ))}
          <p className="muted">
            Second copies and files on another drive stay where they are; the Duplicates list below can link identical copies
            after checking them byte for byte.
          </p>
        </>
      )}
    </section>
  );
}

import { useEffect, useState } from "react";
import { api, type AdoptCandidate, type AdoptMode, type AdoptStatus } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { Badge, Button, Card, EmptyState, Icon, Notice, Skeleton, TableWrap, type Tone } from "../ui";

const STATUS: Record<AdoptStatus, [Tone, string]> = {
  ready: ["ok", "ready"],
  in_library: ["neutral", "in the library"],
  conflict: ["bad", "different file in the library"],
  duplicate: ["warn", "second copy"],
  other_drive: ["neutral", "other drive"],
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
    <section className="adopt stack-lg">
      <div>
        <div className="section-head">
          <h2>Engine folders</h2>
          <div className="actions">
            <Button icon="refresh" onClick={() => void load()}>Rescan folders</Button>
            <Button variant="primary" icon="link" onClick={() => void adoptAll()} disabled={busy !== null || ready.length === 0} loading={busy === "all"}>
              {busy === "all" ? "Linking..." : `Add ${ready.length} to the library`}
            </Button>
          </div>
        </div>
        <p className="muted" style={{ maxWidth: "80ch" }}>
          Bring the models engines already keep into the Anvil library without a second copy. A hard link makes the same file
          appear in both places; nothing is copied and nothing is deleted.
        </p>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {plan === null ? (
        <div className="stack" role="status" aria-label="Scanning engine folders...">
          <Skeleton height={44} style={{ borderRadius: 11 }} />
          <Skeleton height={120} style={{ borderRadius: 13 }} />
        </div>
      ) : plan.length === 0 ? (
        <EmptyState icon="check" title="Nothing to adopt" compact>Every model is already in the library.</EmptyState>
      ) : (
        <>
          <Notice tone={ready.length ? "info" : "success"}>{`${ready.length} files (${bytes(readyBytes)}) can join the library without copying.`}</Notice>
          {roots.map((root) => (
            <Card key={root} flush>
              <div className="cell-flex" style={{ padding: "12px 14px", borderBottom: "1px solid var(--line)" }}>
                <span className="stat-icon"><Icon name="folder" size={15} /></span>
                <h3 className="mono">{root}</h3>
              </div>
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      <th>File</th>
                      <th className="num">Size</th>
                      <th>Status</th>
                      <th><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan
                      .filter((c) => c.root === root)
                      .map((c) => (
                        <tr key={c.path} aria-label={c.path}>
                          <td>
                            <div className="cell-main">{c.file_name}</div>
                            <div className="cell-sub mono">{c.repo ?? c.path}</div>
                            {hashes[c.path] && <div className="cell-sub mono">sha256 {hashes[c.path]}</div>}
                            {results[c.path] && <div className="small muted">{results[c.path]}</div>}
                          </td>
                          <td className="num">{bytes(c.size)}</td>
                          <td>
                            <Badge tone={STATUS[c.status][0]}>{STATUS[c.status][1]}</Badge>
                          </td>
                          <td className="actions">
                            <div className="row">
                              {c.status === "ready" && (
                                <>
                                  <Button size="sm" icon="link" aria-label={`Link ${c.file_name}`} onClick={() => void adopt(c, "link")} disabled={busy !== null}>
                                    Link
                                  </Button>
                                  <Button size="sm" aria-label={`Move ${c.file_name}`} onClick={() => void adopt(c, "move_and_link_back")} disabled={busy !== null}>
                                    Move
                                  </Button>
                                </>
                              )}
                              <Button size="sm" variant="ghost" aria-label={`Hash ${c.file_name}`} onClick={() => void hash(c)}>
                                Hash
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </TableWrap>
            </Card>
          ))}
          <p className="small subtle">
            Second copies and files on another drive stay where they are; the Duplicates list below can link identical copies
            after checking them byte for byte.
          </p>
        </>
      )}
    </section>
  );
}

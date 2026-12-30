import { msg, t } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { api, type AdoptCandidate, type AdoptMode, type AdoptStatus } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { Badge, Button, Card, EmptyState, Icon, Notice, Skeleton, TableWrap, type Tone } from "../ui";

const STATUS: Record<AdoptStatus, [Tone, string]> = {
  ready: ["ok", msg("ready")],
  in_library: ["neutral", msg("in the library")],
  conflict: ["bad", msg("different file in the library")],
  duplicate: ["warn", msg("second copy")],
  other_drive: ["neutral", msg("other drive")],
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
      setResults((r) => ({ ...r, [c.path]: o.verified ? (mode === "link" ? t("linked into the library (verified)") : t("moved and linked back (verified)")) : t("done, not verified") }));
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
        t("Move {file_name} into the Anvil library and put a hard link back in {root}?\n\n", { file_name: c.file_name, root: c.root }) +
          t("The move is a rename on the same drive (no copy). The engine keeps finding the file at its old path. If the link back fails, the move is undone."),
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
    if (!window.confirm(t("Add {ready} files to the library with hard links? Nothing in the engine folders changes.", { ready: ready.length }))) return;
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
          <h2>{t("Engine folders")}</h2>
          <div className="actions">
            <Button icon="refresh" onClick={() => void load()}>{t("Rescan folders")}</Button>
            <Button variant="primary" icon="link" onClick={() => void adoptAll()} disabled={busy !== null || ready.length === 0} loading={busy === "all"}>
              {busy === "all" ? t("Linking...") : t("Add {ready} to the library", { ready: ready.length })}
            </Button>
          </div>
        </div>
        <p className="muted" style={{ maxWidth: "80ch" }}>
          {t("Bring the models engines already keep into the Anvil library without a second copy. A hard link makes the same file appear in both places; nothing is copied and nothing is deleted.")}
        </p>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {plan === null ? (
        <div className="stack" role="status" aria-label={t("Scanning engine folders...")}>
          <Skeleton height={44} />
          <Skeleton height={120} />
        </div>
      ) : plan.length === 0 ? (
        <EmptyState icon="check" title={t("Nothing to adopt")} compact>{t("Every model is already in the library.")}</EmptyState>
      ) : (
        <>
          <Notice tone={ready.length ? "info" : "success"}>{ready.length === 1 ? t("1 file ({size}) can join the library without copying.", { size: bytes(readyBytes) }) : t("{ready} files ({readyBytes}) can join the library without copying.", { ready: ready.length, readyBytes: bytes(readyBytes) })}</Notice>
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
                      <th>{t("File")}</th>
                      <th className="num">{t("Size")}</th>
                      <th>{t("Status")}</th>
                      <th><span className="sr-only">{t("Actions")}</span></th>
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
                            {hashes[c.path] && <div className="cell-sub mono">{t("sha256 {path}", { path: hashes[c.path] })}</div>}
                            {results[c.path] && <div className="small muted">{results[c.path]}</div>}
                          </td>
                          <td className="num">{bytes(c.size)}</td>
                          <td>
                            <Badge tone={STATUS[c.status][0]}>{t(STATUS[c.status][1])}</Badge>
                          </td>
                          <td className="actions">
                            <div className="row">
                              {c.status === "ready" && (
                                <>
                                  <Button size="sm" icon="link" aria-label={t("Link {file_name}", { file_name: c.file_name })} onClick={() => void adopt(c, "link")} disabled={busy !== null}>
                                    {t("Link")}
                                  </Button>
                                  <Button size="sm" aria-label={t("Move {file_name}", { file_name: c.file_name })} onClick={() => void adopt(c, "move_and_link_back")} disabled={busy !== null}>
                                    {t("Move")}
                                  </Button>
                                </>
                              )}
                              <Button size="sm" variant="ghost" aria-label={t("Hash {file_name}", { file_name: c.file_name })} onClick={() => void hash(c)}>
                                {t("Hash")}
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
            {t("Second copies and files on another drive stay where they are; the Duplicates list below can link identical copies after checking them byte for byte.")}
          </p>
        </>
      )}
    </section>
  );
}

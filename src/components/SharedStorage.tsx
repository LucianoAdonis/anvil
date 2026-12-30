import { t } from "../lib/i18n";
import { useEffect, useState } from "react";
import { api, type DuplicateGroup, type LinkOutcome } from "../lib/api";
import { bytes, errorText } from "../lib/format";
import { Badge, Button, Card, EmptyState, Icon, Notice, Skeleton } from "./ui";

// Shared storage: one copy of each model, linked wherever an engine needs it.
export default function SharedStorage() {
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, string>>({});
  const [links, setLinks] = useState<LinkOutcome[] | null>(null);
  const [linking, setLinking] = useState(false);

  async function load() {
    setError(null);
    try {
      setGroups(await api.libraryDuplicates());
    } catch (e) {
      setError(errorText(e));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function dedupe(g: DuplicateGroup) {
    const [keep, ...copies] = g.paths;
    const ok = window.confirm(
      (copies.length === 1 ? t("Keep {keep} and replace 1 other copy with a hard link?", { keep }) : t("Keep {keep} and replace {copies} other copies with hard links?", { keep, copies: copies.length })) + "\n\n" +
        t("Each copy is checked byte for byte (SHA-256) first; a file that differs is left alone."),
    );
    if (!ok) return;
    setBusy(g.file_name);
    const messages: string[] = [];
    for (const dup of copies) {
      try {
        await api.libraryDedupe(keep, dup);
        messages.push(t("linked {dup}", { dup }));
      } catch (e) {
        messages.push(`${dup}: ${errorText(e)}`);
      }
    }
    setDone((d) => ({ ...d, [g.file_name]: messages.join("; ") }));
    setBusy(null);
    await load();
  }

  async function linkAll() {
    setLinking(true);
    setError(null);
    try {
      setLinks(await api.libraryLinkAll());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLinking(false);
    }
  }

  const total = (groups ?? []).reduce((n, g) => n + g.wasted_bytes, 0);
  const linked = links?.filter((l) => l.mode && l.mode !== "existing").length ?? 0;
  const existing = links?.filter((l) => l.mode === "existing").length ?? 0;
  const failed = links?.filter((l) => l.error).length ?? 0;

  return (
    <section className="stack-lg">
      <div>
        <div className="section-head">
          <h2>{t("Shared storage")}</h2>
          <div className="actions">
            <Button icon="refresh" onClick={() => void load()}>{t("Rescan")}</Button>
            <Button variant="primary" icon="link" loading={linking} onClick={linkAll}>
              {linking ? t("Linking...") : t("Link library into LM Studio")}
            </Button>
          </div>
        </div>
        <p className="muted" style={{ maxWidth: "80ch" }}>
          {t("Keep one copy of every model. Engines that read a folder (LM Studio) get hard links to the Anvil library, so a 20 GB file never takes 40 GB. llama.cpp reads the library directly.")}
        </p>
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {links && (
        <Notice tone={failed ? "warn" : "success"}>
          <p>{t("{linked} linked, {existing} already there, {failed} failed", { linked, existing, failed })}</p>
          {links
            .filter((l) => l.error)
            .map((l) => (
              <p key={l.target} className="small mono" style={{ marginTop: 4 }}>
                {l.source}: {l.error}
              </p>
            ))}
        </Notice>
      )}

      {groups === null ? (
        <div className="stack" role="status" aria-label={t("Looking for duplicates")}>
          <span className="sr-only">{t("Looking for duplicates...")}</span>
          <Skeleton height={80} />
          <Skeleton height={140} />
        </div>
      ) : groups.length === 0 ? (
        <EmptyState icon="check" title={t("Nothing to free")}>
          {t("No duplicate models found. Every model is stored once.")}
        </EmptyState>
      ) : (
        <>
          <Card className="row" style={{ gap: 16, flexWrap: "nowrap" }}>
            <span className="stat-icon warn"><Icon name="disk" size={20} /></span>
            <div style={{ flex: 1 }}>
              <p className="big-num">{t("Save {total}", { total: bytes(total) })}</p>
              <p className="muted">{t("These models are stored more than once. Linking the copies frees the space and keeps every path working.")}</p>
            </div>
          </Card>
          <div className="grid-cards">
            {groups.map((g) => (
              // A row: the file and what linking frees | its copies | the action.
              <Card as="article" key={g.file_name + g.size} aria-label={g.file_name} className="dup-card">
                <div className="card-head" style={{ alignItems: "flex-start" }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <h3 style={{ overflowWrap: "anywhere" }}>{g.file_name}</h3>
                    <p className="small muted num">
                      {t("{size} each, {paths} copies, {wasted_bytes} to free", { size: bytes(g.size), paths: g.paths.length, wasted_bytes: bytes(g.wasted_bytes) })}
                    </p>
                  </div>
                </div>
                <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0, gap: 6 }}>
                  {g.paths.map((p, i) => (
                    <li key={p} className="path-row">
                      <span className="truncate">{p}</span>
                      {i === 0 ? <Badge tone="ok">{t("keep")}</Badge> : <Badge>{t("link")}</Badge>}
                    </li>
                  ))}
                </ul>
                <div className="card-foot">
                  <Button icon="link" loading={busy === g.file_name} onClick={() => void dedupe(g)} disabled={busy !== null}>
                    {busy === g.file_name ? t("Checking and linking...") : t("Link copies")}
                  </Button>
                  {done[g.file_name] && <span className="small muted truncate">{done[g.file_name]}</span>}
                </div>
              </Card>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

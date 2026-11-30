import { useEffect, useState } from "react";
import { api, type DuplicateGroup, type LinkOutcome } from "../lib/api";
import { bytes, errorText } from "../lib/format";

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
      `Keep ${keep} and replace ${copies.length} other cop${copies.length === 1 ? "y" : "ies"} with hard links?\n\n` +
        "Each copy is checked byte for byte (SHA-256) first; a file that differs is left alone.",
    );
    if (!ok) return;
    setBusy(g.file_name);
    const messages: string[] = [];
    for (const dup of copies) {
      try {
        await api.libraryDedupe(keep, dup);
        messages.push(`linked ${dup}`);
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
    <section>
      <h2>Shared storage</h2>
      <p className="lead">
        Keep one copy of every model. Engines that read a folder (LM Studio) get hard links to the Anvil library, so a
        20 GB file never takes 40 GB. llama.cpp reads the library directly.
      </p>
      {error && <div className="notice error">{error}</div>}

      <div className="toolbar">
        <button className="primary" onClick={linkAll} disabled={linking}>
          {linking ? "Linking..." : "Link library into LM Studio"}
        </button>
        <button onClick={() => void load()}>Rescan</button>
      </div>
      {links && (
        <div className="notice">
          <p>{`${linked} linked, ${existing} already there, ${failed} failed`}</p>
          {links
            .filter((l) => l.error)
            .map((l) => (
              <p key={l.target} className="muted mono">
                {l.source}: {l.error}
              </p>
            ))}
        </div>
      )}

      {groups === null ? (
        <p className="muted">Looking for duplicates...</p>
      ) : groups.length === 0 ? (
        <p className="muted">No duplicate models found. Every model is stored once.</p>
      ) : (
        <>
          <p className="big">{`Save ${bytes(total)}`}</p>
          <p className="muted">These models are stored more than once. Linking the copies frees the space and keeps every path working.</p>
          <div className="cards">
            {groups.map((g) => (
              <article key={g.file_name + g.size} className="card" aria-label={g.file_name}>
                <h3>{g.file_name}</h3>
                <p className="muted">
                  {bytes(g.size)} each, {g.paths.length} copies, {bytes(g.wasted_bytes)} to free
                </p>
                <ul>
                  {g.paths.map((p, i) => (
                    <li key={p} className="mono">
                      {p}
                      {i === 0 && <span className="pill ok"> keep</span>}
                    </li>
                  ))}
                </ul>
                <button onClick={() => void dedupe(g)} disabled={busy !== null}>
                  {busy === g.file_name ? "Checking and linking..." : "Link copies"}
                </button>
                {done[g.file_name] && <p className="muted">{done[g.file_name]}</p>}
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

// Companion models: models for character chat between adults, ranked for this computer.
// The person picks a reply style and a chat length; anvil-core library::companion does the ranking
// and returns the reason for every point. Data and rule: docs/COMPANIONS.md.
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import type { CompanionMatch, CompanionRequest, CompanionStyle, CompanionView, Disk, DownloadItem } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { Badge, Button, Chip, EmptyState, Notice, SegmentedControl, SkeletonCards } from "../ui";
import RunModelButton from "../engines/RunModelButton";
import DownloadConfirm from "../library/DownloadConfirm";
import { downloadWarning, FIT_BADGE, type DownloadWarning } from "../library/downloadCheck";

const STYLES: { id: CompanionStyle; label: string }[] = [
  { id: "texting", label: "Short, like texting" },
  { id: "balanced", label: "Balanced" },
  { id: "prose", label: "Long narration" },
];

const CONTEXTS: { tokens: number; label: string }[] = [
  { tokens: 8192, label: "Normal (8K context)" },
  { tokens: 16384, label: "Long (16K context)" },
  { tokens: 32768, label: "Very long (32K context)" },
];

/** How many matches show before "Show all". */
const FIRST = 3;

const keyOf = (m: CompanionMatch) => `${m.model.id}/${m.quant.label}`;

function samplerText(m: CompanionMatch): string | null {
  const s = m.model.sampler;
  if (!s) return null;
  const parts = [
    s.temperature != null ? `temperature ${s.temperature}` : null,
    s.top_p != null ? `top_p ${s.top_p}` : null,
    s.top_k != null ? `top_k ${s.top_k}` : null,
    s.min_p != null ? `min_p ${s.min_p}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
}

function MatchCard({ match, best, state, onDownload }: {
  match: CompanionMatch;
  best: boolean;
  state: "idle" | "queued" | "done";
  onDownload: (match: CompanionMatch) => void;
}) {
  const { model: m, quant: q } = match;
  const fit = FIT_BADGE[match.fit];
  const headId = `companion-${m.id}`;
  const sampler = samplerText(match);
  return (
    <article className="card hub-card spec-card" aria-labelledby={headId}>
      <div className="hub-main">
        <header className="hub-head">
          <div style={{ minWidth: 0, flex: 1 }}>
            <h3 id={headId}>{m.name}</h3>
            <p className="small muted">{[m.publisher, m.kind === "roleplay" ? "tuned for roleplay" : null, m.released ? `released ${m.released}` : null].filter(Boolean).join(" · ")}</p>
          </div>
          {best && <Badge tone="accent">Best match</Badge>}
        </header>

        {m.license.commercial !== "yes" && (
          <Notice tone="warn">
            {m.license.note}{" "}
            {m.license.url && <a href={m.license.url} target="_blank" rel="noreferrer">Model page</a>}
          </Notice>
        )}

        <div className="spec-lists">
          {m.good_at.length > 0 && (
            <div>
              <h4 className="list-label">Good at</h4>
              <ul className="small">{m.good_at.map((g) => <li key={g}>{g}</li>)}</ul>
            </div>
          )}
          {m.limits.length > 0 && (
            <div>
              <h4 className="list-label">Limits</h4>
              <ul className="small muted">{m.limits.map((g) => <li key={g}>{g}</li>)}</ul>
            </div>
          )}
        </div>

        <details className="hub-options">
          <summary>Why this rank: {match.score} points</summary>
          <ul className="small" aria-label={`Points for ${m.name}`}>
            {match.reasons.map((r) => <li key={r.text}>{r.text}{r.points > 0 && <span className="num"> (+{r.points})</span>}</li>)}
          </ul>
          {m.evidence.length > 0 && (
            <>
              <h4 className="list-label">Sources</h4>
              <ul className="small muted">
                {m.evidence.map((e) => (
                  <li key={e.text}>
                    {e.kind === "opinion" ? "Opinion: " : e.kind === "author_claim" ? "Author's claim: " : ""}{e.text}{" "}
                    (<a href={e.url} target="_blank" rel="noreferrer">source</a>{e.as_of ? `, ${e.as_of}` : ""})
                  </li>
                ))}
              </ul>
            </>
          )}
          {sampler && <p className="small subtle">Publisher settings: {sampler}.</p>}
        </details>
      </div>

      <ul className="quants" aria-label={`${m.name} download`}>
        <li className="quant-row">
          <Chip accent>{q.label}</Chip>
          <span className="num small">{bytes(q.bytes)}</span>
          <Badge tone={fit.tone}>{fit.text}</Badge>
          <span className="spacer" />
          {state === "done" ? (
            <>
              <Badge tone="ok">Downloaded</Badge>
              <RunModelButton target={{ path: null, file_name: q.path.split("/").pop() ?? q.path, name: null }} label={`${m.name} ${q.label}`} />
            </>
          ) : state === "queued" ? (
            <Badge tone="accent" dot>Downloading</Badge>
          ) : (
            <Button size="sm" icon="download" aria-label={`Download ${m.name} ${q.label}`} onClick={() => onDownload(match)}>
              Download
            </Button>
          )}
        </li>
      </ul>
    </article>
  );
}

export default function CompanionModels({ disk }: { disk: Disk | null }) {
  const [view, setView] = useState<CompanionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [revision, setRevision] = useState(0);
  const [style, setStyle] = useState<CompanionStyle>("balanced");
  const [context, setContext] = useState(CONTEXTS[0].tokens);
  const [commercialOnly, setCommercialOnly] = useState(false);
  const [showAll, setShowAll] = useState(false);
  // "<model id>/<quant label>" -> download queue item id.
  const [queued, setQueued] = useState<Record<string, string>>({});
  const [done, setDone] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<{ match: CompanionMatch; warning: DownloadWarning } | null>(null);

  useEffect(() => {
    let live = true;
    const request: CompanionRequest = { style, context_tokens: context, commercial_only: commercialOnly };
    api.companionMatches(request)
      .then((v) => { if (live) { setView(v); setError(null); } })
      .catch((e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [style, context, commercialOnly, revision]);

  // Follow the download queue. The ref lets the listener, registered once, see new downloads.
  const queuedRef = useRef(queued);
  useEffect(() => { queuedRef.current = queued; }, [queued]);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    api.onDownloads((items: DownloadItem[]) => {
      const next = { ...queuedRef.current };
      let changed = false;
      for (const [key, id] of Object.entries(queuedRef.current)) {
        const item = items.find((i) => i.id === id);
        if (item?.state === "done") setDone((d) => new Set(d).add(key));
        else if (item?.state === "failed") setError(`Download failed: ${item.error || "unknown error"}`);
        else if (item?.state !== "cancelled") continue;
        delete next[key];
        changed = true;
      }
      if (changed) { queuedRef.current = next; setQueued(next); }
    })
      .then((fn) => { if (cancelled) fn(); else unlisten = fn; })
      .catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  const download = async (match: CompanionMatch) => {
    const key = keyOf(match);
    if (queuedRef.current[key]) return;
    setError(null);
    try {
      // The SHA-256 is read from Hugging Face's listing when the download starts.
      const item = await api.downloadEnqueue({ repo: match.model.gguf.repo, path: match.quant.path, sha256: null, size: match.quant.bytes });
      queuedRef.current = { ...queuedRef.current, [key]: item.id };
      setQueued(queuedRef.current);
      setNotice(`Downloading ${match.model.name} ${match.quant.label}. Pause, resume or cancel it on the Models page.`);
    } catch (e) {
      if (errorText(e).includes("already in the library")) setDone((d) => new Set(d).add(key));
      else setError(`Download failed: ${errorText(e)}`);
    }
  };

  /** Ask first when the model spills to RAM or does not fit on the disk. */
  const ask = (match: CompanionMatch) => {
    const budget = view ? { vramBytes: view.vram_bytes, ramBytes: view.ram_bytes, unified: view.unified } : null;
    const warning = downloadWarning({ name: `${match.model.name} ${match.quant.label}`, bytes: match.quant.bytes, fit: match.fit, budget, disk });
    if (warning) setConfirm({ match, warning });
    else void download(match);
  };

  const refresh = async () => {
    setRefreshing(true);
    setNotice(null);
    try {
      const info = await api.companionRefresh();
      setNotice(`Companion list ${info.version} (${info.models} models, updated ${info.updated}).`);
      setRevision((v) => v + 1);
    } catch (e) {
      setError(`Could not refresh the companion list: ${errorText(e)}`);
    } finally {
      setRefreshing(false);
    }
  };

  const all = view?.matches ?? [];
  const shown = showAll ? all : all.slice(0, FIRST);

  return (
    <div className="spec">
      <div className="spec-cats">
        <SegmentedControl<CompanionStyle> label="Reply style" options={STYLES} value={style} onChange={setStyle} />
      </div>

      <section className="filter-bar" aria-label="Companion match options">
        <label className="inline">
          Chat length
          <select aria-label="Chat length" value={context} onChange={(e) => setContext(Number(e.target.value))}>
            {CONTEXTS.map((c) => <option key={c.tokens} value={c.tokens}>{c.label}</option>)}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={commercialOnly} onChange={(e) => setCommercialOnly(e.target.checked)} />
          Commercial use OK
        </label>
        <Button icon="refresh" loading={refreshing} onClick={refresh}>{refreshing ? "Refreshing..." : "Refresh list"}</Button>
      </section>

      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}

      {view && (
        <section className="hub-guide" aria-label="How companion models are matched">
          <p>
            <strong>{all.length} {all.length === 1 ? "match" : "matches"}</strong>
            {" · "}{view.unified
              ? `${bytes(view.vram_bytes + view.ram_bytes)} unified memory (${bytes(view.vram_bytes)} GPU share)`
              : `${bytes(view.vram_bytes)} GPU memory · ${bytes(view.ram_bytes)} RAM`}
            {" · "}list updated {view.updated}
          </p>
          <p className="muted">
            For character chat between adults, in Ember or any app that connects to your engine. With an engine on this computer, the chat stays here.
          </p>
          <details className="hub-options">
            <summary>How models are ranked</summary>
            <p>Points come from memory fit, published test scores, the reply style and the file's precision. The weights are Anvil's judgment, not a measurement, and Anvil has not run these models itself.</p>
            <p>The test scores come from AI judges, which often disagree with people. Try two models with the same character before you settle.</p>
            <p>Small models do not reliably refuse what they should. The chat app has to enforce its own rules.</p>
          </details>
        </section>
      )}

      {view && all.length === 0 && (
        <EmptyState icon="search" title="No companion model fits these options">
          Pick a shorter chat length or turn off a filter.
        </EmptyState>
      )}

      <div className="grid-cards hub-cards">
        {shown.map((m, i) => (
          <MatchCard
            key={keyOf(m)}
            match={m}
            best={i === 0}
            state={m.downloaded || done.has(keyOf(m)) ? "done" : queued[keyOf(m)] ? "queued" : "idle"}
            onDownload={ask}
          />
        ))}
      </div>
      {all.length > FIRST && (
        <Button variant="ghost" onClick={() => setShowAll((v) => !v)}>
          {showAll ? `Show the top ${FIRST}` : `Show all ${all.length}`}
        </Button>
      )}

      {!view && !error && <SkeletonCards count={3} lines={4} label="Loading companion models" />}

      {confirm && (
        <DownloadConfirm
          warning={confirm.warning}
          onCancel={() => setConfirm(null)}
          onConfirm={() => { const { match } = confirm; setConfirm(null); void download(match); }}
        />
      )}
    </div>
  );
}

// Specialized models: open models that do one job (images, OCR, speech, embeddings, vision,
// code completion, translation and classification), shown on Discover beside the general list.
// Data and rules: docs/SPECIALIZED.md. Downloads go through the download queue.
import { getLang, msg, t } from "../../lib/i18n";
import { FromData, fromData } from "../../lib/fromData";
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import type { DownloadItem, FitLabel, SpecializedEntry, SpecializedFilter, SpecializedModel, SpecializedView } from "../../lib/api";
import { bytes, errorText, num } from "../../lib/format";
import { Badge, Button, Chip, EmptyState, Icon, Notice, SegmentedControl, SkeletonCards, type Tone } from "../ui";

const FIT_TEXT: Record<FitLabel, { tone: Tone; text: string }> = {
  fits: { tone: "ok", text: msg("Fits your GPU") },
  tight: { tone: "warn", text: msg("Tight fit") },
  offload: { tone: "warn", text: msg("Runs with CPU or RAM") },
  too_big: { tone: "bad", text: msg("Too big for this PC") },
};

const LICENSE_TONE: Record<string, { tone: Tone; text: string }> = {
  yes: { tone: "ok", text: msg("Commercial use OK") },
  restricted: { tone: "warn", text: msg("Commercial use restricted") },
  no: { tone: "bad", text: msg("Non-commercial") },
};

function paramsText(m: SpecializedModel): string | null {
  if (m.params_b == null) return null;
  return m.params_b < 1 ? t("{params_b}M params", { params_b: Math.round(m.params_b * 1000) }) : t("{toFixed}B params", { toFixed: Number(m.params_b.toFixed(1)) });
}

function vramText(m: SpecializedModel): string {
  const v = m.vram;
  const precision = v.precision ? t(" at {precision}", { precision: v.precision }) : "";
  const need = v.gb != null ? t("About {gb} GB of VRAM{precision}", { gb: v.gb, precision }) : t("Memory need not published");
  return v.cpu_ok ? t("{need}; also runs on the CPU", { need }) : need;
}

/** A step that is a command line (starts with a lowercase program name) shows in monospace. */
function isCommand(step: string): boolean {
  return /^[a-z0-9_./-]+(\s|$)/.test(step) && !/^[a-z]+ (the|a|an|it|to|your)\b/i.test(step);
}

function hfUrl(repo: string): string {
  return `https://huggingface.co/${repo}`;
}

/** One model card. */
function SpecializedCard({ entry, state, onDownload }: {
  entry: SpecializedEntry;
  state: (label: string) => "idle" | "queued" | "done";
  onDownload: (entry: SpecializedEntry, label: string) => void;
}) {
  const m = entry.model;
  const fit = FIT_TEXT[entry.fit];
  const lic = LICENSE_TONE[m.license.commercial] ?? LICENSE_TONE.restricted;
  const headId = `spec-${m.id}`;
  const facts = [m.publisher, paramsText(m), m.released ? t("released {released}", { released: m.released }) : null].filter(Boolean).join(" · ");
  const pop = m.popularity;
  return (
    // A row: what the model is, how to run it and its licence | its downloads.
    <article className="card hub-card spec-card" aria-labelledby={headId}>
      <div className="hub-main">
      <header className="hub-head">
        <div style={{ minWidth: 0, flex: 1 }}>
          <h3 id={headId}>{m.name}</h3>
          <p className="small muted">{facts}</p>
        </div>
      </header>

      <div className="chips">
        <Badge tone={fit.tone} dot>{t(fit.text)}</Badge>
        <Badge tone={lic.tone} title={m.license.id}>{t(lic.text)}</Badge>
        {m.tasks.slice(0, 4).map((task) => <Badge key={task} tone="accent">{task.replace(/-/g, " ")}</Badge>)}
      </div>

      <p className="small spec-summary"><FromData text={m.summary} /></p>

      {m.license.commercial !== "yes" && (
        <Notice tone="warn">
          <strong>{m.license.id.replace(/^LicenseRef-/, "")}:</strong> {m.license.note && <FromData text={m.license.note} />}{" "}
          {m.license.url && <a href={m.license.url} target="_blank" rel="noreferrer">{t("Read the license")}</a>}
        </Notice>
      )}

      <div className="spec-lists">
        {m.good_at.length > 0 && (
          <div>
            <h4 className="list-label">{t("Good at")}</h4>
            <ul className="small" lang="en">{m.good_at.map((g) => <li key={g}>{g}</li>)}</ul>
          </div>
        )}
        {m.limits.length > 0 && (
          <div>
            <h4 className="list-label">{t("Limits")}</h4>
            <ul className="small muted" lang="en">{m.limits.map((g) => <li key={g}>{g}</li>)}</ul>
          </div>
        )}
      </div>

      <p className="small subtle" title={m.vram.source ?? undefined}>
        <Icon name="memory" size={13} /> {vramText(m)}.{m.vram.note && <> <FromData text={m.vram.note} /></>}
      </p>

      <div className="spec-run" role="group" aria-label={t("How to run {name}", { name: m.name })}>
        <h4 className="list-label">{t("How to run")}</h4>
        {m.run.map((r, i) => (
          <details key={r.runtime} open={i === 0}>
            <summary>
              <Icon name="play" size={12} /> {r.runtime}
            </summary>
            <ol className="small" lang="en">{r.steps.map((s, j) => <li key={j}>{isCommand(s) ? <code className="mono">{s}</code> : s}</li>)}</ol>
            {r.url && <p className="small"><a href={r.url} target="_blank" rel="noreferrer" aria-label={t("{name} project page", { name: r.runtime })}>{t("Project page")}</a></p>}
          </details>
        ))}
      </div>

      <div className="hub-foot">
        <p className="small subtle">
          {pop.hf_downloads_30d != null ? t("{hf_downloads_30d} downloads in 30 days", { hf_downloads_30d: num(pop.hf_downloads_30d) }) : t("Download count not published")}
          {pop.likes != null ? t(", {likes} likes", { likes: num(pop.likes) }) : ""}{" "}
          (<a href={pop.source_url} target="_blank" rel="noreferrer">{t("Hugging Face, as of {as_of}", { as_of: pop.as_of })}</a>)
        </p>
        {m.links.length > 0 && (
          <p className="small" lang="en">
            {m.links.map((l, i) => (
              <span key={l.url}>{i > 0 && " · "}<a href={l.url} target="_blank" rel="noreferrer">{l.label}</a></span>
            ))}
          </p>
        )}
        {m.notes && <p className="small subtle"><FromData text={m.notes} /></p>}
      </div>
      </div>

      {m.downloads.length > 0 ? (
        <ul className="quants" aria-label={t("{name} downloads", { name: m.name })}>
          {entry.options.map((o) => {
            const d = m.downloads.find((x) => x.label === o.label);
            if (!d) return null;
            const st = o.downloaded ? "done" : state(o.label);
            const ofit = FIT_TEXT[o.fit];
            return (
              <li className="quant-row" key={o.label} title={d.note ?? undefined}>
                <Chip accent>{o.label}</Chip>
                <span className="num small">{bytes(o.bytes)}{d.files.length > 1 ? t(" in {files} files", { files: d.files.length }) : ""}</span>
                <Badge tone={ofit.tone}>{t(ofit.text)}</Badge>
                <span className="spacer" />
                {st === "done" ? (
                  <Badge tone="ok">{t("Downloaded")}</Badge>
                ) : st === "queued" ? (
                  <Badge tone="accent" dot>{t("Queued")}</Badge>
                ) : o.downloadable ? (
                  <Button size="sm" icon="download" aria-label={t("Download {name} {label}", { name: m.name, label: o.label })} onClick={() => onDownload(entry, o.label)}>
                    {t("Download")}
                  </Button>
                ) : (
                  <a className="small" href={hfUrl(d.repo)} target="_blank" rel="noreferrer">
                    {d.gated ? t("Gated: get it on Hugging Face") : t("Get it on Hugging Face")} <Icon name="external" size={12} />
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="small muted">
          {t("No single-file download.")}{" "}
          {m.run[0]?.url && (
            <a href={m.run[0].url} target="_blank" rel="noreferrer">
              {t("Set it up with {runtime}", { runtime: m.run[0].runtime })} <Icon name="external" size={12} />
            </a>
          )}
        </p>
      )}

    </article>
  );
}

export default function SpecializedModels() {
  const [view, setView] = useState<SpecializedView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [fitsOnly, setFitsOnly] = useState(false);
  const [commercialOnly, setCommercialOnly] = useState(false);
  // "<model id>/<option label>" -> download queue item ids.
  const [queued, setQueued] = useState<Record<string, string[]>>({});
  const [done, setDone] = useState<Set<string>>(new Set());

  const filter: SpecializedFilter = {
    category: category === "all" ? null : category,
    fits_only: fitsOnly,
    commercial_only: commercialOnly,
    query: query.trim() || null,
  };
  const filterKey = JSON.stringify(filter);

  useEffect(() => {
    let live = true;
    api.specializedModels(JSON.parse(filterKey) as SpecializedFilter)
      .then((v) => { if (live) { setView(v); setError(null); } })
      .catch((e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [filterKey]);

  // Follow the download queue: an option is done when all of its items are.
  const queuedRef = useRef(queued);
  useEffect(() => { queuedRef.current = queued; }, [queued]);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    api.onDownloads((items: DownloadItem[]) => {
      const byId = new Map(items.map((i) => [i.id, i]));
      const next = { ...queuedRef.current };
      let changed = false;
      for (const [key, ids] of Object.entries(queuedRef.current)) {
        const states = ids.map((id) => byId.get(id)?.state);
        const failed = ids.map((id) => byId.get(id)).find((i) => i && (i.state === "failed" || i.state === "cancelled"));
        if (failed) {
          setError(t("Download failed: {state}", { state: failed.error || failed.state }));
          delete next[key];
          changed = true;
        } else if (states.length > 0 && states.every((s) => s === "done")) {
          setDone((d) => new Set(d).add(key));
          delete next[key];
          changed = true;
        }
      }
      if (changed) {
        queuedRef.current = next;
        setQueued(next);
      }
    })
      .then((fn) => { if (cancelled) fn(); else unlisten = fn; })
      .catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  const download = async (entry: SpecializedEntry, label: string) => {
    const d = entry.model.downloads.find((x) => x.label === label);
    if (!d) return;
    const key = `${entry.model.id}/${label}`;
    try {
      const ids: string[] = [];
      for (const f of d.files) {
        try {
          const item = await api.downloadEnqueue({ repo: d.repo, path: f.path, sha256: null, size: f.bytes });
          ids.push(item.id);
        } catch (e) {
          // A file shared with another option (a VAE, an mmproj) may already be there.
          if (!errorText(e).includes("already in the library")) throw e;
        }
      }
      if (ids.length === 0) {
        setDone((prev) => new Set(prev).add(key));
        return;
      }
      setQueued((prev) => ({ ...prev, [key]: ids }));
      setNotice(ids.length === 1 ? t("Queued 1 file for {name}. Progress is on the Models page, under Downloads.", { name: entry.model.name }) : t("Queued {n} files for {name}. Progress is on the Models page, under Downloads.", { n: ids.length, name: entry.model.name }));
    } catch (e) {
      setError(t("Download failed: {why}", { why: errorText(e) }));
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    setNotice(null);
    try {
      const info = await api.specializedRefresh();
      setNotice(t("Specialized list {version} ({models} models, updated {updated}).", { version: info.version, models: info.models, updated: info.updated }));
      setView(await api.specializedModels(filter));
      setError(null);
    } catch (e) {
      setError(t("Could not refresh the specialized list: {why}", { why: errorText(e) }));
    } finally {
      setRefreshing(false);
    }
  };

  const total = (view?.counts ?? []).reduce((n, [, c]) => n + c, 0);
  const options = [
    { id: "all", label: t("All"), count: total },
    ...(view?.categories ?? []).map((c) => ({ id: c.id, label: fromData(c.label), count: view?.counts.find(([id]) => id === c.id)?.[1] ?? 0 })),
  ];
  const stateOf = (id: string) => (label: string) => {
    const key = `${id}/${label}`;
    return done.has(key) ? "done" : queued[key] ? "queued" : "idle";
  };
  const groups = (view?.categories ?? [])
    .map((c) => ({ cat: c, entries: (view?.entries ?? []).filter((e) => e.model.category === c.id) }))
    .filter((g) => g.entries.length > 0);

  return (
    <div className="spec">
      <div className="spec-cats">
        <SegmentedControl label={t("Job")} options={options} value={category} onChange={setCategory} />
      </div>

      <section className="filter-bar" aria-label={t("Specialized filters")}>
        <div className="search">
          <Icon name="search" size={16} />
          <input
            type="search"
            placeholder={t("Search by name or job (ocr, tts, fim...)")}
            aria-label={t("Search specialized models")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <label className="check">
          <input type="checkbox" checked={fitsOnly} onChange={(e) => setFitsOnly(e.target.checked)} />
          {t("Fits my PC")}
        </label>
        <label className="check">
          <input type="checkbox" checked={commercialOnly} onChange={(e) => setCommercialOnly(e.target.checked)} />
          {t("Commercial use OK")}
        </label>
        <Button icon="refresh" loading={refreshing} onClick={refresh}>{refreshing ? t("Refreshing...") : t("Refresh list")}</Button>
      </section>

      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}

      {view && view.entries.length === 0 && (
        <EmptyState icon="search" title={t("No specialized models match")}>
          {t("Pick another job, clear the search, or turn off a filter.")}
        </EmptyState>
      )}

      {view && getLang() !== "en" && <p className="small muted">{t("The details of each model are in English.")}</p>}

      {groups.map((g) => (
        <section key={g.cat.id} className="spec-group" aria-labelledby={`spec-cat-${g.cat.id}`}>
          <div className="spec-group-head">
            <h2 id={`spec-cat-${g.cat.id}`}>{fromData(g.cat.label)}</h2>
            <span className="small muted"><FromData text={g.cat.description} /></span>
          </div>
          <div className="grid-cards hub-cards">
            {g.entries.map((e) => (
              <SpecializedCard key={e.model.id} entry={e} state={stateOf(e.model.id)} onDownload={download} />
            ))}
          </div>
        </section>
      ))}

      {!view && !error && <SkeletonCards count={4} lines={5} label={t("Loading specialized models")} />}
    </div>
  );
}

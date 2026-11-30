// Discover: the Model Hub. Popular local models with GGUF downloads, a fit badge per quant, and
// an intelligence bar against frontier models (Artificial Analysis Intelligence Index).
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { FitLabel, FrontierModel, HubEntry, HubFilter, HubSort, HubView, JobDoneEvent } from "../lib/api";
import { bytes, errorText } from "../lib/format";

const STRENGTHS = ["coding", "reasoning", "chat", "vision", "tools"];

const SORTS: { id: HubSort; label: string }[] = [
  { id: "intelligence", label: "Intelligence" },
  { id: "size", label: "Size" },
  { id: "popularity", label: "Popularity" },
  { id: "newest", label: "Newest" },
];

const FIT_TEXT: Record<FitLabel, { cls: string; text: string }> = {
  fits: { cls: "ok", text: "Fits your GPU" },
  tight: { cls: "warn", text: "Tight fit" },
  offload: { cls: "warn", text: "Needs RAM offload" },
  too_big: { cls: "bad", text: "Too big for this PC" },
};

function score(f: FrontierModel | HubEntry["model"] | undefined): number | null {
  return f?.scores.aa_intelligence?.value ?? null;
}

function paramsText(m: HubEntry["model"]): string {
  if (m.params_b == null) return "size unknown";
  const total = Number(m.params_b.toFixed(1));
  return m.active_params_b != null ? `${total}B total, ${m.active_params_b}B active (MoE)` : `${total}B dense`;
}

function contextText(n: number): string {
  return n >= 1_000_000 ? `${Math.round(n / 1_048_576)}M` : `${Math.round(n / 1024)}K`;
}

/** One labelled bar on a 0..scale axis. */
function ScoreBar({ label, value, scale, reference }: { label: string; value: number | null; scale: number; reference?: boolean }) {
  const width = value == null ? 0 : Math.max(0, Math.min(100, (value / scale) * 100));
  return (
    <div className={`score-row${reference ? " reference" : ""}`}>
      <span className="score-label">{label}</span>
      <div className="bar" role="meter" aria-label={`${label} index score`} aria-valuemin={0} aria-valuemax={scale} aria-valuenow={value ?? 0}>
        <span style={{ width: `${width}%`, opacity: reference ? 0.55 : 1 }} />
      </div>
      <span className="score-value mono">{value == null ? "n/a" : value.toFixed(1)}</span>
    </div>
  );
}

export default function Discover() {
  const [view, setView] = useState<HubView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [query, setQuery] = useState("");
  const [fitsOnly, setFitsOnly] = useState(false);
  const [strength, setStrength] = useState("");
  const [license, setLicense] = useState("");
  const [sort, setSort] = useState<HubSort>("intelligence");
  const [reference, setReference] = useState("");

  // Download state keyed by "<model id>/<quant label>": job ids still running.
  const [jobs, setJobs] = useState<Record<string, number[]>>({});
  const [done, setDone] = useState<Set<string>>(new Set());

  const filter: HubFilter = {
    fits_only: fitsOnly,
    strength: strength || null,
    license: license || null,
    query: query.trim() || null,
    sort,
    reference: reference || null,
  };
  const filterKey = JSON.stringify(filter);

  useEffect(() => {
    let live = true;
    api.hubModels(JSON.parse(filterKey) as HubFilter)
      .then((v) => { if (live) { setView(v); setError(null); } })
      .catch((e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [filterKey]);

  // Mirror for the job-done listener, which is registered once.
  const jobsRef = useRef(jobs);
  useEffect(() => { jobsRef.current = jobs; }, [jobs]);

  useEffect(() => {
    let unsub: (() => void) | null = null;
    api.onJobDone((e: JobDoneEvent) => {
      if (e.kind !== "download") return;
      const key = Object.keys(jobsRef.current).find((k) => jobsRef.current[k].includes(e.job));
      if (!key) return;
      const rest = jobsRef.current[key].filter((id) => id !== e.job);
      if (!e.ok) setError(`Download failed: ${e.message || "unknown error"}`);
      else if (rest.length === 0) setDone((d) => new Set(d).add(key));
      // Update the ref at once: several shards can finish before the next render.
      const next = { ...jobsRef.current };
      if (e.ok && rest.length > 0) next[key] = rest;
      else delete next[key];
      jobsRef.current = next;
      setJobs(next);
    }).then((fn) => { unsub = fn; });
    return () => unsub?.();
  }, []);

  const refresh = async () => {
    setRefreshing(true);
    setNotice(null);
    try {
      const info = await api.hubRefresh();
      setNotice(`Model list ${info.version} (${info.models} models, updated ${info.updated}).`);
      setView(await api.hubModels(filter));
      setError(null);
    } catch (e) {
      setError(`Could not refresh the model list: ${errorText(e)}`);
    } finally {
      setRefreshing(false);
    }
  };

  const download = async (entry: HubEntry, label: string) => {
    const quant = entry.model.gguf.quants.find((q) => q.label === label);
    if (!quant) return;
    const key = `${entry.model.id}/${label}`;
    try {
      const ids: number[] = [];
      for (const f of quant.files) ids.push(await api.hfDownload(entry.model.gguf.repo, f.path, null));
      setJobs((prev) => ({ ...prev, [key]: ids }));
    } catch (e) {
      setError(`Download failed: ${errorText(e)}`);
    }
  };

  const ref = view?.frontier.find((f) => f.id === view.reference) ?? view?.frontier[0];
  const refScore = score(ref);
  const indexScores = [...(view?.frontier ?? []).map(score), ...(view?.entries ?? []).map((e) => score(e.model))]
    .filter((v): v is number => v != null);
  const scale = Math.max(10, Math.ceil(Math.max(0, ...indexScores) / 10) * 10);
  const indexLabel = view ? `${view.index.name}, as of ${view.updated}` : "";
  const topLocal = (view?.entries ?? []).filter((e) => score(e.model) != null)
    .sort((a, b) => (score(b.model) ?? 0) - (score(a.model) ?? 0)).slice(0, 3);

  return (
    <div className="page">
      <h1 className="big">Discover</h1>
      <p className="lead">
        Popular open models you can run on this PC, with ready downloads and how they compare with frontier models such as Claude.
      </p>

      <section className="toolbar" aria-label="Filters">
        <input
          type="search"
          placeholder="Search models"
          aria-label="Search models"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="row">
          <input type="checkbox" checked={fitsOnly} onChange={(e) => setFitsOnly(e.target.checked)} />
          Fits my PC
        </label>
        <label className="row">
          Strength
          <select aria-label="Strength" value={strength} onChange={(e) => setStrength(e.target.value)}>
            <option value="">Any</option>
            {STRENGTHS.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
          </select>
        </label>
        <label className="row">
          License
          <select aria-label="License" value={license} onChange={(e) => setLicense(e.target.value)}>
            <option value="">Any</option>
            <option value="permissive">Permissive (Apache 2.0, MIT)</option>
          </select>
        </label>
        <label className="row">
          Sort
          <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as HubSort)}>
            {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
        <label className="row">
          Compare with
          <select aria-label="Compare with" value={reference || view?.reference || ""} onChange={(e) => setReference(e.target.value)}>
            {(view?.frontier ?? []).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        <button onClick={refresh} disabled={refreshing}>{refreshing ? "Refreshing..." : "Refresh list"}</button>
      </section>

      {error && <div className="notice error" role="alert">{error}</div>}
      {notice && <div className="notice">{notice}</div>}

      {view && (
        <section className="card" aria-labelledby="hub-compare">
          <h2 id="hub-compare">Local vs frontier</h2>
          <p className="muted">
            <a href={view.index.url} target="_blank" rel="noreferrer">{indexLabel}</a> ({view.index.version}).
            Higher is smarter; scale 0 to {scale}.
          </p>
          <figure className="score-chart">
            {view.frontier.map((f) => (
              <ScoreBar key={f.id} label={f.name} value={score(f)} scale={scale} reference />
            ))}
            {topLocal.map((e) => (
              <ScoreBar key={e.model.id} label={e.model.name} value={score(e.model)} scale={scale} />
            ))}
          </figure>
        </section>
      )}

      {view && view.entries.length === 0 && (
        <div className="empty-state">
          <p className="big">No models match these filters</p>
          <p>Clear a filter or turn off "Fits my PC".</p>
        </div>
      )}

      {view && view.entries.length > 0 && (
        <div className="cards hub-cards">
          {view.entries.map((entry) => {
            const m = entry.model;
            const s = m.scores.aa_intelligence;
            const fit = FIT_TEXT[entry.best_fit];
            return (
              <article className="card hub-card" key={m.id} aria-labelledby={`hub-${m.id}`}>
                <header>
                  <h3 id={`hub-${m.id}`}>{m.name}</h3>
                  <p className="muted">
                    {m.family} · {m.publisher} · {paramsText(m)} · {contextText(m.context)} context
                  </p>
                  <div className="row">
                    <span className={`pill ${fit.cls}`}>{fit.text}</span>
                    <span className="pill neutral" title="License">{m.license.replace(/^LicenseRef-/, "")}</span>
                    {m.strengths.map((st) => <span key={st} className="pill neutral">{st}</span>)}
                  </div>
                </header>

                <div className="hub-score">
                  {s ? (
                    <>
                      <ScoreBar label={m.name} value={s.value} scale={scale} />
                      {ref && <ScoreBar label={ref.name} value={refScore} scale={scale} reference />}
                      <p className="muted">
                        {entry.pct_of_reference != null && ref
                          ? `${Math.round(entry.pct_of_reference)}% of ${ref.name}. `
                          : ""}
                        <a href={s.source_url} target="_blank" rel="noreferrer">
                          Artificial Analysis Intelligence Index, as of {s.as_of}
                        </a>{" "}
                        ({s.variant})
                      </p>
                    </>
                  ) : (
                    <p className="muted">Not scored on {view.index.name} {view.index.version}.</p>
                  )}
                </div>

                {m.notes && <p>{m.notes}</p>}

                <ul className="quants" aria-label={`${m.name} downloads`}>
                  {entry.quants.map((q) => {
                    const key = `${m.id}/${q.label}`;
                    const qf = FIT_TEXT[q.fit];
                    const shards = m.gguf.quants.find((x) => x.label === q.label)?.files.length ?? 1;
                    return (
                      <li className="chip" key={q.label}>
                        <span className="mono">{q.label}</span>
                        <span>{bytes(q.bytes)}{shards > 1 ? ` in ${shards} files` : ""}</span>
                        <span className={`pill ${qf.cls}`}>{qf.text}</span>
                        {q.downloaded || done.has(key) ? (
                          <span className="pill ok">Downloaded</span>
                        ) : jobs[key] ? (
                          <span className="pill neutral">Downloading</span>
                        ) : (
                          <button aria-label={`Download ${m.name} ${q.label}`} onClick={() => download(entry, q.label)}>
                            Download
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>

                <p className="muted mono">
                  {m.ollama && <>ollama: {m.ollama} </>}
                  {m.lmstudio && <>lm studio: {m.lmstudio} </>}
                  {m.gguf.mmproj && <>vision needs {m.gguf.mmproj.path} ({bytes(m.gguf.mmproj.bytes)})</>}
                </p>
                <p className="muted">
                  Settings: temperature {m.settings.temperature ?? "default"}, context {contextText(m.settings.context)}, thinking{" "}
                  {m.settings.thinking === "none" ? "not supported" : m.settings.thinking === "always" ? "always on" : `${m.settings.thinking_default} by default`}.
                </p>
              </article>
            );
          })}
        </div>
      )}

      {!view && !error && <p className="muted">Loading the model list...</p>}
    </div>
  );
}

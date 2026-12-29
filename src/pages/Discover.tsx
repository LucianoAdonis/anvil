// Discover: the Model Hub. Popular local models with GGUF downloads, a fit badge per quant, and
// each model's Artificial Analysis Intelligence Index score, with frontier models on the same scale.
import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import type { Disk, FrontierModel, HubEntry, HubFilter, HubSort, HubRequirements, HubView } from "../lib/api";
import { bytes, errorText } from "../lib/format";
import { Badge, Button, Card, Chip, EmptyState, Icon, Notice, PageHeader, SegmentedControl, SkeletonCards } from "../components/ui";
import { FormatReview } from "../components/discover/FormatReview";
import { choice, choiceKey, LIMIT, Shortlist, type Choice } from "../components/discover/Shortlist";
import { scoreIssue, sourceHref, validScore } from "../components/discover/hubEvidence";
import { transferPlan, useHubDownloads } from "../components/discover/useHubDownloads";
import { Requirements } from "../components/discover/Requirements";
import SpecializedModels from "../components/discover/SpecializedModels";
import MlxModels from "../components/discover/MlxModels";
import { HelpTip } from "../components/help/HelpTip";
import { useGoTo } from "../lib/nav";
import RunModelButton from "../components/engines/RunModelButton";
import DownloadConfirm from "../components/library/DownloadConfirm";
import { diskFor, downloadWarning, FIT_BADGE, hubMemoryBytes, type Budget, type DownloadWarning } from "../components/library/downloadCheck";

const STRENGTHS = ["coding", "reasoning", "chat", "vision", "tools"];

const SORTS: { id: HubSort; label: string }[] = [
  { id: "fit", label: "Best fit" },
  { id: "intelligence", label: "Intelligence" },
  { id: "size", label: "Size" },
  { id: "popularity", label: "Popularity" },
  { id: "newest", label: "Newest" },
];

function score(f: FrontierModel | HubEntry["model"] | undefined, view: HubView | null): number | null {
  return f && view ? validScore(f.scores.aa_intelligence, view)?.value ?? null : null;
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
      {value == null ? <span className="score-bar" aria-hidden="true" /> : <div className="score-bar" role="meter" aria-label={`${label} index score`} aria-valuemin={0} aria-valuemax={scale} aria-valuenow={value}>
        <span style={{ width: `${width}%` }} />
      </div>}
      <span className="score-value num">{value == null ? "n/a" : value.toFixed(1)}</span>
    </div>
  );
}

type DiscoverSection = "general" | "specialized" | "mlx";

export default function Discover() {
  // General chat and coding models (the Model Hub) or single-job models (docs/SPECIALIZED.md).
  const [section, setSection] = useState<DiscoverSection>("general");
  // MLX builds only make sense on an Apple Silicon Mac: the tab shows there (docs/MLX.md).
  const [mac, setMac] = useState(false);
  const [mlxInstalled, setMlxInstalled] = useState(false);
  // The drive downloads land on, for the free-space check before a download.
  const [disk, setDisk] = useState<Disk | null>(null);
  useEffect(() => {
    let live = true;
    api.hardware().then((hw) => {
      if (!live) return;
      setMac(hw.gpus.some((g) => g.vendor === "apple"));
      api.appInfo().then((info) => { if (live) setDisk(diskFor(hw.disks, `${info.home}/models`)); }).catch(() => { /* Optional discovery may be unavailable. */ });
    }).catch(() => { /* Optional discovery may be unavailable. */ });
    api.engineCatalog().then((c) => { if (live) setMlxInstalled(c.some((e) => e.info.kind === "mlxlm" && e.installation.installed)); }).catch(() => { /* Optional discovery may be unavailable. */ });
    return () => { live = false; };
  }, []);
  const [picks, setPicks] = useState<Choice[]>([]);
  function remove(pick: Choice) {
    setPicks(rows => rows.filter(r => r !== pick));
  }
  const [requirements, setRequirements] = useState<HubRequirements>({});
  const [answer, setAnswer] = useState<{ request: { filterKey: string; revision: number }; data?: HubView; failure?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Models whose vision projector the user chose to leave out (included by default).
  const [noVision, setNoVision] = useState<Set<string>>(new Set());
  const [refreshing, setRefreshing] = useState(false);

  const [query, setQuery] = useState("");
  const goTo = useGoTo();
  const [fitsOnly, setFitsOnly] = useState(true);
  const [revision, setRevision] = useState(0);
  const [strength, setStrength] = useState("");
  const [license, setLicense] = useState("");
  const [sort, setSort] = useState<HubSort>("fit");
  const [reference, setReference] = useState("");

  const queue = useHubDownloads(setError, setNotice);
  function rescan() {
    setNotice(null);
    setError(null);
    queue.clearFinished();
    setRevision(n => n + 1);
  }
  // A second look before a quant that spills to RAM, cannot run here, or does not fit on the disk.
  const [confirm, setConfirm] = useState<{ warning: DownloadWarning; entry: HubEntry; label: string; vision: boolean } | null>(null);

  const filter: HubFilter = {
    requirements,
    fits_only: fitsOnly,
    strength: strength || null,
    license: license || null,
    query: query.trim() || null,
    sort,
    reference: reference || null,
  };
  const filterKey = JSON.stringify(filter);
  // A late response, even a failure, must never make a stale card actionable.
  const request = useMemo(() => ({ filterKey, revision }), [filterKey, revision]);
  const current = answer?.request === request ? answer : null;
  const view = current?.data ?? null;

  useEffect(() => {
    let live = true;
    setConfirm(null);
    api.hubModels(JSON.parse(request.filterKey) as HubFilter)
      .then((data) => { if (live) setAnswer({ request, data }); })
      .catch((e) => { if (live) setAnswer({ request, failure: errorText(e) || "The model list could not be read." }); });
    return () => { live = false; };
  }, [request]);

  const refresh = async () => {
    setRefreshing(true);
    setError(null);
    setNotice(null);
    try {
      const info = await api.hubRefresh();
      setNotice(`Model list ${info.version} (${info.models} models, updated ${info.updated}).`);
      setRevision((v) => v + 1);
    } catch (e) {
      setError(`Could not refresh the model list: ${errorText(e)}`);
    } finally {
      setRefreshing(false);
    }
  };

  /** Download a quant, or first ask when it spills to RAM, cannot run here, or does not fit on the
   *  disk, offering a smaller quant of the same model that fits the GPU. */
  const askDownload = (entry: HubEntry, label: string) => {
    const q = entry.quants.find((x) => x.label === label);
    if (!q || !view || refreshing) return;
    const vision = !noVision.has(entry.model.id);
    const { blocked, files, transferBytes, extraDiskBytes } = transferPlan(entry,q,vision);
    if (blocked || !files.length) return;
    // The backend already removed the GPU share from the offload budget.
    const budget: Budget | null = view
      ? { vramBytes: view.vram_bytes, ramBytes: view.ram_bytes, unified: view.unified }
      : null;
    const others = q.downloaded ? [] : entry.quants
      .filter((x) => x.label !== label && !x.downloaded && !transferPlan(entry,x,vision).blocked && !queue.phase(entry,x,vision))
      .map((x) => ({ key: x.label, label: x.label, bytes: x.bytes, transferBytes: transferPlan(entry,x,vision).transferBytes, fit: x.fit }));
    const warning = downloadWarning({ name: `${entry.model.name} ${label}`, bytes: q.bytes, transferBytes, memoryBytes: hubMemoryBytes(entry, q), extraDiskBytes, fit: q.downloaded ? null : q.fit, budget, disk, others });
    if (warning) setConfirm({ warning, entry, label, vision });
    else void queue.start(entry, q, vision);
  };

  function confirmed(label: string) {
    if (!confirm || !view || refreshing || !view.entries.includes(confirm.entry)) return;
    const q = confirm.entry.quants.find(item => item.label === label);
    setConfirm(null);
    if (q) void queue.start(confirm.entry, q, confirm.vision);
  }

  const ref = view?.frontier.find((f) => f.id === view.reference) ?? view?.frontier[0];
  const refScore = score(ref, view);
  const indexScores = [...(view?.frontier ?? []).map(f => score(f, view)), ...(view?.entries ?? []).map((e) => score(e.model, view))]
    .filter((v): v is number => v != null);
  const scale = Math.max(10, Math.ceil(Math.max(0, ...indexScores) / 10) * 10);
  const indexHref = view ? sourceHref(view.index.url, "evaluations") : null;
  const indexLabel = view ? `${view.index.name}, as of ${view.updated}` : "";
  const topLocal = (view?.entries ?? []).filter((e) => score(e.model, view) != null)
    .sort((a, b) => (score(b.model, view) ?? 0) - (score(a.model, view) ?? 0)).slice(0, 3);

  return (
    <div className="page">
      <PageHeader
        title="Discover"
        description={section === "general"
          ? "Choose a download by size and estimated memory fit."
          : section === "mlx"
            ? "MLX builds of the same models for Apple Silicon, served by MLX-LM from your models folder."
            : "Open models that do one job well: images, documents and OCR, speech, embeddings, vision and code completion."}
        actions={section === "general" ? <>
          <Button variant="ghost" disabled={!current || refreshing} onClick={rescan}>Rescan local files</Button>
          <Button icon="refresh" loading={refreshing} onClick={refresh}>{refreshing ? "Refreshing..." : "Refresh list"}</Button>
        </> : undefined}
      />

      <div className="discover-switch">
        <SegmentedControl<DiscoverSection>
          label="Model list"
          value={section}
          onChange={setSection}
          options={[
            { id: "general", label: "General", icon: "models" },
            { id: "specialized", label: "Specialized", icon: "sparkles" },
            ...(mac ? [{ id: "mlx" as const, label: "MLX (Mac)", icon: "engine" as const }] : []),
          ]}
        />
        {section === "general" && <Button variant="ghost" icon="gauge" onClick={() => goTo("builds")}>What runs on my PC</Button>}
      </div>

      {section === "specialized" ? <SpecializedModels /> : section === "mlx" ? <MlxModels mlxInstalled={mlxInstalled} /> : (<>

      <section className="filter-bar hub-filters" aria-label="Filters">
        <div className="search">
          <Icon name="search" size={16} />
          <input
            type="search"
            placeholder="Search models"
            aria-label="Search models"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="row" style={{ gap: 4 }}>
          <label className="check">
            <input type="checkbox" checked={fitsOnly} onChange={(e) => setFitsOnly(e.target.checked)} />
            Fits my PC
          </label>
          <HelpTip term="fit" />
        </div>
        <label className="inline">
          Strength
          <select aria-label="Strength" value={strength} onChange={(e) => setStrength(e.target.value)}>
            <option value="">Any</option>
            {STRENGTHS.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
          </select>
        </label>
        <label className="inline">
          License
          <select aria-label="License" value={license} onChange={(e) => setLicense(e.target.value)}>
            <option value="">Any</option>
            <option value="permissive">Permissive (Apache 2.0, MIT)</option>
            {answer?.data?.screen?.licenses.map(id => <option key={id} value={id}>{id.replace(/^LicenseRef-/, "")}</option>)}
          </select>
        </label>
        <label className="inline">
          Sort
          <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as HubSort)}>
            {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
      </section>

      <Requirements rules={requirements} update={setRequirements} view={answer?.data ?? null}
        pending={!view} allSizes={() => setFitsOnly(false)} />
      {current?.failure && <Notice tone="error">{current.failure} <Button size="sm" onClick={() => setRevision(v => v + 1)}>Retry catalog</Button></Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}

      {!!picks.length && <Shortlist picks={picks} remove={remove} clear={() => setPicks([])} view={view} />}
      {view && (
        <section className="hub-guide" aria-label="Memory and comparisons">
          <p>
            <strong>{view.entries.length} {view.entries.length === 1 ? "model" : "models"}</strong>
            {" · "}{view.unified
              ? `${bytes(view.vram_bytes + view.ram_bytes)} unified memory (${bytes(view.vram_bytes)} GPU share)`
              : `${bytes(view.vram_bytes)} GPU memory · ${bytes(view.ram_bytes)} RAM`}
            {" · "}{bytes(view.ram_available_bytes)} RAM available at last check
          </p>
          <p className="muted">
            {fitsOnly && "At least one variant may fit, including with CPU offload. "}
            Estimates use file size. Longer chats, vision and other apps need extra memory.
          </p>
          <details className="hub-options">
            <summary>How fit is estimated</summary>
            <p>Each variant is a different download of the same model. Smaller variants usually need less memory but can lose accuracy. The estimate excludes optional vision files.</p>
            <p>A likely GPU fit allows 20% extra space. A tight fit leaves less room for chat history.</p>
            <p>Beyond the GPU budget, Anvil counts up to 70% of {bytes(view.ram_bytes)} {view.unified ? "remaining shared memory" : "system RAM"}. The CPU may run some or all of the model more slowly. Larger files are likely too large.</p>
            <p>Best fit ranks models by their best variant, then by popularity. Available RAM is a snapshot. Actual use depends on the engine and settings.</p>
          </details>
          <details className="hub-options">
            <summary>Compare intelligence scores</summary>
            <Card as="section" aria-labelledby="hub-compare">
              <div className="card-head">
                <span className="stat-icon"><Icon name="benchmarks" size={15} /></span>
                <h2 id="hub-compare">Local vs frontier</h2>
                <span className="small subtle" style={{ marginLeft: "auto" }}>Index score, higher is better · scale 0 to {scale}</span>
              </div>
              <label className="inline">
                Compare with
                <select aria-label="Compare with" value={reference || view?.reference || ""} onChange={(e) => setReference(e.target.value)}>
                  {(view?.frontier ?? []).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
              <p className="small muted">
                {indexHref ? <a href={indexHref} target="_blank" rel="noreferrer">{indexLabel}</a> : indexLabel} ({view.index.version}). Striped bars are frontier models.
                {" "}Only entries with a cited score on this index version and a consistent date get a bar. Scores describe the tested model variant and reasoning settings. A local quant can perform differently.
              </p>
              {view.index.note && <p className="small muted">{view.index.note}</p>}
              {ref && <p className="small muted">{ref.name} · {refScore != null && ref.scores.aa_intelligence
                ? <a href={ref.scores.aa_intelligence.source_url} target="_blank" rel="noreferrer">{ref.scores.aa_intelligence.variant} · {ref.scores.aa_intelligence.as_of}</a>
                : "No compatible score for this reference"}</p>}
              <figure className="score-chart">
                {view.frontier.map((f) => (
                  <ScoreBar key={f.id} label={f.name} value={score(f, view)} scale={scale} reference />
                ))}
                {topLocal.map((e) => (
                  <ScoreBar key={e.model.id} label={e.model.name} value={score(e.model, view)} scale={scale} />
                ))}
              </figure>
            </Card>
          </details>
        </section>
      )}

      {view && view.entries.length === 0 && (
        <EmptyState icon="search" title="No models match these filters">
          {fitsOnly ? <Button onClick={() => setFitsOnly(false)}>Show all sizes</Button> : "Try a different search or clear a filter."}
        </EmptyState>
      )}

      {view && view.entries.length > 0 && (
        <>
        <h2 className="sr-only">Models</h2>
        <div className="grid-cards hub-cards">
          {view.entries.map((entry) => {
            const m = entry.model;
            const raw = m.scores.aa_intelligence;
            const s = validScore(raw, view);
            return (
              // Each variant has its own estimate, even when only one passed the filter.
              <article className="card hub-card" key={m.id} aria-labelledby={`hub-${m.id}`}>
                <div className="hub-main">
                  <header className="hub-head">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <h3 id={`hub-${m.id}`}>{m.name}</h3>
                      <p className="small muted">
                        {m.family} · {m.publisher} · {paramsText(m)} · {contextText(m.context)} context
                      </p>
                    </div>
                  </header>
                  <div className="chips">
                    <Badge title="License">{m.license.replace(/^LicenseRef-/, "")}</Badge>
                    {m.strengths.map((st) => <Badge key={st} tone="accent">{st}</Badge>)}
                  </div>

                  {m.gguf.mmproj && (
                    <label className="row small" style={{ gap: 6 }} title={m.gguf.mmproj.path}>
                      <input
                        type="checkbox"
                        checked={!noVision.has(m.id)}
                        onChange={(e) =>
                          setNoVision((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.delete(m.id);
                            else next.add(m.id);
                            return next;
                          })
                        }
                      />
                      Include vision (+{bytes(m.gguf.mmproj.bytes)})
                    </label>
                  )}
                </div>

                <ul className="quants" aria-label={`${m.name} downloads`}>
                  {entry.quants.map((q) => {
                    const vision = !noVision.has(m.id);
                    const phase = queue.phase(entry, q, vision);
                    const plan = transferPlan(entry,q,vision);
                    const remaining = plan.transferBytes + plan.extraDiskBytes;
                    const qf = FIT_BADGE[q.fit];
                    const pinned = picks.find(p => choiceKey(p.entry, p.q) === choiceKey(entry, q));
                    const memory = hubMemoryBytes(entry, q);
                    const shards = m.gguf.quants.find((x) => x.label === q.label)?.files.length ?? 1;
                    return (
                      <li className="quant-row" key={q.label}>
                        <Chip accent>{q.label}</Chip>
                        <span className="num">{bytes(q.bytes)}{shards > 1 ? ` in ${shards} files` : ""}</span>
                        {memory < q.bytes && <span className="small muted">{bytes(memory)} excluding disk-only lookup tables</span>}
                        <Badge tone={qf.tone}>{qf.text}</Badge>
                        <span className="spacer" />
                        <Button size="sm" variant="ghost" aria-pressed={!!pinned}
                          aria-label={`Shortlist ${m.name} ${q.label}`} disabled={!pinned && picks.length >= LIMIT}
                          onClick={() => pinned ? remove(pinned) : setPicks(rows => [...rows, choice(view, entry, q, !noVision.has(m.id))])}>
                          {pinned ? "Selected" : "Shortlist"}
                        </Button>
                        {plan.blocked ? (
                          <>
                            {plan.projectorOnly && <Badge tone="warn">Weights only · review vision</Badge>}
                            {q.inventory?.outside_destination && <span className="small muted">Parts outside the download folder</span>}
                            {vision && q.inventory?.projector === "conflict" && <span className="small muted">Conflicting vision file</span>}
                            <Button size="sm" onClick={() => goTo("models")}>Review matching files</Button>
                          </>
                        ) : phase === "adding" || phase === "downloading" || phase === "paused" ? (
                          <Badge tone="accent" dot>{phase === "paused" ? "Paused" : phase === "adding" ? "Adding to queue" : "Downloading"}</Badge>
                        ) : q.downloaded && !plan.projectorOnly ? (
                          <>
                            <Badge tone="ok">Downloaded</Badge>
                            {(() => {
                              const first = m.gguf.quants.find((x) => x.label === q.label)?.files[0]?.path;
                              const file = first ? first.split("/").pop() ?? null : null;
                              return file ? <RunModelButton target={{ path: null, file_name: file, name: null }} label={`${m.name} ${q.label}`} /> : null;
                            })()}
                          </>
                        ) : phase === "done" || phase === "review" ? (
                          <>
                            <Badge tone={phase === "done" ? "ok" : "warn"}>{phase === "done" ? "Downloaded" : "Check files"}</Badge>
                            <Button size="sm" disabled={refreshing} onClick={rescan}>Rescan to verify</Button>
                          </>
                        ) : (
                          <>
                            {q.inventory?.state === "partial" && <Badge tone="warn">Missing parts</Badge>}
                            {plan.projectorOnly && <Badge tone="warn">Weights only</Badge>}
                            {remaining > 0 && remaining !== q.bytes && <span className="small muted">{bytes(remaining)} to download</span>}
                            <Button size="sm" icon="download" disabled={refreshing} aria-label={`${plan.projectorOnly ? "Add vision to" : "Download"} ${m.name} ${q.label}`} onClick={() => askDownload(entry, q.label)}>
                              {plan.projectorOnly ? "Add vision" : phase === "failed" ? "Retry" : "Download"}
                            </Button>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <FormatReview entry={entry} vision={!noVision.has(m.id)} mac={mac} />
                <details className="hub-options hub-more">
                  <summary>Scores and settings for {m.name}</summary>
                  <div className="hub-score">
                    {s ? (
                      <>
                        <ScoreBar label={m.name} value={s.value} scale={scale} />
                        {ref && refScore != null && <ScoreBar label={ref.name} value={refScore} scale={scale} reference />}
                        <p className="small muted">
                          <a href={s.source_url} target="_blank" rel="noreferrer">
                            {view.index.name} {s.index_version}
                          </a>
                          : <span className="num">{s.value.toFixed(1)}</span>, as of {s.as_of}. Scored as {s.variant}.
                        </p>
                        <p className="small muted">This score covers the cited model variant. It does not establish quality for the GGUF files or local settings shown here.</p>
                      </>
                    ) : raw ? (
                      <p className="small muted">Score excluded from comparisons · {scoreIssue(raw, view)}.</p>
                    ) : (
                      <p className="small muted">Not scored on {view.index.name} {view.index.version}.</p>
                    )}
                  </div>

                  {m.notes && <p className="small hub-notes">{m.notes}</p>}

                  <div className="hub-foot">
                    <p className="mono small muted">
                      {m.ollama && <>ollama: {m.ollama} </>}
                      {m.lmstudio && <>lm studio: {m.lmstudio} </>}
                      {m.mlx && m.mlx.length > 0 && <>mlx: {m.mlx.map((b) => b.label).join(", ")} </>}
                    </p>
                    <p className="small subtle">
                      Settings: temperature {m.settings.temperature ?? "default"}, context {contextText(m.settings.context)}, thinking{" "}
                      {m.settings.thinking === "none" ? "not supported" : m.settings.thinking === "always" ? "always on" : `${m.settings.thinking_default} by default`}.
                    </p>
                  </div>
                </details>
              </article>
            );
          })}
        </div>
        </>
      )}

      {!current && <SkeletonCards count={4} lines={4} label="Loading the model list" />}
      </>)}

      {confirm && view && section === "general" && (
        <DownloadConfirm
          warning={confirm.warning}
          onCancel={() => setConfirm(null)}
          onConfirm={() => confirmed(confirm.label)}
          onSmaller={confirm.warning.smaller ? () => confirmed(confirm.warning.smaller!.key) : undefined}
        />
      )}
    </div>
  );
}

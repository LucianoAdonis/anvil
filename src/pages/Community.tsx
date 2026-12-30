import { fromData } from "../lib/fromData";
import SharedEvidence from "../components/community/SharedEvidence";
import EvidenceFilters, { defaults, filterEvidence } from "../components/community/EvidenceFilters";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import type { BuildTier } from "../lib/api";
import AccessMode, { useReadMode } from "../components/community/AccessMode";
import { useCommunityResults } from "../components/community/useCommunityResults";
import { tps, date } from "../lib/format";
import buildsData from "../../data/builds.json";
import {
  applyFilters,
  engineName,
  fromBuilds,
  fromCommunity,
  groupRows,
  GROUP_NAMES,
  metric,
  NO_FILTERS,
  optionsOf,
  rankableMetric,
  ranks,
  runLabel,
  serverFilters,
  SORT_NAMES,
  SOURCE_HINTS,
  SOURCE_NAMES,
  SOURCES,
  sourceSite,
  thinkingSummary,
  VERDICT_NAMES,
  type CommunityRow,
  type Filters,
  type Group,
  outliers,
  type GroupKey,
  type SortKey,
  type Source,
} from "../lib/community";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Provenance, Select, Skeleton, TableWrap, TextInput, type ProvenanceKind, type Tone } from "../components/ui";
import { t } from "../lib/i18n";

// Sources are categories, so they take series colours; green and yellow stay with the timing marks.
const SOURCE_COLOR: Record<Source, string> = { community: "var(--series-1)", reported: "var(--series-3)", reference: "var(--series-2)" };
// Sources are provenance, not states: a tag whose border says how it was measured, with the series
// swatch the chart and its key use, so the key and the row match.
const SOURCE_KIND: Record<Source, ProvenanceKind> = { community: "measured", reported: "reported", reference: "measured" };
const VERDICT_TONE: Record<string, Tone> = { valid: "ok", noisy: "warn", measured: "ok", verified: "neutral", snippet: "warn" };
const CHART_ROWS = 8;

/** Reported and reference rows: bundled with the app, so they show even when the server is down. */
const BUILD_ROWS: CommunityRow[] = fromBuilds((buildsData as unknown as { tiers: BuildTier[] }).tiers);

/** Bars of one group, coloured by source, for the sort's metric (decode when sorting by name or date). */
function GroupChart({ group, sort }: { group: Group; sort: SortKey }) {
  const key: SortKey = sort === "date" || sort === "model" ? "decode" : sort;
  const rows = group.rows.filter((r) => rankableMetric(r, key) != null).slice(0, CHART_ROWS);
  const odd = outliers(rows.map((r) => metric(r, key)));
  const max = Math.max(0, ...rows.filter((_, i) => !odd[i]).map((r) => metric(r, key) ?? 0));
  if (rows.length < 2 || max <= 0) return null;
  return (
    <table className="bars" aria-label={t("{sort_names} in {label}", { sort_names: t(SORT_NAMES[key]), label: group.label })}>
      <tbody>
        {rows.map((r, i) => {
          const v = metric(r, key) ?? 0;
          return (
            <tr key={r.key}>
              <td className="mono" style={{ width: "34%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 0 }} title={`${r.model} · ${r.gpu} · ${r.engineLabel}${odd[i] ? ` · ${t("more than 3 times the group's median, left out of the scale")}` : ""}`}>
                {r.model} <span className="subtle">{r.gpu}</span>
                {odd[i] && <span className="subtle">{" "}{t("(outlier)")}</span>}
              </td>
              <td>
                <div className="bar">
                  <span data-testid="chart-bar" data-source={r.source} style={{ width: `${Math.min(1, v / max) * 100}%`, background: SOURCE_COLOR[r.source] }} />
                </div>
              </td>
              <td className="num mono" style={{ width: 90 }}>
                {key === "accuracy" ? `${v.toFixed(0)}%` : tps(v)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ThinkingCell({ r }: { r: CommunityRow }) {
  if (r.thinking === "n/a" && !r.thinkingObserved) return <span className="subtle">n/a</span>;
  const differs = (r.thinking === "on" || r.thinking === "off") && r.thinkingObserved !== r.thinking;
  return (
    <div style={{ whiteSpace: "nowrap" }}>
      {r.thinkingObserved && (
        <Badge tone={differs || r.thinkingObserved === "mixed" ? "warn" : "neutral"} title={t("What the responses showed")}>
          {t("seen {thinkingObserved}", { thinkingObserved: t(r.thinkingObserved) })}
        </Badge>
      )}
      {r.thinking !== "n/a" && <div className="cell-sub">{t("requested {thinking}", { thinking: t(r.thinking) })}</div>}
    </div>
  );
}

function ResultCell({ r, sort }: { r: CommunityRow; sort: SortKey }) {
  const parts: string[] = [];
  if (r.prefillTps != null && sort !== "prefill") parts.push(t("prefill {prefillTps}", { prefillTps: tps(r.prefillTps) }));
  if (r.accuracy != null && sort !== "accuracy") parts.push(t("{accuracy}% right", { accuracy: Math.round(r.accuracy * 100) }));
  if (r.agentTps != null && sort !== "agents") parts.push(t("{agentTps} tok/s at {agentAt} agents", { agentTps: tps(r.agentTps), agentAt: r.agentAt ?? 0 }));
  const key: SortKey = sort === "date" || sort === "model" ? "decode" : sort;
  const main = metric(r, key);
  return (
    <div style={{ textAlign: "right" }}>
      <div style={{ fontWeight: 600 }}>
        {main == null ? <span className="subtle">n/a</span> : key === "accuracy" ? `${main.toFixed(0)}%` : tps(main)}
      </div>
      {main != null && rankableMetric(r, key) == null && <Badge tone="warn">{t("Unranked")}</Badge>}
      {parts.length > 0 && <div className="cell-sub">{parts.join(" · ")}</div>}
    </div>
  );
}

const runText = (r: CommunityRow) => (r.source === "community" ? runLabel(r.run) : r.runLabel);

/** Everything a row knows, shown when the row is expanded. */
function RowDetails({ r }: { r: CommunityRow }) {
  const items: [string, ReactNode][] = [
    [t("Model as named"), r.model],
    [t("Quant"), r.quant ?? t("not reported")],
    [t("Engine"), r.engineLabel],
    [t("Run##noun"), runText(r)],
    [t("Thinking"), thinkingSummary(r)],
    [t("Hardware"), r.hardwareDetail || r.hardwareClass],
  ];
  if (r.source === "community") {
    items.push([t("Context and slots"), r.context == null && r.parallel == null ? t("not shared") : r.parallel === 1 ? t("{context} tokens, {parallel} slot", { context: r.context ?? "?", parallel: r.parallel ?? "?" }) : t("{context} tokens, {parallel} slots", { context: r.context ?? "?", parallel: r.parallel ?? "?" })]);
  }
  if (r.source !== "community" && r.context != null) items.push([t("Reported context"), `${r.context} tokens`]);
  items.push([t("Date"), date(r.date)]);
  if (r.note) items.push([t("Note"), r.note]);
  if (r.sourceUrl) {
    items.push([t("Source"), <a href={r.sourceUrl} target="_blank" rel="noreferrer">{r.sourceUrl}</a>]);
  }
  return (
    <dl className="dl compact">
      {items.map(([k, v]) => (
        <Fragment key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** One group's rows. In a like-for-like group the model, engine, run and thinking are in the
 *  group's header, so the table keeps to hardware, the number and the source; ranks count only
 *  inside the group. Details open per row. */
function RowsTable({ group, sort, alike }: { group: Group; sort: SortKey; alike: boolean }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const head = sort === "date" || sort === "model" ? t("Decode tok/s") : t(SORT_NAMES[sort]);
  const rank = ranks(group, sort);
  const ranked = rank.some((x) => x != null);
  const columns = (ranked ? 1 : 0) + (alike ? 0 : 2) + 4;
  const toggle = (key: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  return (
    <TableWrap>
      <table aria-label={t("{label} results", { label: group.label })}>
        <thead>
          <tr>
            {ranked && <th className="num" style={{ width: 36 }} title={t("Rank inside this group")}>#</th>}
            {!alike && <th>{t("Model")}</th>}
            <th>{t("Hardware")}</th>
            {!alike && <th>{t("Thinking")}</th>}
            <th className="num" style={{ minWidth: 130 }}>{head}</th>
            <th>{t("Source")}</th>
            <th><span className="sr-only">{t("Details")}</span></th>
          </tr>
        </thead>
        <tbody>
          {group.rows.map((r, i) => {
            const isOpen = open.has(r.key);
            return (
              <Fragment key={r.key}>
                <tr data-source={r.source}>
                  {ranked && <td className="num subtle">{rank[i] ?? ""}</td>}
                  {!alike && (
                    <td style={{ maxWidth: 280 }}>
                      <div className="cell-main" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.note || r.model}>{r.model}</div>
                      <div className="cell-sub" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={r.runLabel}>
                        {r.engineLabel} · {runText(r)}
                      </div>
                    </td>
                  )}
                  <td>
                    <div className="cell-flex" style={{ whiteSpace: "nowrap" }}>
                      {alike && r.engine !== "other" && <EngineIcon {...engineMeta(r.engine)} size={20} />}
                      <span className="cell-main">{r.gpu}</span>
                    </div>
                    <div className="cell-sub" title={r.hardwareDetail} style={{ whiteSpace: "nowrap" }}>
                      {r.hardwareClass}
                      {alike ? ` · ${r.engineLabel}` : ""}
                    </div>
                  </td>
                  {!alike && <td><ThinkingCell r={r} /></td>}
                  <td className="num"><ResultCell r={r} sort={sort} /></td>
                  <td>
                    <div className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                      <Provenance kind={SOURCE_KIND[r.source]}><i className="source-swatch" style={{ background: SOURCE_COLOR[r.source] }} aria-hidden="true" />{t(SOURCE_NAMES[r.source])}</Provenance>
                      <Badge tone={VERDICT_TONE[r.verdict]}>{t(VERDICT_NAMES[r.verdict])}</Badge>
                    </div>
                    {!!r.flags?.length && <Badge tone="warn" title={t("Open Details for the server checks")}>{t("Server warning")}</Badge>}
                    {r.sourceUrl && (
                      <div className="cell-sub">
                        <a href={r.sourceUrl} target="_blank" rel="noreferrer" title={r.sourceUrl}>{sourceSite(r.sourceUrl) || t("source")}</a>
                      </div>
                    )}
                  </td>
                  <td className="actions">
                    <Button size="sm" variant="ghost" aria-expanded={isOpen} aria-label={isOpen ? t("Hide details of {model} on {gpu}", { model: r.model, gpu: r.gpu }) : t("Show details of {model} on {gpu}", { model: r.model, gpu: r.gpu })} onClick={() => toggle(r.key)}>
                      {isOpen ? t("Hide") : t("Details")}
                    </Button>
                  </td>
                </tr>
                {isOpen && (
                  <tr>
                    <td colSpan={columns}>
                      <RowDetails r={r} />
                      <SharedEvidence row={r} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </TableWrap>
  );
}

export default function Community() {
  const access = useReadMode();
  const [evidence, setEvidence] = useState(defaults);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [group, setGroup] = useState<GroupKey>("like");
  const [sort, setSort] = useState<SortKey>("decode");
  const [now] = useState(() => Date.now());

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setFilters((f) => ({ ...f, [k]: v }));

  // Recent results first; then, when filters are set, ask the server for matching older ones too.
  // A server without filters ignores the parameters, and the rows are filtered here either way.
  const server = useMemo(() => serverFilters(filters, now), [filters, now]);
  const { shared, error, loading, lastFetch, changed, fetchResults, clearRequest } = useCommunityResults(access.mode, server);

  const all = useMemo(() => [...(shared ?? []).map(fromCommunity), ...BUILD_ROWS], [shared]);
  const visible = useMemo(() => applyFilters(all, filters, now).filter(row=>filterEvidence(row,evidence)), [all, filters, now, evidence]);
  const counts = useMemo(() => Object.fromEntries(SOURCES.map((s) => [s, all.filter((r) => r.source === s).length])) as Record<Source, number>, [all]);

  const engines = optionsOf(all, (r) => r.engine, filters.engine);
  const gpus = optionsOf(all, (r) => r.gpu, filters.hardware.startsWith("gpu:") ? filters.hardware.slice(4) : "");
  const classes = optionsOf(all, (r) => r.hardwareClass, filters.hardware.startsWith("class:") ? filters.hardware.slice(6) : "");
  const runs = optionsOf(all, (r) => r.run, filters.run);
  const filtered = JSON.stringify(evidence) !== JSON.stringify(defaults) || JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);

  const toggleSource = (s: Source) =>
    set("sources", filters.sources.includes(s) ? filters.sources.filter((x) => x !== s) : SOURCES.filter((x) => x === s || filters.sources.includes(x)));

  // Ungrouped, the three sources get their own sections, listed without ranks; grouped, each group
  // mixes them with a source badge and colour on every row. Like for like (the default) ranks rows
  // only against rows with the same model, quant, engine, run and thinking.
  const sections: { title: string; hint?: string; source?: Source; groups: Group[] }[] =
    group === "none"
      ? SOURCES.filter((s) => filters.sources.includes(s))
          .map((s) => ({ title: t(SOURCE_NAMES[s]), hint: t(SOURCE_HINTS[s]), source: s, groups: groupRows(visible.filter((r) => r.source === s), "none", sort) }))
          .filter((x) => x.groups[0].rows.length > 0)
      : group === "like"
        ? [{ title: t("Like for like"), hint: t("Groups match both the thinking request and what the responses showed. Runs that record only the request rank separately."), groups: groupRows(visible, "like", sort) }]
        : [{ title: t("By {group_names}", { group_names: t(GROUP_NAMES[group]).toLowerCase() }), groups: groupRows(visible, group, sort) }];

  return (
    <div className="page">
      <PageHeader
        title={t("Community")}
        description={t("Compare results by model, quant, engine, run and thinking state. Each row identifies its source.")}
      />

      <div className="row">
        <AccessMode {...access} change={mode => {clearRequest(); access.change(mode);}} />
        {access.mode !== "bundled" && <>
          <Button size="sm" disabled={loading} onClick={fetchResults}>{access.mode === "manual" ? t("Fetch shared results") : t("Refresh shared results")}</Button>
          {lastFetch && <span className="small subtle">{t("Last fetched {lastFetch}", { lastFetch: lastFetch.toLocaleTimeString() })}</span>}
        </>}
      </div>
      {access.mode === "manual" && <p className="small subtle">
        {Object.keys(server).length ? changed ? t("Filters sent on request: {server}. Model searches stay local. Filters changed. Fetch again to search beyond the current rows.", { server: Object.entries(server).map(([k,v]) => k+" = "+v).join(", ") }) : t("Filters sent on request: {server}. Model searches stay local.", { server: Object.entries(server).map(([k,v]) => k+" = "+v).join(", ") }) : changed ? t("No filters will be sent. Model searches stay local. Filters changed. Fetch again to search beyond the current rows.") : t("No filters will be sent. Model searches stay local.")}
      </p>}
      {error && <Notice tone="error">{error}</Notice>}

      <Card>
        <div className="stack">
          <div className="row" role="group" aria-label={t("Sources")} style={{ gap: 14 }}>
            {SOURCES.map((s) => (
              <label key={s} className="row" style={{ flexDirection: "row", gap: 6, fontSize: 13 }} title={t(SOURCE_HINTS[s])}>
                <input type="checkbox" checked={filters.sources.includes(s)} onChange={() => toggleSource(s)} />
                <i aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 1, display: "inline-block", background: SOURCE_COLOR[s] }} />
                {t(SOURCE_NAMES[s])} <span className="subtle">{counts[s]}</span>
              </label>
            ))}
            {loading && <span className="small muted" role="status">{t("Loading shared results")}</span>}
          </div>
          <div className="form">
            <TextInput label={t("Model")} value={filters.model} onChange={(e) => set("model", e.target.value)} placeholder={t("such as qwen3.8")} />
            <Select label={t("Engine")} value={filters.engine} onChange={(e) => set("engine", e.target.value)}>
              <option value="">{t("Any engine")}</option>
              {engines.map((o) => (
                <option key={o.value} value={o.value}>{o.value === "other" ? t("Other") : engineName(o.value)} ({o.count})</option>
              ))}
            </Select>
            <Select label={t("Hardware")} value={filters.hardware} onChange={(e) => set("hardware", e.target.value)}>
              <option value="">{t("Any hardware")}</option>
              <optgroup label={t("Memory class")}>
                {classes.map((o) => <option key={o.value} value={`class:${o.value}`}>{fromData(o.value)} ({o.count})</option>)}
              </optgroup>
              <optgroup label={t("GPU model")}>
                {gpus.map((o) => <option key={o.value} value={`gpu:${o.value}`}>{fromData(o.value)} ({o.count})</option>)}
              </optgroup>
            </Select>
            <Select label={t("Run##noun")} value={filters.run} onChange={(e) => set("run", e.target.value)}>
              <option value="">{t("Any run")}</option>
              {runs.map((o) => <option key={o.value} value={o.value}>{runLabel(o.value)} ({o.count})</option>)}
            </Select>
            <Select label={t("Thinking observed")} value={filters.thinking} onChange={(e) => set("thinking", e.target.value)}>
              <option value="">{t("Any")}</option>
              <option value="off">{t("Off")}</option>
              <option value="on">{t("On")}</option>
              <option value="mixed">{t("Mixed")}</option>
              <option value="unknown">{t("Unknown")}</option>
            </Select>
            <Select label={t("Date")} value={String(filters.days)} onChange={(e) => set("days", Number(e.target.value))}>
              <option value="0">{t("Any time")}</option>
              <option value="30">{t("Last 30 days")}</option>
              <option value="90">{t("Last 90 days")}</option>
              <option value="365">{t("Last year")}</option>
            </Select>
            <Select label={t("Verdict")} value={filters.verdict} onChange={(e) => set("verdict", e.target.value)}>
              <option value="">{t("Any verdict")}</option>
              {(["valid", "noisy", "measured", "verified", "snippet"] as const).map((v) => <option key={v} value={v}>{t(VERDICT_NAMES[v])}</option>)}
            </Select>
            <Select label={t("Group by")} value={group} onChange={(e) => setGroup(e.target.value as GroupKey)}>
              {(Object.keys(GROUP_NAMES) as GroupKey[]).map((g) => <option key={g} value={g}>{t(GROUP_NAMES[g])}</option>)}
            </Select>
            <Select label={t("Sort by")} value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
              {(Object.keys(SORT_NAMES) as SortKey[]).map((s) => <option key={s} value={s}>{t(SORT_NAMES[s])}</option>)}
            </Select>
          </div>
          <EvidenceFilters rows={all} value={evidence} set={setEvidence} />
          <div className="row small muted" style={{ justifyContent: "space-between" }}>
            <span>
              {t("{n} of {n2} rows. Speeds are tok/s per request; reports used their own tests, so read them as ranges.", { n: visible.length, n2: all.length })}
            </span>
            {filtered && <Button size="sm" variant="ghost" onClick={() => {setFilters(NO_FILTERS); setEvidence(defaults);}}>{t("Clear filters")}</Button>}
          </div>
        </div>
      </Card>

      {access.mode === "live" && shared === null && !error ? (
        <div className="stack" role="status" aria-label={t("Loading shared results")}>
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} height={44} />)}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState icon="community" title={all.length ? t("Nothing matches these filters") : t("No shared results yet")}>
          {all.length ? t("Clear a filter or turn a source back on.") : t("Turn on sharing in Settings, then use Share on a valid benchmark result.")}
        </EmptyState>
      ) : (
        sections.map((sec) => (
          <section key={sec.title} className="stack" aria-label={sec.title} style={{ marginTop: 18 }}>
            <div>
              <h2 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
                {sec.source && <i aria-hidden="true" style={{ width: 12, height: 12, borderRadius: 1, display: "inline-block", background: SOURCE_COLOR[sec.source] }} />}
                {sec.title}
                <span className="subtle small">{sec.groups.reduce((n, g) => n + g.rows.length, 0)}</span>
              </h2>
              {sec.hint && <p className="small muted" style={{ margin: "4px 0 0" }}>{sec.hint}</p>}
              {!sec.source && (
                <div className="legend" style={{ marginTop: 6 }}>
                  {SOURCES.map((s) => <span key={s}><i style={{ background: SOURCE_COLOR[s] }} />{t(SOURCE_NAMES[s])}</span>)}
                </div>
              )}
            </div>
            {sec.groups.map((g) => (
              <Card key={g.key}>
                {group !== "none" && (
                  <>
                    <h3 style={{ margin: "0 0 4px", fontSize: 15 }}>
                      {fromData(g.label)} <span className="subtle small">{g.rows.length === 1 ? t("{n} row", { n: g.rows.length }) : t("{n} rows", { n: g.rows.length })}</span>
                    </h3>
                    {g.detail && <p className="small muted" style={{ margin: 0 }}>{g.detail}</p>}
                  </>
                )}
                {group === "like" && g.ranked === true && <GroupChart group={g} sort={sort} />}
                <div style={{ marginTop: 10 }}>
                  <RowsTable group={g} sort={sort} alike={group === "like" && g.ranked === true} />
                </div>
              </Card>
            ))}
          </section>
        ))
      )}
    </div>
  );
}

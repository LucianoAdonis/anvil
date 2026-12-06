import { useEffect, useMemo, useState } from "react";
import { api, type BuildTier, type CommunityResult } from "../lib/api";
import { tps, errorText } from "../lib/format";
import buildsData from "../../data/builds.json";
import {
  applyFilters,
  effectiveThinking,
  engineName,
  fromBuilds,
  fromCommunity,
  groupRows,
  GROUP_NAMES,
  metric,
  NO_FILTERS,
  optionsOf,
  runLabel,
  serverFilters,
  SORT_NAMES,
  SOURCE_HINTS,
  SOURCE_NAMES,
  SOURCES,
  sourceSite,
  VERDICT_NAMES,
  type CommunityRow,
  type Filters,
  type Group,
  type GroupKey,
  type SortKey,
  type Source,
} from "../lib/community";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Select, Skeleton, TableWrap, TextInput, type Tone } from "../components/ui";

// Sources are categories, so they take series colours; green and yellow stay with the timing marks.
const SOURCE_COLOR: Record<Source, string> = { community: "var(--series-1)", reported: "var(--series-3)", reference: "var(--series-2)" };
const SOURCE_TONE: Record<Source, Tone> = { community: "accent", reported: "neutral", reference: "ok" };
const VERDICT_TONE: Record<string, Tone> = { valid: "ok", noisy: "warn", measured: "ok", verified: "neutral", snippet: "warn" };
const CHART_ROWS = 8;

/** Reported and reference rows: bundled with the app, so they show even when the server is down. */
const BUILD_ROWS: CommunityRow[] = fromBuilds((buildsData as unknown as { tiers: BuildTier[] }).tiers);

/** Bars of one group, coloured by source, for the sort's metric (decode when sorting by name or date). */
function GroupChart({ group, sort }: { group: Group; sort: SortKey }) {
  const key: SortKey = sort === "date" || sort === "model" ? "decode" : sort;
  const rows = group.rows.filter((r) => metric(r, key) != null).slice(0, CHART_ROWS);
  const max = Math.max(0, ...rows.map((r) => metric(r, key) ?? 0));
  if (rows.length < 2 || max <= 0) return null;
  return (
    <table className="bars" aria-label={`${SORT_NAMES[key]} in ${group.label}`}>
      <tbody>
        {rows.map((r) => {
          const v = metric(r, key) ?? 0;
          return (
            <tr key={r.key}>
              <td className="mono" style={{ width: "34%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 0 }} title={`${r.model} · ${r.gpu} · ${r.engineLabel}`}>
                {r.model} <span className="subtle">{r.gpu}</span>
              </td>
              <td>
                <div className="bar">
                  <span data-testid="chart-bar" data-source={r.source} style={{ width: `${(v / max) * 100}%`, background: SOURCE_COLOR[r.source] }} />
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
  const observed = effectiveThinking(r);
  const differs = r.thinkingObserved != null && r.thinkingObserved !== r.thinking && r.thinking !== "default";
  return (
    <div className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
      <Badge tone={r.thinking === "off" ? "accent" : "neutral"} title="Requested">{r.thinking}</Badge>
      {r.thinkingObserved && (
        <Badge tone={differs ? "warn" : "neutral"} title="What the responses showed">
          {differs ? `seen ${observed}` : "seen"}
        </Badge>
      )}
    </div>
  );
}

function ResultCell({ r, sort }: { r: CommunityRow; sort: SortKey }) {
  const parts: string[] = [];
  if (r.prefillTps != null && sort !== "prefill") parts.push(`prefill ${tps(r.prefillTps)}`);
  if (r.accuracy != null && sort !== "accuracy") parts.push(`${Math.round(r.accuracy * 100)}% right`);
  if (r.agentTps != null && sort !== "agents") parts.push(`${tps(r.agentTps)} tok/s at ${r.agentAt} agents`);
  const key: SortKey = sort === "date" || sort === "model" ? "decode" : sort;
  const main = metric(r, key);
  return (
    <div style={{ textAlign: "right" }}>
      <div style={{ fontWeight: 600 }}>
        {main == null ? (r.decodeTps != null ? tps(r.decodeTps) : <span className="subtle">n/a</span>) : key === "accuracy" ? `${main.toFixed(0)}%` : tps(main)}
      </div>
      {parts.length > 0 && <div className="cell-sub">{parts.join(" · ")}</div>}
    </div>
  );
}

function RowsTable({ rows, sort }: { rows: CommunityRow[]; sort: SortKey }) {
  const head = sort === "date" || sort === "model" ? "Decode tok/s" : SORT_NAMES[sort];
  return (
    <TableWrap>
      <table>
        <thead>
          <tr>
            <th className="num" style={{ width: 36 }}>#</th>
            <th>Source</th>
            <th>Model</th>
            <th>Engine</th>
            <th>Hardware</th>
            <th>Run</th>
            <th>Thinking</th>
            <th className="num" style={{ minWidth: 130 }}>{head}</th>
            <th>Verdict</th>
            <th>Date</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.key} data-source={r.source}>
              <td className="num subtle">{i + 1}</td>
              <td>
                <Badge tone={SOURCE_TONE[r.source]}>{SOURCE_NAMES[r.source]}</Badge>
                {r.sourceUrl && (
                  <div className="cell-sub">
                    <a href={r.sourceUrl} target="_blank" rel="noreferrer" title={r.sourceUrl}>{sourceSite(r.sourceUrl) || "source"}</a>
                  </div>
                )}
              </td>
              <td className="cell-main" style={{ whiteSpace: "nowrap" }} title={r.note || undefined}>{r.model}</td>
              <td>
                <div className="cell-flex" style={{ whiteSpace: "nowrap" }}>
                  {r.engine !== "other" && <EngineIcon {...engineMeta(r.engine)} size={20} />}
                  <span>{r.engineLabel}</span>
                </div>
              </td>
              <td>
                <div className="cell-main">{r.gpu}</div>
                <div className="cell-sub" title={r.hardwareDetail} style={{ whiteSpace: "nowrap" }}>{r.hardwareClass}</div>
              </td>
              <td title={r.runLabel} style={{ maxWidth: 220 }}>
                <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.source === "community" ? runLabel(r.run) : r.runLabel}</div>
              </td>
              <td><ThinkingCell r={r} /></td>
              <td className="num"><ResultCell r={r} sort={sort} /></td>
              <td><Badge tone={VERDICT_TONE[r.verdict]}>{VERDICT_NAMES[r.verdict]}</Badge></td>
              <td className="num small muted" style={{ whiteSpace: "nowrap" }}>{r.date.slice(0, 10)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

export default function Community() {
  const [shared, setShared] = useState<CommunityResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [group, setGroup] = useState<GroupKey>("none");
  const [sort, setSort] = useState<SortKey>("decode");
  const [now] = useState(() => Date.now());

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setFilters((f) => ({ ...f, [k]: v }));

  // Recent results first; then, when filters are set, ask the server for matching older ones too.
  // A server without filters ignores the parameters, and the rows are filtered here either way.
  const server = useMemo(() => serverFilters(filters, now), [filters, now]);
  const serverKey = JSON.stringify(server);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .communityResults(null, Object.keys(server).length ? server : undefined)
      .then((data) => {
        if (!alive) return;
        setError(null);
        setShared((prev) => {
          const byId = new Map((prev ?? []).map((r) => [r._id, r]));
          for (const r of data) byId.set(r._id, r);
          return [...byId.values()];
        });
      })
      .catch((e) => alive && setError(errorText(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey]);

  const all = useMemo(() => [...(shared ?? []).map(fromCommunity), ...BUILD_ROWS], [shared]);
  const visible = useMemo(() => applyFilters(all, filters, now), [all, filters, now]);
  const counts = useMemo(() => Object.fromEntries(SOURCES.map((s) => [s, all.filter((r) => r.source === s).length])) as Record<Source, number>, [all]);

  const engines = optionsOf(all, (r) => r.engine);
  const gpus = optionsOf(all, (r) => r.gpu);
  const classes = optionsOf(all, (r) => r.hardwareClass);
  const runs = optionsOf(all, (r) => r.run);
  const filtered = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);

  const toggleSource = (s: Source) =>
    set("sources", filters.sources.includes(s) ? filters.sources.filter((x) => x !== s) : SOURCES.filter((x) => x === s || filters.sources.includes(x)));

  // Ungrouped, the three sources get their own sections; grouped, each group mixes them with a
  // source badge and colour on every row.
  const sections: { title: string; hint?: string; source?: Source; groups: Group[] }[] =
    group === "none"
      ? SOURCES.filter((s) => filters.sources.includes(s))
          .map((s) => ({ title: SOURCE_NAMES[s], hint: SOURCE_HINTS[s], source: s, groups: groupRows(visible.filter((r) => r.source === s), "none", sort) }))
          .filter((x) => x.groups[0].rows.length > 0)
      : [{ title: `By ${GROUP_NAMES[group].toLowerCase()}`, groups: groupRows(visible, group, sort) }];

  return (
    <div className="page">
      <PageHeader
        title="Community"
        description="Shared results, published reports and the reference PC, kept apart. Compare like with like: same model, run and thinking state."
      />

      {error && <Notice tone="error">{error}</Notice>}

      <Card>
        <div className="stack">
          <div className="row" role="group" aria-label="Sources" style={{ gap: 14 }}>
            {SOURCES.map((s) => (
              <label key={s} className="row" style={{ flexDirection: "row", gap: 6, fontSize: 13 }} title={SOURCE_HINTS[s]}>
                <input type="checkbox" checked={filters.sources.includes(s)} onChange={() => toggleSource(s)} />
                <i aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 1, display: "inline-block", background: SOURCE_COLOR[s] }} />
                {SOURCE_NAMES[s]} <span className="subtle">{counts[s]}</span>
              </label>
            ))}
            {loading && <span className="small muted" role="status">Loading shared results</span>}
          </div>
          <div className="form">
            <TextInput label="Model" value={filters.model} onChange={(e) => set("model", e.target.value)} placeholder="such as qwen3.8" />
            <Select label="Engine" value={filters.engine} onChange={(e) => set("engine", e.target.value)}>
              <option value="">Any engine</option>
              {engines.map((o) => (
                <option key={o.value} value={o.value}>{o.value === "other" ? "Other" : engineName(o.value)} ({o.count})</option>
              ))}
            </Select>
            <Select label="Hardware" value={filters.hardware} onChange={(e) => set("hardware", e.target.value)}>
              <option value="">Any hardware</option>
              <optgroup label="Memory class">
                {classes.map((o) => <option key={o.value} value={`class:${o.value}`}>{o.value} ({o.count})</option>)}
              </optgroup>
              <optgroup label="GPU model">
                {gpus.map((o) => <option key={o.value} value={`gpu:${o.value}`}>{o.value} ({o.count})</option>)}
              </optgroup>
            </Select>
            <Select label="Run" value={filters.run} onChange={(e) => set("run", e.target.value)}>
              <option value="">Any run</option>
              {runs.map((o) => <option key={o.value} value={o.value}>{runLabel(o.value)} ({o.count})</option>)}
            </Select>
            <Select label="Thinking observed" value={filters.thinking} onChange={(e) => set("thinking", e.target.value)}>
              <option value="">Any</option>
              <option value="off">Off</option>
              <option value="on">On</option>
              <option value="mixed">Mixed</option>
              <option value="unknown">Unknown</option>
            </Select>
            <Select label="Date" value={String(filters.days)} onChange={(e) => set("days", Number(e.target.value))}>
              <option value="0">Any time</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="365">Last year</option>
            </Select>
            <Select label="Verdict" value={filters.verdict} onChange={(e) => set("verdict", e.target.value)}>
              <option value="">Any verdict</option>
              {(["valid", "noisy", "measured", "verified", "snippet"] as const).map((v) => <option key={v} value={v}>{VERDICT_NAMES[v]}</option>)}
            </Select>
            <Select label="Group by" value={group} onChange={(e) => setGroup(e.target.value as GroupKey)}>
              {(Object.keys(GROUP_NAMES) as GroupKey[]).map((g) => <option key={g} value={g}>{GROUP_NAMES[g]}</option>)}
            </Select>
            <Select label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
              {(Object.keys(SORT_NAMES) as SortKey[]).map((s) => <option key={s} value={s}>{SORT_NAMES[s]}</option>)}
            </Select>
          </div>
          <div className="row small muted" style={{ justifyContent: "space-between" }}>
            <span>
              {visible.length} of {all.length} rows. Speeds are tok/s per request; reports used their own tests, so read them as ranges.
            </span>
            {filtered && <Button size="sm" variant="ghost" onClick={() => setFilters(NO_FILTERS)}>Clear filters</Button>}
          </div>
        </div>
      </Card>

      {shared === null && !error ? (
        <div className="stack" role="status" aria-label="Loading shared results">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} height={44} />)}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState icon="community" title={all.length ? "Nothing matches these filters" : "No shared results yet"}>
          {all.length ? "Clear a filter or turn a source back on." : "Turn on sharing in Settings, then use Share on a valid benchmark result."}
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
                  {SOURCES.map((s) => <span key={s}><i style={{ background: SOURCE_COLOR[s] }} />{SOURCE_NAMES[s]}</span>)}
                </div>
              )}
            </div>
            {sec.groups.map((g) => (
              <Card key={g.key}>
                {group !== "none" && (
                  <h3 style={{ margin: "0 0 4px", fontSize: 15 }}>
                    {g.label} <span className="subtle small">{g.rows.length} {g.rows.length === 1 ? "row" : "rows"}</span>
                  </h3>
                )}
                <GroupChart group={g} sort={sort} />
                <div style={{ marginTop: 10 }}>
                  <RowsTable rows={g.rows} sort={sort} />
                </div>
              </Card>
            ))}
          </section>
        ))
      )}
    </div>
  );
}

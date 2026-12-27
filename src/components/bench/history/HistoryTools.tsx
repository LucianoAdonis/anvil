import { useId, useState } from "react";
import { ENGINE_NAMES, type BenchResult, type EngineKind } from "../../../lib/api";
import { dateTime } from "../../../lib/format";
import { Badge, Button, Icon, Select, TextInput } from "../../ui";
import { INITIAL_FILTERS, ISSUE_LABELS } from "./history";
import type { RunHistory } from "./useRunHistory";
import "./history.css";

type HistoryProps = { history: RunHistory };

function options(values: string[], current: string, label = (value: string) => value) {
  const items = [...new Set([...values, current].filter(Boolean))];
  return items.sort((a, b) => label(a).localeCompare(label(b), undefined, { numeric: true }))
    .map(id => <option key={id} value={id}>{label(id)}</option>);
}

function HistoryFilters({ history }: HistoryProps) {
  const { filters: f, index: { rows }, update } = history;
  return (
    <div className="history-filters">
      <Select label="Result engine" value={f.engine} onChange={e => update({ engine: e.target.value })}>
        <option value="">All engines</option>
        {options(rows.map(x => x.r.engine), f.engine, key => ENGINE_NAMES[key as EngineKind] ?? key)}
      </Select>
      <Select label="Result suite" value={f.suite} onChange={e => update({ suite: e.target.value })}>
        <option value="">All suites</option>
        {options(rows.map(x => x.r.suite), f.suite)}
      </Select>
      <Select label="Result type" value={f.type} onChange={e => update({ type: e.target.value })}>
        <option value="">All types</option>
        {options(rows.map(x => x.type), f.type)}
      </Select>
      <Select label="Result source" value={f.source} onChange={e => update({ source: e.target.value })}>
        <option value="">All sources</option>
        <option value="local">Local engine</option>
        <option value="network">Network or hosted</option>
        <option value="llmbench">Imported from llmbench</option>
      </Select>
      <Select label="Requested thinking" value={f.requested} onChange={e => update({ requested: e.target.value })}>
        <option value="">Any request</option>
        {options(rows.map(x => x.requested), f.requested)}
      </Select>
      <Select label="Observed thinking" value={f.observed} onChange={e => update({ observed: e.target.value })}>
        <option value="">Any observation</option>
        {options(rows.map(x => x.observed), f.observed, v => v === "unknown" ? "Not recorded" : v)}
      </Select>
      <Select label="Parallel slots" value={f.slots} onChange={e => update({ slots: e.target.value })}>
        <option value="">Any slot count</option>
        {options(rows.map(x => x.slots), f.slots, v => v === "unknown" ? "Not recorded" : v)}
      </Select>
      <Select label="Result verdict" value={f.verdict} onChange={e => update({ verdict: e.target.value })}>
        <option value="">All verdicts</option>
        <option value="valid">Valid</option>
        <option value="noisy">Noisy</option>
        <option value="invalid">Invalid</option>
      </Select>
      <TextInput type="date" label="From date" value={f.from} max={f.through || undefined} onChange={e => update({ from: e.target.value })} />
      <TextInput type="date" label="Through date" value={f.through} min={f.from || undefined} onChange={e => update({ through: e.target.value })} />
      {f.from > f.through && f.through && <span className="small" role="alert">Choose an end date on or after the start date.</span>}
    </div>
  );
}

function HistoryFocus({ history }: HistoryProps) {
  const { filters: { focus }, index, goBack } = history;
  if (!focus) return null;
  const reference = focus.kind === "selection" ? null : index.byId.get(focus.id);
  return (
    <div className="history-focus">
      <Button size="sm" onClick={goBack}>Back to history</Button>
      <div>
        <strong>{focus.kind === "race" ? "Like-for-like runs" : focus.kind === "family" ? "Repeat history" : "Selected runs"}</strong>
        {reference && <span className="small muted"> · {reference.model} · {dateTime(reference.created_at)} · {reference.id}</span>}
        {focus.kind === "race" && <div className="small muted">Valid chat runs with matching model, suite, test type, requested and observed thinking, slots and hardware. Missing values match other missing values.</div>}
        {focus.kind === "family" && <div className="small muted">Original runs and their repeats. Each comparison starts from that repeat’s own baseline.</div>}
      </div>
    </div>
  );
}

export function HistoryTools({ history }: HistoryProps) {
  const [expanded, setExpanded] = useState(false);
  const controlsId = useId();
  const { filters: f, update, hasFilters, index, matching, shown, start, checkedIds, pins } = history;
  const active = [f.from, f.through, f.engine, f.suite, f.type, f.requested, f.observed, f.verdict, f.slots, f.source].filter(Boolean).length;
  const hidden = checkedIds.size - shown.filter(r => checkedIds.has(r.id)).length;
  const allChecked = matching.every(r => checkedIds.has(r.id));
  return (
    <div className="history-tools" role="region" aria-label="Browse saved results" tabIndex={-1} ref={history.toolbar}>
      <HistoryFocus history={history} />
      <div className="row">
        <div className="search">
          <Icon name="search" size={16} />
          <input type="search" aria-label="Search saved results" placeholder="Model, label, profile, version or ID" value={f.search}
            title="Match all words across run IDs, model, label, engine, version, suite, profile, quant and hardware"
            onChange={e => update({ search: e.target.value })} />
        </div>
        <select aria-label="Review issues" value={f.issue} onChange={e => update({ issue: e.target.value })}>
          <option value="">All runs</option>
          {Object.entries(ISSUE_LABELS).map(([id, label]) => (
            <option key={id} value={id}>{label} ({index.issueCounts.get(id) ?? 0})</option>
          ))}
        </select>
        <select aria-label="Sort saved results" value={f.sort} onChange={e => update({ sort: e.target.value })}>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="model">By model</option>
          <option value="engine">By engine</option>
          <option value="suite">By suite</option>
          {f.focus?.kind === "race" && <option value="decode">Fastest chat first</option>}
        </select>
        <Button icon="pin" aria-pressed={f.pinned} onClick={() => update({ pinned: !f.pinned })}>Pinned ({pins.size})</Button>
        <Button aria-controls={expanded ? controlsId : undefined} aria-expanded={expanded} iconEnd={expanded ? "chevronDown" : "chevronRight"} onClick={() => setExpanded(!expanded)}>
          {active ? `Filters (${active})` : "Filters"}
        </Button>
      </div>
      {expanded && <div id={controlsId}><HistoryFilters history={history} /></div>}
      {f.issue === "any" && <div className="small muted">Includes noisy and invalid verdicts, forced thinking, settings mismatches, short answers, request errors and missing baselines.</div>}
      {history.pinError && <span role="alert" className="small">Pin changes apply until you leave this page. Local storage is unavailable.</span>}
      <div className="row history-counts">
        <span className="small muted" role="status">
          {matching.length ? `${start + 1}–${start + shown.length} of ${matching.length}` : "0"} {history.filtered ? "matching" : "saved"}
          {hidden > 0 && ` · ${hidden} selected outside this page`}
        </span>
        {hasFilters && <Button size="sm" variant="ghost" icon="x" onClick={() => update({ ...INITIAL_FILTERS, sort: f.sort, focus: f.focus })}>Clear filters</Button>}
        {!!matching.length && <Button size="sm" onClick={history.selectMatches}>
          {`${allChecked ? "Deselect" : "Select"} ${matching.length} ${matching.length === 1 ? "match" : "matches"}`}
        </Button>}
        {checkedIds.size > 0 && <>
          {f.focus?.kind !== "selection" && <Button size="sm" onClick={() => history.drillDown({ kind: "selection" })}>Review {checkedIds.size} selected</Button>}
          <Button size="sm" variant="ghost" onClick={history.clearSelection}>Clear selection</Button>
        </>}
        {history.chart.length > 0 && <Button variant="ghost" size="sm" icon="activity" aria-pressed={history.showChart} onClick={history.toggleChart}>{history.showChart ? "Hide chart" : "Show chart"}</Button>}
      </div>
      {matching.length > 20 && <HistoryPager history={history} chooseSize />}
    </div>
  );
}

export function HistoryPager({ history, chooseSize }: HistoryProps & { chooseSize?: boolean }) {
  const { page, pages, showPage } = history;
  return (
    <div className="row history-pager">
      {chooseSize && <select aria-label="Results per page" value={history.pageSize} onChange={e => history.resize(Number(e.target.value))}>
        {[20, 50, 100].map(size => <option key={size} value={size}>{size} per page</option>)}
      </select>}
      <Button size="sm" disabled={!page} onClick={() => showPage(page - 1)}>Previous page</Button>
      <span className="small muted">Page {page + 1} of {pages}</span>
      <Button size="sm" disabled={page + 1 >= pages} onClick={() => showPage(page + 1)}>Next page</Button>
    </div>
  );
}

export function HistoryLinks({ history, result: r, onCompare }: HistoryProps & {
  result: BenchResult;
  onCompare: (a: string, b: string) => void;
}) {
  const { index, filters: { focus }, drillDown } = history;
  const timing = index.marks.get(r.id);
  const parent = r.repeat_of && r.repeat_of !== r.id && index.byId.get(r.repeat_of);
  const family = index.links.has(r.id);
  return (
    <div className="row history-links" onClick={e => { if (e.target instanceof HTMLButtonElement) e.stopPropagation(); }}>
      {r.repeat_of && <Badge tone={parent ? "accent" : "warn"}>{parent ? "Repeat" : "Missing baseline"}</Badge>}
      {focus?.kind === "family" && parent && (
        <button type="button" aria-label={`Compare ${r.id} with baseline ${parent.id}`} title={parent.id} onClick={() => onCompare(parent.id, r.id)}>Compare with baseline</button>
      )}
      {focus?.kind !== "family" && family && (
        <button type="button" aria-label={`Repeat history for ${r.id}`} onClick={() => drillDown({ kind: "family", id: r.id })}>Repeat history</button>
      )}
      {focus?.kind === "race" ? (focus.id === r.id ? <Badge tone="accent">Reference</Badge> : (
        <button type="button" aria-label={`Compare ${r.id} with reference ${focus.id}`} onClick={() => onCompare(focus.id, r.id)}>Compare with reference</button>
      )) : timing?.mark && (
        <button type="button" aria-label={`Show ${timing.field} like-for-like runs for ${r.id}`} onClick={() => drillDown({ kind: "race", id: r.id })}>
          {timing.field} like-for-like
        </button>
      )}
    </div>
  );
}

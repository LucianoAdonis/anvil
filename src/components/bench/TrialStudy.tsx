import { useState } from "react";
import { api, ENGINE_NAMES, type BenchResult, type TrialStudyReport } from "../../lib/api";
import { dateTime, errorText } from "../../lib/format";
import { modelLabel } from "../../lib/chatView";
import { Badge, Button, Notice, TableWrap } from "../ui";
import { repeatUnavailable } from "./logic";

type Compare = (a: string, b: string) => void;
const findings = {
  improved: "All improved", regressed: "All regressed", mixed: "Mixed", no_direction: "No clear direction", review: "Review",
};
const trends = {
  improved: "Improved", regressed: "Regressed", unchanged: "Unchanged", within_noise: "Within noise", review: "Review",
};

export function TrialStudy({ selected, onCompare }: { selected: BenchResult[]; onCompare: Compare }) {
  if (selected.length < 4 || !selected.some(r => r.scenarios.length && !r.agents)) return null;
  const valid = selected.length <= 16 && new Set(selected.map(r => r.id)).size === selected.length &&
    selected.every(r => !repeatUnavailable(r) && ["suite", "parallel-sweep", "thinking-pair"].includes(r.run_type ?? "suite") && r.scenarios.length > 0);
  const ordered = [...selected].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  return <details className="card">
    <summary>Compare groups of trials</summary>
    {valid ? <Groups key={JSON.stringify(ordered.map(r => r.id))} runs={ordered} onCompare={onCompare} />
      : <p>Choose 4 to 16 distinct local speed results. Use the same workload and thinking state throughout.</p>}
  </details>;
}

function Groups({ runs, onCompare }: { runs: BenchResult[]; onCompare: Compare }) {
  const [first, setFirst] = useState(() => runs.map((_, i) => i < Math.floor(runs.length / 2)));
  const [report, setReport] = useState<TrialStudyReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const a = runs.filter((_, i) => first[i]);
  const b = runs.filter((_, i) => !first[i]);
  const valid = [a, b].every(group => group.length >= 2 && group.length <= 8);
  function regroup(next: boolean[]) {
    setReport(null);
    setSaved(false);
    setError("");
    setFirst(next);
  }
  async function run() {
    setBusy(true);
    setReport(null);
    setSaved(false);
    setError("");
    try { setReport(await api.trialStudy(a.map(r => r.id), b.map(r => r.id))); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!report) return;
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      const file = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
      setSaved(!!(await api.exportSave("anvil-trials.json", file)));
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  return <div className="stack">
    <p>Choose two to eight separate runs per group. Keep each group on one setup. The initial split is oldest first. Check the groups before comparing.</p>
    <TableWrap>
      <table aria-label="Assign trials to groups">
        <thead><tr><th>Group</th><th>Model and test</th><th>Engine build</th><th>When</th></tr></thead>
        <tbody>{runs.map((r, i) => <tr key={r.id}>
          <td><select disabled={busy} aria-label={"Group for trial " + (i + 1)} value={first[i] ? "A" : "B"} onChange={e => regroup(first.map((v, j) => i === j ? e.target.value === "A" : v))}>
            <option value="A">{first[i] ? "A" + (a.indexOf(r) + 1) : "A"}</option>
            <option value="B">{first[i] ? "B" : "B" + (b.indexOf(r) + 1)}</option>
          </select></td>
          <td>{modelLabel(r.model)} · {r.suite} · thinking {r.thinking}</td>
          <td>{ENGINE_NAMES[r.engine]} · {r.engine_version || "Unknown"}</td>
          <td>{dateTime(r.created_at)}</td>
        </tr>)}</tbody>
      </table>
    </TableWrap>
    <div className="row">
      <Button loading={busy} disabled={!valid} onClick={() => void run()}>Compare {a.length} vs {b.length} trials</Button>
      <Button variant="ghost" disabled={busy} onClick={() => regroup(first.map(v => !v))}>Swap groups</Button>
      {report && <Button disabled={busy} onClick={() => void save()}>Save anonymous study</Button>}
      {saved && <span role="status">Study saved.</span>}
    </div>
    {!valid && <Notice tone="warn">Each group needs two to eight runs.</Notice>}
    {error && <Notice tone="error">{error}</Notice>}
    {report && <StudyReadings data={report} a={a} b={b} onCompare={onCompare} />}
  </div>;
}

function StudyReadings({ data, a, b, onCompare }: { data: TrialStudyReport; a: BenchResult[]; b: BenchResult[]; onCompare: Compare }) {
  return <>
    <div role="status">Thinking {data.thinking} · A has {data.before.slots} slots and {data.before.context} context · B has {data.after.slots} slots and {data.after.context} context</div>
    {data.changes.length > 0 && <Notice tone="info">This measures the combined change. Recorded differences include {data.changes.join(", ").toLowerCase()}.</Notice>}
    <p>Each measurement checks all {a.length * b.length} A and B pairs from {a.length + b.length} trials. Pairs reuse runs. A direction needs agreement across every pair.</p>
    {data.rows.map(row => <details key={row.metric}>
      <summary>{row.metric} <Badge tone={row.finding === "improved" ? "ok" : row.finding === "regressed" ? "bad" : row.finding === "no_direction" ? "neutral" : "warn"}>{findings[row.finding]}</Badge></summary>
      <p className="small">A · {row.before.join(" / ")}<br />B · {row.after.join(" / ")}</p>
      <TableWrap maxHeight={270}>
        <table aria-label={"Pairs for " + row.metric}>
          <thead><tr><th>Trials</th><th>Change</th><th>Evidence</th><th>Review</th></tr></thead>
          <tbody>{row.pairs.map(p => <tr key={p.a + "-" + p.b}>
            <td>A{p.a} vs B{p.b}</td><td>{p.delta}</td><td>{trends[p.trend]}</td>
            <td><Button size="sm" aria-label={"Open A" + p.a + " vs B" + p.b} onClick={() => onCompare(a[p.a - 1].id, b[p.b - 1].id)}>Open pair</Button></td>
          </tr>)}</tbody>
        </table>
      </TableWrap>
    </details>)}
    <p className="small muted">Mixed includes disagreement and pairs within noise. Review means at least one pair lacks reliable evidence. The JSON omits model names, run IDs, timestamps and free text.</p>
  </>;
}

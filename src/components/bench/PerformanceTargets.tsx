import { useState } from "react";
import { api, type BenchResult, type PerformanceLimits, type PerformanceOutcome, type PerformanceReport } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Notice, Select, TableWrap, TextInput } from "../ui";

const KEY = "anvil.performance-targets.v1";
const labels = { first_ms: "First token by (ms)", reply_ms: "Full reply by (ms)", min_tps: "At least (tok/s)", meet: "Requests meeting all (%)" };
const fields = Object.keys(labels) as (keyof typeof labels)[];
const initial = { first_ms: "2000", reply_ms: "", min_tps: "", meet: "100" };
type Draft = typeof initial;

function parse(draft: Draft, scenario: string): PerformanceLimits {
  const number = (key: keyof Draft) => {
    const text = draft[key].trim();
    if (!text) return null;
    const value = Number(text);
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(text) || value <= 0 || value > 1e9) throw Error(labels[key] + " needs a positive number up to 1 billion.");
    return value;
  };
  const meet = number("meet");
  if (!meet || !Number.isInteger(meet) || meet > 100) throw Error("Use a whole percentage from 1 to 100.");
  const limits = { first_ms: number("first_ms"), reply_ms: number("reply_ms"), min_tps: number("min_tps"), meet, scenario: scenario || null };
  if (!limits.first_ms && !limits.reply_ms && !limits.min_tps) throw Error("Set a first-token time, reply time or writing speed.");
  return limits;
}

function saved(): Draft | null {
  try {
    const item = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!item || fields.some(field => item[field] !== null && typeof item[field] !== "number")) return null;
    const draft = Object.fromEntries(fields.map(field => [field, String(item[field] ?? "")])) as Draft;
    parse(draft, "");
    return draft;
  } catch { return null; }
}

function Verdict({ value }: { value: PerformanceOutcome }) {
  return <Badge tone={value === "met" ? "ok" : value === "missed" ? "bad" : "warn"}>
    {value === "met" ? "Met" : value === "missed" ? "Missed" : "Review"}
  </Badge>;
}

function Evidence({ report }: { report: PerformanceReport }) {
  return <>
    <div className="row" role="status"><Verdict value={report.outcome} />
      <span>Thinking requested {report.thinking} · {report.slots ?? "Unknown"} parallel slots</span>
    </div>
    {report.reasons.map(reason => <Notice key={reason} tone="warn">{reason}</Notice>)}
    <TableWrap>
      <table aria-label="Performance targets by scenario">
        <thead><tr><th>Scenario</th><th>At once</th><th>Met</th><th>Needed</th><th>Result</th></tr></thead>
        <tbody>{report.rows.map(row => <tr key={row.scenario}>
          <th scope="row">{row.scenario}</th><td>{row.concurrency}</td>
          <td>{row.matched} of {row.attempted}</td><td>{row.needed}</td><td><Verdict value={row.outcome} /></td>
        </tr>)}</tbody>
      </table>
    </TableWrap>
    {report.rows.map(row => <details key={row.scenario}>
      <summary>{row.scenario} · Request details</summary>
      <p>Late first tokens {row.late_first} · Late replies {row.late_reply} · Below writing speed {row.slow_decode}</p>
      {row.misses.length > 0 && <p>Missed on recorded replies {row.misses.join(", ")}.</p>}
      {row.missing.length > 0 && <p>Cannot score replies {row.missing.join(", ")}. Check for incomplete timings, estimated token counts, early endings or buffered replies.</p>}
      {(row.errors > 0 || row.early > 0) && <p>Errors {row.errors} · Early endings {row.early}. Review the original measurements.</p>}
      {row.first_p95_ms !== null && row.reply_p95_ms !== null
        ? <p>Observed p95 wait for first token {row.first_p95_ms.toFixed(1)} ms · Full reply {row.reply_p95_ms.toFixed(1)} ms</p>
        : <p>p95 timing requires at least 20 complete requests with no missing timings.</p>}
    </details>)}
    <p className="muted small">Only enabled limits count. A reply can miss several limits. Reply numbers follow the saved trace and exclude request errors. These measurements describe this run only.</p>
  </>;
}

/** Compare one local run against absolute targets. Only explicitly saved numeric
 * limits carry over to other runs. Every new run starts with all scenarios. */
export function PerformanceTargets({ result }: { result: BenchResult }) {
  const [stored, setStored] = useState(saved);
  const [draft, setDraft] = useState(stored ?? initial);
  const [scenario, setScenario] = useState("");
  const [report, setReport] = useState<PerformanceReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  function clear() { setReport(null); setError(""); setFeedback(""); }

  async function check() {
    clear();
    setBusy(true);
    try { setReport(await api.performanceTargets(result.id, parse(draft, scenario))); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  function remember(remove: boolean) {
    setError("");
    setFeedback("");
    try {
      if (remove) {
        localStorage.removeItem(KEY);
        setStored(null);
        setFeedback("Forgot the saved limits. This draft stays open.");
      } else {
        const { first_ms, reply_ms, min_tps, meet } = parse(draft, "");
        localStorage.setItem(KEY, JSON.stringify({ first_ms, reply_ms, min_tps, meet }));
        setStored(draft);
        setFeedback("Saved the numeric limits on this device for future results.");
      }
    } catch (e) { setError(errorText(e)); }
  }

  return <details className="card">
    <summary>Check performance targets</summary>
    <div className="stack">
      <p>Use the saved requests. The first token can be reasoning text. Each reply must meet every enabled limit. Clear a limit to skip it.</p>
      <Select label="Check scenario" disabled={busy} value={scenario} onChange={e => { clear(); setScenario(e.target.value); }}>
        <option value="">All scenarios, scored separately</option>
        {result.scenarios.map(s => <option value={s.id} key={s.id}>{s.id}</option>)}
      </Select>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 145px), 1fr))", gap: 12 }}>
        {fields.map(key => <TextInput key={key} label={labels[key]} inputMode="decimal" disabled={busy} value={draft[key]} placeholder="No limit"
          onChange={e => { clear(); setDraft({ ...draft, [key]: e.target.value }); }} />)}
      </div>
      <div className="row">
        <Button variant="primary" loading={busy} onClick={() => void check()}>Check saved requests</Button>
        <Button disabled={busy} onClick={() => remember(false)}>Save limits</Button>
        {stored && <>
          <Button disabled={busy} variant="ghost" onClick={() => { clear(); setDraft(stored); }}>Restore limits</Button>
          <Button disabled={busy} variant="ghost" onClick={() => remember(true)}>Forget limits</Button>
        </>}
      </div>
      {feedback && <span role="status">{feedback}</span>}
      {error && <Notice tone="error">{error}</Notice>}
      {report && <Evidence report={report} />}
    </div>
  </details>;
}

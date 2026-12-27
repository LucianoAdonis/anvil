import { useEffect, useRef, useState } from "react";
import { api, ENGINE_NAMES, type BenchResult, type ChangeCheck, type ChangeIntent, type ChangeReading, type PerformanceLimits } from "../../lib/api";
import { dateTime, errorText } from "../../lib/format";
import { modelLabel } from "../../lib/chatView";
import { useGoTo } from "../../lib/nav";
import { Badge, Button, Drawer, Notice, Select, TableWrap, TextInput } from "../ui";
import { repeatUnavailable } from "./logic";
import { changeNames, choices, maxPlans, readPlans, safeRun, validLimits, writePlans, type Choice, type Plan } from "./planStorage";

const when = (ms: number) => dateTime(new Date(ms).toISOString());
const title = (r: BenchResult) => [modelLabel(r.model), ENGINE_NAMES[r.engine], r.suite, "thinking " + r.thinking, dateTime(r.created_at), r.id.slice(-4)].join(" · ");
type Save = (p: Plan | null) => void;

export function ChangePlans({ onClose }: { onClose: () => void }) {
  const [book, setBook] = useState(readPlans);
  const [selected, select] = useState(() => book?.plans[0]?.baseline ?? "");
  const [runs, setRuns] = useState<BenchResult[] | null>(null);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState(false);
  useEffect(() => {
    let live = true;
    api.resultsSummaries().then(res => { if (live) setRuns(res); }).catch(e => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, []);
  const plans = book?.plans ?? [];
  const current = plans.find(p => p.baseline === selected);
  const counts = new Map<string, number>();
  for (const r of runs ?? []) counts.set(r.id, 1 + (counts.get(r.id) ?? 0));
  const speed = (runs ?? []).filter(r => !repeatUnavailable(r) && safeRun(r.id) && counts.get(r.id) === 1 &&
    r.scenarios.length > 0 && ["suite", "parallel-sweep", "thinking-pair"].includes(r.run_type ?? "suite"));
  const run = speed.find(r => r.id === selected);
  const children = speed.filter(r => r.repeat_of === selected && r.id !== selected);
  function switchPlan(next: string) {
    select(next);
    setRemove(false);
    setError("");
  }
  function save(next: Plan | null) {
    if (!book) return;
    try {
      const others = plans.filter(p => p.baseline !== selected);
      const updated = writePlans(book.raw, next ? [next, ...others] : others);
      setBook(updated);
      switchPlan(updated.plans[0]?.baseline ?? "");
    } catch (e) { setError(errorText(e)); }
  }
  return <Drawer title="Change plans" subtitle="Home · Local speed tests" onClose={onClose} width={620}>
    <div className="stack">
      <p>Choose what to change, set a target and return here after repeating the baseline. Plans stay on this device and include local run IDs that may contain model names.</p>
      {!book && <Notice tone="error">Local plans are unavailable or unreadable. Existing data was left untouched.</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {book && runs === null && !error && <p role="status">Reading saved runs…</p>}
      {book && runs && <>
        {plans.length > 0 && <Select label="Saved plan" value={selected} onChange={e => switchPlan(e.target.value)}>
          <option value="">New change plan</option>
          {plans.map(p => {
            const r = speed.find(x => x.id === p.baseline);
            return <option key={p.baseline} value={p.baseline}>{p.decision ? choices[p.decision.choice] : "Open"} · {changeNames[p.intent]} · {r ? title(r) : "Unavailable · " + when(p.saved)}</option>;
          })}
        </Select>}
        {current ? <>
          <div className="row"><h3>{changeNames[current.intent]}</h3><Badge>{children.length} direct repeats</Badge></div>
          <p className="small">Planned {when(current.saved)} · {goals(current.limits)}</p>
          {run ? <Saved key={current.baseline} plan={current} source={run} repeats={children} save={save} close={onClose} />
            : <Notice tone="warn">This baseline is missing, duplicated or unsupported. Restore the original file and reopen this panel to recover the plan.</Notice>}
          {remove ? <div className="row">
            <Button variant="danger" onClick={() => save(null)}>Forget plan and decision</Button>
            <Button onClick={() => setRemove(false)}>Cancel</Button>
          </div> : <Button variant="ghost" onClick={() => setRemove(true)}>Forget plan</Button>}
          <p className="small muted">Forgetting a plan leaves all benchmark files in place.</p>
        </> : plans.length >= maxPlans ? <Notice>All {maxPlans} plan slots are in use. Forget a plan to make room.</Notice>
          : <Draft runs={speed.filter(r => !plans.some(p => p.baseline === r.id))} save={save} />}
      </>}
    </div>
  </Drawer>;
}

function goals(l: PerformanceLimits) {
  return [l.first_ms && "First token ≤ " + l.first_ms + " ms", l.reply_ms && "Reply ≤ " + l.reply_ms + " ms",
    l.min_tps && "Decode ≥ " + l.min_tps + " tok/s", l.meet + "% in every scenario"].filter(Boolean).join(" · ");
}

function Draft({ runs, save }: { runs: BenchResult[]; save: Save }) {
  const [id, setId] = useState(runs[0]?.id ?? "");
  const [intent, setIntent] = useState<ChangeIntent>("slots");
  const [first, setFirst] = useState("");
  const [reply, setReply] = useState("");
  const [rate, setRate] = useState("");
  const [pct, setPct] = useState("100");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  if (!runs.length) return <Notice>Run a local speed test or choose an existing plan. Each baseline can have one saved plan.</Notice>;
  const limits = { first_ms: first ? Number(first) : null, reply_ms: reply ? Number(reply) : null, min_tps: rate ? Number(rate) : null, meet: Number(pct), scenario: null };
  async function prepare() {
    setBusy(true);
    setError("");
    try {
      const source = runs.find(r => r.id === id);
      if (!source) throw new Error("Reopen the plan to refresh saved runs.");
      const report = await api.changeCheck(source, null, intent, limits);
      if (!live.current) return;
      if (report.before.outcome === "review") throw new Error("Use a baseline with reliable timings and verified settings.");
      save({ baseline: id, stamp: report.before.stamp, intent, limits, saved: Date.now(), decision: null });
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  return <>
    <Select label="Speed baseline" value={id} disabled={busy} onChange={e => { setId(e.target.value); setError(""); }}>
      {runs.map(r => <option key={r.id} value={r.id}>{title(r)}</option>)}
    </Select>
    <Select label="Planned change" value={intent} disabled={busy} onChange={e => { setIntent(e.target.value as ChangeIntent); setError(""); }}>
      {Object.entries(changeNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </Select>
    <p>Set at least one threshold. A request must meet all selected limits together. Each scenario must meet the required share.</p>
    <div className="plan-limits">
      <TextInput label="First token by (ms)" type="number" min="0" step="any" value={first} disabled={busy} onChange={e => setFirst(e.target.value)} />
      <TextInput label="Full reply by (ms)" type="number" min="0" step="any" value={reply} disabled={busy} onChange={e => setReply(e.target.value)} />
      <TextInput label="Minimum decode (tok/s)" type="number" min="0" step="any" value={rate} disabled={busy} onChange={e => setRate(e.target.value)} />
      <TextInput label="Required share (%)" type="number" min="1" max="100" step="1" value={pct} disabled={busy} onChange={e => setPct(e.target.value)} />
    </div>
    {!validLimits(limits) && <p className="small muted">Use positive limits up to 1 billion and a whole share from 1 to 100.</p>}
    {error && <Notice tone="error">{error}</Notice>}
    <Button variant="primary" loading={busy} disabled={!validLimits(limits)} onClick={() => void prepare()}>Check baseline and save plan</Button>
  </>;
}

function Saved({ plan, source, repeats, save, close }: { plan: Plan; source: BenchResult; repeats: BenchResult[]; save: Save; close: () => void }) {
  const [id, select] = useState(plan.decision?.repeat ?? "");
  const picked = repeats.find(r => r.id === id);
  const missing = id && !picked;
  return <>
    {plan.decision && <Notice>Personal decision recorded {when(plan.decision.saved)} · {choices[plan.decision.choice]}. Recheck the selected evidence below. No engine settings were applied.</Notice>}
    {repeats.length > 0 || missing ? <Select label="Direct repeat" value={id} onChange={e => select(e.target.value)}>
      <option value="">Baseline only</option>
      {missing && <option value={id}>Saved repeat unavailable</option>}
      {repeats.map(r => <option value={r.id} key={r.id}>{plan.decision?.repeat === r.id ? "Recorded · " : ""}
        {Date.parse(r.created_at) < plan.saved ? "Before plan · " : ""}{title(r)}</option>)}
    </Select> : <Notice>After making your change, review the repeat setup and run the same test. Return to Home to check your plan.</Notice>}
    {missing ? <Notice tone="warn">The recorded repeat is missing, duplicated or unsupported. Select another repeat or review the baseline.</Notice>
      : <Review key={id} plan={plan} source={source} repeat={picked} save={save} close={close} />}
    {plan.decision && <Button size="sm" onClick={() => save({ ...plan, decision: null })}>Reopen plan and clear decision</Button>}
  </>;
}

function Review({ plan, source, repeat, save, close }: { plan: Plan; source: BenchResult; repeat?: BenchResult; save: Save; close: () => void }) {
  const go = useGoTo();
  const [report, setReport] = useState<ChangeCheck>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<Choice | "">("");
  const [copied, setCopied] = useState("");
  const live = useRef(false);
  const { baseline, intent, limits, stamp } = plan;
  const id = repeat?.id ?? null;
  useEffect(() => {
    live.current = true;
    let active = true;
    api.changeCheck(source, repeat ?? null, intent, limits).then(result => {
      if (!active) return;
      if (result.before.stamp !== stamp) throw new Error("The saved baseline changed. Restore the original or create a new plan.");
      setReport(result);
    }).catch(e => { if (active) setError(errorText(e)); });
    return () => { active = false; live.current = false; };
  }, [source, repeat, intent, limits, stamp]);
  function open(intent: string) { close(); go("benchmarks", intent); }
  async function record() {
    if (!id || !choice || !report?.after) return;
    setBusy(true);
    setError("");
    try {
      const fresh = await api.changeCheck(source, repeat ?? null, intent, limits);
      if (!live.current) return;
      if (fresh.before.stamp !== stamp || fresh.after?.stamp !== report.after.stamp) {
        setReport(undefined);
        throw new Error("The evidence changed during review. Reopen the plan to check it.");
      }
      save({ ...plan, decision: { choice, repeat: id, stamp: fresh.after.stamp, saved: Date.now() } });
      setChoice("");
      setCopied("");
    } catch (e) { setReport(undefined); setError(errorText(e)); }
    finally { setBusy(false); }
  }
  if (!report) return error ? <Notice tone="error">{error}</Notice> : <p role="status">Checking saved evidence…</p>;
  const { before, after, relative } = report;
  const replaced = after && plan.decision && plan.decision.repeat === id && plan.decision.stamp !== after.stamp;
  const retro = repeat && Date.parse(repeat.created_at) < plan.saved;
  // No run IDs, names, timestamps, response text or fingerprints in the copy.
  const summary = (r: ChangeReading) => ({ thinking: r.thinking, slots: r.slots, context: r.context, outcome: r.outcome,
    scenarios: r.scenarios.map(({ matched, attempted, needed, outcome }, i) => ({ number: i + 1, matched, attempted, needed, outcome })) });
  const share = after && JSON.stringify({ intent, limits, retrospective: !!retro, baseline: summary(before), repeat: summary(after),
    intended_change_observed: report.intent_met, changes: report.changes, relative, review: report.reasons,
    personal_decision: plan.decision?.repeat === id && !replaced ? plan.decision.choice : null }, null, 2);
  const locked = !!plan.decision;
  return <>
    {replaced && <Notice tone="warn">The recorded repeat has changed. The earlier decision does not apply to this evidence.</Notice>}
    {retro && <Notice>This repeat predates the plan. Treat this as a retrospective check.</Notice>}
    <div className="row">
      <Button size="sm" onClick={() => open("repeat:" + baseline)}>Review repeat setup</Button>
      <Button size="sm" variant="ghost" onClick={() => open("result:" + baseline)}>Open baseline</Button>
      {id && <Button size="sm" variant="ghost" onClick={() => open("result:" + id)}>Open repeat</Button>}
    </div>
    <p>Thinking {before.thinking} · {before.slots}{after && " → " + after.slots} slots · {before.context}{after && " → " + after.context} context</p>
    {after && <div className="card stack">
      <strong>{report.intent_met === true ? (intent === "control" ? "No recorded setup differences" : "Planned setup observed") : report.intent_met === false ? "Setup differs from plan" : "Setup unverified"}</strong>
      <p>Recorded differences · {report.changes.join(", ") || "None detected"}</p>
      <p className="small muted">Only recorded settings can be checked. Identical model labels do not prove identical weights.</p>
    </div>}
    <h3>Target coverage</h3>
    <TableWrap><table>
      <thead><tr><th>Scenario</th><th>Baseline · {before.outcome}</th>{after && <th>Repeat · {after.outcome}</th>}</tr></thead>
      <tbody>{before.scenarios.map((s, i) => <tr key={s.scenario}><td>{s.scenario}</td><td><Coverage row={s} /></td>
        {after && <td><Coverage row={after.scenarios[i]} /></td>}</tr>)}</tbody>
    </table></TableWrap>
    {relative && <Notice tone={relative === "regression" ? "warn" : "info"}>
      {relative === "regression" ? "A relative regression was detected." : relative === "inconclusive" ? "Relative change is inconclusive." : "No relative regression detected."}
      {" "}Meeting a deadline can still leave a slower result.
    </Notice>}
    {report.reasons.length > 0 && <Notice tone="warn">{report.reasons.join(" ")}</Notice>}
    {share && <details className="card"><summary>Share a redacted check</summary>
      <p className="small">Scenarios use their position in the workload. Review the numbers before sharing.</p>
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{share}</pre>
      <Button size="sm" onClick={async () => {
        try { await navigator.clipboard.writeText(share); setCopied(share); }
        catch { setError("Clipboard unavailable. Select the preview to copy it manually."); }
      }}>{copied === share ? "Copied" : "Copy check"}</Button>
    </details>}
    {after && !locked && <>
      <Select label="Personal decision" value={choice} disabled={busy} onChange={e => setChoice(e.target.value as Choice | "")}>
        <option value="">Choose a decision</option>
        {Object.entries(choices).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </Select>
      <p className="small muted">This records your judgment only. Any changes to the server or profile are up to you.</p>
      <Button loading={busy} disabled={!choice} variant="primary" onClick={() => void record()}>Record decision</Button>
    </>}
    {error && <Notice tone="error">{error}</Notice>}
  </>;
}

function Coverage({ row }: { row: ChangeReading["scenarios"][number] }) {
  return <>{row.matched}/{row.attempted} · {row.outcome}<br /><span className="small muted">{row.needed} required</span></>;
}

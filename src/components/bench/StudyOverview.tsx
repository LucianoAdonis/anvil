import type { CheckStudyReport, Counts, Exclusion } from "../../lib/checkStudy";
import { Badge, Notice, TableWrap } from "../ui";

const exclusions: Record<Exclusion, string> = {
  duplicate: "Missing or duplicate ID, or repeated time",
  target: "Different engine, model or local endpoint",
  version: "Different version or unsupported source",
  settings: "Different recorded setup or conflicting settings",
  passes: "Different number of code passes",
  thinking: "Different or inconsistent thinking evidence",
  items: "Unknown tasks, duplicate attempts or inconsistent totals",
  diagnostic: "Diagnostic trials hidden",
  older: "Beyond the trial limit",
};

function OutcomeHead() {
  return <>
    <th scope="col">Passed</th><th scope="col">Wrong</th><th scope="col">Blank</th>
    <th scope="col">Requests failed</th><th scope="col">Missing</th><th scope="col">Ungraded</th>
  </>;
}
function OutcomeCells({ c }: { c: Counts }) {
  return <><td>{c.passed}</td><td>{c.wrong}</td><td>{c.empty}</td>
    <td>{c.failed}</td><td>{c.missing}</td><td>{c.ungraded}</td></>;
}

function TrialHistory({ report: r }: { report: CheckStudyReport }) {
  const skipped = Object.keys(r.skipped) as Exclusion[];
  return <details>
    <summary>Which trials qualified?</summary>
    <div className="stack">
      <p>Trials use the same local model ID, engine and port, app and check versions, recorded hardware, profile,
        snapshot, requested and observed thinking, and pass count. The study checks individual records against the task bank.
        Later trials, undated results and other check types are outside the window.</p>
      {!!r.trials.length && <TableWrap maxHeight={300}>
        <table aria-label="Included trials">
          <thead><tr><th scope="col">Trial</th><th scope="col">Local time</th>
            <th scope="col">Run status</th><OutcomeHead /></tr></thead>
          <tbody>{r.trials.map((t,i) => <tr key={t.time}>
            <th scope="row">T{i+1}{t.anchor && " · selected"}</th>
            <td><time dateTime={t.time}>{new Date(t.time).toLocaleString()}</time></td>
            <td>{t.validity} {!t.clean && <Badge tone="warn">Diagnostic</Badge>}</td>
            <OutcomeCells c={t.counts} />
          </tr>)}</tbody>
        </table>
      </TableWrap>}
      {skipped.length > 0 ? <div>
        <h4>Skipped results</h4>
        <ul>{skipped.map(key => <li key={key}>{exclusions[key]} · {r.skipped[key]}</li>)}</ul>
        <p className="small muted">One reason per skipped result. Older records past the limit may have further issues.</p>
      </div> : <p>No results skipped within this window.</p>}
    </div>
  </details>;
}

function ByGroup({ report: r }: { report: CheckStudyReport }) {
  const title = r.kind === "tool" ? "Tool mode" : r.kind === "code" ? "Task type" : "Question category";
  return <section className="stack" aria-label="Group results">
    <h4>{title} breakdown</h4>
    <p className="small muted">Attempt counts include all shown trials and passes. The last two columns count items with enough graded trials.
      Recurring and variable can overlap. A dash means no item qualified.</p>
    <TableWrap maxHeight={280}>
      <table aria-label="Results by group">
        <thead><tr><th scope="col">{title}</th><th scope="col">Items</th><OutcomeHead />
          <th scope="col">Recurring</th><th scope="col">Variable</th></tr></thead>
        <tbody>{r.groups.map(g => {
          const eligible = r.rows.filter(row => row.group === g.group && row.pattern !== "insufficient").length;
          return <tr key={g.group}>
            <th scope="row">{g.group}</th><td>{g.tasks}</td><OutcomeCells c={g.counts} />
            <td>{eligible ? `${g.recurring} of ${eligible}` : "-"}</td>
            <td>{eligible ? `${g.unstable} of ${eligible}` : "-"}</td>
          </tr>;
        })}</tbody>
      </table>
    </TableWrap>
  </section>;
}

function CodePasses({ report: r }: { report: CheckStudyReport }) {
  return <details>
    <summary>Compare code attempts by pass number</summary>
    <div className="stack">
      <p>Each pass repeats the same tasks. Compare outcomes at each pass position across all shown trials.
        This breakdown does not establish learning or improvement over time.</p>
      <TableWrap>
        <table aria-label="Code attempts by pass">
          <thead><tr><th scope="col">Pass</th><OutcomeHead /></tr></thead>
          <tbody>{r.by_pass.map((c,i) => <tr key={i}>
            <th scope="row">{i+1}</th><OutcomeCells c={c} />
          </tr>)}</tbody>
        </table>
      </TableWrap>
    </div>
  </details>;
}

function ToolPairs({ pairs: p }: { pairs: NonNullable<CheckStudyReport["tool_pairs"]> }) {
  return <section aria-label="Paired tool outcomes">
    <h4>Same task with both tool menus</h4>
    <p>Each pair follows a single task in one eligible trial, with all tools and with the smaller loadout.
      The counts describe these tasks only. Different results do not establish which menu caused them.</p>
    <dl className="bench-readings">
      <div><dt>Passed both</dt><dd>{p.both}</dd></div>
      <div><dt>All tools only</dt><dd>{p.all_only}</dd></div>
      <div><dt>Loadout only</dt><dd>{p.loadout_only}</dd></div>
      <div><dt>Neither</dt><dd>{p.neither}</dd></div>
      <div><dt>Excluded</dt><dd>{p.excluded}</dd></div>
    </dl>
  </section>;
}

export function StudyOverview({ report: r }: { report: CheckStudyReport }) {
  const eligible = r.trials.filter(t => t.clean).length;
  const eligibleItems = r.rows.filter(row => row.pattern !== "insufficient").length;
  const c = r.counts;
  return <>
    {r.preview && <Notice>Browser example with synthetic trials. Open the desktop app to study saved checks.</Notice>}
    <section aria-label="Trial coverage">
      <h4>{eligible} of {r.trials.length} trials eligible for patterns</h4>
      <p>Thinking requested {r.requested} · observed {r.observed} · slots {r.slots == null ? "unknown" : `${r.slots} (${r.reported_slots ? "reported" : "assumed"})`}
        {r.kind === "code" && ` · ${r.passes} ${r.passes === 1 ? "pass" : "passes"} per task`}</p>
      <p className="small muted">{!r.build_known && "Engine build unknown. "}
        Matching records cannot confirm identical weights or actual settings. Repeated tasks are not independent samples.
        These counts describe specific built-in checks and do not measure general model quality.</p>
      {eligible < 3 && <Notice>Patterns need at least three complete, valid trials with the same recorded setup.</Notice>}
      {eligible >= 3 && <p>{eligibleItems} of {r.rows.length} items have enough graded trials for a pattern.</p>}
      {eligible < r.trials.length && <p>Diagnostic trials stay in attempt counts. They do not contribute to patterns or tool pairs.</p>}
      {!r.trials.some(t => t.anchor) && <p>The selected result sets the end date. Its diagnostic trial is hidden.</p>}
    </section>
    <TrialHistory report={r} />
    {!!r.trials.length && <>
      {(c.failed > 0 || c.missing > 0 || c.empty > 0 || c.ungraded > 0) && <Notice>
        {c.failed > 0 && `${c.failed} ${c.failed === 1 ? "request" : "requests"} failed. Check the local server. `}
        {c.missing > 0 && `${c.missing} ${c.missing === 1 ? "attempt has" : "attempts have"} no record. Check for interrupted runs. `}
        {c.empty > 0 && `${c.empty} ${c.empty === 1 ? "quality reply was" : "quality replies were"} blank. Review the output cap and template. `}
        {c.ungraded > 0 && `${c.ungraded} ${c.ungraded === 1 ? "attempt" : "attempts"} had no hidden test count. Check the grader. `}
        These outcomes are separate from wrong attempts here. The original score stays unchanged.
      </Notice>}
      <ByGroup report={r} />
      {r.by_pass.length > 1 && <CodePasses report={r} />}
      {r.tool_pairs && <ToolPairs pairs={r.tool_pairs} />}
    </>}
  </>;
}

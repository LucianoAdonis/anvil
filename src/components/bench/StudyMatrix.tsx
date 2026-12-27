import { useState } from "react";
import type { CheckRow, CheckStudyReport, Flag, Outcome, Pattern } from "../../lib/checkStudy";
import { Badge, Button, Select, TableWrap } from "../ui";

const labels: Record<Outcome, string> = {
  passed: "Pass", wrong: "Wrong", empty: "Blank", failed: "Request failed", missing: "Missing", ungraded: "Ungraded",
};
const patterns: Record<Pattern, string> = {
  passes: "Always passed", misses: "Always missed", changes: "Changed across trials",
  split: "Split within a trial", insufficient: "Too few trials",
};
const indicators: Record<Flag, string> = {
  capped: "Hit output cap", text_call: "Tool call as text", invalid_call: "Invalid call",
  repeated_call: "Repeated failure", no_edits: "No edits", no_tests: "No test run", failed_call: "Failed call",
};

const flags = Object.keys(indicators) as Flag[];
const recurring = (r: CheckRow) => r.graded >= 3 && r.missed >= 2;
const changed = (r: CheckRow) => r.pattern === "changes" || r.pattern === "split";
const issue = (r: CheckRow, filter: string) => {
  if (!filter) return true;
  if (filter === "recurring") return recurring(r);
  if (filter === "variable") return changed(r);
  if (filter in indicators) return !!r.flags[filter as Flag];
  if (filter in labels) return r.outcomes.some(trial => trial.some(outcome => outcome === filter));
  return r.pattern === filter;
};

function TaskRow({ row }: { row: CheckRow }) {
  return <tr>
    <th scope="row"><span className="mono">{row.task}</span><br /><span className="muted">{row.group}</span></th>
    <td>
      {patterns[row.pattern]}
      <div className="small muted">{row.missed} of {row.graded} graded trials had a miss</div>
      {row.split > 0 && <div className="small muted">{row.split} had split passes</div>}
      {recurring(row) && <Badge tone="warn">Recurring</Badge>}
    </td>
    {row.outcomes.map((attempts, index) => <td key={index}>
      {attempts.map((value, pass) => <div key={pass}>
        {attempts.length > 1 && <span className="muted">{pass+1} · </span>}
        <span className={`study-${value}`}>{labels[value]}</span>
      </div>)}
    </td>)}
    <td>{flags.map(key => row.flags[key] > 0 && <div key={key}>{indicators[key]} · {row.flags[key]}</div>)}</td>
  </tr>;
}

export function StudyMatrix({ report }: { report: CheckStudyReport }) {
  const [filter, setFilter] = useState("");
  const [group, setGroup] = useState("");
  const data = report.rows;
  const showing = data.filter(row => (!group || row.group === group) && issue(row,filter));
  const visibleFlags = flags.filter(key => data.some(row => row.flags[key] > 0));
  const signal = (key: Flag) => data.some(r => r.flags[key] > 0);

  return <section className="stack" aria-label="Check patterns">
    <h4>Task history</h4>
    <p>Patterns need three or more complete, valid trials with graded outcomes for the item. A miss means at least one wrong attempt.
      Recurring means at least two trials had a miss. Counts describe only the trials shown.</p>
    <div className="row">
      <Select label="Task group" value={group} onChange={e => setGroup(e.target.value)}>
        <option value="">All groups</option>
        {report.groups.map(g => <option key={g.group} value={g.group}>{g.group}</option>)}
      </Select>
      <Select label="Find tasks" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">All tasks</option>
        <optgroup label="Eligible trials">
          <option value="recurring">Recurring misses</option>
          <option value="variable">Variable outcomes</option>
          <option value="misses">Always missed</option>
          <option value="passes">Always passed</option>
          {report.passes > 1 && <option value="split">Split within a trial</option>}
          <option value="insufficient">Too few graded trials</option>
        </optgroup>
        <optgroup label="Any shown attempt">
          <option value="wrong">Wrong</option>
          <option value="failed">Request failed</option>
          <option value="missing">Missing</option>
          {report.kind === "quality" && <option value="empty">Blank answer</option>}
          {report.kind === "code" && <option value="ungraded">Ungraded</option>}
          {visibleFlags.map(key => <option key={key} value={key}>{indicators[key]}</option>)}
        </optgroup>
      </Select>
      <span className="small muted" role="status">{showing.length} of {data.length} items</span>
      {(group || filter) && <Button size="sm" variant="ghost" onClick={() => { setFilter(""); setGroup(""); }}>Clear task filters</Button>}
    </div>
    <p className="small muted">T1 is the earliest trial. * marks a diagnostic trial excluded from patterns.
      {report.passes > 1 && " Numbers within a trial show passes in order. Split means a task both passed and missed in one trial."}
      {" "}Flags count wrong or blank attempts. They may overlap and cannot establish a cause.</p>
    {showing.length > 0 ? <TableWrap maxHeight={410}>
      <table aria-label="Task outcomes by trial" className="study-matrix">
        <thead><tr>
          <th scope="col">Item</th><th scope="col">Pattern</th>
          {report.trials.map((t,i) => <th scope="col" key={t.time} title={t.time}>T{i+1}{!t.clean && "*"}</th>)}
          <th scope="col">Flags</th>
        </tr></thead>
        <tbody>{showing.map(row => <TaskRow key={row.group + "/" + row.task} row={row} />)}</tbody>
      </table>
    </TableWrap> : <p>No items match these task filters.</p>}
    {visibleFlags.length > 0 && <details>
      <summary>Investigate flagged attempts</summary>
      <ul>
        {signal("capped") && <li>Review output limits and recorded thinking before interpreting a capped answer as a reasoning miss.</li>}
        {signal("text_call") && <li>Check the chat template and native tool support where the response wrote a call as text.</li>}
        {(signal("invalid_call") || signal("repeated_call")) && <li>Inspect tool names, argument checks and repeated failures. Use the paired mode counts to see if the same task passed with fewer tools.</li>}
        {(signal("no_edits") || signal("failed_call")) && <li>Inspect the tool record before attributing a failed code check to the implementation. Check whether the task changed any files.</li>}
        {signal("no_tests") && <li>A missing test run refers to the model’s own test calls. Anvil grades with separate hidden checks.</li>}
      </ul>
    </details>}
  </section>;
}

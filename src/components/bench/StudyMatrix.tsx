import { useState } from "react";
import type { CheckRow, CheckStudyReport, Flag, Outcome, Pattern } from "../../lib/checkStudy";
import { Badge, Button, Select, TableWrap } from "../ui";
import { msg, t } from "../../lib/i18n";

const labels: Record<Outcome, string> = {
  passed: msg("Pass##outcome"), wrong: msg("Wrong"), empty: msg("Blank"), failed: msg("Request failed"), missing: msg("Missing"), ungraded: msg("Ungraded"),
};
const patterns: Record<Pattern, string> = {
  passes: msg("Always passed"), misses: msg("Always missed"), changes: msg("Changed across trials"),
  split: msg("Split within a trial"), insufficient: msg("Too few trials"),
};
const indicators: Record<Flag, string> = {
  capped: msg("Hit output cap"), text_call: msg("Tool call as text"), invalid_call: msg("Invalid call"),
  repeated_call: msg("Repeated failure"), no_edits: msg("No edits"), no_tests: msg("No test run"), failed_call: msg("Failed call"),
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
      {t(patterns[row.pattern])}
      <div className="small muted">{t("{missed} of {graded} graded trials had a miss", { missed: row.missed, graded: row.graded })}</div>
      {row.split > 0 && <div className="small muted">{t("{split} had split passes", { split: row.split })}</div>}
      {recurring(row) && <Badge tone="warn">{t("Recurring")}</Badge>}
    </td>
    {row.outcomes.map((attempts, index) => <td key={index}>
      {attempts.map((value, pass) => <div key={pass}>
        {attempts.length > 1 && <span className="muted">{pass+1} · </span>}
        <span className={`study-${value}`}>{t(labels[value])}</span>
      </div>)}
    </td>)}
    <td>{flags.map(key => row.flags[key] > 0 && <div key={key}>{t(indicators[key])} · {row.flags[key]}</div>)}</td>
  </tr>;
}

export function StudyMatrix({ report }: { report: CheckStudyReport }) {
  const [filter, setFilter] = useState("");
  const [group, setGroup] = useState("");
  const data = report.rows;
  const showing = data.filter(row => (!group || row.group === group) && issue(row,filter));
  const visibleFlags = flags.filter(key => data.some(row => row.flags[key] > 0));
  const signal = (key: Flag) => data.some(r => r.flags[key] > 0);

  return <section className="stack" aria-label={t("Check patterns")}>
    <h4>{t("Task history")}</h4>
    <p>
      {t("Patterns need three or more complete, valid trials with graded outcomes for the item. A miss means at least one wrong attempt. Recurring means at least two trials had a miss. Counts describe only the trials shown.")}
    </p>
    <div className="row">
      <Select label={t("Task group")} value={group} onChange={e => setGroup(e.target.value)}>
        <option value="">{t("All groups")}</option>
        {report.groups.map(g => <option key={g.group} value={g.group}>{g.group}</option>)}
      </Select>
      <Select label={t("Find tasks")} value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">{t("All tasks")}</option>
        <optgroup label={t("Eligible trials")}>
          <option value="recurring">{t("Recurring misses")}</option>
          <option value="variable">{t("Variable outcomes")}</option>
          <option value="misses">{t("Always missed")}</option>
          <option value="passes">{t("Always passed")}</option>
          {report.passes > 1 && <option value="split">{t("Split within a trial")}</option>}
          <option value="insufficient">{t("Too few graded trials")}</option>
        </optgroup>
        <optgroup label={t("Any shown attempt")}>
          <option value="wrong">{t("Wrong")}</option>
          <option value="failed">{t("Request failed")}</option>
          <option value="missing">{t("Missing")}</option>
          {report.kind === "quality" && <option value="empty">{t("Blank answer")}</option>}
          {report.kind === "code" && <option value="ungraded">{t("Ungraded")}</option>}
          {visibleFlags.map(key => <option key={key} value={key}>{t(indicators[key])}</option>)}
        </optgroup>
      </Select>
      <span className="small muted" role="status">{t("{n} of {n2} items", { n: showing.length, n2: data.length })}</span>
      {(group || filter) && <Button size="sm" variant="ghost" onClick={() => { setFilter(""); setGroup(""); }}>{t("Clear task filters")}</Button>}
    </div>
    <p className="small muted">
      {report.passes > 1 ? t("T1 is the earliest trial. * marks a diagnostic trial excluded from patterns. Numbers within a trial show passes in order. Split means a task both passed and missed in one trial. Flags count wrong or blank attempts. They may overlap and cannot establish a cause.") : t("T1 is the earliest trial. * marks a diagnostic trial excluded from patterns. Flags count wrong or blank attempts. They may overlap and cannot establish a cause.")}
    </p>
    {showing.length > 0 ? <TableWrap maxHeight={410}>
      <table aria-label={t("Task outcomes by trial")} className="study-matrix">
        <thead><tr>
          <th scope="col">{t("Item")}</th><th scope="col">{t("Pattern")}</th>
          {report.trials.map((entry,i) => <th scope="col" key={entry.time} title={entry.time}>{!entry.clean ? `T${i+1}*` : `T${i+1}`}</th>)}
          <th scope="col">{t("Flags")}</th>
        </tr></thead>
        <tbody>{showing.map(row => <TaskRow key={row.group + "/" + row.task} row={row} />)}</tbody>
      </table>
    </TableWrap> : <p>{t("No items match these task filters.")}</p>}
    {visibleFlags.length > 0 && <details>
      <summary>{t("Investigate flagged attempts")}</summary>
      <ul>
        {signal("capped") && <li>{t("Review output limits and recorded thinking before interpreting a capped answer as a reasoning miss.")}</li>}
        {signal("text_call") && <li>{t("Check the chat template and native tool support where the response wrote a call as text.")}</li>}
        {(signal("invalid_call") || signal("repeated_call")) && <li>{t("Inspect tool names, argument checks and repeated failures. Use the paired mode counts to see if the same task passed with fewer tools.")}</li>}
        {(signal("no_edits") || signal("failed_call")) && <li>{t("Inspect the tool record before attributing a failed code check to the implementation. Check whether the task changed any files.")}</li>}
        {signal("no_tests") && <li>{t("A missing test run refers to the model’s own test calls. Anvil grades with separate hidden checks.")}</li>}
      </ul>
    </details>}
  </section>;
}

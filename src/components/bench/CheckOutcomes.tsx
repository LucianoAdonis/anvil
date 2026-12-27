// Show descriptive outcomes only for records that the core could match in full.
import { useState } from "react";
import type { CheckRow } from "../../lib/api";
import { seconds } from "../../lib/format";
import { TableWrap } from "../ui";

const result = (passes: number, n: number) => n === 1 ? (passes ? "Passed" : "Missed") : `${passes} of ${n}`;

export function CheckOutcomes({ rows, kind }: { rows: CheckRow[]; kind: string }) {
  const [group, setGroup] = useState("");
  const [filter, setFilter] = useState("all");
  const code = kind === "code-check";
  const tools = kind === "tool-check";
  const groupName = tools ? "Tool mode" : code ? "Task type" : "Category";
  const groupLabel = (name: string) => tools && name === "all" ? "All tools" : tools && name === "loadout" ? "Loadout" : name;
  const groups = [...new Set(rows.map((r) => r.group).filter(Boolean))];
  const visible = rows.filter((r) => {
    if (group && r.group !== group) return false;
    if (filter === "changed") return r.a_passed !== r.b_passed;
    if (filter === "missed") return r.b_passed < r.attempts;
    return true;
  });

  return (
    <section className="stack" aria-label="Outcome details">
      <div className="row">
        <h3>{kind === "quality" ? "Questions" : "Tasks"}</h3>
        <span role="status" className="small muted">{visible.length} of {rows.length}</span>
        <span className="spacer" />
        {groups.length > 1 && (
          <select aria-label={groupName} value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">{tools ? "Both modes" : code ? "All task types" : "All categories"}</option>
            {groups.map((g) => <option key={g} value={g}>{groupLabel(g)}</option>)}
          </select>
        )}
        <select aria-label="Outcomes" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">All outcomes</option>
          <option value="changed">Changed outcomes</option>
          <option value="missed">Missed in B</option>
        </select>
      </div>
      <TableWrap maxHeight={360}>
        <table aria-label="Matched outcomes">
          <thead>
            <tr><th>{kind === "quality" ? "Question" : "Task"}</th><th>{groupName}</th><th>A</th><th>B</th><th className="num">Time A</th><th className="num">Time B</th></tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={JSON.stringify([r.group, r.task])}>
                <td>{r.task}</td>
                <td>{groupLabel(r.group)}</td>
                <td>{result(r.a_passed, r.attempts)}</td>
                <td>{result(r.b_passed, r.attempts)}</td>
                <td className="num">{seconds(r.a_seconds)}</td>
                <td className="num">{seconds(r.b_seconds)}</td>
              </tr>
            ))}
            {!visible.length && <tr><td colSpan={6}>No matching outcomes. Try a different filter.</td></tr>}
          </tbody>
        </table>
      </TableWrap>
      <p className="small muted">
        {code ? "A task counts as solved only when every attempt passed. Time includes all attempts."
          : tools ? "Each task is listed separately for each set of tools sent."
          : "A single answer can change by chance. Use the full check and its accuracy intervals to judge a difference."}
      </p>
    </section>
  );
}

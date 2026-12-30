// Show descriptive outcomes only for records that the core could match in full.
import { useState } from "react";
import type { CheckRow } from "../../lib/api";
import { seconds } from "../../lib/format";
import { TableWrap } from "../ui";
import { t } from "../../lib/i18n";

const result = (passes: number, n: number) => n === 1 ? (passes ? t("Passed") : t("Missed")) : t("{passes} of {n}", { passes, n });

export function CheckOutcomes({ rows, kind }: { rows: CheckRow[]; kind: string }) {
  const [group, setGroup] = useState("");
  const [filter, setFilter] = useState("all");
  const code = kind === "code-check";
  const tools = kind === "tool-check";
  const groupName = tools ? t("Tool mode") : code ? t("Task type") : t("Category");
  const groupLabel = (name: string) => tools && name === "all" ? t("All tools") : tools && name === "loadout" ? t("Loadout") : name;
  const groups = [...new Set(rows.map((r) => r.group).filter(Boolean))];
  const visible = rows.filter((r) => {
    if (group && r.group !== group) return false;
    if (filter === "changed") return r.a_passed !== r.b_passed;
    if (filter === "missed") return r.b_passed < r.attempts;
    return true;
  });

  return (
    <section className="stack" aria-label={t("Outcome details")}>
      <div className="row">
        <h3>{kind === "quality" ? t("Questions") : t("Tasks")}</h3>
        <span role="status" className="small muted">{t("{n} of {n2}", { n: visible.length, n2: rows.length })}</span>
        <span className="spacer" />
        {groups.length > 1 && (
          <select aria-label={groupName} value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">{tools ? t("Both modes") : code ? t("All task types") : t("All categories")}</option>
            {groups.map((g) => <option key={g} value={g}>{groupLabel(g)}</option>)}
          </select>
        )}
        <select aria-label={t("Outcomes")} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">{t("All outcomes")}</option>
          <option value="changed">{t("Changed outcomes")}</option>
          <option value="missed">{t("Missed in B")}</option>
        </select>
      </div>
      <TableWrap maxHeight={360}>
        <table aria-label={t("Matched outcomes")}>
          <thead>
            <tr><th>{kind === "quality" ? t("Question") : t("Task")}</th><th>{groupName}</th><th>A</th><th>B</th><th className="num">{t("Time A")}</th><th className="num">{t("Time B")}</th></tr>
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
            {!visible.length && <tr><td colSpan={6}>{t("No matching outcomes. Try a different filter.")}</td></tr>}
          </tbody>
        </table>
      </TableWrap>
      <p className="small muted">
        {code ? t("A task counts as solved only when every attempt passed. Time includes all attempts.")
          : tools ? t("Each task is listed separately for each set of tools sent.")
          : t("A single answer can change by chance. Use the full check and its accuracy intervals to judge a difference.")}
      </p>
    </section>
  );
}

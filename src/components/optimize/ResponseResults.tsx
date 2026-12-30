import { useState } from "react";
import type { ResponseRecipe, ResponseReport, ResponseStatus } from "../../lib/api";
import { Button, Card, CardHeader, Select, TableWrap } from "../ui";
import { checkLabels, outcomes } from "./responseLabels";
import { ResponseExport } from "./ResponseTransfer";
import { t } from "../../lib/i18n";

type Scores = ResponseStatus[] | null;
function verdict(scores: Scores, rule: number) {
  if (!scores) return null;
  return rule < 0 ? scores.every((s) => s === "passed") : scores[rule] === "passed";
}

function describe(scores: Scores, rule: number) {
  if (!scores) return t("Missing");
  if (rule >= 0) return t(outcomes[scores[rule]]);
  const failed = scores.flatMap((s, i) => s === "passed" ? [] : [`${i + 1}. ${t(outcomes[s])}`]);
  return failed.length ? failed.join(" · ") : t("Pass##outcome");
}

interface Props {
  report: ResponseReport;
  recipe: ResponseRecipe;
  review: (i: number) => void;
}

export function ResponseResults({ report, recipe, review }: Props) {
  const [filter, setFilter] = useState("all");
  const [rule, setRule] = useState(-1);
  const [showExport, setShowExport] = useState(false);
  const labels = recipe.rules.map((r, i) => `${i + 1}. ${t(checkLabels[r.kind])}`);
  const all = report.overall;
  const complete = all.gained + all.lost + all.both_pass + all.both_fail;
  const rows = report.rows.map((row, i) => {
    const a = verdict(row.baseline, rule);
    const b = verdict(row.candidate, rule);
    const change = a === null || b === null ? t("Unpaired") : a ? (b ? t("Both pass") : t("Lost")) : (b ? t("Gained") : t("Both fail"));
    return { ...row, i, change, failed: b === false };
  }).filter((r) => filter === "all" || filter === r.change || (filter === "fail" && r.failed));
  return <Card as="section" aria-label={t("Response results")} className="stack">
    <CardHeader level={2} title={t("Check results")} actions={<Button size="sm" onClick={() => setShowExport(true)}>{t("Export counts")}</Button>} />
    <p role="status">
      <strong>{t("{complete} of {n} complete pairs", { complete, n: report.rows.length })}</strong>
      {" · "}
      {t("{gained} gained", { gained: all.gained })}
      {" · "}
      {t("{lost} lost", { lost: all.lost })}
      {" · "}
      {t("{both_pass} both passed", { both_pass: all.both_pass })}
      {" · "}
      {t("{both_fail} both failed", { both_fail: all.both_fail })}
    </p>
    <TableWrap>
      <table aria-label={t("Counts by rule")}>
        <thead><tr><th>{t("Check")}</th><th className="num">{t("Baseline")}</th><th className="num">{t("Candidate")}</th><th className="num">{t("Gained")}</th><th className="num">{t("Lost")}</th></tr></thead>
        <tbody>{[all, ...report.per_rule].map((c, i) => (
          <tr key={i}><td>{i === 0 ? <strong>{t("All checks")}</strong> : labels[i - 1]}</td>
            <td className="num">{c.baseline_n ? `${c.baseline_pass} / ${c.baseline_n}` : t("Missing")}</td>
            <td className="num">{c.candidate_n ? `${c.candidate_pass} / ${c.candidate_n}` : t("Missing")}</td>
            <td className="num">{complete ? c.gained : "n/a"}</td>
            <td className="num">{complete ? c.lost : "n/a"}</td>
          </tr>
        ))}</tbody>
      </table>
    </TableWrap>
    <p className="small muted">
      {t("Passes out of supplied replies. Blank replies fail. Only complete pairs can gain a pass or lose one. Match the same task and hold settings constant apart from the change under test. Anvil cannot verify how replies were generated.")}
    </p>
    <div className="row">
      <Select label={t("Inspect rule")} value={rule} onChange={(e) => setRule(Number(e.target.value))}>
        <option value="-1">{t("All checks")}</option>
        {labels.map((label, i) => <option value={i} key={i}>{label}</option>)}
      </Select>
      <Select label={t("Show cases")} value={filter} onChange={(e) => setFilter(e.target.value)}>
        <option value="all">{t("All cases")}</option>
        <option value="fail">{t("Candidate failed")}</option>
        {[t("Lost"), t("Gained"), t("Both pass"), t("Both fail"), t("Unpaired")].map((option) => <option key={option}>{option}</option>)}
      </Select>
    </div>
    {rows.length ? <TableWrap maxHeight={320}>
      <table aria-label={t("Cases by outcome")}>
        <thead><tr><th>{t("Case")}</th><th>{t("Baseline")}</th><th>{t("Candidate")}</th><th>{t("Change")}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.i}>
          <td><button type="button" className="link-button" onClick={() => review(r.i)}>{t("Review {i}", { i: r.i + 1 })}</button></td>
          <td>{describe(r.baseline, rule)}</td>
          <td>{describe(r.candidate, rule)}</td>
          <td>{r.change}</td>
        </tr>)}</tbody>
      </table>
    </TableWrap> : <p role="status">{t("No cases match this view.")}</p>}
    {showExport && <ResponseExport markdown={report.markdown} onClose={() => setShowExport(false)} />}
  </Card>;
}

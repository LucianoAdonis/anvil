import { useState } from "react";
import type { ResponseRecipe, ResponseReport, ResponseStatus } from "../../lib/api";
import { Button, Card, CardHeader, Select, TableWrap } from "../ui";
import { checkLabels, outcomes } from "./responseLabels";
import { ResponseExport } from "./ResponseTransfer";

type Scores = ResponseStatus[] | null;
function verdict(scores: Scores, rule: number) {
  if (!scores) return null;
  return rule < 0 ? scores.every((s) => s === "passed") : scores[rule] === "passed";
}

function describe(scores: Scores, rule: number) {
  if (!scores) return "Missing";
  if (rule >= 0) return outcomes[scores[rule]];
  const failed = scores.flatMap((s, i) => s === "passed" ? [] : [`${i + 1}. ${outcomes[s]}`]);
  return failed.length ? failed.join(" · ") : "Pass";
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
  const labels = recipe.rules.map((r, i) => `${i + 1}. ${checkLabels[r.kind]}`);
  const all = report.overall;
  const complete = all.gained + all.lost + all.both_pass + all.both_fail;
  const rows = report.rows.map((row, i) => {
    const a = verdict(row.baseline, rule);
    const b = verdict(row.candidate, rule);
    const change = a === null || b === null ? "Unpaired" : a ? (b ? "Both pass" : "Lost") : (b ? "Gained" : "Both fail");
    return { ...row, i, change, failed: b === false };
  }).filter((r) => filter === "all" || filter === r.change || (filter === "fail" && r.failed));
  return <Card as="section" aria-label="Response results" className="stack">
    <CardHeader level={2} title="Check results" actions={<Button size="sm" onClick={() => setShowExport(true)}>Export counts</Button>} />
    <p role="status">
      <strong>{complete} of {report.rows.length} complete pairs</strong> · {all.gained} gained · {all.lost} lost · {all.both_pass} both passed · {all.both_fail} both failed
    </p>
    <TableWrap>
      <table aria-label="Counts by rule">
        <thead><tr><th>Check</th><th className="num">Baseline</th><th className="num">Candidate</th><th className="num">Gained</th><th className="num">Lost</th></tr></thead>
        <tbody>{[all, ...report.per_rule].map((c, i) => (
          <tr key={i}><td>{i === 0 ? <strong>All checks</strong> : labels[i - 1]}</td>
            <td className="num">{c.baseline_n ? `${c.baseline_pass} / ${c.baseline_n}` : "Missing"}</td>
            <td className="num">{c.candidate_n ? `${c.candidate_pass} / ${c.candidate_n}` : "Missing"}</td>
            <td className="num">{complete ? c.gained : "n/a"}</td>
            <td className="num">{complete ? c.lost : "n/a"}</td>
          </tr>
        ))}</tbody>
      </table>
    </TableWrap>
    <p className="small muted">
      Passes out of supplied replies. Blank replies fail. Only complete pairs can gain a pass or lose one.
      Match the same task and hold settings constant apart from the change under test. Anvil cannot verify how replies were generated.
    </p>
    <div className="row">
      <Select label="Inspect rule" value={rule} onChange={(e) => setRule(Number(e.target.value))}>
        <option value="-1">All checks</option>
        {labels.map((label, i) => <option value={i} key={i}>{label}</option>)}
      </Select>
      <Select label="Show cases" value={filter} onChange={(e) => setFilter(e.target.value)}>
        <option value="all">All cases</option>
        <option value="fail">Candidate failed</option>
        {["Lost", "Gained", "Both pass", "Both fail", "Unpaired"].map((option) => <option key={option}>{option}</option>)}
      </Select>
    </div>
    {rows.length ? <TableWrap maxHeight={320}>
      <table aria-label="Cases by outcome">
        <thead><tr><th>Case</th><th>Baseline</th><th>Candidate</th><th>Change</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.i}>
          <td><button type="button" className="link-button" onClick={() => review(r.i)}>Review {r.i + 1}</button></td>
          <td>{describe(r.baseline, rule)}</td>
          <td>{describe(r.candidate, rule)}</td>
          <td>{r.change}</td>
        </tr>)}</tbody>
      </table>
    </TableWrap> : <p role="status">No cases match this view.</p>}
    {showExport && <ResponseExport markdown={report.markdown} onClose={() => setShowExport(false)} />}
  </Card>;
}

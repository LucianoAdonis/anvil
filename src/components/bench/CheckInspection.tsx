// Saved excerpts and arguments stay local. Render as plain text, including any
// markup the model emitted, and never reconstruct a prompt or a missing answer.
import { useState } from "react";
import type { QualityReport, ToolCheckReport } from "../../lib/api";
import { seconds } from "../../lib/format";
import { Badge, Select, TableWrap } from "../ui";
import { t } from "../../lib/i18n";

export function AnswerInspection({ check }: { check: QualityReport }) {
  const [category, setCategory] = useState("");
  const [outcome, setOutcome] = useState("all");
  const categories = [...new Set(check.items.map((i) => i.category))];
  const shown = check.items.filter((i) => (!category || i.category === category) &&
    (outcome === "all" || i.passed === (outcome === "passed")));
  return (
    <>
      <div className="row">
        <Select label={t("Question category")} value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">{t("All categories")}</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
        <Select label={t("Question outcome")} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          <option value="all">{t("All outcomes")}</option>
          <option value="missed">{t("Missed")}</option>
          <option value="passed">{t("Passed")}</option>
        </Select>
        <span role="status" className="small muted">{t("{n} of {n2} saved answers", { n: shown.length, n2: check.items.length })}</span>
      </div>
      {check.errors > 0 && <p>{t("Failed requests count toward misses. This check had {errors} request errors.", { errors: check.errors })}</p>}
      <p className="small muted">{t("Open a question for the grading note and up to 200 characters of its recorded answer.")}</p>
      <TableWrap maxHeight={420}>
        <table aria-label={t("Answer review")}>
          <thead><tr><th>{t("Question")}</th><th>{t("Category")}</th><th>{t("Outcome")}</th><th className="num">{t("Time")}</th><th className="num">{t("Output tokens")}</th></tr></thead>
          <tbody>
            {shown.map((i) => (
              <tr key={i.id}>
                <td>
                  <details>
                    <summary>{i.id}</summary>
                    {i.problem && <p>{i.problem}</p>}
                    <pre className="markdown">{i.answer || t("No saved answer")}</pre>
                    <div className="small muted">{t("Thinking signals")}{" · "}{i.thinking_signals.join(", ") || t("none recorded")}</div>
                  </details>
                </td>
                <td>{i.category}</td>
                <td>{i.passed ? t("Passed") : t("Missed")}</td>
                <td className="num">{seconds(i.latency_s || null)}</td>
                <td className="num">{i.output_tokens ?? "n/a"}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={5}>{t("No matching questions. Choose another category or outcome.")}</td></tr>}
          </tbody>
        </table>
      </TableWrap>
    </>
  );
}

export function ToolInspection({ check }: { check: ToolCheckReport }) {
  const [task, setTask] = useState(check.items[0].task);
  const tasks = [...new Set(check.items.map((i) => i.task))];
  const items = check.items.filter((i) => i.task === task);
  return (
    <>
      <Select label={t("Tool task")} value={task} onChange={(e) => setTask(e.target.value)}>
        {tasks.map((name) => <option value={name} key={name}>{name}</option>)}
      </Select>
      <p className="small muted">{t("Calls appear in recorded order. Open a call to see its saved arguments. Answers show up to 200 characters.")}</p>
      <div className="bench-modes">
        {items.map((i) => {
          const mode = i.mode === "all" ? t("All tools") : i.mode === "loadout" ? t("Loadout") : i.mode;
          return (
            <section key={`${i.task}-${i.mode}`} aria-label={mode} className="stack">
              <div className="row">
                <strong>{mode}</strong>
                <Badge tone={i.passed ? "ok" : "warn"}>{i.passed ? t("Passed") : t("Missed")}</Badge>
                <span>{i.steps === 1 ? t("{steps} step", { steps: i.steps }) : t("{steps} steps", { steps: i.steps })}{" · "}{seconds(i.seconds || null)}</span>
              </div>
              {i.problem && <p>{i.problem}</p>}
              {i.text_tool_call && <strong>{t("Call written as text")}</strong>}
              <span className="small muted">
                {i.invalid_calls === 1 ? t("{invalid_calls} invalid call", { invalid_calls: i.invalid_calls }) : t("{invalid_calls} invalid calls", { invalid_calls: i.invalid_calls })}
                {" · "}
                {i.repeated_failures === 1 ? t("{repeated_failures} repeated failure", { repeated_failures: i.repeated_failures }) : t("{repeated_failures} repeated failures", { repeated_failures: i.repeated_failures })}
              </span>
              {i.calls.length ? (
                <ol>
                  {i.calls.map((call, index) => (
                    <li key={index}>
                      <details>
                        <summary>{call.tool}{" · "}{call.ok ? t("OK") : t("Failed")}</summary>
                        <pre className="markdown">{JSON.stringify(call.arguments, null, 2)}</pre>
                      </details>
                    </li>
                  ))}
                </ol>
              ) : <span>{t("No recorded calls")}</span>}
              <pre className="markdown">{i.answer || t("No saved answer")}</pre>
            </section>
          );
        })}
      </div>
    </>
  );
}

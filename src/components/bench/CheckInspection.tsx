// Saved excerpts and arguments stay local. Render as plain text, including any
// markup the model emitted, and never reconstruct a prompt or a missing answer.
import { useState } from "react";
import type { QualityReport, ToolCheckReport } from "../../lib/api";
import { seconds } from "../../lib/format";
import { Badge, Select, TableWrap } from "../ui";

export function AnswerInspection({ check }: { check: QualityReport }) {
  const [category, setCategory] = useState("");
  const [outcome, setOutcome] = useState("all");
  const categories = [...new Set(check.items.map((i) => i.category))];
  const shown = check.items.filter((i) => (!category || i.category === category) &&
    (outcome === "all" || i.passed === (outcome === "passed")));
  return (
    <>
      <div className="row">
        <Select label="Question category" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
        <Select label="Question outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          <option value="all">All outcomes</option>
          <option value="missed">Missed</option>
          <option value="passed">Passed</option>
        </Select>
        <span role="status" className="small muted">{shown.length} of {check.items.length} saved answers</span>
      </div>
      {check.errors > 0 && <p>Failed requests count toward misses. This check had {check.errors} request errors.</p>}
      <p className="small muted">Open a question for the grading note and up to 200 characters of its recorded answer.</p>
      <TableWrap maxHeight={420}>
        <table aria-label="Answer review">
          <thead><tr><th>Question</th><th>Category</th><th>Outcome</th><th className="num">Time</th><th className="num">Output tokens</th></tr></thead>
          <tbody>
            {shown.map((i) => (
              <tr key={i.id}>
                <td>
                  <details>
                    <summary>{i.id}</summary>
                    {i.problem && <p>{i.problem}</p>}
                    <pre className="markdown">{i.answer || "No saved answer"}</pre>
                    <div className="small muted">Thinking signals · {i.thinking_signals.join(", ") || "none recorded"}</div>
                  </details>
                </td>
                <td>{i.category}</td>
                <td>{i.passed ? "Passed" : "Missed"}</td>
                <td className="num">{seconds(i.latency_s || null)}</td>
                <td className="num">{i.output_tokens ?? "n/a"}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={5}>No matching questions. Choose another category or outcome.</td></tr>}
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
      <Select label="Tool task" value={task} onChange={(e) => setTask(e.target.value)}>
        {tasks.map((name) => <option value={name} key={name}>{name}</option>)}
      </Select>
      <p className="small muted">Calls appear in recorded order. Open a call to see its saved arguments. Answers show up to 200 characters.</p>
      <div className="bench-modes">
        {items.map((i) => {
          const mode = i.mode === "all" ? "All tools" : i.mode === "loadout" ? "Loadout" : i.mode;
          return (
            <section key={`${i.task}-${i.mode}`} aria-label={mode} className="stack">
              <div className="row">
                <strong>{mode}</strong>
                <Badge tone={i.passed ? "ok" : "warn"}>{i.passed ? "Passed" : "Missed"}</Badge>
                <span>{i.steps} {i.steps === 1 ? "step" : "steps"} · {seconds(i.seconds || null)}</span>
              </div>
              {i.problem && <p>{i.problem}</p>}
              {i.text_tool_call && <strong>Call written as text</strong>}
              <span className="small muted">
                {i.invalid_calls} invalid {i.invalid_calls === 1 ? "call" : "calls"} · {i.repeated_failures} repeated {i.repeated_failures === 1 ? "failure" : "failures"}
              </span>
              {i.calls.length ? (
                <ol>
                  {i.calls.map((call, index) => (
                    <li key={index}>
                      <details>
                        <summary>{call.tool} · {call.ok ? "OK" : "Failed"}</summary>
                        <pre className="markdown">{JSON.stringify(call.arguments, null, 2)}</pre>
                      </details>
                    </li>
                  ))}
                </ol>
              ) : <span>No recorded calls</span>}
              <pre className="markdown">{i.answer || "No saved answer"}</pre>
            </section>
          );
        })}
      </div>
    </>
  );
}

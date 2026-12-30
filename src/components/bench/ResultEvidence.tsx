// Optional drilldowns use only records stored with this run. Mount large tables
// on demand so opening a result never renders thousands of turns by default.
import { useState, type ReactNode } from "react";
import type { AgentLevel, BenchResult, RequestMetrics, ScenarioResult } from "../../lib/api";
import { seconds, tps } from "../../lib/format";
import { Badge, Button, Select, TableWrap } from "../ui";
import { AnswerInspection, ToolInspection } from "./CheckInspection";
import "./resultEvidence.css";
import { t } from "../../lib/i18n";

function Inspector({ title, children }: { title: string; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  return (
    <details className="card bench-inspector" onToggle={(e) => { if (e.currentTarget.open) setOpened(true); }}>
      <summary>{title}</summary>
      {opened && <div className="stack">{children}</div>}
    </details>
  );
}

const rate = (value?: number | null) => value != null && value > 0 ? `${tps(value)} tok/s` : t("not recorded");

function RequestReadings({ sample: s, number }: { sample: RequestMetrics; number: number }) {
  return (
    <section aria-label={t("Request {number} evidence", { number })}>
      <h3>{t("Request {number}", { number })}</h3>
      <dl className="bench-readings">
        <div><dt>{t("Client prefill")}</dt><dd>{rate(s.prefill_tps)}</dd></div>
        <div><dt>{t("Engine prefill")}</dt><dd>{rate(s.engine_prefill_tps)}</dd></div>
        <div><dt>{t("Engine decode")}</dt><dd>{rate(s.engine_decode_tps)}</dd></div>
        <div><dt>{t("Prompt tokens")}</dt><dd>{s.prompt_tokens}</dd></div>
        <div><dt>{t("Cached tokens")}</dt><dd>{s.cached_tokens ?? t("not recorded")}</dd></div>
        <div><dt>{t("Output count")}</dt><dd>{s.token_source === "usage" ? t("Server usage") : s.token_source === "estimate" ? t("Estimated") : t("not recorded")}</dd></div>
        <div><dt>{t("Reasoning tokens")}</dt><dd>{s.reasoning_tokens ?? t("not recorded")}</dd></div>
        <div><dt>{t("Thinking signals")}</dt><dd>{s.thinking_signals?.join(", ") || (s.thinking_signals ? t("none") : t("not recorded"))}</dd></div>
        {s.draft_tokens != null && <div><dt>{t("Drafts accepted")}</dt><dd>{t("{draft_accepted} of {draft_tokens}", { draft_accepted: s.draft_accepted ?? t("unknown"), draft_tokens: s.draft_tokens })}</dd></div>}
      </dl>
    </section>
  );
}

function RequestTable({ scenario: s }: { scenario: ScenarioResult }) {
  const [order, setOrder] = useState("recorded");
  const [index, setIndex] = useState(0);
  const rows = s.requests.map((sample, i) => ({ sample, i }));
  if (!rows.length) {
    return <p>{s.errors.length === 1 ? t("{n} failed request. No individual timings were saved for this scenario.", { n: s.errors.length }) : t("{n} failed requests. No individual timings were saved for this scenario.", { n: s.errors.length })}</p>;
  }
  if (order === "ttft") rows.sort((a, b) => b.sample.ttft_s - a.sample.ttft_s);
  if (order === "total") rows.sort((a, b) => b.sample.e2e_s - a.sample.e2e_s);
  return (
    <>
      <div className="row">
        <select aria-label={t("Order requests")} value={order} onChange={(e) => setOrder(e.target.value)}>
          <option value="recorded">{t("Saved order")}</option>
          <option value="ttft">{t("Longest first-token wait")}</option>
          <option value="total">{t("Longest total time")}</option>
        </select>
        <span className="small muted">{t("{n} timed", { n: rows.length })}{" · "}{t("{n} failed", { n: s.errors.length })}{" · "}{t("{concurrency} at once", { concurrency: s.concurrency })}</span>
      </div>
      <TableWrap maxHeight={300}>
        <table aria-label={t("Request timings")}>
          <thead><tr><th>{t("Request")}</th><th className="num">{t("First token")}</th><th className="num">{t("Total")}</th><th className="num">{t("Client tok/s")}</th><th className="num">{t("Output tokens")}</th></tr></thead>
          <tbody>
            {rows.map(({ sample: m, i }) => (
              <tr key={i} className={i === index ? "bench-selected" : undefined}>
                <td>
                  <Button size="sm" aria-pressed={i === index} aria-label={t("Inspect request {i}", { i: i + 1 })} onClick={() => setIndex(i)}>#{i + 1}</Button>
                  {m.ended_early && <> <Badge tone="warn">{t("Ended early")}</Badge></>}
                </td>
                <td className="num">{seconds(m.ttft_s)}</td><td className="num">{seconds(m.e2e_s)}</td>
                <td className="num">{m.buffered ? t("Buffered") : tps(m.decode_tps || null)}</td>
                <td className="num">{m.token_source === "estimate" ? `≈ ${m.output_tokens}` : m.output_tokens}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {s.requests[index] && <RequestReadings sample={s.requests[index]} number={index + 1} />}
      <p className="small muted">
        {s.requests.some((m) => m.buffered) ? t("Select a request to check its token counts and engine timings. Client timings include waiting on the server. A buffered reply arrived in a single chunk, so client decode speed is unavailable.") : t("Select a request to check its token counts and engine timings. Client timings include waiting on the server.")}
      </p>
    </>
  );
}

function Requests({ scenarios }: { scenarios: ScenarioResult[] }) {
  const [id, setId] = useState(scenarios[0].id);
  const scenario = scenarios.find((s) => s.id === id) ?? scenarios[0];
  return (
    <>
      <Select label={t("Request scenario")} value={scenario.id} onChange={(e) => setId(e.target.value)}>
        {scenarios.map((s) => <option key={s.id} value={s.id}>{s.id}</option>)}
      </Select>
      <RequestTable key={scenario.id} scenario={scenario} />
    </>
  );
}

function Turns({ level }: { level: AgentLevel }) {
  const [agent, setAgent] = useState("");
  const [filter, setFilter] = useState("all");
  const agents = [...new Set(level.turns.map((item) => item.agent + 1))].sort((x, y) => x - y);
  const shown = level.turns.filter((item) => {
    if (agent && item.agent + 1 !== Number(agent)) return false;
    if (filter === "failed") return !item.ok;
    if (filter === "long" || filter === "tool") return item.kind === filter;
    return true;
  });
  shown.sort((a, b) => filter === "slow" ? b.latency_s - a.latency_s : a.start_s - b.start_s);
  return (
    <>
      {level.per_agent.length > 0 && (
        <TableWrap maxHeight={240}>
          <table aria-label={t("Individual agents")}>
            <thead><tr><th>{t("Agent")}</th><th className="num">{t("Turns OK")}</th><th className="num">{t("Errors")}</th><th className="num">{t("Timeouts")}</th><th className="num">{t("Turn p95")}</th><th className="num">{t("Finished at")}</th></tr></thead>
            <tbody>
              {level.per_agent.map((a) => (
                <tr key={a.agent}>
                  <td>{a.agent + 1}</td><td className="num">{a.turns_ok}</td>
                  <td className="num">{a.errors}</td><td className="num">{a.timeouts}</td>
                  <td className="num">{seconds(a.turns_ok ? a.latency_p95_s : null)}</td>
                  <td className="num">{seconds(a.total_s || null)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      <div className="row">
        <Select label={t("Agent number")} value={agent} onChange={(e) => setAgent(e.target.value)}>
          <option value="">{t("All agents")}</option>
          {agents.map((a) => <option key={a} value={a}>{t("Agent {a}", { a })}</option>)}
        </Select>
        <Select label={t("Turn filter")} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">{t("In start order")}</option>
          <option value="slow">{t("Longest turns first")}</option>
          <option value="failed">{t("Errors and timeouts")}</option>
          <option value="tool">{t("Tool calls")}</option>
          <option value="long">{t("Long replies")}</option>
        </Select>
        <span className="small muted" role="status">{t("{n} of {n2} turns", { n: shown.length, n2: level.turns.length })}</span>
      </div>
      <TableWrap maxHeight={340}>
        <table aria-label={t("Recorded turns")}>
          <thead><tr><th>{t("Agent")}</th><th>{t("Turn")}</th><th>{t("Status")}</th><th className="num">{t("Start")}</th><th className="num">{t("First token")}</th><th className="num">{t("Duration")}</th><th className="num">{t("Cached / prompt")}</th><th className="num">{t("Output")}</th></tr></thead>
          <tbody>
            {shown.map((item) => (
              <tr key={`${item.agent}-${item.turn}`}>
                <td>{item.agent + 1}</td><td>{item.turn + 1}<div className="cell-sub">{item.kind}</div></td>
                <td>{item.timed_out ? t("Timed out") : item.ok ? t("OK") : t("Failed")}</td>
                <td className="num">{seconds(item.start_s)}</td>
                <td className="num">{seconds(item.ok ? item.ttft_s : null)}</td>
                <td className="num">{seconds(item.latency_s)}</td>
                <td className="num">{item.ok ? `${item.cached_tokens ?? "?"} / ${item.prompt_tokens}` : "n/a"}</td>
                <td className="num">{item.ok ? item.output_tokens : "n/a"}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={8}>{t("No matching turns. Try another agent or turn filter.")}</td></tr>}
          </tbody>
        </table>
      </TableWrap>
      <p className="small muted">{t("Start and finish are measured from the beginning of this level. Turn p95 includes successful turns only. A question mark means the engine did not report cache reuse.")}</p>
    </>
  );
}

function Agents({ levels }: { levels: AgentLevel[] }) {
  const [n, setN] = useState(levels[0].agents);
  const level = levels.find((l) => l.agents === n) ?? levels[0];
  return (
    <>
      <Select label={t("Agents at once")} value={level.agents} onChange={(e) => setN(Number(e.target.value))}>
        {levels.map((l) => <option key={l.agents} value={l.agents}>{l.agents}</option>)}
      </Select>
      <Turns key={level.agents} level={level} />
    </>
  );
}

export function ResultEvidence({ result: r }: { result: BenchResult }) {
  if (r.source === "llmbench" || r.run_type === "imported") return null;
  if (r.quality?.items.length) {
    return <Inspector title={t("Review graded answers")}><AnswerInspection check={r.quality} /></Inspector>;
  }
  if (r.tool_check?.items.length) {
    return <Inspector title={t("Review tool calls")}><ToolInspection check={r.tool_check} /></Inspector>;
  }
  if (r.agents) {
    const levels = r.agents.levels.filter((l) => l.turns.length);
    return levels.length ? <Inspector title={t("Inspect agents and turns")}><Agents levels={levels} /></Inspector> : null;
  }
  const scenarios = r.scenarios.filter((s) => s.requests.length || s.errors.length);
  return scenarios.length ? <Inspector title={t("Inspect individual requests")}><Requests scenarios={scenarios} /></Inspector> : null;
}

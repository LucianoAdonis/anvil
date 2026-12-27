// Optional drilldowns use only records stored with this run. Mount large tables
// on demand so opening a result never renders thousands of turns by default.
import { useState, type ReactNode } from "react";
import type { AgentLevel, BenchResult, RequestMetrics, ScenarioResult } from "../../lib/api";
import { seconds, tps } from "../../lib/format";
import { Badge, Button, Select, TableWrap } from "../ui";
import { AnswerInspection, ToolInspection } from "./CheckInspection";
import "./resultEvidence.css";

function Inspector({ title, children }: { title: string; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  return (
    <details className="card bench-inspector" onToggle={(e) => { if (e.currentTarget.open) setOpened(true); }}>
      <summary>{title}</summary>
      {opened && <div className="stack">{children}</div>}
    </details>
  );
}

const rate = (value?: number | null) => value != null && value > 0 ? `${tps(value)} tok/s` : "not recorded";

function RequestReadings({ sample: s, number }: { sample: RequestMetrics; number: number }) {
  return (
    <section aria-label={`Request ${number} evidence`}>
      <h3>Request {number}</h3>
      <dl className="bench-readings">
        <div><dt>Client prefill</dt><dd>{rate(s.prefill_tps)}</dd></div>
        <div><dt>Engine prefill</dt><dd>{rate(s.engine_prefill_tps)}</dd></div>
        <div><dt>Engine decode</dt><dd>{rate(s.engine_decode_tps)}</dd></div>
        <div><dt>Prompt tokens</dt><dd>{s.prompt_tokens}</dd></div>
        <div><dt>Cached tokens</dt><dd>{s.cached_tokens ?? "not recorded"}</dd></div>
        <div><dt>Output count</dt><dd>{s.token_source === "usage" ? "Server usage" : s.token_source === "estimate" ? "Estimated" : "not recorded"}</dd></div>
        <div><dt>Reasoning tokens</dt><dd>{s.reasoning_tokens ?? "not recorded"}</dd></div>
        <div><dt>Thinking signals</dt><dd>{s.thinking_signals?.join(", ") || (s.thinking_signals ? "none" : "not recorded")}</dd></div>
        {s.draft_tokens != null && <div><dt>Drafts accepted</dt><dd>{s.draft_accepted ?? "unknown"} of {s.draft_tokens}</dd></div>}
      </dl>
    </section>
  );
}

function RequestTable({ scenario: s }: { scenario: ScenarioResult }) {
  const [order, setOrder] = useState("recorded");
  const [index, setIndex] = useState(0);
  const rows = s.requests.map((sample, i) => ({ sample, i }));
  if (!rows.length) {
    return <p>{s.errors.length} failed {s.errors.length === 1 ? "request" : "requests"}. No individual timings were saved for this scenario.</p>;
  }
  if (order === "ttft") rows.sort((a, b) => b.sample.ttft_s - a.sample.ttft_s);
  if (order === "total") rows.sort((a, b) => b.sample.e2e_s - a.sample.e2e_s);
  return (
    <>
      <div className="row">
        <select aria-label="Order requests" value={order} onChange={(e) => setOrder(e.target.value)}>
          <option value="recorded">Saved order</option>
          <option value="ttft">Longest first-token wait</option>
          <option value="total">Longest total time</option>
        </select>
        <span className="small muted">{rows.length} timed · {s.errors.length} failed · {s.concurrency} at once</span>
      </div>
      <TableWrap maxHeight={300}>
        <table aria-label="Request timings">
          <thead><tr><th>Request</th><th className="num">First token</th><th className="num">Total</th><th className="num">Client tok/s</th><th className="num">Output tokens</th></tr></thead>
          <tbody>
            {rows.map(({ sample: m, i }) => (
              <tr key={i} className={i === index ? "bench-selected" : undefined}>
                <td>
                  <Button size="sm" aria-pressed={i === index} aria-label={`Inspect request ${i + 1}`} onClick={() => setIndex(i)}>#{i + 1}</Button>
                  {m.ended_early && <> <Badge tone="warn">Ended early</Badge></>}
                </td>
                <td className="num">{seconds(m.ttft_s)}</td><td className="num">{seconds(m.e2e_s)}</td>
                <td className="num">{m.buffered ? "Buffered" : tps(m.decode_tps || null)}</td>
                <td className="num">{m.token_source === "estimate" && "≈ "}{m.output_tokens}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {s.requests[index] && <RequestReadings sample={s.requests[index]} number={index + 1} />}
      <p className="small muted">
        Select a request to check its token counts and engine timings. Client timings include waiting on the server.
        {s.requests.some((m) => m.buffered) && " A buffered reply arrived in a single chunk, so client decode speed is unavailable."}
      </p>
    </>
  );
}

function Requests({ scenarios }: { scenarios: ScenarioResult[] }) {
  const [id, setId] = useState(scenarios[0].id);
  const scenario = scenarios.find((s) => s.id === id) ?? scenarios[0];
  return (
    <>
      <Select label="Request scenario" value={scenario.id} onChange={(e) => setId(e.target.value)}>
        {scenarios.map((s) => <option key={s.id} value={s.id}>{s.id}</option>)}
      </Select>
      <RequestTable key={scenario.id} scenario={scenario} />
    </>
  );
}

function Turns({ level }: { level: AgentLevel }) {
  const [agent, setAgent] = useState("");
  const [filter, setFilter] = useState("all");
  const agents = [...new Set(level.turns.map((t) => t.agent + 1))].sort((x, y) => x - y);
  const shown = level.turns.filter((t) => {
    if (agent && t.agent + 1 !== Number(agent)) return false;
    if (filter === "failed") return !t.ok;
    if (filter === "long" || filter === "tool") return t.kind === filter;
    return true;
  });
  shown.sort((a, b) => filter === "slow" ? b.latency_s - a.latency_s : a.start_s - b.start_s);
  return (
    <>
      {level.per_agent.length > 0 && (
        <TableWrap maxHeight={240}>
          <table aria-label="Individual agents">
            <thead><tr><th>Agent</th><th className="num">Turns OK</th><th className="num">Errors</th><th className="num">Timeouts</th><th className="num">Turn p95</th><th className="num">Finished at</th></tr></thead>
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
        <Select label="Agent number" value={agent} onChange={(e) => setAgent(e.target.value)}>
          <option value="">All agents</option>
          {agents.map((a) => <option key={a} value={a}>Agent {a}</option>)}
        </Select>
        <Select label="Turn filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">In start order</option>
          <option value="slow">Longest turns first</option>
          <option value="failed">Errors and timeouts</option>
          <option value="tool">Tool calls</option>
          <option value="long">Long replies</option>
        </Select>
        <span className="small muted" role="status">{shown.length} of {level.turns.length} turns</span>
      </div>
      <TableWrap maxHeight={340}>
        <table aria-label="Recorded turns">
          <thead><tr><th>Agent</th><th>Turn</th><th>Status</th><th className="num">Start</th><th className="num">First token</th><th className="num">Duration</th><th className="num">Cached / prompt</th><th className="num">Output</th></tr></thead>
          <tbody>
            {shown.map((t) => (
              <tr key={`${t.agent}-${t.turn}`}>
                <td>{t.agent + 1}</td><td>{t.turn + 1}<div className="cell-sub">{t.kind}</div></td>
                <td>{t.timed_out ? "Timed out" : t.ok ? "OK" : "Failed"}</td>
                <td className="num">{seconds(t.start_s)}</td>
                <td className="num">{seconds(t.ok ? t.ttft_s : null)}</td>
                <td className="num">{seconds(t.latency_s)}</td>
                <td className="num">{t.ok ? `${t.cached_tokens ?? "?"} / ${t.prompt_tokens}` : "n/a"}</td>
                <td className="num">{t.ok ? t.output_tokens : "n/a"}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={8}>No matching turns. Try another agent or turn filter.</td></tr>}
          </tbody>
        </table>
      </TableWrap>
      <p className="small muted">Start and finish are measured from the beginning of this level. Turn p95 includes successful turns only. A question mark means the engine did not report cache reuse.</p>
    </>
  );
}

function Agents({ levels }: { levels: AgentLevel[] }) {
  const [n, setN] = useState(levels[0].agents);
  const level = levels.find((l) => l.agents === n) ?? levels[0];
  return (
    <>
      <Select label="Agents at once" value={level.agents} onChange={(e) => setN(Number(e.target.value))}>
        {levels.map((l) => <option key={l.agents} value={l.agents}>{l.agents}</option>)}
      </Select>
      <Turns key={level.agents} level={level} />
    </>
  );
}

export function ResultEvidence({ result: r }: { result: BenchResult }) {
  if (r.source === "llmbench" || r.run_type === "imported") return null;
  if (r.quality?.items.length) {
    return <Inspector title="Review graded answers"><AnswerInspection check={r.quality} /></Inspector>;
  }
  if (r.tool_check?.items.length) {
    return <Inspector title="Review tool calls"><ToolInspection check={r.tool_check} /></Inspector>;
  }
  if (r.agents) {
    const levels = r.agents.levels.filter((l) => l.turns.length);
    return levels.length ? <Inspector title="Inspect agents and turns"><Agents levels={levels} /></Inspector> : null;
  }
  const scenarios = r.scenarios.filter((s) => s.requests.length || s.errors.length);
  return scenarios.length ? <Inspector title="Inspect individual requests"><Requests scenarios={scenarios} /></Inspector> : null;
}

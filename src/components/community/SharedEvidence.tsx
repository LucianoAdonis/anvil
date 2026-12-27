import type { CommunityRow } from "../../lib/community";
import { TableWrap } from "../ui";

const number = (n: number, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : "n/a");

export default function SharedEvidence({ row }: { row: CommunityRow }) {
  const { quality, agents, scenarios } = row;
  if (!quality && !agents && !scenarios?.length) return null;
  return (
    <div className="stack small">
      {quality && (
        <div>
          <p>
            {quality.version} · {quality.questions} questions · {number(quality.mean_latency_s)} s per answer · {quality.errors} errors
          </p>
          <TableWrap>
            <table aria-label="Quality by category">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Correct</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(quality.by_category ?? {}).map(([name, score]) => (
                  <tr key={name}>
                    <td>{name}</td>
                    <td>
                      {score.passed} / {score.total}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
      {agents && (
        <div>
          <p>
            {agents.turns} turns per agent · {agents.system_tokens} system tokens · Times in seconds
          </p>
          <TableWrap>
            <table aria-label="Agent performance by count">
              <thead>
                <tr>
                  <th>Agents</th>
                  <th>Total tok/s</th>
                  <th>Turn p50</th>
                  <th>Turn p95</th>
                  <th>Finish</th>
                  <th>Fairness</th>
                  <th>Cache reuse</th>
                  <th>Errors</th>
                  <th>Timeouts</th>
                </tr>
              </thead>
              <tbody>
                {agents.levels.map((l, i) => (
                  <tr key={i}>
                    <td>{l.agents}</td>
                    <td>{number(l.aggregate_tps, 1)}</td>
                    <td>{number(l.latency_p50_s)}</td>
                    <td>{number(l.latency_p95_s)}</td>
                    <td>{number(l.wall_s)}</td>
                    <td>{number(l.fairness)}</td>
                    <td>{l.cache_reuse_pct == null ? "Unknown" : number(l.cache_reuse_pct, 1) + "%"}</td>
                    <td>{l.errors}</td>
                    <td>{l.timeouts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
      {!!scenarios?.length && (
        <TableWrap>
          <table aria-label="Requests by scenario">
            <thead>
              <tr>
                <th>Scenario</th>
                <th>Parallel</th>
                <th>Samples</th>
                <th>Prompt tokens</th>
                <th>Output cap</th>
                <th>First token (s)</th>
                <th>Decode tok/s</th>
                <th>Issues</th>
              </tr>
            </thead>
            <tbody>
              {scenarios.map((s, i) => (
                <tr key={i}>
                  <td>{s.id}</td>
                  <td>{s.concurrency}</td>
                  <td>{s.n}</td>
                  <td>{s.prompt_tokens}</td>
                  <td>{s.max_tokens}</td>
                  <td>{s.n ? number(s.ttft_s) : "n/a"}</td>
                  <td>{s.n ? number(s.decode_tps, 1) : "n/a"}</td>
                  <td>
                    {s.errors} {s.errors === 1 ? "error" : "errors"} ·{" "}
                    {s.ended_early == null ? "Early endings unknown" : s.ended_early + " early"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </div>
  );
}

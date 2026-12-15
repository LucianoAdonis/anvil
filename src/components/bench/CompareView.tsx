// Two results side by side, or a refusal when their thinking differs (requested or observed).
import { useEffect, useState } from "react";
import { benchApi } from "../../lib/api";
import type { BenchResult, Comparison } from "../../lib/api";
import { errorText, seconds, tps } from "../../lib/format";
import { LineChart } from "./charts";
import { pct, sweepPoints } from "./logic";
import { Badge } from "../ui";

export default function CompareView({ a, b }: { a: BenchResult; b: BenchResult }) {
  const [c, setC] = useState<Comparison | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setC(null);
    setError(null);
    benchApi
      .resultCompare(a.id, b.id)
      .then((x) => !cancelled && setC(x))
      .catch((e) => !cancelled && setError(errorText(e)));
    return () => {
      cancelled = true;
    };
  }, [a.id, b.id]);

  if (error) return <div className="notice error">{error}</div>;
  if (!c) return <p className="muted">Comparing...</p>;

  const name = (r: BenchResult) => `${r.engine} ${r.model}`;
  const sweepA = sweepPoints(a);
  const sweepB = sweepPoints(b);

  return (
    <section className="card compare-view" aria-label="Comparison">
      <h3>Compare A {a.id} with B {b.id}</h3>
      {!c.comparable ? (
        <div className="notice error" role="alert">
          <strong>Not compared.</strong>
          <ul>{c.refused.map((r) => <li key={r}>{r}</li>)}</ul>
          Run both with the same thinking setting, and check that the observed thinking matches, before reading them as an engine comparison.
        </div>
      ) : (
        <>
          {c.warnings.map((w) => (
            <div key={w} className="notice">Warning: {w}</div>
          ))}
          {c.quality && (
            <table>
              <thead><tr><th></th><th className="num">Accuracy</th><th className="num">Time for all questions</th></tr></thead>
              <tbody>
                <tr><td>A {name(a)}</td><td className="num mono">{pct(c.quality.a_accuracy)}</td><td className="num mono">{seconds(c.quality.a_total_s)}</td></tr>
                <tr><td>B {name(b)}</td><td className="num mono">{pct(c.quality.b_accuracy)}</td><td className="num mono">{seconds(c.quality.b_total_s)}</td></tr>
              </tbody>
            </table>
          )}
          {c.quality?.within_noise && <p className="muted">The accuracy difference is within noise: the two 95% intervals overlap.</p>}
          {c.agents.length > 0 && (
            <>
              <LineChart
                title="Multi-agent total tokens per second"
                xLabel="agents at once"
                yLabel="total tok/s"
                categorical
                series={[
                  { name: `A ${name(a)}`, points: c.agents.map((r) => ({ x: r.agents, y: r.a_tps })) },
                  { name: `B ${name(b)}`, points: c.agents.map((r) => ({ x: r.agents, y: r.b_tps })) },
                ]}
              />
              <table>
                <thead><tr><th className="num">Agents</th><th className="num">A tok/s</th><th className="num">B tok/s</th><th className="num">A p95</th><th className="num">B p95</th><th className="num">A to finish</th><th className="num">B to finish</th></tr></thead>
                <tbody>
                  {c.agents.map((r) => (
                    <tr key={r.agents}>
                      <td className="num">{r.agents}</td>
                      <td className="num mono">{tps(r.a_tps)}</td>
                      <td className="num mono">{tps(r.b_tps)}</td>
                      <td className="num mono">{seconds(r.a_p95_s)}</td>
                      <td className="num mono">{seconds(r.b_p95_s)}</td>
                      <td className="num mono">{seconds(r.a_wall_s)}</td>
                      <td className="num mono">{seconds(r.b_wall_s)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {sweepA.length > 1 && sweepB.length > 1 && c.agents.length === 0 && (
            <LineChart
              title="Total tokens per second by requests in flight"
              xLabel="requests at once"
              yLabel="total tok/s"
              categorical
              series={[{ name: `A ${name(a)}`, points: sweepA }, { name: `B ${name(b)}`, points: sweepB }]}
            />
          )}
          {c.rows.length > 0 && c.agents.length === 0 && (
            <table>
              <thead><tr><th>Scenario</th><th>Read for</th><th className="num">A</th><th className="num">B</th><th className="num">Change</th><th className="num">Decode A</th><th className="num">Decode B</th><th className="num">TTFT A</th><th className="num">TTFT B</th></tr></thead>
              <tbody>
                {c.rows.map((r) => (
                  <tr key={r.scenario}>
                    <td>
                      {r.scenario}
                      {r.ended_early && (
                        <>
                          {" "}
                          <Badge tone="warn" title="One side's answers stopped under 80% of the target length: not compared as a full-length run">ended early</Badge>
                        </>
                      )}
                    </td>
                    <td>{r.metric || "decode speed"}</td>
                    <td className="num mono">{tps(r.a_primary ?? r.a_decode)}</td>
                    <td className="num mono">{tps(r.b_primary ?? r.b_decode)}</td>
                    <td className="num mono">{r.change_pct == null ? (r.ended_early ? "not compared" : r.within_noise ? "within noise" : "n/a") : `${r.change_pct >= 0 ? "+" : ""}${r.change_pct.toFixed(0)}%`}</td>
                    <td className="num mono">{tps(r.a_decode)}</td>
                    <td className="num mono">{tps(r.b_decode)}</td>
                    <td className="num mono">{seconds(r.a_ttft)}</td>
                    <td className="num mono">{seconds(r.b_ttft)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}

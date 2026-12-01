// One result in detail: thinking, run-type charts (sweep, pair, quality, agents), GPU timeline.
import { useState } from "react";
import { ENGINE_NAMES } from "../../lib/api";
import type { BenchResult } from "../../lib/api";
import { errorText, seconds, tps } from "../../lib/format";
import { BarChart, LineChart } from "./charts";
import GpuTimeline from "./GpuTimeline";
import { findPair, gains, pairRows, pct, sweepPoints } from "./logic";
import { ForcedWarning, ThinkingCell } from "./Thinking";
import { Badge, Chip, Menu } from "../ui";
import { EXPORT_LABEL, exportResults, type ResultExportFormat } from "./exportResults";
import { ResultFeelLink } from "../simulator/FeelLink";

export { download } from "./exportResults";

function Sweep({ r }: { r: BenchResult }) {
  const pts = sweepPoints(r);
  if (pts.length === 0) return null;
  const g = gains(pts);
  return (
    <section className="card">
      <h3>Parallel sweep</h3>
      <LineChart title="Total output tokens per second by requests in flight" xLabel="requests at once" yLabel="total tok/s" categorical series={[{ name: r.model, points: pts }]} />
      <table>
        <thead><tr><th className="num">At once</th><th className="num">Total tok/s</th><th className="num">Gain over 1</th><th className="num">Per request tok/s</th></tr></thead>
        <tbody>
          {pts.map((p, i) => {
            const s = r.scenarios.find((x) => x.concurrency === p.x);
            return (
              <tr key={p.x}>
                <td className="num">{p.x}</td>
                <td className="num mono">{tps(p.y)}</td>
                <td className="num mono">{g[i].toFixed(2)}x</td>
                <td className="num mono">{tps(s?.decode_tps.median)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function Pair({ off, on }: { off: BenchResult; on: BenchResult }) {
  const rows = pairRows(off, on);
  return (
    <section className="card">
      <h3>Thinking off and on</h3>
      <p className="muted">What thinking costs on this engine and model. This is not an engine comparison: tok/s counts thinking tokens, so the time per request is the number to read.</p>
      <table>
        <thead>
          <tr><th>Scenario</th><th className="num">Decode off</th><th className="num">Decode on</th><th className="num">Seconds off</th><th className="num">Seconds on</th><th className="num">Tokens off</th><th className="num">Tokens on</th><th className="num">Slower</th></tr>
        </thead>
        <tbody>
          {rows.map((x) => (
            <tr key={x.scenario}>
              <td>{x.scenario}</td>
              <td className="num mono">{tps(x.offDecode)}</td>
              <td className="num mono">{tps(x.onDecode)}</td>
              <td className="num mono">{seconds(x.offSeconds)}</td>
              <td className="num mono">{seconds(x.onSeconds)}</td>
              <td className="num mono">{x.offTokens ?? "n/a"}</td>
              <td className="num mono">{x.onTokens ?? "n/a"}</td>
              <td className="num mono">{x.slowdown ? `${x.slowdown.toFixed(1)}x` : "n/a"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <BarChart
        title="Seconds per request, thinking off and on"
        unit="s"
        rows={rows.flatMap((x) => [
          { label: `${x.scenario} off`, value: x.offSeconds ?? 0, tone: "ok" as const },
          { label: `${x.scenario} on`, value: x.onSeconds ?? 0, tone: "warn" as const },
        ])}
      />
    </section>
  );
}

function Quality({ r }: { r: BenchResult }) {
  const q = r.quality!;
  const failed = q.items.filter((i) => !i.passed);
  return (
    <section className="card quality">
      <h3>Quality check</h3>
      <div className="row">
        <span className="big">{pct(q.accuracy)}</span>
        <span>{q.passed} of {q.questions} correct</span>
        <span className="muted">{seconds(q.total_s)} in all, {seconds(q.mean_latency_s)} per question, {tps(q.output_tps)} tok/s</span>
      </div>
      <p className="muted">{q.disclaimer}</p>
      <BarChart
        title="Accuracy by category"
        unit="%"
        rows={Object.entries(q.by_category).map(([k, v]) => ({ label: `${k} (${v.passed}/${v.total})`, value: v.total ? (100 * v.passed) / v.total : 0 }))}
      />
      {failed.length > 0 && (
        <details>
          <summary>{failed.length} missed</summary>
          <ul>
            {failed.map((i) => (
              <li key={i.id}><span className="mono">{i.id}</span>: {i.problem}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Agents({ r }: { r: BenchResult }) {
  const a = r.agents!;
  return (
    <section className="card agents">
      <h3>Multi-agent</h3>
      <LineChart title="Total tokens per second by agents" xLabel="agents at once" yLabel="total tok/s" categorical series={[{ name: "total tok/s", points: a.levels.map((l) => ({ x: l.agents, y: l.aggregate_tps })) }]} />
      <LineChart
        title="Turn latency by agents"
        xLabel="agents at once"
        yLabel="seconds per turn"
        categorical
        series={[
          { name: "p50", points: a.levels.map((l) => ({ x: l.agents, y: l.latency_p50_s })) },
          { name: "p95", points: a.levels.map((l) => ({ x: l.agents, y: l.latency_p95_s })) },
        ]}
      />
      <table>
        <thead>
          <tr><th className="num">Agents</th><th className="num">Total tok/s</th><th className="num">Turn p50</th><th className="num">Turn p95</th><th className="num">To finish</th><th className="num">Fairness</th><th className="num">Errors</th><th className="num">Cache reuse</th></tr>
        </thead>
        <tbody>
          {a.levels.map((l) => (
            <tr key={l.agents}>
              <td className="num">{l.agents}</td>
              <td className="num mono">{tps(l.aggregate_tps)}</td>
              <td className="num mono">{seconds(l.latency_p50_s)}</td>
              <td className="num mono">{seconds(l.latency_p95_s)}</td>
              <td className="num mono">{seconds(l.wall_s)}</td>
              <td className="num mono">{l.fairness ? `${l.fairness.toFixed(2)}x` : "n/a"}</td>
              <td className="num mono">{l.errors + l.timeouts}</td>
              <td className="num mono">{l.cache_reuse_pct == null ? "not reported" : `${Math.round(l.cache_reuse_pct)}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {a.notes.length > 0 && <ul>{a.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    </section>
  );
}

function Scenarios({ r }: { r: BenchResult }) {
  if (r.scenarios.length === 0) return null;
  return (
    <section className="card">
      <h3>Scenarios</h3>
      <table>
        <thead><tr><th>Scenario</th><th className="num">At once</th><th className="num">TTFT</th><th className="num">Decode tok/s</th><th className="num">Total tok/s</th><th className="num">Errors</th></tr></thead>
        <tbody>
          {r.scenarios.map((s) => (
            <tr key={s.id}>
              <td>{s.id}</td>
              <td className="num">{s.concurrency}</td>
              <td className="num mono">{seconds(s.ttft_s.median)}</td>
              <td className="num mono">{tps(s.decode_tps.median)}</td>
              <td className="num mono">{tps(s.aggregate_tps)}</td>
              <td className="num">{s.errors.length}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <BarChart title="Decode speed by scenario" unit="tok/s" rows={r.scenarios.map((s) => ({ label: s.id, value: s.decode_tps.median }))} />
    </section>
  );
}

export default function ResultDetail({ result: r, results, markdown }: { result: BenchResult; results: BenchResult[]; markdown: string | null }) {
  const [exportError, setExportError] = useState<string | null>(null);
  const pair = findPair(results, r);
  const runType = r.run_type ?? "suite";

  const handleExport = async (format: ResultExportFormat) => {
    setExportError(null);
    try {
      await exportResults([r], format);
    } catch (e) {
      setExportError(errorText(e));
    }
  };

  return (
    <article className="result-detail" aria-label={`Result ${r.id}`}>
      <header className="row">
        <h2 className="mono" style={{ fontSize: 14 }}>{r.id}</h2>
        <Chip>{runType}</Chip>
        {r.source === "llmbench" && <Badge>imported from llmbench</Badge>}
        <Badge tone={r.validity === "valid" ? "ok" : r.validity === "noisy" ? "warn" : "bad"} dot>{r.validity}</Badge>
        <span className="spacer" />
        <Menu
          label="Export this result"
          buttonLabel="Export"
          icon="share"
          items={(["json", "markdown", "llmbench"] as const).map((f) => ({ label: `Export as ${EXPORT_LABEL[f]}`, icon: "download", onSelect: () => void handleExport(f) }))}
        />
      </header>
      <p className="muted">
        {ENGINE_NAMES[r.engine] ?? r.engine}{r.engine_version ? ` ${r.engine_version}` : ""} | {r.model} | thinking <ThinkingCell r={r} />
        {r.label ? ` | ${r.label}` : ""}
      </p>
      <ResultFeelLink result={r} />
      {exportError && <div className="notice error">{exportError}</div>}
      <ForcedWarning r={r} />
      {runType === "parallel-sweep" && <Sweep r={r} />}
      {pair && <Pair off={pair[0]} on={pair[1]} />}
      {r.quality && <Quality r={r} />}
      {r.agents && <Agents r={r} />}
      {runType !== "parallel-sweep" && !r.agents && <Scenarios r={r} />}
      {r.gpu && <GpuTimeline gpu={r.gpu} />}
      {r.validity_notes.length > 0 && (
        <section className="card">
          <h3>Notes</h3>
          <ul>{r.validity_notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </section>
      )}
      {markdown && (
        <details>
          <summary>Markdown report</summary>
          <pre className="markdown">{markdown}</pre>
        </details>
      )}
    </article>
  );
}

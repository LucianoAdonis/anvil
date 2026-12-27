import { useState } from "react";
import { type CapabilityReport } from "../../lib/api";
import { dateTime, tps } from "../../lib/format";
import { Badge, Button, Notice, TableWrap } from "../ui";
import { attempts, evidence, safeTag, signals, type ProbeEvidence } from "./capabilityView";

function Signals({ observation }: { observation: ProbeEvidence["observed"] }) {
  const list = Object.entries(signals).filter(([id]) => observation.signals[id] > 0);
  return (
    <>
      <span>{observation.state} · {observation.with_signals ?? "?"} of {observation.requests ?? "?"} with signals</span>
      {list.length > 0 && <ul>{list.map(([id, label]) => <li key={id}>{label} ({observation.signals[id]})</li>)}</ul>}
    </>
  );
}

function PhaseRow({ label, phase, rate }: {
  label: string; phase: NonNullable<ProbeEvidence["single"]>; rate: number | null;
}) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{phase.thinking.requests} of {phase.expected}</td>
      <td>{phase.errors}</td>
      <td>{phase.empty}</td>
      <td>{phase.estimated}</td>
      <td>{phase.min_output == null || phase.max_output == null ? "Unknown" : phase.min_output + " to " + phase.max_output}</td>
      <td>{tps(rate)}</td>
      <td><Signals observation={phase.thinking} /></td>
    </tr>
  );
}

export function measured(report: CapabilityReport) {
  return Number.isFinite(Date.parse(report.created_at)) ? dateTime(report.created_at) : "Unknown date";
}

function Previous({ previous, current }: { previous: CapabilityReport; current: ProbeEvidence }) {
  const before = evidence(previous);
  const facts = (e: ProbeEvidence) => e.schema_fits == null ? "unknown" : e.attempts.filter((a) => a.correct_items === 3).length;
  return (
    <div>
      <h4>Earlier probe · {measured(previous)}</h4>
      <p>Same recorded engine build, model ID, port, context and quantization. Server slot settings and weight identity remain unknown.</p>
      <ul>
        <li>Strict schema fits out of three · {before.schema_fits ?? "?"} then {current.schema_fits ?? "?"}</li>
        <li>Fully correct catalogues · {facts(before)} then {facts(current)}</li>
        <li>Thinking off · {before.thinking_verdict} then {current.thinking_verdict}</li>
      </ul>
    </div>
  );
}

function CopyEvidence({ data }: { data: ProbeEvidence }) {
  const [status, setStatus] = useState<"ready" | "busy" | "copied" | "failed">("ready");
  const text = JSON.stringify(data, null, 2);
  async function copy() {
    setStatus("busy");
    try { await navigator.clipboard.writeText(text); setStatus("copied"); }
    catch { setStatus("failed"); }
  }
  return (
    <details>
      <summary>Redacted probe evidence</summary>
      <p>Includes counts, rates and outcomes. Omits model and server identifiers, dates, build tags, raw answers and errors.</p>
      <pre aria-label="Redacted probe JSON">{text}</pre>
      <Button size="sm" loading={status === "busy"} onClick={() => void copy()}>Copy probe evidence</Button>
      {status === "copied" && <span role="status"> Evidence copied.</span>}
      {status === "failed" && <Notice tone="warn">Clipboard access failed. Select the JSON above to copy it.</Notice>}
    </details>
  );
}

export default function ProbeReview({ report, previous, data }: {
  report: CapabilityReport; previous?: CapabilityReport; data: ProbeEvidence;
}) {
  return (
    <div className="stack probe-review small" role="region" aria-label="Probe evidence">
      <div>
        <h4>Measurement details</h4>
        <p>Build {safeTag(report.engine_version) ?? "unknown"} · context {report.evidence?.context_length ?? "unknown"} · quantization {safeTag(report.evidence?.quantization) ?? "unknown"} · server slots unknown</p>
        {data.version === 1 && <Notice>Legacy probe. JSON could be extracted from prose. Catalogue accuracy, token sources and separate load observations were not recorded. The stored ratio is unverified.</Notice>}
        {data.version == null && <Notice tone="warn">Unsupported or missing evidence. Run a new probe to check this target.</Notice>}
      </div>
      <div>
        <h4>JSON attempts</h4>
        <ol>
          {data.attempts.map((a, i) => (
            <li key={i}>{attempts[a.status]}{a.correct_items != null && " · " + a.correct_items + " of 3 items correct"}</li>
          ))}
        </ol>
        {data.version === 2 && data.schema_fits == null && <Notice tone="warn">Incomplete or inconsistent catalogue evidence. Repeat the probe before comparing attempts.</Notice>}
        {data.version === 2 && <p>Only complete JSON answers are scored. Each item must match code, position, price, stock and kind. Summary wording is ungraded.</p>}
        {data.attempts.some((a) => a.correct_items != null && a.correct_items < 3) &&
          <Badge tone="warn">Schema fit with incorrect catalogue facts</Badge>}
      </div>
      <div>
        <h4>Thinking requested {data.requested}</h4>
        <Signals observation={data.observed} />
        <p>Signals can overlap. No observed signal means the response showed no detected thinking.</p>
        {data.schema_thinking && <div>Schema replies · <Signals observation={data.schema_thinking} /></div>}
      </div>
      <div>
        <h4>One and four simultaneous requests</h4>
        {data.single && data.four && (
          <TableWrap>
            <table aria-label="Probe load evidence">
              <thead><tr><th>At once</th><th>Replies</th><th>Errors</th><th>Empty</th><th>Estimated</th>
                <th>Output tokens</th><th>Total tok/s</th><th>Thinking</th></tr></thead>
              <tbody>
                <PhaseRow label="One" phase={data.single} rate={data.single_tps} />
                <PhaseRow label="Four" phase={data.four} rate={data.four_tps} />
              </tbody>
            </table>
          </TableWrap>
        )}
        {data.unavailable && <Notice tone="warn">{data.unavailable}. Parallel gain is unavailable. Check the load observations before probing again.</Notice>}
        <p>Two rounds per load, up to 256 output tokens per reply. Estimated counts come from text length. Throughput alone cannot confirm batching.</p>
      </div>
      {previous && <Previous previous={previous} current={data} />}
      <CopyEvidence data={data} />
    </div>
  );
}

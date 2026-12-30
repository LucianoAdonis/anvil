import { useState } from "react";
import { type CapabilityReport } from "../../lib/api";
import { dateTime, tps } from "../../lib/format";
import { Badge, Button, Notice, TableWrap } from "../ui";
import { attempts, evidence, safeTag, signals, type ProbeEvidence } from "./capabilityView";
import { t } from "../../lib/i18n";

function Signals({ observation }: { observation: ProbeEvidence["observed"] }) {
  const list = Object.entries(signals).filter(([id]) => observation.signals[id] > 0);
  return (
    <>
      <span>{observation.state}{" · "}{t("{with_signals} of {requests} with signals", { with_signals: observation.with_signals ?? "?", requests: observation.requests ?? "?" })}</span>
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
      <td>{t("{requests} of {expected}", { requests: phase.thinking.requests ?? "?", expected: phase.expected ?? "?" })}</td>
      <td>{phase.errors}</td>
      <td>{phase.empty}</td>
      <td>{phase.estimated}</td>
      <td>{(phase.min_output == null || phase.max_output == null) ? t("Unknown") : t("{min_output} to {max_output}", { min_output: phase.min_output, max_output: phase.max_output })}</td>
      <td>{tps(rate)}</td>
      <td><Signals observation={phase.thinking} /></td>
    </tr>
  );
}

export function measured(report: CapabilityReport) {
  return Number.isFinite(Date.parse(report.created_at)) ? dateTime(report.created_at) : t("Unknown date");
}

function Previous({ previous, current }: { previous: CapabilityReport; current: ProbeEvidence }) {
  const before = evidence(previous);
  const facts = (e: ProbeEvidence) => e.schema_fits == null ? "unknown" : e.attempts.filter((a) => a.correct_items === 3).length;
  return (
    <div>
      <h4>{t("Earlier probe")}{" · "}{measured(previous)}</h4>
      <p>{t("Same recorded engine build, model ID, port, context and quantization. Server slot settings and weight identity remain unknown.")}</p>
      <ul>
        <li>{t("Strict schema fits out of three")}{" · "}{t("{schema_fits} then {schema_fits2}", { schema_fits: before.schema_fits ?? "?", schema_fits2: current.schema_fits ?? "?" })}</li>
        <li>{t("Fully correct catalogues")}{" · "}{t("{before} then {current}", { before: facts(before), current: facts(current) })}</li>
        <li>{t("Thinking off")}{" · "}{t("{thinking_verdict} then {thinking_verdict2}", { thinking_verdict: t(before.thinking_verdict), thinking_verdict2: t(current.thinking_verdict) })}</li>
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
      <summary>{t("Redacted probe evidence")}</summary>
      <p>{t("Includes counts, rates and outcomes. Omits model and server identifiers, dates, build tags, raw answers and errors.")}</p>
      <pre aria-label={t("Redacted probe JSON")}>{text}</pre>
      <Button size="sm" loading={status === "busy"} onClick={() => void copy()}>{t("Copy probe evidence")}</Button>
      {status === "copied" && <span role="status">{" "}{t("Evidence copied.")}</span>}
      {status === "failed" && <Notice tone="warn">{t("Clipboard access failed. Select the JSON above to copy it.")}</Notice>}
    </details>
  );
}

export default function ProbeReview({ report, previous, data }: {
  report: CapabilityReport; previous?: CapabilityReport; data: ProbeEvidence;
}) {
  return (
    <div className="stack probe-review small" role="region" aria-label={t("Probe evidence")}>
      <div>
        <h4>{t("Measurement details")}</h4>
        <p>{t("Build {engine_version}", { engine_version: safeTag(report.engine_version) ?? t("unknown") })}{" · "}{t("context {context_length}", { context_length: report.evidence?.context_length ?? t("unknown") })}{" · "}{t("quantization {quantization}", { quantization: safeTag(report.evidence?.quantization) ?? t("unknown") })}{" · "}{t("server slots unknown")}</p>
        {data.version === 1 && <Notice>{t("Legacy probe. JSON could be extracted from prose. Catalogue accuracy, token sources and separate load observations were not recorded. The stored ratio is unverified.")}</Notice>}
        {data.version == null && <Notice tone="warn">{t("Unsupported or missing evidence. Run a new probe to check this target.")}</Notice>}
      </div>
      <div>
        <h4>{t("JSON attempts")}</h4>
        <ol>
          {data.attempts.map((a, i) => (
            <li key={i}>{t(attempts[a.status])}{a.correct_items != null ? ` · ${t("{correct_items} of 3 items correct", { correct_items: a.correct_items })}` : ""}</li>
          ))}
        </ol>
        {data.version === 2 && data.schema_fits == null && <Notice tone="warn">{t("Incomplete or inconsistent catalogue evidence. Repeat the probe before comparing attempts.")}</Notice>}
        {data.version === 2 && <p>{t("Only complete JSON answers are scored. Each item must match code, position, price, stock and kind. Summary wording is ungraded.")}</p>}
        {data.attempts.some((a) => a.correct_items != null && a.correct_items < 3) &&
          <Badge tone="warn">{t("Schema fit with incorrect catalogue facts")}</Badge>}
      </div>
      <div>
        <h4>{t("Thinking requested {requested}", { requested: t(data.requested) })}</h4>
        <Signals observation={data.observed} />
        <p>{t("Signals can overlap. No observed signal means the response showed no detected thinking.")}</p>
        {data.schema_thinking && <div>{t("Schema replies")}{" · "}<Signals observation={data.schema_thinking} /></div>}
      </div>
      <div>
        <h4>{t("One and four simultaneous requests")}</h4>
        {data.single && data.four && (
          <TableWrap>
            <table aria-label={t("Probe load evidence")}>
              <thead><tr><th>{t("At once")}</th><th>{t("Replies")}</th><th>{t("Errors")}</th><th>{t("Empty")}</th><th>{t("Estimated")}</th>
                <th>{t("Output tokens")}</th><th>{t("Total tok/s")}</th><th>{t("Thinking")}</th></tr></thead>
              <tbody>
                <PhaseRow label={t("One")} phase={data.single} rate={data.single_tps} />
                <PhaseRow label={t("Four")} phase={data.four} rate={data.four_tps} />
              </tbody>
            </table>
          </TableWrap>
        )}
        {data.unavailable && <Notice tone="warn">{t("{unavailable}. Parallel gain is unavailable. Check the load observations before probing again.", { unavailable: data.unavailable })}</Notice>}
        <p>{t("Two rounds per load, up to 256 output tokens per reply. Estimated counts come from text length. Throughput alone cannot confirm batching.")}</p>
      </div>
      {previous && <Previous previous={previous} current={data} />}
      <CopyEvidence data={data} />
    </div>
  );
}

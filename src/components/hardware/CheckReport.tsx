import { useState } from "react";
import type { CheckMetric, CheckStatus, HardwareReview, PowerPlan, PreflightFinding, ResourceReport, ResourceSeries } from "../../lib/api";
import { bytes } from "../../lib/format";
import { Badge, Button, Notice, TableWrap } from "../ui";

const METRICS: Record<CheckMetric, [string, string, string]> = {
  ram: ["Available RAM", "GiB", "Free up system memory before testing a new model."],
  vram: ["Free VRAM", "GiB", "Check which model or program is already using this adapter."],
  load: ["GPU load", "%", "Wait for other GPU work to finish and take another reading."],
  temperature: ["GPU temperature", "°C", "Let the GPU cool to your chosen starting temperature."],
  cpu: ["CPU activity", "cores", "Check for busy programs or wait for background work to finish."],
  heavy: ["High-impact programs", "", "Review high-impact programs, including any server you plan to benchmark."],
  battery: ["Power source", "", "Connect AC power to meet this limit."],
  saver: ["Energy saving", "", "Check your power settings and compare under the same plan."],
};

const PLAN: Record<PowerPlan, string> = {
  balanced: "Balanced", power_saver: "Power saver", high_performance: "High performance", ultimate: "Ultimate", other: "Custom",
};

function number(n: number) {
  return n.toLocaleString(undefined, { maximumFractionDigits: 3 });
}

function format(metric: CheckMetric, value: number | null) {
  if (value == null) return "Unknown";
  if (metric === "battery") return value ? "Battery" : "AC";
  if (metric === "saver") return value ? "On" : "Off";
  return [number(value), METRICS[metric][1]].filter(Boolean).join(" ");
}

function change({ metric, delta }: ResourceSeries) {
  if (delta == null) return "Unknown";
  if (delta === 0) return "No change";
  if (metric === "battery" || metric === "saver") return "Changed";
  return (delta > 0 ? "+" : "−") + format(metric, Math.abs(delta));
}

function range({ metric, low, high }: ResourceSeries) {
  if (low == null || high == null) return "Unknown";
  if (low === high) return format(metric, low);
  return ["battery", "saver"].includes(metric) ? "Both states" : number(low) + " to " + format(metric, high);
}

function Result({ status }: { status: CheckStatus }) {
  if (status === "unset") return null;
  return status === "met" ? <Badge tone="ok">Met</Badge> : status === "missed"
    ? <Badge tone="warn">Missed</Badge> : <Badge>Incomplete</Badge>;
}

function Trend({ series }: { series: ResourceSeries }) {
  const { values, low, high } = series;
  if (low == null || high == null || values.length < 2) return null;
  return (
    <svg viewBox="0 0 94 26" width="94" height="26" aria-hidden="true">
      <path d="M3 23H91" stroke="currentColor" opacity={0.22} />
      {values.map((value, i) => {
        const x = 3 + (88 * i / (values.length - 1));
        if (value == null) return <path key={i} d={`M${x - 2} 13h4`} stroke="currentColor" opacity={0.45} />;
        const y = low === high ? 13 : 23 - 20 * ((value - low) / (high - low));
        return <circle key={i} cx={x} cy={y} r={2.5} fill="currentColor" />;
      })}
    </svg>
  );
}

function GoalFeedback({ series, index, report }: { series: ResourceSeries[]; index: number; report: ResourceReport }) {
  const count = (status: CheckStatus) => report.checks.filter((s) => s === status).length;
  const missed = series.filter((line) => line.checks[index] === "missed");
  const unknown = series.filter((line) => line.checks[index] === "unknown");
  if (report.checks[index] === "unset") return null;
  return (
    <div role="status" className="stack">
      <div className="row">
        <span>Latest</span><Result status={report.checks[index]} />
        <strong>{count("met")} met · {count("missed")} missed · {count("unknown")} incomplete</strong>
      </div>
      {missed.length > 0 && <Notice tone="warn">
        <ul>{missed.map(({ metric }) => <li key={metric}>{METRICS[metric][2]}</li>)}</ul>
      </Notice>}
      {unknown.length > 0 && <Notice>
        Missing data for {unknown.map(({ metric }) => METRICS[metric][0]).join(", ")}.
        {unknown.some(({ metric }) => ["cpu", "heavy"].includes(metric)) && " Include background programs in your next reading to check CPU and program activity."}
      </Notice>}
    </div>
  );
}

function CopyReport({ report }: { report: ResourceReport }) {
  const [copy, setCopy] = useState<{ report: ResourceReport; ok: boolean } | null>(null);
  const current = copy?.report === report ? copy : null;
  return (
    <details>
      <summary>Redacted report</summary>
      <p className="small muted">Review the exact text before copying. Includes all adapter readings and program counts. Omits device and program names, process IDs, paths, logs and timestamps.</p>
      <pre className="cmd-preview" aria-label="Redacted hardware report">{report.redacted}</pre>
      <div className="row">
        <Button size="sm" icon={current?.ok ? "check" : "copy"} onClick={async () => {
          try {
            await navigator.clipboard.writeText(report.redacted);
            setCopy({ report, ok: true });
          } catch {
            setCopy({ report, ok: false });
          }
        }}>{current?.ok ? "Copied" : "Copy redacted report"}</Button>
        {current && !current.ok && <span role="alert">Could not copy. Select the text above to copy it manually.</span>}
      </div>
    </details>
  );
}

export function Programs({ findings }: { findings: PreflightFinding[] }) {
  return (
    <details>
      <summary>Background programs</summary>
      <p className="small muted">Latest reading only. Includes the engine under test if it was flagged. CPU is a percentage of one logical core. Check the programs you recognize before changing anything.</p>
      {!findings.length ? <p>No high or medium impact programs were flagged.</p> :
        <TableWrap maxHeight={250}>
          <table aria-label="Flagged programs">
            <thead><tr><th>Program</th><th>Impact</th><th>CPU</th><th>RAM</th><th>VRAM</th></tr></thead>
            <tbody>{findings.map((f, i) => (
              <tr key={i}>
                <th scope="row">{f.name}</th>
                <td><Badge tone={f.impact === "high" ? "warn" : "neutral"}>{f.impact === "high" ? "High" : "Medium"}</Badge></td>
                <td>{number(f.cpu_pct)}%</td>
                <td>{bytes(f.ram_bytes)}</td>
                <td>{f.vram_bytes == null ? "Unknown" : bytes(f.vram_bytes)}</td>
              </tr>
            ))}</tbody>
          </table>
        </TableWrap>}
    </details>
  );
}

export function CheckReport({ report, query, times, pin, historyOpen, showHistory }: {
  historyOpen: boolean; showHistory: (visible: boolean) => void;
  report: ResourceReport; query: HardwareReview; times: string[]; pin: (index: number) => void;
}) {
  const index = times.length - 1;
  const { samples, reference, limits } = query;
  const hasLimits = Object.keys(limits).length > 0;
  const latestPlan = samples[index].plan;
  const firstPlan = samples[reference].plan;
  const plan = latestPlan && firstPlan && latestPlan !== firstPlan
    ? `Power plan changed from ${PLAN[firstPlan]} to ${PLAN[latestPlan]}.`
    : latestPlan ? `Power plan · ${PLAN[latestPlan]}` : "Power plan unavailable";
  const shown = report.series.filter(({ metric }) => {
    if (metric in limits) return true;
    if (["vram", "load", "temperature"].includes(metric)) return query.card != null;
    if (["cpu", "heavy"].includes(metric)) return samples.some((s) => s.activity != null);
    return true;
  });

  return (
    <>
      <GoalFeedback report={report} series={shown} index={index} />
      <p className="small">Reading {index + 1} of 12 · {times[index]} · {plan}</p>
      <TableWrap>
        <table aria-label="Resource comparison">
          <thead><tr>
            <th>Resource</th><th>Latest</th>
            {hasLimits && <th>Your limit</th>}
            {index > 0 && <><th>Delta vs #{reference + 1}</th><th>Observed range</th><th>Readings</th></>}
          </tr></thead>
          <tbody>{shown.map((line) => {
            const metric = line.metric;
            const limit = limits[metric];
            return (
              <tr key={metric}>
                <th scope="row">{METRICS[metric][0]}</th>
                <td className="num">{format(metric, line.values[index])}</td>
                {hasLimits && <td>{limit != null && (
                  <div className="row">
                    <span>{["ram", "vram"].includes(metric) ? "≥ " : ["saver", "battery"].includes(metric) ? "" : "≤ "}{format(metric, limit)}</span>
                    <Result status={line.checks[index]} />
                  </div>
                )}</td>}
                {index > 0 && <>
                  <td>{change(line)}</td><td>{range(line)}</td>
                  <td><Trend series={line} /></td>
                </>}
              </tr>
            );
          })}</tbody>
        </table>
      </TableWrap>
      {index > 0 && (
        <p className="small muted">Dots show individual readings in order. Each row uses its own range. Dashes mark missing data. A missing reading is excluded from that range.</p>
      )}
      <details open={historyOpen} onToggle={(e) => showHistory(e.currentTarget.open)}>
        <summary>Reading history</summary>
        <p className="small muted">Choose any reading as the reference for changes. Times show when each local check finished.</p>
        <TableWrap maxHeight={350}>
          <table aria-label="All resource readings">
            <thead><tr>
              <th>Reference</th><th>Time</th>{hasLimits && <th>Limits</th>}
              {shown.map(({ metric }) => <th key={metric}>{METRICS[metric][0]}</th>)}<th>Power plan</th>
            </tr></thead>
            <tbody>{times.map((time, i) => {
              const p = samples[i].plan;
              return (
                <tr key={i}>
                  <th scope="row">
                    <label><input type="radio" name="resource-reference" checked={reference === i}
                      aria-label={`Use reading ${i + 1} as reference`} onChange={() => pin(i)} /> #{i + 1}</label>
                  </th>
                  <td>{time}</td>
                  {hasLimits && <td><Result status={report.checks[i]} /></td>}
                  {shown.map(({ metric, values, checks }) => (
                    <td key={metric}>{format(metric, values[i])} {checks[i] === "missed" && <Badge tone="warn">Missed</Badge>}</td>
                  ))}
                  <td>{p ? PLAN[p] : "Unknown"}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </TableWrap>
      </details>
      <CopyReport report={report} />
    </>
  );
}

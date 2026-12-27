import { useState, type ReactNode } from "react";
import type { BuildAssessment, BuildObservation, BuildPick, BuildPlacement, BuildReason, BuildReport, BuildSupport, BuildView } from "../../lib/api";
import { Badge, Button, Card, CardHeader, Notice, TableWrap } from "../ui";
import "./buildEvidence.css";

const reasons: Record<BuildReason, string> = {
  same_tier: "Same catalog model and tier",
  other_tier: "Same catalog model on another tier",
  proxy: "Proxy in this tier’s placement group",
  snippet: "Only a search snippet was available",
  atypical: "Reference outside this tier’s typical range",
  placement: "Placement outside the pick’s comparison group",
  different_model: "Another tier and no matching model ID",
  architecture: "Different dense or mixture-of-experts architecture",
  active_size: "Active parameter count outside the comparison window",
  invalid_speed: "No usable decode rate",
};
const placement: Record<BuildPlacement, string> = {
  cpu: "CPU only", gpu: "GPU only", unified: "Unified memory", layer_offload: "Layers in RAM", moe_offload: "Experts in RAM",
};

function source(raw: string) {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? u : null;
  } catch { return null; }
}

export function Source({ url, children }: { url: string; children?: ReactNode }) {
  const u = source(url);
  return u ? <a href={u.href} target="_blank" rel="noreferrer">{children ?? u.hostname.replace(/^www\./, "")}</a> :
    <span className="muted">Source unavailable</span>;
}

const rate = (n: number | null) => n != null && Number.isFinite(n) && n > 0 ? n : null;
const context = (r: BuildReport) => r.context && Number.isSafeInteger(r.context) && r.context > 0 ? r.context : null;
const speeds = (r: [number, number] | null) => !r ? "unreported" : (r[0] === r[1] ? r[0] : r.join(" to ")) + " tok/s";
const tier = (v: BuildView, row: BuildObservation) => v.tiers.find((t) => t.id === row.tier)?.name ?? "Unknown tier";

function reason(a: BuildAssessment) {
  if (a.used) return "Used · " + reasons[a.reason];
  return (["same_tier", "other_tier", "proxy"].includes(a.reason) ? "Higher-priority reports available · " : "Excluded · ") + reasons[a.reason];
}

function Sensitivity({ view, support }: { view: BuildView; support: BuildSupport }) {
  const [excluded, setExcluded] = useState("");
  const rows = view.evidence!.rows;
  const change = support.withheld.find((entry) => String(entry.source_row) === excluded);
  if (!support.withheld.length) return null;
  return (
    <details>
      <summary>Check dependence on a source</summary>
      <p>Remove every report from one URL from the displayed range. No fallback rows are added. Different URLs can still quote the same test.</p>
      <label>Withhold source
        <select value={excluded} onChange={(e) => setExcluded(e.target.value)}>
          <option value="">Choose a URL</option>
          {support.withheld.map((s, i) => (
            <option key={s.source_row} value={s.source_row}>
              {i + 1} · {source(rows[s.source_row].report.source_url)?.hostname ?? "Unknown"} · {s.removed} reports
            </option>
          ))}
        </select>
      </label>
      {change && <div className="build-observation" role="status">
        <p>Withheld <Source url={rows[change.source_row].report.source_url} /> · {change.removed} removed · {change.remaining} remaining</p>
        {change.remaining ? <p>Remaining decode {speeds(change.decode)} · prefill {speeds(change.prefill)}</p> :
          <p>No contributors remain. This range depends on a single source URL.</p>}
      </div>}
    </details>
  );
}

/** A local reproduction template. Use no strings from source reports or the device. */
export function redactedReport(row: BuildReport) {
  return JSON.stringify({
    type: "bundled_observation",
    read_at_source: row.verified === true,
    reference_pc: row.origin === "reference_pc",
    placement: Object.prototype.hasOwnProperty.call(placement, row.placement) ? row.placement : null,
    quant_recorded: !!row.quant?.trim(),
    reported_context: context(row),
    decode_tps: rate(row.decode_tps),
    prefill_tps: rate(row.prefill_tps),
    verify_before_repeating: ["model_and_weights", "engine_build", "hardware", "workload", "context", "parallel_slots", "thinking", "token_accounting"],
  }, null, 2);
}

function Checklist({ row }: { row: BuildReport }) {
  const [state, setState] = useState<"ready" | "busy" | "copied" | "failed">("ready");
  const text = redactedReport(row);
  async function copy() {
    setState("busy");
    try { await navigator.clipboard.writeText(text); setState("copied"); }
    catch { setState("failed"); }
  }
  return (
    <details>
      <summary>Prepare a reproduction checklist</summary>
      <ol>
        <li>Check the original source for the exact weights, quantization, engine build and hardware.</li>
        <li>Confirm the prompt length and generation limit for the same test. A context setting can exceed the tested prompt.</li>
        <li>Record parallel slots and requested and observed thinking. Neither is standardized across these sources.</li>
        <li>Verify whether timing includes prompt processing and how the server counts output tokens.</li>
      </ol>
      <p>This preview omits links, model names, commands, source text and local settings.</p>
      <pre aria-label="Reproduction checklist preview">{text}</pre>
      <Button size="sm" loading={state === "busy"} onClick={() => void copy()}>Copy checklist</Button>
      <span role="status">{state === "copied" ? " Copied." : state === "failed" ? " Select the preview to copy it manually." : ""}</span>
    </details>
  );
}

function Matches({ view, index }: { view: BuildView; index: number }) {
  const rows = view.evidence!.rows;
  const related = rows[index].matching;
  if (!related.length) return <p>No other eligible row shares the exact model ID, quant, placement, engine and test labels.</p>;
  return (
    <details>
      <summary>Compare matching report labels ({related.length} more)</summary>
      <p>Matching catalog model, quant, placement, engine label and test. Context, builds, thinking, slot counts and measurement methods may differ. Treat these as separate observations.</p>
      <TableWrap>
        <table aria-label="Matching report labels">
          <thead><tr><th>Tier and setup</th><th>Context</th><th>Decode tok/s</th><th>Prefill tok/s</th><th>Source</th></tr></thead>
          <tbody>
            {[index, ...related].map((i) => {
              const r = rows[i].report;
              return (
                <tr key={i}>
                  <td>{tier(view, rows[i])}{i === index && " · Selected"}<div className="muted">{r.setup}</div></td>
                  <td>{context(r) ?? "Unknown"}</td>
                  <td>{rate(r.decode_tps) ?? "Unknown"}</td>
                  <td>{rate(r.prefill_tps) ?? "Unknown"}</td>
                  <td><Source url={r.source_url} /> · {r.date}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
    </details>
  );
}

function Detail({ view, index, support }: { view: BuildView; index: number; support?: BuildSupport }) {
  const r = view.evidence!.rows[index].report;
  const assessment = support?.assessments[index];
  return (
    <section className="build-observation stack" aria-label="Report details">
      <h3>{r.model} · {r.quant?.trim() || "Quant unknown"}</h3>
      <p>{r.setup} · {r.engine || "Engine unknown"} · {placement[r.placement]}</p>
      {assessment && <div>
        <Badge tone={assessment.used ? "accent" : "neutral"}>{reason(assessment)}</Badge>
        <p>{assessment.quant_match == null ? "Quant comparison unavailable." :
          assessment.quant_match ? "Quant label matches the pick." : "Quant label differs from the pick."}</p>
      </div>}
      <p>{r.test || "Method unknown"} · Context {context(r) ?? "unknown"}</p>
      <p>Reported decode {rate(r.decode_tps) ?? "unknown"} · prefill {rate(r.prefill_tps) ?? "unknown"} tok/s</p>
      <p><Source url={r.source_url} /> · {r.date} · {r.verified ? "Read at source" : "Snippet only"}
        {r.origin === "reference_pc" && " · Anvil reference PC"}</p>
      {r.note && <p className="muted">{r.note}</p>}
      <Matches view={view} index={index} />
      <Checklist row={r} />
    </section>
  );
}

type Scope = "used" | "exact" | "tier" | "related" | "all";
function Reports({ view, pick, support }: { view: BuildView; pick?: BuildPick; support?: BuildSupport }) {
  const [scope, setScope] = useState<Scope>(support?.basis ? "used" : "tier");
  const [minimum, setMinimum] = useState("");
  const [index, setIndex] = useState<number | null>(null);
  const rows = view.evidence!.rows;
  const items = rows.map((row, i) => ({ ...row, i, a: support?.assessments[i] }));
  const contributors = items.filter(({ a }) => a?.used);
  const exact = contributors.filter(({ a }) => a?.reason === "same_tier" && a.quant_match);
  const choices: [Scope, string, typeof items][] = [];
  if (support) choices.push(["used", "Range contributors", contributors], ["exact", "Same model, tier, placement group and quant", exact]);
  choices.push(["tier", "All reports on this tier", items.filter((r) => r.tier === view.tier.id)],
    ["related", "Reports with matching labels", items.filter((r) => r.matching.length > 0)], ["all", "All bundled reports", items]);
  const pool = choices.find(([value]) => scope === value)?.[2] ?? [];
  const valid = minimum === "" || /^[1-9]\d{0,8}$/.test(minimum);
  const shown = minimum === "" ? pool : valid ? pool.filter((r) => (context(r.report) ?? 0) >= Number(minimum)) : [];
  const chosen = shown.find((r) => r.i === index) ?? shown[0];
  return (
    <div className="stack">
      {pick && support && <>
        <p><strong>{pick.name} · {pick.quant}</strong></p>
        <p>{contributors.length} contributing reports · {support.withheld.length} source URLs · {exact.length} matching this tier, model, placement group and quant</p>
        {!!contributors.length && !exact.length && <Notice tone="warn">No contributor matches all four conditions. Treat the displayed range as a proxy for this pick.</Notice>}
        {!contributors.length && <Notice>No eligible range was available. Inspect reports on this tier for the reasons.</Notice>}
        <p className="muted">The range first uses this model on this tier, then the same model on another tier, then other models in this tier’s placement group. Proxy reports can lack architecture or active-size data. Quant labels, contexts and test methods can differ.</p>
        <Sensitivity view={view} support={support} />
      </>}
      <div className="build-evidence-fields">
        <label>Evidence selection
          <select value={scope} onChange={(e) => { setScope(e.target.value as Scope); setIndex(null); }}>
            {choices.map(([id, name, list]) => <option value={id} key={id}>{name} ({list.length})</option>)}
          </select>
        </label>
        <label>Minimum reported context
          <input inputMode="numeric" value={minimum} placeholder="Any" maxLength={9} aria-invalid={!valid}
            onChange={(e) => { setMinimum(e.target.value); setIndex(null); }} />
        </label>
      </div>
      {!valid ? <Notice tone="warn">Enter a positive whole number of tokens.</Notice> : <p role="status">
        Showing {shown.length} of {pool.length}. {pool.filter((r) => context(r.report) == null).length} have unknown context.
        {minimum !== "" && " Unknown values are excluded. Filtering leaves the original range unchanged."}
      </p>}
      {chosen && <>
        <label>Inspect a report
          <select value={chosen.i} onChange={(e) => setIndex(Number(e.target.value))}>
            {shown.map((row) => (
              <option key={row.i} value={row.i}>{row.i + 1} · {tier(view, row)} · {row.report.model} · {row.report.quant ?? "?"} · {row.report.setup}</option>
            ))}
          </select>
        </label>
        <Detail key={chosen.i} index={chosen.i} support={support} view={view} />
      </>}
    </div>
  );
}

export default function BuildEvidence({ view }: { view: BuildView }) {
  const identity = (pick: BuildPick | null) => pick && [pick.model_id, pick.quant, pick.repo, pick.files];
  const key = JSON.stringify([view.tier.id, view.version, identity(view.plan.full_gpu), identity(view.plan.offload)]);
  return <EvidencePanel key={key} view={view} />;
}

function EvidencePanel({ view }: { view: BuildView }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"full_gpu" | "offload">(view.plan.full_gpu ? "full_gpu" : "offload");
  const book = view.evidence;
  if (!book?.rows.length) return null;
  const pick = view.plan[mode];
  const support = book[mode];
  const consistent = pick && support && support.model_id === pick.model_id && support.quant === pick.quant &&
    (pick.expected?.basis ?? null) === support.basis && support.assessments.length === book.rows.length;
  return (
    <Card as="section" aria-label="Build evidence" className="build-evidence">
      <CardHeader level={2} title="Evidence behind the speed ranges" actions={
        <Button size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide evidence" : "Review evidence"}</Button>
      } />
      {open && <div className="stack small">
        {view.plan.full_gpu && view.plan.offload &&
          <label>Model pick
            <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="full_gpu">GPU · {view.plan.full_gpu.name}</option>
              <option value="offload">Offload · {view.plan.offload.name}</option>
            </select>
          </label>}
        {pick && !consistent && <Notice tone="warn">This evidence does not identify the current pick. Reload the tier before using its range.</Notice>}
        <Reports key={mode} view={view} pick={consistent ? pick : undefined} support={consistent ? support : undefined} />
      </div>}
    </Card>
  );
}

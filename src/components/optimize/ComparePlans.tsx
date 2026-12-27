import { useState } from "react";
import { ENGINE_NAMES, GOAL_LABELS, type OptimizeRequest, type Recommendation } from "../../lib/api";
import { bytes } from "../../lib/format";
import { baseName } from "../../lib/prompts";
import { Button, Card, CardHeader, TableWrap } from "../ui";

export interface PlanSnapshot { request: OptimizeRequest; rec: Recommendation }

function fields({ request: input, rec }: PlanSnapshot): [string, string][] {
  const p = rec.profile;
  return [
    ["Goal", GOAL_LABELS[input.goal]], ["Engine", ENGINE_NAMES[input.engine]],
    ["Model", baseName(input.model)], ["GGUF file", input.model_path ? baseName(input.model_path) : "None"],
    ["Requested concurrency", input.agents?.toString() ?? "Goal default"],
    ["Parallel slots", String(rec.slots)], ["Context per slot", rec.context_per_slot.toLocaleString()],
    ["Total context", rec.total_context.toLocaleString()], ["KV cache", rec.kv_cache],
    ["KV per slot", rec.kv_per_slot_bytes != null ? bytes(rec.kv_per_slot_bytes) : "Unknown"],
    ["Total memory estimate", rec.fit ? bytes(rec.fit.total_bytes) : "Unknown"],
    ["GPU budget", rec.fit?.vram_bytes != null ? bytes(rec.fit.vram_bytes) : "Unknown"],
    ["GPU layers", String(p.gpu_layers)], ["CPU expert layers", String(p.cpu_moe ?? "Default")],
    ["Flash attention", p.flash_attention == null ? "Default" : p.flash_attention ? "On" : "Off"],
    ["Batch / microbatch", `${p.batch ?? "Default"} / ${p.ubatch ?? "Default"}`],
    ["Draft model", p.draft_model ? baseName(p.draft_model) : "None"],
    ["Thinking request", p.thinking], ["Temperature", String(p.temperature ?? "Default")],
    ["Verification levels", rec.verify_levels.join(", ")],
  ];
}

/** In-memory comparison of recommendation inputs and outputs. Neither plan
 * has been run here. No selection writes a profile or modifies the engine. */
export function ComparePlans({ current, pinned, pin }: {
  current: PlanSnapshot;
  pinned: PlanSnapshot | null;
  pin: (plan: PlanSnapshot | null) => void;
}) {
  const [changed, setChanged] = useState(true);
  if (!pinned) return <div className="row">
    <Button size="sm" onClick={() => pin(current)}>Pin recommendation</Button>
    <span className="small muted">Change the setup to compare plans without creating a profile.</span>
  </div>;
  const previous = fields(pinned);
  const rows = fields(current).map(([label, value], i) => ({ label, value, before: previous[i][1] }))
    .filter((row) => !changed || row.value !== row.before);
  return <Card className="stack" as="section" aria-label="Pinned recommendation">
    <CardHeader title="Compare recommendations" level={2} />
    <div className="row">
      <Button size="sm" onClick={() => pin(current)}>Replace pin</Button>
      <Button size="sm" variant="ghost" onClick={() => pin(null)}>Remove pin</Button>
      <label className="check"><input type="checkbox" checked={changed} onChange={(e) => setChanged(e.target.checked)} />Show differences only</label>
    </div>
    <p className="small muted">Pinned {GOAL_LABELS[pinned.request.goal]} for {baseName(pinned.request.model)}. These plans are recommendations. Actual settings and speed need a benchmark.</p>
    {rows.length > 0 ? <TableWrap maxHeight={360}>
      <table aria-label="Recommended setup differences">
        <thead><tr><th>Setting</th><th>Pinned</th><th>Current</th></tr></thead>
        <tbody>{rows.map(({ label, value, before }) => <tr key={label}>
          <td>{label}</td><td>{before}</td><td>{before === value ? value : <strong>{value}</strong>}</td>
        </tr>)}</tbody>
      </table>
    </TableWrap> : <p className="small muted">No differences in the displayed settings. Change an input or show all rows.</p>}
    {!!pinned.rec.warnings.length && <details>
      <summary>Pinned warnings ({pinned.rec.warnings.length})</summary>
      <ul>{pinned.rec.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
    </details>}
  </Card>;
}

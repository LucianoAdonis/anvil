import { useState } from "react";
import { ENGINE_NAMES, GOAL_LABELS, type OptimizeRequest, type Recommendation } from "../../lib/api";
import { bytes } from "../../lib/format";
import { baseName } from "../../lib/prompts";
import { Button, Card, CardHeader, TableWrap } from "../ui";
import { t } from "../../lib/i18n";

export interface PlanSnapshot { request: OptimizeRequest; rec: Recommendation }

function fields({ request: input, rec }: PlanSnapshot): [string, string][] {
  const p = rec.profile;
  return [
    [t("Goal"), t(GOAL_LABELS[input.goal])], [t("Engine"), ENGINE_NAMES[input.engine]],
    [t("Model"), baseName(input.model)], [t("GGUF file"), input.model_path ? baseName(input.model_path) : t("None")],
    [t("Requested concurrency"), input.agents?.toString() ?? t("Goal default")],
    [t("Parallel slots"), String(rec.slots)], [t("Context per slot"), rec.context_per_slot.toLocaleString()],
    [t("Total context"), rec.total_context.toLocaleString()], [t("KV cache"), rec.kv_cache],
    [t("KV per slot"), rec.kv_per_slot_bytes != null ? bytes(rec.kv_per_slot_bytes) : t("Unknown")],
    [t("Total memory estimate"), rec.fit ? bytes(rec.fit.total_bytes) : t("Unknown")],
    [t("GPU budget"), rec.fit?.vram_bytes != null ? bytes(rec.fit.vram_bytes) : t("Unknown")],
    [t("GPU layers"), String(p.gpu_layers)], [t("CPU expert layers"), String(p.cpu_moe ?? t("Default"))],
    [t("Flash attention"), p.flash_attention == null ? t("Default") : p.flash_attention ? t("On") : t("Off")],
    [t("Batch / microbatch"), `${p.batch ?? t("Default")} / ${p.ubatch ?? t("Default")}`],
    [t("Draft model"), p.draft_model ? baseName(p.draft_model) : t("None")],
    [t("Thinking request"), p.thinking], [t("Temperature"), String(p.temperature ?? t("Default"))],
    [t("Verification levels"), rec.verify_levels.join(", ")],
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
    <Button size="sm" onClick={() => pin(current)}>{t("Pin recommendation")}</Button>
    <span className="small muted">{t("Change the setup to compare plans without creating a profile.")}</span>
  </div>;
  const previous = fields(pinned);
  const rows = fields(current).map(([label, value], i) => ({ label, value, before: previous[i][1] }))
    .filter((row) => !changed || row.value !== row.before);
  return <Card className="stack" as="section" aria-label={t("Pinned recommendation")}>
    <CardHeader title={t("Compare recommendations")} level={2} />
    <div className="row">
      <Button size="sm" onClick={() => pin(current)}>{t("Replace pin")}</Button>
      <Button size="sm" variant="ghost" onClick={() => pin(null)}>{t("Remove pin")}</Button>
      <label className="check"><input type="checkbox" checked={changed} onChange={(e) => setChanged(e.target.checked)} />{t("Show differences only")}</label>
    </div>
    <p className="small muted">{t("Pinned {goal_labels} for {model}. These plans are recommendations. Actual settings and speed need a benchmark.", { goal_labels: t(GOAL_LABELS[pinned.request.goal]), model: baseName(pinned.request.model) })}</p>
    {rows.length > 0 ? <TableWrap maxHeight={360}>
      <table aria-label={t("Recommended setup differences")}>
        <thead><tr><th>{t("Setting")}</th><th>{t("Pinned")}</th><th>{t("Current")}</th></tr></thead>
        <tbody>{rows.map(({ label, value, before }) => <tr key={label}>
          <td>{label}</td><td>{before}</td><td>{before === value ? value : <strong>{value}</strong>}</td>
        </tr>)}</tbody>
      </table>
    </TableWrap> : <p className="small muted">{t("No differences in the displayed settings. Change an input or show all rows.")}</p>}
    {!!pinned.rec.warnings.length && <details>
      <summary>{t("Pinned warnings ({n})", { n: pinned.rec.warnings.length })}</summary>
      <ul>{pinned.rec.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
    </details>}
  </Card>;
}

import { type CommunityRow, optionsOf } from "../../lib/community";
import { Select, TextInput } from "../ui";

export const defaults = { slots: "", context: "", quant: "", observed: false, clean: false };
type Fields = typeof defaults;

export function filterEvidence(row: CommunityRow, f: Fields) {
  if (f.slots && row.parallel !== Number(f.slots)) return false;
  if (f.context && (row.context == null || row.context < Number(f.context))) return false;
  if (f.quant && row.quant !== f.quant) return false;
  if (f.observed && !["off", "on"].includes(row.thinkingObserved ?? "")) return false;
  if (
    f.clean &&
    (row.unverified ||
      row.thinkingObserved === "mixed" ||
      (!!row.thinkingObserved && ["on", "off"].includes(row.thinking) && row.thinkingObserved !== row.thinking) ||
      row.flags?.length ||
      row.verdict === "noisy" ||
      row.verdict === "snippet" ||
      row.quality?.errors ||
      row.agents?.levels.some((l) => l.errors || l.timeouts) ||
      row.scenarios?.some((s) => !s.n || s.errors || s.ended_early))
  )
    return false;
  return true;
}

export default function EvidenceFilters({ rows, value, set }: { rows: CommunityRow[]; value: Fields; set: (f: Fields) => void }) {
  const quants = optionsOf(
    rows.filter((r) => r.quant),
    (r) => r.quant!,
  ).map((o) => o.value);
  if (value.quant && !quants.includes(value.quant)) quants.push(value.quant);
  return (
    <details className="small">
      <summary style={{ cursor: "pointer" }}>Evidence filters</summary>
      <p className="small subtle">
        Only the rows already on this device are filtered here. Setting a limit excludes rows missing that value.
      </p>
      <div className="form">
        <TextInput
          label="Minimum context"
          type="number"
          min="1"
          step="1"
          value={value.context}
          onChange={(e) => set({ ...value, context: e.target.value })}
        />
        <TextInput
          label="Parallel slots"
          type="number"
          min="1"
          step="1"
          value={value.slots}
          onChange={(e) => set({ ...value, slots: e.target.value })}
        />
        <Select label="Quantization" value={value.quant} onChange={(e) => set({ ...value, quant: e.target.value })}>
          <option value="">Any quant</option>
          {quants.map((q) => (
            <option key={q}>{q}</option>
          ))}
        </Select>
      </div>
      <div className="row">
        <label className="row" style={{ flexDirection: "row" }}>
          <input type="checkbox" checked={value.observed} onChange={(e) => set({ ...value, observed: e.target.checked })} />
          Require observed thinking
        </label>
        <label className="row" style={{ flexDirection: "row" }}>
          <input type="checkbox" checked={value.clean} onChange={(e) => set({ ...value, clean: e.target.checked })} />
          Hide warnings, failures and snippets
        </label>
      </div>
    </details>
  );
}

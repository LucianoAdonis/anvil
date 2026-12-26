// The run-type selector and the options each run type takes.
import type { BenchRunType, RunTypeInfo } from "../../lib/api";

export interface RunOptionsValue {
  runType: BenchRunType;
  /** Comma-separated levels for the sweep and the multi-agent test. */
  levels: string;
  agentTurns: number;
  /** Code check: times to run the whole set. */
  passes: number;
  apiKey: string;
  /** Quality runs against a hosted model: its server root and model id (both or neither). */
  hostedUrl: string;
  hostedModel: string;
  label: string;
}

export const DEFAULT_RUN_OPTIONS: RunOptionsValue = { runType: "suite", levels: "1,2,4,8", agentTurns: 8, passes: 1, apiKey: "", hostedUrl: "", hostedModel: "", label: "" };

/** The hosted endpoint to use instead of the selected engine, when both fields are filled. */
export function hostedTarget(v: RunOptionsValue): { base_url: string; model: string } | null {
  const url = v.hostedUrl.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
  const model = v.hostedModel.trim();
  return v.runType === "quality" && url && model ? { base_url: url, model } : null;
}

/** "1, 2,4 x 8" -> [1, 2, 4, 8]; invalid entries are dropped. */
export function parseLevels(s: string): number[] {
  return [...new Set(s.split(/[^0-9]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 32))].sort((a, b) => a - b);
}

export function RunTypeSelect({ types, value, onChange, disabled }: { types: RunTypeInfo[]; value: RunOptionsValue; onChange: (v: RunOptionsValue) => void; disabled: boolean }) {
  return (
    <label>
      Run type
      <select value={value.runType} onChange={(e) => onChange({ ...value, runType: e.target.value as BenchRunType })} disabled={disabled}>
        {types.map((t) => (
          <option key={t.id} value={t.id}>{t.name}</option>
        ))}
      </select>
    </label>
  );
}

export function RunTypeOptions({ value, onChange, disabled }: { value: RunOptionsValue; onChange: (v: RunOptionsValue) => void; disabled: boolean }) {
  const t = value.runType;
  return (
    <>
      {(t === "parallel-sweep" || t === "multi-agent") && (
        <label>
          {t === "multi-agent" ? "Agents" : "Requests at once"}
          <input value={value.levels} onChange={(e) => onChange({ ...value, levels: e.target.value })} disabled={disabled} placeholder="1,2,4,8" />
        </label>
      )}
      {t === "multi-agent" && (
        <label>
          Turns per agent
          <input type="number" min={1} max={40} value={value.agentTurns} onChange={(e) => onChange({ ...value, agentTurns: Number(e.target.value) || 8 })} disabled={disabled} />
        </label>
      )}
      {t === "code-check" && (
        <label>
          Times to run each task
          <select value={value.passes} onChange={(e) => onChange({ ...value, passes: Number(e.target.value) })} disabled={disabled}>
            <option value={1}>Once</option>
            <option value={3}>3 times (counts only if all solve it)</option>
          </select>
        </label>
      )}
      {t === "quality" && (
        <label>
          Hosted endpoint (optional)
          <input value={value.hostedUrl} onChange={(e) => onChange({ ...value, hostedUrl: e.target.value })} disabled={disabled} placeholder="https://api.example.com" />
        </label>
      )}
      {t === "quality" && (
        <label>
          Hosted model id
          <input value={value.hostedModel} onChange={(e) => onChange({ ...value, hostedModel: e.target.value })} disabled={disabled} />
        </label>
      )}
      {t === "quality" && (
        <label>
          API key (hosted models; not stored)
          <input type="password" value={value.apiKey} onChange={(e) => onChange({ ...value, apiKey: e.target.value })} disabled={disabled} autoComplete="off" />
        </label>
      )}
      {t !== "suite" && (
        <label>
          Label
          <input value={value.label} onChange={(e) => onChange({ ...value, label: e.target.value })} disabled={disabled} placeholder="e.g. LM Studio parallel 4" />
        </label>
      )}
    </>
  );
}

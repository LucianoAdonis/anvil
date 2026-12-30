// The run-type selector and the options each run type takes.
import type { BenchRunType, RunTypeInfo, Spend } from "../../lib/api";

export interface RunOptionsValue {
  runType: BenchRunType;
  /** Comma-separated levels for the sweep and the multi-agent test. */
  levels: string;
  agentTurns: number;
  /** Code check: times to run the whole set. */
  passes: number;
  apiKey: string;
  /** Quality and code checks against a hosted model: its server root and model id (both or neither). */
  hostedUrl: string;
  hostedModel: string;
  /** Code check on a hosted model: US dollars per million tokens, and the most to spend. */
  priceIn: string;
  priceCached: string;
  priceOut: string;
  limitUsd: string;
  label: string;
}

export const DEFAULT_RUN_OPTIONS: RunOptionsValue = { runType: "suite", levels: "1,2,4,8", agentTurns: 8, passes: 1, apiKey: "", hostedUrl: "", hostedModel: "", priceIn: "", priceCached: "", priceOut: "", limitUsd: "2", label: "" };

/** Run types that can use a hosted model. */
const takesHosted = (t: BenchRunType) => t === "quality" || t === "code-check";

/** The hosted endpoint to use instead of the selected engine, when both fields are filled. */
export function hostedTarget(v: RunOptionsValue): { base_url: string; model: string } | null {
  const url = v.hostedUrl.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
  const model = v.hostedModel.trim();
  return takesHosted(v.runType) && url && model ? { base_url: url, model } : null;
}

/** "3" or "0.25" (a decimal comma works too); null when empty, NaN when it is not a price. */
function dollars(s: string): number | null {
  const t = s.trim().replace(",", ".");
  if (!t) return null;
  return /^\d*\.?\d+$/.test(t) ? Number(t) : NaN;
}

/** The prices and limit as typed, or what is wrong with them. Without prices there is no limit to keep. */
export function hostedSpend(v: RunOptionsValue): { spend: Spend; problem: string | null } {
  const [input, cached, output, limit] = [v.priceIn, v.priceCached, v.priceOut, v.limitUsd].map(dollars);
  const none: Spend = { price: null, limit_usd: null };
  if ([input, cached, output, limit].some(Number.isNaN)) return { spend: none, problem: "Prices and the limit take plain numbers, such as 3 or 0.25." };
  if (limit === 0) return { spend: none, problem: "The spending limit must be more than zero. Clear it to run without one." };
  if (input == null && output == null && cached == null) return { spend: none, problem: null };
  if (input == null || output == null) return { spend: none, problem: "Fill in both the input and the output price, or neither." };
  return { spend: { price: { input_per_m: input, cached_per_m: cached, output_per_m: output }, limit_usd: limit }, problem: null };
}

/** Why a code check cannot go to this address, as the run itself would refuse it (anvil-core
 *  `bench::modes::base_config`): a key must not travel unencrypted. Null when it can. Pure. */
export function hostedAddressProblem(url: string): string | null {
  if (/^https:\/\/[^/\s]+/i.test(url)) return null;
  if (!/^http:\/\//i.test(url)) return "Write the whole address of the hosted endpoint, starting with https://.";
  const host = url.replace(/^http:\/\//i, "").split("/")[0].replace(/:\d+$/, "").toLowerCase();
  const near = ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(host) || /^(192\.168|10)\.|\.(local|lan)$/.test(host);
  return near ? null : "A hosted model needs an https:// address, or its API key would travel unencrypted.";
}

/** Asked before a paid run: where the projects go, who pays and what stops it. */
export function paidRunQuestion(url: string, model: string, passes: number, spend: Spend): string {
  let host = url;
  try { host = new URL(url).host; } catch { /* shown as typed */ }
  const stop = spend.limit_usd != null
    ? `Anvil stops starting requests at about $${spend.limit_usd.toFixed(2)}, counted from the tokens the provider reports.`
    : "There is no spending limit: fill in the prices to set one.";
  return `Run the code check on ${model} at ${host}? Anvil sends its ten test projects there${passes > 1 ? `, ${passes} times each` : ""}, and nothing from your files. The provider charges your account. ${stop}`;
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

function PriceField({ label, field, value, onChange, disabled }: { label: string; field: "priceIn" | "priceCached" | "priceOut" | "limitUsd"; value: RunOptionsValue; onChange: (v: RunOptionsValue) => void; disabled: boolean }) {
  return (
    <label>
      {label}
      <input inputMode="decimal" value={value[field]} onChange={(e) => onChange({ ...value, [field]: e.target.value })} disabled={disabled} autoComplete="off" />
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
      {takesHosted(t) && (
        <label>
          Hosted endpoint (optional)
          <input value={value.hostedUrl} onChange={(e) => onChange({ ...value, hostedUrl: e.target.value })} disabled={disabled} placeholder="https://api.example.com" />
        </label>
      )}
      {takesHosted(t) && (
        <label>
          Hosted model id
          <input value={value.hostedModel} onChange={(e) => onChange({ ...value, hostedModel: e.target.value })} disabled={disabled} />
        </label>
      )}
      {takesHosted(t) && (
        <label>
          API key (hosted models; not stored)
          <input type="password" value={value.apiKey} onChange={(e) => onChange({ ...value, apiKey: e.target.value })} disabled={disabled} autoComplete="off" />
        </label>
      )}
      {t === "code-check" && (value.hostedUrl || value.hostedModel) && (
        <>
          <PriceField label="Input price ($ per million tokens)" field="priceIn" value={value} onChange={onChange} disabled={disabled} />
          <PriceField label="Cached input price (optional)" field="priceCached" value={value} onChange={onChange} disabled={disabled} />
          <PriceField label="Output price ($ per million tokens)" field="priceOut" value={value} onChange={onChange} disabled={disabled} />
          <PriceField label="Stop at ($)" field="limitUsd" value={value} onChange={onChange} disabled={disabled} />
        </>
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

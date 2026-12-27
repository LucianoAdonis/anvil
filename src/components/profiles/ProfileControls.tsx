import { useEffect, useState } from "react";
import type { Profile } from "../../lib/api";
import { Field } from "../ui";
import { HelpTip } from "../help/HelpTip";

type Props = { profile: Profile; onChange: (key: keyof Profile, value: string | number | null) => void };

// Accepted spellings in anvil-core profiles::KV_CACHE_TYPES. Preserve names from older files
// so the current setting never looks empty just because its spelling differs.
const CACHE_TYPES = ["f16", "bf16", "f32", "f8_e4m3", "q8_0", "q5_1", "q5_0", "q4_1", "q4_0", "iq4_nl"];

export function CacheControls({ profile, onChange }: Props) {
  const separate = profile.engine === "llamacpp" || profile.engine === "llamafile";
  const types = separate ? CACHE_TYPES : ["f16", "q8_0", "q4_0"];
  const options = (current?: string | null) => [...new Set([...types, ...(current ? [current] : [])])].map((opt) => <option key={opt}>{opt}</option>);
  return (
    <>
      <Field label="KV cache" help={<HelpTip term="kv-cache-quant" />} hint={separate ? "Key format and default for values" : undefined}>
        <select value={profile.kv_cache ?? ""} onChange={(ev) => onChange("kv_cache", ev.target.value || null)}>
          <option value="">Engine default</option>
          {options(profile.kv_cache)}
        </select>
      </Field>
      {(separate || profile.kv_cache_v) && (
        <Field label="Value cache" hint={separate ? "Quantized values may require flash attention." : "This engine does not apply a separate value cache."}>
          <select value={profile.kv_cache_v ?? ""} onChange={(ev) => onChange("kv_cache_v", ev.target.value || null)}>
            <option value="">Same as key</option>
            {options(profile.kv_cache_v)}
          </select>
        </Field>
      )}
    </>
  );
}

export function ExpertsField({ profile, onChange }: Props) {
  const takes = profile.engine === "lmstudio" || profile.engine === "koboldcpp";
  if (!takes && profile.experts == null) return null;
  return (
    <Field label="Experts per token" hint={takes ? "For mixture-of-experts models. Leave blank for the model’s own setting." : "This engine does not apply the experts field."}>
      <input type="number" min={1} max={256} step={1} placeholder="Model default" value={profile.experts ?? ""}
        onChange={(ev) => onChange("experts", ev.target.value === "" ? null : Number(ev.target.value))} />
    </Field>
  );
}

const SAMPLERS = [
  ["top_k", "Top K", 1000, "Limit the number of candidate tokens."],
  ["top_p", "Top P", 1, "Cumulative probability limit."],
  ["min_p", "Min P", 1, "Minimum probability relative to the most likely token."],
  ["repeat_penalty", "Repeat penalty", 2, "Values above 1 discourage repeated tokens."],
] as const;

export function SamplingFields({ profile, onChange }: Props) {
  const configured = SAMPLERS.some(([key]) => profile[key] != null);
  const [open, setOpen] = useState(configured);
  useEffect(() => { if (configured) setOpen(true); }, [configured]);
  return (
    <details className="typed-group" open={open} onToggle={(ev) => setOpen(ev.currentTarget.open)}>
      <summary>Sampling overrides</summary>
      <div className="form-3">
        {SAMPLERS.map(([key, label, max, hint]) => (
          <Field key={key} label={label} hint={profile.engine === "ollama" && key !== "top_p" ? "Set this in the Ollama Modelfile. Its OpenAI API ignores this override." : hint}>
            <input type="number" min={0} max={max} step={key === "top_k" ? 1 : "any"} placeholder="Engine default"
              value={profile[key] ?? ""} onChange={(ev) => onChange(key, ev.target.value === "" ? null : Number(ev.target.value))} />
          </Field>
        ))}
      </div>
    </details>
  );
}

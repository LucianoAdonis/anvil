import { useEffect, useState } from "react";
import type { Profile } from "../../lib/api";
import { Field } from "../ui";
import { HelpTip } from "../help/HelpTip";
import { msg, t } from "../../lib/i18n";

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
      <Field label={t("KV cache")} help={<HelpTip term="kv-cache-quant" />} hint={separate ? t("Key format and default for values") : undefined}>
        <select value={profile.kv_cache ?? ""} onChange={(ev) => onChange("kv_cache", ev.target.value || null)}>
          <option value="">{t("Engine default")}</option>
          {options(profile.kv_cache)}
        </select>
      </Field>
      {(separate || profile.kv_cache_v) && (
        <Field label={t("Value cache")} hint={separate ? t("Quantized values may require flash attention.") : t("This engine does not apply a separate value cache.")}>
          <select value={profile.kv_cache_v ?? ""} onChange={(ev) => onChange("kv_cache_v", ev.target.value || null)}>
            <option value="">{t("Same as key")}</option>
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
    <Field label={t("Experts per token")} hint={takes ? t("For mixture-of-experts models. Leave blank for the model’s own setting.") : t("This engine does not apply the experts field.")}>
      <input type="number" min={1} max={256} step={1} placeholder={t("Model default")} value={profile.experts ?? ""}
        onChange={(ev) => onChange("experts", ev.target.value === "" ? null : Number(ev.target.value))} />
    </Field>
  );
}

const SAMPLERS = [
  ["top_k", msg("Top K"), 1000, msg("Limit the number of candidate tokens.")],
  ["top_p", msg("Top P"), 1, msg("Cumulative probability limit.")],
  ["min_p", msg("Min P"), 1, msg("Minimum probability relative to the most likely token.")],
  ["repeat_penalty", msg("Repeat penalty"), 2, msg("Values above 1 discourage repeated tokens.")],
] as const;

export function SamplingFields({ profile, onChange }: Props) {
  const configured = SAMPLERS.some(([key]) => profile[key] != null);
  const [open, setOpen] = useState(configured);
  useEffect(() => { if (configured) setOpen(true); }, [configured]);
  return (
    <details className="typed-group" open={open} onToggle={(ev) => setOpen(ev.currentTarget.open)}>
      <summary>{t("Sampling overrides")}</summary>
      <div className="form-3">
        {SAMPLERS.map(([key, label, max, hint]) => (
          <Field key={key} label={t(label)} hint={profile.engine === "ollama" && key !== "top_p" ? t("Set this in the Ollama Modelfile. Its OpenAI API ignores this override.") : t(hint)}>
            <input type="number" min={0} max={max} step={key === "top_k" ? 1 : "any"} placeholder={t("Engine default")}
              value={profile[key] ?? ""} onChange={(ev) => onChange(key, ev.target.value === "" ? null : Number(ev.target.value))} />
          </Field>
        ))}
      </div>
    </details>
  );
}

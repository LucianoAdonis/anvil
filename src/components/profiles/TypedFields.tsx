// The profile editor's sizing and performance fields: context and slots that can be Auto (no
// flag, so the engine sizes them), GPU layers as Auto, Max, Off or a number, and the typed
// llama.cpp options in four groups (Memory, Speed, Multi-GPU, Speculative). A group opens for
// experts, or when one of its fields has a value. A field the profile's engine cannot take from
// Anvil says "not applied" (the list mirrors anvil-core's launch::server_not_applied and
// effective::lmstudio_not_applied).
import { useEffect, useState, type ReactNode } from "react";
import { autoValue, type AutoNumber, type EngineKind, type GpuLayers, type Profile } from "../../lib/api";
import { Badge, Field, Toggle } from "../ui";
import { t } from "../../lib/i18n";

export type TypedField =
  | "cpu_moe" | "mlock" | "no_mmap" | "fit_target" | "mmproj"
  | "batch" | "ubatch" | "threads" | "threads_batch"
  | "tensor_split" | "main_gpu"
  | "draft_model" | "draft_max" | "draft_min"
  | "spec_type" | "moe_cache_mib" | "cache_ram_mib";

const ALL: TypedField[] = ["cpu_moe", "mlock", "no_mmap", "fit_target", "mmproj", "batch", "ubatch", "threads", "threads_batch", "tensor_split", "main_gpu", "draft_model", "draft_max", "draft_min", "spec_type", "moe_cache_mib", "cache_ram_mib"];
/** llama.cpp-only fields: other engines have no such option. */
const LLAMA_ONLY: TypedField[] = ["spec_type", "moe_cache_mib", "cache_ram_mib"];

/** The typed fields each engine takes from Anvil. LM Studio takes the batch as the eval batch
 * size of a REST load; Ollama and Strata take none of them (Modelfile, run config). Engines not
 * listed take them all as far as the editor knows; the preview lists what they skip. */
const TAKES: Partial<Record<EngineKind, TypedField[]>> = {
  llamacpp: ALL,
  lmstudio: ["batch"],
  ollama: [],
  strata: [],
};

export function engineTakes(engine: EngineKind, field: TypedField): boolean {
  if (LLAMA_ONLY.includes(field)) return engine === "llamacpp";
  return (TAKES[engine] ?? ALL).includes(field);
}

/** A number from a text box: a whole number at or above `min`, or null when empty or not one. */
function num(text: string, min = 0): number | null {
  const item = text.trim();
  if (item === "") return null;
  const n = Number(item);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : null;
}

/** Context or slots: a number, or empty for Auto. */
export function AutoNumberField({ label, help, value, onChange, autoHint }: {
  label: string;
  help?: ReactNode;
  value: AutoNumber | null | undefined;
  onChange: (v: AutoNumber) => void;
  autoHint: string;
}) {
  const n = autoValue(value);
  return (
    <Field label={label} help={help} hint={n == null ? autoHint : t("Empty is Auto")}>
      <input
        type="text"
        inputMode="numeric"
        value={n == null ? "" : String(n)}
        placeholder={t("Auto")}
        onChange={(ev) => onChange(num(ev.target.value, 1) ?? "auto")}
      />
    </Field>
  );
}

/** GPU layers: Auto (default), Max, Off or a number of layers. */
export function GpuLayersField({ value, onChange, help }: { value: GpuLayers | null | undefined; onChange: (v: GpuLayers) => void; help?: ReactNode }) {
  const v = value ?? "auto";
  const mode = typeof v === "number" ? "count" : v;
  return (
    <label>
      <span>{t("GPU layers")} {help}</span>
      <select
        value={mode}
        onChange={(ev) => {
          const m = ev.target.value;
          onChange(m === "count" ? (typeof v === "number" ? v : 32) : (m as GpuLayers));
        }}
      >
        <option value="auto">{t("Auto")}</option>
        <option value="max">{t("Max (every layer)")}</option>
        <option value="off">{t("Off (CPU only)")}</option>
        <option value="count">{t("A number of layers")}</option>
      </select>
      {typeof v === "number" ? (
        <input type="number" min={0} aria-label={t("GPU layer count")} value={v} onChange={(ev) => onChange(num(ev.target.value) ?? 0)} />
      ) : (
        <span className="field-hint">{v === "auto" ? t("Auto: the engine fits them to free memory") : v === "max" ? t("Every layer on the GPU") : t("Everything on the CPU")}</span>
      )}
    </label>
  );
}

function NotApplied({ engine, field }: { engine: EngineKind; field: TypedField }) {
  return engineTakes(engine, field) ? null : <Badge title={t("This engine has no way to take it from Anvil; the preview says where to set it")}>{t("not applied")}</Badge>;
}

function NumberField({ label, field, profile, onChange, placeholder = t("engine default"), min = 0 }: {
  label: string;
  field: "fit_target" | "batch" | "ubatch" | "threads" | "threads_batch" | "main_gpu" | "draft_max" | "draft_min" | "moe_cache_mib" | "cache_ram_mib";
  profile: Profile;
  onChange: (field: string, value: unknown) => void;
  placeholder?: string;
  min?: number;
}) {
  const v = profile[field];
  return (
    <label>
      <span>{label} <NotApplied engine={profile.engine} field={field} /></span>
      <input type="number" min={min} value={v ?? ""} placeholder={placeholder} onChange={(ev) => onChange(field, num(ev.target.value, min))} />
    </label>
  );
}

function TextField({ label, field, profile, onChange, placeholder, hint }: {
  label: string;
  field: "tensor_split" | "mmproj" | "draft_model" | "spec_type";
  profile: Profile;
  onChange: (field: string, value: unknown) => void;
  placeholder: string;
  hint?: string;
}) {
  return (
    <Field label={label} help={<NotApplied engine={profile.engine} field={field} />} hint={hint}>
      <input type="text" value={profile[field] ?? ""} placeholder={placeholder} onChange={(ev) => onChange(field, ev.target.value.trim() === "" ? null : ev.target.value)} />
    </Field>
  );
}

function Group({ title, fields, profile, isExpert, children }: { title: string; fields: TypedField[]; profile: Profile; isExpert: boolean; children: ReactNode }) {
  const set = fields.filter((f) => {
    const v = profile[f];
    return v != null && v !== false && v !== "";
  }).length;
  // Open for experts or when a field has a value; after that the user's own toggle wins, so
  // clearing the last value does not snap the group shut under the cursor.
  const [open, setOpen] = useState(isExpert || set > 0);
  const hasValue = set > 0;
  useEffect(() => {
    if (hasValue || isExpert) setOpen(true);
  }, [hasValue, isExpert]);
  return (
    <details className="typed-group" open={open} onToggle={(ev) => setOpen((ev.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        {title}
        {set > 0 && <> <Badge tone="accent">{t("{set} set", { set })}</Badge></>}
      </summary>
      <div className="form-3">{children}</div>
    </details>
  );
}

/** The four groups of typed fields. `onChange(field, value)` sets one field (null clears it). */
export function PerformanceFields({ profile, onChange, isExpert }: { profile: Profile; onChange: (field: string, value: unknown) => void; isExpert: boolean }) {
  const moe = profile.cpu_moe;
  return (
    <div className="stack" style={{ gap: 10 }}>
      <Group title={t("Memory")} fields={["cpu_moe", "mlock", "no_mmap", "fit_target", "mmproj", "moe_cache_mib", "cache_ram_mib"]} profile={profile} isExpert={isExpert}>
        <label>
          <span>{t("MoE experts on CPU")}{" "}<NotApplied engine={profile.engine} field="cpu_moe" /></span>
          <select
            value={moe == null ? "off" : moe === "all" ? "all" : "layers"}
            onChange={(ev) => {
              const m = ev.target.value;
              onChange("cpu_moe", m === "off" ? null : m === "all" ? "all" : typeof moe === "number" ? moe : 10);
            }}
          >
            <option value="off">{t("Off")}</option>
            <option value="all">{t("All")}</option>
            <option value="layers">{t("Those of the first N layers")}</option>
          </select>
          {typeof moe === "number" ? (
            <input type="number" min={1} aria-label={t("MoE layers on CPU")} value={moe} onChange={(ev) => onChange("cpu_moe", num(ev.target.value, 1) ?? 1)} />
          ) : (
            <span className="field-hint">{t("Expert weights in RAM, so a big MoE model fits the GPU")}</span>
          )}
        </label>
        <NumberField label={t("Fit target (MiB free per GPU)")} field="fit_target" profile={profile} onChange={onChange} placeholder={t("llama.cpp default")} />
        <NumberField label={t("MoE expert cache (MiB of GPU)")} field="moe_cache_mib" profile={profile} onChange={onChange} placeholder={t("off")} />
        <NumberField label={t("Prompt cache RAM (MiB)")} field="cache_ram_mib" profile={profile} onChange={onChange} placeholder={t("llama.cpp default (8192)")} />
        <TextField label={t("Vision projector")} field="mmproj" profile={profile} onChange={onChange} placeholder={t("Auto")} hint={t("Auto uses a matching mmproj file beside the model; off turns vision off")} />
        <div className="field">
          <Toggle label={<>{t("Lock the model in RAM")}{" "}<NotApplied engine={profile.engine} field="mlock" /></>} checked={!!profile.mlock} onChange={(ev) => onChange("mlock", ev.target.checked)} />
        </div>
        <div className="field">
          <Toggle label={<>{t("Read the model into memory (no mmap)")}{" "}<NotApplied engine={profile.engine} field="no_mmap" /></>} checked={!!profile.no_mmap} onChange={(ev) => onChange("no_mmap", ev.target.checked)} />
        </div>
      </Group>
      <Group title={t("Speed")} fields={["batch", "ubatch", "threads", "threads_batch"]} profile={profile} isExpert={isExpert}>
        <NumberField label={t("Batch")} field="batch" profile={profile} onChange={onChange} min={1} />
        <NumberField label={t("Physical batch (ubatch)")} field="ubatch" profile={profile} onChange={onChange} min={1} />
        <NumberField label={t("Threads")} field="threads" profile={profile} onChange={onChange} min={1} />
        <NumberField label={t("Batch threads")} field="threads_batch" profile={profile} onChange={onChange} min={1} />
      </Group>
      <Group title={t("Multi-GPU")} fields={["tensor_split", "main_gpu"]} profile={profile} isExpert={isExpert}>
        <TextField label={t("Tensor split")} field="tensor_split" profile={profile} onChange={onChange} placeholder="3,1" hint={t("Share of the model per GPU")} />
        <NumberField label={t("Main GPU")} field="main_gpu" profile={profile} onChange={onChange} placeholder="0" />
      </Group>
      <Group title={t("Speculative")} fields={["draft_model", "draft_max", "draft_min", "spec_type"]} profile={profile} isExpert={isExpert}>
        <TextField label={t("Speculative type")} field="spec_type" profile={profile} onChange={onChange} placeholder={t("from the draft model")} hint={t("ngram-mod needs no draft model; draft-mtp uses the model's own MTP head")} />
        <TextField label={t("Draft model")} field="draft_model" profile={profile} onChange={onChange} placeholder={t("a small GGUF of the same family")} />
        <NumberField label={t("Draft max")} field="draft_max" profile={profile} onChange={onChange} min={1} />
        <NumberField label={t("Draft min")} field="draft_min" profile={profile} onChange={onChange} />
      </Group>
    </div>
  );
}

/** The typed fields of `p` that are set, for saving (unset ones are left out of the file). */
export function typedValues(p: Profile): Partial<Profile> {
  const out: Partial<Profile> = {};
  const keys = ["cpu_moe", "experts", "batch", "ubatch", "threads", "threads_batch", "fit_target", "tensor_split", "main_gpu", "mmproj", "draft_model", "draft_max", "draft_min", "spec_type", "moe_cache_mib", "cache_ram_mib", "kv_cache_v", "top_k", "top_p", "min_p", "repeat_penalty"] as const;
  for (const k of keys) {
    const v = p[k];
    if (v != null && v !== "") (out as Record<string, unknown>)[k] = v;
  }
  if (p.mlock) out.mlock = true;
  if (p.no_mmap) out.no_mmap = true;
  return out;
}

import { msg, t } from "../../lib/i18n";
import { useState } from "react";
import type { HubCriterion, HubRequirements, HubScreen, HubView } from "../../lib/api";
import { Button, Select } from "../ui";
import "./discover.css";

const KEY = "anvil.discover.requirements.v1";
const GIB = 1024 ** 3;
const CONTEXT = [8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576];
const SIZE = [2, 4, 6, 8, 12, 16, 20, 24, 32, 48, 64, 96, 128, 192, 256, 512];
const OPTIONS = {
  runtime: { ollama: msg("Ollama tag"), lmstudio: msg("LM Studio ID"), mlx: msg("MLX build listed") },
  thinking: { off: msg("Off by default"), hybrid: msg("Switchable"), always: msg("Always on"), effort: msg("Effort levels"), none: msg("No thinking mode") },
  input: { image: msg("Images with a projector"), audio: msg("Audio listed") },
  gpu: { headroom: msg("Likely fits GPU"), gpu: msg("Allow tight GPU fit") },
  library: { complete: msg("Complete set"), partial: msg("Missing parts"), conflict: msg("Check matching files"), missing: msg("None found") },
};
const labels: Record<HubCriterion, string> = {
  runtime: msg("Engine listing"), thinking: msg("Thinking mode"), input: msg("Input support"), min_context: msg("Minimum context"),
  scored: msg("Comparable index score"), max_bytes: msg("Maximum GGUF size"), quant: msg("Quantization"), gpu: msg("GPU fit"),
  library: msg("Local files"), single: msg("Single file"), fits_only: msg("Fits my PC"),
};
const selected = (rules: HubRequirements) => (Object.keys(labels) as HubCriterion[]).filter(k => k !== "fits_only" && !!rules[k]);

/** Retain only declared, bounded choices. The user's search box and local file
 * paths have no representation in the stored requirements. */
function readSaved(): HubRequirements | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as HubRequirements | null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    for (const [name, value] of Object.entries(raw)) {
      if (name === "min_context" && CONTEXT.includes(value)) continue;
      if (name === "max_bytes" && typeof value === "number" && SIZE.includes(value / GIB)) continue;
      if (["scored", "recommended", "single"].includes(name) && typeof value === "boolean") continue;
      if (name === "quant" && typeof value === "string" && /^[A-Za-z0-9_.-]{1,60}$/.test(value)) continue;
      if (Object.prototype.hasOwnProperty.call(OPTIONS, name) && typeof value === "string" && Object.prototype.hasOwnProperty.call(OPTIONS[name as keyof typeof OPTIONS], value)) continue;
      return null;
    }
    return selected(raw).length ? raw : null;
  } catch { return null; }
}

function describe(rules: HubRequirements) {
  return selected(rules).map(k => {
    if (k === "fits_only") return t(labels[k]);
    if (k === "min_context") return rules.recommended ? t("{min_context}K suggested context", { min_context: rules.min_context! / 1024 }) : t("{min_context}K advertised context", { min_context: rules.min_context! / 1024 });
    if (k === "max_bytes") return t("Up to {GIB} GiB", { GIB: rules.max_bytes! / GIB });
    if (k === "quant") return rules.quant;
    if (k === "single" || k === "scored") return t(labels[k]);
    const options: Record<string, string> = OPTIONS[k];
    return t(options[rules[k]!]);
  }).join(" · ");
}

interface Props {
  rules: HubRequirements;
  update: (value: HubRequirements) => void;
  view: HubView | null;
  pending: boolean;
  allSizes: () => void;
}

export function Requirements({ rules, update, view, pending, allSizes }: Props) {
  const [saved, setSaved] = useState(readSaved);
  const [message, setMessage] = useState("");
  function store(value: HubRequirements | null) {
    try {
      if (value) localStorage.setItem(KEY, JSON.stringify(value));
      else localStorage.removeItem(KEY);
      setSaved(value);
      setMessage(value ? t("Requirements saved on this device.") : t("Saved requirements removed."));
    } catch { setMessage(t("Local storage is unavailable. The saved choice did not change.")); }
  }
  function set(key: HubCriterion | "recommended", value: string | number | boolean | undefined) {
    if (key === "fits_only") return allSizes();
    const next = { ...rules, [key]: value || undefined };
    if (!next.min_context) delete next.recommended;
    update(next);
    setMessage("");
  }
  function dropdown(name: keyof typeof OPTIONS) {
    return <Select label={t(labels[name])} value={rules[name] || ""} onChange={e => set(name, e.target.value)}>
      <option value="">{t("Any")}</option>
      {Object.entries(OPTIONS[name]).map(([key, title]) => <option key={key} value={key}>{t(title)}</option>)}
    </Select>;
  }
  const summary: HubScreen | undefined = view?.screen;
  const choices = summary?.labels ?? [...new Set(view?.entries.flatMap(e => e.quants.map(q => q.label)))];
  const current = selected(rules);
  const extra = (Object.entries(summary?.relax ?? {}) as [HubCriterion, number][]).sort((a,b) => b[1] - a[1]);
  return <>
    <details className="hub-options hub-screen">
      <summary>{t("Model and file requirements")}{current.length > 0 ? ` (${current.length})` : ""}</summary>
      <div className="card stack">
        <fieldset>
          <legend>{t("Model requirements")}</legend>
          <div className="hub-criteria">
            {dropdown("runtime")}{dropdown("input")}{dropdown("thinking")}
            <Select label={t(labels.min_context)} value={rules.min_context ?? ""} onChange={e => set("min_context", Number(e.target.value))}>
              <option value="">{t("Any")}</option>
              {CONTEXT.map(n => <option key={n} value={n}>{t("{n}K tokens", { n: n / 1024 })}</option>)}
            </Select>
          </div>
          <div className="row">
            <label className="check"><input type="checkbox" checked={!!rules.recommended} disabled={!rules.min_context}
              onChange={e => set("recommended", e.target.checked)} />{t("Use suggested starting context")}</label>
            <label className="check"><input type="checkbox" checked={!!rules.scored} onChange={e => set("scored", e.target.checked)} />{t(labels.scored)}</label>
          </div>
          <p className="small muted">{t("Context normally uses the advertised maximum. Catalog support and index scores describe the listed model. Each engine and quant can behave differently.")}</p>
        </fieldset>
        <fieldset>
          <legend>{t("GGUF requirements")}</legend>
          <div className="hub-criteria">
            {dropdown("gpu")}{dropdown("library")}
            <Select label={t(labels.quant)} value={rules.quant ?? ""} onChange={e => set("quant", e.target.value)}>
              <option value="">{t("Any")}</option>
              {rules.quant && !choices.includes(rules.quant) && <option value={rules.quant}>{t("{quant} (unlisted)", { quant: rules.quant })}</option>}
              {choices.map(label => <option key={label}>{label}</option>)}
            </Select>
            <Select label={t(labels.max_bytes)} value={rules.max_bytes ?? ""} onChange={e => set("max_bytes", Number(e.target.value))}>
              <option value="">{t("Any")}</option>
              {SIZE.map(n => <option key={n} value={n * GIB}>{n} GiB</option>)}
            </Select>
          </div>
          <label className="check"><input type="checkbox" checked={!!rules.single} onChange={e => set("single", e.target.checked)} />{t("Single required file")}</label>
          <p className="small muted">{t("One variant must meet all file requirements. Counts include lookup tables and exclude optional vision files. The local check compares filenames, sizes and folders. It cannot verify file contents.")}</p>
        </fieldset>
        <div className="row">
          <Button size="sm" disabled={!current.length} onClick={() => store(rules)}>{saved ? t("Replace saved requirements") : t("Save requirements locally")}</Button>
          {saved && <>
            <Button size="sm" onClick={() => { update(saved); setMessage(t("Saved requirements applied.")); }}>{t("Apply saved")}</Button>
            <Button size="sm" variant="ghost" onClick={() => store(null)}>{t("Forget saved")}</Button>
          </>}
        </div>
        <p className="small muted" role="status">{message} {saved ? t("Saved choices · {saved}", { saved: describe(saved) }) : t("Only these requirements are saved. Search text stays out of storage.")}</p>
      </div>
    </details>
    {current.length > 0 && <div className="hub-applied">
      <div className="row">
        <strong className="small">{describe(rules)}</strong>
        <Button size="sm" variant="ghost" onClick={() => { update({}); setMessage(""); }}>{t("Clear requirements")}</Button>
      </div>
      {!pending && summary && view && <p className="small muted">
        {t("{entries} of {models_before} models · {quants} of {variants_before} variants after requirements.", { entries: view.entries.length, models_before: summary.models_before, quants: view.entries.reduce((n,e) => n + e.quants.length, 0), variants_before: summary.variants_before })}
      </p>}
      {!pending && extra.length > 0 && <div className="row">
        <span className="small">{t("Remove one requirement")}</span>
        {extra.map(([key, n]) => <Button key={key} size="sm" onClick={() => set(key, undefined)}>{t(labels[key])} (+{n === 1 ? t("1 model") : t("{n} models", { n })})</Button>)}
      </div>}
    </div>}
  </>;
}

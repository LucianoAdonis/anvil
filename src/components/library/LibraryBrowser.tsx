import ModelIcon from "../ModelIcon";
import { t } from "../../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { modelBytes, runnableFile, type Disk, type LibraryFile } from "../../lib/api";
import { bytes, GIB, quantOf } from "../../lib/format";
import { Badge, Button, Chip, Icon } from "../ui";
import { diskLabel, moveTargets } from "./MoveModel";
import { diskFor, fitLabel, FIT_BADGE, type Budget } from "./downloadCheck";
import CompareModels from "./CompareModels";
import "./library.css";

interface Props {
  models: LibraryFile[];
  disks: Disk[];
  budget: Budget | null;
  selectedPath: string | null;
  onSelect: (path: string) => void;
}

const initial = { query: "", quant: "", status: "", limit: "", fit: "", sort: "" };
const MAX_MODELS = 4;

/** Search the scan, including linked paths. Read GGUF headers only on explicit selection or comparison. */
export default function LibraryBrowser({ models, disks, budget, selectedPath, onSelect }: Props) {
  const [filters, setFilters] = useState(initial);
  const [expanded, setExpanded] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [paths, setPaths] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const chosen = useMemo(() => paths.flatMap((path) => models.filter((m) => m.path === path && runnableFile(m))), [models, paths]);
  useEffect(() => {
    if (chosen.length !== paths.length) {
      setComparing(false);
      setPaths(chosen.map((m) => m.path));
    }
  }, [chosen, paths.length]);
  const remove = (path: string) => setPaths(paths.filter((p) => p !== path));

  const change = (key: keyof typeof initial, value: string) => setFilters({ ...filters, [key]: value });
  const terms = filters.query.toLowerCase().replace(/\\/g, "/").split(/\s+/).filter(Boolean);
  const quants = [...new Set(models.map((m) => quantOf(m.file_name) ?? t("Unknown")))].sort();
  const shown = models.filter((m) => {
    if (filters.quant && filters.quant !== (quantOf(m.file_name) ?? "Unknown")) return false;
    if (filters.limit && Number(filters.limit) >= 0 && modelBytes(m) > Number(filters.limit) * GIB) return false;
    if (filters.status === "incomplete" && runnableFile(m)) return false;
    if (filters.status === "complete" && !runnableFile(m)) return false;
    if (filters.status === "linked" && !m.also_at?.length) return false;
    if (filters.fit && budget && (!runnableFile(m) || !modelBytes(m) || fitLabel(modelBytes(m), budget.vramBytes, budget.ramBytes) !== filters.fit)) return false;
    if (!terms.length) return true;
    const matches = [m.file_name, m.repo, m.path, ...(m.also_at ?? [])].join(" ").toLowerCase().replace(/\\/g, "/");
    return terms.every((term) => matches.includes(term));
  });
  if (filters.sort === "name") shown.sort((a, b) => a.file_name.localeCompare(b.file_name, undefined, { numeric: true }));
  if (filters.sort === "largest") shown.sort((a, b) => modelBytes(b) - modelBytes(a));
  if (filters.sort === "smallest") shown.sort((a, b) => modelBytes(a) - modelBytes(b));
  const showDisks = moveTargets(disks).length > 1;
  const active = Object.values(filters).some(Boolean);

  return (
    <div className="local-gguf">
      <div className="row">
        <div className="search">
          <Icon name="search" size={16} />
          <input type="search" aria-label={t("Search local GGUFs")} placeholder={t("Model, repo or folder")} value={filters.query} onChange={(e) => change("query", e.target.value)} />
        </div>
        <Button size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t("Filters")}</Button>
        {models.length > 1 && (
          <Button size="sm" aria-pressed={choosing} onClick={() => { setChoosing(!choosing); setPaths([]); }}>{choosing ? t("Done") : t("Compare")}</Button>
        )}
      </div>

      {expanded && (
        <div className="local-gguf-filters">
          <label>{t("Sort GGUFs")}
            <select value={filters.sort} onChange={(e) => change("sort", e.target.value)}>
              <option value="">{t("Folder")}</option>
              <option value="name">{t("Name")}</option>
              <option value="largest">{t("Largest first")}</option>
              <option value="smallest">{t("Smallest first")}</option>
            </select>
          </label>
          <label>{t("Quantization")}
            <select value={filters.quant} onChange={(e) => change("quant", e.target.value)}>
              <option value="">{t("All quants")}</option>
              {quants.map((q) => <option key={q}>{q}</option>)}
            </select>
          </label>
          <label>{t("File status")}
            <select value={filters.status} onChange={(e) => change("status", e.target.value)}>
              <option value="">{t("All files")}</option>
              <option value="complete">{t("All parts present")}</option>
              <option value="incomplete">{t("Missing parts")}</option>
              <option value="linked">{t("Linked files")}</option>
            </select>
          </label>
          <label>{t("Max size (GiB)")}
            <input type="number" min="0" step="any" placeholder={t("Any")} value={filters.limit} onChange={(e) => change("limit", e.target.value)} />
          </label>
          <label>{t("Estimated fit")}
            <select value={filters.fit} disabled={!budget} onChange={(e) => change("fit", e.target.value)}>
              <option value="">{budget ? t("Any fit") : t("No memory data")}</option>
              {Object.entries(FIT_BADGE).map(([key, label]) => <option key={key} value={key}>{t(label.text)}</option>)}
            </select>
          </label>
        </div>
      )}
      {filters.fit && budget && (
        <p className="small muted">{budget.unified ? t("By complete weight size against {vramBytes} shared GPU memory and {ramBytes} remaining RAM. Open a model to include context and cache.", { vramBytes: bytes(budget.vramBytes), ramBytes: bytes(budget.ramBytes) }) : t("By complete weight size against {vramBytes} GPU memory and {ramBytes} RAM. Open a model to include context and cache.", { vramBytes: bytes(budget.vramBytes), ramBytes: bytes(budget.ramBytes) })}</p>
      )}
      {active && (
        <div className="row small muted">
          <span role="status">{shown.length ? t("{shown} of {models} models · {f}", { shown: shown.length, models: models.length, f: bytes(shown.reduce((sum, f) => sum + modelBytes(f), 0)) }) : t("No matching GGUFs")}</span>
          <Button variant="ghost" size="sm" onClick={() => setFilters(initial)}>{t("Clear filters")}</Button>
        </div>
      )}
      {choosing && (
        <div className="local-gguf-choices">
          <div className="row">
            <span className="small muted">{t("Pick 2 to {MAX_MODELS} complete models.", { MAX_MODELS })}</span>
            <Button size="sm" variant="primary" disabled={chosen.length < 2} onClick={() => setComparing(true)}>{t("Compare {chosen} models", { chosen: chosen.length })}</Button>
          </div>
          {chosen.map((m) => (
            <div key={m.path} className="row small">
              <span className="truncate" title={m.path}>{m.file_name}</span>
              <Button size="sm" variant="ghost" icon="x" aria-label={t("Remove {file_name} from comparison", { file_name: m.file_name })} onClick={() => remove(m.path)} />
            </div>
          ))}
        </div>
      )}
      <div className="model-list">
        {shown.map((f) => {
          const quant = quantOf(f.file_name);
          const disk = showDisks ? diskFor(disks, f.path) : null;
          const checked = paths.includes(f.path);
          return (
            <div key={f.path} className="local-gguf-item">
              {choosing && runnableFile(f) && (
                <input type="checkbox" aria-label={t("Compare {file_name}", { file_name: f.file_name })} title={f.path} checked={checked}
                  disabled={!checked && chosen.length >= MAX_MODELS}
                  onChange={() => checked ? remove(f.path) : setPaths([...chosen.map((m) => m.path), f.path])} />
              )}
              <button type="button" className="model-row" title={f.path} aria-pressed={selectedPath === f.path} onClick={() => onSelect(f.path)}>
                <span className="info">
                  <ModelIcon name={f.file_name} repo={f.repo} />
                  <span className="model-info-text">
                    <span className="name">{f.file_name}</span>
                    <span className="repo">{f.repo ?? f.root}</span>
                  </span>
                </span>
                {quant && <Chip accent>{quant}</Chip>}
                {disk && <Chip title={t("On {disk}", { disk: disk.mount })}>{diskLabel(disk)}</Chip>}
                {!runnableFile(f) && <Badge tone="bad">{t("Incomplete: {shards} of {shards_expected} parts", { shards: f.shards ?? 1, shards_expected: f.shards_expected! })}</Badge>}
                <span className="size" title={f.shards && f.shards > 1 ? t("{shards} parts", { shards: f.shards }) : undefined}>{bytes(modelBytes(f))}</span>
              </button>
            </div>
          );
        })}
      </div>
      {comparing && chosen.length === paths.length && chosen.length >= 2 && <CompareModels key={JSON.stringify(chosen.map((m) => m.path))} models={chosen} onClose={() => setComparing(false)} />}
    </div>
  );
}

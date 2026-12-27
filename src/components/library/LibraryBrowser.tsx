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
  const quants = [...new Set(models.map((m) => quantOf(m.file_name) ?? "Unknown"))].sort();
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
          <input type="search" aria-label="Search local GGUFs" placeholder="Model, repo or folder" value={filters.query} onChange={(e) => change("query", e.target.value)} />
        </div>
        <Button size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>Filters</Button>
        {models.length > 1 && (
          <Button size="sm" aria-pressed={choosing} onClick={() => { setChoosing(!choosing); setPaths([]); }}>{choosing ? "Done" : "Compare"}</Button>
        )}
      </div>

      {expanded && (
        <div className="local-gguf-filters">
          <label>Sort GGUFs
            <select value={filters.sort} onChange={(e) => change("sort", e.target.value)}>
              <option value="">Folder</option>
              <option value="name">Name</option>
              <option value="largest">Largest first</option>
              <option value="smallest">Smallest first</option>
            </select>
          </label>
          <label>Quantization
            <select value={filters.quant} onChange={(e) => change("quant", e.target.value)}>
              <option value="">All quants</option>
              {quants.map((q) => <option key={q}>{q}</option>)}
            </select>
          </label>
          <label>File status
            <select value={filters.status} onChange={(e) => change("status", e.target.value)}>
              <option value="">All files</option>
              <option value="complete">All parts present</option>
              <option value="incomplete">Missing parts</option>
              <option value="linked">Linked files</option>
            </select>
          </label>
          <label>Max size (GiB)
            <input type="number" min="0" step="any" placeholder="Any" value={filters.limit} onChange={(e) => change("limit", e.target.value)} />
          </label>
          <label>Estimated fit
            <select value={filters.fit} disabled={!budget} onChange={(e) => change("fit", e.target.value)}>
              <option value="">{budget ? "Any fit" : "No memory data"}</option>
              {Object.entries(FIT_BADGE).map(([key, label]) => <option key={key} value={key}>{label.text}</option>)}
            </select>
          </label>
        </div>
      )}
      {filters.fit && budget && (
        <p className="small muted">By complete weight size against {bytes(budget.vramBytes)} {budget.unified ? "shared GPU memory" : "GPU memory"} and {bytes(budget.ramBytes)} {budget.unified ? "remaining " : ""}RAM. Open a model to include context and cache.</p>
      )}
      {active && (
        <div className="row small muted">
          <span role="status">{shown.length ? `${shown.length} of ${models.length} models · ${bytes(shown.reduce((sum, f) => sum + modelBytes(f), 0))}` : "No matching GGUFs"}</span>
          <Button variant="ghost" size="sm" onClick={() => setFilters(initial)}>Clear filters</Button>
        </div>
      )}
      {choosing && (
        <div className="local-gguf-choices">
          <div className="row">
            <span className="small muted">Pick 2 to {MAX_MODELS} complete models.</span>
            <Button size="sm" variant="primary" disabled={chosen.length < 2} onClick={() => setComparing(true)}>Compare {chosen.length} models</Button>
          </div>
          {chosen.map((m) => (
            <div key={m.path} className="row small">
              <span className="truncate" title={m.path}>{m.file_name}</span>
              <Button size="sm" variant="ghost" icon="x" aria-label={`Remove ${m.file_name} from comparison`} onClick={() => remove(m.path)} />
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
                <input type="checkbox" aria-label={`Compare ${f.file_name}`} title={f.path} checked={checked}
                  disabled={!checked && chosen.length >= MAX_MODELS}
                  onChange={() => checked ? remove(f.path) : setPaths([...chosen.map((m) => m.path), f.path])} />
              )}
              <button type="button" className="model-row" title={f.path} aria-pressed={selectedPath === f.path} onClick={() => onSelect(f.path)}>
                <span className="info">
                  <span className="name">{f.file_name}</span>
                  <span className="repo">{f.repo ?? f.root}</span>
                </span>
                {quant && <Chip accent>{quant}</Chip>}
                {disk && <Chip title={`On ${disk.mount}`}>{diskLabel(disk)}</Chip>}
                {!runnableFile(f) && <Badge tone="bad">Incomplete: {f.shards ?? 1} of {f.shards_expected} parts</Badge>}
                <span className="size" title={f.shards && f.shards > 1 ? `${f.shards} parts` : undefined}>{bytes(modelBytes(f))}</span>
              </button>
            </div>
          );
        })}
      </div>
      {comparing && chosen.length === paths.length && chosen.length >= 2 && <CompareModels key={JSON.stringify(chosen.map((m) => m.path))} models={chosen} onClose={() => setComparing(false)} />}
    </div>
  );
}

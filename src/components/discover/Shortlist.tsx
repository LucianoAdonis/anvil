import { msg, t } from "../../lib/i18n";
import { fromData } from "../../lib/fromData";
import { useState } from "react";
import { api, type HubEntry, type HubQuantFit, type HubScore, type HubView } from "../../lib/api";
import { bytes } from "../../lib/format";
import { FIT_BADGE, hubMemoryBytes } from "../library/downloadCheck";
import { Button, Card, Modal, Notice, TableWrap, TextArea } from "../ui";
import { catalogDate, repoHref, scoreIssue, validScore } from "./hubEvidence";

export interface Choice {
  entry: HubEntry;
  q: HubQuantFit;
  version: string;
  date: string;
  vision: boolean;
  score: HubScore | null;
  issue: string | null;
}

export function choice(view: HubView, entry: HubEntry, q: HubQuantFit, vision: boolean): Choice {
  const score = entry.model.scores.aa_intelligence;
  return { entry, q, version: view.version, date: view.updated, vision: vision && !!entry.model.gguf.mmproj,
    score: validScore(score, view), issue: scoreIssue(score, view) };
}
export const choiceKey = (entry: HubEntry, q: HubQuantFit) => JSON.stringify([entry.model.id, q.label]);
const name = (p: Choice) => `${p.entry.model.name} ${p.q.label}`;
export const LIMIT = 4;

/** The rows of the comparison, in order. */
const ROWS = [
  msg("Model publisher"), msg("Family"), msg("License"), msg("Release"),
  msg("Total parameters"), msg("Active per token"), msg("Catalog inputs"), msg("Listed strengths"),
  msg("Advertised context"), msg("Suggested context"), msg("Thinking mode"), msg("Catalog thinking default"),
  msg("Temperature"), msg("Top p"), msg("Top k"), msg("Selected GGUF"),
  msg("Required files"), msg("GGUF size"), msg("Vision projector"), msg("Full package on disk"),
  msg("Disk-only lookup"), msg("Estimated weight memory"), msg("Estimated fit"), msg("Intelligence index"),
  msg("Scored variant"), msg("Index version"), msg("Score date"), msg("Ollama tag"),
  msg("LM Studio ID"), msg("MLX builds"), msg("Catalog date"),
] as const;

function comparison(p: Choice) {
  const m = p.entry.model;
  const q = p.q;
  const gguf = m.gguf.quants.find(v => v.label === q.label);
  const vision = p.vision ? m.gguf.mmproj?.bytes ?? 0 : 0;
  const s = m.settings;
  const context = (n: number) => n ? n.toLocaleString() : t("Unknown");
  return {
    "Model publisher": m.publisher, "Family": m.family, "License": m.license, "Release": m.released ?? t("Unknown"),
    "Total parameters": m.params_b != null ? m.params_b + "B" : t("Unknown"),
    "Active per token": m.active_params_b != null ? m.active_params_b + "B" : t("Not specified"),
    "Catalog inputs": m.modalities.map(fromData).join(", "), "Listed strengths": m.strengths.map(fromData).join(", "),
    "Advertised context": context(m.context), "Suggested context": context(s.context),
    "Thinking mode": fromData(s.thinking), "Catalog thinking default": t(s.thinking_default),
    "Temperature": s.temperature ?? t("Default"), "Top p": s.top_p ?? t("Default"), "Top k": s.top_k ?? t("Default"),
    "Selected GGUF": q.label, "Required files": gguf?.files.length ?? t("Unknown"),
    "GGUF size": bytes(q.bytes), "Vision projector": vision ? bytes(vision) : m.gguf.mmproj ? t("Omitted") : t("Not listed"),
    "Full package on disk": bytes(q.bytes + vision), "Disk-only lookup": bytes(gguf?.lookup_bytes ?? 0),
    "Estimated weight memory": bytes(hubMemoryBytes(p.entry, q)), "Estimated fit": t(FIT_BADGE[q.fit].text),
    "Intelligence index": p.score ? t("{score} points", { score: p.score.value.toFixed(1) }) : p.issue,
    "Scored variant": p.score?.variant ?? t("Unavailable"), "Index version": p.score?.index_version ?? t("Unavailable"),
    "Score date": p.score?.as_of ?? t("Unavailable"), "Ollama tag": m.ollama || t("Not listed"),
    "LM Studio ID": m.lmstudio || t("Not listed"), "MLX builds": m.mlx?.map(b => b.label).join(", ") || t("Not listed"),
    "Catalog date": p.date,
  };
}

/** Deliberate allowlist. Machine-specific fit, local files, notes, queries and
 * links from arbitrary catalog fields never enter the portable file list. */
export function publicManifest(picks: Choice[]) {
  const packages = picks.map(p => {
    const { gguf, settings } = p.entry.model;
    const pack = gguf.quants.find(q => q.label === p.q.label);
    if (!repoHref(gguf.repo) || !pack || !/^[\w.-]{1,60}$/.test(pack.label) || !catalogDate(p.date)) return null;
    const files = [...pack.files, ...(p.vision && gguf.mmproj ? [gguf.mmproj] : [])];
    if (!files.length || files.some(f => !f.path.toLowerCase().endsWith(".gguf") || !Number.isSafeInteger(f.bytes) ||
        f.bytes <= 0 || f.path.split("/").some(part => !/^[\w.+-]+$/.test(part) || part === "." || part === ".."))) return null;
    const score = p.score;
    return {
      repo: gguf.repo, quant: pack.label, catalog_date: p.date, include_projector: p.vision,
      files: files.map(({ path, bytes }) => ({ path, bytes })),
      suggested_context: Number.isSafeInteger(settings.context) ? settings.context : null,
      suggested_thinking: ["off", "on"].includes(settings.thinking_default) ? settings.thinking_default : null,
      model_index: score && /^[\w.-]{1,32}$/.test(score.index_version)
        ? { points: score.value, version: score.index_version, as_of: score.as_of, source: score.source_url } : null,
    };
  });
  return packages.includes(null) ? null : JSON.stringify({ schema: 1, packages }, null, 2);
}

function Manifest({ picks, close }: { picks: Choice[]; close: () => void }) {
  const text = publicManifest(picks);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function write(save: boolean) {
    if (!text || busy) return;
    setBusy(true);
    try {
      if (save) {
        const location = await api.exportSave("anvil-gguf-shortlist.json", new Blob([text], { type: "application/json" }));
        setStatus(t("Saved to {location}", { location }));
      } else {
        await navigator.clipboard.writeText(text);
        setStatus(t("Copied the file list."));
      }
    } catch { setStatus(t("Could not write the file list. Select and copy the preview manually.")); }
    finally { setBusy(false); }
  }
  return <Modal title={t("Review file list")} width={680} onClose={close} footer={<>
    <Button onClick={close}>{t("Close")}</Button>
    <Button icon="copy" disabled={busy || !text} onClick={() => void write(false)}>{t("Copy JSON")}</Button>
    <Button disabled={busy || !text} onClick={() => void write(true)}>{t("Save JSON")}</Button>
  </>}>
    {text ? <div className="stack">
      <p>{t("Includes selected repository names, listed files, sizes and catalog settings. Index scores refer to the source models. Review the list before sharing.")}</p>
      <p className="small muted">{t("Local installation state, paths, hardware and search text are omitted. This list does not pin repository revisions or verify checksums.")}</p>
      <TextArea label={t("Shortlist file list")} className="mono" value={text} readOnly rows={12} spellCheck={false} />
      {status && <span role="status">{status}</span>}
    </div> : <Notice tone="error">{t("A selected package has missing or invalid information. Check the catalog and select it again.")}</Notice>}
  </Modal>;
}

/** Snapshot comparisons are read-only. They can span filters. Launch and
 * enqueue are intentionally available only on a current listing. */
export function Shortlist({ picks, remove, clear, view }: {
  picks: Choice[];
  remove: (pick: Choice) => void;
  clear: () => void;
  view: HubView | null;
}) {
  const [diff, setDiff] = useState(false);
  const [exporting, setExporting] = useState(false);
  const columns = picks.map(comparison);
  const mixed = new Set(picks.flatMap(p => p.score ? [p.score.index_version] : [])).size > 1;
  const rows = ROWS
    .filter(k => !mixed || k !== "Intelligence index")
    .filter(k => !diff || columns.length === 1 || columns.some(c => c[k] !== columns[0][k]));
  const old = !!view && picks.some(p => p.version !== view.version || p.date !== view.updated);
  return <Card as="section" className="hub-picks stack" aria-label={t("Shortlisted model variants")}>
    <div className="row">
      <h2>{t("Shortlist · {picks} of {LIMIT}", { picks: picks.length, LIMIT })}</h2>
      <span className="spacer" />
      <Button size="sm" onClick={() => setExporting(true)}>{t("Review file list")}</Button>
      <Button size="sm" variant="ghost" onClick={clear}>{t("Clear shortlist")}</Button>
    </div>
    <div className="row">
      {picks.map(p => <Button key={choiceKey(p.entry, p.q)} size="sm" icon="x" aria-label={t("Remove {p}", { p: name(p) })}
        onClick={() => remove(p)}>{name(p)}</Button>)}
    </div>
    <div className="small muted">{t("Snapshots keep the vision choice made when selected. Remove and reselect to update. Leaving Discover clears them.")}</div>
    {old && <Notice tone="warn">{t("Catalog changed since selection. Recheck the current cards before relying on these snapshots.")}</Notice>}
    <details className="hub-options" open={picks.length >= 2}>
      <summary>{t("Compare shortlisted variants")}</summary>
      <div className="stack">
        <label className="check"><input type="checkbox" checked={diff} disabled={columns.length < 2}
          onChange={e => setDiff(e.target.checked)} />{t("Show differences only")}</label>
        <p className="small muted">{t("Estimates exclude context, engine overhead and vision memory. Index points apply to the scored model variant. Local quantization, prompts and reasoning settings can change quality.")}</p>
        {mixed && <Notice tone="warn">{t("The selected models use different index versions. Point comparisons are hidden.")}</Notice>}
        <TableWrap maxHeight={420}><table aria-label={t("Shortlisted model variants")}>
          <thead><tr><th>{t("Property")}</th>{picks.map(p => <th key={choiceKey(p.entry,p.q)} scope="col">{name(p)}</th>)}</tr></thead>
          <tbody>{rows.map(k => <tr key={k}><th scope="row">{t(k)}</th>{columns.map((c,i) => <td key={i}>{c[k]}</td>)}</tr>)}</tbody>
        </table></TableWrap>
        {!rows.length && <span className="small muted">{t("No differences among the displayed properties.")}</span>}
      </div>
    </details>
    {exporting && <Manifest picks={picks} close={() => setExporting(false)} />}
  </Card>;
}

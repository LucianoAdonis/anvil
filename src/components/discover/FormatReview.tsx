import { useState } from "react";
import type { HubEntry, HubQuantFit } from "../../lib/api";
import { bytes } from "../../lib/format";
import { FIT_BADGE, hubMemoryBytes } from "../library/downloadCheck";
import { Notice, Select, TableWrap } from "../ui";
import { catalogDate, repoHref } from "./hubEvidence";

function Repo({ repo }: { repo: string }) {
  const url = repoHref(repo);
  return url ? <a href={url} target="_blank" rel="noreferrer">{repo}</a> : <>Unlisted</>;
}

export function PackageContents({ entry, q, vision }: { entry: HubEntry; q: HubQuantFit; vision: boolean }) {
  const m = entry.model.gguf;
  const gguf = m.quants.find(g => g.label === q.label);
  if (!gguf) return <Notice>Package details unavailable.</Notice>;
  const projector = vision && m.mmproj;
  const rows = gguf.files.map((f,i) => ({
    ...f,
    role: gguf.lookup_bytes && i === gguf.files.length - 1 ? "Disk-only table" : "Weights",
    status: !q.inventory ? "Unknown" : q.inventory.present[i] ? "Size matches" : "No unique match",
  }));
  if (projector) rows.push({ ...projector, role: "Vision",
    status: q.inventory?.projector === "complete" ? "Size matches beside weights or at destination" :
      q.inventory?.projector === "conflict" ? "Conflicting file" :
      q.inventory?.projector === "missing" ? "Missing beside weights or at destination" : "Not checked" });
  return <div className="stack">
    <p>Full package · {bytes(q.bytes + (projector ? projector.bytes : 0))} across {rows.length} {rows.length === 1 ? "file" : "files"}.
      {" "}Estimated weight memory · {bytes(hubMemoryBytes(entry, q))}. Vision memory, cache and engine overhead are extra.</p>
    {q.inventory?.state === "conflict" && <Notice tone="warn">The scan found different sizes, duplicate names or parts in different folders. Review the files in Models before choosing a copy.</Notice>}
    <TableWrap maxHeight={280}><table aria-label={`Files for ${entry.model.name} ${q.label}`}>
      <thead><tr><th>Repository path</th><th>Contents</th><th>On disk</th><th>Local scan</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.path}>
        <td className="mono hub-file">{row.path}</td><td>{row.role}</td>
        <td title={row.bytes.toLocaleString() + " bytes"}>{bytes(row.bytes)}</td><td>{row.status}</td>
      </tr>)}</tbody>
    </table></TableWrap>
    <p className="small muted">Sizes are for all listed files, even those you may already have. The scan cannot verify file contents. Check the model card for required engine versions and license terms.</p>
  </div>;
}

/** Read-only catalog information. Links do not request metadata until opened. */
export function FormatReview({ entry, vision, mac }: { entry: HubEntry; vision: boolean; mac: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [label, setLabel] = useState("");
  const m = entry.model;
  const pick = entry.quants.find(q => q.label === label) ?? entry.quants[0];
  const activity = m.popularity;
  const source = [m.base_repo, m.gguf.repo].find(repo => repoHref(repo) === activity.source_url);
  return <details className="hub-options hub-more hub-formats" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>Formats and files for {m.name}</summary>
    {expanded && <div className="stack">
      <div className="row">
        <span>Model card · <Repo repo={m.base_repo} /></span>
        <span>GGUF repository · <Repo repo={m.gguf.repo} /></span>
        <span>License · {m.license}</span>
        {m.released && <span>Released {m.released}</span>}
      </div>
      {activity.hf_downloads_30d != null && catalogDate(activity.as_of) && source &&
        <p className="small muted">{activity.hf_downloads_30d.toLocaleString()} downloads in 30 days at <Repo repo={source} />, as of {activity.as_of}. Repository traffic does not measure quality.</p>}
      <TableWrap maxHeight={280}><table aria-label={`Formats for ${m.name}`}>
        <thead><tr><th>Format</th><th>Build</th><th>Size</th><th>Contents</th><th>Estimate or source</th></tr></thead>
        <tbody>
          {entry.quants.map(q => <tr key={q.label}>
            <td>GGUF</td><td>{q.label}</td><td>{bytes(q.bytes)}</td>
            <td>{m.gguf.quants.find(g => g.label === q.label)?.files.length ?? "Unknown"} required</td>
            <td>{FIT_BADGE[q.fit].text}</td>
          </tr>)}
          {m.mlx?.map(b => <tr key={b.repo}>
            <td>MLX</td><td>{b.label}</td><td>{bytes(b.bytes)}</td>
            <td>{b.bits} bits · group {b.group_size} · {b.mode}</td><td><Repo repo={b.repo} /></td>
          </tr>)}
        </tbody>
      </table></TableWrap>
      <p className="small muted">GGUF sizes exclude optional projectors. Filters apply to these GGUF variants.
        {!!m.mlx?.length && <> MLX sizes cover the whole repository. Bit counts in different formats do not establish equivalent quality.
          {mac ? " Review Mac packages on the MLX tab." : " MLX builds require Apple Silicon."}</>}</p>
      {pick && <>
        <Select label={`Review files for ${m.name}`} value={pick.label} onChange={e => setLabel(e.target.value)}>
          {entry.quants.map(q => <option key={q.label}>{q.label}</option>)}
        </Select>
        <PackageContents entry={entry} q={pick} vision={vision} />
      </>}
    </div>}
  </details>;
}

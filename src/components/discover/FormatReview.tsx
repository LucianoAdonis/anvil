import { t } from "../../lib/i18n";
import { useState } from "react";
import type { HubEntry, HubQuantFit } from "../../lib/api";
import { bytes } from "../../lib/format";
import { FIT_BADGE, hubMemoryBytes } from "../library/downloadCheck";
import { Notice, Select, TableWrap } from "../ui";
import { catalogDate, repoHref } from "./hubEvidence";

function Repo({ repo }: { repo: string }) {
  const url = repoHref(repo);
  return url ? <a href={url} target="_blank" rel="noreferrer">{repo}</a> : <>{t("Unlisted")}</>;
}

export function PackageContents({ entry, q, vision }: { entry: HubEntry; q: HubQuantFit; vision: boolean }) {
  const m = entry.model.gguf;
  const gguf = m.quants.find(g => g.label === q.label);
  if (!gguf) return <Notice>{t("Package details unavailable.")}</Notice>;
  const projector = vision && m.mmproj;
  const rows = gguf.files.map((f,i) => ({
    ...f,
    role: gguf.lookup_bytes && i === gguf.files.length - 1 ? t("Disk-only table") : t("Weights"),
    status: !q.inventory ? t("Unknown") : q.inventory.present[i] ? t("Size matches") : t("No unique match"),
  }));
  if (projector) rows.push({ ...projector, role: t("Vision"),
    status: q.inventory?.projector === "complete" ? t("Size matches beside weights or at destination") :
      q.inventory?.projector === "conflict" ? t("Conflicting file") :
      q.inventory?.projector === "missing" ? t("Missing beside weights or at destination") : t("Not checked") });
  return <div className="stack">
    <p>{t("Full package ·")}{" "}{bytes(q.bytes + (projector ? projector.bytes : 0))}{" "}{t("across")}{" "}{rows.length === 1 ? t("1 file") : t("{rows} files", { rows: rows.length })}{t(". Estimated weight memory · {q}. Vision memory, cache and engine overhead are extra.", { q: bytes(hubMemoryBytes(entry, q)) })}</p>
    {q.inventory?.state === "conflict" && <Notice tone="warn">{t("The scan found different sizes, duplicate names or parts in different folders. Review the files in Models before choosing a copy.")}</Notice>}
    <TableWrap maxHeight={280}><table aria-label={t("Files for {name} {label}", { name: entry.model.name, label: q.label })}>
      <thead><tr><th>{t("Repository path")}</th><th>{t("Contents")}</th><th>{t("On disk")}</th><th>{t("Local scan")}</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.path}>
        <td className="mono hub-file">{row.path}</td><td>{row.role}</td>
        <td title={t("{n} bytes", { n: row.bytes.toLocaleString() })}>{bytes(row.bytes)}</td><td>{row.status}</td>
      </tr>)}</tbody>
    </table></TableWrap>
    <p className="small muted">{t("Sizes are for all listed files, even those you may already have. The scan cannot verify file contents. Check the model card for required engine versions and license terms.")}</p>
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
    <summary>{t("Formats and files for {name}", { name: m.name })}</summary>
    {expanded && <div className="stack">
      <div className="row">
        <span>{t("Model card ·")}{" "}<Repo repo={m.base_repo} /></span>
        <span>{t("GGUF repository ·")}{" "}<Repo repo={m.gguf.repo} /></span>
        <span>{t("License · {license}", { license: m.license })}</span>
        {m.released && <span>{t("Released {released}", { released: m.released })}</span>}
      </div>
      {activity.hf_downloads_30d != null && catalogDate(activity.as_of) && source &&
        <p className="small muted">{t("{hf_downloads_30d} downloads in 30 days at", { hf_downloads_30d: activity.hf_downloads_30d.toLocaleString() })}{" "}<Repo repo={source} />{t(", as of {as_of}. Repository traffic does not measure quality.", { as_of: activity.as_of })}</p>}
      <TableWrap maxHeight={280}><table aria-label={t("Formats for {name}", { name: m.name })}>
        <thead><tr><th>{t("Format")}</th><th>{t("Build")}</th><th>{t("Size")}</th><th>{t("Contents")}</th><th>{t("Estimate or source")}</th></tr></thead>
        <tbody>
          {entry.quants.map(q => <tr key={q.label}>
            <td>{t("GGUF")}</td><td>{q.label}</td><td>{bytes(q.bytes)}</td>
            <td>{t("{files} required", { files: m.gguf.quants.find(g => g.label === q.label)?.files.length ?? t("Unknown") })}</td>
            <td>{t(FIT_BADGE[q.fit].text)}</td>
          </tr>)}
          {m.mlx?.map(b => <tr key={b.repo}>
            <td>{t("MLX")}</td><td>{b.label}</td><td>{bytes(b.bytes)}</td>
            <td>{t("{bits} bits · group {group_size} · {mode}", { bits: b.bits, group_size: b.group_size, mode: b.mode })}</td><td><Repo repo={b.repo} /></td>
          </tr>)}
        </tbody>
      </table></TableWrap>
      <p className="small muted">{t("GGUF sizes exclude optional projectors. Filters apply to these GGUF variants.")}
        {!!m.mlx?.length && <>{" "}{t("MLX sizes cover the whole repository. Bit counts in different formats do not establish equivalent quality.")}
          {mac ? t(" Review Mac packages on the MLX tab.") : t(" MLX builds require Apple Silicon.")}</>}</p>
      {pick && <>
        <Select label={t("Review files for {name}", { name: m.name })} value={pick.label} onChange={e => setLabel(e.target.value)}>
          {entry.quants.map(q => <option key={q.label}>{q.label}</option>)}
        </Select>
        <PackageContents entry={entry} q={pick} vision={vision} />
      </>}
    </div>}
  </details>;
}

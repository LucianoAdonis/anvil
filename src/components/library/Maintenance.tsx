import { msg, t } from "../../lib/i18n";
import { useState } from "react";
import { api, type LibraryFile, type MaintenanceAsset, type MaintenanceReport } from "../../lib/api";
import { bytes } from "../../lib/format";
import { Button, Card, CardHeader, Notice } from "../ui";
import { capacityBytes, groups, guidance, redactedCounts } from "./maintenancePlan";
import "./maintenance.css";

const sizeLabel = (n: number | null) => n == null ? t("Unknown") : bytes(n);
const pageSize = 12;
const filters = [msg("Review"), msg("Unreviewed"), msg("Backup files"), msg("Excluded entries"), ...groups] as const;
type Filter = (typeof filters)[number];

function Budget({ report, partial }: { report: MaintenanceReport; partial: boolean }) {
  const [capacity, setCapacity] = useState("");
  const free = capacityBytes(capacity);
  function metric(title: string, amount: number | null) {
    const delta = free != null && amount != null ? free - amount : null;
    return (
      <div>
        <span className="small muted">{title}</span>
        <strong title={amount == null ? undefined : t("{n} bytes", { n: amount.toLocaleString() })}>{sizeLabel(amount)}</strong>
        {delta != null && <span className="small">
          {delta < 0 ? t("{size} short", { size: bytes(-delta) }) : partial ? t("Total space needed is unknown") :
            delta === 0 ? t("No room for overhead") : t("{size} left before overhead", { size: bytes(delta) })}
        </span>}
      </div>
    );
  }
  return (
    <section aria-label={t("Backup capacity")} className="stack">
      <h3>{t("Backup estimate for observed files")}</h3>
      <div className="maint-metrics" aria-live="polite">
        {metric(t("Ordinary copies"), report.copy_bytes)}
        {metric(t("Preserving hard links"), report.linked_bytes)}
        <label>
          <span className="small">{t("Destination free space (GiB)")}</span>
          <input value={capacity} placeholder={t("Optional")} inputMode="decimal" maxLength={14}
            aria-invalid={capacity !== "" && free == null} onChange={(e) => setCapacity(e.target.value)} />
        </label>
      </div>
      {capacity !== "" && free == null && <Notice tone="warn">{t("Enter a nonnegative GiB amount with up to six decimal places.")}</Notice>}
      <p className="small muted">
        {t("Plan for {files} nonempty regular GGUF files including {projectors} projectors. Keep the relative paths. Verify split sets, original sources and any separate links before restoring. These are logical sizes. Allow extra space for filesystem overhead. Use the smaller estimate only if the backup tool and destination preserve hard links.", { files: report.files, projectors: report.projectors })}
      </p>
    </section>
  );
}

function Counts({ report }: { report: MaintenanceReport }) {
  const [status, setStatus] = useState<"ready" | "copying" | "copied" | "error">("ready");
  const text = redactedCounts(report);
  async function copy() {
    setStatus("copying");
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch { setStatus("error"); }
  }
  return (
    <details className="small">
      <summary>{t("Preview redacted counts")}</summary>
      <p>{t("Only the counts below will be copied. Flags can overlap.")}</p>
      <pre aria-label={t("Folder check counts")}>{text}</pre>
      <Button size="sm" loading={status === "copying"} onClick={() => void copy()}>{t("Copy counts")}</Button>
      <span role="status">{status === "copied" ? t(" Copied.") : status === "error" ? t(" Select the preview to copy it manually.") : ""}</span>
    </details>
  );
}

function Asset({ item }: { item: MaintenanceAsset }) {
  return (
    <div className="maint-asset small">
      <strong><bdi dir="ltr">{item.path}</bdi></strong>
      <span className="muted">{item.include ? t("In estimate") : t("Excluded")}{item.bytes != null && " · " + bytes(item.bytes)}</span>
      {item.flags.map((flag) => {
        const [, title, advice] = guidance[flag];
        return <p key={flag}><strong>{t(title)}</strong> · {t(advice)}</p>;
      })}
      {item.same_as && <p>{t("Same file as")}{" "}<bdi dir="ltr">{item.same_as}</bdi></p>}
      {item.target && <p>{t("Target name in folder ·")}{" "}<bdi dir="ltr">{item.target}</bdi></p>}
      {item.candidate && <p>{t("Same filename elsewhere ·")}{" "}<bdi dir="ltr">{item.candidate}</bdi>{t(". Verify its release and contents before using it.")}</p>}
    </div>
  );
}

function Plan({ report, onDownloads }: { report: MaintenanceReport; onDownloads: () => void }) {
  const partial = report.limited || report.skipped > 0;
  const flagged = report.assets.filter((item) => item.flags.length);
  const [filter, setFilter] = useState<Filter>(flagged.length ? "Review" : "Backup files");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(pageSize);
  function rowsFor(view: Filter) {
    switch (view) {
      case "Review": return flagged;
      case "Unreviewed": return flagged.filter((item) => !checked.has(item.path));
      case "Backup files": return report.assets.filter((item) => item.include);
      case "Excluded entries": return report.assets.filter((item) => !item.include);
      default: return flagged.filter((item) => item.flags.some((flag) => guidance[flag][0] === view));
    }
  }
  const visible = rowsFor(filter);
  const count = Math.min(limit, visible.length);
  return (
    <div className="stack maint-plan">
      <p className="small" role="status">{t("{visited} entries seen · {assets} recognized · {flagged} to review", { visited: report.visited, assets: report.assets.length, flagged: flagged.length })}</p>
      {partial && <Notice tone="warn">
        {t("Partial inventory.")}{" "}{report.limited && t("A file, entry or depth limit was reached. ")}
        {report.skipped > 0 && <>{report.skipped === 1 ? t("1 entry or folder could not be checked.") : t("{n} entries or folders could not be checked.", { n: report.skipped })}{" "}</>}
        {t("Totals cover observed files only. Check access and use a narrower source folder before estimating a full backup.")}
      </Notice>}
      {report.other_links > 0 && <Notice>{t("{other_links} other links or reparse points were skipped. Review their source folders separately.", { other_links: report.other_links })}</Notice>}
      {!!report.files && <Budget report={report} partial={partial} />}
      {report.assets.length ? (
        <section aria-label={t("Review folder entries")} className="stack">
          <div className="maint-actions">
            <label>{t("Show")}
              <select aria-label={t("Show folder entries")} value={filter}
                onChange={(e) => { setFilter(e.target.value as Filter); setLimit(pageSize); }}>
                {filters.map((v) => <option key={v} value={v}>{t(v)} ({rowsFor(v).length})</option>)}
              </select>
            </label>
            {rowsFor("Downloads").length > 0 && <Button size="sm" onClick={onDownloads}>{t("Review downloads")}</Button>}
          </div>
          {!!flagged.length && <p className="small muted" role="status">
            {t("Reviewed {size} of {flagged}. Marks are local to this check and do not change files.", { size: checked.size, flagged: flagged.length })}
          </p>}
          {!visible.length && <p>{t("No entries in this view.")}</p>}
          <ul className="maint-list">
            {visible.slice(0, limit).map((item) => (
              <li key={item.path}>
                <Asset item={item} />
                {!!item.flags.length && <label className="small">
                  <input type="checkbox" checked={checked.has(item.path)} aria-label={t("Reviewed {path}", { path: item.path })}
                    onChange={() => {
                      const next = new Set(checked);
                      if (!next.delete(item.path)) next.add(item.path);
                      setChecked(next);
                    }} />{" "}{t("Reviewed")}
                </label>}
              </li>
            ))}
          </ul>
          {visible.length > count && <Button size="sm" onClick={() => setLimit(limit + pageSize)}>{t("Show more ({count} of {visible})", { count, visible: visible.length })}</Button>}
        </section>
      ) : <p>{t("No recognized model or recovery entries were seen in this check.")}</p>}
      <Counts report={report} />
    </div>
  );
}

interface Snapshot { root: string; report: MaintenanceReport; source: LibraryFile[] }

export default function Maintenance({ library, onDownloads }: { library: LibraryFile[]; onDownloads: () => void }) {
  const [roots, setRoots] = useState<string[] | null>(null);
  const [known, setKnown] = useState(true);
  const [root, setRoot] = useState("");
  const [pending, setPending] = useState<"list" | "check" | null>(null);
  const [issue, setIssue] = useState("");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);

  async function inspect(folder: string | null) {
    if (pending) return;
    setPending(folder ? "check" : "list");
    setIssue("");
    setSnapshot(null);
    try {
      const data = await api.modelMaintenance(folder);
      setRoots(data.roots);
      setKnown(data.settings_known);
      if (!folder) {
        setRoot("");
      } else if (data.report && data.roots.includes(folder)) {
        setSnapshot({ root: folder, report: data.report, source: library });
      } else {
        setRoot("");
        setIssue(t("This folder is unavailable. Choose another source or reload the folder list."));
      }
    } catch {
      setIssue(folder ? t("Could not check this folder. Verify that it exists and that its path is accessible and contains no links.") :
        t("Could not read the model folders. Try the desktop app or check access to Settings."));
      if (!folder) { setRoots(null); setRoot(""); }
    } finally {
      setPending(null);
    }
  }

  return (
    <Card as="section" className="model-maintenance" aria-label={t("Model folder check")}>
      <CardHeader level={2} title={t("Check a folder and plan a backup")} actions={
        <Button size="sm" disabled={!!pending} loading={pending === "list"} onClick={() => void inspect(null)}>
          {roots ? t("Reload folders") : t("Choose a folder")}
        </Button>
      } />
      <p className="small muted">{t("Look for model links, interrupted transfers and restore conflicts using filenames and metadata. This check reads no model contents and never follows links, moves files or creates a backup.")}</p>
      {roots && <>
        <div className="maint-actions">
          <label>{t("Model folder")}
            <select value={root} disabled={!!pending} aria-label={t("Model folder")}
              onChange={(e) => { setRoot(e.target.value); setSnapshot(null); setIssue(""); }}>
              <option value="">{t("Choose a source")}</option>
              {roots.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <Button size="sm" disabled={!root || !!pending} loading={pending === "check"} onClick={() => void inspect(root)}>
            {snapshot ? t("Check again") : t("Check folder")}
          </Button>
        </div>
        <p className="small muted">{t("Default folders may be absent. Choose a direct local path. Checks stop at six levels, 20,000 entries or 2,000 recognized files. Recheck after transfers or folder changes.")}</p>
        {!known && <Notice tone="warn">{t("Some configured folders could not be listed. Check paths in Settings. Up to 64 local folders can be listed.")}</Notice>}
        {!roots.length && <Notice>{t("No local model folders were available.")}</Notice>}
      </>}
      {issue && <Notice tone="error">{issue}</Notice>}
      {snapshot && root === snapshot.root && (snapshot.source === library ?
        <Plan report={snapshot.report} onDownloads={onDownloads} /> :
        <Notice tone="warn">{t("The library refreshed. Check again for current file and transfer details.")}</Notice>)}
    </Card>
  );
}

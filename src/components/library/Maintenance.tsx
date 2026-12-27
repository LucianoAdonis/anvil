import { useState } from "react";
import { api, type LibraryFile, type MaintenanceAsset, type MaintenanceReport } from "../../lib/api";
import { bytes } from "../../lib/format";
import { Button, Card, CardHeader, Notice } from "../ui";
import { capacityBytes, groups, guidance, redactedCounts } from "./maintenancePlan";
import "./maintenance.css";

const sizeLabel = (n: number | null) => n == null ? "Unknown" : bytes(n);
const pageSize = 12;
const filters = ["Review", "Unreviewed", "Backup files", "Excluded entries", ...groups] as const;
type Filter = (typeof filters)[number];

function Budget({ report, partial }: { report: MaintenanceReport; partial: boolean }) {
  const [capacity, setCapacity] = useState("");
  const free = capacityBytes(capacity);
  function metric(title: string, amount: number | null) {
    const delta = free != null && amount != null ? free - amount : null;
    return (
      <div>
        <span className="small muted">{title}</span>
        <strong title={amount == null ? undefined : amount.toLocaleString() + " bytes"}>{sizeLabel(amount)}</strong>
        {delta != null && <span className="small">
          {delta < 0 ? bytes(-delta) + " short" : partial ? "Total space needed is unknown" :
            delta === 0 ? "No room for overhead" : bytes(delta) + " left before overhead"}
        </span>}
      </div>
    );
  }
  return (
    <section aria-label="Backup capacity" className="stack">
      <h3>Backup estimate for observed files</h3>
      <div className="maint-metrics" aria-live="polite">
        {metric("Ordinary copies", report.copy_bytes)}
        {metric("Preserving hard links", report.linked_bytes)}
        <label>
          <span className="small">Destination free space (GiB)</span>
          <input value={capacity} placeholder="Optional" inputMode="decimal" maxLength={14}
            aria-invalid={capacity !== "" && free == null} onChange={(e) => setCapacity(e.target.value)} />
        </label>
      </div>
      {capacity !== "" && free == null && <Notice tone="warn">Enter a nonnegative GiB amount with up to six decimal places.</Notice>}
      <p className="small muted">
        Plan for {report.files} nonempty regular GGUF files including {report.projectors} projectors.
        Keep the relative paths. Verify split sets, original sources and any separate links before restoring.
        These are logical sizes. Allow extra space for filesystem overhead. Use the smaller estimate only if the backup tool and destination preserve hard links.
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
      <summary>Preview redacted counts</summary>
      <p>Only the counts below will be copied. Flags can overlap.</p>
      <pre aria-label="Folder check counts">{text}</pre>
      <Button size="sm" loading={status === "copying"} onClick={() => void copy()}>Copy counts</Button>
      <span role="status">{status === "copied" ? " Copied." : status === "error" ? " Select the preview to copy it manually." : ""}</span>
    </details>
  );
}

function Asset({ item }: { item: MaintenanceAsset }) {
  return (
    <div className="maint-asset small">
      <strong><bdi dir="ltr">{item.path}</bdi></strong>
      <span className="muted">{item.include ? "In estimate" : "Excluded"}{item.bytes != null && " · " + bytes(item.bytes)}</span>
      {item.flags.map((flag) => {
        const [, title, advice] = guidance[flag];
        return <p key={flag}><strong>{title}</strong> · {advice}</p>;
      })}
      {item.same_as && <p>Same file as <bdi dir="ltr">{item.same_as}</bdi></p>}
      {item.target && <p>Target name in folder · <bdi dir="ltr">{item.target}</bdi></p>}
      {item.candidate && <p>Same filename elsewhere · <bdi dir="ltr">{item.candidate}</bdi>. Verify its release and contents before using it.</p>}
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
      <p className="small" role="status">{report.visited} entries seen · {report.assets.length} recognized · {flagged.length} to review</p>
      {partial && <Notice tone="warn">
        Partial inventory. {report.limited && "A file, entry or depth limit was reached. "}
        {report.skipped > 0 && report.skipped + " entries or folders could not be checked. "}
        Totals cover observed files only. Check access and use a narrower source folder before estimating a full backup.
      </Notice>}
      {report.other_links > 0 && <Notice>{report.other_links} other links or reparse points were skipped. Review their source folders separately.</Notice>}
      {!!report.files && <Budget report={report} partial={partial} />}
      {report.assets.length ? (
        <section aria-label="Review folder entries" className="stack">
          <div className="maint-actions">
            <label>Show
              <select aria-label="Show folder entries" value={filter}
                onChange={(e) => { setFilter(e.target.value as Filter); setLimit(pageSize); }}>
                {filters.map((v) => <option key={v} value={v}>{v} ({rowsFor(v).length})</option>)}
              </select>
            </label>
            {rowsFor("Downloads").length > 0 && <Button size="sm" onClick={onDownloads}>Review downloads</Button>}
          </div>
          {!!flagged.length && <p className="small muted" role="status">
            Reviewed {checked.size} of {flagged.length}. Marks are local to this check and do not change files.
          </p>}
          {!visible.length && <p>No entries in this view.</p>}
          <ul className="maint-list">
            {visible.slice(0, limit).map((item) => (
              <li key={item.path}>
                <Asset item={item} />
                {!!item.flags.length && <label className="small">
                  <input type="checkbox" checked={checked.has(item.path)} aria-label={"Reviewed " + item.path}
                    onChange={() => {
                      const next = new Set(checked);
                      if (!next.delete(item.path)) next.add(item.path);
                      setChecked(next);
                    }} /> Reviewed
                </label>}
              </li>
            ))}
          </ul>
          {visible.length > count && <Button size="sm" onClick={() => setLimit(limit + pageSize)}>Show more ({count} of {visible.length})</Button>}
        </section>
      ) : <p>No recognized model or recovery entries were seen in this check.</p>}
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
        setIssue("This folder is unavailable. Choose another source or reload the folder list.");
      }
    } catch {
      setIssue(folder ? "Could not check this folder. Verify that it exists and that its path is accessible and contains no links." :
        "Could not read the model folders. Try the desktop app or check access to Settings.");
      if (!folder) { setRoots(null); setRoot(""); }
    } finally {
      setPending(null);
    }
  }

  return (
    <Card as="section" className="model-maintenance" aria-label="Model folder check">
      <CardHeader level={2} title="Check a folder and plan a backup" actions={
        <Button size="sm" disabled={!!pending} loading={pending === "list"} onClick={() => void inspect(null)}>
          {roots ? "Reload folders" : "Choose a folder"}
        </Button>
      } />
      <p className="small muted">Look for model links, interrupted transfers and restore conflicts using filenames and metadata.
        This check reads no model contents and never follows links, moves files or creates a backup.</p>
      {roots && <>
        <div className="maint-actions">
          <label>Model folder
            <select value={root} disabled={!!pending} aria-label="Model folder"
              onChange={(e) => { setRoot(e.target.value); setSnapshot(null); setIssue(""); }}>
              <option value="">Choose a source</option>
              {roots.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <Button size="sm" disabled={!root || !!pending} loading={pending === "check"} onClick={() => void inspect(root)}>
            {snapshot ? "Check again" : "Check folder"}
          </Button>
        </div>
        <p className="small muted">Default folders may be absent. Choose a direct local path.
          Checks stop at six levels, 20,000 entries or 2,000 recognized files. Recheck after transfers or folder changes.</p>
        {!known && <Notice tone="warn">Some configured folders could not be listed. Check paths in Settings. Up to 64 local folders can be listed.</Notice>}
        {!roots.length && <Notice>No local model folders were available.</Notice>}
      </>}
      {issue && <Notice tone="error">{issue}</Notice>}
      {snapshot && root === snapshot.root && (snapshot.source === library ?
        <Plan report={snapshot.report} onDownloads={onDownloads} /> :
        <Notice tone="warn">The library refreshed. Check again for current file and transfer details.</Notice>)}
    </Card>
  );
}

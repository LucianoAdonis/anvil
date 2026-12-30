// What uses disk space: one bar per disk that holds models (models, everything else, free),
// and the largest models, each opening in the details panel where it can be moved or deleted.
import { t } from "../../lib/i18n";
import { useState } from "react";
import type { Disk, LibraryFile } from "../../lib/api";
import { bytes } from "../../lib/format";
import { Button, Card, CardHeader } from "../ui";
import { diskFor } from "./downloadCheck";
import { diskLabel } from "./MoveModel";

export interface DiskRow {
  disk: Disk;
  models: number;
  modelBytes: number;
  /** Used by everything else on the disk. */
  otherBytes: number;
}

const size = (f: LibraryFile) => f.model_size || f.size;

/** Disks that hold models, the fullest first, with what the models take. Pure. */
export function diskUsage(files: LibraryFile[], disks: Disk[]): DiskRow[] {
  const rows = new Map<string, DiskRow>();
  for (const f of files) {
    if (f.mmproj || f.extra_shard) continue;
    const d = diskFor(disks, f.path);
    if (!d || d.total_bytes <= 0) continue;
    const r = rows.get(d.mount) ?? { disk: d, models: 0, modelBytes: 0, otherBytes: 0 };
    r.models += 1;
    r.modelBytes += size(f);
    rows.set(d.mount, r);
  }
  return [...rows.values()]
    .map((r) => ({ ...r, otherBytes: Math.max(0, r.disk.total_bytes - r.disk.available_bytes - r.modelBytes) }))
    .sort((a, b) => a.disk.available_bytes / a.disk.total_bytes - b.disk.available_bytes / b.disk.total_bytes);
}

/** The largest models, biggest first. Pure. */
export function largestModels(files: LibraryFile[], n = 5): LibraryFile[] {
  return files.filter((f) => !f.mmproj && !f.extra_shard).sort((a, b) => size(b) - size(a)).slice(0, n);
}

function pctOf(part: number, total: number): string {
  return `${Math.max(0, Math.min(100, (part / total) * 100)).toFixed(1)}%`;
}

export default function DiskUse({ files, disks, onSelect }: { files: LibraryFile[]; disks: Disk[]; onSelect: (path: string) => void }) {
  const rows = diskUsage(files, disks);
  const top = largestModels(files);
  const [showTop, setShowTop] = useState(false);
  if (rows.length === 0) return null;
  return (
    <Card className="disk-use" aria-label={t("Disk use")}>
      <CardHeader
        level={2}
        title={t("Disk use")}
        actions={top.length > 0 ? (
          <Button size="sm" variant="ghost" icon={showTop ? "chevronDown" : "chevronRight"} aria-expanded={showTop} onClick={() => setShowTop(!showTop)}>
            {t("Largest models")}
          </Button>
        ) : undefined}
      />
      <div className="card-section stack">
        {rows.map((r) => {
          const low = r.disk.available_bytes / r.disk.total_bytes < 0.1;
          return (
            <div key={r.disk.mount} className="stack" style={{ gap: 4 }}>
              <div className="row small" style={{ justifyContent: "space-between" }}>
                <strong>{diskLabel(r.disk)}</strong>
                <span className={low ? "num" : "num muted"} style={low ? { color: "var(--bad)" } : undefined}>
                  {t("{available_bytes} free of {total_bytes}", { available_bytes: bytes(r.disk.available_bytes), total_bytes: bytes(r.disk.total_bytes) })}
                </span>
              </div>
              <div
                role="img"
                aria-label={t("{disk}, models {modelBytes}, other files {otherBytes}, free {available_bytes}", { disk: diskLabel(r.disk), modelBytes: bytes(r.modelBytes), otherBytes: bytes(r.otherBytes), available_bytes: bytes(r.disk.available_bytes) })}
                style={{ display: "flex", height: 10, borderRadius: 5, overflow: "hidden", background: "var(--sunken)" }}
              >
                <span style={{ width: pctOf(r.modelBytes, r.disk.total_bytes), minWidth: r.modelBytes > 0 ? 4 : 0, background: "var(--series-1)" }} />
                <span style={{ width: pctOf(r.otherBytes, r.disk.total_bytes), background: "var(--text-3)", opacity: 0.45 }} />
              </div>
              <span className="small muted">
                {r.models === 1 ? t("1 model") : t("{models} models", { models: r.models })}{t(", {modelBytes} · other files {otherBytes}", { modelBytes: bytes(r.modelBytes), otherBytes: bytes(r.otherBytes) })}
              </span>
            </div>
          );
        })}
      </div>
      {showTop && top.length > 0 && (
        <div className="card-section stack" style={{ gap: 6 }}>
          <span className="small muted">{t("Largest models. Open one to move it to another disk or delete it from the Library.")}</span>
          <ul style={{ margin: 0, paddingLeft: 0, listStyle: "none" }} className="stack small">
            {top.map((f) => {
              const d = diskFor(disks, f.path);
              return (
                <li key={f.path} className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                  <span style={{ overflowWrap: "anywhere" }}>
                    {f.file_name} <span className="muted">{d ? t("on {disk}", { disk: diskLabel(d) }) : ""}</span>
                  </span>
                  <span className="row" style={{ gap: 6 }}>
                    <span className="num">{bytes(size(f))}</span>
                    <Button size="sm" variant="ghost" onClick={() => onSelect(f.path)}>{t("Open")}</Button>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Card>
  );
}

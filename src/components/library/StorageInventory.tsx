import { t } from "../../lib/i18n";
import { useState } from "react";
import { api, type LibraryFile } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { Button, Card, CardHeader, Notice } from "../ui";

interface Split {
  folder: string;
  name: string;
  total: number;
  indices: Set<number>;
  primary?: LibraryFile;
  example: LibraryFile;
}

// Keep the folder in the key. A later shard in a second copy cannot fill a hole in the first.
function splitRows(files: LibraryFile[]) {
  const rows = new Map<string, Split>();
  function record(f: LibraryFile, path: string, linked: boolean) {
    const parts = path.replace(/\\/g, "/").match(/^(.*\/)?(.*)-(\d+)-of-(\d+)\.gguf$/i);
    if (!parts || f.mmproj) return;
    const [, folder = "", name, indexText, countText] = parts;
    const index = Number(indexText);
    const total = Number(countText);
    if (!Number.isSafeInteger(total) || total < 2 || !index || index > total) return;
    const key = JSON.stringify([folder, name.toLowerCase(), total]);
    if (linked && !rows.has(key)) return;
    const row: Split = rows.get(key) ?? { folder, name, total, example: f, indices: new Set() };
    if (index === 1 && !linked) row.primary = f;
    row.indices.add(index);
    rows.set(key, row);
  }
  for (const f of files) record(f, f.path, false);
  for (const f of files) for (const path of f.also_at ?? []) record(f, path, true);
  return [...rows.values()].filter((r) => r.indices.size < r.total);
}

// Walk present indices rather than allocating an array as large as the filename claims.
function missingLabel(row: Split) {
  const ranges: string[] = [];
  let next = 1;
  for (const index of [...row.indices].sort((a, b) => a - b).concat(row.total + 1)) {
    if (next < index) ranges.push(index === next + 1 ? String(next) : `${next}–${index - 1}`);
    next = index + 1;
  }
  return row.total - row.indices.size === 1 ? t("Missing part {ranges}", { ranges: ranges.join(", ") }) : t("Missing parts {ranges}", { ranges: ranges.join(", ") });
}

function Reveal({ file, short = false }: { file: LibraryFile; short?: boolean }) {
  const [error, setError] = useState("");
  return (
    <>
      <Button variant="ghost" size="sm" icon="folder" aria-label={short ? undefined : t("Show {file_name} in folder", { file_name: file.file_name })}
        onClick={() => { setError(""); api.revealPath(file.path).catch((e) => setError(errorText(e))); }}>
        {t("Show in folder")}
      </Button>
      {error && <Notice tone="error">{error}</Notice>}
    </>
  );
}

/** Account for every scanned file including hidden GGUF parts. The scan already collapses hard links. */
export default function StorageInventory({ files, onSelect }: { files: LibraryFile[]; onSelect: (path: string) => void }) {
  if (!files.length) return null;
  const gaps = splitRows(files);
  const roots = new Map<string, LibraryFile[]>();
  let total = 0;
  for (const file of files) {
    const entries = roots.get(file.root) ?? [];
    entries.push(file);
    roots.set(file.root, entries);
    total += file.size;
  }
  const folders = [...roots].map(([root, entries]) => ({
    root, entries,
    size: entries.reduce((n, f) => n + f.size, 0),
    projectors: entries.reduce((n, f) => n + (f.mmproj ? f.size : 0), 0),
    links: entries.reduce((n, f) => n + (f.also_at?.length ?? 0), 0),
  })).sort((a, b) => b.size - a.size);

  return (
    <>
      {gaps.length > 0 && (
        <Card as="section" aria-label={t("Incomplete split models")} className="gguf-inventory">
          <CardHeader title={t("Incomplete split models")} level={2} />
          {gaps.map((row) => (
            <div key={row.example.path} className="card-section">
              <strong>{row.name}</strong>
              <p className="small muted">{row.folder}</p>
              <div className="row">
                <span className="bad-text">{missingLabel(row)}</span>
                <span className="small muted">{t("{size} of {total} present", { size: row.indices.size, total: row.total })}</span>
                {row.primary && <Button size="sm" onClick={() => onSelect(row.primary!.path)}>{t("Open in Library")}</Button>}
                <Reveal file={row.example} short />
              </div>
              {!row.indices.has(1) && <p className="small muted">{t("The first part is missing. Restore the missing files from the same release beside these parts, then refresh the library.")}</p>}
            </div>
          ))}
        </Card>
      )}
      <Card as="section" aria-label={t("GGUF storage by folder")} className="gguf-inventory">
        <CardHeader title={t("GGUF storage by folder")} level={2} />
        <p className="small muted">{t("{total} in scanned files. This includes projectors and incomplete parts. Linked paths count once.", { total: bytes(total) })}</p>
        {folders.map(({ root, entries, size, projectors, links }) => (
          <details key={root}>
            <summary>
              <strong>{root}</strong> · {bytes(size)}
              {!!projectors && <span>{" "}{t("· {projectors} in projectors", { projectors: bytes(projectors) })}</span>}
              {!!links && <span> · {links === 1 ? t("1 linked path") : t("{links} linked paths", { links })}</span>}
            </summary>
            <ul>
              {entries.sort((a, b) => b.size - a.size).map((f) => (
                <li className="row small" key={f.path}>
                  <span>{f.path.slice(f.root.length).replace(/^[\\/]/, "")}</span>
                  <strong>{bytes(f.size)}</strong>
                  <Reveal file={f} />
                </li>
              ))}
            </ul>
          </details>
        ))}
      </Card>
    </>
  );
}

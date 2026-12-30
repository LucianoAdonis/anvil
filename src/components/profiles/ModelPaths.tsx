import { runnableFile, modelBytes, type LibraryFile, type Profile } from "../../lib/api";
import { bytes } from "../../lib/format";
import { baseName } from "../../lib/prompts";
import { Button, Notice } from "../ui";
import "./paths.css";
import { msg, t } from "../../lib/i18n";

const PATHS = { model: msg("Model"), mmproj: msg("Vision projector"), draft_model: msg("Draft model") };
type Field = keyof typeof PATHS;
export type ScanState = "loading" | "ready" | "error";

function pathKey(path: string) {
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replace(/\\/g, "/").toLowerCase() : path;
}

function firstPart(path: string) {
  return baseName(path).toLowerCase().replace(/-(\d+)-of-(\d+)\.gguf$/, (_, index: string, count: string) =>
    `-${"1".padStart(index.length, "0")}-of-${count}.gguf`);
}

function issue(field: Field, path: string, files: LibraryFile[]) {
  if (!/\.gguf$/i.test(path) || !/[\\/]/.test(path)) return null;
  const key = pathKey(path);
  const file = files.find((f) => pathKey(f.path) === key || f.also_at?.some((alias) => pathKey(alias) === key));
  const projector = field === "mmproj";
  const matches = (f: LibraryFile) => f.size > 0 && (projector ? f.mmproj && !f.extra_shard : runnableFile(f))
    && (f.shards ?? 1) === (f.shards_expected ?? 1);
  if (file && matches(file)) return null;
  const reason = !file ? t("This path is absent from the current scan. Files outside the library can still work.")
    : file.mmproj !== projector ? (projector ? t("Choose a vision projector file.") : t("This file is a vision projector."))
    : file.extra_shard ? t("Choose the first part of a split model.")
    : file.size === 0 ? t("This file is empty.") : t("The scan found an incomplete or inconsistent split set.");
  const name = firstPart(path);
  const choices = files.filter((f) => matches(f) && f.file_name.toLowerCase() === name);
  return { field, reason, choices };
}

/** The scan can suggest filenames. Only the user can decide whether a different file is suitable. */
export function ModelPaths({ profile, files, scan, onRefresh, onSelect }: {
  profile: Profile; files: LibraryFile[]; scan: ScanState; onRefresh: () => void;
  onSelect: (field: Field, path: string) => void;
}) {
  const issues = (Object.keys(PATHS) as Field[])
    .map((field) => issue(field, profile[field]?.trim() ?? "", files)).filter((i) => i !== null);
  if (!issues.length) return null;
  return (
    <section aria-label={t("Review model paths")} className="profile-paths stack">
      {scan === "error" ? (
        <Notice tone="warn">{t("The library scan failed. Paths could not be checked.")}</Notice>
      ) : scan === "ready" && issues.map(({ field, reason, choices }) => (
        <div className="stack" key={field}>
          <span><strong>{t(PATHS[field])}</strong> · {reason}</span>
          {choices.length > 0 && (
            <>
              <p className="small muted">{t("Check the location and size. Similar filenames can refer to different weights.")}</p>
              {choices.map((f) => (
                <div className="row" key={f.path}>
                  <span className="mono small">{f.path}</span>
                  <span className="small muted">{bytes(modelBytes(f))}</span>
                  <Button size="sm" aria-label={t("Use path {path}", { path: f.path })} onClick={() => onSelect(field, f.path)}>{t("Use path")}</Button>
                </div>
              ))}
            </>
          )}
        </div>
      ))}
      <div><Button size="sm" variant="ghost" icon="refresh" loading={scan === "loading"} onClick={onRefresh}>{t("Refresh library")}</Button></div>
    </section>
  );
}

// Move a model to another folder or drive instead of deleting it: pick a disk (or type a
// folder), see what moves and what it frees, then follow the copy with a Stop button.
import { t } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { api, type Disk, type LibraryFile, type MoveOutcome, type ModelMovePlan, type MoveProgress } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { Button, Modal, Notice, ProgressBar } from "../ui";
import { diskFor } from "./downloadCheck";

/** Disks a model can go to: real volumes with space, not system or boot mounts. */
export function moveTargets(disks: Disk[]): Disk[] {
  const seen = new Set<string>();
  return disks.filter((d) => {
    const m = d.mount.replace(/\\/g, "/");
    if (!d.mount || d.total_bytes <= 0) return false;
    if (/^\/(System\/Volumes|private\/var\/vm|boot|snap|run|dev|proc|sys)(\/|$)/.test(m)) return false;
    const key = d.mount.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The folder a model goes to on `disk`: the Anvil library when it lives there, else `<disk>/Anvil/models`. */
export function defaultFolder(disk: Disk, libraryDir: string, disks: Disk[]): string {
  const lib = diskFor(disks, libraryDir);
  if (lib && lib.mount === disk.mount) return libraryDir;
  const win = disk.mount.includes("\\") || /^[A-Za-z]:/.test(disk.mount);
  const sep = win ? "\\" : "/";
  const base = disk.mount.endsWith(sep) ? disk.mount : `${disk.mount}${sep}`;
  return t("{base}Anvil{sep}models", { base, sep });
}

/** Short name of a disk for a list row: `E:` on Windows, the volume name elsewhere. */
export function diskLabel(d: Disk): string {
  if (/^[A-Za-z]:[\\/]?$/.test(d.mount)) return d.mount.slice(0, 2).toUpperCase();
  if (d.mount === "/") return d.name || t("System disk");
  return d.mount.split("/").filter(Boolean).pop() ?? d.mount;
}

export default function MoveModel({
  file,
  disks,
  libraryDir,
  onClose,
  onMoved,
}: {
  file: LibraryFile;
  disks: Disk[];
  libraryDir: string;
  onClose: () => void;
  onMoved: (o: MoveOutcome) => void;
}) {
  const targets = moveTargets(disks);
  const here = diskFor(disks, file.path);
  const first = targets.filter((d) => d.mount !== here?.mount).sort((a, b) => b.available_bytes - a.available_bytes)[0] ?? targets[0];
  const [dest, setDest] = useState(first ? defaultFolder(first, libraryDir, disks) : "");
  const [plan, setPlan] = useState<ModelMovePlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [job, setJob] = useState<number | null>(null);
  const [progress, setProgress] = useState<MoveProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const jobRef = useRef<number | null>(null);
  const seq = useRef(0);
  const onMovedRef = useRef(onMoved);
  onMovedRef.current = onMoved;

  useEffect(() => {
    const n = ++seq.current;
    setPlan(null);
    setPlanError(null);
    if (!dest.trim()) return;
    const timer = setTimeout(() => {
      api
        .libraryMovePlan(file.path, dest)
        .then((p) => { if (n === seq.current) setPlan(p); })
        .catch((e) => { if (n === seq.current) setPlanError(errorText(e)); });
    }, 250);
    return () => clearTimeout(timer);
  }, [dest, file.path]);

  useEffect(() => {
    let offP: (() => void) | null = null;
    let offD: (() => void) | null = null;
    let gone = false;
    api.onJobProgress<MoveProgress>((e) => { if (e.kind === "move" && e.job === jobRef.current) setProgress(e.data); }).then((f) => (gone ? f() : (offP = f))).catch(() => {});
    api
      .onJobDone((e) => {
        if (e.kind !== "move" || e.job !== jobRef.current) return;
        jobRef.current = null;
        setJob(null);
        if (!e.ok) {
          setError(e.message === "stopped" ? t("Stopped. The model is still where it was.") : e.message);
          return;
        }
        try {
          onMovedRef.current(JSON.parse(e.value ?? "{}") as MoveOutcome);
        } catch {
          onMovedRef.current({ moved: [], new_path: "", left_behind: [], profiles_updated: [], folder_added: false });
        }
      })
      .then((f) => (gone ? f() : (offD = f)))
      .catch(() => {});
    return () => {
      gone = true;
      offP?.();
      offD?.();
    };
  }, []);

  const destDisk = diskFor(disks, dest);
  const tooBig = plan != null && destDisk != null && !plan.same_drive && plan.total_bytes > destDisk.available_bytes;
  const running = job !== null;

  async function start() {
    setError(null);
    setProgress(null);
    try {
      const id = await api.libraryMove(file.path, dest);
      jobRef.current = id;
      setJob(id);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <Modal
      title={t("Move {file_name}", { file_name: file.file_name })}
      onClose={running ? () => {} : onClose}
      width={600}
      footer={
        running ? (
          <Button variant="secondary" icon="stop" onClick={() => job !== null && void api.jobCancel(job)}>{t("Stop")}</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
            <Button variant="primary" icon="folder" disabled={!plan || tooBig} onClick={() => void start()}>
              {plan?.same_drive ? t("Move") : plan ? t("Move {total_bytes}", { total_bytes: bytes(plan.total_bytes) }) : t("Move")}
            </Button>
          </>
        )
      }
    >
      <div className="stack">
        <p className="small muted" style={{ margin: 0, overflowWrap: "anywhere" }}>
          {t("Now on")}{" "}{here ? t("{here} ({available_bytes} free)", { here: diskLabel(here), available_bytes: bytes(here.available_bytes) }) : t("this disk")}: {file.path}
        </p>
        {targets.length > 0 && (
          <div className="chips" role="group" aria-label={t("Disks")}>
            {targets.map((d) => {
              const folder = defaultFolder(d, libraryDir, disks);
              const on = destDisk?.mount === d.mount;
              return (
                <Button key={d.mount} size="sm" variant={on ? "primary" : "secondary"} aria-pressed={on} disabled={running} onClick={() => setDest(folder)}>
                  {t("{d} · {available_bytes} free", { d: diskLabel(d), available_bytes: bytes(d.available_bytes) })}{d.mount === here?.mount ? t(" (here)") : ""}
                </Button>
              );
            })}
          </div>
        )}
        <label className="field">
          <span>{t("Folder")}</span>
          <input className="mono" value={dest} disabled={running} onChange={(e) => setDest(e.target.value)} spellCheck={false} />
        </label>
        {planError && <Notice tone="error">{planError}</Notice>}
        {plan && (
          <div className="stack small">
            <p style={{ margin: 0 }}>
              {plan.same_drive
                ? plan.items.length === 1 ? t("Same drive: the file is renamed into place, instantly.") : t("Same drive: the {items} files are renamed into place, instantly.", { items: plan.items.length })
                : (here ? t("Copies {total_bytes} (files: {items}), then removes the originals: frees {freed_bytes} on {here}.", { total_bytes: bytes(plan.total_bytes), items: plan.items.length, freed_bytes: bytes(plan.freed_bytes), here: diskLabel(here) }) : t("Copies {total_bytes} (files: {items}), then removes the originals: frees {freed_bytes}.", { total_bytes: bytes(plan.total_bytes), items: plan.items.length, freed_bytes: bytes(plan.freed_bytes) })) + " " + t("If anything fails or you stop it, the model stays where it is.")}
            </p>
            {plan.items.some((i) => i.action === "copy") && (
              <p className="muted" style={{ margin: 0 }}>{t("The vision projector is copied, not moved: other models in that folder use it too.")}</p>
            )}
            {plan.adds_folder && (
              <p className="muted" style={{ margin: 0, overflowWrap: "anywhere" }}>
                {t("Anvil adds {dest_root} to its model folders, so the model stays in your library. Profiles that use it follow it.", { dest_root: plan.dest_root })}
              </p>
            )}
            {plan.leaves_engine_folder && (
              <Notice tone="warn">{t("This file is in {leaves_engine_folder}'s own folder. After the move, {leaves_engine_folder} no longer sees it; Anvil still does.", { leaves_engine_folder: plan.leaves_engine_folder })}</Notice>
            )}
            {plan.linked_elsewhere.length > 0 && (
              <Notice tone="warn">
                {t("This file is also linked at {linked_elsewhere}. That link keeps its own copy on the old drive, so the space is freed only when you remove it there.", { linked_elsewhere: plan.linked_elsewhere.join(", ") })}
              </Notice>
            )}
            {tooBig && destDisk && <Notice tone="error">{t("{destDisk} has {available_bytes} free; this needs {total_bytes}.", { destDisk: diskLabel(destDisk), available_bytes: bytes(destDisk.available_bytes), total_bytes: bytes(plan.total_bytes) })}</Notice>}
          </div>
        )}
        {running && (
          <div className="stack small">
            <ProgressBar value={progress?.done ?? null} max={progress?.total || 1} label={t("Moving the model")} />
            <p className="muted" style={{ margin: 0 }}>
              {progress ? t("{done} of {total} · {file}", { done: bytes(progress.done), total: bytes(progress.total), file: progress.file }) : t("Starting…")}
            </p>
          </div>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Modal>
  );
}

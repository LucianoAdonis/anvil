// What to say before a download that will not run well here, or will not fit on the disk.
// Pure, so it can be tested without a page. The fit rule is anvil-core's catalog::fit_label and
// the disk rule is downloads::check_space (the backend checks again when the download starts).
import { msg, t } from "../../lib/i18n";
import type { Disk, FitLabel, HardwareInfo, HfFile, HubEntry, HubQuantFit } from "../../lib/api";
import { bytes } from "../../lib/format";

/** File-size estimates shared by the catalog and library download rows. */
export const FIT_BADGE = {
  fits: { tone: "ok", text: msg("Likely fits GPU") },
  tight: { tone: "warn", text: msg("Tight fit") },
  offload: { tone: "warn", text: msg("CPU offload likely") },
  too_big: { tone: "bad", text: msg("Likely too large") },
} as const;

/** Memory a model can use on this PC. */
export interface Budget {
  vramBytes: number;
  ramBytes: number;
  /** Apple Silicon: the GPU's memory is a share of RAM. */
  unified: boolean;
}

/** Like HardwareInfo::fit_budget in anvil-core: the largest GPU's VRAM, or the sum of several
 *  discrete cards of one vendor (4 GB or more each, less 1 GiB per extra card), and RAM (less the
 *  GPU's share on unified memory). Without the unified-share setting, which only the backend reads. */
export function budgetOf(hw: HardwareInfo): Budget {
  const primary = hw.gpus.reduce<HardwareInfo["gpus"][number] | null>((a, g) => (a == null || g.vram_total_mb > a.vram_total_mb ? g : a), null)?.vendor;
  const split = hw.gpus.filter((g) => !g.unified && g.vendor === primary && g.vendor !== "apple" && g.vram_total_mb >= 4096);
  const vramMb = split.length > 1 ? split.reduce((s, g) => s + g.vram_total_mb, 0) - 1024 * (split.length - 1) : Math.max(0, ...hw.gpus.map((g) => g.vram_total_mb));
  const vram = vramMb * 1024 * 1024;
  const unified = hw.gpus.some((g) => g.vendor === "apple") || (hw.gpus.length > 0 && hw.gpus.every((g) => g.unified));
  return { vramBytes: vram, ramBytes: unified ? Math.max(0, hw.ram_total_bytes - vram) : hw.ram_total_bytes, unified };
}

/** anvil-core catalog::fit_label: file plus 20% fits in VRAM, file fits in VRAM, file fits in VRAM
 *  plus 70% of RAM, or too big. */
export function fitLabel(size: number, vram: number, ram: number): FitLabel {
  if (vram > 0 && size * 6 <= 5 * vram) return "fits";
  if (size <= vram) return "tight";
  if (size * 10 <= vram * 10 + 7 * ram) return "offload";
  return "too_big";
}

/** The disk holding `path`: the longest mount point it starts with, any case or slash. */
export function diskFor(disks: Disk[], path: string): Disk | null {
  const norm = (s: string) => s.replace(/\\/g, "/").toLowerCase();
  const p = norm(path).replace(/^\/\/\?\//, "");
  let best: Disk | null = null;
  for (const d of disks) {
    const m = norm(d.mount).replace(/\/+$/, "");
    if (!d.mount || !(p === m || p.startsWith(`${m}/`))) continue;
    if (!best || d.mount.length > best.mount.length) best = d;
  }
  return best;
}

/** Space the backend keeps free after every download (downloads::DISK_RESERVE). */
export const DISK_RESERVE = 2 * 1024 ** 3;

/** Another quant of the same repository. `key` is whatever the caller needs to download it. */
export interface QuantOption {
  key: string;
  label: string;
  bytes: number;
  fit: FitLabel;
  /** Bytes still to fetch, including optional assets when the repository listing is known. */
  transferBytes?: number;
}

export interface DownloadWarning {
  title: string;
  /** One sentence per problem. */
  reasons: string[];
  /** The largest smaller quant of the same repository that fits the GPU (and the disk). */
  smaller: QuantOption | null;
}

/** Match Quant::memory_bytes. Download size and disk checks still include the lookup files. */
export function hubMemoryBytes(entry: HubEntry, q: HubQuantFit): number {
  const lookup = entry.model.gguf.quants.find((item) => item.label === q.label)?.lookup_bytes ?? 0;
  return Math.max(0, q.bytes - lookup);
}

const RANK: Record<FitLabel, number> = { fits: 0, tight: 1, offload: 2, too_big: 3 };

/** Null when the download is fine; otherwise why it needs a second look. Asks when the model
 *  spills to RAM ("offload"), cannot run at all ("too_big"), or is larger than the free disk. */
export function downloadWarning(o: { name: string; bytes: number; transferBytes?: number; memoryBytes?: number; extraDiskBytes?: number; fit: FitLabel | null; budget: Budget | null; disk: Disk | null; others?: QuantOption[] }): DownloadWarning | null {
  const reasons: string[] = [];
  let title = "";
  const vram = o.budget ? bytes(o.budget.vramBytes) : null;
  const gpu = o.budget?.unified ? t("GPU share of unified memory") : t("GPU memory budget");
  const size = o.memoryBytes != null && o.memoryBytes < o.bytes
    ? t("{name} is {o} on disk. The memory estimate uses {memoryBytes} after excluding lookup tables.", { name: o.name, o: bytes(o.bytes), memoryBytes: bytes(o.memoryBytes) })
    : t("{name} is {size}.", { name: o.name, size: bytes(o.bytes) });
  if (o.fit === "offload") {
    title = t("CPU offload likely");
    reasons.push(
      o.budget && o.budget.vramBytes > 0
        ? t("{size} The {gpu} is {vram}. Part of the model may run on the CPU, slowing replies.", { size, gpu, vram: vram! })
        : t("{size} Without GPU memory it may run slowly on the CPU.", { size }),
    );
  } else if (o.fit === "too_big") {
    title = t("Likely too large");
    reasons.push(
      o.budget
        ? t("{size} That exceeds the estimated limit of {vram} for the GPU plus 70% of {ramBytes} {unified}.", { size, vram: vram!, ramBytes: bytes(o.budget.ramBytes), unified: o.budget.unified ? t("remaining shared memory") : "RAM" })
        : t("{size} It may exceed this computer's memory.", { size }),
    );
  }
  const transfer = o.transferBytes ?? o.bytes;
  const extra = Math.max(0, o.extraDiskBytes ?? 0);
  const shortOfDisk = (size: number) => o.disk != null && size + extra + DISK_RESERVE > o.disk.available_bytes;
  if (transfer + extra > 0 && shortOfDisk(transfer) && o.disk) {
    title ||= t("Not enough disk space");
    reasons.push(
      t("It needs {extra} on {mount}, which has {available_bytes} free, and Anvil keeps {DISK_RESERVE} spare: the download will not start until there is room.", { extra: bytes(transfer + extra), mount: o.disk.mount, available_bytes: bytes(o.disk.available_bytes), DISK_RESERVE: bytes(DISK_RESERVE) }),
    );
  }
  if (reasons.length === 0) return null;
  if (extra > 0) reasons.push(t("The selected vision projector adds {extra} on disk. The fit estimate covers weights only.", { extra: bytes(extra) }));
  const fitProblem = o.fit === "offload" || o.fit === "too_big";
  const smaller =
    (o.others ?? [])
      .filter((q) => q.bytes > 0 && q.bytes < o.bytes && !shortOfDisk(q.transferBytes ?? q.bytes) && (fitProblem ? q.fit === "fits" || q.fit === "tight" : RANK[q.fit] <= RANK[o.fit ?? "fits"]))
      .sort((a, b) => RANK[a.fit] - RANK[b.fit] || b.bytes - a.bytes)[0] ?? null;
  return { title, reasons, smaller };
}

const SHARD = /-(\d{5})-of-(\d{5})\.gguf$/i;

/** A whole model in a repository: every file it takes (split parts in order). */
export type RepoQuant = QuantOption & { files: HfFile[]; complete: boolean; expected: number };

function splitKey(path: string) {
  return path.replace(SHARD, "-of-$2");
}

/** Whole models in a repository's file list: split parts summed under their first part, each
 *  with its fit here. Vision projectors are left out. */
export function quantOptions(files: HfFile[], budget: Budget | null): RepoQuant[] {
  const out = new Map<string, RepoQuant>();
  for (const f of files) {
    if (!f.path.toLowerCase().endsWith(".gguf") || /mmproj/i.test(f.path)) continue;
    const base = splitKey(f.path);
    const parts = [...(out.get(base)?.files ?? []), f].sort((a, b) => a.path.localeCompare(b.path));
    const size = parts.reduce((n, x) => n + x.size, 0);
    const split = SHARD.exec(f.path);
    const expected = split ? Number(split[2]) : 1;
    const complete = parts.length === expected && (!split || parts.every((part, i) => Number(SHARD.exec(part.path)?.[1]) === i + 1));
    out.set(base, {
      key: parts[0].path, label: f.quant ?? f.path.replace(SHARD, "").split("/").pop() ?? base,
      bytes: size, fit: budget ? fitLabel(size, budget.vramBytes, budget.ramBytes) : "fits",
      files: parts, expected, complete,
    });
  }
  return [...out.values()];
}

/** The whole model a file belongs to, among `quants`. */
export function quantFor(quants: RepoQuant[], path: string): RepoQuant | null {
  return quants.find((q) => q.files.some((f) => f.path === path)) ?? null;
}

/** Bytes of the whole model `path` belongs to (its split parts summed). */
export function modelSizeOf(files: HfFile[], path: string): number {
  const base = splitKey(path);
  return files.filter((f) => splitKey(f.path) === base).reduce((n, f) => n + f.size, 0);
}

/** The vision projector to download with a model from this repository: F16, then BF16, Q8_0, F32,
 *  then any other `mmproj` GGUF (the order Anvil prefers when it attaches one at launch). */
export function projectorOf(files: HfFile[]): HfFile | null {
  const proj = files.filter((f) => /mmproj/i.test(f.path) && f.path.toLowerCase().endsWith(".gguf"));
  const rank = (p: string) => {
    const l = p.toLowerCase();
    if (l.includes("bf16")) return 1;
    if (l.includes("f16")) return 0;
    if (l.includes("q8")) return 2;
    if (l.includes("f32")) return 3;
    return 4;
  };
  return proj.sort((a, b) => rank(a.path) - rank(b.path) || a.path.length - b.path.length)[0] ?? null;
}

/** For the first part of a split model on disk, the repository files of the parts that are
 *  missing (matched by file name, since the library keeps only the name). */
export function missingParts(fileName: string, partsOnDisk: string[], repoFiles: HfFile[]): HfFile[] {
  const m = SHARD.exec(fileName);
  if (!m) return [];
  const base = fileName.replace(SHARD, "").toLowerCase();
  const have = new Set(partsOnDisk.map((n) => n.toLowerCase()));
  return repoFiles.filter((f) => {
    const name = (f.path.split("/").pop() ?? f.path);
    const fm = SHARD.exec(name);
    return fm != null && fm[2] === m[2] && name.replace(SHARD, "").toLowerCase() === base && !have.has(name.toLowerCase());
  });
}

import type { MaintenanceFlag, MaintenanceReport } from "../../lib/api";
import { GIB } from "../../lib/format";

export const groups = ["Links", "Downloads", "Recovery", "Projectors", "Restore names", "Copy size"] as const;
type Group = (typeof groups)[number];

export const guidance: Record<MaintenanceFlag, [Group, string, string]> = {
  internal_link: ["Links", "Local link", "A nonempty file was seen at the target name. Check that the backup includes it and document how to recreate the link."],
  missing_link: ["Links", "Target name missing", "No exact target name was seen here. Check spelling and volume availability before restoring the original file."],
  outside_link: ["Links", "Target outside folder", "The target was left unchecked. Include its original folder in a separate backup plan."],
  unknown_link: ["Links", "Link unresolved", "Verify the target manually. Link chains, case differences or incomplete scans can hide the destination."],
  unsupported: ["Recovery", "Unrecognized file type", "Inspect this entry in the file manager before deciding if it belongs in a backup."],
  active: ["Downloads", "Queued or running", "Wait for the transfer to finish, then check this folder again."],
  paused: ["Downloads", "Paused transfer", "Review the matching download before moving either the partial file or its chunk map."],
  finished: ["Downloads", "Transfer ended", "Check whether the transfer succeeded and verify the final file in the library. It may have failed or been cancelled."],
  untracked: ["Downloads", "No exact queue match", "Check for a transfer in another app or folder. An absent match cannot prove that a download is abandoned."],
  missing_part: ["Downloads", "Chunk map without part", "Look for its corresponding .part file and check the original transfer before attempting to resume."],
  move_copy: ["Recovery", "Possible move in progress", "Check the original folder and destination. Wait for active moves to finish and verify both copies."],
  link_backup: ["Recovery", "Possible pre-link backup", "Keep this aside until the original GGUF and its replacement have been verified."],
  empty: ["Recovery", "Empty GGUF", "Verify the source release and download status. This empty file cannot supply weights."],
  isolated_projector: ["Projectors", "Projector without sibling weights", "Check profile projector paths and locate the matching vision model. Weights may intentionally live elsewhere."],
  alias: ["Copy size", "Shared file identity", "These names refer to the same file. Preserve both names when restoring, even if the backup stores one copy."],
  collision: ["Restore names", "Case-insensitive conflict", "Choose a case-sensitive destination or plan distinct restore names. Check profile paths before renaming."],
  windows_name: ["Restore names", "Windows naming conflict", "Review reserved names, invalid characters and trailing spaces or dots. Plan compatible restore names."],
  identity_unknown: ["Copy size", "File identity unavailable", "Use the ordinary copy estimate until hard links can be verified."],
  changing: ["Copy size", "File size changed", "Check again after transfers finish. The same file identity reported different sizes during this check."],
};

export function capacityBytes(text: string): number | null {
  if (!/^\d{1,7}(\.\d{1,6})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const size = Number(whole) * GIB + Math.floor((Number(fraction.padEnd(6, "0")) * GIB) / 1_000_000);
  return Number.isSafeInteger(size) ? size : null;
}

/** Keep counts and known categories only. No local names, exact sizes, times or typed inputs. */
export function redactedCounts(report: MaintenanceReport): string {
  const flags = (Object.keys(guidance) as MaintenanceFlag[]).map((key) =>
    [key, report.assets.filter((row) => row.flags.includes(key)).length] as const);
  return JSON.stringify({
    scope: "one_model_folder_metadata",
    limited: report.limited,
    visited: report.visited,
    skipped: report.skipped,
    other_links_not_traversed: report.other_links,
    recognized: report.assets.length,
    regular_gguf: report.files,
    projectors: report.projectors,
    flags: Object.fromEntries(flags.filter(([, n]) => n > 0)),
  }, null, 2);
}

import { msg } from "../../lib/i18n";
import type { MaintenanceFlag, MaintenanceReport } from "../../lib/api";
import { GIB } from "../../lib/format";

export const groups = [msg("Links"), msg("Downloads"), msg("Recovery"), msg("Projectors"), msg("Restore names"), msg("Copy size")] as const;
type Group = (typeof groups)[number];

export const guidance: Record<MaintenanceFlag, [Group, string, string]> = {
  internal_link: [msg("Links"), msg("Local link"), msg("A nonempty file was seen at the target name. Check that the backup includes it and document how to recreate the link.")],
  missing_link: [msg("Links"), msg("Target name missing"), msg("No exact target name was seen here. Check spelling and volume availability before restoring the original file.")],
  outside_link: [msg("Links"), msg("Target outside folder"), msg("The target was left unchecked. Include its original folder in a separate backup plan.")],
  unknown_link: [msg("Links"), msg("Link unresolved"), msg("Verify the target manually. Link chains, case differences or incomplete scans can hide the destination.")],
  unsupported: [msg("Recovery"), msg("Unrecognized file type"), msg("Inspect this entry in the file manager before deciding if it belongs in a backup.")],
  active: [msg("Downloads"), msg("Queued or running"), msg("Wait for the transfer to finish, then check this folder again.")],
  paused: [msg("Downloads"), msg("Paused transfer"), msg("Review the matching download before moving either the partial file or its chunk map.")],
  finished: [msg("Downloads"), msg("Transfer ended"), msg("Check whether the transfer succeeded and verify the final file in the library. It may have failed or been cancelled.")],
  untracked: [msg("Downloads"), msg("No exact queue match"), msg("Check for a transfer in another app or folder. An absent match cannot prove that a download is abandoned.")],
  missing_part: [msg("Downloads"), msg("Chunk map without part"), msg("Look for its corresponding .part file and check the original transfer before attempting to resume.")],
  move_copy: [msg("Recovery"), msg("Possible move in progress"), msg("Check the original folder and destination. Wait for active moves to finish and verify both copies.")],
  link_backup: [msg("Recovery"), msg("Possible pre-link backup"), msg("Keep this aside until the original GGUF and its replacement have been verified.")],
  empty: [msg("Recovery"), msg("Empty GGUF"), msg("Verify the source release and download status. This empty file cannot supply weights.")],
  isolated_projector: [msg("Projectors"), msg("Projector without sibling weights"), msg("Check profile projector paths and locate the matching vision model. Weights may intentionally live elsewhere.")],
  alias: [msg("Copy size"), msg("Shared file identity"), msg("These names refer to the same file. Preserve both names when restoring, even if the backup stores one copy.")],
  collision: [msg("Restore names"), msg("Case-insensitive conflict"), msg("Choose a case-sensitive destination or plan distinct restore names. Check profile paths before renaming.")],
  windows_name: [msg("Restore names"), msg("Windows naming conflict"), msg("Review reserved names, invalid characters and trailing spaces or dots. Plan compatible restore names.")],
  identity_unknown: [msg("Copy size"), msg("File identity unavailable"), msg("Use the ordinary copy estimate until hard links can be verified.")],
  changing: [msg("Copy size"), msg("File size changed"), msg("Check again after transfers finish. The same file identity reported different sizes during this check.")],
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

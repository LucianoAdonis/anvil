// What's new in a release, for people who update from inside the app.
// .github/release-notes.md is the GitHub release body and the in-app updater's `notes`
// (latest.json). It opens with download instructions, so the app shows only its
// "## New in this release" section: before installing (Settings > About) and once after.

import bundledNotes from "../../.github/release-notes.md?raw";

/** The "## New in this release" section of release notes, without its heading. */
export function newInRelease(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const lines = notes.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^##\s+new in this release\s*$/i.test(l.trim()));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##?\s/.test(l));
  const body = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  return body || null;
}

/** What's new in the version this build is. */
export const BUNDLED_WHATS_NEW = newInRelease(bundledNotes);

/** The last version whose notes were shown or dismissed after an update. */
export const SEEN_KEY = "anvil.whatsNewSeen";

/** Version this copy of Anvil was last opened as, for the "updated" notice. */
export function readSeen(): string | null {
  try {
    return window.localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

export function writeSeen(version: string): void {
  try {
    window.localStorage.setItem(SEEN_KEY, version);
  } catch {
    /* storage unavailable: the notice shows again next start */
  }
}

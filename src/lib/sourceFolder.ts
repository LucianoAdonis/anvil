// A folder on this PC that a chat asks about. Anvil reads it (anvil-core source_folder.rs), and each
// message goes with the parts that fit its words. PDF and Office files are read here, in the window.
import { sourceApi, type ChatAttachment, type SourceSummary, type StoredMessage } from "./api";
import { documentKind, readDocument } from "./documents";
import { num } from "./format";
import { t } from "./i18n";

/** Most characters of the folder sent with one message, and how many when the context is unknown. */
const MAX_PARTS = 24_000;
const UNKNOWN_CONTEXT = 12_000;
/** With less than this, no part of any file fits next to its heading. */
const MIN_PARTS = 1_200;

const opening = new Map<string, Promise<SourceSummary>>();

/**
 * Read the folder, or what changed in it, and the text of its documents. Two callers at once share
 * one run. `onProgress` hears what is being read; null when it is done.
 */
export function openSource(path: string, onProgress: (text: string) => void = () => undefined): Promise<SourceSummary> {
  const running = opening.get(path);
  if (running) {
    onProgress(t("the folder"));
    return running;
  }
  const run = (async () => {
    onProgress(t("the folder"));
    const found = await sourceApi.open(path);
    let unreadable = found.unreadable;
    for (const [i, file] of found.pending.entries()) {
      onProgress(t("document {n} of {total}", { n: num(i + 1), total: num(found.pending.length) }));
      const name = file.split("/").pop() ?? file;
      const kind = documentKind({ name, type: "" });
      let text: string | null = null;
      try {
        if (kind) text = await readDocument(kind, new File([await sourceApi.document(path, file)], name));
      } catch {
        // Damaged, locked or only pictures: counted, and not read again until it changes.
      }
      if (text === null) unreadable++;
      await sourceApi.documentText(path, file, text);
    }
    return { ...found, files: found.files - (unreadable - found.unreadable), unreadable, pending: [] };
  })().finally(() => opening.delete(path));
  opening.set(path, run);
  return run;
}

/** The parts of the folder for a new message after `earlier`, as an attachment. `room` is what fits. */
export async function partsFor(path: string, question: string, earlier: StoredMessage[], room: number | null, onProgress: (text: string) => void): Promise<ChatAttachment> {
  // Half of the room, so the next questions of the chat have some too.
  const chars = room === null ? UNKNOWN_CONTEXT : Math.min(MAX_PARTS, Math.floor(room / 2));
  if (chars < MIN_PARTS) throw new Error(t("The model's context has no room for parts of the folder. Load the model with a longer context, or lower the max tokens in the chat settings."));
  const summary = await openSource(path, onProgress);
  const asked = earlier.filter((m) => m.role === "user");
  const overview = !earlier.some((m) => m.attachments.some((a) => a.from_folder));
  const found = await sourceApi.search(path, question, asked[asked.length - 1]?.content ?? "", chars, overview);
  return { kind: "text", name: summary.name, mime: "text/plain", data: found.text, from_folder: true };
}

/** The files in the text of an answer's parts, with where in each, from its headings. */
export function sourcesOf(text: string): { path: string; places: string[] }[] {
  const out = new Map<string, string[]>();
  for (const [, path, place] of text.matchAll(/^--- (.+), ((?:lines?|page|slide) \d+(?:-\d+)?) ---$/gm)) {
    const places = out.get(path) ?? [];
    if (!places.includes(place)) places.push(place);
    out.set(path, places);
  }
  return [...out].map(([path, places]) => ({ path, places }));
}

/** "lines 10-52" or "sheet Prices" in the app's language. */
export function placeLabel(place: string): string {
  const [word, n] = place.split(" ");
  if (word === "sheet") return t("sheet {name}", { name: place.slice(6) });
  return word === "lines" ? t("lines {n}", { n }) : word === "line" ? t("line {n}", { n }) : word === "slide" ? t("slide {n}", { n }) : t("page {n}", { n });
}

/** Where messages go when that is not this PC: the engine's address, or "" for a hosted model. */
export function sentTo(engineUrl: string, hosted: boolean): string | null {
  let host: string;
  try {
    host = new URL(engineUrl).hostname;
  } catch {
    return engineUrl;
  }
  if (!/^(localhost|127(\.\d+){3}|\[::1\])$/.test(host)) return host;
  return hosted ? "" : null;
}

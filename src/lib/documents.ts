// Text out of a document someone attaches to a chat: PDF (Mozilla's pdf.js, in a worker) and the
// zipped XML formats of Word, PowerPoint, Excel and OpenDocument. All of it happens in the window:
// the file is not uploaded, and nothing in it runs or is fetched. Pictures and layout are lost.

import { t } from "./i18n";
import { readOds, readXlsx } from "./spreadsheets";

export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
/** Most text taken from one document, and most bytes one zipped part may unpack to. */
const MAX_TEXT = 4 * 1024 * 1024;
const MAX_PART = 64 * 1024 * 1024;

export type DocumentKind = "pdf" | "docx" | "pptx" | "odt" | "xlsx" | "ods";

export function documentKind(file: Pick<File, "name" | "type">): DocumentKind | null {
  // A workbook with macros is read like any other; nothing in it runs.
  const ext = /\.(pdf|docx|pptx|odt|xlsx|xlsm|ods)$/i.exec(file.name)?.[1].toLowerCase().replace("xlsm", "xlsx") as DocumentKind | undefined;
  return ext ?? (file.type === "application/pdf" ? "pdf" : null);
}

/** Older Office files, which have no text Anvil can reach: say what to do instead. */
export const isOldOffice = (name: string) => /\.(doc|ppt|xls|xlsb|rtf)$/i.test(name);

const PAGE = /^\[(?:Page|Slide) \d+\]$/m;
const SHEET = /^\[Sheet: .+\]$/m;

/** Pages as text, each under a line naming it, so the model can say where it found something. */
export function joinPages(pages: string[], word: "Page" | "Slide" = "Page"): string {
  return pages.map((p, i) => (p.trim() ? `[${word} ${i + 1}]\n${p.trim()}` : "")).filter(Boolean).join("\n\n");
}

/** How many pages or slides a document's text holds; 0 when it has none marked. */
export function pageCount(text: string): number {
  return text.match(new RegExp(PAGE, "gm"))?.length ?? 0;
}

/** What to call `n` parts of this text: "12 pages", t("1 slide"). */
export function pagesLabel(text: string, n = pageCount(text)): string {
  return /^\[Slide \d+\]$/m.test(text)
    ? n === 1 ? t("1 slide") : t("{n} slides", { n })
    : n === 1 ? t("1 page") : t("{n} pages", { n });
}

/** The start of `text` that is at most `chars` long, cut before a page, else a paragraph, else a line. */
export function keepStart(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const head = text.slice(0, Math.max(0, chars));
  let at = -1;
  for (const m of text.matchAll(new RegExp(PAGE, "gm"))) if (m.index > 0 && m.index <= chars) at = m.index;
  // A sheet is one block: cut it at a row, not before it.
  if (at < 0 && !SHEET.test(text)) at = head.lastIndexOf("\n\n");
  if (at < 0) at = head.lastIndexOf("\n");
  return (at > 0 ? head.slice(0, at) : head).trimEnd();
}

/** Words to match on: no case or accents, and only the start of longer ones, so "payments" finds
 *  "payment" and "contratos" finds "contrato". */
const wordsOf = (s: string) => (s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 || /\d/.test(w)).map((w) => w.slice(0, 6));

/** A text in parts: its pages, else paragraphs put together to about `size` characters. */
function partsOf(text: string, size = 1500): string[] {
  if (pageCount(text) > 1) return text.split(/^(?=\[(?:Page|Slide) \d+\]$)/m).map((p) => p.trim()).filter(Boolean);
  const parts: string[] = [];
  const sheets = SHEET.test(text);
  for (const block of text.split(/\n{2,}/)) {
    // Lines of one block stay lines of one block when they are put together again.
    const lines = block.length > size;
    (lines ? block.split("\n") : [block]).forEach((p, i) => {
      const last = parts.length - 1;
      if (last >= 0 && !(sheets && i === 0) && parts[last].length + p.length < size) parts[last] += `${lines && i > 0 ? "\n" : "\n\n"}${p}`;
      else parts.push(p);
    });
  }
  return parts;
}

/** For each part of a spreadsheet's text, the lines its rows need when what is above them is left
 *  out: the sheet's name and the row that names its columns. Empty for the part that has them. */
function sheetHeads(parts: string[]): string[] {
  let [name, columns] = ["", ""];
  return parts.map((p) => {
    const lines = p.split("\n");
    const at = lines.reduce((last, l, i) => (SHEET.test(l) ? i : last), -1);
    const head = SHEET.test(lines[0]) ? "" : [name, columns].filter(Boolean).join("\n");
    if (at >= 0) {
      name = lines[at];
      // Titles above a table fill fewer cells than the row that names its columns.
      const filled = (l: string) => l.split("\t").filter(Boolean).length;
      columns = lines.slice(at + 1, at + 11).reduce((best, l) => (filled(l) > filled(best) ? l : best), "").slice(0, 500);
    }
    return head;
  });
}

const GAP = "[...]";

/** The parts of `text` whose words match the question best (BM25), at most `chars` long, in the
 *  document's order and with [...] where something is left out. Room left over goes to the start,
 *  where documents say what they are. Null when no part that fits has a word of the question. */
export function keepRelevant(text: string, question: string, chars: number): string | null {
  const wanted = [...new Set(wordsOf(question))];
  if (!wanted.length) return null;
  // Rows are found one by one, so a sheet's parts are smaller than a page.
  const parts = partsOf(text, SHEET.test(text) ? 500 : undefined);
  const heads = SHEET.test(text) ? sheetHeads(parts) : [];
  const counts = parts.map((p) => {
    const words = wordsOf(p);
    const n = new Map<string, number>();
    for (const w of words) if (wanted.includes(w)) n.set(w, (n.get(w) ?? 0) + 1);
    return { n, length: words.length };
  });
  const average = counts.reduce((sum, c) => sum + c.length, 0) / parts.length || 1;
  const rarity = new Map(wanted.map((w) => {
    const having = counts.filter((c) => c.n.has(w)).length;
    return [w, Math.log(1 + (parts.length - having + 0.5) / (having + 0.5))];
  }));
  const score = (c: (typeof counts)[number]) => [...c.n].reduce((sum, [w, n]) => sum + (rarity.get(w) ?? 0) * (n * 2.2) / (n + 1.2 * (0.25 + 0.75 * c.length / average)), 0);
  const ranked = counts.map((c, i) => ({ i, score: score(c) })).sort((a, b) => b.score - a.score || a.i - b.i);
  const kept = new Set<number>();
  let used = 0;
  // Each part may need a gap line before and after it.
  const room = chars - 2 * (GAP.length + 2);
  for (const { i, score: s } of ranked) {
    if (s === 0 && kept.size === 0) return null;
    const cost = parts[i].length + GAP.length + 4 + (heads[i] ? heads[i].length + 1 : 0);
    if (used + cost > room) continue;
    kept.add(i);
    used += cost;
  }
  if (!ranked.some((r) => r.score > 0 && kept.has(r.i))) return null;
  const out: string[] = [];
  parts.forEach((p, i) => {
    if (kept.has(i)) out.push(heads[i] && !kept.has(i - 1) ? `${heads[i]}\n${p}` : p);
    else if (out[out.length - 1] !== GAP) out.push(GAP);
  });
  return out.join("\n\n");
}

/** All of `text` in parts of at most `chars`, cut at its pages, paragraphs or rows where that is
 *  possible. Rows from further down a sheet come with its name and columns. */
export function inParts(text: string, chars: number): string[] {
  const sheets = SHEET.test(text);
  const pieces = partsOf(text, Math.min(1500, chars)).flatMap((p) => {
    // A page or a line longer than a whole part.
    const out: string[] = [];
    while (p.length > chars) {
      const cut = Math.max(p.lastIndexOf("\n", chars), p.lastIndexOf(" ", chars));
      const at = cut > chars / 2 ? cut : chars;
      out.push(p.slice(0, at));
      p = p.slice(at).trimStart();
    }
    return [...out, p];
  });
  const heads = sheets ? sheetHeads(pieces) : [];
  const parts: string[] = [];
  let size = Infinity;
  pieces.forEach((p, i) => {
    if (size + p.length + 2 > chars) {
      parts.push(heads[i] ? `${heads[i]}\n${p}` : p);
      size = p.length;
    } else {
      parts[parts.length - 1] += `${heads[i] ? "\n" : "\n\n"}${p}`;
      size += p.length + 2;
    }
  });
  return parts.filter((p) => p.trim());
}

interface TextItem { str: string; hasEOL: boolean; height: number; transform: number[] }

/** One page's text: lines as the file has them, with an empty line where the gap is a paragraph's. */
export function pageText(items: TextItem[]): string {
  let out = "";
  let y: number | null = null;
  for (const i of items) {
    const at = i.transform[5];
    if (y !== null && out.endsWith("\n") && i.str.trim() && i.height > 0 && y - at > i.height * 1.9) out += "\n";
    out += i.str + (i.hasEOL ? "\n" : "");
    if (i.str.trim()) y = at;
  }
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
}

/** A PDF whose pages are pictures: nothing to take out as text, but a model can look at them. */
export class ScannedPdf extends Error {}

/** Most pages of a scan sent as pictures, and how wide each one is drawn, in pixels. */
export const MAX_SCAN_PAGES = 10;
export const SCAN_WIDTH = 1000;

type Pdf = import("pdfjs-dist").PDFDocumentProxy;

async function withPdf<T>(data: ArrayBuffer, read: (doc: Pdf, lib: typeof import("pdfjs-dist")) => Promise<T>): Promise<T> {
  // Loaded on the first PDF only. The legacy build also runs in the older webviews of macOS and Linux.
  const [pdf, { default: PdfWorker }] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.mjs?worker"),
  ]);
  const port = new PdfWorker();
  const worker = pdf.PDFWorker.create({ port });
  // Scanners also store pages as JBIG2 and JPEG 2000: `pdfDecoders` in vite.config.ts ships the
  // plain JavaScript decoders, because the window may not compile WebAssembly.
  const wasmUrl = new URL("pdfjs/", document.baseURI).href;
  const task = pdf.getDocument({ data, worker, wasmUrl, useWasm: false, useSystemFonts: false, disableFontFace: true, stopAtErrors: false, verbosity: 0 });
  try {
    return await read(await task.promise, pdf);
  } catch (e) {
    const name = (e as { name?: string } | null)?.name;
    if (name === "PasswordException") throw new Error(t("it is locked with a password. Save a copy without one and attach that"), { cause: e });
    throw new Error(t("this PDF could not be read. It may be damaged"), { cause: e });
  } finally {
    await task.destroy().catch(() => undefined);
    port.terminate();
  }
}

/** A page with less text than this and a picture on it is a scan: some scanners print a line of
 *  their own on every page. */
const STAMP = 60;

/** What Chat is told about a PDF beyond its text: the pages that are pictures, at most one more
 *  than fit in a message. */
export type OnScanned = (pages: number[]) => void;

const readPdf = (data: ArrayBuffer, onScanned?: OnScanned): Promise<string> => withPdf(data, async (doc, { OPS }) => {
  const pages: string[] = [];
  const scanned: number[] = [];
  const pictures = new Set([OPS.paintImageXObject, OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObject, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat]);
  let size = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const text = pageText((await page.getTextContent()).items.flatMap((i) => ("str" in i ? [i] : [])));
    if (onScanned && scanned.length <= MAX_SCAN_PAGES && text.trim().length < STAMP) {
      // A page that cannot be drawn is left as it is: its text is what there is.
      const drawn = await page.getOperatorList().catch(() => null);
      if (drawn?.fnArray.some((f) => pictures.has(f))) scanned.push(n);
    }
    page.cleanup();
    pages.push(text);
    if ((size += text.length) > MAX_TEXT) break;
  }
  if (scanned.length > 0 && size > 0) onScanned?.(scanned);
  return joinPages(pages);
});

/** Pages of a PDF as JPEG pictures, the first ones unless `only` names some, and how many it has. */
export async function scanPages(file: File, only?: number[]): Promise<{ pictures: string[]; pages: number }> {
  const data = await file.arrayBuffer();
  try {
    return await withPdf(data, async (doc) => {
      const pictures: string[] = [];
      const wanted = only ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
      for (const n of wanted.slice(0, MAX_SCAN_PAGES)) {
        const page = await doc.getPage(n);
        const { width, height } = page.getViewport({ scale: 1 });
        // A page on its side is wider: what counts is the size of its letters.
        const viewport = page.getViewport({ scale: SCAN_WIDTH / Math.min(width, height) });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.min(Math.round(viewport.height), SCAN_WIDTH * 4);
        await page.render({ canvas, viewport, background: "white" }).promise;
        pictures.push(canvas.toDataURL("image/jpeg", 0.85));
        page.cleanup();
        canvas.width = canvas.height = 0;
      }
      return { pictures, pages: doc.numPages };
    });
  } catch (e) {
    throw new Error(`${file.name}: ${(e as Error).message}`, { cause: e });
  }
}

interface Entry { method: number; packed: number; at: number }

/** The files in a zip, by name, from its directory at the end. */
function zipEntries(b: DataView): Map<string, Entry> {
  const out = new Map<string, Entry>();
  let end = b.byteLength - 22;
  const stop = Math.max(0, end - 65_535);
  while (end >= stop && b.getUint32(end, true) !== 0x06054b50) end--;
  if (end < stop) throw new Error("not a zip");
  const count = b.getUint16(end + 10, true);
  let p = b.getUint32(end + 16, true);
  for (let i = 0; i < count && b.getUint32(p, true) === 0x02014b50; i++) {
    const [name, extra, note] = [b.getUint16(p + 28, true), b.getUint16(p + 30, true), b.getUint16(p + 32, true)];
    const key = new TextDecoder().decode(new Uint8Array(b.buffer, p + 46, name));
    out.set(key, { method: b.getUint16(p + 10, true), packed: b.getUint32(p + 20, true), at: b.getUint32(p + 42, true) });
    p += 46 + name + extra + note;
  }
  return out;
}

async function unzip(b: DataView, e: Entry): Promise<string> {
  const from = e.at + 30 + b.getUint16(e.at + 26, true) + b.getUint16(e.at + 28, true);
  const raw = new Uint8Array(b.buffer as ArrayBuffer, from, e.packed);
  if (e.method === 0) return new TextDecoder().decode(raw);
  if (e.method !== 8) throw new Error("unknown compression");
  const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const text = new TextDecoder();
  let out = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + text.decode();
    // A small file can claim to unpack to gigabytes.
    if ((size += value.length) > MAX_PART) {
      await reader.cancel();
      throw new Error("too large unpacked");
    }
    out += text.decode(value, { stream: true });
  }
}

/** The text of an Office or OpenDocument part: a line per paragraph, table cells kept on one line. */
export function xmlText(xml: string): string {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) throw new Error("not valid XML");
  const walk = (el: Element): string => {
    let out = "";
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === Node.TEXT_NODE) {
        // Office keeps text in <t>; what is between other tags is only layout of the file itself.
        if (el.localName === "t" || el.namespaceURI?.includes("opendocument")) out += n.nodeValue ?? "";
        continue;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      const c = n as Element;
      switch (c.localName) {
        case "tab": out += "\t"; break;
        case "br": case "cr": case "line-break": out += "\n"; break;
        case "s": out += " ".repeat(Math.min(100, Number(c.getAttribute("text:c")) || 1)); break;
        // Deleted text of tracked changes, the older copy of a shape, and field codes.
        case "del": case "delText": case "tracked-changes": case "Fallback": case "instrText": break;
        case "p": case "h": out += `${walk(c)}\n`; break;
        case "tc": case "table-cell": out += `${walk(c).trim().replace(/\n+/g, " ")}\t`; break;
        case "tr": case "table-row": out += `${walk(c).trimEnd()}\n`; break;
        default: out += walk(c);
      }
    }
    return out;
  };
  return walk(doc.documentElement).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function readZipped(kind: Exclude<DocumentKind, "pdf">, data: ArrayBuffer): Promise<string> {
  const view = new DataView(data);
  const files = zipEntries(view);
  const raw = async (name: string) => {
    const e = files.get(name);
    if (!e) throw new Error(`no ${name}`);
    return unzip(view, e);
  };
  const part = async (name: string) => xmlText(await raw(name));
  if (kind === "xlsx") return readXlsx(raw, MAX_TEXT);
  if (kind === "ods") return readOds(raw);
  if (kind === "docx") return part("word/document.xml");
  if (kind === "odt") return part("content.xml");
  const number = (n: string) => Number(/(\d+)\.xml$/.exec(n)?.[1]);
  const slides = [...files.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => number(a) - number(b));
  const out: string[] = [];
  for (const s of slides) out.push(await part(s));
  return joinPages(out, "Slide");
}

/** A document's text. Throws with a message the user can act on. `onScanned` hears of the pages
 *  whose text is missing because they are pictures. */
export async function readDocument(kind: DocumentKind, file: File, onScanned?: OnScanned): Promise<string> {
  if (file.size > MAX_DOCUMENT_BYTES) throw new Error(t("{name} is larger than {MAX_DOCUMENT_BYTES} MB", { name: file.name, MAX_DOCUMENT_BYTES: MAX_DOCUMENT_BYTES / 1048576 }));
  let text: string;
  try {
    const data = await file.arrayBuffer();
    text = kind === "pdf" ? await readPdf(data, onScanned) : await readZipped(kind, data);
  } catch (e) {
    if (kind === "pdf" && e instanceof Error) throw new Error(`${file.name}: ${e.message}`, { cause: e });
    throw new Error(t("{name} could not be read. It may be damaged or locked with a password", { name: file.name }), { cause: e });
  }
  if (!text.trim()) {
    if (kind === "pdf") throw new ScannedPdf(t("{name} has no text in it, only pictures of its pages", { name: file.name }));
    if (kind === "xlsx" || kind === "ods") throw new Error(t("{name} has nothing written in its cells", { name: file.name }));
    throw new Error(t("{name} has no text in it, only pictures. Save it as PDF and attach that", { name: file.name }));
  }
  return text.slice(0, MAX_TEXT);
}

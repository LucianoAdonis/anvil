// Files attached to a chat message: images become data: URLs (sent inside the request, never
// as links), text files are read as text and sent as context, and documents (PDF, Word, PowerPoint,
// Excel, OpenDocument) become the text in them (documents.ts).
import { t } from "./i18n";
import type { ChatAttachment } from "./api";
import { documentKind, isOldOffice, readDocument, scanPages, type OnScanned } from "./documents";

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_TEXT_BYTES = 512 * 1024;
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|cfg|conf|env|log|xml|html?|css|scss|jsx?|tsx?|mjs|cjs|py|rs|go|java|kts?|c|h|cc|cpp|hpp|cs|rb|php|sh|bash|ps1|bat|cmd|sql|lua|swift|r|tex|gguf\.json)$/i;

export function attachmentKind(file: Pick<File, "name" | "type">): "image" | "text" | "document" | null {
  if (IMAGE_TYPES.includes(file.type)) return "image";
  if (documentKind(file)) return "document";
  if (isOldOffice(file.name)) return null;
  if (file.type.startsWith("text/") || file.type === "application/json" || TEXT_EXT.test(file.name)) return "text";
  return null;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error(t("could not read {name}", { name: file.name })));
    r.readAsDataURL(file);
  });
}

/** Read a dropped, pasted or picked file. Throws with a message the user can act on. */
export async function readAttachment(file: File, onScanned?: OnScanned): Promise<ChatAttachment> {
  const kind = attachmentKind(file);
  if (kind === null && isOldOffice(file.name)) throw new Error(t("{name} is in an older format. Save it as PDF, DOCX, PPTX or XLSX and attach that", { name: file.name }));
  if (kind === null) throw new Error(t("{name}: only images (PNG, JPEG, WebP, GIF), PDF, Word, PowerPoint, Excel, OpenDocument and text files can be attached", { name: file.name }));
  const doc = documentKind(file);
  if (kind === "document" && doc) return { kind: "text", name: file.name, mime: file.type || "application/octet-stream", data: await readDocument(doc, file, onScanned) };
  if (kind === "image") {
    if (file.size > MAX_IMAGE_BYTES) throw new Error(t("{name} is larger than {MAX_IMAGE_BYTES} MB", { name: file.name, MAX_IMAGE_BYTES: MAX_IMAGE_BYTES / 1048576 }));
    return { kind, name: file.name || t("pasted image"), mime: file.type, data: await readAsDataUrl(file) };
  }
  if (file.size > MAX_TEXT_BYTES) throw new Error(t("{name} is larger than {MAX_TEXT_BYTES} KB; attach a smaller part", { name: file.name, MAX_TEXT_BYTES: MAX_TEXT_BYTES / 1024 }));
  const text = await file.text();
  if (text.includes("\u0000")) throw new Error(t("{name} looks like a binary file, not text", { name: file.name }));
  return { kind: "text", name: file.name, mime: file.type || "text/plain", data: text };
}

/** A scanned PDF (`ScannedPdf`) as one picture for each page, at most `MAX_SCAN_PAGES`; `only`:
 *  just these pages. */
export async function readScan(file: File, only?: number[]): Promise<{ attachments: ChatAttachment[]; pages: number }> {
  const { pictures, pages } = await scanPages(file, only);
  return { pages, attachments: pictures.map((data, i) => ({ kind: "image", name: t("{name}, page {n}", { name: file.name, n: only?.[i] ?? i + 1 }), mime: "image/jpeg", data })) };
}

/** Extensions and types the file picker offers. */
export const ATTACH_ACCEPT = [...IMAGE_TYPES, "text/*", ".pdf,.docx,.pptx,.xlsx,.xlsm,.odt,.ods,.md,.json,.csv,.yaml,.yml,.toml,.log,.py,.rs,.ts,.tsx,.js,.go,.java,.c,.cpp,.h,.cs,.sh,.ps1,.sql"].join(",");

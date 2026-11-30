// Files attached to a chat message: images become data: URLs (sent inside the request, never
// as links), text files are read as text and sent as context.
import type { ChatAttachment } from "./api";

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_TEXT_BYTES = 512 * 1024;
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|cfg|conf|env|log|xml|html?|css|scss|jsx?|tsx?|mjs|cjs|py|rs|go|java|kts?|c|h|cc|cpp|hpp|cs|rb|php|sh|bash|ps1|bat|cmd|sql|lua|swift|r|tex|gguf\.json)$/i;

export function attachmentKind(file: Pick<File, "name" | "type">): "image" | "text" | null {
  if (IMAGE_TYPES.includes(file.type)) return "image";
  if (file.type.startsWith("text/") || file.type === "application/json" || TEXT_EXT.test(file.name)) return "text";
  return null;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error(`could not read ${file.name}`));
    r.readAsDataURL(file);
  });
}

/** Read a dropped, pasted or picked file. Throws with a message the user can act on. */
export async function readAttachment(file: File): Promise<ChatAttachment> {
  const kind = attachmentKind(file);
  if (kind === null) throw new Error(`${file.name}: only images (PNG, JPEG, WebP, GIF) and text files can be attached`);
  if (kind === "image") {
    if (file.size > MAX_IMAGE_BYTES) throw new Error(`${file.name} is larger than ${MAX_IMAGE_BYTES / 1048576} MB`);
    return { kind, name: file.name || "pasted image", mime: file.type, data: await readAsDataUrl(file) };
  }
  if (file.size > MAX_TEXT_BYTES) throw new Error(`${file.name} is larger than ${MAX_TEXT_BYTES / 1024} KB; attach a smaller part`);
  const text = await file.text();
  if (text.includes("\u0000")) throw new Error(`${file.name} looks like a binary file, not text`);
  return { kind, name: file.name, mime: file.type || "text/plain", data: text };
}

// The model choices of the Launch dialog. Pure.
import { tokensText } from "../bench/context";
import { modelBytes, type EngineLocalModel, type LibraryFile } from "../../lib/api";
import { bytes, quantOf } from "../../lib/format";
import { t } from "../../lib/i18n";

export interface ModelOption {
  id: string;
  name: string;
  disabled?: boolean;
}

/** The part suffix of a split GGUF file name ("-00001-of-00003"). */
const SPLIT = /-(\d{5})-of-(\d{5})(?=\.gguf$)/i;

/**
 * One choice per model in the library: the first part of a split model (the engine reads the
 * other parts itself), never another part or a projector (mmproj) file. The name drops the part
 * suffix and carries the quant and the size of all parts together.
 */
export function libraryChoices(files: LibraryFile[]): ModelOption[] {
  return files
    .filter((f) => {
      if (f.extra_shard || f.mmproj || /mmproj/i.test(f.file_name)) return false;
      const part = SPLIT.exec(f.file_name);
      return !part || Number(part[1]) <= 1;
    })
    .map((f) => {
      const split = SPLIT.exec(f.file_name);
      const parts = f.shards && f.shards > 1 ? f.shards : split ? Number(split[2]) : 1;
      const facts = [quantOf(f.file_name), bytes(modelBytes(f)), parts > 1 ? t("{parts} parts", { parts }) : null].filter(Boolean).join(", ");
      return { id: f.path, name: `${f.file_name.replace(SPLIT, "")} (${facts})` };
    });
}

/** An LM Studio model as the picker lists it: name, quant, size, trained context, loaded. */
export function lmsChoice(m: EngineLocalModel): string {
  const facts = [
    m.quantization,
    m.size_bytes ? bytes(m.size_bytes) : null,
    m.context_length ? t("{context_length} ctx", { context_length: tokensText(m.context_length) }) : null,
  ].filter(Boolean).join(", ");
  const name = m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id;
  return `${name}${facts ? `, ${facts}` : ""}${m.loaded ? t(", loaded") : ""}`;
}

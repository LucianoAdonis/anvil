// Small formatting helpers shared by pages.

/** File sizes, VRAM and RAM in one unit: binary, labelled as such (1 GiB = 1024 MiB = 1024³
 *  bytes). VRAM and RAM are sold in binary sizes (a 32 GiB card), so a file size reads straight
 *  against them. */
export function bytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export const GIB = 1024 ** 3;

/** GiB from bytes, as a number string without the unit ("31.8"). */
export function gib(n: number, digits = 1): string {
  return (n / GIB).toFixed(digits);
}

/** GiB from MiB (GPU memory is reported in MiB), as a number string without the unit. */
export function gibFromMib(mb: number, digits = 1): string {
  return (mb / 1024).toFixed(digits);
}

export function tps(n: number | null | undefined): string {
  return n == null || !Number.isFinite(n) ? "n/a" : n.toFixed(1);
}

export function seconds(n: number | null | undefined): string {
  return n == null || !Number.isFinite(n) ? "n/a" : `${n.toFixed(2)} s`;
}

export function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return JSON.stringify(e);
}

/** "0.3.31" becomes "v0.3.31"; build tags such as "b11541" stay as they are. */
export function version(v: string): string {
  return /^\d/.test(v) ? `v${v}` : v;
}

/** The quantization tag in a GGUF file name, such as Q4_K_M or UD-Q4_K_XL. */
export function quantOf(fileName: string): string | null {
  const m = fileName.match(/(?:UD-)?(?:IQ\d_[A-Z0-9_]+|Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32)/i);
  return m ? m[0].toUpperCase() : null;
}

/** Engine ids, as used in a quick launch's internal run name (`lmstudio-quick`). */
const QUICK_ENGINE_IDS = ["strata", "lmstudio", "llamacpp", "ollama", "openai", "koboldcpp", "llamafile", "llamaswap", "mlxlm", "vllm", "sglang", "tabbyapi", "textgen", "jan", "localai", "lemonade", "gpt4all", "msty", "basalt"];

export const QUICK_LAUNCH_LABEL = "Quick launch (default settings)";

/** Whether a run name, or a model id, is the internal name of a launch without a profile. */
export function isQuickLaunch(name: string | null | undefined): boolean {
  const m = /^([a-z]+)-quick$/.exec(name ?? "");
  return !!m && QUICK_ENGINE_IDS.includes(m[1]);
}

/**
 * A model id as people read it. LM Studio lists a model loaded by an older quick launch under
 * its run name ("lmstudio-quick"); that is never shown as if it were a model.
 */
export function modelName(id: string): string {
  return isQuickLaunch(id) ? QUICK_LAUNCH_LABEL : id;
}

/** A run's name as people read it: a profile name, or "Quick launch (default settings)". */
export function runName(key: string): string {
  return isQuickLaunch(key) ? QUICK_LAUNCH_LABEL : key;
}

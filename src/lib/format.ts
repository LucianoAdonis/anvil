// Small formatting helpers shared by pages.
import { getLang, msg, t } from "./i18n";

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
  const text = typeof e === "string" ? e : e instanceof Error ? e.message : String(JSON.stringify(e));
  // Rust's name for the kind of error; the sentence after it already says what is wrong.
  return networkError(text.replace(/^invalid input: /, ""));
}

const LOCAL = /^(?:localhost|127\.|\[::1\]|0\.0\.0\.0)/;

/**
 * Says what a failed request means and what to do, where Rust names the whole web address and the
 * library's own words. Keeps the server's name and the cause, which a problem report needs. Pure.
 */
function networkError(text: string): string {
  return text
    .replace(/(?:http error: )?error sending request for url \(https?:\/\/([^/)\s]+)[^)\s]*\)((?:: [^:]+)*)$/i, (_, host: string, causes: string) => {
      const why = causes.split(": ").pop()?.trim().slice(0, 80) ?? "";
      if (/timed out/i.test(causes)) return LOCAL.test(host) ? t("The engine at {host} took too long to answer. It may be busy.", { host }) : t("{host} took too long to answer. Try again in a moment.", { host });
      if (LOCAL.test(host)) return t("Nothing answers at {host}. The engine may have stopped.", { host });
      if (/^\d+\.\d+\.\d+\.\d+/.test(host)) return t("Could not reach {host}. Check that it is on and in the same network.", { host });
      return why ? t("Could not reach {host} ({why}). Check your internet connection and try again.", { host, why }) : t("Could not reach {host}. Check your internet connection and try again.", { host });
    })
    .replace(/(?:http error: )?https?:\/\/([^/\s]+)\S* returned (\d{3})\b[^:;]*$/i, (_, host: string, code: string) => {
      if (code === "429") return t("{host} has had too many requests from this connection ({code}). Try again in an hour.", { host, code });
      if (code === "404") return t("{host} does not have this file any more ({code}).", { host, code });
      if (Number(code) >= 500) return t("{host} has a problem right now ({code}). Try again later.", { host, code });
      if (code === "403") return t("{host} refused the request ({code}). A company network, a VPN or a filter can cause this.", { host, code });
      return t("{host} refused the request ({code}).", { host, code });
    });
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

export const QUICK_LAUNCH_LABEL = msg("Quick launch (default settings)");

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
  return isQuickLaunch(id) ? t(QUICK_LAUNCH_LABEL) : id;
}

/** A run's name as people read it: a profile name, or "Quick launch (default settings)". */
export function runName(key: string): string {
  return isQuickLaunch(key) ? t(QUICK_LAUNCH_LABEL) : key;
}

// Dates and numbers in the user's locale and time zone. Timestamps are stored as UTC RFC 3339;
// slicing the string showed the UTC day, a day late in the evening west of Greenwich.

/** The locale for display: the app's language, else the system's. */
export function locale(): string | undefined {
  const system = typeof navigator !== "undefined" ? navigator.language || undefined : undefined;
  // A system in the app's language says how its country writes numbers and dates; so does a system
  // in a language Anvil does not have, while the app is in English.
  const base = system?.toLowerCase().split("-")[0];
  return base === getLang() || (getLang() === "en" && base !== "es") ? system : getLang();
}

function parsed(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  // A date-only string ("2026-12-01") is a calendar day, not UTC midnight: keep the day.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00`) : new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "Dec 15, 2026" in the local zone and locale; the input as it is when it does not parse. */
export function date(iso: string | null | undefined, loc = locale()): string {
  const d = parsed(iso);
  return d ? new Intl.DateTimeFormat(loc, { dateStyle: "medium" }).format(d) : (iso ?? "");
}

/** "Dec 15, 2026, 10:30 PM" in the local zone and locale. */
export function dateTime(iso: string | null | undefined, loc = locale()): string {
  const d = parsed(iso);
  return d ? new Intl.DateTimeFormat(loc, { dateStyle: "medium", timeStyle: "short" }).format(d) : (iso ?? "");
}

/** A count with the locale's grouping ("32,768" or "32.768"). */
export function num(n: number | null | undefined, loc = locale(), digits?: number): string {
  if (n == null || !Number.isFinite(n)) return "n/a";
  return new Intl.NumberFormat(loc, digits == null ? undefined : { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}

/** Whole seconds, or minutes from two minutes up: hundredths say nothing about a coding task. */
export const taskTime = (s: number) => (s >= 120 ? t("{s} min", { s: (s / 60).toFixed(1) }) : `${Math.round(s)} s`);

/** "about $0.42", or "under $0.01" for an amount that would round to nothing. */
export const aboutUsd = (v: number) => (v > 0 && v < 0.005 ? t("under $0.01") : t("about ${v}", { v: v.toFixed(2) }));

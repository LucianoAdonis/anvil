// Texts the Rust side and the bundled data write in English: engine cards, tier descriptions,
// presence. They are looked up like any other text; the ones with a name or a number in them are
// recognised by the templates below. What has no translation (people's own reports, model notes
// from the online catalog) stays in English, and <FromData> says so to screen readers.
import type { ReactNode } from "react";
import { dataSentences, getLang, hasText, msg, t } from "./i18n";

/** The sentences the Rust side builds, as it writes them (presence.rs, builds.rs, catalog.rs). */
const TEMPLATES = [
  // engines::presence
  msg("The {name} window is open."),
  msg("The {name} window is closed, but the app keeps running in the background (tray)."),
  msg("Only LM Studio's headless service (llmster) is running; no window is open."),
  msg("{name} runs as a background service with no window."),
  msg("The {name} app is running."),
  msg("The {name} server answers at {url} with 1 model ready; each loads on its first request."),
  msg("The {name} server answers at {url} with {n} models ready; each loads on its first request."),
  msg("The {name} server answers at {url} but no model is loaded ({n} on disk)."),
  msg("Load one before chatting or benchmarking."),
  msg("The {name} server answers at {url} but no model is loaded."),
  msg("The {name} server answers at {url} but asks for an API key."),
  msg("Add it on the engine card."),
  msg("{name} is serving {models} at {url}."),
  msg("No {name} server answers on the ports Anvil checks."),
  msg("{name} is not running."),
  msg("{n} models loaded"),
  // engines::catalog
  msg("Any llama-server flag can be passed as a raw argument; {n} are built in."),
  // library::builds
  msg("{gb} GB is below the smallest {tier} tier; expect less than these reports."),
  msg("{gb} GB matches the {tier} tier."),
  msg("{gb} GB: the nearest tier below is {tier}; you have more headroom than these reports."),
  msg("Fully on the GPU: {model} at {quant} instead of {before}."),
  msg("Fully on the GPU: {model} ({quant})."),
  msg("With RAM offload: {model} at {quant} instead of {before}."),
  msg("With RAM offload: {model} ({quant})."),
  msg("{model} moves fully onto the GPU ({quant}): no more RAM offload."),
  msg("The same picks, with more room for context and parallel requests."),
  msg("Mixture of experts: keep attention and as many expert layers on the GPU as fit, the rest in RAM (llama.cpp --n-cpu-moe N, raise N until it loads; LM Studio: force expert weights onto the CPU)."),
  msg("About {percent}% of the file fits in GPU memory."),
  msg("Dense model: every token reads the part in RAM, so expect low single-digit speeds once much of it is offloaded."),
  // Short labels from both
  msg("Model loaded"), msg("Server on"), msg("Server on, no model"), msg("Needs an API key"),
  msg("App open, server off"), msg("In background, server off"), msg("Running, server off"), msg("Not running"),
  msg("community report"), msg("measured on Anvil's reference PC"), msg("community report and reference PC"),
  // engines::effective, the rows of "What the engine applied"
  msg("Context"), msg("Context per slot"), msg("Context per request"), msg("Parallel slots"), msg("GPU layers"), msg("GPU offload"),
  msg("Flash attention"), msg("KV cache"), msg("KV cache on the GPU"), msg("Batch"), msg("Physical batch"), msg("Threads"), msg("Batch threads"),
  msg("Experts per token"), msg("Draft model"), msg("Vision"), msg("GPU memory"),
  // data/models.json strengths and inputs
  msg("chat"), msg("coding"), msg("reasoning"), msg("tools"), msg("vision"), msg("text"), msg("image"), msg("audio"),
];

const compile = (texts: string[]) => texts.filter((x) => x.includes("{")).map((text) => {
  const names: string[] = [];
  const source = text.split(/(\{\w+\})/).map((part) => {
    if (!/^\{\w+\}$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    names.push(part.slice(1, -1));
    return "((?:(?!\\. ).)+?)"; // a value never spans two sentences
  }).join("");
  return { text, names, re: new RegExp(`^${source}$`) };
});

let compiled: { from: string[]; patterns: ReturnType<typeof compile>; seen: Map<string, string | null> } | null = null;
/** Built on first use and again after a language change; each text is worked out once. */
function current() {
  const from = dataSentences();
  if (compiled?.from !== from) compiled = { from, patterns: compile([...TEMPLATES, ...from]), seen: new Map() };
  return compiled!;
}

/** One sentence in the current language, or null when it has none. */
function sentence(text: string): string | null {
  if (hasText(text)) return t(text);
  for (const p of current().patterns) {
    const m = p.re.exec(text);
    // A value can be a text of its own, such as the name of a tier.
    if (m) return t(p.text, Object.fromEntries(p.names.map((n, i) => [n, t(m[i + 1])])));
  }
  return null;
}

/** A profile's trade-offs come as one sentence: "4 slots: ...; no GPU layers: ...". */
function clauses(text: string): string | null {
  const parts = text.replace(/\.$/, "").split(/; (?=(?:thinking|no GPU|expert|a draft|\d+|\S+ (?:context|cache))\b)/);
  const shown = parts.map((p) => sentence(p) ?? sentence(p[0].toLowerCase() + p.slice(1)));
  if (shown.some((p) => p == null)) return null;
  const line = shown.join("; ");
  return line[0].toUpperCase() + line.slice(1) + (text.endsWith(".") ? "." : "");
}

function work(text: string): string | null {
  const whole = sentence(text);
  if (whole != null) return whole;
  const parts = text.split(/(?<=\.) (?=\S)/).map(sentence);
  if (parts.length > 1 && parts.every((p) => p != null)) return parts.join(" ");
  return text ? clauses(text) : null;
}

function translated(text: string): string | null {
  if (getLang() === "en") return text;
  const { seen } = current();
  if (!seen.has(text)) seen.set(text, work(text));
  return seen.get(text) ?? null;
}

/** A text from the Rust side or the bundled data, in English when it has no translation. */
export const fromData = (text: string): string => translated(text) ?? text;

/** The same, marked as English for screen readers when it has no translation. */
export function FromData({ text, children }: { text: string; children?: (shown: string) => ReactNode }) {
  const shown = translated(text);
  const body = children ? children(shown ?? text) : shown ?? text;
  return shown == null ? <span lang="en">{body}</span> : <>{body}</>;
}

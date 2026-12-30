// The app's language. English is written in the code; a translation is a dictionary keyed by that
// English text (src/lib/es.ts), so a text without one shows in English instead of failing.
//
//   t("Download {name}", { name })          a text, with values put in
//   rich("Press {key} to send", { key: <kbd>Enter</kbd> })   the same, around elements
//   msg("Install an engine")                marks a constant for the dictionary; t() it when shown
//
// Always pass a whole sentence: word order differs between languages. i18n.test.ts fails when a
// text used here has no Spanish, or the Spanish lost a {value}.
//
// The choice belongs to this PC (localStorage), like the text size. "system" follows the
// computer's language. A component behind memo() calls useLang() to be drawn again on a change.
import { cloneElement, Fragment, createElement, isValidElement, useSyncExternalStore, type ReactNode } from "react";

export type Lang = "en" | "es";
export type LangChoice = "system" | Lang;

/** Each language in its own words, as people look for it. */
export const LANGUAGES: { id: Lang; label: string }[] = [
  { id: "en", label: "English" },
  { id: "es", label: "Español" },
];

/** A glossary entry in another language, by its id. */
export interface GlossaryWords {
  term: string;
  short: string;
  body: string[];
  example?: string;
}

const KEY = "anvil.language";
let choice: LangChoice = "system";
let lang: Lang = "en";
let words: Record<string, string> = {};
let terms: Record<string, GlossaryWords> = {};
let sentences: string[] = [];
const listeners = new Set<() => void>();

export function parseLangChoice(v: unknown): LangChoice {
  return v === "en" || v === "es" ? v : "system";
}

/** The language for a choice: "system" takes the first of the computer's languages Anvil has. */
export function resolveLang(c: LangChoice, system: readonly string[]): Lang {
  if (c !== "system") return c;
  for (const s of system) {
    const base = s.toLowerCase().split("-")[0];
    if (base === "es" || base === "en") return base;
  }
  return "en";
}

const systemLanguages = () => (navigator.languages?.length ? navigator.languages : [navigator.language ?? "en"]);

async function apply(next: LangChoice) {
  const to = resolveLang(next, systemLanguages());
  // Loaded only when needed, so an English start stays as small as it was.
  const [dict, entries, data] = to === "es"
    ? await Promise.all([import("./es").then((m) => m.ES), import("./esGlossary").then((m) => m.ES_GLOSSARY), import("./esData").then((m) => m.ES_DATA)])
    : [{}, {}, {}];
  choice = next;
  lang = to;
  words = { ...data, ...dict };
  sentences = Object.keys(data);
  terms = entries;
  document.documentElement.lang = to;
  listeners.forEach((l) => l());
}

/** Read the saved choice before the first frame. */
export async function initLang() {
  let saved: LangChoice = "system";
  try {
    saved = parseLangChoice(localStorage.getItem(KEY));
  } catch {
    // Storage can be off.
  }
  await apply(saved).catch(() => undefined);
}

export async function setLang(next: LangChoice) {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Storage can be off; the language still applies until Anvil closes.
  }
  await apply(next);
}

export const getLang = () => lang;
export const getLangChoice = () => choice;

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useLang = (): Lang => useSyncExternalStore(subscribe, getLang);
export const useLangChoice = (): LangChoice => useSyncExternalStore(subscribe, getLangChoice);

/** The glossary in this language; empty in English. */
export const glossaryWords = () => terms;

/** The sentences from the Rust side and the bundled data that have a translation; empty in English. */
export const dataSentences = () => sentences;

/** "Run##noun" is "Run" in English. The note after ## tells apart two uses of a word that
 *  another language writes differently ("Run" the button, "Run" the column). */
const plain = (text: string) => (text.includes("##") ? text.slice(0, text.indexOf("##")) : text);

export const msg = <T extends string>(text: T): T => text;

export function t(text: string, values?: Record<string, string | number>): string {
  const s = words[text] ?? plain(text);
  return values ? s.replace(/\{(\w+)\}/g, (all, k: string) => (k in values ? String(values[k]) : all)) : s;
}

/** Whether the current language has this text. Always true in English. */
export const hasText = (text: string) => lang === "en" || text in words;

export function rich(text: string, parts: Record<string, ReactNode>): ReactNode {
  const pieces = (words[text] ?? plain(text)).split(/\{(\w+)\}/);
  return createElement(Fragment, null, ...pieces.map((p, i) => {
    if (i % 2 === 0) return p;
    const part = p in parts ? parts[p] : `{${p}}`;
    return isValidElement(part) ? cloneElement(part, { key: i }) : part;
  }));
}

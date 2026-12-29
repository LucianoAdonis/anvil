// Theme: one store for the whole app.
//
// The user's choice ("system", "light" or "dark") and the theme on screen ("light" or "dark")
// are kept apart. The choice is what the UI shows and saves; "system" stays "system" and is
// never rewritten to the OS value. The resolved theme is what styles.css reads, through
// <html data-theme="light|dark">, so the dark palette is written once instead of once per
// media query. While the choice is "system" the store follows OS changes live.
//
// The choice is saved in settings (the source of truth) and cached in localStorage so the
// first frame already has the right colours, before settings come back from Rust.
import { msg } from "./i18n";
import { useSyncExternalStore } from "react";
import { api } from "./api";

export type ThemeChoice = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_CHOICES: { id: ThemeChoice; label: string; icon: "monitor" | "sun" | "moon" }[] = [
  { id: "system", label: msg("System"), icon: "monitor" },
  { id: "light", label: msg("Light"), icon: "sun" },
  { id: "dark", label: msg("Dark"), icon: "moon" },
];

const CACHE_KEY = "anvil.theme";
const QUERY = "(prefers-color-scheme: dark)";

let choice: ThemeChoice = "system";
const listeners = new Set<() => void>();

/** Anything that is not "light" or "dark" (empty, missing, unknown) means "system". */
export function parseTheme(value: unknown): ThemeChoice {
  return value === "light" || value === "dark" ? value : "system";
}

function media(): MediaQueryList | null {
  return typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null;
}

export function resolveTheme(c: ThemeChoice): ResolvedTheme {
  if (c !== "system") return c;
  return media()?.matches ? "dark" : "light";
}

function apply() {
  const root = document.documentElement;
  root.dataset.theme = resolveTheme(choice);
  root.dataset.themeChoice = choice;
}

function emit() {
  for (const l of listeners) l();
}

/** The choice, as shown in the UI. */
export function getTheme(): ThemeChoice {
  return choice;
}

/** Sets the choice for this window and paints it. Does not save; see `chooseTheme`. */
export function setTheme(next: ThemeChoice) {
  choice = parseTheme(next);
  try {
    localStorage.setItem(CACHE_KEY, choice);
  } catch {
    // Storage can be off; the choice still applies.
  }
  apply();
  emit();
}

/** Sets the choice and saves it in settings. A failed save keeps it for this session. */
export async function chooseTheme(next: ThemeChoice) {
  setTheme(next);
  try {
    const s = await api.settingsGet();
    if (s.theme !== next) await api.settingsSave({ ...s, theme: next });
  } catch {
    // The choice still applies for this session.
  }
}

export const nextTheme = (c: ThemeChoice): ThemeChoice => (c === "system" ? "light" : c === "light" ? "dark" : "system");

let started = false;

/** Call once before the first render: paints the cached choice and follows OS changes. */
export function initTheme() {
  if (started) return;
  started = true;
  let cached: string | null = null;
  try {
    cached = localStorage.getItem(CACHE_KEY);
  } catch {
    cached = null;
  }
  choice = parseTheme(cached);
  apply();
  const m = media();
  const onOs = () => {
    if (choice !== "system") return;
    apply();
    emit();
  };
  if (m?.addEventListener) m.addEventListener("change", onOs);
  else m?.addListener?.(onOs);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** The choice and the theme on screen, kept in sync for every component that reads them. */
export function useTheme(): { choice: ThemeChoice; resolved: ResolvedTheme } {
  const c = useSyncExternalStore(subscribe, getTheme, getTheme);
  // Resolved depends on the OS too; it is recomputed on every store emit (OS changes emit).
  const resolved = useSyncExternalStore(subscribe, () => resolveTheme(choice), () => resolveTheme(choice));
  return { choice: c, resolved };
}

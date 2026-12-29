// Keyboard shortcuts: one list, used by the shell's key handler, the cheat sheet and the
// command palette, so the three never disagree.

import { msg } from "./i18n";
export interface Shortcut {
  id: string;
  /** Display keys, one entry per key ("Ctrl", "K"). */
  keys: string[];
  label: string;
  group: "General" | "Go to" | "Editing" | "Chat";
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
export const MOD = IS_MAC ? "Cmd" : "Ctrl";

/** Pages reachable with Ctrl+1 to Ctrl+9, in sidebar order. */
export const NUMBERED_PAGES = ["home", "dashboard", "chat", "engines", "models", "discover", "builds", "profiles", "benchmarks"] as const;
const PAGE_LABEL: Record<string, string> = { builds: msg("What runs on my PC") };

export const SHORTCUTS: Shortcut[] = [
  { id: "palette", keys: [MOD, "K"], label: msg("Command palette: jump to a page, run an action, look up a term"), group: "General" },
  { id: "shortcuts", keys: ["?"], label: msg("Show this list"), group: "General" },
  { id: "glossary", keys: ["F1"], label: msg("Open the glossary"), group: "General" },
  { id: "theme", keys: [MOD, "Shift", "L"], label: msg("Switch theme (system, light, dark)"), group: "General" },
  { id: "text-size", keys: [MOD, "+", "-", "0"], label: msg("Larger text, smaller text, standard size"), group: "General" },
  { id: "toast", keys: ["F6"], label: msg("Jump to the newest notification's button (Undo, Run it)"), group: "General" },
  { id: "settings", keys: [MOD, ","], label: msg("Settings"), group: "Go to" },
  ...NUMBERED_PAGES.map((p, i) => ({ id: `page-${p}`, keys: [MOD, String(i + 1)], label: PAGE_LABEL[p] ?? p[0].toUpperCase() + p.slice(1), group: "Go to" as const })),
  { id: "escape", keys: ["Esc"], label: msg("Close a dialog, panel or popover"), group: "Editing" },
  { id: "save", keys: ["Enter"], label: msg("Save the form you are in (Profiles, Settings)"), group: "Editing" },
  { id: "profile-save", keys: [MOD, "S"], label: msg("Save the open profile (anywhere in the editor)"), group: "Editing" },
  { id: "profile-start", keys: [MOD, "Enter"], label: msg("Start the open profile"), group: "Editing" },
  { id: "chat-new", keys: [MOD, "Shift", "O"], label: msg("New chat"), group: "Chat" },
  { id: "chat-search", keys: [MOD, "Shift", "F"], label: msg("Search chats"), group: "Chat" },
  { id: "chat-regenerate", keys: [MOD, "Shift", "G"], label: msg("Regenerate the last reply"), group: "Chat" },
  { id: "chat-settings", keys: [MOD, "Shift", "S"], label: msg("Show or hide chat settings"), group: "Chat" },
  { id: "chat-focus", keys: [MOD, "Shift", "M"], label: msg("Focus mode: only the conversation"), group: "Chat" },
  { id: "chat-edit", keys: ["Up"], label: msg("Edit your last message (in an empty message box)"), group: "Chat" },
  { id: "chat-stop", keys: ["Esc"], label: msg("Stop the reply being written"), group: "Chat" },
];

export type ShortcutAction =
  | { type: "palette" }
  | { type: "shortcuts" }
  | { type: "glossary" }
  | { type: "theme" }
  | { type: "page"; page: string };

function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/** What a key press means, or null. "?" is ignored while typing in a field. */
export function matchShortcut(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "target">): ShortcutAction | null {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod && !e.altKey && key === "k") return { type: "palette" };
  if (mod && e.shiftKey && !e.altKey && key === "l") return { type: "theme" };
  if (mod && !e.shiftKey && !e.altKey && key === ",") return { type: "page", page: "settings" };
  if (mod && !e.shiftKey && !e.altKey && /^[1-9]$/.test(key)) return { type: "page", page: NUMBERED_PAGES[Number(key) - 1] };
  if (key === "F1") return { type: "glossary" };
  if (key === "?" && !mod && !e.altKey && !typingIn(e.target)) return { type: "shortcuts" };
  return null;
}

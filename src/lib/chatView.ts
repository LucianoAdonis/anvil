// How the Chat page shows things: titles (never a file path), model names, avatars, hard line
// breaks for your own messages, and the layout choices it remembers. Pure functions, tested in
// chatView.test.ts. The Rust side has the same title rules (anvil-core chats::display_title).
import { isQuickLaunch, QUICK_LAUNCH_LABEL } from "./format";
import type { ChatAvatar, ChatAvatars } from "./api";

const MODEL_EXT = /\.(gguf|safetensors|bin|ggml)$/i;

/** Whether a title is really a file path or a model file name (older builds named chats so). */
export function looksLikePath(t: string): boolean {
  const s = t.trim();
  return s.includes("\\") || (s.includes("/") && !s.includes(" ")) || MODEL_EXT.test(s);
}

/** The last part of a model path or id, without extension or shard suffix. */
export function modelLabel(id: string | null | undefined): string {
  if (!id) return "";
  if (isQuickLaunch(id)) return QUICK_LAUNCH_LABEL;
  const trimmed = id.trim().replace(/[\\/]+$/, "");
  let base = trimmed.split(/[\\/]/).pop() ?? "";
  base = base.replace(MODEL_EXT, "").replace(/-\d{5}-of-\d{5}$/, "");
  return base || trimmed;
}

/** The title to show: a path-like title becomes the model's short name; whitespace collapsed. */
export function displayTitle(title: string): string {
  const t = looksLikePath(title) ? modelLabel(title) : title;
  const clean = t.split(/\s+/).filter(Boolean).join(" ");
  return clean || "New chat";
}

const BLOCK_START = /^\s*([-*+]\s|\d+[.)]\s|#{1,6}\s|>|\||```|~~~)/;

/**
 * Markdown joins single newlines into one paragraph. In your own messages a newline is meant,
 * so it becomes a hard break, except inside fenced code blocks.
 */
export function hardBreaks(text: string): string {
  let inFence = false;
  return text
    .split("\n")
    .map((line, i, all) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      const next = all[i + 1];
      if (inFence || next === undefined || line.trim() === "" || next.trim() === "") return line;
      // A break before a list item, heading, quote, table row or fence would show as a stray "\".
      if (BLOCK_START.test(next) || /^\s*(#{1,6}\s|\|)/.test(line) || /\\$/.test(line)) return line;
      return `${line.replace(/\s+$/, "")}\\`;
    })
    .join("\n");
}

export const DEFAULT_AVATAR: ChatAvatar = { kind: "default", text: "", color: "", image: "" };
export const DEFAULT_AVATARS: ChatAvatars = { user: DEFAULT_AVATAR, assistant: DEFAULT_AVATAR };

/** The avatars a chat shows: each side from the chat's override unless it is "default", else the app's. */
export function resolveAvatars(app: ChatAvatars | null | undefined, chat: ChatAvatars | null | undefined): ChatAvatars {
  const pick = (side: "user" | "assistant"): ChatAvatar => {
    const c = chat?.[side];
    if (c && c.kind !== "default") return c;
    return app?.[side] ?? DEFAULT_AVATAR;
  };
  return { user: pick("user"), assistant: pick("assistant") };
}

/** Black or white text, whichever reads better on a #rrggbb background. */
export function textOn(hex: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return "#ffffff";
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? "#15191e" : "#ffffff";
}

// ---- Layout choices the Chat page remembers (localStorage, per PC) ----

export const LAST_CHAT_KEY = "anvil.chat.last";
export const FOCUS_KEY = "anvil.chat.focus";
export const HEADER_KEY = "anvil.chat.header";

/** Controls in the chat's title bar that can be hidden. */
export interface HeaderControls {
  engine: boolean;
  model: boolean;
  library: boolean;
  settings: boolean;
}

export const DEFAULT_HEADER: HeaderControls = { engine: true, model: true, library: true, settings: true };

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch { /* storage unavailable: the choice lasts this session */ }
}

export const lastChat = {
  get: (): string | null => read(LAST_CHAT_KEY),
  set: (id: string | null) => write(LAST_CHAT_KEY, id),
};

export const focusMode = {
  get: (): boolean => read(FOCUS_KEY) === "1",
  set: (on: boolean) => write(FOCUS_KEY, on ? "1" : "0"),
};

export const headerControls = {
  get: (): HeaderControls => {
    try {
      const v = JSON.parse(read(HEADER_KEY) ?? "null");
      if (v && typeof v === "object") return { ...DEFAULT_HEADER, ...Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "boolean")) };
    } catch { /* not JSON */ }
    return DEFAULT_HEADER;
  },
  set: (c: HeaderControls) => write(HEADER_KEY, JSON.stringify(c)),
};

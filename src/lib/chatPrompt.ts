// What the Chat page sends: settings resolved chat over folder over defaults, memories folded
// into the system prompt, attachments turned into OpenAI content parts, and history trimmed to
// the engine's context. Pure functions, tested in chatPrompt.test.ts.
import { locale } from "./format";
import { t } from "./i18n";
import type { ChatMemory, ContextBreakdown, ChatSettings, ContentPart, RichMessage, StoredMessage, Thinking } from "./api";

export interface EffectiveSettings {
  engine_url: string | null;
  model: string | null;
  system_prompt: string;
  temperature: number | null;
  thinking: Thinking;
  max_tokens: number;
  /** The chat or its folder sets `max_tokens`; false or absent: it is only the default. */
  max_tokens_set?: boolean;
  history: number | null;
  use_memories: boolean;
}

export const DEFAULT_MAX_TOKENS = 4096;
/** A rough cost per attached image; real costs depend on the model's vision encoder. */
export const IMAGE_TOKENS = 800;

function pick<T>(...values: (T | null | undefined)[]): T | null {
  for (const v of values) if (v !== null && v !== undefined) return v;
  return null;
}

/** Chat settings win, then the folder's, then the defaults (thinking off, 4096 tokens, all history). */
export function effectiveSettings(chat: ChatSettings, folder?: ChatSettings | null): EffectiveSettings {
  const f = folder ?? {};
  return {
    engine_url: pick(chat.engine_url, f.engine_url),
    model: pick(chat.model, f.model),
    system_prompt: pick(chat.system_prompt, f.system_prompt) ?? "",
    temperature: pick(chat.temperature, f.temperature),
    thinking: pick(chat.thinking, f.thinking) ?? "off",
    max_tokens: pick(chat.max_tokens, f.max_tokens) ?? DEFAULT_MAX_TOKENS,
    max_tokens_set: pick(chat.max_tokens, f.max_tokens) !== null,
    history: pick(chat.history, f.history),
    use_memories: pick(chat.use_memories, f.use_memories) ?? true,
  };
}

/** Enabled memories for a chat: the global ones and those of its folder. */
export function activeMemories(memories: ChatMemory[], folderId: string | null): ChatMemory[] {
  return memories.filter((m) => m.enabled && (m.folder_id === null || m.folder_id === folderId));
}

/** The system prompt with memories appended as a short list. Empty when there is neither. */
export function composeSystemPrompt(base: string, memories: ChatMemory[]): string {
  const parts: string[] = [];
  if (base.trim()) parts.push(base.trim());
  if (memories.length > 0) {
    parts.push(["Notes the user asked you to remember:", ...memories.map((m) => `- ${m.text.trim().replace(/\n/g, "\n  ")}`)].join("\n"));
  }
  return parts.join("\n\n");
}

/**
 * Tokens kept free for the reply while deciding what fits. The default for long contexts would
 * fill a small one (4096 tokens is all an engine such as Ollama may load a model with) and leave
 * no room to ask anything, so it gives way; a number someone chose does so only at the end.
 */
export function replyReserve(s: Pick<EffectiveSettings, "max_tokens" | "max_tokens_set">, context: number | null): number {
  return context === null ? s.max_tokens : Math.min(s.max_tokens, Math.floor(context * (s.max_tokens_set ? 0.75 : 1 / 3)));
}

/** About four characters per token: a planning estimate, not the engine's tokenizer. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** The text a message sends: text attachments first, as fenced blocks, then what the user typed. */
export function messageText(m: Pick<StoredMessage, "content" | "attachments">): string {
  const files = m.attachments.filter((a) => a.kind === "text");
  if (files.length === 0) return m.content;
  // The parts of a folder come with their own headings, and often hold fences themselves.
  const blocks = files.map((a) => a.from_folder ? `${a.data}\n\n--- end of the files ---` : `Attached file ${a.name}:\n\`\`\`\n${a.data.replace(/\n$/, "")}\n\`\`\``);
  return [...blocks, m.content].filter((s) => s.trim() !== "").join("\n\n");
}

/** Width times height of a PNG or JPEG data URL, from its first bytes; null when they do not say. */
function pixels(url: string): number | null {
  const base64 = /^data:image\/(?:png|jpeg);base64,([^]{0,4096})/.exec(url)?.[1];
  if (!base64) return null;
  let b: string;
  try {
    b = atob(base64.slice(0, base64.length - (base64.length % 4)));
  } catch {
    return null;
  }
  const u16 = (i: number) => b.charCodeAt(i) * 256 + b.charCodeAt(i + 1);
  if (b.startsWith("\x89PNG")) return (u16(16) * 65536 + u16(18)) * (u16(20) * 65536 + u16(22)) || null;
  // JPEG: skip its parts until the one that holds the size.
  for (let i = 2; i + 9 < b.length && b.charCodeAt(i) === 0xff; i += 2 + u16(i + 2)) {
    const part = b.charCodeAt(i + 1);
    if (part >= 0xc0 && part <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(part)) return u16(i + 5) * u16(i + 7);
  }
  return null;
}

/** About one token for each 32 by 32 pixels, up to a page of a scan: engines shrink larger ones. */
export function imageTokens(url: string): number {
  const n = pixels(url);
  return n === null ? IMAGE_TOKENS : Math.round(Math.min(1400, Math.max(IMAGE_TOKENS, n / 1024)));
}

export function messageTokens(m: Pick<StoredMessage, "content" | "attachments">): number {
  return estimateTokens(messageText(m)) + m.attachments.reduce((n, a) => n + (a.kind === "image" ? imageTokens(a.data) : 0), 0) + 4;
}

/** Tool results of replies older than the newest one with tools are cut to this many characters. */
export const OLD_RESULT_CHARS = 300;

/** A reply's stored tool turns as they are sent again: tool results cut short when `shorten`. */
export function replayTurns(turns: unknown[], shorten: boolean): RichMessage[] {
  return turns.map((t) => {
    const m = t as { role?: string; content?: unknown };
    if (shorten && m.role === "tool" && typeof m.content === "string" && m.content.length > OLD_RESULT_CHARS) {
      return { ...m, content: `${m.content.slice(0, OLD_RESULT_CHARS)} [earlier result shortened]` } as unknown as RichMessage;
    }
    return t as RichMessage;
  });
}

function turnsTokens(turns: RichMessage[]): number {
  return turns.reduce((n, t) => n + estimateTokens(JSON.stringify(t)) + 4, 0);
}

/** A stored message as the engine gets it: plain text, or content parts when it has images. */
export function toRich(m: StoredMessage): RichMessage {
  const text = messageText(m);
  const images = m.attachments.filter((a) => a.kind === "image");
  if (m.role !== "user" || images.length === 0) return { role: m.role, content: text };
  const parts: ContentPart[] = [];
  if (text.trim()) parts.push({ type: "text", text });
  for (const img of images) parts.push({ type: "image_url", image_url: { url: img.data } });
  return { role: "user", content: parts };
}

/**
 * Trimming moves the start of what is sent in steps of this share of the budget, never one
 * message at a time. Between steps the start of the prompt stays byte-identical turn after
 * turn, so the engine's prompt cache is reused instead of re-reading the whole history.
 */
export const TRIM_STEP = 0.4;

/**
 * The first message to send: the smallest stable cut point at or after `minStart`. Cut points
 * fall where the running total of `costs` (from the first message) crosses each multiple of
 * `step`, so they depend only on messages that are already fixed and do not move as the
 * conversation grows. Falls back to `minStart` when no cut point is left before the newest
 * message.
 */
export function stableStart(costs: number[], minStart: number, step: number): number {
  if (minStart <= 0 || !(step > 0) || !Number.isFinite(step)) return minStart;
  let total = 0;
  let next = step;
  for (let i = 0; i < costs.length - 1; i++) {
    total += costs[i];
    if (total >= next) {
      if (i + 1 >= minStart) return i + 1;
      while (total >= next) next += step;
    }
  }
  return minStart;
}

/** Share of the room for a document that is really filled: the token count is an estimate, and
 *  the next questions need room before the document has to be left out. */
const DOCUMENT_SHARE = 0.7;

/**
 * How many characters of the attached text at `index` fit in `context` with the reply, the system
 * prompt and the rest of the message; null when the context is not known. Pure.
 */
export function roomForAttachment(draft: Pick<StoredMessage, "content" | "attachments">, index: number, s: EffectiveSettings, memories: ChatMemory[], context: number | null): number | null {
  if (context === null) return null;
  const system = composeSystemPrompt(s.system_prompt, s.use_memories ? memories : []);
  const rest = { ...draft, attachments: draft.attachments.map((a, i) => (i === index ? { ...a, data: "" } : a)) };
  const tokens = context - replyReserve(s, context) - (system ? estimateTokens(system) + 4 : 0) - messageTokens(rest);
  return Math.max(0, Math.floor(tokens * DOCUMENT_SHARE) * 4);
}

export interface RequestPlan {
  messages: RichMessage[];
  /** What the prompt is made of (estimates). */
  breakdown: ContextBreakdown;
  /** Estimated prompt tokens of what is sent (system prompt included). */
  promptTokens: number;
  /** Estimated tokens of the whole conversation, as if all of it were sent. */
  conversationTokens: number;
  /** Conversation messages left out (oldest first). */
  dropped: number;
  /** Names of the files attached to the messages left out, which the model no longer sees. */
  droppedFiles: string[];
  /** Even the newest message plus the reply budget does not fit the context. */
  overflow: boolean;
  /** Most tokens the reply may take: what was asked for, or what the prompt leaves of the context. */
  replyTokens: number;
  /** Of those, the tokens kept free whatever the conversation grows to. */
  reserve: number;
}

/**
 * The messages to send for a conversation that ends with the user's newest message.
 * Assistant messages that failed or are empty are skipped. `history` keeps only the last N
 * messages; a known `context` drops the oldest until the prompt plus the room for a reply fits,
 * moving the cut in steps (`TRIM_STEP`) so the engine's prompt cache keeps working.
 * The newest message is always sent.
 */
export function planRequest(conversation: StoredMessage[], s: EffectiveSettings, memories: ChatMemory[], context: number | null, opts: { toolTurns?: boolean } = {}): RequestPlan {
  const usable = conversation.filter((m) => m.role === "user" || (!m.error && m.content.trim() !== ""));
  const system = composeSystemPrompt(s.system_prompt, s.use_memories ? memories : []);
  const systemTokens = system ? estimateTokens(system) + 4 : 0;
  const baseSystem = s.system_prompt.trim() ? estimateTokens(s.system_prompt.trim()) + 4 : 0;
  // For a tool run, replies made with tools are sent with their tool turns, so the model still
  // has what its tools returned; only the newest such reply keeps its results whole.
  let newestWithTurns = -1;
  if (opts.toolTurns) usable.forEach((m, i) => { if (m.role === "assistant" && (m.tool_turns?.length ?? 0) > 0) newestWithTurns = i; });
  const sent: (RichMessage[] | null)[] = usable.map((m, i) =>
    opts.toolTurns && m.role === "assistant" && (m.tool_turns?.length ?? 0) > 0 ? replayTurns(m.tool_turns ?? [], i !== newestWithTurns) : null,
  );
  const costs = usable.map((m, i) => { const t = sent[i]; return t ? turnsTokens(t) : messageTokens(m); });
  const conversationTokens = systemTokens + costs.reduce((a, b) => a + b, 0);

  let start = 0;
  if (s.history !== null && s.history > 0) start = Math.max(0, usable.length - s.history);
  const reserve = replyReserve(s, context);
  const budget = context !== null ? context - reserve - systemTokens : Infinity;
  let used = costs.slice(start).reduce((a, b) => a + b, 0);
  let minStart = start;
  let fit = used;
  while (fit > budget && minStart < usable.length - 1) {
    fit -= costs[minStart];
    minStart++;
  }
  if (minStart > start) {
    const cut = Math.max(minStart, stableStart(costs, minStart, budget * TRIM_STEP));
    for (; start < cut; start++) used -= costs[start];
  }
  // Never start on an assistant reply: the engine expects the user to speak first.
  while (start < usable.length - 1 && usable[start].role === "assistant") {
    used -= costs[start];
    start++;
  }
  const kept = usable.slice(start);
  const messages: RichMessage[] = [];
  if (system) messages.push({ role: "system", content: system });
  kept.forEach((m, i) => { const t = sent[start + i]; if (t) messages.push(...t); else messages.push(toRich(m)); });
  const newest = costs.length > 0 ? costs[costs.length - 1] : 0;
  return {
    messages,
    breakdown: { system: Math.min(baseSystem, systemTokens), memories: Math.max(0, systemTokens - baseSystem), history: Math.max(0, used - newest), newest, dropped: start },
    promptTokens: systemTokens + used,
    conversationTokens,
    dropped: start,
    droppedFiles: usable.slice(0, start).flatMap((m) => m.attachments.filter((a) => !a.from_folder).map((a) => a.name)),
    overflow: used > budget,
    // The prompt is an estimate, and some engines refuse a prompt and a reply that pass the context together.
    replyTokens: context === null ? s.max_tokens : Math.max(reserve, Math.min(s.max_tokens, Math.floor(context - (systemTokens + used) * 1.25))),
    reserve,
  };
}

/** A chat title from the first user message (the Rust side uses the same rule). */
export function titleFrom(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
  const clean = line.split(/\s+/).filter(Boolean).join(" ");
  if (!clean) return "New chat";
  if (clean.length <= 60) return clean;
  const cut = clean.slice(0, 60);
  const space = cut.lastIndexOf(" ");
  return `${(space > 30 ? cut.slice(0, space) : cut).trimEnd()}...`;
}

export function newId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** "just now", "5 min", "3 h", "Mon 14", "12 Nov" for the chat list. */
export function shortWhen(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const s = (now.getTime() - at.getTime()) / 1000;
  if (s < 60) return t("just now");
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) return at.toLocaleDateString(locale(), { weekday: "short", day: "numeric" });
  return at.toLocaleDateString(locale(), { day: "numeric", month: "short" });
}

// Chat presets ("setups") and the Chat settings that are not part of what is sent to the
// model: reading pace, suggested replies, top_p and the context hint. Pure functions, tested in
// chatPresets.test.ts. Presets are stored by anvil-core chat_presets.rs.
import type { ChatDefaults, ChatPreset, ChatPresetSettings, ChatSettings, ChatTools, Delivery, RichMessage, SuggestOptions } from "./api";
import { normalPace } from "./chatPace";
import { normalDelivery } from "./chatDelivery";
import { msg, t } from "./i18n";

export const NO_DEFAULTS: ChatDefaults = { pace: null, suggestions: false, suggest_send: false, new_chat_preset: null };

/** Suggested replies when nothing says otherwise: three short, varied ones. */
export const SUGGEST_DEFAULTS: SuggestOptions = { count: 3, length: "short", style: "varied", instruction: "" };
export const MIN_SUGGEST = 2;
export const MAX_SUGGEST = 8;
/** Suggestions kept on one reply: a full set plus one "More" (anvil-core MAX_SUGGESTIONS). */
export const MAX_KEPT_SUGGESTIONS = 2 * MAX_SUGGEST;

export const SUGGEST_LENGTHS: { value: SuggestOptions["length"]; label: string }[] = [
  { value: "short", label: msg("Short phrases") },
  { value: "sentence", label: msg("Full sentences") },
  { value: "mixed", label: msg("Mixed") },
];

export const SUGGEST_STYLES: { value: SuggestOptions["style"]; label: string; hint: string }[] = [
  { value: "varied", label: msg("Varied"), hint: msg("a follow-up question, going deeper, a change of direction") },
  { value: "questions", label: msg("Questions"), hint: msg("every one a question to ask") },
  { value: "actions", label: msg("Requests and decisions"), hint: msg("things to ask for or decide, not questions") },
  { value: "in_character", label: msg("In character"), hint: msg("your side of a story or roleplay: what you say or do next") },
];

/** Suggestion options from settings with every field in range. */
export function normalSuggestOptions(o: Partial<SuggestOptions> | null | undefined): SuggestOptions {
  const n = typeof o?.count === "number" && Number.isFinite(o.count) ? Math.round(o.count) : SUGGEST_DEFAULTS.count;
  return {
    count: Math.min(MAX_SUGGEST, Math.max(MIN_SUGGEST, n)),
    length: SUGGEST_LENGTHS.some((l) => l.value === o?.length) ? (o!.length as SuggestOptions["length"]) : SUGGEST_DEFAULTS.length,
    style: SUGGEST_STYLES.some((l) => l.value === o?.style) ? (o!.style as SuggestOptions["style"]) : SUGGEST_DEFAULTS.style,
    instruction: typeof o?.instruction === "string" ? o.instruction.slice(0, 500) : "",
  };
}

export interface ChatExtras {
  /** Reading pace in tokens per second (0: off). */
  pace: number;
  /** Whole-message delivery, or null to stream (at `pace`). */
  delivery: Delivery | null;
  suggestions: boolean;
  suggest_send: boolean;
  suggest_options: SuggestOptions;
  top_p: number | null;
  context_hint: number | null;
}

function pick<T>(...values: (T | null | undefined)[]): T | null {
  for (const v of values) if (v !== null && v !== undefined) return v;
  return null;
}

/** Chat over folder over the app defaults. */
export function effectiveExtras(chat: ChatSettings, folder?: ChatSettings | null, defaults?: ChatDefaults | null): ChatExtras {
  const f = folder ?? {};
  const d = defaults ?? NO_DEFAULTS;
  return {
    pace: normalPace(pick(chat.pace, f.pace, d.pace)),
    delivery: normalDelivery(pick(chat.delivery, f.delivery, d.delivery)),
    suggestions: pick(chat.suggestions, f.suggestions) ?? d.suggestions,
    suggest_send: pick(chat.suggest_send, f.suggest_send) ?? d.suggest_send,
    suggest_options: normalSuggestOptions(pick(chat.suggest_options, f.suggest_options, d.suggest_options)),
    top_p: pick(chat.top_p, f.top_p),
    context_hint: pick(chat.context_hint, f.context_hint),
  };
}

/**
 * The chat settings after applying a preset: every field the preset sets replaces the chat's,
 * fields it leaves out are reset to inherit, so presets do not pile up. Engine, model, history,
 * memories, avatars and the chosen tool servers are kept.
 */
export function applyPreset(settings: ChatSettings, preset: ChatPreset): ChatSettings {
  const p = preset.settings;
  let tools: ChatTools | null | undefined = settings.tools;
  if (p.tools != null) tools = { ...(settings.tools ?? { servers: [], skill: null, max_steps: null }), enabled: p.tools } as ChatTools;
  return {
    ...settings,
    system_prompt: p.system_prompt ?? null,
    temperature: p.temperature ?? null,
    top_p: p.top_p ?? null,
    thinking: p.thinking ?? null,
    max_tokens: p.max_tokens ?? null,
    context_hint: p.context_hint ?? null,
    pace: p.pace ?? null,
    delivery: p.delivery ?? null,
    suggestions: p.suggestions ?? null,
    suggest_options: p.suggest_options ?? null,
    tools,
    preset: preset.id,
  };
}

/** A preset made from a chat's own settings ("Save as preset"). Empty fields stay unset. */
export function presetFromSettings(settings: ChatSettings, name: string, description = ""): ChatPreset {
  const s: ChatPresetSettings = {
    system_prompt: settings.system_prompt?.trim() ? settings.system_prompt : null,
    temperature: settings.temperature ?? null,
    top_p: settings.top_p ?? null,
    thinking: settings.thinking ?? null,
    max_tokens: settings.max_tokens ?? null,
    context_hint: settings.context_hint ?? null,
    pace: settings.pace ?? null,
    suggestions: settings.suggestions ?? null,
    tools: settings.tools ? !!settings.tools.enabled : null,
    ...(settings.delivery ? { delivery: settings.delivery } : {}),
    ...(settings.suggest_options ? { suggest_options: settings.suggest_options } : {}),
  };
  return { id: "", name: name.trim(), description: description.trim(), settings: s, builtin: false, created_at: "", updated_at: "" };
}

/** Whether a chat still has exactly what its preset set (so the picker can show it as chosen). */
export function matchesPreset(settings: ChatSettings, preset: ChatPreset): boolean {
  const applied = applyPreset(settings, preset);
  const keys: (keyof ChatSettings)[] = ["system_prompt", "temperature", "top_p", "thinking", "max_tokens", "context_hint", "pace", "suggestions", "delivery", "suggest_options"];
  const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
  if (!keys.every((k) => same(settings[k] ?? null, applied[k] ?? null))) return false;
  return preset.settings.tools == null || !!settings.tools?.enabled === preset.settings.tools;
}

/** One line on what a preset does, for the picker. */
export function presetSummary(p: ChatPresetSettings): string {
  const parts: string[] = [];
  if (p.thinking === "on") parts.push("thinking on");
  if (p.temperature != null) parts.push(t("temp {temperature}", { temperature: p.temperature }));
  if (p.delivery?.mode === "whole") parts.push(p.delivery.split ? t("whole messages by paragraph") : t("whole messages after a delay"));
  else if (p.pace) parts.push(t("{pace} tok/s pace", { pace: p.pace }));
  if (p.suggestions) parts.push(p.suggest_options ? t("{count} suggested replies", { count: p.suggest_options.count }) : t("suggested replies"));
  if (p.tools) parts.push("tools");
  if (p.context_hint) parts.push(t("{context_hint}K context", { context_hint: Math.round(p.context_hint / 1024) }));
  return parts.join(", ");
}

/** The conversation for a suggestion request: text only (images are not needed to suggest). */
export function textOnly(messages: RichMessage[]): RichMessage[] {
  return messages.map((m) => (typeof m.content === "string" ? m : { role: m.role, content: m.content.filter((p) => p.type === "text").map((p) => (p.type === "text" ? p.text : "")).join("\n") }));
}

/** Earlier suggestions plus new ones from "More": no duplicates (ignoring case), at most 16. */
export function mergeSuggestions(have: string[], more: string[]): string[] {
  const out = [...have];
  for (const s of more) if (!out.some((x) => x.trim().toLowerCase() === s.trim().toLowerCase())) out.push(s);
  return out.slice(0, MAX_KEPT_SUGGESTIONS);
}

/** Suggestions from a finished `chat_suggest` job: a JSON array of strings, else none. */
export function parseSuggestionValue(value: string | null): string[] {
  try {
    const v = JSON.parse(value ?? "null");
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, MAX_KEPT_SUGGESTIONS);
  } catch { /* not a list */ }
  return [];
}

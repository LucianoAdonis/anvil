// Chat presets ("setups") and the Chat settings that are not part of what is sent to the
// model: reading pace, suggested replies, top_p and the context hint. Pure functions, tested in
// chatPresets.test.ts. Presets are stored by anvil-core chat_presets.rs.
import type { ChatDefaults, ChatPreset, ChatPresetSettings, ChatSettings, ChatTools, RichMessage } from "./api";
import { normalPace } from "./chatPace";

export const NO_DEFAULTS: ChatDefaults = { pace: null, suggestions: false, suggest_send: false, new_chat_preset: null };

export interface ChatExtras {
  /** Reading pace in tokens per second (0: off). */
  pace: number;
  suggestions: boolean;
  suggest_send: boolean;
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
    suggestions: pick(chat.suggestions, f.suggestions) ?? d.suggestions,
    suggest_send: pick(chat.suggest_send, f.suggest_send) ?? d.suggest_send,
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
    suggestions: p.suggestions ?? null,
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
  };
  return { id: "", name: name.trim(), description: description.trim(), settings: s, builtin: false, created_at: "", updated_at: "" };
}

/** Whether a chat still has exactly what its preset set (so the picker can show it as chosen). */
export function matchesPreset(settings: ChatSettings, preset: ChatPreset): boolean {
  const applied = applyPreset(settings, preset);
  const keys: (keyof ChatSettings)[] = ["system_prompt", "temperature", "top_p", "thinking", "max_tokens", "context_hint", "pace", "suggestions"];
  if (!keys.every((k) => (settings[k] ?? null) === (applied[k] ?? null))) return false;
  return preset.settings.tools == null || !!settings.tools?.enabled === preset.settings.tools;
}

/** One line on what a preset does, for the picker. */
export function presetSummary(p: ChatPresetSettings): string {
  const parts: string[] = [];
  if (p.thinking === "on") parts.push("thinking on");
  if (p.temperature != null) parts.push(`temp ${p.temperature}`);
  if (p.pace) parts.push(`${p.pace} tok/s pace`);
  if (p.suggestions) parts.push("suggested replies");
  if (p.tools) parts.push("tools");
  if (p.context_hint) parts.push(`${Math.round(p.context_hint / 1024)}K context`);
  return parts.join(", ");
}

/** The conversation for a suggestion request: text only (images are not needed to suggest). */
export function textOnly(messages: RichMessage[]): RichMessage[] {
  return messages.map((m) => (typeof m.content === "string" ? m : { role: m.role, content: m.content.filter((p) => p.type === "text").map((p) => (p.type === "text" ? p.text : "")).join("\n") }));
}

/** Suggestions from a finished `chat_suggest` job: a JSON array of strings, else none. */
export function parseSuggestionValue(value: string | null): string[] {
  try {
    const v = JSON.parse(value ?? "null");
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, 5);
  } catch { /* not a list */ }
  return [];
}

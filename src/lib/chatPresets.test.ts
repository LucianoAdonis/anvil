import { describe, expect, it } from "vitest";
import type { ChatPreset } from "./api";
import { applyPreset, effectiveExtras, matchesPreset, parseSuggestionValue, presetFromSettings, presetSummary, textOnly } from "./chatPresets";

const story: ChatPreset = {
  id: "story", name: "Roleplay and story", description: "", builtin: true, created_at: "", updated_at: "",
  settings: { system_prompt: "Tell stories.", temperature: 1, top_p: 0.95, thinking: "off", max_tokens: 1024, context_hint: 16384, pace: 8, suggestions: true, tools: false },
};

describe("chat presets", () => {
  it("apply replaces what the preset sets, resets the rest and keeps model and tools servers", () => {
    const before = { model: "m1", engine_url: "http://x", history: 8, system_prompt: "old", suggest_send: true, tools: { enabled: true, servers: ["fetch"], skill: null } };
    const s = applyPreset(before, story);
    expect(s).toMatchObject({ model: "m1", engine_url: "http://x", history: 8, system_prompt: "Tell stories.", pace: 8, suggestions: true, preset: "story", suggest_send: true });
    expect(s.tools).toEqual({ enabled: false, servers: ["fetch"], skill: null });
    const quick = applyPreset(s, { ...story, id: "quick", settings: { temperature: 0.7 } });
    expect(quick).toMatchObject({ system_prompt: null, pace: null, suggestions: null, temperature: 0.7, preset: "quick" });
    expect(quick.tools?.enabled).toBe(false);
  });

  it("knows when a chat still matches its preset", () => {
    const s = applyPreset({}, story);
    expect(matchesPreset(s, story)).toBe(true);
    expect(matchesPreset({ ...s, temperature: 0.3 }, story)).toBe(false);
    expect(matchesPreset({ ...s, tools: { enabled: true, servers: [], skill: null } }, story)).toBe(false);
  });

  it("saves the current setup as a preset", () => {
    const p = presetFromSettings({ system_prompt: "  ", temperature: 0.4, pace: 15, tools: { enabled: true, servers: [], skill: null }, model: "m" }, "  Mine ");
    expect(p).toMatchObject({ id: "", name: "Mine", builtin: false });
    expect(p.settings).toEqual({ system_prompt: null, temperature: 0.4, top_p: null, thinking: null, max_tokens: null, context_hint: null, pace: 15, suggestions: null, tools: true });
    expect(presetSummary(story.settings)).toBe("temp 1, 8 tok/s pace, suggested replies, 16K context");
  });

  it("resolves chat over folder over app defaults", () => {
    const d = { pace: 15, suggestions: true, suggest_send: false, new_chat_preset: null };
    expect(effectiveExtras({}, null, d)).toEqual({ pace: 15, suggestions: true, suggest_send: false, top_p: null, context_hint: null });
    expect(effectiveExtras({ pace: 0 }, { pace: 8 }, d).pace).toBe(0);
    expect(effectiveExtras({}, { pace: 8, suggestions: false }, d)).toMatchObject({ pace: 8, suggestions: false });
    expect(effectiveExtras({}, null, null)).toMatchObject({ pace: 0, suggestions: false });
  });

  it("reads suggestion results and strips images", () => {
    expect(parseSuggestionValue('["a","b"," ",3]')).toEqual(["a", "b"]);
    expect(parseSuggestionValue("nope")).toEqual([]);
    expect(parseSuggestionValue(null)).toEqual([]);
    expect(parseSuggestionValue(JSON.stringify(["1", "2", "3", "4", "5", "6"]))).toHaveLength(5);
    expect(textOnly([{ role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] }])).toEqual([{ role: "user", content: "What is this?" }]);
  });
});

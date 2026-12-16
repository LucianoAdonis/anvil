import { describe, expect, it } from "vitest";
import type { ChatMemory, StoredMessage } from "./api";
import { activeMemories, composeSystemPrompt, effectiveSettings, messageText, planRequest, shortWhen, titleFrom, toRich, IMAGE_TOKENS } from "./chatPrompt";

const msg = (role: "user" | "assistant", content: string, extra: Partial<StoredMessage> = {}): StoredMessage => ({
  id: `${role}-${content}`, role, content, reasoning: "", attachments: [], model: null, stats: null, error: null, created_at: "", ...extra,
});
const mem = (text: string, folder_id: string | null, enabled = true): ChatMemory => ({ id: text, text, folder_id, enabled, created_at: "", updated_at: "" });

describe("chat prompt", () => {
  it("resolves settings chat over folder over defaults", () => {
    const s = effectiveSettings({ temperature: 0.2, system_prompt: null }, { system_prompt: "Folder prompt", model: "m1", temperature: 0.9, thinking: "on" });
    expect(s).toEqual({ engine_url: null, model: "m1", system_prompt: "Folder prompt", temperature: 0.2, thinking: "on", max_tokens: 4096, history: null, use_memories: true });
    expect(effectiveSettings({}).thinking).toBe("off");
    expect(effectiveSettings({ system_prompt: "" }, { system_prompt: "x" }).system_prompt).toBe("");
  });

  it("adds enabled global and folder memories to the system prompt", () => {
    const all = [mem("Global", null), mem("Work only", "f1"), mem("Home only", "f2"), mem("Off", null, false)];
    const active = activeMemories(all, "f1");
    expect(active.map((m) => m.text)).toEqual(["Global", "Work only"]);
    expect(composeSystemPrompt("Be brief.", active)).toBe("Be brief.\n\nNotes the user asked you to remember:\n- Global\n- Work only");
    expect(composeSystemPrompt("", [])).toBe("");
  });

  it("turns attachments into text blocks and image parts", () => {
    const m = msg("user", "What does this show?", {
      attachments: [
        { kind: "text", name: "notes.txt", mime: "text/plain", data: "line one\n" },
        { kind: "image", name: "a.png", mime: "image/png", data: "data:image/png;base64,AAA" },
      ],
    });
    expect(messageText(m)).toBe("Attached file notes.txt:\n```\nline one\n```\n\nWhat does this show?");
    expect(toRich(m)).toEqual({
      role: "user",
      content: [
        { type: "text", text: "Attached file notes.txt:\n```\nline one\n```\n\nWhat does this show?" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
      ],
    });
    expect(toRich(msg("assistant", "Hi"))).toEqual({ role: "assistant", content: "Hi" });
  });

  it("replays a tool reply's turns on tool runs, shortening older results", () => {
    const big = "r".repeat(1000);
    const turns = (id: string, answer: string) => [
      { role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name: "fs__read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: id, content: big },
      { role: "assistant", content: answer },
    ];
    const conv = [
      msg("user", "Read a"), msg("assistant", "A says x", { tool_turns: turns("c1", "A says x") }),
      msg("user", "Read b"), msg("assistant", "B says y", { tool_turns: turns("c2", "B says y") }),
      msg("user", "Compare them"),
    ];
    const plain = planRequest(conv, effectiveSettings({}), [], null);
    expect(plain.messages).toHaveLength(5);
    const tools = planRequest(conv, effectiveSettings({}), [], null, { toolTurns: true });
    expect(tools.messages).toHaveLength(9);
    const results = tools.messages.filter((m) => (m.role as string) === "tool") as unknown as { content: string }[];
    expect(results[0].content).toMatch(/earlier result shortened\]$/);
    expect(results[1].content).toBe(big);
    expect(tools.promptTokens).toBeGreaterThan(plain.promptTokens);
  });

  it("sends everything when it fits, skipping failed replies", () => {
    const conv = [msg("user", "One"), msg("assistant", "", { error: "HTTP 500" }), msg("user", "Two")];
    const p = planRequest(conv, effectiveSettings({ system_prompt: "Sys" }), [], 8192);
    expect(p.messages).toEqual([
      { role: "system", content: "Sys" },
      { role: "user", content: "One" },
      { role: "user", content: "Two" },
    ]);
    expect(p.dropped).toBe(0);
    expect(p.overflow).toBe(false);
  });

  it("keeps the last N messages and never starts on a reply", () => {
    const conv = [msg("user", "a"), msg("assistant", "b"), msg("user", "c"), msg("assistant", "d"), msg("user", "e")];
    const p = planRequest(conv, effectiveSettings({ history: 4 }), [], null);
    expect(p.messages.map((m) => m.content)).toEqual(["c", "d", "e"]);
    expect(p.dropped).toBe(2);
  });

  it("drops the oldest messages to fit the context and flags overflow", () => {
    const long = "x".repeat(4000); // about 1000 tokens
    const conv = [msg("user", long), msg("assistant", long), msg("user", "short")];
    const p = planRequest(conv, effectiveSettings({ max_tokens: 1000 }), [], 2500);
    expect(p.messages.map((m) => m.content)).toEqual(["short"]);
    expect(p.dropped).toBe(2);
    expect(p.overflow).toBe(false);
    expect(p.conversationTokens).toBeGreaterThan(2000);

    const huge = planRequest([msg("user", "y".repeat(40000))], effectiveSettings({ max_tokens: 1000 }), [], 4096);
    expect(huge.overflow).toBe(true);
    expect(huge.messages).toHaveLength(1);

    const img = planRequest([msg("user", "", { attachments: [{ kind: "image", name: "i", mime: "image/png", data: "data:image/png;base64,A" }] })], effectiveSettings({}), [], null);
    expect(img.promptTokens).toBeGreaterThanOrEqual(IMAGE_TOKENS);
  });

  it("makes short titles and list times", () => {
    expect(titleFrom("\n  Explain   KV cache\nmore")).toBe("Explain KV cache");
    expect(titleFrom("")).toBe("New chat");
    expect(titleFrom("word ".repeat(30)).endsWith("...")).toBe(true);
    const now = new Date("2026-11-30T12:00:00Z");
    expect(shortWhen("2026-11-30T11:59:30Z", now)).toBe("just now");
    expect(shortWhen("2026-11-30T11:30:00Z", now)).toBe("30 min");
    expect(shortWhen("2026-11-30T09:00:00Z", now)).toBe("3 h");
    expect(shortWhen("nope", now)).toBe("");
  });
});

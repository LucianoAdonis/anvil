import { describe, expect, it } from "vitest";
import type { ChatMemory, StoredMessage } from "./api";
import { activeMemories, composeSystemPrompt, effectiveSettings, messageText, planRequest, imageTokens, roomForAttachment, shortWhen, stableStart, titleFrom, toRich, IMAGE_TOKENS } from "./chatPrompt";

const msg = (role: "user" | "assistant", content: string, extra: Partial<StoredMessage> = {}): StoredMessage => ({
  id: `${role}-${content}`, role, content, reasoning: "", attachments: [], model: null, stats: null, error: null, created_at: "", ...extra,
});
const mem = (text: string, folder_id: string | null, enabled = true): ChatMemory => ({ id: text, text, folder_id, enabled, created_at: "", updated_at: "" });

describe("chat prompt", () => {
  it("resolves settings chat over folder over defaults", () => {
    const s = effectiveSettings({ temperature: 0.2, system_prompt: null }, { system_prompt: "Folder prompt", model: "m1", temperature: 0.9, thinking: "on" });
    expect(s).toEqual({ engine_url: null, model: "m1", system_prompt: "Folder prompt", temperature: 0.2, thinking: "on", max_tokens: 4096, max_tokens_set: false, history: null, use_memories: true });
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

  it("moves the cut in steps so the start of the prompt stays the same between turns", () => {
    // 40 exchanges of about 100 tokens each; the budget holds about 20 messages.
    const conv: StoredMessage[] = [];
    const firstSent: string[] = [];
    let changes = 0;
    for (let i = 0; i < 40; i++) {
      conv.push({ ...msg("user", `${i} ${"u".repeat(392)}`), id: `u${i}` });
      const p = planRequest(conv, effectiveSettings({ max_tokens: 500 }), [], 2500);
      expect(p.overflow).toBe(false);
      expect(p.promptTokens).toBeLessThanOrEqual(2000);
      const first = String(p.messages[0].content);
      if (firstSent.length > 0 && firstSent[firstSent.length - 1] !== first) changes++;
      firstSent.push(first);
      conv.push({ ...msg("assistant", `${i} ${"a".repeat(392)}`), id: `a${i}` });
    }
    // Dropping one message per turn would change the start on almost every turn once full;
    // stepping changes it only a handful of times.
    expect(changes).toBeGreaterThan(0);
    expect(changes).toBeLessThanOrEqual(10);
  });

  it("finds stable cut points from the start of the conversation", () => {
    expect(stableStart([10, 10, 10, 10, 10, 10], 0, 25)).toBe(0);
    expect(stableStart([10, 10, 10, 10, 10, 10], 1, 25)).toBe(3);
    expect(stableStart([10, 10, 10, 10, 10, 10], 3, 25)).toBe(3);
    expect(stableStart([10, 10, 10, 10, 10, 10], 4, 25)).toBe(5);
    // No cut point before the newest message: the minimum is used.
    expect(stableStart([10, 10, 100], 2, 500)).toBe(2);
    expect(stableStart([10, 10], 1, Infinity)).toBe(1);
  });

  it("reports what fills the context", () => {
    const conv = [msg("user", "x".repeat(400)), msg("assistant", "y".repeat(400)), msg("user", "z".repeat(40))];
    const p = planRequest(conv, effectiveSettings({ system_prompt: "s".repeat(40) }), [mem("m".repeat(40), null)], null);
    expect(p.breakdown.system).toBe(14);
    expect(p.breakdown.memories).toBeGreaterThan(10);
    expect(p.breakdown.newest).toBe(14);
    expect(p.breakdown.history).toBe(208);
    expect(p.breakdown.dropped).toBe(0);
    expect(p.breakdown.system + p.breakdown.memories + p.breakdown.history + p.breakdown.newest).toBe(p.promptTokens);
  });

  it("leaves room to ask in a small context, and asks for no more than fits", () => {
    const hi = [msg("user", "hi")];
    const standard = effectiveSettings({});
    for (const context of [2048, 4096, 8192]) {
      const p = planRequest(hi, standard, [], context);
      expect(p.overflow).toBe(false);
      expect(p.reserve).toBe(Math.floor(context / 3));
      // A short question can still get a long reply.
      expect(p.replyTokens).toBeGreaterThan(Math.min(4000, context * 0.9));
      expect(p.replyTokens + p.promptTokens).toBeLessThanOrEqual(context);
    }
    // Nothing changes where there is plenty, or where the context is not known.
    for (const context of [32768, null]) expect(planRequest(hi, standard, [], context)).toMatchObject({ reserve: 4096, replyTokens: 4096 });
    // A number someone chose is kept, as long as there is anything left to ask with.
    expect(planRequest(hi, effectiveSettings({ max_tokens: 6000 }), [], 8192)).toMatchObject({ reserve: 6000, replyTokens: 6000, overflow: false });
    expect(planRequest(hi, effectiveSettings({}, { max_tokens: 9000 }), [], 8192)).toMatchObject({ reserve: 6144, overflow: false });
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

  it("counts a picture by its size, between a small one and a page of a scan", () => {
    const url = (type: string, bytes: number[]) => `data:image/${type};base64,${btoa(String.fromCharCode(...bytes, ...Array(12).fill(0)))}`;
    // JPEG: a first part of 4 bytes, then the size (1415 high, 1000 wide).
    const jpeg = (h: number, w: number) => url("jpeg", [0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255]);
    expect(imageTokens(jpeg(1415, 1000))).toBe(1382);
    expect(imageTokens(jpeg(4000, 3000))).toBe(1400);
    expect(imageTokens(jpeg(100, 100))).toBe(IMAGE_TOKENS);
    expect(imageTokens(url("png", [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 4, 0, 0, 0, 4, 0]))).toBe(1024);
    expect(imageTokens("data:image/webp;base64,AAAA")).toBe(IMAGE_TOKENS);
    expect(imageTokens("data:image/jpeg;base64,!!")).toBe(IMAGE_TOKENS);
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

describe("roomForAttachment", () => {
  const file = (name: string, data: string) => ({ kind: "text" as const, name, mime: "text/plain", data });
  it("leaves room for the reply, the question and the other files, and for the next questions", () => {
    const s = effectiveSettings({ max_tokens: 1000 });
    const draft = { content: "What is the rent?", attachments: [file("a.pdf", "x".repeat(100_000)), file("b.txt", "y".repeat(4000))] };
    const room = roomForAttachment(draft, 0, s, [], 9000) ?? 0;
    expect(room).toBeGreaterThan(18_000);
    expect(room).toBeLessThan(7000 * 4 * 0.71);
    const cut = { ...draft, attachments: [file("a.pdf", "x".repeat(room)), draft.attachments[1]] };
    expect(planRequest([msg("user", cut.content, { attachments: cut.attachments })], s, [], 9000).overflow).toBe(false);
    expect(roomForAttachment(draft, 0, s, [], 1000)).toBe(0);
    expect(roomForAttachment(draft, 0, s, [], null)).toBeNull();
  });

  it("names the files the model no longer sees", () => {
    const s = effectiveSettings({ max_tokens: 100 });
    const chat = [msg("user", "Read it", { attachments: [file("a.pdf", "x".repeat(4000))] }), msg("assistant", "Done"), msg("user", "And now? ".repeat(100))];
    expect(planRequest(chat, s, [], 1000).droppedFiles).toEqual(["a.pdf"]);
    expect(planRequest(chat, s, [], 9000).droppedFiles).toEqual([]);
  });
});

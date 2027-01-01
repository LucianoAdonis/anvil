import { describe, expect, it, vi } from "vitest";
import { planNotes, takeNotes, type Ask } from "./documentNotes";
import { inParts } from "./documents";

const pages = (n: number, words = 250) => Array.from({ length: n }, (_, i) => `[Page ${i + 1}]\n${`w${i} `.repeat(words).trim()}`).join("\n\n");
const words = (s: string) => s.split(/\s+/).filter(Boolean);

describe("a document in parts", () => {
  it("keeps every word, in order, in parts that are not too long", () => {
    for (const text of [pages(30), "one line without an end ".repeat(900), Array.from({ length: 300 }, (_, i) => `Paragraph ${i} says little.`).join("\n\n"), "x".repeat(9000)]) {
      const parts = inParts(text, 2000);
      expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(2000);
      expect(parts.join(" ").replace(/\s+/g, "")).toBe(text.replace(/\s+/g, ""));
    }
    expect(inParts("", 2000)).toEqual([]);
  });

  it("names the columns in every part of a sheet", () => {
    const parts = inParts(`[Sheet: Sales]\nProduct\tCost\n${Array.from({ length: 500 }, (_, i) => `cup ${i}\t${i}`).join("\n")}`, 1500);
    expect(parts.length).toBeGreaterThan(3);
    for (const p of parts) expect(p.startsWith("[Sheet: Sales]\nProduct\tCost\ncup ")).toBe(true);
    expect(parts.join("\n").match(/cup \d+/g)).toHaveLength(500);
  });
});

describe("notes on a document", () => {
  it("plans parts for the model's context, and gives up on a tiny one", () => {
    const text = pages(60);
    const [small, large] = [planNotes(text, 4096, 6000)!, planNotes(text, 131072, 6000)!];
    expect(small.parts.length).toBeGreaterThan(large.parts.length);
    // Even at two characters a token, a part and its notes fit.
    for (const p of small.parts) expect(p.length / 2 + small.maxTokens + 500).toBeLessThan(4096);
    expect(planNotes(text, 1024, 6000)).toBeNull();
    expect(planNotes(text, 4096, 500)).toBeNull();
  });

  it("takes notes on the notes when they are still too long", async () => {
    const seen: string[] = [];
    const ask: Ask = async (messages) => { seen.push(String(messages[1].content)); return "note ".repeat(60); };
    const onPart = vi.fn();
    const notes = await takeNotes({ name: "a.pdf", text: pages(200), question: "", context: 4096, room: 3000, ask, onPart });
    expect(notes!.length).toBeLessThanOrEqual(3000);
    expect(onPart.mock.calls.filter(([p]) => p.part === 1).length).toBeGreaterThan(1);
    expect(words(seen[0]).length).toBeGreaterThan(100);
    expect(seen[0]).not.toContain("this request");
  });

  it("gives up on a model that only repeats, or says nothing", async () => {
    const repeat: Ask = async (messages) => String(messages[1].content);
    const args = { name: "a.pdf", text: pages(40), question: "q", context: 4096, room: 3000, onPart: () => undefined };
    expect(await takeNotes({ ...args, ask: repeat })).toBeNull();
    expect(await takeNotes({ ...args, ask: async () => " " })).toBe("");
  });
});

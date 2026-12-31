import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./api", async (orig) => ({ ...(await orig<typeof import("./api")>()), sourceApi: { pick: vi.fn(), open: vi.fn(), document: vi.fn(), documentText: vi.fn(), search: vi.fn() } }));
vi.mock("./documents", async (orig) => ({ ...(await orig<typeof import("./documents")>()), readDocument: vi.fn() }));

import { sourceApi, type StoredMessage } from "./api";
import { messageText, planRequest, effectiveSettings } from "./chatPrompt";
import { readDocument } from "./documents";
import { openSource, partsFor, placeLabel, sentTo, sourcesOf } from "./sourceFolder";

const summary = { path: "/w/shop", name: "shop", files: 3, pending: [] as string[], unreadable: 0, private: 0, limited: false };
const text = "Parts of files\n\n--- src/a, b.ts, lines 1-9 ---\ncode\n\n--- src/a, b.ts, line 12 ---\nx\n\n--- c.pdf, page 3 ---\ny";
const msg = (role: "user" | "assistant", content: string, more: Partial<StoredMessage> = {}): StoredMessage => ({ id: content, role, content, reasoning: "", attachments: [], model: null, stats: null, error: null, created_at: "", ...more });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(sourceApi.open).mockResolvedValue(summary);
  vi.mocked(sourceApi.search).mockResolvedValue({ text, sources: [], files: 3, matched: true });
});

describe("a folder a chat asks about", () => {
  it("reads documents once for two callers, and says which gave no text", async () => {
    vi.mocked(sourceApi.open).mockResolvedValue({ ...summary, pending: ["docs/a.pdf", "b.docx"] });
    vi.mocked(sourceApi.document).mockResolvedValue(new ArrayBuffer(2));
    vi.mocked(readDocument).mockResolvedValueOnce("the text").mockRejectedValueOnce(new Error("locked"));
    const said: string[] = [];
    const [one, two] = await Promise.all([openSource("/w/shop", (s) => said.push(s)), openSource("/w/shop")]);
    expect(one).toEqual({ ...summary, files: 2, unreadable: 1, pending: [] });
    expect(two).toEqual(one);
    expect(said).toEqual(["the folder", "document 1 of 2", "document 2 of 2"]);
    expect(sourceApi.open).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sourceApi.documentText).mock.calls).toEqual([["/w/shop", "docs/a.pdf", "the text"], ["/w/shop", "b.docx", null]]);
  });

  it("asks with the question before it, and describes the folder only the first time", async () => {
    const part = await partsFor("/w/shop", "and where?", [msg("user", "how is tea sold"), msg("assistant", "so")], 20_000, vi.fn());
    expect(part).toEqual({ kind: "text", name: "shop", mime: "text/plain", data: text, from_folder: true });
    expect(sourceApi.search).toHaveBeenLastCalledWith("/w/shop", "and where?", "how is tea sold", 10_000, true);
    await partsFor("/w/shop", "why?", [msg("user", "where", { attachments: [part] })], 1_000_000, vi.fn());
    expect(sourceApi.search).toHaveBeenLastCalledWith("/w/shop", "why?", "where", 24_000, false);
    await partsFor("/w/shop", "why?", [], null, vi.fn());
    expect(sourceApi.search).toHaveBeenLastCalledWith("/w/shop", "why?", "", 12_000, true);
  });

  it("refuses when the context has no room, before reading anything", async () => {
    await expect(partsFor("/w/shop", "why?", [], 2_000, vi.fn())).rejects.toThrow(/no room/);
    expect(sourceApi.open).not.toHaveBeenCalled();
  });

  it("lists the files and places from the text", () => {
    expect(sourcesOf(text)).toEqual([{ path: "src/a, b.ts", places: ["lines 1-9", "line 12"] }, { path: "c.pdf", places: ["page 3"] }]);
    expect(["lines 1-9", "line 12", "page 3", "slide 4", "sheet My prices"].map(placeLabel)).toEqual(["lines 1-9", "line 12", "page 3", "slide 4", "sheet My prices"]);
  });

  it("is sent before the message without a fence, and is not named as a lost file", () => {
    const m = msg("user", "why?", { attachments: [{ kind: "text", name: "shop", mime: "", data: text, from_folder: true }] });
    expect(messageText(m)).toBe(`${text}\n\n--- end of the files ---\n\nwhy?`);
    const plan = planRequest([{ ...m, content: "x".repeat(8000) }, msg("assistant", "a"), msg("user", "b")], { ...effectiveSettings({}), max_tokens: 100 }, [], 1000);
    expect(plan.dropped).toBeGreaterThan(0);
    expect(plan.droppedFiles).toEqual([]);
  });

  it("knows when messages leave this PC", () => {
    expect(sentTo("http://127.0.0.1:8080/v1", false)).toBeNull();
    expect(sentTo("http://localhost:1234", false)).toBeNull();
    expect(sentTo("http://[::1]:1234", false)).toBeNull();
    expect(sentTo("http://localhost:11434", true)).toBe("");
    expect(sentTo("https://localhost.example.com", false)).toBe("localhost.example.com");
    expect(sentTo("http://192.168.1.20:8080", false)).toBe("192.168.1.20");
  });
});

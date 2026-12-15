import { describe, it, expect } from "vitest";

// src/test/setup.ts refuses real network access in every test.
describe("network guard", () => {
  it("rejects an unmocked fetch with the URL it tried", async () => {
    await expect(fetch("https://example.invalid/x")).rejects.toThrow(/example\.invalid.*mock/);
  });

  it("refuses XMLHttpRequest and WebSocket", () => {
    expect(() => new XMLHttpRequest().open("GET", "https://example.invalid/")).toThrow(/network/);
    expect(() => new WebSocket("wss://example.invalid/")).toThrow(/network/);
  });
});

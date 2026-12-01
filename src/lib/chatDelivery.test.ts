import { describe, expect, it } from "vitest";
import { advanceDelivery, deliveryLabel, deliveryParts, normalDelivery, partDelayMs, splitParagraphs, WHOLE_DEFAULTS } from "./chatDelivery";

const typing = { ...WHOLE_DEFAULTS, delay: "typing" as const, chars_per_second: 10, min_seconds: 1, max_seconds: 5 };
const fixed = { ...WHOLE_DEFAULTS, delay: "fixed" as const, seconds: 2 };

describe("whole-message delivery", () => {
  it("normalizes settings and treats streaming as no delivery", () => {
    expect(normalDelivery(null)).toBeNull();
    expect(normalDelivery({ ...WHOLE_DEFAULTS, mode: "stream" })).toBeNull();
    expect(normalDelivery({ mode: "whole" })).toEqual(WHOLE_DEFAULTS);
    const n = normalDelivery({ mode: "whole", seconds: -3, chars_per_second: 0, min_seconds: 9, max_seconds: 2, split: true })!;
    expect(n).toMatchObject({ seconds: 0, chars_per_second: 1, min_seconds: 9, max_seconds: 9, split: true });
  });

  it("waits a fixed time, or the typing time kept between min and max", () => {
    expect(partDelayMs("anything", fixed)).toBe(2000);
    expect(partDelayMs("x".repeat(30), typing)).toBe(3000);
    expect(partDelayMs("hi", typing)).toBe(1000);
    expect(partDelayMs("x".repeat(500), typing)).toBe(5000);
  });

  it("splits at blank lines but never inside a code block", () => {
    const text = "First line\nstill first\n\nSecond\n\n```py\na = 1\n\nb = 2\n```\n\n\nLast";
    expect(splitParagraphs(text)).toEqual(["First line\nstill first", "Second", "```py\na = 1\n\nb = 2\n```", "Last"]);
    expect(splitParagraphs("Open\n\n```\ncode\n\nmore")).toEqual(["Open", "```\ncode\n\nmore"]);
    expect(splitParagraphs("  \n\n")).toEqual([]);
  });

  it("knows which parts are complete while the reply is written", () => {
    expect(deliveryParts("Hello", false, false)).toEqual({ parts: ["Hello"], ready: 0 });
    expect(deliveryParts("Hello", true, false)).toEqual({ parts: ["Hello"], ready: 1 });
    expect(deliveryParts("", true, false)).toEqual({ parts: [], ready: 0 });
    expect(deliveryParts("One\n\nTwo\n\nThr", false, true)).toEqual({ parts: ["One", "Two", "Thr"], ready: 2 });
    expect(deliveryParts("One\n\nTwo", true, true).ready).toBe(2);
  });

  it("shows the first part a delay after the reply began and each later part a delay after the one before", () => {
    const parts = ["x".repeat(20), "y".repeat(30), "z".repeat(10)];
    let p = { shown: 0, lastAt: 0 };
    p = advanceDelivery(p, 1999, parts, 3, typing);
    expect(p.shown).toBe(0);
    p = advanceDelivery(p, 2000, parts, 3, typing);
    expect(p).toEqual({ shown: 1, lastAt: 2000 });
    p = advanceDelivery(p, 4999, parts, 3, typing);
    expect(p.shown).toBe(1);
    p = advanceDelivery(p, 5000, parts, 3, typing);
    expect(p).toEqual({ shown: 2, lastAt: 5000 });
    p = advanceDelivery(p, 99_999, parts, 3, typing);
    expect(p.shown).toBe(3);
  });

  it("never shows a part before the model finished it, and spaces parts that waited for the model", () => {
    const parts = ["a", "b", "c"];
    let p = advanceDelivery({ shown: 0, lastAt: 0 }, 60_000, parts, 0, fixed);
    expect(p.shown).toBe(0);
    // A slow model: all three are complete at once, long after their delays. One shows now, the
    // rest follow with their own delay instead of in a burst.
    p = advanceDelivery(p, 60_000, parts, 3, fixed);
    expect(p).toEqual({ shown: 1, lastAt: 60_000 });
    expect(advanceDelivery(p, 61_000, parts, 3, fixed).shown).toBe(1);
    expect(advanceDelivery(p, 62_000, parts, 3, fixed).shown).toBe(2);
  });

  it("describes a delivery in a few words", () => {
    expect(deliveryLabel(null)).toBe("streamed");
    expect(deliveryLabel(fixed)).toBe("whole after 2 s");
    expect(deliveryLabel({ ...typing, split: true })).toBe("whole typing at 10 chars/s (1 to 5 s), by paragraph");
  });
});

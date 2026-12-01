import { describe, expect, it } from "vitest";
import { charsPerToken, nextReveal, normalPace, paceLabel, revealText, tokensBehind } from "./chatPace";

describe("reading pace", () => {
  it("reveals tps times chars-per-token characters a second, never past what arrived", () => {
    expect(nextReveal(0, 1000, 1000, 8, 4)).toBe(32);
    expect(nextReveal(32, 1000, 500, 8, 4)).toBe(48);
    expect(nextReveal(0, 10, 1000, 8, 4)).toBe(10);
    // Fractions carry over, so a slow pace still moves on short ticks.
    let shown = 0;
    for (let i = 0; i < 20; i++) shown = nextReveal(shown, 1000, 50, 8, 4);
    expect(shown).toBeCloseTo(32);
  });

  it("off, or no text, shows everything", () => {
    expect(nextReveal(0, 500, 10, 0)).toBe(500);
    expect(nextReveal(3, 0, 10, 8)).toBe(0);
    expect(nextReveal(5, 50, -100, 8)).toBe(5);
  });

  it("normalizes settings", () => {
    expect(normalPace(null)).toBe(0);
    expect(normalPace(-3)).toBe(0);
    expect(normalPace(Number.NaN)).toBe(0);
    expect(normalPace(15)).toBe(15);
    expect(normalPace(1000)).toBe(200);
  });

  it("uses the engine's token count for characters per token when known", () => {
    expect(charsPerToken("a".repeat(300), 100)).toBe(3);
    expect(charsPerToken("abc", null)).toBe(4);
    expect(charsPerToken("a".repeat(1000), 10)).toBe(8);
    expect(charsPerToken("ab", 100)).toBe(1.5);
  });

  it("never cuts an emoji in half", () => {
    const t = "ok \u{1F600} done";
    expect(revealText(t, 4)).toBe("ok ");
    expect(revealText(t, 5)).toBe("ok \u{1F600}");
    expect(revealText(t, 99)).toBe(t);
    expect(revealText(t, 2.9)).toBe("ok");
  });

  it("labels and the backlog", () => {
    expect(paceLabel(0)).toBe("Off");
    expect(paceLabel(8)).toBe("Reading pace (8 tok/s)");
    expect(paceLabel(12)).toBe("12 tok/s");
    expect(tokensBehind(40, 200, 4)).toBe(40);
    expect(tokensBehind(300, 200)).toBe(0);
  });
});

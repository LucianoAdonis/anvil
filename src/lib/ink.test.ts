import { describe, it, expect } from "vitest";
import { INK_DARK, INK_LIGHT, contrastRatio, inkOn, luminance } from "./ink";

describe("tile ink", () => {
  it("reads luminance from short and long hex, and nothing else", () => {
    expect(luminance("#fff")).toBeCloseTo(1);
    expect(luminance("#000000")).toBe(0);
    expect(luminance("var(--accent)")).toBeNull();
    expect(luminance("#12345")).toBeNull();
  });

  it("computes WCAG contrast in either order", () => {
    expect(contrastRatio(1, 0)).toBeCloseTo(21);
    expect(contrastRatio(0, 1)).toBeCloseTo(21);
  });

  it("keeps white letters on deep brand colours", () => {
    for (const c of ["#4f46e5", "#0f766e", "#334155", "#b45309", "#a16207", "#3a5bd9"]) expect(inkOn(c)).toBe(INK_LIGHT);
  });

  it("switches to dark letters on bright oranges, where white fails AA", () => {
    for (const c of ["#e8562a", "#de5833", "#d97757", "#ca8a04"]) {
      expect(inkOn(c)).toBe(INK_DARK);
      expect(contrastRatio(luminance(c)!, luminance(INK_DARK)!)).toBeGreaterThan(4.5);
    }
  });

  it("falls back to white for colours it cannot read", () => {
    expect(inkOn("var(--series-2)")).toBe(INK_LIGHT);
  });
});

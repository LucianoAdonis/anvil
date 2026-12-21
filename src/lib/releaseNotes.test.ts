import { describe, it, expect } from "vitest";
import { BUNDLED_WHATS_NEW, newInRelease } from "./releaseNotes";

describe("newInRelease", () => {
  it("takes only the New in this release section, not the download table", () => {
    const md = "Intro\n\n## Which file do I need?\n\n- Windows\n\n## New in this release\n\n- **Tuner**: faster\n- Downloads\n\n## Before you install\n\nSigning";
    expect(newInRelease(md)).toBe("- **Tuner**: faster\n- Downloads");
  });
  it("is null without the section or notes", () => {
    expect(newInRelease("## Which file do I need?\n\n- x")).toBeNull();
    expect(newInRelease(null)).toBeNull();
  });
  it("finds the section in this build's own notes", () => {
    expect(BUNDLED_WHATS_NEW).toMatch(/\*\*/);
    expect(BUNDLED_WHATS_NEW).not.toMatch(/Which file do I need/);
  });
});

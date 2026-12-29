import { describe, expect, it } from "vitest";
import { benchmarksFor, OTHER_BENCHMARKS, OTHER_BENCHMARKS_CHECKED, type TestOs } from "./otherBenchmarks";

const tools = OTHER_BENCHMARKS.flatMap((g) => g.tools);

describe("other benchmarks list", () => {
  it("has unique ids, https links and complete entries", () => {
    expect(new Set(tools.map((t) => t.id)).size).toBe(tools.length);
    expect(new Set(tools.map((t) => t.url)).size).toBe(tools.length);
    for (const t of tools) {
      expect(new URL(t.url).protocol, t.id).toBe("https:");
      expect(t.os.length, t.id).toBeGreaterThan(0);
      expect(t.summary && t.maker && t.cost, t.id).toBeTruthy();
      expect(`${t.summary}${t.caution ?? ""}`, t.id).not.toContain("\u2014");
    }
    expect(OTHER_BENCHMARKS_CHECKED).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("covers AI, GPU, memory, CPU, disk and monitoring on every system", () => {
    for (const os of ["windows", "macos", "linux"] as TestOs[]) {
      const ids = benchmarksFor(os).map((g) => g.id);
      expect(ids, os).toEqual(expect.arrayContaining(["ai", "gpu", "memory", "cpu", "disk", "monitoring"]));
      expect(benchmarksFor(os).every((g) => g.tools.every((t) => t.os.includes(os)))).toBe(true);
    }
  });

  it("drops a group with nothing for that system", () => {
    expect(benchmarksFor("macos").map((g) => g.id)).not.toContain("stability");
    expect(benchmarksFor("all")).toBe(OTHER_BENCHMARKS);
  });
});

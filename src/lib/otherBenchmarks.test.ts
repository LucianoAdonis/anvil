import { describe, expect, it } from "vitest";
import { benchmarksFor, OTHER_BENCHMARKS, OTHER_BENCHMARKS_CHECKED, toolFromIntent, toolIntent, type TestOs } from "./otherBenchmarks";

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

  it("finds tools by the words people use, best match first", () => {
    const names = (q: string, os: TestOs | "all" = "all") => benchmarksFor(os, q).flatMap((g) => g.tools.map((t) => t.id));
    expect(names("ssd", "windows")).toEqual(["crystaldiskmark"]);
    expect(names("geekbench")[0]).toMatch(/^geekbench/);
    expect(benchmarksFor("windows", "ram")[0].id).toMatch(/memory|stability/);
    expect(names("stress heat", "windows").sort()).toEqual(["furmark", "prime95"]);
    expect(names("  CINE  ")).toEqual(["cinebench"]);
    expect(names("nothinglikethis")).toEqual([]);
    // "ram" is a word, not a piece of "program" or "Instagram".
    expect(names("ram")).not.toContain("cinebench");
  });

  it("opens on one tool from an intent", () => {
    expect(toolFromIntent(toolIntent("nvtop"))?.name).toBe("nvtop");
    expect(toolFromIntent("tool:gone")).toBeNull();
    expect(toolFromIntent(null)).toBeNull();
  });

  it("has a screenshot file for each entry that names one, and no spare files", () => {
    const files = Object.keys(import.meta.glob("../assets/previews/*")).map((f) => f.split("/").pop()!.replace(".webp", ""));
    expect(files.sort()).toEqual(tools.filter((t) => t.shot).map((t) => t.id).sort());
    for (const t of tools.filter((x) => x.repo)) expect(t.repo, t.id).toMatch(/^[\w.-]+\/[\w.-]+$/);
  });
});

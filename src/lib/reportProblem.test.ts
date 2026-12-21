import { describe, it, expect } from "vitest";
import { issueUrl } from "./reportProblem";

describe("issueUrl", () => {
  it("opens the bug report form with the version, system and area filled in", () => {
    const u = new URL(issueUrl({ version: "0.7.0", os: "macos", area: "Benchmarks", what: "The run stopped" }));
    expect(`${u.origin}${u.pathname}`).toBe("https://github.com/LucianoAdonis/anvil/issues/new");
    expect(Object.fromEntries(u.searchParams)).toEqual({ template: "bug_report.yml", version: "0.7.0", os: "macOS", area: "Benchmarks", what: "The run stopped" });
  });

  it("keeps the link short enough for a browser", () => {
    const u = issueUrl({ logs: "x".repeat(50_000), what: "y".repeat(50_000) });
    expect(u.length).toBeLessThan(8000);
  });
});

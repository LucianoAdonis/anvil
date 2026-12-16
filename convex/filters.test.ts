import { describe, it, expect } from "vitest";
import { hasFilters, matchesFilters, parseFilters } from "./filters";

const params = (q: string) => {
  const u = new URLSearchParams(q);
  return (n: string) => u.get(n);
};

const row = {
  engine: "llamacpp",
  suite: "standard",
  thinking: "off",
  validity: "valid",
  createdAt: "2026-11-30T15:20:55Z",
  hardware: { gpus: ["NVIDIA GeForce RTX 5090"] },
};

describe("parseFilters", () => {
  it("keeps well-formed values and drops the rest", () => {
    const f = parseFilters(params("engine=llamacpp&suite=standard&run_type=quality&thinking=on&validity=noisy&gpu=RTX%205090&since=2026-11-01"));
    expect(f).toEqual({ engine: "llamacpp", suite: "standard", runType: "quality", thinking: "on", validity: "noisy", gpu: "rtx 5090", since: Date.parse("2026-11-01") });
    const bad = parseFilters(params("engine=not-an-engine&suite=Bad Suite&run_type=imported&thinking=maybe&validity=invalid&since=yesterday"));
    expect(bad).toEqual({});
    expect(hasFilters(bad)).toBe(false);
    expect(hasFilters(parseFilters(params("model=x&limit=5")))).toBe(false);
  });
});

describe("matchesFilters", () => {
  it("matches every field", () => {
    expect(matchesFilters(row, {})).toBe(true);
    expect(matchesFilters(row, { engine: "llamacpp", suite: "standard", validity: "valid", gpu: "5090" })).toBe(true);
    expect(matchesFilters(row, { engine: "lmstudio" })).toBe(false);
    expect(matchesFilters(row, { gpu: "4090" })).toBe(false);
    expect(matchesFilters(row, { since: Date.parse("2026-12-01") })).toBe(false);
  });

  it("treats rows stored before v2 as speed suites with requested thinking", () => {
    expect(matchesFilters(row, { runType: "suite" })).toBe(true);
    expect(matchesFilters(row, { runType: "quality" })).toBe(false);
    expect(matchesFilters(row, { thinking: "off" })).toBe(true);
  });

  it("filters thinking by what was observed when known", () => {
    const forced = { ...row, runType: "suite", thinkingObserved: "on" };
    expect(matchesFilters(forced, { thinking: "on" })).toBe(true);
    expect(matchesFilters(forced, { thinking: "off" })).toBe(false);
  });
});

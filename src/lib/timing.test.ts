import { describe, it, expect } from "vitest";
import type { BenchResult, Profile } from "./api";
import { forcedResult, results as fixtureResults, sweepResult } from "../test/fixtures";
import { chatDecode, markClass, markLabel, raceKey, slotsOf, timings } from "./timing";

const base = fixtureResults[0];

function run(id: string, engine: BenchResult["engine"], decode: number | null, over: Partial<BenchResult> = {}): BenchResult {
  const chat = base.scenarios[0];
  return {
    ...base,
    id,
    engine,
    scenarios: decode == null ? [] : [{ ...chat, decode_tps: { ...chat.decode_tps, median: decode } }],
    ...over,
  };
}

const slots = (parallel: number): Profile => ({
  name: "p", engine: "llamacpp", model: base.model, context: 32768, parallel, gpu_layers: "max", thinking: "off",
});

describe("timing marks", () => {
  it("marks the fastest purple, an engine's own best green and its slower runs yellow", () => {
    const t = timings([
      run("llama-1", "llamacpp", 231.7),
      run("lms-1", "lmstudio", 212.4),
      run("lms-2", "lmstudio", 198.0),
    ]);
    expect(t.get("llama-1")).toEqual({ mark: "best", struck: false, field: 3, gap: 0 });
    expect(t.get("lms-1")?.mark).toBe("pb");
    expect(t.get("lms-2")?.mark).toBe("slow");
    expect(t.get("lms-2")?.gap).toBeCloseTo(33.7);
  });

  it("gives every run that ties the fastest the purple mark", () => {
    const t = timings([run("a", "llamacpp", 200), run("b", "lmstudio", 200), run("c", "ollama", 150)]);
    expect(t.get("a")?.mark).toBe("best");
    expect(t.get("b")?.mark).toBe("best");
    expect(t.get("c")?.mark).toBe("pb");
  });

  it("never races different thinking states", () => {
    const t = timings([run("off", "llamacpp", 230, { thinking: "off" }), run("on", "lmstudio", 210, { thinking: "on" })]);
    expect(t.get("off")?.mark).toBeNull();
    expect(t.get("on")?.mark).toBeNull();
    expect(t.get("off")?.field).toBe(1);
  });

  it("separates what an engine did from what was requested, including legacy results", () => {
    const observedOn = forcedResult.thinking_observed!;
    const group = [
      run("off", "llamacpp", 200, { thinking: "default", thinking_observed: sweepResult.thinking_observed }),
      run("on", "lmstudio", 210, { thinking: "default", thinking_observed: observedOn }),
      run("asked-on", "llamacpp", 230, { thinking: "on", thinking_observed: observedOn }),
      run("old", "ollama", 220, { thinking: "default", thinking_observed: null }),
    ];
    const t = timings(group);
    for (const r of group) expect(t.get(r.id)?.field).toBe(1);
  });

  it("keeps mixed runs out of the standings even when both are marked valid", () => {
    const mixed = { ...forcedResult.thinking_observed!, state: "mixed", thinking_requests: 2 };
    const a = run("a", "llamacpp", 200, { thinking: "default", thinking_observed: mixed });
    const b = run("b", "lmstudio", 210, { thinking: "default", thinking_observed: { ...mixed, thinking_requests: 8 } });
    const t = timings([a, b]);
    for (const r of [a, b]) expect(t.get(r.id)).toEqual({ mark: null, struck: false, field: 0, gap: null });
  });

  it("never races different parallel slots, models, suites, run types or machines", () => {
    const one = run("one", "llamacpp", 230, { profile: slots(1) });
    const others = [
      run("four", "lmstudio", 210, { profile: slots(4) }),
      run("model", "lmstudio", 210, { profile: slots(1), model: "other-model" }),
      run("suite", "lmstudio", 210, { profile: slots(1), suite: "standard" }),
      run("type", "lmstudio", 210, { profile: slots(1), run_type: "thinking-pair" }),
      run("machine", "lmstudio", 210, { profile: slots(1), hardware: { ...base.hardware!, gpus: ["Apple GPU"] } }),
    ];
    for (const o of others) expect(raceKey(o)).not.toBe(raceKey(one));
    const t = timings([one, ...others]);
    for (const r of [one, ...others]) expect(t.get(r.id)?.mark).toBeNull();
  });

  it("respects legacy reported slots and snapshot-only assumptions without overwriting engine evidence", () => {
    const one = run("one", "lmstudio", 100, { engine_state: { source: "lmstudio-api", parallel: 1 } });
    const four = run("four", "lmstudio", 300, { engine_state: { source: "lmstudio-api", parallel: 4 } });
    const assumed = run("assumed", "llamacpp", 200, {
      engine_state: { source: "none", provenance: { slots: "profile" }, assumed: { parallel: 2 } },
    });
    expect([one, four, assumed].map(slotsOf)).toEqual([1, 4, 2]);
    expect(slotsOf({ ...one, profile: slots(8) })).toBe(1);
    expect(slotsOf({ ...one, engine_state: { source: "profile", parallel: 3 } })).toBe(3);
    expect(slotsOf({ ...one, engine_state: { source: "none", assumed: { parallel: 2 } } })).toBe(2);
    expect(slotsOf({ ...one, engine_state: { source: "none", parallel: 5, provenance: { slots: "unknown" } } })).toBeNull();
    for (const t of timings([one, four, assumed]).values()) expect(t.field).toBe(1);
  });

  it("separates chat measurements with different workloads even under one scenario name", () => {
    const rows = [{}, { max_tokens: 2048 }, { prompt_tokens_target: 4096 }, { concurrency: 4 }].map((shape, i) =>
      run(String(i), "lmstudio", 200, { scenarios: [{ ...base.scenarios[0], ...shape }] }));
    for (const t of timings(rows).values()) expect(t.field).toBe(1);
  });

  it("keeps contradictory thinking and incomplete chat measurements out of the ranking", () => {
    const valid = run("valid", "lmstudio", 100);
    const failed = run("failed", "lmstudio", 200, { scenarios: [{ ...base.scenarios[0], errors: ["timeout"] }] });
    const short = run("short", "lmstudio", 300, { scenarios: [{ ...base.scenarios[0], ended_early: 1 }] });
    const conflict = run("conflict", "lmstudio", 400, { thinking: "on", thinking_requested: "off" });
    const marks = timings([valid, failed, short, conflict]);
    for (const r of [failed, short, conflict]) expect(marks.get(r.id)?.field).toBe(0);
    expect(marks.get("valid")?.field).toBe(1);
  });

  it("leaves a lone run unmarked", () => {
    const t = timings([run("solo", "llamacpp", 230)]);
    expect(t.get("solo")).toEqual({ mark: null, struck: false, field: 1, gap: null });
  });

  it("gives noisy runs no mark and keeps them out of the race", () => {
    const t = timings([run("valid", "llamacpp", 200), run("noisy", "lmstudio", 260, { validity: "noisy" })]);
    expect(t.get("noisy")?.mark).toBeNull();
    expect(t.get("valid")?.mark).toBeNull();
    expect(t.get("valid")?.field).toBe(1);
  });

  it("strikes invalid runs in place and never ranks them", () => {
    const t = timings([run("a", "llamacpp", 200), run("b", "lmstudio", 190), run("bad", "ollama", 400, { validity: "invalid" })]);
    expect(t.get("bad")).toEqual({ mark: null, struck: true, field: 0, gap: null });
    expect(t.get("a")?.mark).toBe("best");
    expect(markClass(t.get("bad"))).toBe("t-struck");
  });

  it("skips results without a chat decode figure", () => {
    const quality = run("quality", "llamacpp", null, { run_type: "quality" });
    expect(chatDecode(quality)).toBeNull();
    const t = timings([quality, run("a", "llamacpp", 200, { run_type: "quality" })]);
    expect(t.get("quality")?.mark).toBeNull();
    expect(t.get("a")?.field).toBe(1);
  });

  it("names each mark for classes and screen readers", () => {
    const t = timings([run("a", "llamacpp", 200), run("b", "lmstudio", 190)]);
    expect(markClass(t.get("a"))).toBe("t-best");
    expect(markClass(t.get("b"))).toBe("t-pb");
    expect(markClass(undefined)).toBe("");
    expect(markLabel(t.get("a"))).toMatch(/fastest/);
    expect(markLabel(t.get("b"))).toMatch(/engine's best/);
  });
});

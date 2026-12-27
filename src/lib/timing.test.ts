import { describe, it, expect } from "vitest";
import type { BenchResult, Profile } from "./api";
import { forcedResult, results as fixtureResults, sweepResult } from "../test/fixtures";
import { chatDecode, markClass, markLabel, raceKey, timings } from "./timing";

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

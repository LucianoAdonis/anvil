import { describe, it, expect } from "vitest";
import * as f from "../../test/fixtures";
import { compareGuard, effectiveThinking, findPair, gains, isForced, niceMax, observedLabel, pairRows, progressFraction, progressLine, scale, sweepPoints } from "./logic";

describe("bench logic", () => {
  it("reads observed thinking and flags forced runs", () => {
    expect(effectiveThinking(f.results[0])).toBe("off");
    expect(observedLabel(f.results[0])).toBe("not recorded");
    expect(effectiveThinking(f.forcedResult)).toBe("on");
    expect(observedLabel(f.forcedResult)).toBe("on (9/9)");
    expect(isForced(f.forcedResult)).toBe(true);
    expect(isForced({ ...f.forcedResult, thinking_forced: undefined })).toBe(true);
    expect(isForced(f.sweepResult)).toBe(false);
  });

  it("refuses cross-thinking comparisons, requested or observed", () => {
    expect(compareGuard(f.results[0], f.results[1])[0]).toMatch(/requested off vs default/);
    const observed = compareGuard(f.results[0], f.forcedResult);
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatch(/observed/);
    expect(compareGuard(f.results[0], f.sweepResult)).toEqual(["Different run types (suite vs parallel-sweep)."]);
    expect(compareGuard(f.results[0], { ...f.results[0], id: "x" })).toEqual([]);
  });

  it("builds sweep points and gains", () => {
    const pts = sweepPoints(f.sweepResult);
    expect(pts.map((p) => p.x)).toEqual([1, 2, 4, 8]);
    const g = gains(pts);
    expect(g[0]).toBe(1);
    expect(g[2]).toBeCloseTo(383 / 226);
    expect(sweepPoints(f.agentResult).map((p) => p.x)).toEqual([1, 4]);
  });

  it("lines up a thinking pair", () => {
    const all = [...f.results, f.pairOff, f.pairOn];
    expect(findPair(all, f.pairOn)).toEqual([f.pairOff, f.pairOn]);
    expect(findPair(all, f.results[0])).toBeNull();
    const rows = pairRows(f.pairOff, f.pairOn);
    expect(rows[0].slowdown).toBeCloseTo(4);
    expect(rows[0].onTokens).toBe(1100);
  });

  it("scales charts", () => {
    expect(niceMax(383)).toBe(500);
    expect(niceMax(0)).toBe(1);
    expect(niceMax(2.2)).toBe(2.5);
    expect(scale([{ x: 4, y: 50 }], 200, 100, 8, 100)).toEqual([{ x: 100, y: 50 }]);
  });

  it("turns progress into log lines and fractions", () => {
    expect(progressLine({ type: "phase", index: 0, total: 2, label: "thinking off" })).toBe("== thinking off (1/2)");
    expect(progressLine({ type: "quality", done: 3, total: 41, id: "code-01", passed: false, error: null })).toBe("3/41 code-01: fail");
    expect(progressLine({ type: "gpu", sample: f.sweepResult.gpu!.samples[0] })).toBeNull();
    expect(progressLine({ type: "agent_turn", agents: 4, agent: 0, turn: 2, turns: 8, latency_s: 1.234, error: null })).toBe("4 agents: agent 1 turn 2/8 1.23 s");
    expect(progressFraction({ type: "quality", done: 10, total: 40, id: "x", passed: true, error: null })).toBe(0.25);
    expect(progressFraction({ type: "warmup" })).toBeNull();
  });
});

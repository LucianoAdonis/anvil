import { describe, it, expect } from "vitest";
import * as f from "../../test/fixtures";
import { compareGuard, effectiveThinking, endedEarly, findPair, gains, isForced, legacySettings, niceMax, observedLabel, outputText, pairRows, progressFraction, progressLine, promptText, resultMarks, scale, settingRows, spread, spreadTitle, sweepPoints } from "./logic";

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

  it("shows every rate with its spread and the length it was measured over", () => {
    const st = { n: 5, mean: 211.9, median: 212.4, min: 205, max: 216.2, stdev: 4.1, cv: 0.02 };
    expect(spread(st)).toBe("212.4 ± 4.1");
    expect(spread({ ...st, n: 1 })).toBe("212.4");
    expect(spread(undefined)).toBe("n/a");
    expect(spreadTitle(st)).toBe("mean 211.9, range 205.0 to 216.2, 5 runs");
    const [chat, long] = f.unverifiedResult.scenarios;
    expect(outputText(chat)).toBe("256 of 256");
    expect(outputText(long)).toBe("410 of 1024");
    expect(outputText(f.results[0].scenarios[0])).toBe("up to 256");
    expect(promptText(chat)).toEqual({ text: "71", title: "Counted by the server; nominal 64, sized with the server's tokenizer" });
    expect(promptText(f.results[0].scenarios[0]).title).toMatch(/^Nominal size, not counted/);
    expect(endedEarly(f.unverifiedResult).map((s) => s.id)).toEqual(["long-output"]);
  });

  it("says where each setting came from and never files a profile value under the engine", () => {
    const rows = settingRows(f.unverifiedResult);
    const by = Object.fromEntries(rows.map((r) => [r.setting, r]));
    expect(rows.map((r) => r.label)).toEqual(["Model", "Quant", "Context", "Slots", "KV cache", "Flash attention", "Thinking"]);
    expect(by.slots).toMatchObject({ value: "1", source: "engine (llamacpp-props)", differs: true });
    expect(by.kv_type).toMatchObject({ value: "q8_0", provenance: "profile", source: "profile, assumed, not verified" });
    expect(by.flash_attention.value).toBe("on");
    expect(by.thinking).toMatchObject({ value: "off", source: "seen in the responses" });
    const none = { ...f.unverifiedResult, engine_state: { source: "none", assumed: {}, provenance: { model: "unknown" as const } } };
    expect(settingRows(none)[0]).toMatchObject({ value: "unknown", source: "not reported" });
    // Before 0.5.1 no source was recorded: shown as such, not as the engine's.
    const old = { ...f.results[0], engine_state: { source: "lmstudio-api", quant: "Q4_K_M", context: 32768 } };
    expect(settingRows(old)).toEqual([]);
    expect(legacySettings(old)).toBe("quant Q4_K_M, context 32768 (from lmstudio-api; the source of each value was not recorded)");
    expect(legacySettings(f.results[0])).toBeNull();
  });

  it("marks results whose settings the engine contradicted or whose answers ended early", () => {
    const marks = resultMarks(f.unverifiedResult);
    expect(marks.map((m) => m.label)).toEqual(["settings not verified", "ended early"]);
    expect(marks[0].title).toBe("The engine does not run what the profile says: slots: profile 4, engine 1");
    expect(marks[1].title).toMatch(/^long-output: 3 of 5 requests stopped under 80% of 1024 tokens/);
    expect(resultMarks(f.results[0])).toEqual([]);
  });
});

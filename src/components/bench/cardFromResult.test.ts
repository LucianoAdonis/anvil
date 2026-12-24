import { describe, expect, it } from "vitest";
import { buildCard, cardFromResult, canMakeCard, joinProblem, PLAIN, splitModel } from "./cardFromResult";
import { decodeCard, encodeCard, spokenBack } from "../../lib/card";
import * as f from "../../test/fixtures";

const base = f.results[0];

describe("cardFromResult", () => {
  it("takes the chat speed and the machine", () => {
    const c = cardFromResult(base)!;
    expect(c).toMatchObject({ tps: 212.4, ttft: 0.08, prefill: 900, machine: "RTX 5090", vramGb: 32, ramGb: 128, cpu: "Ryzen 9 9950X3D", os: "Windows", unified: false, thinking: "off", owner: null });
    // No engine report in this result, so no context is claimed.
    expect(c.context).toBeNull();
  });

  it("shows context and quant the engine reported", () => {
    expect(cardFromResult(f.unverifiedResult)).toMatchObject({ context: 32768, quant: "UD-Q4_K_XL" });
  });

  it("names a Mac by its chip, with unified memory", () => {
    const mac = { ...base, hardware: { os: "Darwin", cpu: "Apple M4 Max", ram_gb: 64, gpus: ["Apple GPU (unified memory)"], vram_gb: 64 } };
    expect(cardFromResult(mac)).toMatchObject({ machine: "Apple M4 Max", unified: true, cpu: null, vramGb: null, os: "macOS" });
  });

  it("names a PC without a GPU by its processor", () => {
    const cpu = { ...base, hardware: { os: "Linux", cpu: "AMD Ryzen 7 5800X 8-Core Processor", ram_gb: 32, gpus: [], vram_gb: 0 } };
    expect(cardFromResult(cpu)).toMatchObject({ machine: "Ryzen 7 5800X", cpu: null, vramGb: null });
  });

  it("is not offered for runs that prove nothing or lack the machine or a single-request speed", () => {
    expect(canMakeCard({ ...base, validity: "invalid" })).toBe(false);
    expect(canMakeCard({ ...base, hardware: null })).toBe(false);
    expect(canMakeCard({ ...base, source: "llmbench" })).toBe(false);
    expect(canMakeCard({ ...base, scenarios: base.scenarios.map((s) => ({ ...s, concurrency: 4 })) })).toBe(false);
    expect(cardFromResult({ ...base, validity: "noisy" })?.noisy).toBe(true);
  });

  it("only attaches local power to an unambiguous machine", () => {
    const measured = { ...base, gpu: f.sweepResult.gpu, profile: f.profiles[0] };
    expect(cardFromResult(measured)).toMatchObject({ power: { meanW: 250, seconds: 3 }, slots: 4 });
    expect(cardFromResult({ ...measured, endpoint: "remote" })).toBeNull();
    for (const gpus of [[], ["Apple M4"], ["RTX 5090", "RTX 5090"]]) {
      expect(cardFromResult({ ...measured, hardware: { ...measured.hardware!, gpus } })?.power).toBeUndefined();
    }
    expect(splitModel("C:\\Users\\private\\Qwen.gguf").model).toBe("Qwen");
    expect(buildCard([base, { ...base, thinking_requested: "on" }], PLAIN)).toBeNull();
  });

  it("splits a model id into its name and quant", () => {
    expect(splitModel("unsloth/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf")).toEqual({ model: "Qwen3.6-35B-A3B", quant: "UD-Q4_K_XL" });
    expect(splitModel("qwen3.5-9b")).toEqual({ model: "qwen3.5-9b", quant: null });
  });
});

describe("cards of several results", () => {
  const run = (id: string, engine: typeof base.engine, tps: number, extra: Partial<typeof base> = {}) => ({
    ...base, id, engine, engine_version: "1.0", ...extra,
    scenarios: base.scenarios.map((s) => ({ ...s, decode_tps: { ...s.decode_tps, median: tps } })),
  });
  const a = run("a", "llamacpp", 19);
  const b = run("b", "basalt", 80, { created_at: "2026-12-22T15:00:00Z", suite: "standard" });

  it("preserves power and slots per sorted row and removes hidden readings from links", () => {
    const measured = { ...a, gpu: f.sweepResult.gpu, profile: f.profiles[0] };
    const encoded = encodeCard(buildCard([measured, b], PLAIN)!);
    const card = decodeCard(encoded)!;
    expect(card.power).toBeUndefined();
    expect(card.rows[0].power).toBeUndefined();
    expect(card.rows[1]).toMatchObject({ tps: 19, slots: 4, power: { meanW: 250, seconds: 3 } });
    for (const selection of [[measured], [measured, b]]) {
      const hidden = encodeCard(buildCard(selection, { ...PLAIN, hidden: ["power"] })!);
      expect(hidden).not.toContain("250");
      expect(spokenBack(decodeCard(hidden)!)).toContain("4 slots");
      expect(spokenBack(decodeCard(hidden)!)).not.toContain("GPU average");
    }
  });

  it("name the engines when the model is the same, fastest first", () => {
    const c = buildCard([a, b], PLAIN)!;
    expect(c.rows.map((r) => [r.label, r.tps])).toEqual([["Basalt", 80], ["llama.cpp", 19]]);
    expect(c).toMatchObject({ model: cardFromResult(a)!.model, tps: 80, ttft: null, suite: "quick and standard suites" });
    expect(c.since).not.toBeNull();
  });

  it("name the models when they differ", () => {
    const c = buildCard([a, run("c", "llamacpp", 40, { model: "Mistral-Small-Q4_K_M.gguf" })], PLAIN)!;
    expect(c.model).toBe("What runs on my RTX 5090");
    expect(c.rows[0]).toMatchObject({ label: "Mistral-Small", detail: "Q4_K_M, llama.cpp" });
  });

  it("give two runs of the same thing their day", () => {
    const later = run("f", "llamacpp", 25, { created_at: "2026-12-22T15:00:00Z" });
    const details = buildCard([a, later, b], PLAIN)!.rows.map((r) => r.detail);
    expect(details[1]).toContain("22 Dec 2026");
    expect(details[2]).toMatch(/ 20\d\d$/);
    expect(details[0]).not.toMatch(/ 20\d\d$/);
  });

  it("use the maker's words and leave off what they hide", () => {
    const c = buildCard([a, b], { ...PLAIN, title: "My race", labels: { b: "The fast one" }, hidden: ["cpu", "ram", "os"], look: "copper" })!;
    expect(c).toMatchObject({ model: "My race", cpu: null, ramGb: null, os: "", look: "copper" });
    expect(c.rows[0].label).toBe("The fast one");
    expect(buildCard([a], { ...PLAIN, hidden: ["ttft", "prefill", "ticks"] })).toMatchObject({ ttft: null, prefill: null, ticks: false, rows: [] });
  });

  it("keep unlike runs apart: another machine, another thinking state, too many", () => {
    expect(joinProblem([a], b)).toBeNull();
    const other = run("d", "ollama", 10, { hardware: { ...base.hardware!, ram_gb: 64 } });
    const thinks = run("e", "ollama", 10, { thinking: "on", thinking_observed: null });
    expect(joinProblem([a], other)).toBe("Different hardware");
    expect(joinProblem([a], thinks)).toBe("Thinking on, not off");
    expect(joinProblem([a, a, a, a, a], b)).toBe("5 at most");
    expect(buildCard([a, other], PLAIN)).toBeNull();
    expect(buildCard([a, thinks], PLAIN)).toBeNull();
  });
});

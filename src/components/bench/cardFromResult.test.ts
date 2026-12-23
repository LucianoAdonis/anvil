import { describe, expect, it } from "vitest";
import { cardFromResult, canMakeCard, splitModel } from "./cardFromResult";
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

  it("splits a model id into its name and quant", () => {
    expect(splitModel("unsloth/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf")).toEqual({ model: "Qwen3.6-35B-A3B", quant: "UD-Q4_K_XL" });
    expect(splitModel("qwen3.5-9b")).toEqual({ model: "qwen3.5-9b", quant: null });
  });
});

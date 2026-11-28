import { describe, it, expect } from "vitest";
import { validateSubmission } from "./validate";

const NOW = Date.parse("2026-11-28T20:00:00Z");

function good(): Record<string, unknown> {
  return {
    schema: "anvil-share/1",
    install_id: "3f2b6c1e-8a4d-4f7b-9c2e-1d5a6b7c8d9e",
    result_id: "20261128-175430-local-coder-mtp",
    created_at: "2026-11-28T17:54:30Z",
    anvil_version: "0.1.0",
    engine: "lmstudio",
    engine_version: null,
    model: "qwen3.6-35b-a3b",
    suite: "quick",
    thinking: "off",
    context: 32768,
    parallel: 2,
    hardware: { os: "Windows", cpu: "AMD Ryzen 9 9950X3D", ram_gb: 128, gpus: ["NVIDIA GeForce RTX 5090"], vram_gb: 32 },
    validity: "valid",
    scenarios: [
      { id: "chat", concurrency: 1, prompt_tokens: 64, max_tokens: 256, n: 3, ttft_s: 0.07, prefill_tps: 975.4, decode_tps: 216.8, decode_cv: 0.01, aggregate_tps: 166.9, errors: 0 },
      { id: "parallel-2", concurrency: 2, prompt_tokens: 64, max_tokens: 256, n: 4, ttft_s: 0.11, prefill_tps: 671.6, decode_tps: 173.2, decode_cv: 0.05, aggregate_tps: 240.7, errors: 0 },
    ],
    extra_field: "dropped",
  };
}

function errorsOf(body: unknown): string[] {
  const r = validateSubmission(body, NOW);
  return r.ok ? [] : r.errors;
}

describe("validateSubmission", () => {
  it("accepts a real result and drops unknown fields", () => {
    const r = validateSubmission(good(), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.model).toBe("qwen3.6-35b-a3b");
      expect(r.value.scenarios).toHaveLength(2);
      expect("extra_field" in r.value).toBe(false);
    }
  });

  it("rejects non-objects", () => {
    expect(errorsOf(null)).toEqual(["body: must be a JSON object"]);
    expect(errorsOf([1, 2])).toEqual(["body: must be a JSON object"]);
    expect(errorsOf("x")).toEqual(["body: must be a JSON object"]);
  });

  it("collects several problems with their paths", () => {
    const b = good();
    b.schema = "anvil-share/2";
    b.engine = "vllm";
    b.model = "";
    const errs = errorsOf(b);
    expect(errs.some((e) => e.startsWith("schema:"))).toBe(true);
    expect(errs.some((e) => e.startsWith("engine:"))).toBe(true);
    expect(errs.some((e) => e.startsWith("model:"))).toBe(true);
  });

  it("checks ids and versions", () => {
    for (const [k, v] of [["install_id", "not-a-uuid"], ["result_id", "has space"], ["anvil_version", "1.0 beta!"]] as const) {
      const b = good();
      b[k] = v;
      expect(errorsOf(b).some((e) => e.startsWith(`${k}:`))).toBe(true);
    }
    const upper = good();
    upper.install_id = "3F2B6C1E-8A4D-4F7B-9C2E-1D5A6B7C8D9E";
    expect(errorsOf(upper)).toEqual([]);
  });

  it("refuses invalid results and paths as model names", () => {
    const b = good();
    b.validity = "invalid";
    expect(errorsOf(b)).toContain("validity: only valid or noisy results can be shared");
    for (const m of ["C:\\models\\q.gguf", "/home/me/q.gguf", "~/q.gguf", "D:/x.gguf"]) {
      const p = good();
      p.model = m;
      expect(errorsOf(p)).toContain("model: must be a model name, not a path");
    }
    const ok = good();
    ok.model = "unsloth/Qwen3.6-35B-A3B-GGUF";
    expect(errorsOf(ok)).toEqual([]);
  });

  it("checks timestamps against now", () => {
    const future = good();
    future.created_at = "2026-11-28T20:30:00Z";
    expect(errorsOf(future).some((e) => e.startsWith("created_at:"))).toBe(true);
    const old = good();
    old.created_at = "2024-01-01T00:00:00Z";
    expect(errorsOf(old).some((e) => e.startsWith("created_at:"))).toBe(true);
    const garbage = good();
    garbage.created_at = "yesterday";
    expect(errorsOf(garbage).some((e) => e.startsWith("created_at:"))).toBe(true);
  });

  it("checks numeric ranges and types in scenarios", () => {
    const b = good();
    const sc = (b.scenarios as Record<string, unknown>[])[0];
    sc.decode_tps = 99999;
    sc.concurrency = 1.5;
    sc.ttft_s = "0.1";
    const errs = errorsOf(b);
    expect(errs.some((e) => e.startsWith("scenarios[0].decode_tps:"))).toBe(true);
    expect(errs.some((e) => e.startsWith("scenarios[0].concurrency:"))).toBe(true);
    expect(errs.some((e) => e.startsWith("scenarios[0].ttft_s:"))).toBe(true);
    const nan = good();
    (nan.scenarios as Record<string, unknown>[])[1].prefill_tps = NaN;
    expect(errorsOf(nan).some((e) => e.startsWith("scenarios[1].prefill_tps:"))).toBe(true);
  });

  it("checks scenario count and duplicate ids", () => {
    const none = good();
    none.scenarios = [];
    expect(errorsOf(none).some((e) => e.startsWith("scenarios:"))).toBe(true);
    const dup = good();
    (dup.scenarios as Record<string, unknown>[])[1].id = "chat";
    expect(errorsOf(dup)).toContain("scenarios: duplicate id 'chat'");
    const many = good();
    many.scenarios = Array.from({ length: 13 }, (_, i) => ({ ...(good().scenarios as object[])[0], id: `s${i}` }));
    expect(errorsOf(many).some((e) => e.startsWith("scenarios:"))).toBe(true);
  });

  it("checks hardware", () => {
    const b = good();
    b.hardware = { os: "Windows", cpu: "", ram_gb: -1, gpus: Array(9).fill("GPU"), vram_gb: 32 };
    const errs = errorsOf(b);
    expect(errs.some((e) => e.startsWith("hardware.cpu:"))).toBe(true);
    expect(errs.some((e) => e.startsWith("hardware.ram_gb:"))).toBe(true);
    expect(errs.some((e) => e.startsWith("hardware.gpus:"))).toBe(true);
    const missing = good();
    delete missing.hardware;
    expect(errorsOf(missing).some((e) => e.startsWith("hardware:"))).toBe(true);
  });

  it("allows null optionals and checks them when present", () => {
    const b = good();
    b.context = null;
    b.parallel = null;
    b.engine_version = null;
    expect(errorsOf(b)).toEqual([]);
    b.parallel = 0;
    b.context = 1.5;
    const errs = errorsOf(b);
    expect(errs.some((e) => e.startsWith("parallel:"))).toBe(true);
    expect(errs.some((e) => e.startsWith("context:"))).toBe(true);
  });
});

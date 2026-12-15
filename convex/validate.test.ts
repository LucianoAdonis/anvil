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

  it("accepts every engine the app can benchmark", () => {
    for (const engine of ["mlxlm", "koboldcpp", "vllm", "basalt", "llamaswap"]) {
      const b = good();
      b.engine = engine;
      expect(errorsOf(b)).toEqual([]);
    }
  });

  it("keeps the settings-not-verified mark and scenario output lengths", () => {
    const b = good();
    b.settings_mismatch = ["slots", "context"];
    (b.scenarios as Record<string, unknown>[])[0].output_tokens = 212.5;
    (b.scenarios as Record<string, unknown>[])[0].ended_early = 2;
    const r = validateSubmission(b, NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.settings_not_verified).toBe(true);
      expect(r.value.settings_mismatch).toEqual(["slots", "context"]);
      expect(r.value.scenarios[0].output_tokens).toBe(212.5);
      expect(r.value.scenarios[0].ended_early).toBe(2);
    }
    const plain = validateSubmission(good(), NOW);
    expect(plain.ok && plain.value.settings_not_verified).toBe(false);
    const bad = good();
    bad.settings_not_verified = "yes";
    expect(errorsOf(bad).some((e) => e.startsWith("settings_not_verified:"))).toBe(true);
  });

  it("collects several problems with their paths", () => {
    const b = good();
    b.schema = "anvil-share/9";
    b.engine = "not-an-engine";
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

describe("validateSubmission, anvil-share/2", () => {
  const quality = () => ({
    version: "anvil-quality/1",
    questions: 41,
    passed: 32,
    accuracy: 32 / 41,
    by_category: { arithmetic: { passed: 9, total: 13 }, code: { passed: 7, total: 10 }, format: { passed: 8, total: 10 }, json: { passed: 8, total: 8 } },
    total_s: 15.2,
    mean_latency_s: 0.37,
    output_tokens: 491,
    output_tps: 32.2,
    errors: 0,
  });
  const level = (agents: number, tps: number) => ({
    agents, wall_s: 11.5, output_tokens: 577, aggregate_tps: tps, latency_p50_s: 0.6, latency_p95_s: 4.7, ttft_p50_s: 0.3,
    fairness: 1, errors: 0, timeouts: 0, cache_reuse_pct: 82.5,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const v2 = (extra: Record<string, unknown>): Record<string, any> => ({ ...good(), schema: "anvil-share/2", run_type: "suite", thinking_observed: "off", ...extra });
  const qualityBody = () => v2({ run_type: "quality", suite: "anvil-quality/1", scenarios: [], quality: quality() });
  const agentsBody = () => v2({ run_type: "multi-agent", suite: "multi-agent", scenarios: [], agents: { turns: 8, system_tokens: 3000, levels: [level(1, 50.4), level(2, 68.9), level(4, 74.8)] } });

  it("keeps the quant and KV type a v2 body reports", () => {
    const r = validateSubmission(v2({ quant: "UD-Q4_K_XL", kv_type: "q8_0" }), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect([r.value.quant, r.value.kv_type]).toEqual(["UD-Q4_K_XL", "q8_0"]);
    const none = validateSubmission(v2({}), NOW);
    if (none.ok) expect([none.value.quant, none.value.kv_type]).toEqual([null, null]);
    expect(errorsOf(v2({ quant: "../etc" })).some((e) => e.startsWith("quant:"))).toBe(true);
  });

  it("still accepts v1 bodies and reads them as speed suites", () => {
    const r = validateSubmission(good(), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect([r.value.schema, r.value.run_type, r.value.thinking_observed, r.value.quality, r.value.agents]).toEqual(["anvil-share/1", "suite", null, null, null]);
  });

  it("v1 bodies keep the v1 rules", () => {
    const b = good();
    b.suite = "multi-agent";
    expect(errorsOf(b).some((e) => e.startsWith("suite:"))).toBe(true);
    b.suite = "quick";
    b.scenarios = [];
    expect(errorsOf(b).some((e) => e.startsWith("scenarios:"))).toBe(true);
  });

  it("accepts a v2 speed suite with observed thinking", () => {
    const r = validateSubmission(v2({ thinking_observed: "mixed" }), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect([r.value.schema, r.value.thinking_observed]).toEqual(["anvil-share/2", "mixed"]);
  });

  it("accepts a quality result and checks its arithmetic", () => {
    const r = validateSubmission(qualityBody(), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.quality?.passed).toBe(32);
    const lying = qualityBody();
    (lying.quality as ReturnType<typeof quality>).accuracy = 1;
    expect(errorsOf(lying)).toContain("quality.accuracy: must equal passed / questions");
    const over = qualityBody();
    (over.quality as ReturnType<typeof quality>).by_category.json = { passed: 9, total: 8 };
    expect(errorsOf(over)).toContain("quality.by_category.json.passed: must not exceed total");
    const badVersion = qualityBody();
    (badVersion.quality as Record<string, unknown>).version = "mmlu";
    expect(errorsOf(badVersion).some((e) => e.startsWith("quality.version:"))).toBe(true);
  });

  it("accepts multi-agent levels and checks them", () => {
    const r = validateSubmission(agentsBody(), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.agents?.levels.map((l) => l.agents)).toEqual([1, 2, 4]);
    const dup = agentsBody();
    (dup.agents as { levels: unknown[] }).levels.push(level(4, 10));
    expect(errorsOf(dup)).toContain("agents.levels: duplicate agent count 4");
    const fast = agentsBody();
    (fast.agents as { levels: Record<string, unknown>[] }).levels[0].aggregate_tps = 99999;
    expect(errorsOf(fast).some((e) => e.startsWith("agents.levels[0].aggregate_tps:"))).toBe(true);
    const none = agentsBody();
    (none.agents as { levels: unknown[] }).levels = [];
    expect(errorsOf(none)).toContain("agents.levels: must be an array of 1 to 8 objects");
  });

  it("requires the summary that matches the run type", () => {
    expect(errorsOf(v2({ run_type: "quality", suite: "anvil-quality/1", scenarios: [] }))).toContain("quality: a quality result needs its quality summary");
    expect(errorsOf(v2({ run_type: "multi-agent", suite: "multi-agent", scenarios: [] }))).toContain("agents: a multi-agent result needs its agent levels");
    expect(errorsOf(v2({ quality: quality() }))).toContain("run_type: a suite result carries scenarios only");
    expect(errorsOf(v2({ scenarios: [] }))).toContain("scenarios: a suite result needs at least one scenario");
    expect(errorsOf(v2({ run_type: "imported" })).some((e) => e.startsWith("run_type:"))).toBe(true);
    expect(errorsOf(v2({ thinking_observed: "unknown" })).some((e) => e.startsWith("thinking_observed:"))).toBe(true);
  });

  it("drops unknown fields in v2 too", () => {
    const r = validateSubmission({ ...qualityBody(), items: [{ answer: "secret" }] }, NOW);
    expect(r.ok && "items" in r.value).toBe(false);
  });
});

// The share contract: anvil-core writes one submission per engine and run type
// (share.rs `share_contract_fixtures_are_current`); every one must pass this validator.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("submissions the app builds", () => {
  // vitest runs from the repository root.
  const path = resolve(process.cwd(), "crates/anvil-core/tests/fixtures/share/submissions.json");
  const subs = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>[];

  it("cover every engine and run type", () => {
    expect(new Set(subs.map((s) => s.engine)).size).toBeGreaterThanOrEqual(19);
    expect(new Set(subs.map((s) => s.run_type))).toEqual(new Set(["suite", "thinking-pair", "parallel-sweep", "quality", "multi-agent"]));
  });

  it.each(subs.map((s) => [`${s.engine} ${s.run_type} ${s.result_id}`, s] as const))("accepts %s", (_name, sub) => {
    const now = Date.parse(String(sub.created_at)) + 60 * 60 * 1000;
    const r = validateSubmission(sub, now);
    expect(r.ok ? [] : r.errors).toEqual([]);
  });

  it("keeps the unverified flag the app sends", () => {
    const sub = subs.find((s) => s.settings_not_verified === true)!;
    const r = validateSubmission(sub, Date.parse(String(sub.created_at)) + 1000);
    expect(r.ok && r.value.settings_not_verified).toBe(true);
  });
});

describe("free text and plausibility", () => {
  it("refuses control and text-direction characters and links in names", () => {
    expect(errorsOf({ ...good(), model: "qwen‮gnp.exe" })).toContain("model: must not contain control or text-direction characters");
    expect(errorsOf({ ...good(), model: "https://spam.example/buy" })).toContain("model: must be a model name, not a link");
    const hw = good().hardware as Record<string, unknown>;
    expect(errorsOf({ ...good(), hardware: { ...hw, cpu: "Ryzen\u0007" } })[0]).toMatch(/hardware.cpu: must not contain/);
    expect(errorsOf({ ...good(), hardware: { ...hw, gpus: ["http://x.example"] } })).toContain("hardware.gpus[0]: must be a GPU name, not a link");
    expect(errorsOf({ ...good(), hardware: { ...hw, cpu: "Intel(R) Core(TM) i9-14900K @ 3.20GHz" } })).toEqual([]);
  });

  it("flags numbers that do not add up without refusing them", () => {
    const body = good();
    const sc = body.scenarios as Record<string, number | string>[];
    // 2 requests at 173 tok/s cannot make 4900 tok/s together; 1000 tokens at 900 tok/s take > 0.5 s.
    sc[1] = { ...sc[1], aggregate_tps: 4900 };
    sc[0] = { ...sc[0], prompt_tokens: 4096, prefill_tps: 900, ttft_s: 0.1, n: 2 };
    const r = validateSubmission(body, NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.flags).toEqual(["ttft_implausible:chat", "few_runs:chat", "aggregate_implausible:parallel-2"]);
    const clean = validateSubmission(good(), NOW);
    expect(clean.ok && clean.value.flags).toEqual([]);
  });
});

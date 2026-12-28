import { describe, expect, it } from "vitest";
import {
  SIM, engineApplies, estimateDecode, estimatePrefill, feelBand, feelIntent, fmtDuration, fmtRange, fmtTps,
  matchThisPc, parseFeelIntent, presetForModel, secondsFor, simCell, simRows, sizeAt, withYourRun, yourRuns,
  type SimMachine, type SimModel,
} from "./simulator";
import type { BenchResult, HardwareInfo } from "./api";
import { hardware, results, pairOff, pairOn, forcedResult, unverifiedResult, importedResult } from "../test/fixtures";

const machine = (id: string): SimMachine => {
  const m = SIM.machines.find((x) => x.id === id);
  if (!m) throw new Error(`no machine ${id}`);
  return m;
};
const model = (id: string): SimModel => {
  const m = SIM.models.find((x) => x.id === id);
  if (!m) throw new Error(`no model ${id}`);
  return m;
};
const engine = (id: string) => SIM.engines.find((e) => e.id === id)!;

describe("dataset", () => {
  it("has unique ids, valid references and https sources", () => {
    const ids = SIM.machines.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    const quants = new Set(SIM.quants.map((q) => q.id));
    for (const m of SIM.models) {
      expect(quants.has(m.quant)).toBe(true);
      for (const q of m.quants) expect(quants.has(q)).toBe(true);
    }
    for (const c of SIM.measured) {
      expect(ids).toContain(c.machine);
      expect(SIM.models.map((m) => m.id)).toContain(c.model);
      expect(SIM.engines.map((e) => e.id)).toContain(c.engine);
      expect(c.decode[0]).toBeGreaterThan(0);
      expect(c.decode[1]).toBeGreaterThanOrEqual(c.decode[0]);
      expect(c.source.startsWith("https://") || c.source.startsWith("local-llm-benchmarks")).toBe(true);
    }
    for (const m of SIM.machines) {
      expect(m.anchor_tg).toBeGreaterThan(0);
      expect(m.anchor_pp).toBeGreaterThan(0);
      expect(m.anchor_src.startsWith("https://")).toBe(true);
    }
    for (const s of SIM.quality.sources) expect(s.url.startsWith("https://")).toBe(true);
  });

  it("contains no em dashes", () => {
    expect(JSON.stringify(SIM)).not.toContain("\u2014");
  });
});

describe("decode estimate reproduces the research script", () => {
  // Values from simulator_estimate.py (research, 2026-12-01), rounded as it prints them.
  const cases: [string, string, number | null, string][] = [
    ["m4-max-40c-128gb", "8b", 73, "fits"],
    ["m4-max-40c-128gb", "70b", 10, "fits"],
    ["m4-max-40c-128gb", "gptoss120", 77, "fits"],
    ["m4-max-40c-128gb", "a3b", 69, "fits"],
    // The research script assumed two thirds of RAM up to 36 GB, so it needed the raised limit
    // here (29, raised); with three quarters above 16 GB (gpu_limit.rs) it fits by default.
    ["m1-pro-16c-32gb", "a3b", 30, "fits"],
    ["m1-pro-16c-32gb", "27b", 10, "fits"],
    ["m1-pro-16c-32gb", "70b", null, "no_fit"],
    ["m3-max-30c-36gb", "a3b", 47, "fits"],
    ["m5-ultra-80c-256gb", "a3b", 134, "fits"],
    ["m1-8c-8gb", "8b", null, "no_fit"],
    ["rtx-3060-12", "27b", 5, "offload"],
    ["rtx-3060-12", "gptoss20", 59, "offload"],
    ["rtx-3060-12", "a3b", 35, "offload"],
    ["rtx-3060-12", "70b", null, "no_fit"],
    ["rtx-4060-8", "14b", 11, "offload"],
    ["rtx-5090-32", "8b", 240, "fits"],
    ["rtx-5090-32", "70b", 3, "offload"],
    ["2x-rtx-3090", "70b", 17, "fits"],
    ["2x-rtx-3090", "gptoss120", 43, "offload"],
    ["cpu-ddr4", "8b", 6, "cpu"],
    ["cpu-ddr4", "gptoss120", null, "no_fit"],
    ["strix-halo-128", "gptoss120", 46, "fits"],
  ];
  it.each(cases)("%s %s", (m, mod, tps, status) => {
    const e = estimateDecode(machine(m), model(mod));
    expect(e.status).toBe(status);
    if (tps == null) expect(e.tps).toBeNull();
    else expect(Math.round(e.tps!)).toBe(tps);
  });

  it("reports the offloaded share", () => {
    expect(Math.round(estimateDecode(machine("rtx-3060-12"), model("27b")).cpuShare * 100)).toBe(46);
  });
});

describe("quants", () => {
  it("scales size by bits per weight", () => {
    const m = model("8b");
    expect(sizeAt(m, "Q4_K_M").gb).toBeCloseTo(4.9);
    expect(sizeAt(m, "Q8_0").gb).toBeCloseTo(4.9 * 8.5 / 4.83);
    // gpt-oss only ships MXFP4: other quants are ignored.
    expect(sizeAt(model("gptoss20"), "Q8_0").gb).toBeCloseTo(12.8);
  });

  it("makes a bigger quant slower and can stop it fitting", () => {
    const m = machine("rtx-4060ti-8");
    const q4 = estimateDecode(m, model("8b"), "Q4_K_M");
    const q8 = estimateDecode(m, model("8b"), "Q8_0");
    expect(q4.status).toBe("fits");
    expect(q8.status).toBe("offload");
    expect(q8.tps!).toBeLessThan(q4.tps!);
    expect(estimateDecode(m, model("8b"), "Q2_K").tps!).toBeGreaterThan(q4.tps!);
  });
});

describe("prefill estimate", () => {
  it("scales the pp512 anchor by active parameters", () => {
    const m = machine("rtx-4090-24");
    const est = estimateDecode(m, model("8b"));
    // 14770.63 x 6.7 / 8
    expect(estimatePrefill(m, model("8b"), est)).toBeCloseTo(12370, -1);
  });

  it("lands within the stated range of measured runs", () => {
    // XD 8B on an M2 Ultra: 1024; llama.cpp guide gpt-oss-20b on a 5080: 7477.
    const m2 = machine("m2-ultra-76c-192gb");
    const p1 = estimatePrefill(m2, model("8b"), estimateDecode(m2, model("8b")))!;
    expect(p1 / 1024).toBeGreaterThan(0.65);
    expect(p1 / 1024).toBeLessThan(1.35);
    const r = machine("rtx-5080-16");
    const p2 = estimatePrefill(r, model("gptoss20"), estimateDecode(r, model("gptoss20")))!;
    expect(p2 / 7477).toBeGreaterThan(0.65);
    expect(p2 / 7477).toBeLessThan(1.35);
  });

  it("is null when the model does not fit", () => {
    const m = machine("m1-8c-8gb");
    expect(estimatePrefill(m, model("8b"), estimateDecode(m, model("8b")))).toBeNull();
  });
});

describe("cells", () => {
  it("uses a measured cell with its source at the default quant", () => {
    const c = simCell(machine("rtx-4090-24"), model("8b"), "Q4_K_M", engine("llamacpp"));
    expect(c.decode).toMatchObject({ low: 127.7, high: 127.7, kind: "measured" });
    expect(c.decode!.source).toContain("XiongjieDai");
    expect(c.prefill).toMatchObject({ low: 6899, kind: "measured" });
  });

  it("falls back to an estimate at another quant", () => {
    const c = simCell(machine("rtx-4090-24"), model("8b"), "Q8_0", engine("llamacpp"));
    expect(c.decode!.kind).toBe("estimate");
    expect(c.decode!.high).toBeGreaterThan(c.decode!.low);
  });

  it("scales a measured llama.cpp speed for other engines", () => {
    const c = simCell(machine("rtx-4090-24"), model("8b"), "Q4_K_M", engine("ollama"));
    expect(c.decode!.kind).toBe("estimate");
    expect(c.decode!.low).toBeCloseTo(127.7 * 0.8);
    expect(c.decode!.high).toBeCloseTo(127.7 * 1.0);
    expect(c.note).toContain("measured llama.cpp");
  });

  it("marks engines that do not run on a machine", () => {
    expect(simCell(machine("rtx-4090-24"), model("8b"), "Q4_K_M", engine("mlx")).state).toBe("not_applicable");
    expect(simCell(machine("m4-10c-24gb"), model("8b"), "Q4_K_M", engine("vllm")).state).toBe("not_applicable");
    expect(engineApplies(engine("vllm"), machine("rx-7900xtx-24"))).toBe(false);
    expect(engineApplies(engine("mlx"), machine("m4-10c-24gb"))).toBe(true);
  });

  it("has no vLLM data for mixture-of-experts models", () => {
    expect(simCell(machine("rtx-4090-24"), model("a3b"), "Q4_K_M", engine("vllm")).state).toBe("no_data");
    // A measured vLLM cell still shows.
    const own = simCell(machine("rtx-5090-32"), model("inkling2mini"), "Q4_K_M", engine("vllm"));
    expect(own.state).toBe("ok");
    expect(own.decode).toMatchObject({ low: 158.2, kind: "reported" });
    expect(simCell(machine("rtx-5090-32"), model("inkling2mini"), "Q8_0", engine("vllm")).state).toBe("no_data");
  });

  it("says won't fit with the memory needed", () => {
    const c = simCell(machine("m1-8c-8gb"), model("8b"), "Q4_K_M", engine("llamacpp"));
    expect(c.state).toBe("no_fit");
    expect(c.note).toMatch(/6 GB/);
  });

  it("gives estimate ranges around the point estimate", () => {
    const m = machine("m5-max-40c-64gb");
    const c = simCell(m, model("27b"), "Q4_K_M", engine("llamacpp"));
    const est = estimateDecode(m, model("27b")).tps!;
    expect(c.decode!.low).toBeCloseTo(est * 0.8);
    expect(c.decode!.high).toBeCloseTo(est * 1.2);
  });
});

describe("this PC", () => {
  it("matches the reference PC's RTX 5090", () => {
    const pc = matchThisPc(hardware);
    expect(pc.baseId).toBe("rtx-5090-32");
    expect(pc.machine!.mem_gb).toBeCloseTo(31.8, 1);
    expect(pc.machine!.ram_gb).toBe(128);
  });

  const hw = (patch: Partial<HardwareInfo>): HardwareInfo => ({ ...hardware, ...patch });
  it("reads Apple chips and memory", () => {
    const pc = matchThisPc(hw({ cpu_brand: "Apple M4 Max", ram_total_bytes: 64 * 1024 ** 3, gpus: [{ name: "Apple M4 Max", vendor: "apple", vram_total_mb: 49152, vram_used_mb: null, driver: null, utilization_pct: null, temperature_c: null }] }));
    expect(pc.baseId).toBe("m4-max-40c-64gb");
    expect(pc.machine!.mem_gb).toBe(64);
    const small = matchThisPc(hw({ cpu_brand: "Apple M4 Max", ram_total_bytes: 36 * 1024 ** 3, gpus: [] }));
    expect(small.baseId).toBe("m4-max-32c-36gb");
  });

  it("tells 4070 Ti Super from 4070 and finds two 3090s", () => {
    const g = (name: string, mb: number) => ({ name, vendor: "nvidia" as const, vram_total_mb: mb, vram_used_mb: null, driver: null, utilization_pct: null, temperature_c: null });
    expect(matchThisPc(hw({ gpus: [g("NVIDIA GeForce RTX 4070 Ti SUPER", 16376)] })).baseId).toBe("rtx-4070tis-16");
    expect(matchThisPc(hw({ gpus: [g("NVIDIA GeForce RTX 4070", 12282)] })).baseId).toBe("rtx-4070-12");
    const two = matchThisPc(hw({ gpus: [g("NVIDIA GeForce RTX 3090", 24576), g("NVIDIA GeForce RTX 3090", 24576)] }));
    expect(two.baseId).toBe("2x-rtx-3090");
    expect(two.machine!.mem_gb).toBe(48);
  });

  it("falls back to CPU only, and admits an unknown GPU", () => {
    expect(matchThisPc(hw({ gpus: [] })).baseId).toBe("cpu-ddr5");
    const unknown = matchThisPc(hw({ gpus: [{ name: "Intel Arc B580", vendor: "intel" as never, vram_total_mb: 12288, vram_used_mb: null, driver: null, utilization_pct: null, temperature_c: null }] }));
    expect(unknown.machine).toBeNull();
    expect(unknown.reason).toContain("Arc B580");
  });
});

describe("your runs", () => {
  it("maps model names to presets", () => {
    expect(presetForModel("qwen3.6-35b-a3b")).toBe("a3b");
    expect(presetForModel("Qwen3-30B-A3B-Instruct")).toBe("a3b");
    expect(presetForModel("gpt-oss-120b")).toBe("gptoss120");
    expect(presetForModel("openai/gpt-oss-20b")).toBe("gptoss20");
    expect(presetForModel("llama-3.3-70b-instruct")).toBe("70b");
    expect(presetForModel("gemma-3-27b-it")).toBe("27b");
    expect(presetForModel("qwen3-14b")).toBe("14b");
    expect(presetForModel("llama-3.1-8b")).toBe("8b");
    expect(presetForModel("qwen3.5-9b")).toBe("8b");
    expect(presetForModel("local-coder")).toBeNull();
    // MLX repo names: the "-8bit" suffix is a quantization, not 8B parameters.
    expect(presetForModel("Llama-3.2-3B-Instruct-8bit")).toBeNull();
    expect(presetForModel("Qwen3.5-9B-8bit")).toBe("8b");
    expect(presetForModel("Qwen3.6-35B-A3B-4bit")).toBe("a3b");
    expect(presetForModel("gpt-oss-20b-MXFP4-Q8")).toBe("gptoss20");
  });

  it("maps the named models before the size rows", () => {
    expect(presetForModel("inkling-2-mini:26b-a5b")).toBe("inkling2mini");
    expect(presetForModel("Inkling-2-Mini-UD-Q4_K_XL")).toBe("inkling2mini");
    expect(presetForModel("Qwen4-35B-A3B-UD-Q4_K_M")).toBe("qwen4a3b");
    expect(presetForModel("gemma4:26b-a4b")).toBe("gemma4a4b");
    expect(presetForModel("Qwen3.8-Flash-Next-UD-IQ4_XS")).toBe("flashnext");
    expect(presetForModel("qwen3.5:122b-a10b")).toBe("a10b");
    expect(presetForModel("GLM-5.3-Flash-UD-IQ4_XS")).toBe("glm53flash");
    expect(presetForModel("qwen3.5-4b")).toBe("4b");
    expect(presetForModel("Qwen3.5-4B-4bit")).toBe("4b");
    // "a3b" and "e4b" are active or effective sizes, never the 4B row.
    expect(presetForModel("kimi-linear-48b-a3b")).toBeNull();
    expect(presetForModel("gemma4:e4b")).toBeNull();
  });

  it("puts an MLX-LM run in the MLX column", () => {
    // A benchmark of mlx_lm.server records engine "mlxlm" and the folder name as the model.
    const mlx: BenchResult = { ...results[0], id: "mlx-run", engine: "mlxlm", model: "Qwen3.5-9B-4bit", created_at: "2026-12-01T21:00:00Z" };
    const runs = yourRuns([...results, mlx], hardware);
    expect(runs.find((r) => r.engine === "mlx")).toMatchObject({ model: "8b", engine: "mlx", decode: 212.4, modelName: "Qwen3.5-9B-4bit" });
    const mac = machine("m4-10c-24gb");
    const cell = simCell(mac, model("8b"), "Q4_K_M", engine("mlx"));
    expect(cell.state).not.toBe("not_applicable");
    expect(withYourRun(cell, runs.find((r) => r.engine === "mlx")).decode).toMatchObject({ low: 212.4, kind: "yours" });
  });

  it("takes the newest valid single-request run per preset and engine", () => {
    const runs = yourRuns(results, hardware);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ model: "a3b", engine: "lmstudio", decode: 212.4, prefill: 900 });
    const newer: BenchResult = { ...results[0], id: "later", created_at: "2026-11-29T12:00:00Z", scenarios: [{ ...results[0].scenarios[0], decode_tps: { ...results[0].scenarios[0].decode_tps, median: 230 } }] };
    const invalid: BenchResult = { ...results[0], id: "bad", created_at: "2026-11-30T12:00:00Z", validity: "invalid" };
    expect(yourRuns([...results, newer, invalid], hardware)[0].decode).toBe(230);
  });

  it("skips runs from other hardware", () => {
    const other: BenchResult = { ...results[0], hardware: { os: "macOS", cpu: "Apple M2", ram_gb: 16, gpus: ["Apple M2"], vram_gb: 0 } };
    expect(yourRuns([other], hardware)).toHaveLength(0);
  });

  it("requires local hardware evidence even when one component's name still matches", () => {
    const r = results[0];
    const saved = r.hardware!;
    const gpu = saved.gpus[0];
    expect(yourRuns([r], null)).toEqual([]);
    expect(yourRuns([{ ...r, hardware: null }], hardware)).toEqual([]);
    for (const change of [{ gpus: ["another GPU"] }, { gpus: [gpu, gpu] }, { cpu: "AMD Ryzen 9 7950X" }, { ram_gb: 64 }, { vram_gb: 16 }]) {
      expect(yourRuns([{ ...r, hardware: { ...saved, ...change } }], hardware)).toEqual([]);
    }
  });

  it("keeps incompatible thinking, settings, sources and scenarios off the local row", () => {
    const r = results[0];
    const sc = r.scenarios[0];
    const bad: BenchResult[] = [
      pairOn, forcedResult, unverifiedResult, importedResult,
      { ...r, thinking_requested: "on" }, { ...r, thinking: "default" },
      { ...r, thinking_observed: { ...pairOff.thinking_observed!, state: "mixed" } },
      { ...r, validity: "noisy" }, { ...r, endpoint: "remote:8080" },
      { ...r, endpoint: "loopback-private" }, { ...r, source: "llmbench" },
      ...[{ id: "long-output" }, { prompt_tokens_target: 4096 }, { ended_early: 1 },
        { errors: ["failure"] }, { concurrency: 2 }].map((change) => ({ ...r, scenarios: [{ ...sc, ...change }] })),
    ];
    bad.forEach((result) => expect(yourRuns([result], hardware)).toEqual([]));
    expect(yourRuns([pairOff], hardware)[0].setup).toContain("observed off");
  });

  it("binds known and assumed quants, and labels unknown legacy settings only on the default row", () => {
    const r = results[0];
    expect(yourRuns([r], hardware, "Q8_0")).toEqual([]);
    expect(yourRuns([r], hardware, "Q4_K_M")[0].setup).toContain("Quant unknown · Thinking requested off · observed not recorded · Slots unknown");
    const tagged = { ...r, model: r.model + "-Q8_0.gguf" };
    expect(yourRuns([tagged], hardware, "Q8_0")[0].setup).toContain("Q8_0 (model name)");
    expect(yourRuns([tagged], hardware, "Q4_K_M")).toEqual([]);
    const measured = { source: "llamacpp-props", quant: "Q6_K", parallel: 3 };
    expect(yourRuns([{ ...tagged, engine_state: measured }], hardware, "Q6_K")).toEqual([]);
    expect(yourRuns([{ ...r, engine_state: measured }], hardware, "Q6_K")[0].setup).toMatch(/Q6_K \(engine\).*Slots 3$/);
    const assumed = { ...r, engine_state: { ...measured, source: "profile" } };
    expect(yourRuns([assumed], hardware, "Q6_K")[0].setup).toMatch(/Q6_K \(assumed\).*Slots 3 \(assumed\)$/);
    expect(yourRuns([assumed], hardware, "Q4_K_M")).toEqual([]);
  });

  it("excludes proxy runs, MoE names that resemble dense models and conflicting evidence", () => {
    const r = results[0];
    const sc = r.scenarios[0];
    expect(presetForModel("Mixtral-8x7B-Instruct")).toBeNull();
    expect(yourRuns([{ ...r, engine: "llamaswap" }], hardware)).toEqual([]);
    const tagged = { ...r, model: r.model + "-Q4_K_M", engine_state: { source: "profile", quant: "Q8_0" } };
    expect(yourRuns([tagged], hardware, "Q4_K_M")).toEqual([]);
    for (const flag of [{ thinking_signals: ["think_tags"] }, { reasoning_tokens: 5 }, { ended_early: true }]) {
      const req = { ttft_s: 1, e2e_s: 4, prompt_tokens: 64, output_tokens: 50, prefill_tps: 64, decode_tps: 12,
        engine_prefill_tps: null, engine_decode_tps: null, token_source: "server", ...flag };
      expect(yourRuns([{ ...r, scenarios: [{ ...sc, requests: [req] }] }], hardware)).toEqual([]);
    }
  });

  it("never invents a local prefill rate or overrides a no-fit warning", () => {
    const r = results[0];
    const sc = r.scenarios[0];
    const run = yourRuns([{ ...r, scenarios: [{ ...sc, prefill_tps: { ...sc.prefill_tps, n: 0 } }] }], hardware)[0];
    const pc = matchThisPc(hardware).machine!;
    const cell = simCell(pc, model("a3b"), "Q4_K_M", engine("lmstudio"));
    expect(withYourRun(cell, run).prefill).toBeNull();
    const noFit = simCell(machine("m1-8c-8gb"), model("a3b"), "Q4_K_M", engine("lmstudio"));
    expect(withYourRun(noFit, run).state).toBe("no_fit");
  });

  it("overlays your run on a cell", () => {
    const pc = matchThisPc(hardware).machine!;
    const cell = simCell(pc, model("a3b"), "Q4_K_M", engine("lmstudio"));
    const run = yourRuns(results, hardware)[0];
    const mine = withYourRun(cell, run);
    expect(mine.decode).toMatchObject({ low: 212.4, kind: "yours" });
    expect(mine.prefill).toMatchObject({ low: 900, kind: "yours" });
  });
});

describe("feel and formatting", () => {
  it("bands", () => {
    expect(feelBand(5).label).toBe("Slow");
    expect(feelBand(10).label).toBe("Usable");
    expect(feelBand(25).label).toBe("Comfortable");
    expect(feelBand(60).label).toBe("Quick");
    expect(feelBand(300).label).toBe("Very quick");
  });

  it("formats speeds and ranges", () => {
    expect(fmtTps(7.25)).toBe("7.3");
    expect(fmtTps(7)).toBe("7");
    expect(fmtTps(61.4)).toBe("61");
    expect(fmtTps(1234)).toBe("1.2k");
    expect(fmtTps(14970)).toBe("15k");
    expect(fmtRange({ low: 50, high: 75, kind: "estimate" })).toBe("50 to 75");
    expect(fmtRange({ low: 77, high: 77, kind: "measured" })).toBe("77");
  });

  it("formats durations", () => {
    expect(fmtDuration(0.4)).toBe("under 1 s");
    expect(fmtDuration(15)).toBe("15 s");
    expect(fmtDuration(80)).toBe("1 min 20 s");
    expect(fmtDuration(120)).toBe("2 min");
    expect(fmtDuration(1500)).toBe("25 min");
    expect(fmtDuration(7500)).toBe("2 h 5 min");
    expect(fmtDuration(secondsFor(300, 0))).toBe("forever");
    expect(secondsFor(1000, 50)).toBe(20);
  });

  it("round-trips the feel intent", () => {
    expect(parseFeelIntent(feelIntent(61.04, 900.4))).toEqual({ decode: 61, prefill: 900 });
    expect(parseFeelIntent(feelIntent(20))).toEqual({ decode: 20, prefill: null });
    expect(parseFeelIntent("feel:{bad")).toBeNull();
    expect(parseFeelIntent("feel:{\"decode\":-1}")).toBeNull();
    expect(parseFeelIntent(null)).toBeNull();
  });
});

describe("named models", () => {
  it("lands the Inkling 2 Mini estimate near its llama.cpp measurements", () => {
    // RTX 3060 12 GB with experts in system RAM: 22.5 measured.
    const r3060 = estimateDecode(machine("rtx-3060-12"), model("inkling2mini"));
    expect(r3060.status).toBe("offload");
    expect(r3060.tps!).toBeGreaterThan(22.5 * 0.8);
    expect(r3060.tps!).toBeLessThan(22.5 * 1.2);
    // Prefill on Strix Halo: 361 measured at an 8K prompt.
    const strix = machine("strix-halo-128");
    const pp = estimatePrefill(strix, model("inkling2mini"), estimateDecode(strix, model("inkling2mini")))!;
    expect(pp).toBeGreaterThan(361 * 0.65);
    expect(pp).toBeLessThan(361 * 1.35);
  });

  it("sizes the big MoE models for the machines that hold them", () => {
    expect(estimateDecode(machine("m3-ultra-80c-512gb"), model("glm53flash")).status).toBe("fits");
    expect(estimateDecode(machine("rtx-4090-24"), model("glm53flash")).status).toBe("no_fit");
    expect(estimateDecode(machine("rtx-5090-32"), model("flashnext")).status).toBe("offload");
    // Qwen4-35B-A3B is 35 GB at Q4_K_M, 11.5 GB of it n-gram tables that can stay in system RAM.
    const q4 = model("qwen4a3b");
    const on5090 = estimateDecode(machine("rtx-5090-32"), q4);
    expect(on5090.status).toBe("fits");
    expect(on5090.tps).toBe(estimateDecode(machine("rtx-5090-32"), { ...q4, gb: 20, lookup_gb: 0 }).tps);
    const on3090 = estimateDecode(machine("rtx-3090-24"), q4);
    expect(on3090.status).toBe("offload");
    expect(on3090.cpuShare).toBeLessThan(0.1);
    const noTables = estimateDecode(machine("rtx-3090-24"), { ...q4, lookup_gb: 0 });
    expect(on3090.tps!).toBeGreaterThan(noTables.tps! * 1.5);
    expect(estimateDecode(machine("m4-max-40c-64gb"), model("qwen4a3b")).status).toBe("fits");
  });
});

describe("simRows", () => {
  const row = (id: string, model: string) => {
    const m = SIM.models.find((x) => x.id === model)!;
    const rows = simRows(SIM.machines, m, m.quant, SIM.engines);
    return { rows, hit: rows.find((r) => r.machines.some((x) => x.id === id))! };
  };

  it("joins the memory sizes of one Mac that run a model alike, and loses no machine", () => {
    const { rows, hit } = row("m3-max-40c-64gb", "a3b");
    expect(hit.name).toBe("M3 Max (40-core GPU), 48, 64 or 128 GB");
    expect(rows.flatMap((r) => r.machines).map((m) => m.id).sort()).toEqual(SIM.machines.map((m) => m.id).sort());
  });

  it("keeps a measured size and a size without room on rows of their own", () => {
    expect(row("m4-max-40c-128gb", "a3b").hit.name).toBe("M4 Max (40-core GPU), 128 GB");
    expect(row("m1-pro-16c-16gb", "a3b").hit.machines.map((m) => m.id)).toEqual(["m1-pro-16c-16gb"]);
  });

  it("never joins different PC builds", () => {
    for (const r of row("rtx-4090-24", "a3b").rows.filter((x) => !x.machines[0].chip)) expect(r.machines.length).toBe(1);
  });
});

import { describe, it, expect } from "vitest";
import { matchesFilters, parseFilters } from "../../convex/filters";
import buildsData from "../../data/builds.json";
import type { BuildTier } from "./api";
import { community } from "../test/fixtures";
import {
  applyFilters,
  baseModelKey,
  dateValue,
  engineKindOf,
  fromBuilds,
  fromCommunity,
  gpuClass,
  gpuOf,
  groupRows,
  likeKey,
  modelKey,
  NO_FILTERS,
  normalQuant,
  quantFromName,
  ranks,
  serverFilters,
  sortRows,
  UNMATCHED_LABEL,
} from "./community";
import type { CommunityResult } from "./api";

const NOW = Date.parse("2026-11-30T20:00:00Z");
const builds = fromBuilds((buildsData as unknown as { tiers: BuildTier[] }).tiers);
const shared = community.map(fromCommunity);
const all = [...shared, ...builds];

describe("normalizing", () => {
  it("names the model apart from its quant", () => {
    expect(baseModelKey("Qwen3.8-27B-UD-Q4_K_XL.gguf")).toBe("qwen3.8 27b");
    expect(baseModelKey("Qwen3.8 27B")).toBe("qwen3.8 27b");
    expect(baseModelKey("unsloth/Qwen3.8-Flash-Next-UD-IQ4_XS-00001-of-00003.gguf")).toBe("qwen3.8 flash next");
    expect(baseModelKey("DeepSeek-R1-Distill-Qwen-32B-Q4_K_M.gguf")).toBe("deepseek r1 distill qwen 32b");
    expect(baseModelKey("gpt-oss-120b MXFP4")).toBe("gpt oss 120b");
    expect(quantFromName("unsloth/Qwen3.8-Flash-Next-UD-IQ4_XS-00001-of-00003.gguf")).toBe("UD-IQ4_XS");
    expect(quantFromName("qwen3.6-35b-a3b")).toBeNull();
    expect(normalQuant("MXFP4 (ggml-org GGUF)")).toBe("MXFP4");
    expect(normalQuant(" ")).toBeNull();
  });

  it("keeps the quant in the model key, so a Q4 and a Q8 run never share a group", () => {
    expect(modelKey("Qwen3.8-27B-UD-Q4_K_XL.gguf")).toBe("qwen3.8 27b ud-q4_k_xl");
    expect(modelKey("Qwen3.8 27B", "UD-Q4_K_XL")).toBe("qwen3.8 27b ud-q4_k_xl");
    expect(modelKey("Llama-3.1-8B-Q4_K_M.gguf")).not.toBe(modelKey("Llama-3.1-8B-Q8_0.gguf"));
    expect(modelKey("qwen3.6-35b-a3b", "Q4_K_M")).toBe("qwen3.6 35b a3b q4_k_m");
    expect(modelKey("gpt-oss-120b MXFP4")).toBe("gpt oss 120b mxfp4");
    expect(modelKey("llama3.1:8b")).toBe("llama3.1:8b");
  });

  it("names GPUs and memory classes like the build tiers", () => {
    expect(gpuOf(["NVIDIA GeForce RTX 5090"], 32)).toBe("RTX 5090");
    expect(gpuOf(["NVIDIA GeForce RTX 3090", "NVIDIA GeForce RTX 3090"], 48)).toBe("2x RTX 3090");
    expect(gpuOf(["Apple GPU (unified memory)"], 64)).toBe("Apple GPU");
    expect(gpuOf([], 0)).toBe("CPU only");
    expect(gpuClass(31.8)).toBe("32 GB GPU");
    expect(gpuClass(24)).toBe("24 GB GPU");
    expect(gpuClass(11)).toBe("10 GB GPU");
  });

  it("maps the engine names reporters wrote to engine kinds", () => {
    expect(engineKindOf("llama.cpp llama-bench (Vulkan)")).toBe("llamacpp");
    expect(engineKindOf("LM Studio 0.4.6")).toBe("lmstudio");
    expect(engineKindOf("oMLX v0.3.8")).toBe("other");
  });

  it("reads v1 and v2 shared results", () => {
    const [v1, , quality, agents] = shared;
    expect([v1.source, v1.run, v1.decodeTps, v1.thinkingObserved]).toEqual(["community", "quick", 216.8, null]);
    expect([quality.run, Math.round(quality.accuracy! * 100), quality.decodeTps]).toEqual(["quality", 78, null]);
    expect([agents.run, agents.agentTps, agents.agentAt, agents.thinkingObserved]).toEqual(["multi-agent", 123.4, 4, "on"]);
  });

  it("splits builds.json into reported and reference rows, with sources", () => {
    const reference = builds.filter((r) => r.source === "reference");
    const reported = builds.filter((r) => r.source === "reported");
    expect(reference.length).toBeGreaterThanOrEqual(2);
    expect(reported.length).toBeGreaterThan(20);
    expect(reference.every((r) => r.verdict === "measured" && r.gpu === "RTX 5090")).toBe(true);
    expect(reported.every((r) => r.sourceUrl?.startsWith("https://"))).toBe(true);
    expect(reported.some((r) => r.verdict === "snippet")).toBe(true);
    expect(builds.find((r) => r.baseModel === "gpt oss 120b" && r.quant === "MXFP4" && r.hardwareClass === "24 GB GPU")).toBeTruthy();
  });

  it("keeps the reference PC's forced thinking separate from its request", () => {
    const distill = builds.find((r) => r.source === "reference" && r.model.startsWith("DeepSeek R1 Distill"))!;
    expect(distill.thinking).toBe("off");
    expect(distill.thinkingObserved).toBe("on");
  });

  it("does not infer an observation from a reference request or vice versa", () => {
    const tier = (buildsData as unknown as { tiers: BuildTier[] }).tiers[0];
    const report = { ...tier.reports[0], origin: "reference_pc" };
    const [request, observation] = fromBuilds([{ ...tier, reports: [
      { ...report, test: "Anvil standard suite, thinking off" },
      { ...report, test: "Anvil standard suite, thinking observed on" },
    ] }]);
    expect(request.thinkingObserved).toBeNull();
    expect(observation.thinking).toBe("n/a");
    expect(observation.thinkingObserved).toBe("on");
    expect(likeKey(observation)).toBe(`alone:${observation.key}`);
  });

  it("dates a year or month report at the end of that period", () => {
    expect(dateValue("2026")).toBe(Date.parse("2026-12-31"));
    expect(dateValue("2025-08")).toBe(Date.parse("2025-08-28"));
  });
});

describe("filtering", () => {
  it("keeps each source apart", () => {
    const only = applyFilters(all, { ...NO_FILTERS, sources: ["reference"] }, NOW);
    expect(only.length).toBeGreaterThan(0);
    expect(only.every((r) => r.source === "reference")).toBe(true);
  });

  it("filters by model, engine, hardware, run, thinking, date and verdict", () => {
    const f = (x: Partial<typeof NO_FILTERS>) => applyFilters(all, { ...NO_FILTERS, ...x }, NOW);
    expect(f({ model: "qwen3.8 27" }).every((r) => r.modelKey.startsWith("qwen3.8 27b"))).toBe(true);
    expect(f({ engine: "ollama" }).map((r) => r.model)).toContain("llama3.1:8b");
    expect(f({ hardware: "gpu:RTX 5090" }).every((r) => r.gpu === "RTX 5090")).toBe(true);
    expect(f({ hardware: "class:24 GB GPU" }).every((r) => r.hardwareClass === "24 GB GPU")).toBe(true);
    expect(f({ run: "multi-agent" }).map((r) => r.key)).toEqual(["c:k4"]);
    expect(f({ thinking: "on" }).map((r) => r.key)).toContain("c:k4");
    expect(f({ thinking: "off" }).map((r) => r.key)).not.toContain("c:k4");
    expect(f({ days: 30 }).every((r) => dateValue(r.date) >= NOW - 30 * 86400000)).toBe(true);
    expect(f({ verdict: "snippet" }).every((r) => r.source === "reported")).toBe(true);
  });

  it("filters by observations even if the server also returned requests without observations", () => {
    const keys = (thinking: string) => applyFilters(shared, { ...NO_FILTERS, thinking }, NOW).map((r) => r.key);
    expect(keys("off")).toEqual(["c:k3"]);
    expect(keys("on")).toEqual(["c:k4"]);
    expect(keys("unknown")).toEqual(["c:k1", "c:k2"]);
  });

  it("keeps the same observations with and without server filtering, including engine defaults", () => {
    const samples = ["off", "on", "default"].flatMap((request) =>
      ["off", "on", "mixed", null].map((observed) => ({
        ...community[0], _id: `${request}-${observed}`, thinking: request, thinkingObserved: observed,
      })),
    );
    for (const thinking of ["off", "on", "mixed", "unknown"]) {
      const filters = { ...NO_FILTERS, thinking };
      const query = new URLSearchParams(serverFilters(filters, NOW));
      const server = parseFilters((name) => query.get(name));
      const matches = samples.filter((r) => matchesFilters(r, server));
      const expected = samples.filter((r) => (r.thinkingObserved ?? "unknown") === thinking).map(fromCommunity);
      expect(applyFilters(matches.map(fromCommunity), filters, NOW)).toEqual(expected);
      expect(applyFilters(samples.map(fromCommunity), filters, NOW)).toEqual(expected);
    }
  });

  it("turns filters into server parameters only where the server can apply them", () => {
    expect(serverFilters(NO_FILTERS, NOW)).toEqual({});
    expect(serverFilters({ ...NO_FILTERS, engine: "llamacpp", run: "quality", thinking: "on", verdict: "noisy", hardware: "gpu:RTX 5090", days: 30 }, NOW)).toEqual({
      engine: "llamacpp", run_type: "quality", thinking: "on", validity: "noisy", gpu: "RTX 5090", since: "2026-10-31",
    });
    expect(serverFilters({ ...NO_FILTERS, run: "standard", verdict: "measured", thinking: "unknown", hardware: "class:32 GB GPU" }, NOW)).toEqual({ suite: "standard" });
  });
});

describe("sorting and grouping", () => {
  it("sorts by the chosen metric, rows without it last", () => {
    const s = sortRows(shared, "decode");
    expect(s.map((r) => r.key)).toEqual(["c:k1", "c:k2", "c:k3", "c:k4"]);
    expect(sortRows(shared, "accuracy")[0].key).toBe("c:k3");
    expect(sortRows(shared, "agents")[0].key).toBe("c:k4");
    expect(sortRows(shared, "date")[0].key).toBe("c:k4");
  });

  it("groups by model across sources, and by GPU, memory class and engine", () => {
    const byModel = groupRows(all, "model", "decode");
    const qwen = byModel.find((g) => g.key === "qwen3.8 27b ud-q4_k_xl")!;
    expect(qwen.label).toBe("qwen3.8 27b UD-Q4_K_XL");
    expect(new Set(qwen.rows.map((r) => r.source))).toEqual(new Set(["community", "reference"]));
    expect(groupRows(all, "gpu", "decode").find((g) => g.key === "RTX 5090")!.rows.length).toBeGreaterThan(4);
    expect(groupRows(all, "class", "decode").map((g) => g.key)).toContain("Apple Silicon, 64 GB");
    expect(groupRows(shared, "engine", "decode").map((g) => g.label)).toEqual(["LM Studio", "Ollama", "llama.cpp"]);
    expect(groupRows(all, "none", "decode")).toHaveLength(1);
  });
});

describe("like for like", () => {
  // The same LM Studio quick run, thinking off, on three PCs; one Q8_0 run; one with thinking on.
  const k1 = community[0];
  const extra: CommunityResult[] = [
    { ...k1, _id: "k5", hardware: { ...k1.hardware, gpus: ["NVIDIA GeForce RTX 4090"], vram_gb: 24 }, chatDecodeTps: 150 },
    { ...k1, _id: "k6", hardware: { ...k1.hardware, gpus: ["NVIDIA GeForce RTX 3090"], vram_gb: 24 }, chatDecodeTps: 120 },
    { ...k1, _id: "k7", quant: "Q8_0", chatDecodeTps: 300 },
    { ...k1, _id: "k8", thinking: "on", thinkingObserved: "on", chatDecodeTps: 400 },
  ];
  const rows = [...community, ...extra].map(fromCommunity);

  it("groups by model, quant, engine, run and thinking, and ranks only inside a group", () => {
    const groups = groupRows([...rows, ...builds], "like", "decode");
    const same = groups.find((g) => g.rows.some((r) => r.key === "c:k1"))!;
    expect(same.rows.map((r) => r.key)).toEqual(["c:k1", "c:k5", "c:k6"]);
    expect(same.label).toBe("qwen3.6 35b a3b (quant unknown)");
    expect(same.detail).toBe("LM Studio, Quick suite, thinking requested off, observation unavailable");
    expect(ranks(same, "decode")).toEqual([1, 2, 3]);
    expect(ranks(same, "date")).toEqual([null, null, null]); // no rank when sorting by date
    // The faster Q8_0 and thinking-on runs are not ranked above it: they stand alone.
    const last = groups[groups.length - 1];
    expect(last.label).toBe(UNMATCHED_LABEL);
    expect(last.ranked).toBe(false);
    expect(last.rows.map((r) => r.key)).toEqual(expect.arrayContaining(["c:k7", "c:k8"]));
    expect(ranks(last, "decode").every((x) => x == null)).toBe(true);
    // Every ranked group holds rows that agree on all five.
    for (const g of groups.filter((x) => x.ranked)) {
      expect(new Set(g.rows.map(likeKey)).size).toBe(1);
      expect(g.rows.length).toBeGreaterThan(1);
    }
  });

  it("separates requested-only, observed, forced and engine-default thinking", () => {
    const row = (thinking: string, thinkingObserved: string | null) =>
      fromCommunity({ ...k1, _id: `${thinking}-${thinkingObserved}`, thinking, thinkingObserved });
    const states = [
      row("off", null), row("on", null),
      row("off", "off"), row("off", "on"),
      row("on", "off"), row("on", "on"),
      row("default", "on"), row("default", "off"),
    ];
    expect(new Set(states.map(likeKey)).size).toBe(states.length);
    const forced = row("off", "on");
    const grouped = groupRows([...states, { ...forced, key: "c:forced-again" }], "like", "decode");
    expect(grouped.filter((g) => g.ranked)).toHaveLength(1);
    expect(grouped[0].detail).toBe("LM Studio, Quick suite, thinking requested off, seen on");
    expect(grouped[0].rows.map((r) => r.key)).toEqual(["c:off-on", "c:forced-again"]);
  });

  it("keeps mixed responses visible and unranked even if two runs both report mixed", () => {
    const mixed = fromCommunity({ ...k1, thinkingObserved: "mixed" });
    const rows = [mixed, { ...mixed, key: "c:another" }];
    const filtered = applyFilters(rows, { ...NO_FILTERS, thinking: "mixed" }, NOW);
    const group = groupRows(filtered, "like", "decode")[0];
    expect(group.rows).toHaveLength(2);
    expect(ranks(group, "decode")).toEqual([null, null]);
  });

  it("never ranks a run whose settings were not verified", () => {
    const off = fromCommunity({ ...k1, _id: "k9", settingsNotVerified: true, settingsMismatch: ["slots"], chatDecodeTps: 999 });
    expect(off.unverified).toBe(true);
    expect(likeKey(off)).toBe("alone:c:k9");
    expect(off.note).toContain("Settings not verified (slots differed)");
    expect(fromCommunity(k1).unverified).toBe(false);
  });

  it("never ranks published reports or an unknown thinking state", () => {
    const report = builds.find((r) => r.source === "reported")!;
    expect(likeKey(report)).toBe(`alone:${report.key}`);
    const unknown = fromCommunity(community[1]);
    expect(unknown.thinking).toBe("default");
    expect(likeKey(unknown)).toBe("alone:c:k2");
    // Two identical reports still do not form a ranked group.
    const twins = groupRows([report, { ...report, key: "b:twin" }], "like", "decode");
    expect(twins).toHaveLength(1);
    expect(twins[0].ranked).toBe(false);
  });

  it("ranks nowhere when not grouped like for like", () => {
    for (const by of ["none", "model", "gpu", "class", "engine"] as const) {
      for (const g of groupRows(rows, by, "decode")) expect(ranks(g, "decode").every((x) => x == null)).toBe(true);
    }
  });
});

import { likeKey as likeKeyOf, outliers, groupRows as groupOf } from "./community";

describe("data quality in like-for-like groups", () => {
  const base = community[0];

  it("keeps KV cache type and slots apart", () => {
    const a = fromCommunity({ ...base, _id: "a", kvType: "f16", parallel: 1 });
    const b = fromCommunity({ ...base, _id: "b", kvType: "q8_0", parallel: 1 });
    const c = fromCommunity({ ...base, _id: "c", kvType: "f16", parallel: 4 });
    const d = fromCommunity({ ...base, _id: "d", kvType: "F16", parallel: 1 });
    expect(new Set([likeKeyOf(a), likeKeyOf(b), likeKeyOf(c)]).size).toBe(3);
    expect(likeKeyOf(a)).toBe(likeKeyOf(d));
  });

  it("ranks noisy rows below valid ones", () => {
    const fast = fromCommunity({ ...base, _id: "n", validity: "noisy", chatDecodeTps: 500 });
    const slow = fromCommunity({ ...base, _id: "v", validity: "valid", chatDecodeTps: 100 });
    const g = groupOf([fast, slow], "like", "decode")[0];
    expect(g.rows.map((r) => r.key)).toEqual(["c:v", "c:n"]);
  });

  it("marks values more than 3 times the median as outliers", () => {
    expect(outliers([100, 110, 4900, null, 95])).toEqual([false, false, true, false, false]);
    expect(outliers([100, 4900])).toEqual([false, false]);
  });

  it("carries the server's plausibility flags into the note", () => {
    const r = fromCommunity({ ...base, _id: "f", flags: ["aggregate_implausible:parallel-2"] });
    expect(r.note).toContain("aggregate_implausible:parallel-2");
  });

  it("withholds ranks only for the flagged scenario supplying the displayed number", () => {
    const prefill = {
      id: "prefill-16k", prompt_tokens: 16384, concurrency: 1, max_tokens: 128, n: 3,
      ttft_s: 4, prefill_tps: 4096, decode_tps: 120, decode_cv: 0.02, aggregate_tps: 60, errors: 0,
    };
    const row = (_id: string, speed: number, ...flags: string[]) => fromCommunity({
      ...base, _id, flags, chatDecodeTps: speed, suite: "standard", thinkingObserved: "off",
      scenarios: [{ ...prefill, id: "prefill-4k", prompt_tokens: 4096 }, { ...prefill, prefill_tps: speed * 10 }],
    });
    const chat = row("chat", 400, "few_runs:chat");
    const long = row("long", 300, "ttft_implausible:prefill-16k");
    const other = row("other", 200, "aggregate_implausible:parallel-4", "few_runs:prefill-4k");
    for (const key of ["decode", "prefill"] as const) {
      const group = groupRows([chat, long, other], "like", key)[0];
      expect(group.rows.map((r) => r.key)).toEqual(key === "decode" ? ["c:long", "c:other", "c:chat"] : ["c:chat", "c:other", "c:long"]);
      expect(ranks(group, key)).toEqual([1, 2, null]);
      const pair = groupRows([chat, long], "like", key)[0];
      expect(ranks(pair, key)).toEqual([null, null]);
    }
  });
});

describe("matching measured workloads", () => {
  it("uses reported context in both bundled rows and grouping",()=>{
    const example = (buildsData as unknown as {tiers:BuildTier[]}).tiers.find(t=>t.reports.some(r=>r.context))!;
    const row = example.reports.find(r=>r.context)!;
    expect(fromBuilds([{...example,reports:[row]}])[0].context).toBe(row.context);
    const shared=fromCommunity(community[0]);
    expect(likeKey({...shared,context:9999})).not.toEqual(likeKey(shared));
  });
  it("keeps quality versions, question counts and multi-agent workloads apart",()=>{
    const q = community[2];
    const a = community[3];
    const changedQuality = [q,{...q,quality:{...q.quality!,version:"v3"}},{...q,quality:{...q.quality!,questions:98}}];
    expect(new Set(changedQuality.map(fromCommunity).map(likeKeyOf)).size).toEqual(3);
    const changedAgents = [a,{...a,agents:{...a.agents!,turns:12}},{...a,agents:{...a.agents!,levels:a.agents!.levels.slice(0,1)}}];
    expect(new Set(changedAgents.map(fromCommunity).map(likeKeyOf)).size).toEqual(3);
  });
  it("never gives a rank to a failed best level or a failed quality check",()=>{
    const a = community[3];
    const q = community[2];
    const failedAgents = fromCommunity({...a,agents:{...a.agents!,levels:a.agents!.levels.map(l=>({...l,timeouts:1}))}});
    const failedQuality = fromCommunity({...q,quality:{...q.quality!,errors:2}});
    for(const [r,key] of [[failedAgents,"agents"],[failedQuality,"accuracy"]] as const) {
      const g=groupRows([r,{...r,key:"copy"}],"like",key)[0];
      expect(ranks(g,key)).toEqual([null,null]);
    }
  });
});

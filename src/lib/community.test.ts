import { describe, it, expect } from "vitest";
import buildsData from "../../data/builds.json";
import type { BuildTier } from "./api";
import { community } from "../test/fixtures";
import {
  applyFilters,
  dateValue,
  engineKindOf,
  fromBuilds,
  fromCommunity,
  gpuClass,
  gpuOf,
  groupRows,
  modelKey,
  NO_FILTERS,
  serverFilters,
  sortRows,
} from "./community";

const NOW = Date.parse("2026-11-30T20:00:00Z");
const builds = fromBuilds((buildsData as unknown as { tiers: BuildTier[] }).tiers);
const shared = community.map(fromCommunity);
const all = [...shared, ...builds];

describe("normalizing", () => {
  it("groups file names and reported names under one model key", () => {
    expect(modelKey("Qwen3.8-27B-UD-Q4_K_XL.gguf")).toBe("qwen3.8 27b");
    expect(modelKey("Qwen3.8 27B")).toBe("qwen3.8 27b");
    expect(modelKey("unsloth/Qwen3.8-Flash-Next-UD-IQ4_XS-00001-of-00003.gguf")).toBe("qwen3.8 flash next");
    expect(modelKey("DeepSeek-R1-Distill-Qwen-32B-Q4_K_M.gguf")).toBe("deepseek r1 distill qwen 32b");
    expect(modelKey("gpt-oss-120b MXFP4")).toBe("gpt oss 120b");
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
    expect(builds.find((r) => r.modelKey === "gpt oss 120b" && r.hardwareClass === "24 GB GPU")).toBeTruthy();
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
    const qwen = byModel.find((g) => g.key === "qwen3.8 27b")!;
    expect(new Set(qwen.rows.map((r) => r.source))).toEqual(new Set(["community", "reference"]));
    expect(groupRows(all, "gpu", "decode").find((g) => g.key === "RTX 5090")!.rows.length).toBeGreaterThan(4);
    expect(groupRows(all, "class", "decode").map((g) => g.key)).toContain("Apple Silicon, 64 GB");
    expect(groupRows(shared, "engine", "decode").map((g) => g.label)).toEqual(["LM Studio", "Ollama", "llama.cpp"]);
    expect(groupRows(all, "none", "decode")).toHaveLength(1);
  });
});

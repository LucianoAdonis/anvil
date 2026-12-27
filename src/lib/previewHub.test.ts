import { describe, expect, it } from "vitest";
import { repoHref, scoreIssue, sourceHref, validScore } from "../components/discover/hubEvidence";
import { hubView } from "../test/fixtures";
import { previewHub } from "./previewHub";

describe("Discover catalog screen", () => {
  it("uses the same variant for every package criterion and reports single changes by model", () => {
    const request = { query: "unsloth/Qwen3.8", requirements: { quant: "Q8_0", gpu: "headroom" as const } };
    const none = previewHub(hubView, request);
    expect(none.entries).toEqual([]);
    expect(none.screen).toMatchObject({ relax: { quant: 1, gpu: 1 }, models_before: 1, variants_before: 2 });
    const accepted = previewHub(hubView, { ...request, requirements: { ...request.requirements, gpu: "gpu" } });
    expect(accepted.entries[0].quants.map(q => q.label)).toEqual(["Q8_0"]);
    expect(accepted.entries[0].best_fit).toBe("tight");
    expect(hubView.entries[0].quants).toHaveLength(2);
  });

  it("counts wholly oversized and mixed-size models in the same fit relaxation", () => {
    const data = structuredClone(hubView);
    data.entries[0].quants[1].fit = "too_big";
    data.entries[1].quants[0].label = "Q8_0";
    data.entries[1].best_fit = data.entries[1].quants[0].fit = "too_big";
    const results = previewHub(data, { fits_only: true, requirements: { quant: "Q8_0" } });
    expect(results.entries).toHaveLength(0);
    expect(results.screen?.relax.fits_only).toBe(2);
  });

  it("combines catalog context, runtime, reasoning, input and scored requirements", () => {
    const rules = { min_context: 65536, input: "image", runtime: "lmstudio", thinking: "hybrid", scored: true } as const;
    expect(previewHub(hubView, { requirements: rules }).entries.map(e => e.model.id)).toEqual(["qwen3.8-27b"]);
    const none = previewHub(hubView, { requirements: { ...rules, recommended: true } });
    expect(none.screen?.relax).toEqual({ min_context: 1 });
    expect(none.entries).toHaveLength(0);
  });

  it("preserves filters and ties while changing the sort or reference", () => {
    const result = previewHub(hubView, { sort: "size", reference: "claude-fable-5-2", license: "permissive" });
    expect(result.reference).toBe("claude-fable-5-2");
    expect(result.entries.map(e => e.model.id)).toEqual(["qwen3.8-27b", "gpt-oss-120b"]);
    const cutoff = hubView.entries[2].quants[0].bytes;
    expect(previewHub(hubView, { requirements: { library: "complete", max_bytes: cutoff, single: true } }).entries).toHaveLength(1);
    expect(previewHub(hubView, { requirements: { library: "complete", max_bytes: cutoff - 1 } }).entries).toHaveLength(0);
  });

  it("separates a measured zero from missing, future, unauditable or incompatible scores", () => {
    const score = hubView.entries[0].model.scores.aa_intelligence!;
    expect(validScore({ ...score, value: 0 }, hubView)?.value).toBe(0);
    expect(validScore(null, hubView)).toBeNull();
    for (const bad of [{ index_version: "v99" }, { value: 101 }, { value: NaN }, { variant: "" },
      { as_of: "2026-02-30" }, { as_of: "2030-11-21" }, { source_url: "javascript:alert(0)" }]) {
      expect(scoreIssue({ ...score, ...bad }, hubView)).toBeTruthy();
    }
  });

  it("bounds outgoing links to model sources without credentials, fragments or queries", () => {
    expect(repoHref("organization/example-gguf")).toBe("https://huggingface.co/organization/example-gguf");
    for (const repo of ["https://example.com", "x/../y", "../y", "owner/project#x", "org/thing%2fpath", "org/name?secret"]) {
      expect(repoHref(repo)).toBeNull();
    }
    for (const url of ["https://artificialanalysis.ai.invalid/models/x", "https://artificialanalysis.ai/models/..",
      "https://artificialanalysis.ai/models/x?secret", "https://user@artificialanalysis.ai/models/x"]) {
      expect(sourceHref(url, "models")).toBeNull();
    }
  });
});

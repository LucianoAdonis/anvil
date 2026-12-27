import { describe, expect, it } from "vitest";
import * as f from "../../../test/fixtures";
import type { BenchResult } from "../../../lib/api";
import { buildHistory, filterHistory, INITIAL_FILTERS, repeatFamily } from "./history";

const [base, noisy] = f.results;
const results = [...f.results, f.importedResult, f.forcedResult, f.unverifiedResult, f.qualityResult];
function matches(filters: Partial<typeof INITIAL_FILTERS>, list = results) {
  return filterHistory(buildHistory(list), { ...INITIAL_FILTERS, ...filters }, new Set()).map(r => r.id);
}

describe("History list", () => {
  it("finds every word in run metadata, regardless of order or case", () => {
    expect(matches({ search: "  5090  FAST b11541 qWeN  " })).toEqual([f.unverifiedResult.id]);
    expect(matches({ search: "studio LM thinking off llmbench" })).toEqual([f.importedResult.id]);
    expect(matches({ search: "120000 9950x3d" })).toEqual([base.id]);
    expect(matches({ search: "Q4_K_XL" })).toEqual([f.unverifiedResult.id]);
    expect(matches({ search: "5090 no-such-label" })).toEqual([]);
  });

  it("keeps search out of server details, model paths and raw responses", () => {
    const r = { ...f.unverifiedResult, endpoint: "denali", profile: { ...f.unverifiedResult.profile!, model: "private-directory/model.gguf" } };
    expect(matches({ search: "denali" }, [r])).toEqual([]);
    expect(matches({ search: "private-directory" }, [r])).toEqual([]);
    expect(matches({ search: "contains" }, [f.qualityResult])).toEqual([]);
  });

  it("combines filters, keeping requested and observed thinking distinct", () => {
    expect(matches({ engine: "lmstudio", requested: "off", observed: "on", verdict: "noisy" })).toEqual([f.forcedResult.id]);
    expect(matches({ observed: "unknown", requested: "default" })).toEqual([noisy.id]);
    expect(matches({ type: "quality", suite: "anvil-quality/1" })).toEqual([f.qualityResult.id]);
    expect(matches({ slots: "1" })).toEqual([f.unverifiedResult.id]);
    expect(matches({ slots: "4" })).toEqual([]);
    expect(matches({ slots: "unknown", source: "llmbench" })).toEqual([f.importedResult.id]);
  });

  it("uses inclusive local calendar days, excluding undated records only for date filters", () => {
    const days = ["2026-01-03T00:00:00", "2026-01-03T23:59:59.999", "2026-01-04T00:00:00", "2026-01-03", "unknown"];
    const list = days.map((created_at, i) => ({ ...base, id: String(i), created_at }));
    expect(matches({ from: "2026-01-03", through: "2026-01-03" }, list)).toEqual(["1", "0", "3"]);
    expect(matches({ from: "2026-01-04" }, list)).toEqual(["2"]);
    expect(matches({ through: "2026-01-02" }, list)).toEqual([]);
    expect(matches({ sort: "oldest" }, list)).toEqual(["0", "3", "1", "2", "4"]);
  });

  it("surfaces warning runs even when their verdict says valid", () => {
    expect(matches({ issue: "settings" })).toEqual([f.unverifiedResult.id]);
    expect(matches({ issue: "early" })).toEqual([f.unverifiedResult.id]);
    expect(matches({ issue: "forced" })).toEqual([f.forcedResult.id]);
    expect(matches({ issue: "errors" })).toEqual([noisy.id]);
    expect(matches({ issue: "any" })).toEqual([f.forcedResult.id, f.unverifiedResult.id, noisy.id]);
    expect(matches({ issue: "any", verdict: "valid" })).toEqual([f.unverifiedResult.id]);
  });

  it("distinguishes failed requests from wrong answers in tool and code checks", () => {
    const list = [
      f.toolCheckResult, f.codeCheckResult,
      { ...f.toolCheckResult, id: "tools", tool_check: { ...f.toolCheckResult.tool_check!, errors: 1 } },
      { ...f.codeCheckResult, id: "code", code_check: { ...f.codeCheckResult.code_check!, errors: 2 } },
    ];
    expect(matches({ issue: "errors" }, list)).toEqual(["tools", "code"]);
    expect(matches({ issue: "any" }, list)).toEqual(["tools", "code"]);
    expect(buildHistory(list).issueCounts.get("errors")).toBe(2);
  });

  it("never ranks pinned invalid runs or runs with different thinking states together", () => {
    const reference = f.pairOff;
    const list: BenchResult[] = [reference, { ...reference, id: "peer" },
      { ...reference, id: "invalid", validity: "invalid" },
      { ...reference, id: "requested", thinking_requested: "on" },
      { ...reference, id: "observed", thinking_observed: f.pairOn.thinking_observed },
      { ...reference, id: "other observed", thinking_observed: f.pairOn.thinking_observed },
    ];
    const index = buildHistory(list);
    const pins = new Set(list.slice(1).map(r => r.id));
    for (const sort of ["newest", "oldest", "model", "engine", "suite", "decode"]) {
      const rows = filterHistory(index, { ...INITIAL_FILTERS, pinned: true, focus: { kind: "race", id: reference.id }, sort }, pins);
      expect(rows.map(r => r.id)).toEqual(["peer"]);
    }
    expect(index.marks.get("invalid")).toMatchObject({ mark: null, struck: true });
    expect(index.marks.get("observed")?.field).toBe(2);
  });

  it("keeps mixed, noisy, unmatched and unmeasured runs out of a focused timing group", () => {
    const reference = f.pairOff;
    const twin: BenchResult = { ...reference, id: "twin", engine: "llamacpp", scenarios: base.scenarios };
    const list: BenchResult[] = [twin, reference, f.pairOn, { ...reference, id: "missing", scenarios: [] },
      { ...reference, id: "noisy", validity: "noisy" },
      { ...reference, id: "slots", profile: f.unverifiedResult.profile },
      { ...reference, id: "unobserved", thinking_observed: null },
      { ...reference, id: "mixed", thinking_observed: { ...reference.thinking_observed!, state: "mixed" } },
      { ...reference, id: "machine", hardware: null },
      { ...reference, id: "requested", thinking_requested: "on" },
    ];
    expect(matches({ focus: { kind: "race", id: reference.id }, sort: "decode" }, list)).toEqual([reference.id, twin.id]);
    expect(matches({ focus: { kind: "race", id: "missing" } }, list)).toEqual([]);
    expect(matches({ focus: { kind: "race", id: "deleted" } }, list)).toEqual([]);
  });

  it("follows branches, missing parents and cycles without including unrelated runs", () => {
    const list = [
      { ...base, id: "a", repeat_of: "missing" }, { ...base, id: "b", repeat_of: "missing" },
      { ...base, id: "c", repeat_of: "b" }, { ...base, id: "d", repeat_of: "e" }, { ...base, id: "e", repeat_of: "d" },
    ];
    const index = buildHistory(list);
    expect(repeatFamily(index, "c")).toEqual(new Set(["a", "b", "c"]));
    expect(repeatFamily(index, "d")).toEqual(new Set(["d", "e"]));
    expect(matches({ focus: { kind: "family", id: "a" } }, list)).toEqual(["a", "b", "c"]);
    expect(matches({ issue: "orphan" }, list)).toEqual(["a", "b"]);
  });
});

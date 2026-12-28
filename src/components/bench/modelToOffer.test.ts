import { describe, it, expect } from "vitest";
import type { EngineModel, EngineRun } from "../../lib/api";
import { modelToOffer } from "./modelToOffer";

const URL = "http://127.0.0.1:9931";
const model = (id: string, loaded: boolean): EngineModel => ({ id, loaded, context_length: null, quantization: null, embedding: false });
const run = (id: string, started_at: string | null, over: Partial<EngineRun> = {}): EngineRun => ({
  key: id, engine: "llamacpp", base_url: URL, state: "running", pid: null, exit_code: null, started_at,
  command: [], last_lines: [], loaded_models: [id], version: null, can_restart: true, note: null, ...over,
});

describe("the model Benchmarks selects by itself", () => {
  const two = [model("a", true), model("b", true), model("c", false)];

  it("takes the model started last when several are in memory", () => {
    expect(modelToOffer(two, URL, [run("a", "2026-12-28T10:00:00Z"), run("b", "2026-12-28T11:00:00Z")])?.id).toBe("b");
    expect(modelToOffer(two, "http://localhost:9931/", [run("b", "2026-12-28T11:00:00Z")])?.id).toBe("b");
  });

  it("ignores runs that ended, serve elsewhere or name a model no longer in memory", () => {
    const later = "2026-12-28T12:00:00Z";
    expect(modelToOffer(two, URL, [
      run("a", "2026-12-28T10:00:00Z"),
      run("b", later, { state: "stopped" }),
      run("b", later, { base_url: "http://127.0.0.1:8080" }),
      run("c", later),
    ])?.id).toBe("a");
  });

  it("falls back to the first in memory, then the first listed", () => {
    expect(modelToOffer([model("c", false), model("a", true), model("b", true)], URL, [])?.id).toBe("a");
    expect(modelToOffer([model("c", false), model("d", false)], URL, [])?.id).toBe("c");
    expect(modelToOffer([], URL, [])).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import type { EngineRun, EngineStatus } from "../../lib/api";
import { runningRows } from "./running";

const url = "http://127.0.0.1:9931";
const run = (key: string, over: Partial<EngineRun>): EngineRun => ({
  key, engine: "llamacpp", base_url: url, state: "running", pid: null, exit_code: null, started_at: "2026-12-12T18:00:00Z",
  command: [], last_lines: [], loaded_models: [], version: "b12359", can_restart: true, note: null, ...over,
}) as EngineRun;

describe("runningRows with the llama.cpp router", () => {
  it("shows each routed run with its own model and context, and the router with every model", () => {
    const router: EngineStatus = {
      kind: "llamacpp", base_url: url, running: true, version: "b12359", note: null,
      models: [
        { id: "small-a", loaded: true, context_length: 8192, embedding: false },
        { id: "small-b", loaded: true, context_length: 32768, embedding: false },
      ],
    } as EngineStatus;
    const rows = runningRows({
      runs: [
        run("small-a", { loaded_models: ["small-a"], context: 8192 }),
        run("llamacpp-router", { pid: 7682, loaded_models: ["small-a", "small-b"], context: null, can_restart: false }),
      ],
      detected: [router],
      started: [],
    });
    expect(rows).toHaveLength(2);
    const a = rows.find((r) => r.key === "small-a")!;
    expect(a.models.map((m) => m.id)).toEqual(["small-a"]);
    expect(a.context).toBe(8192);
    const r = rows.find((r) => r.key === "llamacpp-router")!;
    expect(r.models).toEqual([{ id: "small-a", context: 8192 }, { id: "small-b", context: 32768 }]);
    expect(r.context).toBeNull();
  });
});

it("does not claim another engine at the same address or use its loaded model details", () => {
  const rows = runningRows({
    runs: [run("mine", { loaded_models: ["shared"] })],
    started: [],
    detected: [{
      kind: "ollama", base_url: url, running: true, version: null, note: null,
      models: [{ id: "shared", loaded: true, context_length: 4096, embedding: false, remote: true, quantization: null }],
    }],
  });
  expect(rows).toHaveLength(2);
  expect(rows[0].models).toEqual([{ id: "shared", context: null }]);
  expect(rows[1]).toMatchObject({ kind: "ollama", mine: false, models: [{ id: "shared", context: 4096, remote: true }] });
});

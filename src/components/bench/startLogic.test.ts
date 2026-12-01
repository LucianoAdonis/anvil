import { describe, it, expect } from "vitest";
import type { EngineRun, EngineStatus } from "../../lib/api";
import { crashedRun, elapsedText, findReady, nothingReady, sameServer } from "./startLogic";

const eng = (kind: EngineStatus["kind"], base_url: string, models: [string, boolean][], embedding = false): EngineStatus => ({
  kind, base_url, running: true, version: null, note: null,
  models: models.map(([id, loaded]) => ({ id, loaded, context_length: 8192, quantization: null, embedding })),
});

describe("start a model from Benchmarks", () => {
  it("knows when nothing can be benchmarked", () => {
    expect(nothingReady([])).toBe(true);
    expect(nothingReady([eng("lmstudio", "http://127.0.0.1:1234", [["nomic-embed", false]], true)])).toBe(true);
    expect(nothingReady([eng("ollama", "http://127.0.0.1:11434", [["qwen3:4b", false]])])).toBe(false);
  });

  it("compares server addresses loosely", () => {
    expect(sameServer("http://localhost:8080/", "http://127.0.0.1:8080")).toBe(true);
    expect(sameServer("http://127.0.0.1:8080/v1", "http://127.0.0.1:8080")).toBe(true);
    expect(sameServer("http://127.0.0.1:8081", "http://127.0.0.1:8080")).toBe(false);
  });

  it("waits until LM Studio or Ollama lists the model as loaded", () => {
    const lms = eng("lmstudio", "http://127.0.0.1:1234", [["gemma-3-4b", false]]);
    expect(findReady([lms], "lmstudio", "gemma-3-4b", null)).toBeNull();
    const loaded = eng("lmstudio", "http://127.0.0.1:1234", [["gemma-3-4b:2", true]]);
    expect(findReady([loaded], "lmstudio", "gemma-3-4b", null)).toEqual({ base_url: "http://127.0.0.1:1234", model: "gemma-3-4b:2" });
    const ollama = eng("ollama", "http://127.0.0.1:11434", [["qwen3:latest", true]]);
    expect(findReady([ollama], "ollama", "qwen3", null)?.model).toBe("qwen3:latest");
    expect(findReady([ollama], "lmstudio", "qwen3", null)).toBeNull();
  });

  it("matches llama.cpp by the server Anvil started, or by file name", () => {
    const other = eng("llamacpp", "http://127.0.0.1:8081", [["other.gguf", true]]);
    const mine = eng("llamacpp", "http://localhost:8080", [["Qwen3-8B-Q4_K_M.gguf", true]]);
    expect(findReady([other], "llamacpp", "C:/m/Qwen3-8B-Q4_K_M.gguf", "http://127.0.0.1:8080")).toBeNull();
    expect(findReady([other, mine], "llamacpp", "C:/m/Qwen3-8B-Q4_K_M.gguf", "http://127.0.0.1:8080")?.base_url).toBe("http://localhost:8080");
    expect(findReady([other, mine], "llamacpp", String.raw`C:\m\Qwen3-8B-Q4_K_M.gguf`, null)?.model).toBe("Qwen3-8B-Q4_K_M.gguf");
  });

  it("reports a llama-server that exited during the load", () => {
    const run = (state: EngineRun["state"]): EngineRun => ({
      key: "llamacpp-quick", engine: "llamacpp", base_url: "http://127.0.0.1:8080", state, pid: null, exit_code: 1, started_at: null,
      command: [], last_lines: ["load_tensors: offloading", "cudaMalloc failed: out of memory"], loaded_models: [], version: null, can_restart: true, note: null,
    });
    expect(crashedRun([run("running")], "http://127.0.0.1:8080")).toBeNull();
    expect(crashedRun([run("crashed")], "http://127.0.0.1:8080")).toMatch(/out of memory/);
    expect(crashedRun([run("crashed")], null)).toBeNull();
  });

  it("formats the wait", () => {
    expect(elapsedText(12_400)).toBe("12 s");
    expect(elapsedText(125_000)).toBe("2 min 05 s");
  });
});

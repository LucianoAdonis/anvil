import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi() };
});

import { api } from "./api";
import { decisionLine, decisionPort, noteExtra, outcomeLine, readyModel, refusalAfter, refusalOf, startedLine, withConsoleHint } from "./startOutcome";

describe("wording the start guard's answer", () => {
  beforeEach(() => vi.clearAllMocks());

  it("says in one line what a start would do, with its port", () => {
    expect(decisionLine({ action: "start", port: 9931, note: null }).text).toBe("Will start on :9931.");
    const moved = decisionLine({ action: "start", port: 9932, note: "Port 9931 is used by Open WebUI, so llama.cpp starts on :9932." });
    expect(moved.detail).toMatch(/so llama.cpp starts on :9932/);
    const reuse = { action: "reuse" as const, base_url: "http://127.0.0.1:9931", owner: "llamacpp-quick", note: "llama.cpp already serves q.gguf on :9931 (started by Anvil); nothing new was started." };
    expect(decisionLine(reuse, { model: true }).text).toBe("Already serving this model on :9931 (started by Anvil). Nothing new starts.");
    expect(decisionLine({ ...reuse, owner: null }).text).toBe("Already running on :9931 (started outside Anvil). Nothing new starts.");
    expect(decisionLine({ action: "replace", stop: "llamacpp-quick", port: 9931, note: "" }).text).toMatch(/^Will stop .+ first, then start on :9931\.$/);
    expect(decisionPort({ action: "load", base_url: "http://127.0.0.1:1234/", owner: null, note: "" })).toBe(1234);
    expect(decisionPort({ action: "refuse", reason: "no", suggested_port: 9932, can_replace: false })).toBeNull();
  });

  it("keeps only what a note adds to the line", () => {
    expect(noteExtra("Already serving it. It runs with other settings: restart it to apply yours.")).toBe("It runs with other settings: restart it to apply yours.");
    expect(noteExtra("Only one sentence.")).toBeNull();
    expect(noteExtra(null)).toBeNull();
  });

  it("finds the refusal and its ways forward", () => {
    expect(refusalOf({ action: "refuse", reason: "Port 9931 is held.", suggested_port: 9932, can_replace: true })).toEqual({ reason: "Port 9931 is held.", suggestedPort: 9932, canReplace: true });
    expect(refusalOf({ action: "start", port: 9931, note: null })).toBeNull();
    expect(refusalOf(null)).toBeNull();
  });

  it("says plainly that nothing was started when a start reused what runs", () => {
    expect(startedLine({ reused: true, note: "llama.cpp already serves q.gguf on :9931; nothing new was started." })?.text).toBe("llama.cpp already serves q.gguf on :9931; nothing new was started.");
    expect(startedLine({ reused: true, note: "LM Studio has it loaded on :1234." })?.text).toBe("Nothing was started. LM Studio has it loaded on :1234.");
    expect(startedLine({ reused: true, note: null })?.text).toBe("Nothing was started. It was already running.");
    expect(startedLine({ reused: false, note: "Port 9931 is used by Open WebUI, so llama.cpp starts on :9932." })?.tone).toBe("info");
    expect(startedLine({ reused: false, note: null })).toBeNull();
  });

  it("words a load or Run outcome without saying the same thing twice", () => {
    expect(outcomeLine({ message: "qwen is already loaded in LM Studio", reused: true, note: null })).toEqual({ tone: "info", text: "Nothing was started. qwen is already loaded in LM Studio", detail: null });
    expect(outcomeLine({ message: "qwen is loaded in LM Studio on :1234", reused: false, note: "qwen is loaded in LM Studio on :1234." }).detail).toBeNull();
    expect(outcomeLine({ message: "llama.cpp is starting with q.gguf on :9932", reused: false, note: "Port 9931 is used by Open WebUI, so llama.cpp starts on :9932." }).detail).toMatch(/starts on :9932/);
  });

  it("knows which model a start is ready with", () => {
    expect(readyModel("llamacpp", "D:/m/q.gguf", false)).toBe("D:/m/q.gguf");
    // A profile's LM Studio load is named after the profile, so any loaded model counts.
    expect(readyModel("lmstudio", "qwen3.6-35b-a3b", false)).toBeNull();
    expect(readyModel("lmstudio", "qwen3.6-35b-a3b", true)).toBe("qwen3.6-35b-a3b");
    expect(readyModel("ollama", "qwen3:4b", true)).toBeNull();
    expect(readyModel("mlxlm", " ", false)).toBeNull();
  });

  it("points at the console once", () => {
    expect(withConsoleHint("llama-server stopped: out of memory")).toBe("llama-server stopped: out of memory Its console is on the Engines page.");
    expect(withConsoleHint("It may still be loading; its console shows what it is doing.")).toBe("It may still be loading; its console shows what it is doing.");
  });

  it("asks the guard again after a failed start, and keeps the start's own words", async () => {
    vi.mocked(api.enginePreflight).mockResolvedValueOnce({ action: "refuse", reason: "guard words", suggested_port: 9932, can_replace: true, examined_port: 9931, default_port: 9931, key: "llamacpp-quick", message: null });
    expect(await refusalAfter({ engine: "llamacpp", model: "D:/m/q.gguf" }, "what the start said")).toEqual({ reason: "what the start said", suggestedPort: 9932, canReplace: true });
    // The guard would start it now: the failure was something else.
    expect(await refusalAfter({ engine: "llamacpp", model: "D:/m/q.gguf" }, "spawn failed")).toBeNull();
    vi.mocked(api.enginePreflight).mockRejectedValueOnce("command engine_preflight not found");
    expect(await refusalAfter({ engine: "llamacpp" }, "spawn failed")).toBeNull();
  });
});

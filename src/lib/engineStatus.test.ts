import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./api", async (orig) => {
  const { mockApi, mockEngineOpsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, engineOpsApi, type EngineRun, type EngineStatus } from "./api";
import { renderHook } from "@testing-library/react";
import { checkedAgo, engineReady, getEngineSnapshot, isStarting, liveRuns, publishDetected, refreshEngines, resetEngineStatus, startingLabel, startOutcome, trackStart, trackStartDetailed, trackStarted, useEngineSlice, useEngineStatus } from "./engineStatus";

const up = (models: { id: string; loaded: boolean }[] = []): EngineStatus => ({
  kind: "lmstudio", base_url: "http://127.0.0.1:1234", running: true, version: null, note: null,
  models: models.map((m) => ({ ...m, context_length: null, quantization: null, embedding: false })),
});

describe("engine status store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Like an older backend: the store falls back to the separate commands (mocked one by one).
    vi.mocked(api.enginesSnapshot).mockRejectedValue("command engines_snapshot not found");
    resetEngineStatus();
  });

  it("knows when a starting engine is ready, by port, with or without a model", () => {
    const s = { id: "s1", kind: "lmstudio" as const, baseUrl: "http://127.0.0.1:1234", wantModel: false };
    expect(engineReady({ presence: null, detected: [] }, s)).toBe(false);
    expect(engineReady({ presence: null, detected: [up()] }, s)).toBe(true);
    expect(engineReady({ presence: null, detected: [up()] }, { ...s, baseUrl: "http://127.0.0.1:1235" })).toBe(false);
    expect(engineReady({ presence: null, detected: [up()] }, { ...s, wantModel: true })).toBe(false);
    expect(engineReady({ presence: null, detected: [up([{ id: "m", loaded: true }])] }, { ...s, wantModel: true })).toBe(true);
    const presence = (server: "off" | "no_model" | "model_loaded" | "locked") => ({ summary: "", engines: [{ kind: "lmstudio" as const, base_url: server === "off" ? null : "http://localhost:1234", app: "background" as const, server, loaded: [], available: 0, version: null, label: "", detail: "", tone: "ok" as const }] });
    expect(engineReady({ presence: presence("off"), detected: [] }, s)).toBe(false);
    expect(engineReady({ presence: presence("no_model"), detected: [] }, s)).toBe(true);
    expect(engineReady({ presence: presence("no_model"), detected: [] }, { ...s, wantModel: true })).toBe(false);
    expect(engineReady({ presence: presence("model_loaded"), detected: [] }, { ...s, wantModel: true })).toBe(true);
    expect(engineReady({ presence: presence("locked"), detected: [] }, { ...s, wantModel: true })).toBe(true);
    expect(startingLabel({ ...s, since: 0, deadline: 1 }, 12_400)).toBe("Starting (12 s)");
  });

  it("shares a refresh that is already running, and a forced one waits for a new answer", async () => {
    const a = refreshEngines();
    const b = refreshEngines();
    expect(a).toBe(b);
    await a;
    expect(api.enginesDetect).toHaveBeenCalledTimes(1);
    expect(getEngineSnapshot().detected).not.toBeNull();
    expect(getEngineSnapshot().presence).not.toBeNull();

    const c = refreshEngines();
    const d = refreshEngines({ force: true });
    await d;
    expect(api.enginesDetect).toHaveBeenCalledTimes(3);
    await c;
  });

  it("keeps the last presence when it fails and reports a detection error", async () => {
    await refreshEngines();
    const before = getEngineSnapshot().presence;
    vi.mocked(engineOpsApi.presence).mockRejectedValueOnce(new Error("old backend"));
    vi.mocked(api.enginesDetect).mockRejectedValueOnce("connection refused");
    await refreshEngines();
    expect(getEngineSnapshot().presence).toBe(before);
    expect(getEngineSnapshot().error).toBe("connection refused");
  });

  it("tracks a start until the engine answers, and gives up after the timeout", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([]);
    vi.mocked(engineOpsApi.presence).mockResolvedValue({ engines: [], summary: "" });
    const done = trackStart("lmstudio", { baseUrl: "http://127.0.0.1:1234", wantModel: true });
    expect(isStarting("lmstudio")).toBe(true);
    // A detection from anywhere (Chat, a benchmark start) settles it.
    publishDetected([up([{ id: "qwen", loaded: true }])]);
    await expect(done).resolves.toBe("ready");
    expect(isStarting("lmstudio")).toBe(false);

    const late = trackStart("ollama", { timeoutMs: 1 });
    await new Promise((r) => setTimeout(r, 5));
    await refreshEngines({ force: true });
    await expect(late).resolves.toBe("timeout");
    expect(getEngineSnapshot().timedOut.map((t) => t.kind)).toEqual(["ollama"]);
    expect(getEngineSnapshot().timedOut[0].message).toMatch(/Ollama was started but is not answering yet/);
  });

  it("settles a start on its run: a crash before readiness wins over a server answering on the port", () => {
    const run = (state: EngineRun["state"], extra: Partial<EngineRun> = {}): EngineRun => ({
      key: "llamacpp-quick", engine: "llamacpp", base_url: "http://127.0.0.1:9931", state, pid: 4242, exit_code: null, started_at: "2026-12-06T10:00:00Z",
      command: [], last_lines: [], loaded_models: [], version: null, can_restart: true, note: null, ...extra,
    });
    const s = { id: "s1", kind: "llamacpp" as const, key: "llamacpp-quick", baseUrl: "http://127.0.0.1:9931", wantModel: true, model: "C:/m/gemma-3-4b-Q4_K_M.gguf", since: 0, deadline: 1_000_000 };
    // Somebody else's llama-server answers on 9931 with a model: not this start being ready.
    const other: EngineStatus = { kind: "llamacpp", base_url: "http://127.0.0.1:9931", running: true, version: null, note: null, models: [{ id: "C:/x/qwen.gguf", loaded: true, context_length: null, quantization: null, embedding: false }] };
    const crashed = run("crashed", { exit_code: 1, note: "Out of GPU memory: lower the context, the KV cache type or the GPU layers." });
    expect(startOutcome({ presence: null, detected: [other], runs: [crashed] }, s, 10)).toEqual({ result: "crashed", message: "llama.cpp stopped before it was ready: Out of GPU memory: lower the context, the KV cache type or the GPU layers." });
    // Still starting while the other server answers: wait.
    expect(startOutcome({ presence: null, detected: [other], runs: [run("starting")] }, s, 10)).toBeNull();
    expect(startOutcome({ presence: null, detected: [], runs: [run("running")] }, s, 10)).toEqual({ result: "ready" });
    // Stopped by the user: cleared without an error.
    expect(startOutcome({ presence: null, detected: [], runs: [run("stopped")] }, s, 10)).toEqual({ result: "stopped" });
    // No run of Anvil's for it and nothing answers: gone at once, said so.
    const gone = startOutcome({ presence: null, detected: [], runs: [] }, s, 10);
    expect(gone?.result).toBe("crashed");
    expect(gone?.message).toMatch(/Anvil holds no run for it and nothing answers on :9931/);
    // Without a run key (an older start), readiness by port and model name.
    const noKey = { ...s, key: null };
    expect(startOutcome({ presence: null, detected: [other], runs: null }, noKey, 10)).toBeNull();
    const mine: EngineStatus = { ...other, models: [{ ...other.models[0], id: "C:/m/gemma-3-4b-Q4_K_M.gguf" }] };
    expect(startOutcome({ presence: null, detected: [mine], runs: null }, noKey, 10)).toEqual({ result: "ready" });
    expect(engineReady({ presence: null, detected: [other] }, noKey)).toBe(false);
  });

  it("follows a crash reported by the snapshot, and never tracks a start that reused a server", async () => {
    const crashedRun: EngineRun = {
      key: "llamacpp-quick", engine: "llamacpp", base_url: "http://127.0.0.1:9931", state: "crashed", pid: 4242, exit_code: 1, started_at: "2026-12-06T10:00:00Z",
      command: [], last_lines: ["error loading model"], loaded_models: [], version: null, can_restart: true, note: "The model could not be loaded: check the file and that this build supports its architecture.",
    };
    vi.mocked(api.enginesSnapshot).mockResolvedValue({ detected: [], presence: { engines: [], summary: "" }, started: [], runs: [crashedRun] });
    const done = trackStart("llamacpp", { key: "llamacpp-quick", baseUrl: "http://127.0.0.1:9931", wantModel: true });
    await expect(done).resolves.toBe("crashed");
    expect(isStarting("llamacpp")).toBe(false);
    const t = getEngineSnapshot().timedOut[0];
    expect(t).toMatchObject({ kind: "llamacpp", crashed: true, key: "llamacpp-quick" });
    expect(t.message).toMatch(/could not be loaded/);
    // One snapshot per refresh: the separate commands are not asked.
    expect(api.enginesDetect).not.toHaveBeenCalled();
    expect(getEngineSnapshot().runs).toEqual([crashedRun]);

    const reused = trackStarted({ engine: "llamacpp", profile: "", base_url: "http://127.0.0.1:9931", reused: true, pid: null });
    expect(isStarting("llamacpp")).toBe(false);
    await expect(reused).resolves.toBe("ready");
  });

  it("tracks two loads into one router apart, each with its own outcome and message", async () => {
    const run = (key: string, state: EngineRun["state"], note: string | null = null): EngineRun => ({
      key, engine: "llamacpp", base_url: "http://127.0.0.1:9931", state, pid: 1, exit_code: state === "crashed" ? 1 : null, started_at: "2026-12-06T10:00:00Z",
      command: [], last_lines: [], loaded_models: [], version: null, can_restart: true, note,
    });
    vi.mocked(api.enginesSnapshot).mockResolvedValue({ detected: [], presence: { engines: [], summary: "" }, started: [], runs: [run("router:a", "starting"), run("router:b", "starting")] });
    const a = trackStartDetailed("llamacpp", { key: "router:a", model: "a.gguf", wantModel: true });
    const b = trackStartDetailed("llamacpp", { key: "router:b", model: "b.gguf", wantModel: true });
    expect(a.id).not.toBe(b.id);
    await vi.waitFor(() => expect(getEngineSnapshot().starting).toHaveLength(2));
    // a crashes, b loads: each start gets its own answer.
    vi.mocked(api.enginesSnapshot).mockResolvedValue({ detected: [], presence: { engines: [], summary: "" }, started: [], runs: [run("router:a", "crashed", "Out of GPU memory"), run("router:b", "running")] });
    await refreshEngines({ force: true });
    await expect(a.done).resolves.toMatchObject({ result: "crashed", message: expect.stringMatching(/Out of GPU memory/) });
    await expect(b.done).resolves.toEqual({ result: "ready" });
    expect(getEngineSnapshot().timedOut.map((t) => t.id)).toEqual([a.id]);
  });

  it("keeps the same objects when a poll brings the same answer, so slices do not change", async () => {
    vi.mocked(api.enginesSnapshot).mockResolvedValue({ detected: [up()], presence: { engines: [], summary: "" }, started: [], runs: [] });
    await refreshEngines();
    const first = getEngineSnapshot().detected;
    vi.mocked(api.enginesSnapshot).mockResolvedValue({ detected: [up()], presence: { engines: [], summary: "" }, started: [], runs: [] });
    await refreshEngines({ force: true });
    expect(getEngineSnapshot().detected).toBe(first);
    let renders = 0;
    const h = renderHook(() => { renders += 1; return useEngineSlice((s) => s.detected); });
    const before = renders;
    await refreshEngines({ force: true });
    expect(renders).toBe(before);
    expect(h.result.current).toBe(first);
    h.unmount();
  });

  it("puts Anvil's live runs first and external servers last", () => {
    const r = (key: string, state: EngineRun["state"], started_at: string | null): EngineRun => ({ key, engine: "llamacpp", base_url: "", state, pid: null, exit_code: null, started_at, command: [], last_lines: [], loaded_models: [], version: null, can_restart: false, note: null });
    const rows = liveRuns([r("ext", "external", null), r("old", "running", "2026-12-06T09:00:00Z"), r("dead", "crashed", "2026-12-06T11:00:00Z"), r("new", "starting", "2026-12-06T10:00:00Z")]);
    expect(rows.map((x) => x.key)).toEqual(["new", "old", "ext"]);
  });

  it("says when the shared state was last checked", () => {
    expect(checkedAgo(null, 5_000)).toBe("Checking");
    expect(checkedAgo(1_000, 4_400)).toBe("Checked 3 s ago");
    expect(checkedAgo(1_000, 1_000 + 125_000)).toBe("Checked 2 min ago");
  });

  it("reads the machine's hardware with the engines, at most every 15 seconds", async () => {
    await refreshEngines();
    await vi.waitFor(() => expect(getEngineSnapshot().hardware).not.toBeNull());
    await refreshEngines({ force: true });
    expect(api.hardware).toHaveBeenCalledTimes(1);
  });

  it("refreshes when the window gets focus again", async () => {
    // The first watching view installs the focus listener (and refreshes, the store being empty).
    const h = renderHook(() => useEngineStatus());
    await vi.waitFor(() => expect(api.enginesDetect).toHaveBeenCalledTimes(1));
    // Focus soon after an answer does not ask again; focus after a while does.
    window.dispatchEvent(new Event("focus"));
    expect(api.enginesDetect).toHaveBeenCalledTimes(1);
    vi.mocked(api.enginesDetect).mockClear();
    const spyNow = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(api.enginesDetect).toHaveBeenCalledTimes(1));
    spyNow.mockRestore();
    h.unmount();
  });
});

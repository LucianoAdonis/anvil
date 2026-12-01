import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./api", async (orig) => {
  const { mockApi, mockEngineOpsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, engineOpsApi, type EngineStatus } from "./api";
import { renderHook } from "@testing-library/react";
import { engineReady, getEngineSnapshot, isStarting, publishDetected, refreshEngines, resetEngineStatus, startingLabel, trackStart, useEngineStatus } from "./engineStatus";

const up = (models: { id: string; loaded: boolean }[] = []): EngineStatus => ({
  kind: "lmstudio", base_url: "http://127.0.0.1:1234", running: true, version: null, note: null,
  models: models.map((m) => ({ ...m, context_length: null, quantization: null, embedding: false })),
});

describe("engine status store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetEngineStatus();
  });

  it("knows when a starting engine is ready, by port, with or without a model", () => {
    const s = { kind: "lmstudio" as const, baseUrl: "http://127.0.0.1:1234", wantModel: false };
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

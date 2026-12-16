import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

import { api, benchApi, type JobDoneEvent } from "./api";
import * as q from "./benchQueue";
import * as f from "../test/fixtures";

const lmstudio = { runType: "suite" as const, engine: "lmstudio" as const, baseUrl: "http://127.0.0.1:1235", model: "qwen3.6-35b-a3b", suite: "quick", thinking: "off" as const, profile: null, levels: null, agentTurns: null, label: null };
const llamacpp = { ...lmstudio, runType: "parallel-sweep" as const, engine: "llamacpp" as const, baseUrl: "http://localhost:8080/", model: "local-coder", suite: null, levels: [1, 2, 4] };

let done: (e: JobDoneEvent) => void = () => {};

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("benchmark queue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    q._resetForTests();
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => { done = cb; return () => {}; });
    vi.mocked(api.benchRun).mockResolvedValue(11);
    vi.mocked(benchApi.runTyped).mockResolvedValue(12);
  });

  it("runs queued runs one at a time, on different engines, in order", async () => {
    q.setCooldown(0);
    q.addToQueue(lmstudio);
    q.addToQueue(llamacpp);
    await q.startQueue();
    await flush();
    expect(api.benchRun).toHaveBeenCalledWith({ base_url: "http://127.0.0.1:1235", model: "qwen3.6-35b-a3b", suite: "quick", engine: "lmstudio", engine_version: null, profile: null, thinking: "off" });
    expect(benchApi.runTyped).not.toHaveBeenCalled();
    expect(q.getQueue().currentJob).toBe(11);

    done({ job: 11, kind: "bench", ok: true, message: "Saved", value: "r1" });
    await flush();
    expect(q.getQueue().items[0]).toMatchObject({ state: "done", resultIds: ["r1"] });
    // localhost and a trailing slash still name the detected llama.cpp server.
    expect(benchApi.runTyped).toHaveBeenCalledWith(expect.objectContaining({ run_type: "parallel-sweep", base_url: "http://127.0.0.1:8080", engine: "llamacpp", model: "local-coder", levels: [1, 2, 4], api_key: null }));

    done({ job: 12, kind: "bench", ok: true, message: "Saved", value: "r2" });
    await flush();
    expect(q.getQueue().phase).toBe("idle");
    expect(q.getQueue().items.map((i) => i.state)).toEqual(["done", "done"]);
  });

  it("skips a run whose engine is not answering and goes on", async () => {
    q.setCooldown(0);
    q.addToQueue({ ...lmstudio, engine: "strata", baseUrl: "http://127.0.0.1:8090" });
    q.addToQueue(lmstudio);
    await q.startQueue();
    await flush();
    expect(q.getQueue().items[0].state).toBe("skipped");
    expect(q.getQueue().items[0].note).toMatch(/Strata is not answering/);
    expect(api.benchRun).toHaveBeenCalledTimes(1);
  });

  it("skips a run whose model the engine no longer lists", () => {
    const t = q.findTarget({ ...lmstudio, model: "gone" }, f.engines);
    expect("reason" in t && t.reason).toMatch(/no longer lists gone/);
  });

  it("pauses between runs", async () => {
    vi.useFakeTimers();
    q.setCooldown(30);
    q.addToQueue(lmstudio);
    q.addToQueue(lmstudio);
    await q.startQueue();
    await flush();
    done({ job: 11, kind: "bench", ok: true, message: "Saved", value: "r1" });
    await flush();
    expect(q.getQueue().phase).toBe("cooldown");
    expect(api.benchRun).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    await flush();
    expect(api.benchRun).toHaveBeenCalledTimes(2);
  });

  it("waits for a set start time", async () => {
    vi.useFakeTimers();
    q.addToQueue(lmstudio);
    await q.startQueue(Date.now() + 60_000);
    expect(q.getQueue().phase).toBe("waiting");
    vi.advanceTimersByTime(59_000);
    await flush();
    expect(api.benchRun).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    await flush();
    expect(api.benchRun).toHaveBeenCalledTimes(1);
  });

  it("stops: cancels the run in progress and keeps the rest", async () => {
    q.addToQueue(lmstudio);
    q.addToQueue(lmstudio);
    await q.startQueue();
    await flush();
    await q.stopQueue();
    expect(api.jobCancel).toHaveBeenCalledWith(11);
    expect(q.getQueue().phase).toBe("idle");
    expect(q.getQueue().items.map((i) => i.state)).toEqual(["cancelled", "pending"]);
  });

  it("after a reload, follows a run the backend still has, and resets one it has not", async () => {
    q.setCooldown(0);
    q.addToQueue(lmstudio);
    q.addToQueue(llamacpp);
    await q.startQueue();
    await flush();
    expect(q.getQueue().items[0]).toMatchObject({ state: "running", job: 11 });
    // The webview reloads while job 11 keeps running in Rust.
    q._reloadForTests();
    vi.mocked(api.benchActive).mockResolvedValue(11);
    await q.reattach();
    expect(q.getQueue()).toMatchObject({ phase: "running", currentJob: 11 });
    done({ job: 11, kind: "bench", ok: true, message: "Saved", value: "r1" });
    await flush();
    expect(q.getQueue().items[0].state).toBe("done");
    expect(benchApi.runTyped).toHaveBeenCalled();

    // Anvil was closed instead: nothing runs, so the item goes back to pending.
    q._reloadForTests();
    vi.mocked(api.benchActive).mockResolvedValue(null);
    await q.reattach();
    expect(q.getQueue().items[1]).toMatchObject({ state: "pending", note: "Interrupted when Anvil closed" });
  });

  it("stops at a benchmark that is already running instead of failing every item", async () => {
    q.setCooldown(0);
    q.addToQueue(lmstudio);
    q.addToQueue(lmstudio);
    vi.mocked(api.benchRun).mockRejectedValue("a benchmark is already running; wait for it to finish or stop it first");
    await q.startQueue();
    await flush();
    expect(q.getQueue().phase).toBe("idle");
    expect(q.getQueue().items.map((i) => i.state)).toEqual(["pending", "pending"]);
    expect(q.getQueue().items[0].note).toMatch(/another benchmark was running/);
  });

  it("moves, removes and describes runs", () => {
    const a = q.addToQueue(lmstudio);
    const b = q.addToQueue(llamacpp);
    q.moveInQueue(b.id, -1);
    expect(q.getQueue().items.map((i) => i.id)).toEqual([b.id, a.id]);
    q.removeFromQueue(b.id);
    expect(q.getQueue().items).toHaveLength(1);
    expect(q.describeItem(lmstudio, "Speed suite")).toBe("Speed suite (quick), LM Studio, qwen3.6-35b-a3b, thinking off");
    expect(q.describeItem(llamacpp)).toBe("parallel-sweep (1, 2, 4), llama.cpp, local-coder, thinking off");
  });

  it("finds the next time of day", () => {
    const now = new Date(2026, 11, 5, 22, 0).getTime();
    expect(new Date(q.nextTimeOfDay("23:30", now)!).getHours()).toBe(23);
    expect(new Date(q.nextTimeOfDay("02:00", now)!).getDate()).toBe(6);
    expect(q.nextTimeOfDay("25:00", now)).toBeNull();
  });
});

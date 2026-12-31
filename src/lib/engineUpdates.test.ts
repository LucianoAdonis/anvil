import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("./api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi() };
});

import { api, type UpdateCheck } from "./api";
import { CHECK_INTERVAL_MS, FIRST_CHECK_MS, checkEngineUpdatesOnOpen, outdated, startEngineUpdateChecks } from "./engineUpdates";
import { settings, updates } from "../test/fixtures";

describe("engine updates", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());

  it("counts engines behind their release, not versions the user keeps on purpose", () => {
    expect(outdated(updates).map((c) => c.kind)).toEqual(["llamacpp"]);
    expect(outdated(updates.map((c): UpdateCheck => ({ ...c, held: true })))).toEqual([]);
    expect(outdated(null)).toEqual([]);
  });

  it("checks after start-up and every 6 hours, and stops", async () => {
    const stop = startEngineUpdateChecks();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
    expect(api.engineUpdates).toHaveBeenCalledTimes(1);
    expect(api.engineUpdates).toHaveBeenCalledWith(false);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(api.engineUpdates).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(api.engineUpdates).toHaveBeenCalledTimes(2);
  });

  it("honors opt-out on page visits and skips timer checks on settings errors", async () => {
    vi.mocked(api.settingsGet)
      .mockResolvedValueOnce({ ...settings, update_checks: false })
      .mockRejectedValueOnce(new Error("unavailable"));
    const leave = checkEngineUpdatesOnOpen();
    const stop = startEngineUpdateChecks();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
    expect(api.engineUpdates).not.toHaveBeenCalled();
    leave();
    stop();
  });

  it("does not check when automatic checks are off", async () => {
    vi.mocked(api.settingsGet).mockResolvedValue({ ...settings, update_checks: false });
    const stop = startEngineUpdateChecks();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
    expect(api.engineUpdates).not.toHaveBeenCalled();
    stop();
  });
});

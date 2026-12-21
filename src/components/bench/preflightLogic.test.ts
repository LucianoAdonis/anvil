import { describe, it, expect } from "vitest";
import { downloadsNote } from "./preflightLogic";

describe("downloadsNote", () => {
  it("says nothing when no download is running or waiting", () => {
    expect(downloadsNote([], true)).toBeNull();
    expect(downloadsNote([{ state: "paused" }, { state: "done" }], false)).toBeNull();
  });

  it("says downloads wait during the run when the setting is on", () => {
    expect(downloadsNote([{ state: "running" }, { state: "queued" }], true)).toEqual({
      tone: "info",
      text: "2 downloads are in the queue. They wait while the benchmark runs and start again after it.",
    });
  });

  it("warns that a download will slow the run when the setting is off", () => {
    const n = downloadsNote([{ state: "running" }], false);
    expect(n?.tone).toBe("warn");
    expect(n?.text).toMatch(/^1 download is in the queue and will slow this benchmark\. Pause it/);
  });
});

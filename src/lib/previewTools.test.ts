import { afterEach, describe, expect, it, vi } from "vitest";
import { emit } from "@tauri-apps/api/event";
import { previewAnswer } from "./devMock";
import { previewDraft, previewSetup } from "./previewTools";
import { toolsView } from "../test/fixtures";

vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/api/mocks", () => ({ mockIPC: vi.fn() }));

afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });

describe("tools browser examples", () => {
  it("keeps keys out of drafts and refreshes validation after a setup change", () => {
    const brave = toolsView.config.servers[3];
    expect(previewDraft(toolsView, brave).line).toBeNull();
    const next = { ...brave, env: { BRAVE_API_KEY: "private-example" } };
    const review = previewDraft(toolsView, next);
    expect(review.line).toMatch(/brave-search/);
    expect(JSON.stringify(review)).not.toContain("private-example");
    const setup = previewSetup(toolsView, [next]);
    expect(setup.revision).not.toEqual(toolsView.revision);
    expect(setup.problems[brave.id]).toEqual([]);
  });

  it("limits the demonstration to selected servers and waits for a manual decision", () => {
    vi.useFakeTimers();
    const job = previewAnswer("agent_run", { req: { servers: ["time"], confirm_all: true } });
    vi.advanceTimersByTime(1800);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("tools://event", expect.objectContaining({ event: expect.objectContaining({
      call: expect.objectContaining({ server: "time", needs_approval: true }),
    }) }));
    expect(previewAnswer("agent_approve", { job, callId: "c2", allow: true })).toBe(false);
    expect(previewAnswer("agent_approve", { job, callId: "c1", allow: false })).toBe(true);
    vi.runAllTimers();
    expect(emit).toHaveBeenCalledWith("tools://done", expect.objectContaining({ job }));
    expect(JSON.stringify(vi.mocked(emit).mock.calls)).not.toContain("fetch");
  });

  it("stopping suppresses late example calls and ignores old requests", () => {
    vi.useFakeTimers();
    expect(() => previewAnswer("agent_run", { req: { servers: ["time"], tools_revision: "stale" } })).toThrow(/Reload/);
    const job = previewAnswer("agent_run", { req: { servers: ["time"] } });
    expect(previewAnswer("agent_cancel", { job })).toBe(true);
    vi.runAllTimers();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("tools://done", expect.objectContaining({ job, ok: false }));
  });
});

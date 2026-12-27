import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

import { api, type JobDoneEvent } from "../../lib/api";
import * as q from "../../lib/benchQueue";
import QueueCard from "./QueueCard";

const local = {
  runType: "suite",
  engine: "lmstudio",
  baseUrl: "http://127.0.0.1:1235",
  model: "qwen3.6-35b-a3b",
  suite: "quick",
  thinking: "off",
  profile: null,
  levels: null,
  agentTurns: null,
  label: null,
} as const;
let finish: (e: JobDoneEvent) => void;
function setup() {
  const open = vi.fn();
  render(<QueueCard runTypes={[]} manualRunning={false} onOpenResult={open} />);
  return { user: userEvent.setup(), open };
}
describe("queue planner", () => {
  beforeEach(() => {
    q._resetForTests();
    vi.clearAllMocks();
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => {
      finish = cb;
      return () => {};
    });
    vi.mocked(api.benchRun).mockResolvedValue(11);
    q.addToQueue(local);
    q.addToQueue({ ...local, model: "inkling-2-mini" });
  });

  it("reviews the pending block, invalidates stale checks and plans rounds without launching", async () => {
    const { user } = setup();
    await user.click(screen.getByText("Plan runs"));
    await user.click(screen.getByRole("button", { name: "Check targets" }));
    expect(await screen.findByText(/2 of 2 targets available/)).toBeTruthy();
    await user.click(screen.getByLabelText("Require models to be loaded"));
    expect(screen.queryByText(/2 of 2 targets available/)).toBeNull();
    await user.click(screen.getByLabelText("Pause on a failure or skip"));
    await user.click(screen.getByRole("button", { name: "Check targets" }));
    expect(await screen.findByText(/inkling-2-mini is not reported as loaded/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add 2 runs" }));
    expect(q.getQueue().items.map((i) => i.model)).toEqual([local.model, "inkling-2-mini", "inkling-2-mini", local.model]);
    expect(q.getQueue().stopOnIssue).toBe(true);
    expect(api.benchRun).not.toHaveBeenCalled();
  });

  it("offers a non-cancelling pause and lets the user open either result or copy the run", async () => {
    const { user, open } = setup();
    await user.click(screen.getByText("Run 2 queued"));
    await waitFor(() => expect(q.getQueue().currentJob).toBe(11));
    await user.click(screen.getByRole("button", { name: "Pause after this run" }));
    act(() => finish({ job: 11, kind: "bench", ok: true, message: "Pair saved", value: "a,b" }));
    expect(q.getQueue().phase).toBe("idle");
    await user.click(screen.getByText("Open 2"));
    expect(open).toHaveBeenCalledWith("b");
    await user.click(screen.getByRole("button", { name: "Copy run 1" }));
    expect(screen.getByText("Run 2 queued")).toBeTruthy();
    expect(api.jobCancel).not.toHaveBeenCalled();
  });

  it("explains why a target check failed and leaves the plan intact", async () => {
    vi.mocked(api.enginesDetect).mockRejectedValueOnce("discovery unavailable");
    const { user } = setup();
    await user.click(screen.getByText("Plan runs"));
    await user.click(screen.getByRole("button", { name: "Check targets" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/discovery unavailable/);
    expect(q.getQueue().items).toHaveLength(2);
    expect(api.benchRun).not.toHaveBeenCalled();
  });
});

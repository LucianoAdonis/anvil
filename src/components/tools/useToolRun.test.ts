import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { toolsApi, type AgentRequest } from "../../lib/api";
import { useToolRun } from "./useToolRun";

vi.mock("../../lib/api", async () => {
  const { mockToolsApi } = await import("../../test/mockApi");
  return { toolsApi: mockToolsApi() };
});

const request: AgentRequest = {
  base_url: "http://127.0.0.1:1234", model: "fixture", messages: [], servers: ["time"],
  thinking: "off", max_tokens: null, temperature: null, max_steps: 2,
};
beforeEach(() => vi.clearAllMocks());

it("does not start without a working approval channel", async () => {
  vi.mocked(toolsApi.onEvent).mockRejectedValueOnce(new Error("channel unavailable"));
  const { result } = renderHook(useToolRun);
  await act(() => result.current.start(request));
  expect(toolsApi.agentRun).not.toHaveBeenCalled();
  expect(result.current.error).toContain("channel unavailable");
  expect(result.current.running).toBe(false);
});

it("waits for native confirmation and keeps an unconfirmed decision actionable", async () => {
  vi.mocked(toolsApi.agentApprove).mockResolvedValueOnce(false);
  const { result } = renderHook(useToolRun);
  await act(() => result.current.start(request));
  await act(async () => {
    result.current.decide("c1", true);
    result.current.decide("c1", true);
  });
  expect(toolsApi.agentApprove).toHaveBeenCalledTimes(1);
  expect(result.current.events).toEqual([]);
  expect(result.current.error).toContain("did not confirm");
  await act(async () => result.current.decide("c1", false));
  expect(toolsApi.agentApprove).toHaveBeenLastCalledWith(result.current.job, "c1", false);
  expect(result.current.events).toEqual([]);
  act(() => vi.mocked(toolsApi.onEvent).mock.calls[0][0]({
    job: result.current.job!, status: null, event: { type: "decision", id: "c1", approved: false, automatic: false },
  }));
  expect(result.current.events[0]).toMatchObject({ type: "decision", approved: false });
});

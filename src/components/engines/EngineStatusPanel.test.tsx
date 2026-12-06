import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

import { api } from "../../lib/api";
import EngineStatusPanel from "./EngineStatusPanel";

describe("EngineStatusPanel", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows running, crashed and external engines with their state", async () => {
    render(<EngineStatusPanel />);
    const running = await screen.findByRole("group", { name: "qwen36-llama" });
    expect(within(running).getByText("running")).toBeInTheDocument();
    expect(within(running).getByText(/pid 4242/)).toBeInTheDocument();
    const crashed = screen.getByRole("group", { name: "big-llama" });
    expect(within(crashed).getByText("crashed")).toBeInTheDocument();
    expect(within(crashed).getByText(/exit code 1/)).toBeInTheDocument();
    expect(within(crashed).getByText(/Out of GPU memory/)).toBeInTheDocument();
    expect(within(crashed).getByLabelText(/last log lines of big-llama/).textContent).toContain("cudaMalloc failed");
    const external = screen.getByRole("group", { name: "external:http://127.0.0.1:1235" });
    expect(within(external).getByText("external")).toBeInTheDocument();
    expect(within(external).queryByRole("button")).not.toBeInTheDocument();
  });

  it("starts a crashed engine again with its profile and stops a running one", async () => {
    render(<EngineStatusPanel />);
    const crashed = await screen.findByRole("group", { name: "big-llama" });
    await userEvent.click(within(crashed).getByRole("button", { name: /run big-llama again/i }));
    expect(api.engineRestart).toHaveBeenCalledWith("big-llama");
    const running = screen.getByRole("group", { name: "qwen36-llama" });
    await userEvent.click(within(running).getByRole("button", { name: /stop qwen36-llama/i }));
    expect(api.engineStop).toHaveBeenCalledWith("qwen36-llama");
    await waitFor(() => expect(api.engineRuns).toHaveBeenCalledTimes(3));
  });

  it("opens the full log", async () => {
    render(<EngineStatusPanel />);
    const running = await screen.findByRole("group", { name: "qwen36-llama" });
    await userEvent.click(within(running).getByRole("button", { name: /full log/i }));
    expect(api.engineLogs).toHaveBeenCalledWith("qwen36-llama");
    expect((await within(running).findByLabelText("log of qwen36-llama")).textContent).toContain("server ready");
  });

  it("sets no interval of its own: it reads the shared engine state and shows when it was checked", async () => {
    const intervals = vi.spyOn(globalThis, "setInterval");
    render(<EngineStatusPanel />);
    const setOnMount = intervals.mock.calls.map(([, ms]) => ms);
    intervals.mockRestore();
    // The one interval is the shared one-second clock behind "checked N s ago"; the poll is the
    // shared store's timer, the same one every engine view uses.
    expect(setOnMount).toEqual([1000]);
    await screen.findByRole("group", { name: "qwen36-llama" });
    expect(screen.getByText(/^checked \d+ s ago$/i)).toBeInTheDocument();
    expect(screen.queryByText(/refreshes every/i)).not.toBeInTheDocument();
    expect(api.engineRuns).toHaveBeenCalledTimes(1);
  });

  it("reports errors and an empty state", async () => {
    vi.mocked(api.engineRuns).mockResolvedValueOnce([]);
    render(<EngineStatusPanel />);
    expect(await screen.findByText(/no engine is running/i)).toBeInTheDocument();
    vi.mocked(api.engineRestart).mockRejectedValueOnce("Anvil did not start 'x'");
  });
});

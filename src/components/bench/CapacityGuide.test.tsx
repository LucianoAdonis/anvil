import { beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, act, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

import { api, type AgentCapacity } from "../../lib/api";
import { agentResult } from "../../test/fixtures";
import Benchmarks from "../../pages/Benchmarks";
import CapacityGuide from "./CapacityGuide";
import { deferred } from "../../test/deferred";

const selection = ["run-A", "run-B", "run-C"].map((id) => ({ ...agentResult, id }));
const trial = { run: 1, p95_s: 4.1, wall_s: 32.8, fairness: 1, tps: 60.7, estimated_tps: false, errors: 0, timeouts: 0, misses: [] };
const report: AgentCapacity = {
  limits: { p95_s: 10, wall_s: null, fairness: null, min_tps: null },
  slots: 4,
  thinking: "off",
  highest: 1,
  reasons: [],
  turns: 8,
  levels: [
    { agents: 1, clears: true, trials: [trial, { ...trial, run: 2 }, { ...trial, run: 3 }] },
    { agents: 2, clears: false, trials: [trial, { ...trial, run: 2, p95_s: 17.8, misses: ["Turn p95"] }, { ...trial, run: 3 }] },
  ],
};
describe("Coding agent capacity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.agentCapacity).mockResolvedValue(report);
  });

  it("checks all selected runs in history with no inference and clears a verdict after a limit edit", async () => {
    vi.mocked(api.resultsList).mockResolvedValueOnce(selection);
    const user = userEvent.setup();
    render(<Benchmarks />);
    for (const r of selection) await user.click(await screen.findByLabelText(`Select ${r.id} to compare`));
    await user.click(screen.getByText("How many coding agents?"));
    await user.click(screen.getByRole("button", { name: "Check limits" }));
    expect(await screen.findByText("1 agent met every limit")).toBeInTheDocument();
    const ids = vi.mocked(api.agentCapacity).mock.calls[0][0];
    expect(new Set(ids)).toEqual(new Set(["run-A", "run-B", "run-C"]));
    expect(api.agentCapacity).toHaveBeenCalledWith(ids, report.limits);
    expect(api.benchRun).not.toHaveBeenCalled();
    await user.click(screen.getByText("Save evidence"));
    expect(api.exportSave).toHaveBeenCalledWith("anvil-agent-capacity.json", expect.any(Blob));
    fireEvent.change(screen.getByLabelText(/Turn p95 under/), { target: { value: "15" } });
    expect(screen.queryByText("1 agent met every limit")).toBeNull();
  });

  it("can open the precise trial that missed a limit and check optional constraints", async () => {
    const open = vi.fn();
    const user = userEvent.setup();
    render(<CapacityGuide selected={selection} onOpen={open} />);
    await user.click(screen.getByText("How many coding agents?"));
    for (const [field, value] of [
      ["Max finish time", "100"],
      ["Max fairness ratio", "1.5"],
      ["Minimum total tok/s", "45"],
    ]) {
      fireEvent.change(screen.getByLabelText(new RegExp(field)), { target: { value } });
    }
    await user.click(screen.getByText("Check limits"));
    expect(api.agentCapacity).toHaveBeenCalledWith(
      selection.map((r) => r.id),
      { p95_s: 10, wall_s: 100, fairness: 1.5, min_tps: 45 },
    );
    await user.click(screen.getByText("2 agents · 1 missed"));
    await user.click(screen.getByRole("button", { name: "Open run 2 at 2 agents" }));
    expect(open).toHaveBeenCalledWith("run-B");
  });

  it("does not apply an earlier check to a changed selection or to a new budget", async () => {
    const pending = deferred<AgentCapacity>();
    vi.mocked(api.agentCapacity).mockReturnValueOnce(pending.promise);
    const view = render(<CapacityGuide selected={selection} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByText("Check limits"));
    await waitFor(() => expect(api.agentCapacity).toHaveBeenCalledOnce());
    view.rerender(<CapacityGuide selected={selection.slice(0, 2)} onOpen={vi.fn()} />);
    await act(async () => pending.resolve(report));
    expect(screen.queryByText("1 agent met every limit")).toBeNull();
    expect(screen.queryByText("Save evidence")).toBeNull();
  });

  it("distinguishes missing evidence from a level missing a budget", async () => {
    vi.mocked(api.agentCapacity).mockResolvedValueOnce({ ...report, highest: null, reasons: ["Slot count unknown."] });
    render(<CapacityGuide selected={selection} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByText("Check limits"));
    expect(await screen.findByText("Slot count unknown.")).toBeTruthy();
    expect(screen.queryByText("No tested count met every limit")).toBeNull();
    vi.mocked(api.agentCapacity).mockRejectedValueOnce("Different machines.");
    fireEvent.click(screen.getByText("Check limits"));
    expect(await screen.findByText("Different machines.")).toBeTruthy();
    expect(screen.queryByText("Save evidence")).toBeNull();
  });
});

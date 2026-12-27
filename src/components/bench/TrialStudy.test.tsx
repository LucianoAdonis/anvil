import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { api, type TrialStudyReport } from "../../lib/api";
import { results } from "../../test/fixtures";
import { deferred } from "../../test/deferred";
import { TrialStudy } from "./TrialStudy";

vi.mock("../../lib/api", async orig => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});
const group = { slots: 2, count: 2, context: 8192 };
const study: TrialStudyReport = {
  before: group, after: group, changes: ["Engine build"], thinking: "off", clears: false,
  rows: [{ metric: "Writing", finding: "mixed", before: ["41", "48"], after: ["47", "49"],
    pairs: [{ a: 2, b: 1, trend: "regressed", delta: "-2.1%" }] }],
};
const runs = [4, 2, 3, 1].map(i => ({ ...results[0], id: String(i), created_at: "2026-12-26T10:00:0" + i + "Z" }));
const compare = vi.fn();
afterEach(() => vi.clearAllMocks());

it("keeps groups chronological, explains mixed evidence and opens the exact pair", async () => {
  const user = userEvent.setup();
  vi.mocked(api.trialStudy).mockResolvedValueOnce(study);
  render(<TrialStudy selected={runs} onCompare={compare} />);
  await user.click(screen.getByText("Compare groups of trials"));
  expect(api.trialStudy).not.toHaveBeenCalled();
  await user.click(screen.getByText("Compare 2 vs 2 trials"));
  expect(api.trialStudy).toHaveBeenCalledWith(["1", "2"], ["3", "4"]);
  expect(await screen.findByText("Mixed")).toBeVisible();
  await user.click(screen.getByText("Mixed"));
  await user.click(screen.getByLabelText("Open A2 vs B1"));
  expect(compare).toHaveBeenCalledWith("2", "3");
  await user.click(screen.getByText("Swap groups"));
  expect(screen.queryByText("Mixed")).toBeNull();
  expect(screen.getByLabelText("Group for trial 1")).toHaveValue("B");
  await user.selectOptions(screen.getByLabelText("Group for trial 2"), "A");
  expect(screen.getByText("Compare 3 vs 1 trials").closest("button")).toBeDisabled();
});

it("discards a late study after the underlying selection changes", async () => {
  const user = userEvent.setup();
  const pending = deferred<TrialStudyReport>();
  vi.mocked(api.trialStudy).mockReturnValueOnce(pending.promise);
  const screenView = render(<TrialStudy selected={runs} onCompare={compare} />);
  await user.click(screen.getByText("Compare groups of trials"));
  await user.click(screen.getByText("Compare 2 vs 2 trials"));
  screenView.rerender(<TrialStudy selected={runs.map(r => ({ ...r, id: r.id + "X" }))} onCompare={compare} />);
  await act(async () => pending.resolve(study));
  expect(screen.queryByText("Mixed")).toBeNull();
  expect(screen.queryByText("Save anonymous study")).toBeNull();
});

it("rejects duplicates and surfaces an incompatible group without offering export", async () => {
  const user = userEvent.setup();
  const view = render(<TrialStudy selected={[...runs, runs[0]]} onCompare={compare} />);
  await user.click(screen.getByText("Compare groups of trials"));
  expect(screen.getByText(/distinct local speed/)).toBeVisible();
  view.rerender(<TrialStudy selected={runs} onCompare={compare} />);
  vi.mocked(api.trialStudy).mockRejectedValueOnce(new Error("Different thinking."));
  await user.click(screen.getByText("Compare 2 vs 2 trials"));
  expect(await screen.findByText("Different thinking.")).toBeVisible();
  expect(screen.queryByText("Save anonymous study")).toBeNull();
});

it("saves just the native study projection after an explicit request", async () => {
  const user = userEvent.setup();
  vi.mocked(api.trialStudy).mockResolvedValueOnce(study);
  vi.mocked(api.exportSave).mockResolvedValueOnce("file.json");
  render(<TrialStudy selected={runs} onCompare={compare} />);
  await user.click(screen.getByText("Compare groups of trials"));
  await user.click(screen.getByText("Compare 2 vs 2 trials"));
  expect(api.exportSave).not.toHaveBeenCalled();
  await user.click(screen.getByText("Save anonymous study"));
  await waitFor(() => expect(api.exportSave).toHaveBeenCalledWith("anvil-trials.json", expect.any(Blob)));
  expect(await screen.findByText("Study saved.")).toBeVisible();
});

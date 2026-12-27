import { beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockBuildsApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), buildsApi: mockBuildsApi() };
});
import { api, buildsApi, type BudgetComparison } from "../../lib/api";
import { buildView } from "../../test/fixtures";
import { deferred } from "../../test/deferred";
import { GIB } from "../../lib/format";
import Builds from "../../pages/Builds";

const fits = { fit: "fits", extra_gpu_bytes: 0, extra_ram_bytes: 0 } as const;
const tooBig = { fit: "too_big", extra_gpu_bytes: 12 * GIB, extra_ram_bytes: 3 * GIB } as const;
const load = { resident_bytes: 10 * GIB, disk_bytes: 11 * GIB, projector_bytes: 0, before: tooBig, after: fits };
const report: BudgetComparison = {
  baseline: buildView.budget,
  proposed: { vram_bytes: 14 * GIB, ram_bytes: 28 * GIB },
  stack: null,
  options: [
    { choice: { model_id: "example", quant: "Q4" }, name: "Small Alpha", context: 8192, load },
    {
      choice: { model_id: "example", quant: "Q8" },
      name: "Small Alpha",
      context: 8192,
      load: { ...load, resident_bytes: 21 * GIB, disk_bytes: 22 * GIB, after: tooBig },
    },
    { choice: { model_id: "two", quant: "F16" }, name: "Small Beta", context: 4096, load: { ...load, before: fits } },
  ],
};
async function start() {
  const user = userEvent.setup();
  render(<Builds />);
  await user.click(await screen.findByText("Compare memory budgets"));
  return user;
}
describe("Memory budget planner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(buildsApi.buildBudget).mockResolvedValue(report);
  });
  it("changes memory splits and reservations and filters by the effect of an upgrade", async () => {
    const user = await start();
    for (const [label, n] of [
      ["GPU budget (GiB)", "16"],
      ["Total RAM (GiB)", "32"],
      ["Leave GPU free (GiB)", "2"],
      ["Leave RAM free (GiB)", "4"],
    ]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: n } });
    }
    await user.click(screen.getByLabelText("Shared memory"));
    await user.click(screen.getByLabelText("Include listed vision projectors"));
    await user.click(screen.getByText("Check model sizes"));
    expect(buildsApi.buildBudget).toHaveBeenCalledWith(
      buildView.budget,
      { gpu_gib: 16, ram_gib: 32, gpu_reserve_gib: 2, ram_reserve_gib: 4, shared: true },
      true,
      [],
    );
    await user.selectOptions(screen.getByLabelText("Show catalog entries"), "changes");
    expect(screen.getByText("Small Alpha")).toBeTruthy();
    expect(screen.queryByText("Small Beta")).toBeNull();
    await user.selectOptions(screen.getByLabelText("Show catalog entries"), "all");
    expect(screen.getAllByText("Small Alpha")).toHaveLength(2);
    expect(screen.getByRole("table", { name: "Catalog memory comparison" })).toHaveTextContent("3.0 GiB");
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });
  it("checks selected models together across local search terms and invalidates the result after editing", async () => {
    const user = await start();
    await user.click(screen.getByText("Check model sizes"));
    await user.click(screen.getByLabelText("Include Small Alpha Q4"));
    expect(screen.getByLabelText("Include Small Alpha Q8")).toBeDisabled();
    await user.type(screen.getByLabelText("Search catalog entries"), "beta");
    await user.click(screen.getByLabelText("Include Small Beta F16"));
    vi.mocked(buildsApi.buildBudget).mockResolvedValueOnce({
      ...report,
      stack: { ...load, resident_bytes: 20 * GIB, disk_bytes: 22 * GIB, after: tooBig },
    });
    await user.click(screen.getByText("Check 2 together"));
    await waitFor(() =>
      expect(buildsApi.buildBudget).toHaveBeenLastCalledWith(buildView.budget, expect.anything(), false, [
        report.options[0].choice,
        report.options[2].choice,
      ]),
    );
    expect(await screen.findByText("Together in memory")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("GPU budget (GiB)"), { target: { value: "8" } });
    expect(screen.queryByText("Together in memory")).toBeNull();
    expect(screen.queryByRole("table", { name: "Catalog memory comparison" })).toBeNull();
    await user.click(screen.getByText("Reset to tier"));
    expect(screen.queryByText("Check 2 together")).toBeNull();
  });
  it("shows a rejected split without leaving stale data visible", async () => {
    vi.mocked(buildsApi.buildBudget).mockRejectedValueOnce("Impossible shared split");
    const user = await start();
    await user.click(screen.getByText("Check model sizes"));
    expect(await screen.findByText("Impossible shared split")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Catalog memory comparison" })).toBeNull();
  });

  it("hides stale recommendations and actions during a failed tier switch", async () => {
    const pending = deferred<typeof buildView>();
    const user = await start();
    vi.mocked(buildsApi.buildView).mockReturnValueOnce(pending.promise);
    const picker = screen.getByLabelText("Build tier");
    await user.selectOptions(picker, buildView.tiers.find((t) => t.id !== buildView.tier.id)!.id);
    expect(screen.queryByText("Compare memory budgets")).toBeNull();
    expect(screen.queryByText("Runs fully on the GPU")).toBeNull();
    pending.reject("Cannot open this tier");
    expect(await screen.findByText("Cannot open this tier")).toBeTruthy();
    expect(screen.queryByText("Compare memory budgets")).toBeNull();
    await user.selectOptions(picker, "");
    expect(await screen.findByText("Compare memory budgets")).toBeTruthy();
  });
});

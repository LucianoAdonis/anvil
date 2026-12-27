import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { api, benchApi, type BenchResult, type Comparison } from "../../lib/api";
import { deferred } from "../../test/deferred";
import * as f from "../../test/fixtures";
import CompareView from "./CompareView";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

const row = { task: "one", group: "math", attempts: 1, a_passed: 0, b_passed: 1, a_seconds: 2, b_seconds: 1 };
const pair = (run: BenchResult, extra: Partial<Comparison>) => {
  const b = { ...run, id: "B" };
  vi.mocked(benchApi.resultCompare).mockResolvedValueOnce({
    ...f.comparisonOk, a: run.id, b: b.id, warnings: [], rows: [], ...extra,
  });
  return render(<CompareView a={run} b={b} />);
};

it("isolates changed answers by category without overstating an overlapping accuracy interval", async () => {
  pair(f.qualityResult, {
    quality: { a_accuracy: 0.6, b_accuracy: 0.7, a_total_s: 10, b_total_s: 11, within_noise: true },
    checks: [row, { ...row, task: "two", a_passed: 1 }, { ...row, group: "code", task: "three", a_passed: 1, b_passed: 0 }],
  });
  const table = within(await screen.findByRole("table", { name: "Matched outcomes" }));
  const user = userEvent.setup();
  expect(table.getAllByRole("row")).toHaveLength(4);
  await user.selectOptions(screen.getByLabelText("Outcomes"), "changed");
  expect(table.queryByText("two")).toBeNull();
  await user.selectOptions(screen.getByLabelText("Category"), "code");
  expect(table.getByRole("row", { name: /three.*Passed.*Missed/ })).toBeVisible();
  expect(table.queryByText("one")).toBeNull();
  expect(screen.getByText(/95% intervals overlap/)).toBeVisible();
  expect(screen.queryByText(/improved/i)).toBeNull();
});

it("keeps loadout and all-tools attempts separate and reports empty filters", async () => {
  pair(f.toolCheckResult, { checks: [{ ...row, group: "all" }, { ...row, group: "loadout", a_passed: 1 }] });
  const table = within(await screen.findByRole("table", { name: "Matched outcomes" }));
  expect(table.getAllByText("one")).toHaveLength(2);
  await userEvent.selectOptions(screen.getByLabelText("Tool mode"), "loadout");
  await userEvent.selectOptions(screen.getByLabelText("Outcomes"), "changed");
  expect(screen.getByText(/No matching outcomes/)).toBeVisible();
  expect(table.queryByText("one")).toBeNull();
});

it("distinguishes intermittent code successes and cumulative time from a full solve", async () => {
  pair(f.codeCheckResult, { checks: [{ ...row, group: "bug", attempts: 3, a_passed: 2, b_passed: 3 }] });
  const table = within(await screen.findByRole("table", { name: "Matched outcomes" }));
  expect(table.getByRole("row", { name: /one.*2 of 3.*3 of 3.*2.00 s.*1.00 s/ })).toBeVisible();
  expect(screen.getByText(/every attempt/i)).toBeVisible();
});

it("never carries outcome evidence into another pair or displays it on a refusal", async () => {
  const view = pair(f.qualityResult, { checks: [row] });
  await screen.findByRole("table", { name: "Matched outcomes" });
  const pending = deferred<Comparison>();
  vi.mocked(benchApi.resultCompare).mockReturnValueOnce(pending.promise);
  view.rerender(<CompareView a={f.results[0]} b={f.results[1]} />);
  expect(screen.queryByText("one")).toBeNull();
  pending.resolve({ ...f.comparisonRefused, checks: [row], repeat: f.repeatReview, private_markdown: "refused" });
  await screen.findByRole("alert");
  expect(screen.queryByText("one")).toBeNull();
  expect(screen.queryByText("What changed")).toBeNull();
  expect(screen.queryByText("Export a redacted comparison")).toBeNull();
});

it("previews, copies and saves only the core's redacted Markdown, with retry after write failure", async () => {
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText");
  const text = "# Anvil comparison\n\nA (baseline) · thinking requested off · observed off · slots unknown\n";
  pair({ ...f.qualityResult, label: "private-label" }, { private_markdown: text, warnings: ["private-warning"] });
  await user.click(await screen.findByText("Export a redacted comparison"));
  expect(screen.getByLabelText("Markdown preview").textContent).toBe(text);
  expect(api.exportSave).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Copy Markdown" }));
  expect(write).toHaveBeenCalledWith(text);
  expect(await screen.findByRole("status")).toHaveTextContent(/Copied/);
  vi.mocked(api.exportSave).mockRejectedValueOnce("Disk full");
  const save = screen.getByRole("button", { name: "Save Markdown" });
  await user.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("Disk full");
  await user.click(save);
  expect(await screen.findByRole("status")).toHaveTextContent("anvil-comparison.md");
  expect(screen.queryByRole("alert")).toBeNull();
  const [name, blob] = vi.mocked(api.exportSave).mock.calls.at(-1)!;
  expect(name).toBe("anvil-comparison.md");
  expect(blob.type).toBe("text/markdown");
  expect(await blob.text()).toBe(text);
  write.mockRestore();
});

it("rejects a mismatched response before exposing its report", async () => {
  pair(f.qualityResult, { b: "another", private_markdown: "wrong" });
  expect(await screen.findByRole("alert")).toHaveTextContent("different pair");
  expect(screen.queryByText("Export a redacted comparison")).toBeNull();
});

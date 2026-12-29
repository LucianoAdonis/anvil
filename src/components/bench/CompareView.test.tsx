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

it("labels ordinary A/B settings and separates saved sampler requests from reported server changes", async () => {
  const a = f.unverifiedResult;
  const b = {
    ...a, id: "other", profile: { ...a.profile!, temperature: 0, repeat_penalty: 1.15 },
    engine_state: { ...a.engine_state!, parallel: 2 }, settings_not_verified: false,
  };
  vi.mocked(benchApi.resultCompare).mockResolvedValueOnce({ ...f.comparisonOk, a: a.id, b: b.id, warnings: [], rows: [] });
  render(<CompareView a={a} b={b} />);
  await userEvent.click(await screen.findByText("Compare settings"));
  const setup = within(screen.getByRole("table", { name: "Setup comparison" }));
  expect(setup.getByRole("columnheader", { name: "A" })).toBeVisible();
  expect(setup.getByRole("row", { name: /Parallel slots 1 2 Changed/ })).toBeVisible();
  expect(setup.getByRole("row", { name: /KV cache.*assumed/ })).toBeVisible();
  const sampler = within(screen.getByRole("table", { name: "Saved sampler settings" }));
  expect(sampler.getByRole("row", { name: /Temperature.*Not set.*0/ })).toBeVisible();
  expect(sampler.getByRole("row", { name: /Repeat penalty.*Not set.*1.15/ })).toBeVisible();
  expect(sampler.queryByText("Changed")).toBeNull();
});

it("puts GPU readings next to their sampling coverage, preserving gaps and missing readings", async () => {
  const a = f.sweepResult;
  const b = { ...a, id: "other", gpu: { ...a.gpu!, power: { ...a.gpu!.power!, partial: true }, power_max_w: null } };
  vi.mocked(benchApi.resultCompare).mockResolvedValueOnce({ ...f.comparisonOk, a: a.id, b: b.id, warnings: [], rows: [] });
  render(<CompareView a={a} b={b} />);
  await userEvent.click(await screen.findByText("Compare GPU readings"));
  const table = within(screen.getByRole("table", { name: "GPU readings" }));
  expect(table.getByRole("row", { name: /Sampled peak draw 250 W Not recorded/ })).toBeVisible();
  expect(table.getByRole("row", { name: /Power coverage 3\.0 s 3\.0 s.*gaps excluded/ })).toBeVisible();
  expect(table.getByRole("row", { name: /Peak VRAM.*spill risk/i })).toBeVisible();
  expect(screen.getByText(/other workloads/i)).toBeVisible();
});

it("never plots full sweep curves when the accepted rows omit incompatible workloads", async () => {
  const point = (n: number) => ({ ...f.comparisonOk.rows[0], scenario: `parallel-${n}`, concurrency: n });
  const first = pair(f.sweepResult, { rows: [point(1), { ...point(2), ended_early: true }] });
  await screen.findByRole("table", { name: "Compared runs" });
  expect(screen.queryByRole("img", { name: /requests in flight/ })).toBeNull();
  first.unmount();
  pair(f.sweepResult, { rows: [point(1), point(2)] });
  const chart = await screen.findByRole("img", { name: /requests in flight/ });
  expect(chart.querySelectorAll("circle")).toHaveLength(4);
});

it("puts a local and a hosted code check side by side with time and cost", async () => {
  localStorage.clear();
  const side = { hosted: false, solved: 6, tasks: 10, passes: 1, total_s: 300, median_seconds: 20, input_tokens: null, output_tokens: null, cost_usd: null, gpu_wh: 50 };
  pair(f.codeCheckResult, { code: { a: side, b: { ...side, hosted: true, solved: 9, total_s: 120, median_seconds: 9, cost_usd: 0.415, gpu_wh: null } } });
  const table = within(await screen.findByRole("table", { name: "Code check totals" }));
  expect(screen.getByText("Your local model solved 6 of 10 and the hosted one 9. The local run took 2.5 times as long.")).toBeVisible();
  expect(table.getByRole("row", { name: /Hosted 9 of 10 2.0 min 9 s about \$0.4/ })).toBeVisible();
  expect(table.getByRole("row", { name: /Local 6 of 10 5.0 min 20 s 50.0 Wh$/ })).toBeVisible();
  await userEvent.type(screen.getByLabelText(/^electricity price/i), "0,20");
  expect(table.getByText("50.0 Wh, about $0.01")).toBeVisible();
});

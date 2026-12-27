import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { api, benchApi } from "../../lib/api";
import type { CheckStudyReport } from "../../lib/checkStudy";
import { deferred } from "../../test/deferred";
import * as f from "../../test/fixtures";
import checks from "../../test/check-study-fixture.json";
import { CheckStudy } from "./CheckStudy";
import ResultDetail from "./ResultDetail";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

const [quality, tool, code] = checks as CheckStudyReport[];
const load = vi.mocked(benchApi.checkStudy);
const open = async (data: CheckStudyReport) => {
  load.mockResolvedValueOnce(data);
  render(<CheckStudy id="example" />);
  fireEvent.click(screen.getByText("Study repeated checks"));
  await screen.findByRole("region", { name: "Trial coverage" });
};
const table = () => within(screen.getByRole("table", { name: "Task outcomes by trial" }));
const filter = (value: string) => fireEvent.change(screen.getByLabelText("Find tasks"), { target: { value } });

beforeEach(() => vi.clearAllMocks());

it("loads only on demand for built-in checks and displays requested, observed and assumed settings", async () => {
  const detail = (result: typeof f.qualityResult) => <ResultDetail result={result} results={[result]} markdown={null} />;
  const { rerender } = render(detail(f.pairOff));
  expect(screen.queryByText("Study repeated checks")).toBeNull();
  rerender(detail(f.qualityResult));
  expect(load).not.toHaveBeenCalled();
  load.mockResolvedValueOnce({ ...quality, requested: "default", slots: 3, build_known: false });
  fireEvent.click(screen.getByText("Study repeated checks"));
  const section = await screen.findByRole("region", { name: "Trial coverage" });
  expect(load).toHaveBeenCalledWith(f.qualityResult.id,5,false);
  expect(section).toHaveTextContent("Thinking requested default · observed off · slots 3 (assumed)");
  expect(section).toHaveTextContent("Engine build unknown");
  expect(api.resultsList).not.toHaveBeenCalled();
  expect(benchApi.runTyped).not.toHaveBeenCalled();
  rerender(detail(f.codeCheckResult));
  expect(screen.queryByRole("region", { name: "Trial coverage" })).toBeNull();
});

it("shows skipped trial reasons and distinguishes failures from wrong, missing and blank attempts", async () => {
  await open({ ...quality, skipped: { diagnostic: 2, thinking: 3, settings: 1 } });
  fireEvent.click(screen.getByText("Which trials qualified?"));
  const trials = within(screen.getByRole("table", { name: "Included trials" }));
  expect(trials.getByText("T4 · selected").closest("tr")).toHaveTextContent("Diagnostic");
  expect(screen.getByText("Different or inconsistent thinking evidence · 3")).toBeVisible();
  expect(screen.getByText("Different recorded setup or conflicting settings · 1")).toBeVisible();
  expect(screen.getByText(/original score stays unchanged/)).toBeVisible();
  for (const [key, label] of [["empty","Blank"],["failed","Request failed"],["missing","Missing"]]) {
    filter(key);
    expect(table().getAllByRole("row")).toHaveLength(2);
    expect(table().getByText(label)).toBeVisible();
  }
});

it("separates recurrence, changes and insufficient evidence by item and group", async () => {
  await open(quality);
  const groups = within(screen.getByRole("table",{ name: "Results by group" }));
  expect(groups.getByText(quality.rows[0].group).closest("tr")).toHaveTextContent("2 of 12");
  filter("recurring");
  expect(table().getAllByRole("row")).toHaveLength(3);
  expect(table().getByText("Always missed")).toBeVisible();
  expect(table().getByText("Changed across trials")).toBeVisible();
  filter("variable");
  expect(table().getByText(quality.rows[1].task)).toBeVisible();
  expect(table().queryByText(quality.rows[0].task)).toBeNull();
  filter("insufficient");
  expect(table().getByText(quality.rows[2].task)).toBeVisible();
  filter("capped");
  expect(table().getByText("Hit output cap · 4")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Task group"), { target: { value: quality.groups[1].group } });
  expect(screen.getByText("No items match these task filters.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear task filters" }));
  expect(table().getAllByRole("row")).toHaveLength(quality.rows.length + 1);
});

it("matches both tool menus for each task and locates attempts with invalid or repeated calls", async () => {
  await open(tool);
  const section = screen.getByRole("region", { name: "Paired tool outcomes" });
  expect(section).toHaveTextContent("All tools only3");
  expect(section).toHaveTextContent("Loadout only3");
  expect(section).toHaveTextContent("Excluded7");
  filter("invalid_call");
  expect(table().getAllByRole("row")).toHaveLength(5);
  expect(table().getAllByText("Repeated failure · 4")).toHaveLength(4);
  fireEvent.click(screen.getByText("Investigate flagged attempts"));
  expect(screen.getByText(/native tool support/)).toBeVisible();
});

it("reports pass position and split outcomes for code with hidden grades separate from model test calls", async () => {
  await open(code);
  fireEvent.click(screen.getByText("Compare code attempts by pass number"));
  const pass = within(screen.getByRole("table", { name: "Code attempts by pass" }));
  expect(pass.getAllByRole("row")).toHaveLength(3);
  expect(pass.getAllByRole("row")[2]).toHaveTextContent("7");
  filter("split");
  expect(table().getAllByRole("row")).toHaveLength(2);
  expect(table().getByText("3 had split passes")).toBeVisible();
  expect(table().getByText("No test run · 4")).toBeVisible();
  filter("ungraded");
  expect(table().getAllByText("Ungraded")).toHaveLength(2);
  fireEvent.click(screen.getByText("Investigate flagged attempts"));
  expect(screen.getByText(/separate hidden checks/)).toBeVisible();
});

it("keeps stale history and export actions hidden through filter changes and late responses", async () => {
  await open(quality);
  const slow = deferred<CheckStudyReport>();
  load.mockReturnValueOnce(slow.promise);
  fireEvent.change(screen.getByLabelText("Trial limit"),{target:{value:"10"}});
  expect(load).toHaveBeenLastCalledWith("example",10,false);
  expect(screen.queryByText("Review and export counts")).toBeNull();
  expect(screen.queryByText("Task history")).toBeNull();
  load.mockResolvedValueOnce({ ...quality, trials: [], skipped: { diagnostic:4 } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Hide diagnostic trials" }));
  expect(load).toHaveBeenLastCalledWith("example",10,true);
  await screen.findByText(/No eligible trials/);
  await act(async () => slow.resolve(code));
  expect(screen.queryByText("Review and export counts")).toBeNull();
  expect(screen.queryByText("Compare code attempts by pass number")).toBeNull();
});

it("does not echo a bridge error and supports local reload", async () => {
  load.mockRejectedValueOnce("error /private/path/secret");
  render(<CheckStudy id="example" />);
  fireEvent.click(screen.getByText("Study repeated checks"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Could not study/);
  expect(document.body.textContent).not.toContain("/private/");
  load.mockResolvedValueOnce(quality);
  fireEvent.click(screen.getByRole("button", { name: "Reload saved checks" }));
  expect(await screen.findByText("Task history")).toBeVisible();
});

it("exports only the reviewed count summary and keeps save errors private", async () => {
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard,"writeText");
  await open(quality);
  filter("recurring");
  fireEvent.click(screen.getByText("Review and export counts"));
  expect(document.querySelector("pre.markdown")?.textContent).toBe(quality.markdown);
  expect(api.exportSave).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", {name: "Copy counts"}));
  expect(write).toHaveBeenCalledWith(quality.markdown);
  write.mockRestore();
  vi.mocked(api.exportSave).mockRejectedValueOnce("/private/export/folder");
  const save = screen.getByRole("button",{name: "Save counts as Markdown"});
  await user.click(save);
  expect(await screen.findByText(/Could not save/)).toBeVisible();
  expect(document.body.textContent).not.toContain("/private/");
  await user.click(save);
  const [name, blob] = vi.mocked(api.exportSave).mock.calls.at(-1)!;
  expect(name).toBe("anvil-check-study.md");
  expect(await blob.text()).toBe(quality.markdown);
  await waitFor(() => expect(screen.getByText("Saved the check summary.")).toBeVisible());
});

it("keeps synthetic preview results labelled and out of export", async () => {
  await open({ ...code, preview:true });
  expect(screen.getByText(/synthetic trials/)).toBeVisible();
  expect(screen.queryByLabelText("Trial limit")).toBeNull();
  expect(screen.queryByText("Review and export counts")).toBeNull();
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

import { api, benchApi, type BenchResult } from "../lib/api";
import { _resetForTests as resetQueue } from "../lib/benchQueue";
import * as f from "../test/fixtures";
import Benchmarks from "./Benchmarks";
import { deferred } from "../test/deferred";

const [base, noisy] = f.results;
const button = (name: string) => screen.getByRole("button", { name });
const search = () => screen.getByRole("searchbox", { name: "Search saved results" });
const table = () => within(screen.getByRole("table", { name: "Saved results" }));
const controls = () => within(screen.getByRole("region", { name: "Browse saved results" }));
const filter = (name: string, value: string) => fireEvent.change(controls().getByLabelText(name), { target: { value } });
const find = (text: string) => fireEvent.change(search(), { target: { value: text } });

async function load(list: BenchResult[]) {
  vi.mocked(api.resultsList).mockResolvedValueOnce(list);
  const app = render(<Benchmarks />);
  await screen.findByRole("table", { name: "Saved results" });
  return app;
}

describe("Saved benchmark history", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetQueue();
  });

  it("searches labels and metadata, keeps chart and export in sync, and recovers from empty results", async () => {
    await load([...f.results, { ...f.importedResult, label: "after update" }]);
    find("UPDATE 5090 llmbench");
    expect(table().getByText("after update")).toBeVisible();
    expect(table().queryByText(base.id)).toBeNull();
    expect(screen.getAllByTestId("decode-bar")).toHaveLength(1);
    fireEvent.click(button("Export 1 match"));
    fireEvent.click(screen.getByRole("menuitem", { name: "As JSON" }));
    expect(api.exportSave).toHaveBeenCalledWith(`${f.importedResult.id}.json`, expect.any(Blob));
    await screen.findByText("Exported 1 result as JSON");
    find("does-not-match");
    expect(screen.getByText("No matching results")).toBeVisible();
    expect(screen.queryByRole("table", { name: "Saved results" })).toBeNull();
    expect(screen.queryByTestId("decode-bar")).toBeNull();
    fireEvent.click(button("Export 0 matches"));
    expect(screen.getByRole("menuitem", { name: "As JSON" })).toBeDisabled();
    fireEvent.click(button("Clear filters"));
    expect(table().getAllByRole("checkbox")).toHaveLength(3);
  });

  it("identifies a chart run by its recorded setup and opens that exact report by keyboard", async () => {
    await load([base, f.unverifiedResult]);
    const run = button(`Open chart result ${f.unverifiedResult.id}`);
    expect(run).toHaveAttribute("title", expect.stringContaining("thinking off · seen off · slots 1"));
    run.focus();
    await userEvent.keyboard("{Enter}");
    expect(api.resultMarkdown).toHaveBeenCalledWith(f.unverifiedResult.id, null);
    expect(await screen.findByRole("article", { name: `Result ${f.unverifiedResult.id}` })).toBeVisible();
  });

  it("combines setup, date, and issue filters without changing the run form", async () => {
    await load([...f.results, f.forcedResult, f.unverifiedResult]);
    fireEvent.click(button("Filters"));
    filter("Requested thinking", "off");
    filter("Observed thinking", "on");
    filter("Review issues", "forced");
    expect(table().getByText(f.forcedResult.id)).toBeVisible();
    expect(table().getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByLabelText(/^thinking/i)).toHaveValue("off");
    filter("Observed thinking", "off");
    filter("Review issues", "settings");
    filter("Result engine", "llamacpp");
    filter("Parallel slots", "1");
    filter("From date", "2026-01-01");
    filter("Through date", "2026-12-31");
    expect(table().getByText(f.unverifiedResult.id)).toBeVisible();
    fireEvent.click(button("Filters (6)"));
    expect(controls().queryByLabelText("Parallel slots")).toBeNull();
    fireEvent.click(button("Clear filters"));
    expect(table().getAllByRole("checkbox")).toHaveLength(4);
    expect(api.benchRun).not.toHaveBeenCalled();
  });

  it("pins only IDs, restores pins after reopening, and cleans up deleted results", async () => {
    localStorage.setItem("anvil.history.pins.v1", "malformed");
    const app = await load(f.results);
    const pin = button(`Pin result ${base.id}`);
    pin.focus();
    await userEvent.keyboard("{Enter}");
    expect(pin).toHaveAttribute("aria-pressed", "true");
    expect(api.resultMarkdown).not.toHaveBeenCalled();
    expect(localStorage.getItem("anvil.history.pins.v1")).toBe(JSON.stringify([base.id]));
    app.unmount();
    await load(f.results);
    fireEvent.click(button("Pinned (1)"));
    expect(table().queryByText(noisy.id)).toBeNull();
    fireEvent.click(table().getByRole("checkbox"));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      fireEvent.click(button(`Delete result ${base.id}`));
      expect(await screen.findByText("No matching results")).toBeVisible();
      expect(localStorage.getItem("anvil.history.pins.v1")).toBe("[]");
      expect(button("Pinned (0)")).toHaveAttribute("aria-pressed", "true");
      expect(screen.queryByText("Clear selection")).toBeNull();
    } finally {
      confirm.mockRestore();
    }
  });

  it("keeps newer pins and selections intact when a slow deletion finishes", async () => {
    await load(f.results);
    const remove = deferred<void>();
    vi.mocked(api.resultDelete).mockReturnValueOnce(remove.promise);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      fireEvent.click(button(`Pin result ${base.id}`));
      fireEvent.click(table().getByLabelText(`Select ${base.id} to compare`));
      fireEvent.click(button(`Delete result ${base.id}`));
      fireEvent.click(button(`Pin result ${noisy.id}`));
      fireEvent.click(table().getByLabelText(`Select ${noisy.id} to compare`));
      await act(async () => { remove.resolve(); await remove.promise; });
      expect(localStorage.getItem("anvil.history.pins.v1")).toBe(JSON.stringify([noisy.id]));
      expect(table().getByRole("checkbox")).toBeChecked();
      expect(button("Export 1 selected")).toBeVisible();
    } finally {
      confirm.mockRestore();
    }
  });

  it("keeps session pins usable when local storage cannot be written", async () => {
    await load(f.results);
    const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Quota"); });
    try {
      fireEvent.click(button(`Pin result ${base.id}`));
      expect(screen.getByRole("alert")).toHaveTextContent("Local storage is unavailable");
      fireEvent.click(button("Pinned (1)"));
      expect(table().getByText(base.id)).toBeVisible();
      expect(table().queryByText(noisy.id)).toBeNull();
    } finally {
      storage.mockRestore();
    }
  });

  it("keeps timing marks across filters, finds only valid peers, and compares from the chosen reference", async () => {
    const peer = { ...base, id: "faster", engine: "llamacpp" as const, scenarios: f.pairOn.scenarios };
    const unlike = { ...peer, id: "other-thinking", thinking: "on" };
    await load([unlike, peer, base, { ...base, id: "unstable", validity: "noisy" }]);
    find(base.id);
    expect(table().getByText("−27.6")).toBeVisible();
    expect(controls().queryByText("Fastest chat first")).toBeNull();
    fireEvent.click(button(`Show 2 like-for-like runs for ${base.id}`));
    expect(controls().getByLabelText("Sort saved results")).toHaveDisplayValue("Fastest chat first");
    expect(table().getAllByRole("checkbox")).toHaveLength(2);
    expect(table().getAllByRole("checkbox")[0]).toHaveAccessibleName("Select faster to compare");
    expect(table().getByText("Reference")).toBeVisible();
    find("no matches");
    fireEvent.click(button("Clear filters"));
    expect(table().getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(button(`Compare faster with reference ${base.id}`));
    expect(benchApi.resultCompare).toHaveBeenCalledWith(base.id, peer.id);
    await userEvent.keyboard("{Escape}");
    fireEvent.click(button("Back to history"));
    expect(search()).toHaveValue(base.id);
    expect(table().getAllByRole("checkbox")).toHaveLength(1);
  });

  it("follows repeat branches back to the immediate parent, keeping orphaned repeats accessible", async () => {
    const child = { ...base, id: "child", repeat_of: base.id };
    const grandchild = { ...base, id: "grandchild", repeat_of: child.id };
    const sibling = { ...base, id: "sibling", repeat_of: base.id };
    const orphan = { ...base, id: "orphan", repeat_of: "deleted" };
    await load([noisy, orphan, sibling, child, grandchild, base]);
    filter("Review issues", "orphan");
    expect(table().getByText("Missing baseline")).toBeVisible();
    fireEvent.click(button("Clear filters"));
    fireEvent.click(button("Repeat history for grandchild"));
    expect(table().getAllByRole("checkbox")).toHaveLength(4);
    expect(table().queryByText("orphan")).toBeNull();
    fireEvent.click(button("Compare grandchild with baseline child"));
    expect(benchApi.resultCompare).toHaveBeenCalledWith(child.id, grandchild.id);
    expect(api.resultMarkdown).toHaveBeenCalledWith(child.id, grandchild.id);
  });

  it("pages a long list, changes sort order, and selects matching runs across pages", async () => {
    const many = Array.from({ length: 23 }, (_, i) => ({
      ...base, id: `run-${i}`, label: "nightly", created_at: `2026-11-${String(i + 1).padStart(2, "0")}T00:00:00Z`,
    }));
    await load([...many, noisy]);
    find("nightly");
    expect(table().getAllByRole("checkbox")).toHaveLength(20);
    expect(table().getAllByRole("checkbox")[0]).toHaveAccessibleName("Select run-22 to compare");
    expect(screen.queryByTestId("decode-bar")).toBeNull();
    fireEvent.click(button("Show chart"));
    expect(screen.getAllByTestId("decode-bar")).toHaveLength(20);
    filter("Sort saved results", "oldest");
    expect(table().getAllByRole("checkbox")[0]).toHaveAccessibleName("Select run-0 to compare");
    fireEvent.click(controls().getByRole("button", { name: "Next page" }));
    expect(table().getAllByRole("checkbox")).toHaveLength(3);
    expect(screen.getAllByTestId("decode-bar")).toHaveLength(3);
    fireEvent.click(button("Select 23 matches"));
    expect(controls().getByText(/20 selected outside this page/)).toBeVisible();
    expect(button("Export 23 selected")).toBeVisible();
    filter("Results per page", "50");
    expect(table().getAllByRole("checkbox", { checked: true })).toHaveLength(23);
    fireEvent.click(button("Deselect 23 matches"));
    expect(controls().queryByText("Clear selection")).toBeNull();
    expect(button("Export 23 matches")).toBeVisible();
  });

  it("reviews picks across filters and lets users remove a hidden selection before exporting", async () => {
    await load([...f.results, f.qualityResult]);
    fireEvent.click(table().getByLabelText(`Select ${base.id} to compare`));
    find(noisy.model);
    fireEvent.click(button("Select 1 match"));
    expect(controls().getByText(/1 selected outside this page/)).toBeVisible();
    fireEvent.click(button("Review 2 selected"));
    expect(table().getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(table().getByLabelText(`Select ${noisy.id} to compare`));
    expect(table().queryByText(noisy.id)).toBeNull();
    fireEvent.click(button("Back to history"));
    expect(search()).toHaveValue(noisy.model);
    fireEvent.click(button("Export 1 selected"));
    fireEvent.click(screen.getByRole("menuitem", { name: "As JSON" }));
    await waitFor(() => expect(api.exportSave).toHaveBeenCalledWith(`${base.id}.json`, expect.any(Blob)));
    expect(api.resultShare).not.toHaveBeenCalled();
  });
});

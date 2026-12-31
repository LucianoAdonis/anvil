import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

import { api, benchApi, type BenchResult, type JobDoneEvent } from "../lib/api";
import { _resetForTests as resetQueue } from "../lib/benchQueue";
import * as f from "../test/fixtures";
import { deferred } from "../test/deferred";
import Benchmarks from "./Benchmarks";

const baseline = f.results[0];
const target = f.repeatPreview.targets[0];
const repeated = { ...baseline, id: "new-result", repeat_of: baseline.id };
const comparison = { ...f.comparisonOk, a: baseline.id, b: repeated.id, warnings: [], repeat: f.repeatReview };
const button = (name: string) => screen.getByRole("button", { name });
const run = () => button("Run repeat");
let finish: (e: JobDoneEvent) => void;

async function openRepeat() {
  render(<Benchmarks />);
  await userEvent.click(await screen.findByRole("button", { name: "Repeat a test" }));
}

describe("Repeat this test", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetQueue();
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => { finish = cb; return () => {}; });
  });

  it("reviews a saved test, compares only the linked result of this job, and reopens the baseline", async () => {
    render(<Benchmarks />);
    await userEvent.click(await screen.findByText(baseline.id));
    await userEvent.click(button("Repeat this test"));
    expect(await screen.findByRole("table", { name: "Setup comparison" })).toHaveTextContent("0.3.31");
    expect(benchApi.repeatPreview).toHaveBeenCalledWith(baseline.id);
    expect(benchApi.repeatStart).not.toHaveBeenCalled();
    await userEvent.click(run());
    expect(benchApi.repeatStart).toHaveBeenCalledWith(baseline.id, target);
    expect(api.benchRun).not.toHaveBeenCalled();
    expect(benchApi.runTyped).not.toHaveBeenCalled();
    expect(button("Repeat a test")).toBeDisabled();
    await waitFor(() => expect(api.onJobDone).toHaveBeenCalled());
    const done: JobDoneEvent = { job: 17, kind: "bench", ok: true, value: "other-half,new-result", message: "Saved repeat" };
    await act(async () => finish({ ...done, job: 123 }));
    expect(benchApi.resultCompare).not.toHaveBeenCalled();
    vi.mocked(api.resultsList).mockResolvedValueOnce([{ ...repeated, id: "unrelated" }, { ...baseline, id: "other-half" }, repeated, ...f.results]);
    vi.mocked(benchApi.resultCompare).mockResolvedValueOnce(comparison).mockResolvedValueOnce(comparison);
    await act(async () => finish(done));
    const summary = within(await screen.findByRole("table", { name: "Changes since baseline" }));
    expect(benchApi.resultCompare).toHaveBeenCalledWith(baseline.id, repeated.id);
    for (const text of ["Improved", "Regressed", "Within noise", "+12.1%", "+50.0%"]) {
      expect(summary.getByText(text)).toBeVisible();
    }
    await userEvent.click(button("Open new result"));
    await userEvent.click(button("Compare with baseline"));
    expect(await screen.findByText("What changed")).toBeVisible();
    expect(benchApi.resultCompare).toHaveBeenCalledTimes(2);
  });

  it("keeps legacy slot counts consistent and distinguishes assumptions from actual changes", async () => {
    const old = { ...baseline, engine_state: { source: "lmstudio-api", parallel: 4 } };
    const next = { ...repeated, engine_state: { source: "profile", parallel: 2 } };
    vi.mocked(api.resultsList).mockResolvedValueOnce([next, old]);
    vi.mocked(benchApi.resultCompare).mockResolvedValueOnce(comparison);
    render(<Benchmarks />);
    await userEvent.click(await screen.findByText(repeated.id));
    await userEvent.click(button("Compare with baseline"));
    const runs = within(await screen.findByRole("table", { name: "Compared runs" }));
    expect(runs.getByText("4")).toBeVisible();
    expect(runs.getByText("assumed")).toBeVisible();
    const setup = within(screen.getByRole("table", { name: "Setup comparison" }));
    expect(setup.getByText("2 (assumed)")).toBeVisible();
    expect(setup.queryByText("Changed")).toBeNull();
    expect(screen.getByText("1 improved · 1 regressed · 1 within noise")).toBeVisible();
  });

  it("refreshes after a missing model and requires an explicit choice with enough context", async () => {
    const short = { ...target, base_url: "http://127.0.0.1:8888", endpoint: "loopback:8888", context: 4608 };
    vi.mocked(benchApi.repeatPreview).mockResolvedValueOnce({ ...f.repeatPreview, targets: [] })
      .mockResolvedValueOnce({ ...f.repeatPreview, targets: [short, target] });
    await openRepeat();
    expect(await screen.findByText(/only use a matching local chat model/i)).toBeVisible();
    expect(run()).toBeDisabled();
    await userEvent.click(button("Refresh setup"));
    const select = await screen.findByRole("combobox", { name: "Loaded model" });
    expect(run()).toBeDisabled();
    await userEvent.selectOptions(select, "0");
    expect(screen.getByText(/at least 4646 tokens per request.*reload with more context/i)).toBeVisible();
    expect(run()).toBeDisabled();
    await userEvent.selectOptions(select, "1");
    expect(run()).toBeEnabled();
    vi.mocked(benchApi.repeatStart).mockRejectedValueOnce("The model changed. Refresh again.");
    await userEvent.click(run());
    expect(benchApi.repeatStart).toHaveBeenCalledWith(baseline.id, target);
    expect(await screen.findByText(/the model changed/i)).toBeVisible();
    expect(run()).toBeDisabled();
    await userEvent.click(button("Refresh setup"));
    await waitFor(() => expect(run()).toBeEnabled());
    await userEvent.click(button("Cancel"));
    expect(benchApi.repeatStart).toHaveBeenCalledTimes(1);
  });

  it("ignores a stale preview when switching baselines", async () => {
    const pending = deferred<typeof f.repeatPreview>();
    vi.mocked(benchApi.repeatPreview).mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce("The original workload is incomplete.");
    await openRepeat();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Saved baseline" }), f.results[1].id);
    expect(await screen.findByText(/original workload is incomplete/)).toBeVisible();
    await act(async () => pending.resolve(f.repeatPreview));
    expect(run()).toBeDisabled();
    expect(screen.queryByRole("table", { name: "Setup comparison" })).toBeNull();
  });

  it("keeps the new result accessible after deletion of the original", async () => {
    vi.mocked(api.resultsList).mockResolvedValueOnce([repeated]);
    render(<Benchmarks />);
    await userEvent.click(await screen.findByText(repeated.id));
    expect(screen.getByText(/original baseline is no longer available/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Compare with baseline" })).toBeNull();
    expect(button("Repeat this test")).toBeEnabled();
  });

  it("shows the comparison refusal instead of grading different thinking states", async () => {
    vi.mocked(api.resultsList).mockResolvedValueOnce([{ ...repeated, thinking: "default" }, baseline]);
    render(<Benchmarks />);
    await userEvent.click(await screen.findByText(repeated.id));
    await userEvent.click(button("Compare with baseline"));
    expect(await screen.findByText(/THINKING DIFFERS/)).toBeVisible();
    expect(screen.queryByText("What changed")).toBeNull();
  });

  it("does not open a comparison after an unsuccessful job", async () => {
    await openRepeat();
    await waitFor(() => expect(run()).toBeEnabled());
    await userEvent.click(run());
    await waitFor(() => expect(api.onJobDone).toHaveBeenCalled());
    vi.mocked(api.resultsList).mockResolvedValueOnce([repeated, baseline]);
    await act(async () => finish({ job: 17, kind: "bench", ok: false, value: repeated.id, message: "Stopped" }));
    expect(button("Repeat a test")).toBeEnabled();
    expect(benchApi.resultCompare).not.toHaveBeenCalled();
  });

  it.each([["remote", { endpoint: "network" }], ["imported", { source: "llmbench" }]] as const)(
    "does not offer a repeat for %s results", async (_, extra) => {
      const result: BenchResult = { ...baseline, ...extra };
      vi.mocked(api.resultsList).mockResolvedValueOnce([result]);
      render(<Benchmarks />);
      await userEvent.click(await screen.findByText(result.id));
      expect(screen.queryByRole("button", { name: /Repeat (a|this) test/ })).toBeNull();
      expect(benchApi.repeatPreview).not.toHaveBeenCalled();
    },
  );
});

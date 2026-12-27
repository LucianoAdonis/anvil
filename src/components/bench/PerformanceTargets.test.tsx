import { afterEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, type PerformanceReport } from "../../lib/api";
import { results } from "../../test/fixtures";
import { PerformanceTargets } from "./PerformanceTargets";

vi.mock("../../lib/api", async orig => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

const result = results[0];
const scenario = result.scenarios[0].id;
const report: PerformanceReport = {
  targets: { first_ms: 2000, reply_ms: null, min_tps: null, meet: 100, scenario },
  thinking: "off", slots: 2, outcome: "missed", reasons: [],
  rows: [{ scenario, concurrency: 1, attempted: 5, needed: 5, matched: 4, misses: [3], missing: [], errors: 0, early: 0, late_first: 1,
    late_reply: 0, slow_decode: 0, first_p95_ms: null, reply_p95_ms: null, outcome: "missed" }],
};

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

async function open() {
  const user = userEvent.setup();
  const { unmount } = render(<PerformanceTargets result={result} />);
  await user.click(screen.getByText("Check performance targets"));
  return { user, unmount, time: screen.getByLabelText("First token by (ms)") };
}

it("checks a chosen scenario only on request and invalidates previous evidence on changes", async () => {
  const { user, time } = await open();
  vi.mocked(api.performanceTargets).mockResolvedValueOnce(report);
  await user.selectOptions(screen.getByLabelText("Check scenario"), scenario);
  expect(api.performanceTargets).not.toHaveBeenCalled();
  await user.click(screen.getByText("Check saved requests"));
  expect(api.performanceTargets).toHaveBeenCalledWith(result.id, report.targets);
  expect(await screen.findByText("4 of 5")).toBeVisible();
  await user.click(screen.getByText(/Request details/));
  expect(screen.getByText(/Missed on recorded replies 3/)).toBeVisible();
  expect(screen.getByText(/at least 20 complete/)).toBeVisible();
  await user.clear(time);
  expect(screen.queryByText("4 of 5")).toBeNull();
  await user.click(screen.getByText("Check saved requests"));
  expect(await screen.findByText(/Set a first-token time/)).toBeVisible();
  expect(api.performanceTargets).toHaveBeenCalledTimes(1);
});

it("stores only explicit numeric limits, resets scenario scope and supports forgetting", async () => {
  const { user, time, unmount } = await open();
  await user.selectOptions(screen.getByLabelText("Check scenario"), scenario);
  await user.clear(time);
  await user.type(time, "500");
  expect(localStorage.getItem("anvil.performance-targets.v1")).toBeNull();
  await user.click(screen.getByText("Save limits"));
  expect(JSON.parse(localStorage.getItem("anvil.performance-targets.v1")!)).toEqual({ first_ms: 500, reply_ms: null, min_tps: null, meet: 100 });
  unmount();
  const next = await open();
  expect(next.time).toHaveValue("500");
  expect(screen.getByLabelText("Check scenario")).toHaveValue("");
  await next.user.click(screen.getByText("Forget limits"));
  expect(localStorage.getItem("anvil.performance-targets.v1")).toBeNull();
});

it("ignores invalid device preferences and explains unverified measurements", async () => {
  localStorage.setItem("anvil.performance-targets.v1", '{"meet":0}');
  const { user, time } = await open();
  expect(time).toHaveValue("2000");
  vi.mocked(api.performanceTargets).mockResolvedValueOnce({ ...report, outcome: "review", reasons: ["Unavailable slot count."],
    slots: null, rows: [{ ...report.rows[0], missing: [1], outcome: "review" }] });
  await user.click(screen.getByText("Check saved requests"));
  expect(await screen.findByText("Unavailable slot count.")).toBeVisible();
  await user.click(screen.getByText(/Request details/));
  expect(screen.getByText(/Cannot score replies 1/)).toBeVisible();
});

it("rejects out-of-range percentages before invoking the native checker", async () => {
  const { user } = await open();
  const meet = screen.getByLabelText("Requests meeting all (%)");
  await user.clear(meet);
  await user.type(meet, "101");
  await user.click(screen.getByText("Check saved requests"));
  expect(await screen.findByText(/whole percentage/)).toBeVisible();
  expect(api.performanceTargets).not.toHaveBeenCalled();
});

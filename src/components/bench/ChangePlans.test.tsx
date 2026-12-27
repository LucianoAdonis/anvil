import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});
import { api, type ChangeCheck, type ChangeReading } from "../../lib/api";
import { NavContext } from "../../lib/nav";
import { results } from "../../test/fixtures";
import { deferred } from "../../test/deferred";
import { ChangePlans } from "./ChangePlans";
import { plansKey, readPlans, writePlans, type Plan } from "./planStorage";

const a = { ...results[0], id: "private-before" };
const b = { ...a, id: "private-after", repeat_of: a.id };
const other = { ...b, id: "older-repeat" };
const before: ChangeReading = { stamp: "a".repeat(64), slots: 1, context: 8192, thinking: "off", outcome: "missed",
  scenarios: [{ scenario: "private-label", matched: 1, attempted: 5, needed: 5, outcome: "missed" }] };
const after: ChangeReading = { ...before, stamp: "b".repeat(64), slots: 2, outcome: "met",
  scenarios: [{ ...before.scenarios[0], matched: 5, outcome: "met" }] };
const base: ChangeCheck = { before, after: null, intent_met: null, changes: [], relative: null, reasons: [] };
const pair: ChangeCheck = { before, after, intent_met: true, changes: ["Parallel slots"], relative: "regression", reasons: [] };
const limits = { first_ms: 500, reply_ms: null, min_tps: null, meet: 100, scenario: null };
const plan: Plan = { baseline: a.id, stamp: before.stamp, intent: "slots", saved: Date.now(), limits, decision: null };
const go = vi.fn();
const open = () => render(<NavContext.Provider value={go}><ChangePlans onClose={vi.fn()} /></NavContext.Provider>);
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  localStorage.removeItem(plansKey);
  vi.clearAllMocks();
  vi.mocked(api.resultsSummaries).mockResolvedValue([a, b, other, { ...a, id: "network", endpoint: "lan" }]);
  vi.mocked(api.changeCheck).mockImplementation(async (_, repeat) => repeat ? pair : base);
});
afterEach(() => localStorage.removeItem(plansKey));

it("saves numeric requirements, rechecks a chosen repeat and reopens the recorded decision", async () => {
  const user = userEvent.setup();
  const view = open();
  const baseline = await screen.findByLabelText("Speed baseline");
  expect(baseline.querySelectorAll("option")).toHaveLength(3);
  expect(button("Check baseline and save plan")).toBeDisabled();
  await user.type(screen.getByLabelText("First token by (ms)"), "500");
  await user.click(button("Check baseline and save plan"));
  await user.selectOptions(await screen.findByLabelText("Direct repeat"), b.id);
  await screen.findByText("Planned setup observed");
  expect(screen.getByText(/relative regression was detected/)).toBeInTheDocument();
  expect(screen.getByText(/predates the plan/)).toBeInTheDocument();
  expect(api.changeCheck).toHaveBeenLastCalledWith(a, b, "slots", limits);
  const preview = document.querySelector("pre")!.textContent;
  for (const text of [a.id, b.id, "private", a.model, a.endpoint, before.stamp, after.stamp]) expect(preview).not.toContain(text);
  await user.selectOptions(screen.getByLabelText("Personal decision"), "undo");
  await user.click(button("Record decision"));
  await screen.findByText(/Personal decision recorded/);
  expect(readPlans()?.plans[0].decision).toMatchObject({ choice: "undo", repeat: b.id, stamp: after.stamp });
  view.unmount();
  open();
  expect(await screen.findByLabelText("Direct repeat")).toHaveValue(b.id);
  await user.click(button("Reopen plan and clear decision"));
  expect(readPlans()?.plans[0].decision).toBeNull();
  await user.click(button("Review repeat setup"));
  expect(go).toHaveBeenCalledWith("benchmarks", "repeat:" + a.id);
});

it("refuses to overwrite unreadable or concurrently changed plans", async () => {
  localStorage.setItem(plansKey, JSON.stringify([{ ...plan, limits: { ...limits, first_ms: -2 } }]));
  expect(readPlans()).toBeNull();
  expect(() => writePlans(null, [plan])).toThrow(/elsewhere/);
  open();
  await screen.findByText(/unreadable/);
  expect(localStorage.getItem(plansKey)).toContain("-2");
});

it("leaves the plan recoverable when a baseline is ambiguous and requires confirmation to forget", async () => {
  const user = userEvent.setup();
  writePlans(null, [plan]);
  vi.mocked(api.resultsSummaries).mockResolvedValueOnce([a, a]);
  open();
  await screen.findByText(/baseline is missing/);
  expect(api.changeCheck).not.toHaveBeenCalled();
  await user.click(button("Forget plan"));
  expect(readPlans()?.plans).toHaveLength(1);
  await user.click(button("Forget plan and decision"));
  expect(readPlans()?.plans).toHaveLength(0);
});

it("drops stale reads and blocks a decision on a changed recording", async () => {
  const user = userEvent.setup();
  const slow = deferred<ChangeCheck>();
  writePlans(null, [plan]);
  vi.mocked(api.changeCheck).mockReturnValueOnce(slow.promise);
  open();
  await user.selectOptions(await screen.findByLabelText("Direct repeat"), b.id);
  await screen.findByText("Planned setup observed");
  await act(async () => slow.resolve(base));
  await user.selectOptions(screen.getByLabelText("Personal decision"), "keep");
  vi.mocked(api.changeCheck).mockResolvedValueOnce({ ...pair, after: { ...after, stamp: "d".repeat(64) } });
  await user.click(button("Record decision"));
  await screen.findByText(/evidence changed during review/);
  expect(readPlans()?.plans[0].decision).toBeNull();
});

it("does not accept a changed baseline or save an abandoned draft", async () => {
  writePlans(null, [{ ...plan, stamp: "c".repeat(64) }]);
  const view = open();
  await screen.findByText(/baseline changed/);
  expect(screen.queryByText("Review repeat setup")).toBeNull();
  view.unmount();
  localStorage.removeItem(plansKey);
  const slow = deferred<ChangeCheck>();
  vi.mocked(api.changeCheck).mockReturnValueOnce(slow.promise);
  const second = open();
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Minimum decode (tok/s)"), "20");
  await user.click(button("Check baseline and save plan"));
  await waitFor(() => expect(api.changeCheck).toHaveBeenCalledTimes(2));
  second.unmount();
  await act(async () => slow.resolve(base));
  expect(readPlans()?.plans).toHaveLength(0);
});

it("invalidates the old share preview when the chosen repeat disappears", async () => {
  const user = userEvent.setup();
  writePlans(null, [plan]);
  open();
  await user.selectOptions(await screen.findByLabelText("Direct repeat"), b.id);
  await user.selectOptions(await screen.findByLabelText("Personal decision"), "retry");
  vi.mocked(api.changeCheck).mockRejectedValueOnce("Repeat missing");
  await user.click(button("Record decision"));
  await screen.findByText("Repeat missing");
  expect(screen.queryByText("Share a redacted check")).toBeNull();
  expect(readPlans()?.plans[0].decision).toBeNull();
});

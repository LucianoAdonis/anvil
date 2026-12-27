import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { AgentTurnRecord, BenchResult } from "../../lib/api";
import * as f from "../../test/fixtures";
import ResultDetail from "./ResultDetail";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

const detail = (result: BenchResult) => <ResultDetail result={result} results={[result]} markdown={null} />;

it("isolates slow requests, marks estimates and separates client and engine readings", async () => {
  const scenario = f.pairOff.scenarios[0];
  const first = scenario.requests[0];
  const slow = {
    ...first, ttft_s: 1.4, e2e_s: 3.2, decode_tps: 0, engine_decode_tps: 120.7, buffered: true,
    token_source: "estimate", cached_tokens: 0, reasoning_tokens: 9, thinking_signals: ["think_tags"],
    draft_tokens: 10, draft_accepted: 4, ended_early: true,
  };
  const view = render(detail({ ...f.pairOff, scenarios: [
    { ...scenario, requests: [first, slow], errors: ["private-error"] },
    { ...scenario, id: "long-output" }
  ] }));
  const user = userEvent.setup();
  await user.click(screen.getByText("Inspect individual requests"));
  await user.selectOptions(await screen.findByLabelText("Order requests"), "ttft");
  const table = within(screen.getByRole("table", { name: "Request timings" }));
  expect(table.getAllByRole("row")[1]).toHaveTextContent(/2.*1.40 s.*3.20 s.*Buffered/);
  await user.click(table.getByRole("button", { name: "Inspect request 2" }));
  const timing = screen.getByLabelText("Request 2 evidence");
  expect(timing).toHaveTextContent(/Engine decode.*120.7 tok\/s/);
  expect(timing).toHaveTextContent(/Cached tokens.*0/);
  expect(timing).toHaveTextContent("Estimated");
  expect(timing).toHaveTextContent("4 of 10");
  expect(timing).toHaveTextContent("think_tags");
  expect(screen.queryByText("private-error")).toBeNull();
  await user.selectOptions(screen.getByLabelText("Request scenario"), "long-output");
  expect(screen.getByLabelText("Request 1 evidence")).toHaveTextContent(/Cached tokens.*not recorded/);
  expect(screen.queryByText("Buffered")).toBeNull();
  view.rerender(detail(f.sweepResult));
  expect(screen.queryByText("Inspect individual requests")).toBeNull();
});

it("does not offer synthetic import records as measured requests", () => {
  render(detail({ ...f.importedResult, scenarios: f.pairOff.scenarios }));
  expect(screen.queryByText("Inspect individual requests")).toBeNull();
});

it("drills into an agent and a failed turn without treating a timeout as a zero-latency response", async () => {
  const agents = f.agentResult.agents!;
  const turn: AgentTurnRecord = {
    agent: 0, turn: 0, kind: "tool", ok: true, error: null, timed_out: false,
    start_s: 0, latency_s: 2, ttft_s: 0.17, cached_tokens: 20, prompt_tokens: 32, output_tokens: 100,
  };
  const one = { ...agents.levels[0], turns: [turn] };
  const four = {
    ...agents.levels[1], errors: 0, timeouts: 1,
    turns: [turn, { ...turn, agent: 1, turn: 2, kind: "long", ok: false, timed_out: true, latency_s: 30, ttft_s: 0 }],
    per_agent: [
      { agent: 0, turns_ok: 1, errors: 0, timeouts: 0, total_s: 2, latency_p50_s: 2, latency_p95_s: 2, output_tokens: 100 },
      { agent: 1, turns_ok: 0, errors: 0, timeouts: 1, total_s: 30, latency_p50_s: 0, latency_p95_s: 0, output_tokens: 0 },
    ]
  };
  render(detail({ ...f.agentResult, agents: { ...agents, levels: [one, four] } }));
  const user = userEvent.setup();
  await user.click(screen.getByText("Inspect agents and turns"));
  await user.selectOptions(await screen.findByLabelText("Agents at once"), "4");
  const table = within(screen.getByRole("table", { name: "Recorded turns" }));
  expect(table.getByText("0.17 s")).toBeVisible();
  await user.selectOptions(screen.getByLabelText("Agent number"), "1");
  expect(table.queryByText("Timed out")).toBeNull();
  await user.selectOptions(screen.getByLabelText("Turn filter"), "failed");
  expect(table.getByText(/No matching turns/)).toBeVisible();
  await user.selectOptions(screen.getByLabelText("Agent number"), "2");
  expect(table.getByRole("row", { name: /2 3.*Timed out.*n\/a.*30.00 s/ })).toBeVisible();
  expect(screen.getByRole("table", { name: "Individual agents" })).toHaveTextContent(/n\/a/);
  await user.selectOptions(screen.getByLabelText("Agents at once"), "1");
  expect(screen.getByRole("table", { name: "Recorded turns" })).toHaveTextContent("0.17 s");
});

it("filters quality answers by category and outcome and renders the saved excerpt as inert text", async () => {
  const q = f.qualityResult.quality!;
  const excerpt = '<a href="https://example.invalid">Answer</a>';
  const r = { ...f.qualityResult, quality: { ...q, items: [q.items[0], { ...q.items[1], answer: excerpt }] } };
  render(detail(r));
  const user = userEvent.setup();
  expect(screen.queryByText(excerpt)).toBeNull();
  await user.click(screen.getByText("Review graded answers"));
  await user.selectOptions(await screen.findByLabelText("Question category"), "format");
  const table = within(screen.getByRole("table", { name: "Answer review" }));
  expect(table.queryByText("arith-01")).toBeNull();
  await user.click(table.getByText("format-04"));
  expect(table.getByText(excerpt)).toBeVisible();
  expect(table.queryByRole("link")).toBeNull();
  await user.selectOptions(screen.getByLabelText("Question outcome"), "passed");
  expect(table.getByText(/No matching questions/)).toBeVisible();
});

it("shows the call sequence and arguments for the selected tool task, with mode-specific failures", async () => {
  const t = f.toolCheckResult.tool_check!;
  const first = { ...t.items[0], repeated_failures: 2, invalid_calls: 1 };
  const alternate = { ...t.items[1], task: "chain", steps: 3, calls: [] };
  render(detail({ ...f.toolCheckResult, tool_check: { ...t, items: [first, t.items[1], alternate] } }));
  const user = userEvent.setup();
  await user.click(screen.getByText("Review tool calls"));
  await screen.findByLabelText("Tool task");
  const all = within(screen.getByRole("region", { name: "All tools" }));
  expect(all.getByText("Call written as text")).toBeVisible();
  expect(all.getByText(/2 repeated failures/)).toBeVisible();
  const loadout = within(screen.getByRole("region", { name: "Loadout" }));
  await user.click(loadout.getByText(/convert_currency/));
  expect(loadout.getByText(/"from": "USD"/)).toBeVisible();
  await user.selectOptions(screen.getByLabelText("Tool task"), "chain");
  expect(screen.queryByRole("region", { name: "All tools" })).toBeNull();
  expect(screen.getByText(/No recorded calls/)).toBeVisible();
});

it("distinguishes requested thinking and slot assumptions even without a settings snapshot", () => {
  const r = { ...f.results[0], thinking_observed: null, profile: f.unverifiedResult.profile };
  render(detail(r));
  expect(screen.getByLabelText("Recorded setup")).toHaveTextContent(/requested off.*observed not recorded.*slots 4 \(assumed\)/i);
});

it("keeps error-only sweep levels inspectable without exposing raw errors", async () => {
  const scenario = { ...f.sweepResult.scenarios[1], errors: ["private-error", "private-error"] };
  render(detail({ ...f.sweepResult, scenarios: [scenario] }));
  await userEvent.click(screen.getByText("Inspect individual requests"));
  expect(await screen.findByText(/2 failed requests.*No individual timings/)).toBeVisible();
  expect(screen.queryByRole("table", { name: "Request timings" })).toBeNull();
  expect(screen.queryByText("private-error")).toBeNull();
});

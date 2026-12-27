import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

import { api, benchApi, type EngineStatus, type CapabilityReport, type ProbeRequest } from "../../lib/api";
import { capabilities, engines } from "../../test/fixtures";
import { deferred } from "../../test/deferred";
import { changes, evidence, previousRecord, probeLocation, probeTarget, sameTarget, target } from "./capabilityView";
import CapabilityTable from "./CapabilityTable";

const probe: ProbeRequest = {
  engine: "lmstudio", model: capabilities[0].model, base_url: "http://127.0.0.1:1235", api_key: null,
  engine_version: "v1.2", context_length: 8192, quantization: "Q4_K_M",
};
const live = (req = probe): EngineStatus => ({
  ...engines[0], base_url: req.base_url, version: req.engine_version,
  models: [{ ...engines[0].models[0], context_length: req.context_length!, quantization: req.quantization! }],
});
const observed = (requests: number, n = 0) => ({
  state: !requests ? "unknown" : !n ? "off" : requests === n ? "on" : "mixed",
  requests, thinking_requests: n, reasoning_tokens: n * 10, reasoning_chars: n * 20,
  signals: { reasoning_field: n },
});
function report(): CapabilityReport {
  const phase = (n: number) => ({ expected: n, errors: 0, empty: 0, estimated: 0, min_output: 22, max_output: 43, thinking: observed(n) });
  return {
    ...structuredClone(capabilities[0]), schema_version: "anvil-capability/2", engine_version: probe.engine_version,
    thinking: { requested: "off", observed: observed(13), honoured: true },
    evidence: {
      context_length: 8192, quantization: "Q4_K_M", correct_items: [3, 3, 3],
      schema_thinking: observed(3), single: phase(2), four: phase(8),
    },
  };
}
const button = (name: string) => screen.getByRole("button", { name });
const props = { probe, running: false, onStart: vi.fn(), refreshKey: 0 };
const choose = async (name: string) => userEvent.selectOptions(await screen.findByLabelText("Filter probes"), name);

describe("Capability evidence", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it("loads locally and probes only after the selected target is explicitly requested", async () => {
    vi.mocked(benchApi.capabilitiesList).mockResolvedValueOnce([report()]);
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([live()]);
    const pending = deferred<number>();
    vi.mocked(benchApi.capabilityProbe).mockReturnValueOnce(pending.promise);
    render(<CapabilityTable {...props} />);
    expect(await screen.findByText(/Build, context and quantization match/)).toBeVisible();
    expect(screen.getByText(/Sends 13 built-in requests with thinking off/)).toBeVisible();
    expect(benchApi.capabilityProbe).not.toHaveBeenCalled();
    const start = button("Probe the selected engine");
    await userEvent.click(start);
    expect(start).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(start);
    expect(benchApi.capabilityProbe).toHaveBeenCalledExactlyOnceWith(probe);
    await act(async () => pending.resolve(42));
    expect(props.onStart).toHaveBeenCalledWith(42);
  });

  it("requires an explicit network confirmation and never associates a remote address with prior measurements", async () => {
    const consent = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const remote = { ...probe, base_url: "https://example.invalid:1235/v1" };
    vi.mocked(benchApi.capabilitiesList).mockResolvedValueOnce([{ ...report(), endpoint: "remote:1235" }]);
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([live(remote)]);
    render(<CapabilityTable {...props} probe={remote} />);
    expect(await screen.findByText(/address class cannot verify/)).toBeVisible();
    await userEvent.click(button("Probe the selected engine"));
    expect(api.enginesDetect).not.toHaveBeenCalled();
    expect(consent).toHaveBeenCalledWith(expect.stringContaining("https://example.invalid:1235"));
    expect(benchApi.capabilityProbe).not.toHaveBeenCalled();
    await userEvent.click(button("Probe the selected engine"));
    expect(benchApi.capabilityProbe).toHaveBeenCalledExactlyOnceWith(remote);
  });

  it("refuses ambiguous instances and engine registrations even if one is loaded", () => {
    const endpoint = live();
    const duplicate = { ...endpoint.models[0], loaded: false };
    expect(probeTarget([endpoint, endpoint], probe.base_url, probe.model)).toBeNull();
    expect(probeTarget([{ ...endpoint, models: [...endpoint.models, duplicate] }], probe.base_url, probe.model)).toBeNull();
  });

  it("does not send a probe after a model has changed or the user switches during revalidation", async () => {
    const pending = deferred<EngineStatus[]>();
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([live({ ...probe, quantization: "Q5" })]).mockReturnValueOnce(pending.promise);
    const { rerender } = render(<CapabilityTable {...props} />);
    await userEvent.click(button("Probe the selected engine"));
    expect(await screen.findByText(/Probe could not start/)).toBeVisible();
    await userEvent.click(button("Probe the selected engine"));
    rerender(<CapabilityTable {...props} probe={null} />);
    await act(async () => pending.resolve([live()]));
    expect(benchApi.capabilityProbe).not.toHaveBeenCalled();
  });

  it("does not show a target when credentials, a query, remote model tags or unsupported protocols are present", () => {
    for (const base_url of ["http://abc:key@host.invalid", "http://localhost:8080?a=b", "file:///a", "invalid"]) {
      expect(target({ ...probe, base_url })).toBeNull();
    }
    expect(target({ ...probe, model: "tag:cloud" })).toBeNull();
    expect(target({ ...probe, model: "http://private/key" })).toBeNull();
  });

  it("tracks exact local targets and distinguishes unknown or changed settings", () => {
    const row = report();
    expect(sameTarget(row, probe)).toBe(true);
    expect(probeLocation(row.endpoint)).toBe("Local port 1235");
    expect(probeLocation("https://private.invalid?token=sensitive")).toBe("Location unknown");
    expect(sameTarget(row, { ...probe, base_url: "http://localhost:1236" })).toBe(false);
    expect(sameTarget(row, { ...probe, model: probe.model + ":2" })).toBe(false);
    expect(sameTarget({ ...row, model: "m.gguf" }, { ...probe, model: "/private/m-00001-of-00003.gguf" })).toBe(true);
    expect(changes(row, { ...probe, engine_version: null, context_length: 2048, quantization: "Q8" })).toEqual([
      "Build unconfirmed", "Context changed from 8192 to 2048", "Quantization changed from Q4_K_M to Q8",
    ]);
  });

  it("shows strict JSON failures separately from badly copied but structurally correct answers", async () => {
    const row = report();
    row.evidence!.correct_items = [3, null, 1];
    row.schema = { attempts: 3, fits: 2, enforced: false, statuses: ["fits", "wrapped", "fits"], problems: ["private problem"] };
    vi.mocked(benchApi.capabilitiesList).mockResolvedValueOnce([row]);
    render(<CapabilityTable {...props} />);
    await choose("JSON issues");
    expect(screen.getByText("Fact mismatch")).toBeVisible();
    await userEvent.click(button("Review probe"));
    expect(screen.getByText("Text around JSON")).toBeVisible();
    expect(screen.getByText(/1 of 3 items correct/)).toBeVisible();
    expect(screen.getByText("Schema fit with incorrect catalogue facts")).toBeVisible();
    expect(screen.queryByText("private problem")).toBeNull();
    expect(benchApi.capabilityProbe).not.toHaveBeenCalled();
  });

  it("shows thinking and provenance by phase and suppresses gain if thinking differs", async () => {
    const row = report();
    row.evidence!.single.thinking = observed(2, 2);
    row.thinking = { observed: observed(13, 2), requested: "off", honoured: false };
    vi.mocked(benchApi.capabilitiesList).mockResolvedValueOnce([row]);
    render(<CapabilityTable {...props} />);
    await choose("Thinking issues");
    expect(screen.getByText("Thinking differs by load")).toBeVisible();
    expect(screen.queryByText(/1\.69x/)).toBeNull();
    await userEvent.click(button("Review probe"));
    const table = within(screen.getByRole("table", { name: "Probe load evidence" }));
    expect(table.getByRole("row", { name: /One/ })).toHaveTextContent("Reasoning field (2)");
    expect(table.getByRole("row", { name: /Four/ })).toHaveTextContent("off");
    expect(screen.getByText(/mixed · 2 of 13/)).toBeVisible();
  });

  it.each([
    ["empty", "Empty or unverified output"], ["errors", "Incomplete requests"], ["estimated", "Estimated token counts"],
  ] as const)("withholds the gain for %s measurements", (field, reason) => {
    const row = report();
    row.evidence!.single[field] = 1;
    expect(evidence(row)).toMatchObject({ unavailable: reason, gain: null });
  });

  it("rejects inconsistent rates and never turns missing evidence into a thinking verdict", () => {
    const row = report();
    row.parallel.gain = 10;
    expect(evidence(row).gain).toBeNull();
    row.thinking.observed = observed(0);
    expect(evidence(row).thinking_verdict).toBe("unconfirmed");
    row.schema_version = "unknown";
    expect(evidence(row)).toMatchObject({ version: null, schema_fits: null, gain: null });
  });

  it("withholds gain and thinking conclusions for internally conflicting signal totals", () => {
    const row = report();
    row.evidence!.single.thinking.signals = { reasoning_field: 1 };
    expect(evidence(row)).toMatchObject({ gain: null, thinking_verdict: "unconfirmed" });
    row.evidence!.single.thinking = observed(2, 2);
    row.evidence!.four.thinking = observed(8, 8);
    row.thinking.observed = { ...observed(13, 10), signals: { hidden_tokens: 10 } };
    expect(evidence(row)).toMatchObject({ gain: null, thinking_verdict: "unconfirmed" });
  });

  it("never turns missing or mismatched catalogue evidence into zero correct answers", async () => {
    const earlier = { ...report(), created_at: "2025-01-01T01:02:03Z" };
    earlier.evidence!.correct_items = [1, 2];
    expect(evidence(earlier).schema_fits).toBeNull();
    earlier.evidence!.correct_items = [1, null, 3];
    vi.mocked(benchApi.capabilitiesList).mockResolvedValueOnce([earlier, report()]);
    render(<CapabilityTable {...props} />);
    await userEvent.click((await screen.findAllByRole("button", { name: "Review probe" }))[0]);
    expect(screen.getByText(/Fully correct catalogues · unknown then 3/)).toBeVisible();
  });

  it("retains legacy readings with explicit limits and can separate them from new probes", async () => {
    vi.mocked(benchApi.capabilitiesList).mockResolvedValueOnce([report(), capabilities[0]]);
    render(<CapabilityTable {...props} />);
    await choose("Legacy");
    expect(screen.getByText("enforced")).toBeVisible();
    await userEvent.click(button("Review probe"));
    expect(screen.getByText(/JSON could be extracted from prose/)).toBeVisible();
    expect(screen.queryByRole("table", { name: "Probe load evidence" })).toBeNull();
  });

  it("shows a prior checklist only for matching recorded conditions, without a speed ranking", async () => {
    const now = report();
    const earlier = { ...report(), created_at: "2025-01-01T01:02:03Z" };
    earlier.evidence!.correct_items = [1, 2, 3];
    expect(previousRecord(now, [{ ...earlier, engine_version: null }])).toBeUndefined();
    expect(previousRecord(now, [{ ...earlier, endpoint: "loopback:2323" }])).toBeUndefined();
    expect(previousRecord(now, [{ ...earlier, evidence: { ...earlier.evidence!, context_length: 2031 } }])).toBeUndefined();
    vi.mocked(benchApi.capabilitiesList).mockResolvedValueOnce([earlier, now]);
    render(<CapabilityTable {...props} />);
    await userEvent.click((await screen.findAllByRole("button", { name: "Review probe" }))[0]);
    expect(screen.getByText(/Fully correct catalogues · 1 then 3/)).toBeVisible();
    expect(screen.getByText(/slot settings and weight identity remain unknown/)).toBeVisible();
  });

  it("copies only the previewed numeric and enumerated evidence without any free-form values", async () => {
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const row = report();
    row.notes.push("PRIVATE raw payload");
    row.schema.problems.push("PRIVATE error");
    row.schema.statuses[1] = "PRIVATE field";
    row.thinking.observed.signals.PRIVATE = 7;
    row.thinking.observed.state = "PRIVATE state";
    row.evidence!.quantization = "/PRIVATE/path";
    vi.mocked(benchApi.capabilitiesList).mockResolvedValueOnce([row]);
    const { container } = render(<CapabilityTable {...props} />);
    await user.click(await screen.findByRole("button", { name: "Review probe" }));
    expect(container.innerHTML).not.toContain("PRIVATE");
    await user.click(screen.getByText("Redacted probe evidence"));
    const preview = screen.getByLabelText("Redacted probe JSON").textContent;
    expect(preview).not.toMatch(/PRIVATE|127\.0\.0\.1|1235|qwen|v1\.2|loopback|2026-11-29/i);
    expect(copy).not.toHaveBeenCalled();
    await user.click(button("Copy probe evidence"));
    expect(copy).toHaveBeenCalledExactlyOnceWith(preview);
  });

  it("retains earlier reports with a stale warning, handles retry and ignores superseded reads", async () => {
    const pending = deferred<CapabilityReport[]>();
    vi.mocked(benchApi.capabilitiesList).mockResolvedValueOnce([report()]).mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce("PRIVATE").mockResolvedValueOnce([]);
    const { rerender } = render(<CapabilityTable {...props} />);
    await screen.findByText("all fit");
    rerender(<CapabilityTable {...props} refreshKey={1} />);
    rerender(<CapabilityTable {...props} refreshKey={2} />);
    expect(await screen.findByText(/Earlier reports are still shown/)).toBeVisible();
    expect(screen.getByText("all fit")).toBeVisible();
    expect(screen.queryByText("PRIVATE")).toBeNull();
    await userEvent.click(button("Retry history"));
    expect(await screen.findByText("No engine probed yet.")).toBeVisible();
    await act(async () => pending.resolve([report()]));
    expect(screen.queryByText("all fit")).toBeNull();
    await waitFor(() => expect(benchApi.capabilitiesList).toHaveBeenCalledTimes(4));
  });
});

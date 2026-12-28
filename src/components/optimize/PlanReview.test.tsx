import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { api, benchApi, optimizeApi, type EngineStatus } from "../../lib/api";
import * as f from "../../test/fixtures";
import { setIntent } from "../../lib/intents";
import { optimizeIntent } from "../../lib/nav";
import { deferred } from "../../test/deferred";
import Optimize, { matchFile } from "../../pages/Optimize";
import { VerifyPlan } from "./VerifyPlan";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockBenchApi, mockOptimizeApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), benchApi: mockBenchApi(), optimizeApi: mockOptimizeApi() };
});

const verify = () => screen.getByRole("button", { name: "Verify with the multi-agent benchmark" });
const ready = () => screen.findByRole("table", { name: "Recommended settings" });
const button = (name: string) => screen.getByRole("button", { name });
const goal = (value: string) => fireEvent.change(screen.getByLabelText(/^Goal/), { target: { value } });

describe("Recommendation review", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it("compares a pinned plan across recalculation and clears it without saving or running", async () => {
    render(<Optimize />);
    await ready();
    fireEvent.click(button("Pin recommendation"));
    expect(screen.getByText(/No differences in the displayed settings/)).toBeInTheDocument();
    vi.mocked(optimizeApi.setup).mockResolvedValueOnce({ ...f.recommendation, goal: "extraction", slots: 6, fit: null });
    goal("extraction");
    expect(screen.queryByLabelText("Pinned recommendation")).toBeNull();
    await ready();
    const table = within(screen.getByRole("table", { name: "Recommended setup differences" }));
    expect(table.getByText("Parallel slots").closest("tr")).toHaveTextContent("46");
    expect(table.getByText("Total memory estimate").closest("tr")).toHaveTextContent("Unknown");
    expect(table.queryByText("Thinking request")).toBeNull();
    fireEvent.click(screen.getByLabelText("Show differences only"));
    expect(table.getByText("Thinking request")).toBeInTheDocument();
    fireEvent.click(button("Remove pin"));
    expect(screen.queryByLabelText("Pinned recommendation")).toBeNull();
    expect(api.profileSave).not.toHaveBeenCalled();
    expect(benchApi.runTyped).not.toHaveBeenCalled();
  });

  it("refuses an ambiguous file match rather than estimating against an arbitrary quant", () => {
    const file = (quant: string) => ({ ...f.library[0], file_name: `test-model-35b-${quant}.gguf` });
    expect(matchFile("test-model-3", [file("Q4")])).toBeNull();
    expect(matchFile("5b", [file("Q4")])).toBeNull();
    expect(matchFile("test-model-35b", [file("Q4"), file("Q5")])).toBeNull();
    expect(matchFile("test-model-35b-Q5", [file("Q4"), file("Q5")])?.file_name).toContain("Q5");
  });

  it("leaves verification disabled for unloaded models and can refresh local targets", async () => {
    render(<Optimize />);
    await ready();
    fireEvent.change(screen.getByLabelText("Model"), { target: { value: "inkling-2-mini" } });
    await ready();
    expect(verify()).toBeDisabled();
    expect(screen.getByText(/model is not loaded/)).toBeInTheDocument();
    const first = f.engines[0];
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([{ ...first, models: first.models.map(m => ({ ...m, loaded: true })) }]);
    fireEvent.click(button("Refresh loaded models"));
    await waitFor(() => expect(verify()).toBeEnabled());
    expect(benchApi.runTyped).not.toHaveBeenCalled();
  });

  it("refuses a prefilled cloud tag even if the server omits the remote flag", async () => {
    const id = "sample:cloud";
    const server = f.engines[0];
    setIntent("optimize", optimizeIntent({ engine: server.kind, model: id }));
    const detected = [{ ...server, models: [{ ...server.models[0], id, remote: false }] }];
    // The arriving intent remounts the optimizer.
    vi.mocked(api.enginesDetect).mockResolvedValueOnce(detected).mockResolvedValueOnce(detected);
    render(<Optimize />);
    await ready();
    expect(verify()).toBeDisabled();
    expect(screen.getByText(/hosted service/)).toBeInTheDocument();
    expect(benchApi.runTyped).not.toHaveBeenCalled();
  });

  it.each(["changed model", "remote", "endpoint", "version", "quant", "duplicate", "embedding"])("aborts a stale verification target on %s", async (change) => {
    render(<Optimize />);
    await ready();
    const first = f.engines[0];
    const model = { ...first.models[0] };
    const current = { ...first, models: [model] };
    if (change === "changed model") model.id = "different";
    if (change === "remote") model.remote = true;
    if (change === "duplicate") current.models.push({ ...model, embedding: true });
    if (change === "embedding") model.embedding = true;
    if (change === "endpoint") current.base_url += "9";
    if (change === "version") current.version = "new";
    if (change === "quant") model.quantization = "Q6_K";
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([current]);
    fireEvent.click(verify());
    await screen.findByText(/verification target changed/);
    expect(verify()).toBeDisabled();
    expect(benchApi.runTyped).not.toHaveBeenCalled();
  });

  it("keeps the first click busy even before mount effects finish", async () => {
    const pending = deferred<EngineStatus[]>();
    vi.mocked(api.enginesDetect).mockReturnValueOnce(pending.promise);
    const engine = f.engines[0];
    const request = {
      goal: f.recommendation.goal, engine: engine.kind, model: engine.models[0].id,
      model_path: null, agents: null, context: null, draft_model: null, base_url: engine.base_url,
    };
    function ImmediateClick() {
      // Reproduce a click as soon as the button exists, before passive effects.
      useLayoutEffect(() => { verify().click(); }, []);
      return <VerifyPlan rec={f.recommendation} request={request} running={engine} profileName="test" refresh={vi.fn()} />;
    }
    const { unmount } = render(<ImmediateClick />);
    expect(api.enginesDetect).toHaveBeenCalledTimes(1);
    expect(verify()).toBeDisabled();
    verify().click();
    expect(api.enginesDetect).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => pending.resolve(f.engines));
    expect(benchApi.runTyped).not.toHaveBeenCalled();
  });

  it("cancels a pending verification if inputs change during detection", async () => {
    render(<Optimize />);
    await ready();
    const pending = deferred<EngineStatus[]>();
    vi.mocked(api.enginesDetect).mockReturnValueOnce(pending.promise);
    expect(api.enginesDetect).toHaveBeenCalledTimes(1);
    fireEvent.click(verify());
    // Keep detection pending until React has rendered the busy state.
    await waitFor(() => {
      expect(verify()).toBeDisabled();
      expect(verify()).toHaveAttribute("aria-busy", "true");
    });
    fireEvent.click(verify());
    expect(api.enginesDetect).toHaveBeenCalledTimes(2);
    goal("extraction");
    await act(async () => pending.resolve(f.engines));
    expect(benchApi.runTyped).not.toHaveBeenCalled();
  });

  it("preserves an existing profile on a case-only clash and failed write", async () => {
    render(<Optimize />);
    await ready();
    const stored = { ...f.profiles[0], name: f.recommendation.profile.name.toUpperCase() };
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.profilesList).mockResolvedValueOnce([stored]);
    vi.mocked(api.profileSave).mockRejectedValueOnce(new Error("write failed"));
    fireEvent.click(button("Create profile"));
    await screen.findByText(/write failed/);
    expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({ name: stored.name }));
    expect(api.profileDelete).not.toHaveBeenCalled();
  });
});

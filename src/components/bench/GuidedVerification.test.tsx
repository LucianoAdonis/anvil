import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, benchApi, type BenchResult, type JobDoneEvent } from "../../lib/api";
import { resetVerification } from "../../lib/verification";
import { repeatPreview, results } from "../../test/fixtures";
import { GuidedVerification } from "./GuidedVerification";

vi.mock("../../lib/api", async (original) => {
  const { mockApi, mockBenchApi } = await import("../../test/mockApi");
  return { ...(await original<typeof import("../../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

const template: BenchResult = { ...results[0], engine: "llamacpp", suite: "quick", thinking: "off", engine_version: "b1" };
function preview(version: string) {
  return { ...repeatPreview, targets: [{ ...repeatPreview.targets[0], engine: "llamacpp" as const, version }] };
}
const rows = [template, ...["b1", "b2", "b2", "b1"].map((engine_version,i) => ({ ...template, id: "run" + i, repeat_of: template.id, engine_version }))];
const start = vi.fn();
const panel = (inputs = rows) => <GuidedVerification results={inputs} busy={false} onClose={vi.fn()} onStart={start} />;
const event = (job: number, value: string | null): JobDoneEvent => ({ kind: "bench", job, value, ok: !!value, message: value ? "done" : "stopped" });

describe("guided verification", () => {
  let finish: (event: JobDoneEvent) => void;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => { finish = cb; return vi.fn<() => void>(); });
    vi.mocked(benchApi.repeatPreview).mockResolvedValue(preview("b1"));
    vi.mocked(benchApi.repeatStart).mockResolvedValue(73);
  });
  afterEach(() => { resetVerification(); vi.restoreAllMocks(); });

  it("keeps non-local and imported results out and never launches from an empty guide", () => {
    render(panel([{ ...template, source: "llmbench" }, { ...template, endpoint: "lan" }, results[0]]));
    expect(screen.getByText(/First save a local/)).toBeInTheDocument();
    expect(benchApi.repeatPreview).not.toHaveBeenCalled();
    expect(benchApi.repeatStart).not.toHaveBeenCalled();
  });

  it("requires confirmation, an integer pause, sufficient context and reported slots", async () => {
    vi.mocked(benchApi.repeatPreview).mockResolvedValueOnce({ ...repeatPreview, targets: [{ ...preview("b1").targets[0], slots: null }] });
    render(panel());
    await screen.findByText(/Use sufficient context/);
    const run = screen.getByRole("button", { name: "Run A1" });
    fireEvent.click(screen.getByLabelText(/I checked/));
    expect(run).toBeDisabled();
    fireEvent.click(screen.getByText("Refresh setup"));
    await waitFor(() => expect(screen.queryByText(/Use sufficient context/)).toBeNull());
    expect(run).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/I checked/));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "0" } });
    expect(run).toBeDisabled();
    expect(benchApi.repeatStart).not.toHaveBeenCalled();
  });

  it("keeps the next step unchanged on failure, including an early completion", async () => {
    vi.mocked(benchApi.repeatStart).mockImplementationOnce(async () => { finish(event(19, null)); return 19; });
    render(panel());
    await screen.findByRole("table", { name: "Setup comparison" });
    fireEvent.click(screen.getByLabelText(/I checked/));
    fireEvent.click(screen.getByText("Run A1"));
    await screen.findByText("stopped");
    expect(screen.getByRole("button", { name: "Run A1" })).toBeDisabled();
    expect(start).not.toHaveBeenCalled();
    expect(benchApi.verificationReview).not.toHaveBeenCalled();
  });

  it("identifies a noisy step while the user can still restart the sequence", async () => {
    render(panel(rows.map(r => r.id === "run0" ? { ...r, validity: "noisy" } : r)));
    await screen.findByRole("table", { name: "Setup comparison" });
    fireEvent.click(screen.getByLabelText(/I checked/));
    fireEvent.click(screen.getByText("Run A1"));
    await waitFor(() => expect(start).toHaveBeenCalled());
    act(() => finish(event(73, "run0")));
    expect(screen.getByRole("rowheader", {name: /A1.*Noisy run/})).toBeVisible();
  });

  it("binds each step to its own job, enforces pauses, resumes and exports exactly the reviewed text", async () => {
    const markdown = "# Quick verification\n\nA1 | B1 | B2 | A2";
    vi.mocked(benchApi.verificationReview).mockResolvedValueOnce({trend:"review", pairs:["improved","regressed"], reasons:["disagreement"], markdown});
    const now = vi.spyOn(Date, "now");
    let time = Date.now();
    now.mockImplementation(() => time);
    let view = render(panel());
    for (const [i, name] of ["A1", "B1", "B2", "A2"].entries()) {
      await screen.findByRole("table", { name: "Setup comparison" });
      if (i === 1) {
        expect(screen.getByText(/Load a different build/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Run B1" })).toBeDisabled();
        vi.mocked(benchApi.repeatPreview).mockResolvedValue(preview("b2"));
        fireEvent.click(screen.getByText("Refresh setup"));
        await waitFor(() => expect(screen.queryByText(/Load a different build/)).toBeNull());
      }
      const run = screen.getByRole("button", { name: "Run " + name });
      expect(run).toBeDisabled();
      fireEvent.click(screen.getByLabelText(/I checked/));
      expect(run).toBeEnabled();
      fireEvent.click(run);
      await waitFor(() => expect(start).toHaveBeenCalledTimes(i + 1));
      act(() => finish(event(90, "foreign")));
      expect(screen.getByText(/You can close/)).toBeInTheDocument();
      act(() => finish(event(73, "run" + i)));
      if (i !== 3) {
        expect(screen.getByText(/Cooling down/)).toBeInTheDocument();
        expect(screen.queryByText(/^Run [AB]/)).toBeNull();
        view.unmount();
        time += 180_001;
        if (i === 2) vi.mocked(benchApi.repeatPreview).mockResolvedValue(preview("b1"));
        view = render(panel());
      }
    }
    await screen.findByText(/change did not repeat/);
    const [id, measurements, pause] = vi.mocked(benchApi.verificationReview).mock.calls[0];
    expect(id).toBe(template.id);
    expect(pause).toBe(180);
    expect(measurements.map((m) => m.id)).toEqual(["run0","run1","run2","run3"]);
    expect(measurements.map((m) => m.wait_s)).toEqual([0,180,180,180]);
    expect(api.hardwareReading).toHaveBeenCalledWith(false);
    expect(localStorage.getItem("anvil.verification.1")).not.toMatch(/127\.0|http|base_url|model|findings/);
    fireEvent.click(screen.getByText("Copy or save verification report"));
    expect(screen.getByLabelText("Markdown preview").textContent).toBe(markdown);
    const write = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator,"clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable:true, value:{ writeText:write } });
    try {
      fireEvent.click(screen.getByText("Copy Markdown"));
      await screen.findByText("Copied the redacted comparison.");
      expect(write).toHaveBeenCalledWith(markdown);
      fireEvent.click(screen.getByText("Save Markdown"));
      await waitFor(() => expect(api.exportSave).toHaveBeenCalledOnce());
      const [filename, file] = vi.mocked(api.exportSave).mock.calls[0];
      expect(filename).toBe("anvil-verification.md");
      expect(await new Response(await file.arrayBuffer()).text()).toBe(markdown);
      expect(api.resultShare).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(navigator,"clipboard",original);
      else Reflect.deleteProperty(navigator,"clipboard");
    }
    fireEvent.click(screen.getByText("Start a new verification"));
    fireEvent.click(screen.getByText("Clear sequence"));
    expect(localStorage.getItem("anvil.verification.1")).toBeNull();
    expect(api.resultDelete).not.toHaveBeenCalled();
  });
});

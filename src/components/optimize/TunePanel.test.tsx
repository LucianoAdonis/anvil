import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockTuneApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), tuneApi: mockTuneApi() };
});

import { api, tuneApi, type JobDoneEvent, type JobProgressEvent, type Profile, type TuneReport, type TuneTrial } from "../../lib/api";
import { ToastProvider } from "../ui";
import { TunePanel, reportModel } from "./TunePanel";

const base: Profile = { name: "opt-coding-llamacpp", engine: "llamacpp", model: "C:/models/Mistral-5-Nano-Q4_K_M-00001-of-00003.gguf", context: 65536, parallel: 1, gpu_layers: "max", thinking: "off", cpu_moe: 19 } as Profile;

const settings = (cpu_moe: number) => ({ spec: { kind: "off" as const }, cpu_moe, gpu_layers: null, batch: null, kv: null, threads: null });
const trial = (index: number, axis: TuneTrial["axis"], cpu_moe: number, decode: number, kept: boolean, status: TuneTrial["status"] = "ok"): TuneTrial => ({
  index,
  axis,
  settings: settings(cpu_moe),
  description: `drafting off, --n-cpu-moe ${cpu_moe}, default batch, KV f16`,
  status,
  message: status === "does-not-fit" ? "cudaMalloc failed: out of memory" : null,
  measures: status === "ok" ? { decode_tps: decode, decode_cv: 0.01, decode_n: 3, prompt_tps: 580, prompt_wait_s: 7, parallel_tps: null, vram_peak_mb: 30_000, vram_total_mb: 32_607, ram_mb: 31_000, load_s: 15, draft_acceptance: null } : null,
  score: status === "ok" ? decode : 0,
  kept,
});

const report: TuneReport = {
  id: "t1",
  created_at: "2026-12-20T02:00:00Z",
  anvil_version: "0.6.2",
  goal: "coding-agent",
  model: "Mistral-5-Nano-Q4_K_M.gguf",
  engine_version: "b13525",
  trials: [trial(1, "baseline", 19, 63, true), trial(2, "offload", 17, 68, true), trial(3, "offload", 15, 0, false, "does-not-fit"), trial(4, "confirm", 19, 62, false), trial(5, "confirm", 17, 69, false)],
  outcome: { best: settings(17), improved: true, speedup: 1.1, baseline_score: 62.5, best_score: 68.5, note: null },
  profile: { ...base, cpu_moe: 17 } as Profile,
  minutes: 6,
};

function renderPanel() {
  return render(
    <ToastProvider>
      <TunePanel goal="coding-agent" modelPath={base.model} base={base} draftModel={null} context={null} agents={null} defaultName="opt-coding-llamacpp" />
    </ToastProvider>,
  );
}

describe("TunePanel", () => {
  beforeEach(() => vi.clearAllMocks());

  it("names a split file the way a tune report does", () => {
    expect(reportModel("C:\\m\\Mistral-5-Nano-Q4_K_M-00001-of-00003.gguf")).toBe("Mistral-5-Nano-Q4_K_M.gguf");
    expect(reportModel("/m/qwen.gguf")).toBe("qwen.gguf");
  });

  it("starts a tune from the Optimizer's pick, shows trials live and saves the winner", async () => {
    let progress: (e: JobProgressEvent) => void = () => {};
    let done: (e: JobDoneEvent) => void = () => {};
    vi.mocked(api.onJobProgress).mockImplementation(async (cb) => { progress = cb as (e: JobProgressEvent) => void; return () => {}; });
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => { done = cb; return () => {}; });
    renderPanel();
    await userEvent.click(await screen.findByRole("button", { name: /start tuning/i }));
    await waitFor(() => expect(tuneApi.run).toHaveBeenCalled());
    expect(vi.mocked(tuneApi.run).mock.calls[0][0]).toMatchObject({ goal: "coding-agent", model_path: base.model, profile: { cpu_moe: 19 }, minutes: 20 });

    await waitFor(() => expect(api.onJobProgress).toHaveBeenCalled());
    progress({ job: 31, kind: "tune", data: { kind: "starting", candidate: { index: 1, axis: "baseline", settings: settings(19), description: "drafting off, --n-cpu-moe 19" } } });
    expect(await screen.findByText("Running...")).toBeInTheDocument();
    progress({ job: 31, kind: "tune", data: { kind: "finished", trial: report.trials[0], leader: null } });
    progress({ job: 31, kind: "tune", data: { kind: "finished", trial: report.trials[2], leader: null } });
    const table = await screen.findByRole("table", { name: /tune trials/i });
    expect(within(table).getByText("Starting point")).toBeInTheDocument();
    expect(within(table).getByText("Does not fit")).toBeInTheDocument();
    expect(within(table).getByText(/out of memory/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^stop$/i }));
    expect(api.jobCancel).toHaveBeenCalledWith(31);

    vi.mocked(tuneApi.list).mockResolvedValue([report]);
    done({ job: 31, kind: "tune", ok: true, message: "done", value: "t1" });
    expect(await screen.findByText(/1\.10x the Optimizer's pick/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /save as profile/i }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalled());
    expect(vi.mocked(api.profileSave).mock.calls[0][0]).toMatchObject({ name: "opt-coding-llamacpp-tuned", cpu_moe: 17 });
  });

  it("shows the last tune of this file and goal", async () => {
    vi.mocked(tuneApi.list).mockResolvedValue([report]);
    renderPanel();
    expect(await screen.findByText(/1\.10x the Optimizer's pick/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /tune again/i })).toBeInTheDocument();
  });

  it("reports a failed start", async () => {
    vi.mocked(tuneApi.run).mockRejectedValue(new Error("no llama.cpp build is installed"));
    renderPanel();
    await userEvent.click(await screen.findByRole("button", { name: /start tuning/i }));
    expect(await screen.findByText(/no llama.cpp build is installed/)).toBeInTheDocument();
  });
});

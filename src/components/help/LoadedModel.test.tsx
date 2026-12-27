import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockBenchApi, mockEngineOpsApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), benchApi: mockBenchApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, benchApi, engineOpsApi, type EngineStatus } from "../../lib/api";
import { setIntent } from "../../lib/intents";
import { parseModelIntent } from "../../lib/nav";
import Benchmarks from "../../pages/Benchmarks";
import { deferred } from "../../test/deferred";
import * as f from "../../test/fixtures";
import { Onboarding } from "./Onboarding";

const [studio, llama] = f.engines;
const model = studio.models[0];

async function guide() {
  const onNavigate = vi.fn();
  const view = render(<Onboarding onClose={vi.fn()} onNavigate={onNavigate} />);
  await userEvent.click(screen.getByRole("button", { name: /I use LM Studio or Ollama/ }));
  return { onNavigate, view };
}

describe("First run with a loaded model", () => {
  beforeEach(() => vi.clearAllMocks());

  it("waits for detection before offering setup and checks the reported context against the bundled Quick suite", async () => {
    const scan = deferred<EngineStatus[]>();
    vi.mocked(api.enginesDetect).mockReturnValueOnce(scan.promise);
    vi.mocked(api.suites).mockResolvedValueOnce([{
      ...f.suites[0],
      scenarios: [{ ...f.suites[0].scenarios[0], prompt_tokens: 4096, max_tokens: 128 }],
    }]);
    const { onNavigate } = await guide();
    expect(screen.getByRole("status")).toHaveTextContent(/checking for loaded models/i);
    expect(screen.getByRole("status")).toHaveTextContent(/RTX 5090/);
    expect(screen.queryByRole("button", { name: /install|next/i })).not.toBeInTheDocument();
    scan.resolve([{ ...studio, models: [{ ...model, context_length: 4096 }] }]);
    expect(await screen.findByText(/reload.*8K/i)).toBeInTheDocument();
    expect(screen.getByText(/4K context loaded/)).toHaveTextContent(/4.5K/);
    expect(screen.getByText(/qwen3.6-35b-a3b/)).toBeInTheDocument();
    expect(screen.getByText(/Q4_K_M/)).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /install|download/i })).not.toBeInTheDocument();
    expect(document.querySelectorAll(".btn-primary")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Chat with it" }));
    expect(onNavigate).toHaveBeenCalledWith("chat", undefined, expect.any(String));
    expect(parseModelIntent(onNavigate.mock.lastCall?.[2])).toEqual({ engine_url: studio.base_url, model: model.id });
  });

  it("selects a specific model on a second engine, then opens the real benchmark form without changing defaults or running it", async () => {
    const other = { ...model, id: "second-local", context_length: null, quantization: null };
    const detected = [studio, { ...llama, models: [...llama.models, other] }];
    vi.mocked(api.enginesDetect).mockResolvedValueOnce(detected).mockResolvedValueOnce(detected);
    const { onNavigate, view } = await guide();
    const select = await screen.findByRole("combobox", { name: /loaded model/i });
    expect(select).toHaveFocus();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByText(/128K context loaded/)).toBeInTheDocument();
    await userEvent.selectOptions(select, screen.getByRole("option", { name: /llama.cpp.*second-local/ }));
    expect(await screen.findByText(/context.*not reported/i)).toBeInTheDocument();
    expect(screen.queryByText(/Q4_K_M/)).not.toBeInTheDocument();
    expect(screen.getByText(/b11541/)).toBeInTheDocument();
    expect(screen.getByText(/reply starts.*TTFT.*decode tok/i)).toBeInTheDocument();
    expect(screen.getByText(/thinking.*parallel slots/i)).toBeInTheDocument();
    const setup = screen.getByRole("button", { name: "Set up benchmark" });
    expect(setup).toHaveClass("btn-primary");
    expect(setup).toHaveAccessibleDescription(/llama.cpp.*second-local/);
    await userEvent.click(setup);
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("benchmarks", undefined, expect.any(String)));
    const [page, , intent] = onNavigate.mock.lastCall!;
    view.unmount();

    // The shell forwards the intent once. The suite and thinking state still come from Settings.
    setIntent(page, intent);
    vi.mocked(api.settingsGet).mockResolvedValueOnce({ ...f.settings, default_suite: "standard", default_thinking: "on" });
    render(<Benchmarks />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: /^engine/i })).toHaveValue(llama.base_url));
    expect(screen.getByLabelText(/^model/i)).toHaveValue(other.id);
    expect(screen.getByLabelText(/^suite/i)).toHaveValue("standard");
    expect(screen.getByLabelText(/^thinking/i)).toHaveValue("on");
    expect(api.benchRun).not.toHaveBeenCalled();
    expect(benchApi.runTyped).not.toHaveBeenCalled();
    expect(engineOpsApi.run).not.toHaveBeenCalled();
    expect(api.engineStart).not.toHaveBeenCalled();
    expect(api.engineLaunch).not.toHaveBeenCalled();
    expect(api.engineInstall).not.toHaveBeenCalled();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    expect(api.resultShare).not.toHaveBeenCalled();
    expect(api.communityResults).not.toHaveBeenCalled();
  });

  it("keeps a newcomer's model selected across setup and returns to a keyboard-accessible choice even if suite lookup fails", async () => {
    vi.mocked(api.suites).mockRejectedValueOnce(new Error("unavailable"));
    const onNavigate = vi.fn();
    render(<Onboarding onClose={vi.fn()} onNavigate={onNavigate} />);
    await userEvent.click(screen.getByRole("button", { name: /New to local models/ }));
    const select = await screen.findByRole("combobox", { name: /loaded model/i });
    expect(screen.getByRole("button", { name: "Chat with it" })).toHaveClass("btn-primary");
    expect(screen.queryByText(/Quick needs/)).not.toBeInTheDocument();
    await userEvent.selectOptions(select, screen.getByRole("option", { name: /llama.cpp.*local-coder/ }));
    await userEvent.click(screen.getByRole("button", { name: "Show setup steps" }));
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("combobox", { name: /loaded model/i })).toHaveDisplayValue(/local-coder/);
    await userEvent.keyboard("{Tab}{Tab}");
    expect(screen.getByRole("button", { name: "Set up benchmark" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("benchmarks", undefined, expect.any(String)));
    expect(parseModelIntent(onNavigate.mock.lastCall?.[2])).toEqual({ engine_url: llama.base_url, model: "local-coder" });
    expect(api.settingsSave).toHaveBeenLastCalledWith(expect.objectContaining({ onboarded: true, experience: "new" }));
    expect(api.engineStart).not.toHaveBeenCalled();
    expect(api.benchRun).not.toHaveBeenCalled();
  });

  it("keeps setup available on a failed scan and explains why a loaded model may be missing", async () => {
    vi.mocked(api.enginesDetect).mockRejectedValueOnce(new Error("scan failed"));
    await guide();
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not check for loaded models/i);
    expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set up benchmark" })).not.toBeInTheDocument();
  });

  it("falls back to the setup guide if there is no loaded, benchmarkable local chat model", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([
      { ...studio, base_url: "https://example.org" },
      { ...studio, kind: "openai" },
      { ...studio, running: false },
      { ...llama, models: [
        { ...model, loaded: false }, { ...model, embedding: true }, { ...model, remote: true },
        { ...model, id: "remote:cloud" }, { ...model, id: "remote:large-cloud" },
      ] },
    ]);
    await guide();
    await userEvent.click(await screen.findByRole("button", { name: "Next" }));
    expect(await screen.findByText("Qwen3.5 9B")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /benchmark|chat with it/i })).not.toBeInTheDocument();
    expect(api.suites).not.toHaveBeenCalled();
  });
});

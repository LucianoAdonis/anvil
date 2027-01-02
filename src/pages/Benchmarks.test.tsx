import { NavContext } from "../lib/nav";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

import { api, benchApi } from "../lib/api";
import * as f from "../test/fixtures";
import { deferred } from "../test/deferred";
import Benchmarks from "./Benchmarks";
import { _resetForTests as resetQueue, getQueue } from "../lib/benchQueue";
import { setIntent } from "../lib/intents";
import { publishDetected } from "../lib/engineStatus";
import { modelIntent } from "../lib/nav";

describe("Benchmarks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetQueue();
  });

  it("queues runs on different engines and runs them from the queue", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.click(screen.getByRole("button", { name: /add to queue/i }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /^engine/i }), "http://127.0.0.1:8080");
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("local-coder"));
    await userEvent.click(screen.getByRole("button", { name: /add to queue/i }));
    const card = screen.getByRole("generic", { name: "Queue" });
    expect(within(card).getByText(/2 runs on 2 engines/)).toBeInTheDocument();
    expect(getQueue().items.map((i) => i.engine)).toEqual(["lmstudio", "llamacpp"]);
    expect(api.benchRun).not.toHaveBeenCalled();
    await userEvent.click(within(card).getByRole("button", { name: /run 2 queued/i }));
    await waitFor(() => expect(api.benchRun).toHaveBeenCalledWith(expect.objectContaining({ engine: "lmstudio", model: "qwen3.6-35b-a3b", suite: "quick" })));
    // While the queue runs, the single Run is locked and the queue can be stopped.
    expect(screen.getByRole("button", { name: /^run$/i })).toBeDisabled();
    expect(within(card).getByRole("button", { name: /stop queue/i })).toBeInTheDocument();
  });

  it("opens with the engine and model chosen from Home's Running row", async () => {
    setIntent("benchmarks", modelIntent({ engine_url: "http://127.0.0.1:8080", model: "local-coder" }));
    render(<Benchmarks />);
    await waitFor(() => expect((screen.getByRole("combobox", { name: /^engine/i }) as HTMLSelectElement).value).toBe("http://127.0.0.1:8080"));
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("local-coder"));
  });

  it("does not substitute another host, even for a matching model ID, when an explicit target disappears", async () => {
    const [studio, llama] = f.engines;
    const elsewhere = { ...llama, base_url: "https://example.org/v1" };
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([elsewhere, studio]);
    vi.mocked(api.settingsGet).mockResolvedValueOnce({ ...f.settings, default_suite: "standard", default_thinking: "on" });
    setIntent("benchmarks", modelIntent({ engine_url: llama.base_url, model: "local-coder" }));
    render(<Benchmarks />);
    expect(await screen.findByText(/local-coder is no longer available/i)).toBeInTheDocument();
    const engine = screen.getByRole("combobox", { name: /^engine/i });
    const model = screen.getByLabelText(/^model/i);
    const run = screen.getByRole("button", { name: "Run" });
    expect(engine).toHaveDisplayValue("Choose an engine");
    expect(model).toHaveDisplayValue("Choose a model");
    expect(run).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add to queue" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Probe the selected engine" })).toBeDisabled();
    await userEvent.selectOptions(engine, studio.base_url);
    expect(model).toHaveDisplayValue("Choose a model");
    expect(run).toBeDisabled();
    fireEvent.submit(run.closest("form")!);
    expect(api.benchRun).not.toHaveBeenCalled();
    await userEvent.selectOptions(model, studio.models[0].id);
    expect(run).toBeEnabled();
    expect(screen.getByLabelText(/^suite/i)).toHaveValue("standard");
    expect(screen.getByLabelText(/^thinking/i)).toHaveValue("on");
    expect(api.benchRun).not.toHaveBeenCalled();
    expect(api.settingsSave).not.toHaveBeenCalled();
  });

  it("keeps an explicit choice through refreshes without substituting models or reloading an unloaded one", async () => {
    const [studio, llama] = f.engines;
    const original = studio.models[0];
    setIntent("benchmarks", modelIntent({ engine_url: studio.base_url, model: original.id }));
    render(<Benchmarks />);
    const run = screen.getByRole("button", { name: "Run" });
    await waitFor(() => expect(run).toBeEnabled());
    const model = screen.getByLabelText(/^model/i);
    expect(model).toHaveValue(original.id);
    for (const unavailable of [{ ...original, loaded: false }, { ...original, remote: true }, { ...original, id: "another-model" }]) {
      act(() => publishDetected([{ ...studio, models: [unavailable, ...llama.models] }, llama]));
      expect(model).toHaveDisplayValue("Choose a model");
      expect(run).toBeDisabled();
    }
    act(() => publishDetected([llama]));
    expect(screen.getByRole("combobox", { name: /^engine/i })).toHaveDisplayValue("Choose an engine");
    act(() => publishDetected(f.engines));
    expect(model).toHaveValue(original.id);
    expect(run).toBeEnabled();
    expect(api.engineStart).not.toHaveBeenCalled();
    expect(api.benchRun).not.toHaveBeenCalled();
  });

  it("accepts a shortcut into an open form without carrying over another profile or a hosted target", async () => {
    render(<Benchmarks />);
    await screen.findByRole("option", { name: "Quality check" });
    await userEvent.selectOptions(screen.getByLabelText(/^suite/i), "standard");
    await userEvent.selectOptions(screen.getByLabelText(/^run type/i), "quality");
    await userEvent.selectOptions(screen.getByLabelText(/^thinking/i), "on");
    await userEvent.selectOptions(screen.getByLabelText(/^profile/i), f.profiles[0].name);
    fireEvent.change(screen.getByLabelText(/^hosted endpoint/i), { target: { value: "https://example.org" } });
    fireEvent.change(screen.getByLabelText(/^hosted model/i), { target: { value: "hosted" } });
    act(() => setIntent("benchmarks", modelIntent({ engine_url: f.engines[1].base_url, model: "missing" })));
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
    expect(screen.getByLabelText(/^profile/i)).toHaveValue("");
    expect(screen.getByLabelText(/^suite/i)).toHaveValue("standard");
    expect(screen.getByLabelText(/^thinking/i)).toHaveValue("on");
    expect(screen.getByLabelText(/^run type/i)).toHaveValue("suite");
    act(() => setIntent("benchmarks", modelIntent({ engine_url: f.engines[1].base_url, model: "local-coder" })));
    expect(screen.getByLabelText(/^model/i)).toHaveValue("local-coder");
    expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
    expect(api.benchRun).not.toHaveBeenCalled();
    expect(benchApi.runTyped).not.toHaveBeenCalled();
    expect(api.settingsSave).not.toHaveBeenCalled();
  });

  it("follows a run that is still going after leaving and coming back", async () => {
    vi.mocked(api.benchActive).mockResolvedValueOnce(41);
    render(<Benchmarks />);
    expect(await screen.findByText(/still running; following it again/)).toBeInTheDocument();
  });

  it("says when sharing is off instead of hiding the Share button silently", async () => {
    vi.mocked(api.shareInfo).mockResolvedValueOnce({ available: true, enabled: false, community_url: "https://anvil-results.convex.site" });
    render(<Benchmarks />);
    expect(await screen.findByText(/Sharing with the community is off/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^share$/i })).not.toBeInTheDocument();
  });

  it("opens Settings at the sharing switch, not at the top", async () => {
    vi.mocked(api.shareInfo).mockResolvedValueOnce({ available: true, enabled: false, community_url: "https://anvil-results.convex.site" });
    const goTo = vi.fn();
    render(
      <NavContext.Provider value={goTo}>
        <Benchmarks />
      </NavContext.Provider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: /open settings/i }));
    expect(goTo).toHaveBeenCalledWith("settings", "sharing");
  });

  it("shares the selected results at once", async () => {
    // A result without a hardware summary cannot be shared; give both one.
    vi.mocked(api.resultsList).mockResolvedValue(f.results.map((r) => ({ ...r, hardware: r.hardware ?? f.results[0].hardware })));
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    const boxes = screen.getAllByRole("checkbox");
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    await userEvent.click(await screen.findByRole("button", { name: /share 2 selected/i }));
    // Nothing leaves before the count is confirmed.
    expect(api.resultShare).not.toHaveBeenCalled();
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /share 2 results/i }));
    await waitFor(() => expect(api.resultShare).toHaveBeenCalledTimes(2));
  });

  it("lists saved results with their verdicts", async () => {
    render(<Benchmarks />);
    expect(await screen.findByText("20261128-120000-qwen3.6-35b-a3b")).toBeInTheDocument();
    expect(screen.getAllByText("212.4")).toHaveLength(2); // the chart and the table
    expect(screen.getByText("valid")).toBeInTheDocument();
    expect(screen.getByText("noisy")).toBeInTheDocument();
  });

  it("runs the quick suite against the selected engine and model, thinking off", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    expect((screen.getByLabelText(/^thinking/i) as HTMLSelectElement).value).toBe("off");
    expect((screen.getByLabelText(/^suite/i) as HTMLSelectElement).value).toBe("quick");
    await userEvent.click(screen.getByRole("button", { name: /^run/i }));
    expect(api.benchRun).toHaveBeenCalledWith({
      base_url: "http://127.0.0.1:1235",
      model: "qwen3.6-35b-a3b",
      suite: "quick",
      engine: "lmstudio",
      engine_version: null,
      profile: null,
      thinking: "off",
    });
    expect(api.onJobProgress).toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: /cancel/i })).toBeInTheDocument();
  });

  it("marks results whose settings were not verified or whose answers ended early", async () => {
    vi.mocked(api.resultsList).mockResolvedValue([...f.results, f.unverifiedResult]);
    render(<Benchmarks />);
    const row = (await screen.findByText(f.unverifiedResult.id)).closest("tr")!;
    const mark = within(row).getByText("settings not verified");
    expect(mark).toHaveAttribute("title", "The engine does not run what the profile says: slots: profile 4, engine 1");
    expect(within(row).getByText("ended early")).toBeInTheDocument();
    // The output length each decode rate was measured over rides on the figure's tooltip.
    expect(within(row).getByTitle(/256 of 256 tokens out/)).toBeInTheDocument();
    // Older results carry no marks.
    const plain = screen.getByText("20261128-120000-qwen3.6-35b-a3b").closest("tr")!;
    expect(within(plain).queryByText("settings not verified")).not.toBeInTheDocument();
    expect(within(plain).getByTitle(/up to 256 tokens out/)).toBeInTheDocument();

    // The detail says which settings came from where, and the spread of every rate.
    await userEvent.click(within(row).getByText(f.unverifiedResult.id));
    const settings = await screen.findByRole("table", { name: "Settings and their source" });
    const kv = within(settings).getByText("KV cache").closest("tr")!;
    expect(within(kv).getByText("profile, assumed, not verified")).toBeInTheDocument();
    const slots = within(settings).getByText("Slots").closest("tr")!;
    expect(within(slots).getByText("engine (llamacpp-props)")).toBeInTheDocument();
    expect(screen.getByText(/Settings not verified\./)).toBeInTheDocument();
    const scenarios = screen.getByRole("table", { name: "Scenarios" });
    expect(within(scenarios).getByText("212.4 ± 4.1")).toBeInTheDocument();
    expect(within(scenarios).getByText("410 of 1024")).toBeInTheDocument();
    expect(within(scenarios).getAllByText("ended early").length).toBe(1);
    vi.mocked(api.resultsList).mockResolvedValue(f.results);
  });

  it("opens a result as a report", async () => {
    render(<Benchmarks />);
    await userEvent.click(await screen.findByText("20261128-120000-qwen3.6-35b-a3b"));
    expect(api.resultMarkdown).toHaveBeenCalledWith("20261128-120000-qwen3.6-35b-a3b", null);
    expect(await screen.findByText(/# Anvil benchmark/)).toBeInTheDocument();
  });

  it("shows the wait and writing speed separately in a Quick result", async () => {
    const base = f.results[0];
    const chat = base.scenarios[0];
    const long = { ...chat, id: "prefill-4k", prompt_tokens_target: 4096, ttft_s: { ...chat.ttft_s, median: 1.16 } };
    vi.mocked(api.resultsList).mockResolvedValueOnce([{ ...base, scenarios: [long, chat] }]);
    render(<Benchmarks />);
    await userEvent.click(await screen.findByText(base.id));
    const readout = await screen.findByRole("table", { name: "Quick results" });
    expect(within(readout).getByRole("row", { name: /Short chat 0.08 s 212.4 tok\/s/ })).toBeVisible();
    expect(within(readout).getByRole("row", { name: /4K prompt 1.16 s 212.4 tok\/s/ })).toBeVisible();
    expect(within(readout).getByText(/first token/i)).toBeVisible();
    expect(screen.getByText(/Change one setting/)).toBeVisible();
  });

  it("does not present an incomplete Quick test as a baseline", async () => {
    render(<Benchmarks />);
    await userEvent.click(await screen.findByText(f.results[0].id));
    expect(await screen.findByRole("table", { name: "Scenarios" })).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Quick results" })).not.toBeInTheDocument();
  });

  it("compares two results", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    const boxes = screen.getAllByRole("checkbox");
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    await userEvent.click(screen.getByRole("button", { name: /compare/i }));
    expect(api.resultMarkdown).toHaveBeenCalledWith("20261128-120000-qwen3.6-35b-a3b", "20261127-090000-local-coder");
  });

  it("preselects the default suite and thinking from settings", async () => {
    vi.mocked(api.settingsGet).mockResolvedValueOnce({
      model_dirs: [], extra_endpoints: [], ports: [1235], theme: "system",
      default_suite: "standard", default_thinking: "default", share_results: false,
      community_url: "https://anvil-results.convex.site", install_id: null,
    });
    render(<Benchmarks />);
    await waitFor(() => expect((screen.getByLabelText(/^suite/i) as HTMLSelectElement).value).toBe("standard"));
    expect((screen.getByLabelText(/^thinking/i) as HTMLSelectElement).value).toBe("default");
  });

  it("explains local and online options and allows a failed community submission to retry", async () => {
    vi.mocked(api.resultsList).mockResolvedValue([f.results[0]]);
    vi.mocked(api.resultShare).mockRejectedValueOnce(new Error("offline"));
    render(<Benchmarks />);
    fireEvent.click(await screen.findByText("How can I share results?"));
    expect(screen.getByText(/JSON and Markdown may include/)).toBeVisible();
    expect(screen.getByText(/A short link stores the card online/)).toBeVisible();
    for (const attempt of [1,2]) {
      fireEvent.click(await screen.findByRole("button", {name:"Share"}));
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByText(/server keeps only a hash/);
      fireEvent.click(within(dialog).getByText("View JSON with private ID hidden"));
      expect(dialog.textContent).not.toContain(f.sharePreview.install_id);
      expect(dialog.textContent).toContain('"install_id": "[private]"');
      expect(api.resultShare).toHaveBeenCalledTimes(attempt-1);
      fireEvent.click(within(dialog).getByRole("button", {name:"Share"}));
      expect(await screen.findByText(attempt === 1 ? "Share failed" : "Shared")).toBeVisible();
    }
    expect(api.resultShare).toHaveBeenCalledTimes(2);
    vi.mocked(api.resultsList).mockResolvedValue(f.results);
  });

  it("shares a valid result when sharing is on", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    const share = await screen.findAllByRole("button", { name: /^share/i });
    await userEvent.click(share[0]);
    // The dialog shows exactly what would be sent, and nothing is sent yet.
    const dialog = await screen.findByRole("dialog");
    expect(api.resultShare).not.toHaveBeenCalled();
    expect(await within(dialog).findByText(/server keeps only a hash/)).toBeInTheDocument();
    expect(within(dialog).getAllByText(/RTX 5090/).length).toBeGreaterThan(0);
    // The public name can be changed before sending.
    const name = within(dialog).getByLabelText(/public model name/i);
    await userEvent.clear(name);
    expect(within(dialog).getByRole("button", { name: /^share$/i })).toBeDisabled();
    fireEvent.change(name, {target: {value: "/private/model.gguf"}});
    expect(within(dialog).getByRole("button", { name: /^share$/i })).toBeDisabled();
    await userEvent.clear(name);
    await userEvent.type(name, "my-model");
    await userEvent.click(within(dialog).getByRole("button", { name: /^share$/i }));
    await waitFor(() => expect(api.resultShare).toHaveBeenCalledWith("20261128-120000-qwen3.6-35b-a3b", "my-model"));
    expect(await screen.findByText(/^shared$/i)).toBeInTheDocument();
  });

  it("shows a shared result as Shared and withdraws it", async () => {
    vi.mocked(api.resultsList).mockResolvedValue(f.results.map((r, i) => (i === 0 ? { ...r, shared: { at: "2026-11-28T13:00:00Z", server_id: "k9", model: r.model } } : r)));
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    expect(screen.getByText("Shared")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /withdraw/i }));
    await waitFor(() => expect(api.resultWithdraw).toHaveBeenCalledWith("20261128-120000-qwen3.6-35b-a3b"));
  });

  it("hides sharing when it is off or unavailable", async () => {
    vi.mocked(api.shareInfo).mockResolvedValueOnce({ available: true, enabled: false, community_url: "x" });
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    expect(screen.queryByRole("button", { name: /^share/i })).not.toBeInTheDocument();
  });

  it("draws a decode bar for each result", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    const bars = document.querySelectorAll("[data-testid='decode-bar']");
    expect(bars.length).toBe(2);
  });

  it("runs a thinking pair as one click, with no thinking choice to make", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await waitFor(() => expect(screen.getByRole("option", { name: "Thinking off and on" })).toBeInTheDocument());
    await userEvent.selectOptions(screen.getByLabelText(/^run type/i), "thinking-pair");
    expect(screen.queryByLabelText(/^thinking/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^run$/i }));
    expect(benchApi.runTyped).toHaveBeenCalledWith(expect.objectContaining({ run_type: "thinking-pair", suite: "quick", model: "qwen3.6-35b-a3b", engine: "lmstudio" }));
    expect(api.benchRun).not.toHaveBeenCalled();
  });

  it("runs the multi-agent test with the chosen levels", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await waitFor(() => expect(screen.getByRole("option", { name: "Multi-agent" })).toBeInTheDocument());
    await userEvent.selectOptions(screen.getByLabelText(/^run type/i), "multi-agent");
    const levels = screen.getByLabelText(/^agents/i);
    await userEvent.clear(levels);
    await userEvent.type(levels, "1,4");
    await userEvent.click(screen.getByRole("button", { name: /^run$/i }));
    expect(benchApi.runTyped).toHaveBeenCalledWith(expect.objectContaining({ run_type: "multi-agent", levels: [1, 4], agent_turns: 8, thinking: "off", suite: null }));
  });

  it("shows live progress and GPU readings", async () => {
    let emit: ((e: unknown) => void) | undefined;
    vi.mocked(api.onJobProgress).mockImplementation(async (cb) => {
      emit = cb as (e: unknown) => void;
      return () => {};
    });
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.click(screen.getByRole("button", { name: /^run$/i }));
    await waitFor(() => expect(emit).toBeDefined());
    act(() => {
      emit!({ job: 11, kind: "bench", data: { type: "gpu", sample: f.sweepResult.gpu!.samples[3] } });
      emit!({ job: 11, kind: "bench", data: { type: "quality", done: 2, total: 4, id: "code-01", passed: true, error: null } });
      emit!({ job: 99, kind: "bench", data: { type: "phase", index: 0, total: 1, label: "another job" } });
    });
    expect(await screen.findByText(/2\/4 code-01: pass/)).toBeInTheDocument();
    expect(screen.getByText("VRAM near full")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    expect(screen.queryByText(/another job/)).not.toBeInTheDocument();
  });

  it("warns when the engine forced thinking", async () => {
    vi.mocked(api.resultsList).mockResolvedValueOnce([f.forcedResult, ...f.results]);
    render(<Benchmarks />);
    expect(await screen.findByText("forced")).toBeInTheDocument();
    await userEvent.click(screen.getByText(f.forcedResult.id));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Thinking forced by engine/);
  });

  it("refuses a cross-thinking comparison", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    const boxes = screen.getAllByRole("checkbox");
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    await userEvent.click(screen.getByRole("button", { name: /compare/i }));
    expect(benchApi.resultCompare).toHaveBeenCalledWith("20261128-120000-qwen3.6-35b-a3b", "20261127-090000-local-coder");
    expect(await screen.findByText(/Not compared/)).toBeInTheDocument();
    expect(screen.getByText(/THINKING DIFFERS/)).toBeInTheDocument();
  });

  it("charts a comparable sweep pair", async () => {
    vi.mocked(benchApi.resultCompare).mockResolvedValueOnce(f.comparisonOk);
    vi.mocked(api.resultsList).mockResolvedValueOnce([f.results[0], f.sweepResult]);
    render(<Benchmarks />);
    await screen.findByText(f.sweepResult.id);
    const boxes = screen.getAllByRole("checkbox");
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    await userEvent.click(screen.getByRole("button", { name: /compare/i }));
    expect(await screen.findByText(/different suites/)).toBeInTheDocument();
    expect(screen.getByText("+6%")).toBeInTheDocument();
    const setup = await screen.findByRole("table", { name: "Compared runs" });
    expect(within(setup).getByRole("row", { name: /A .*off.*not recorded/i })).toBeVisible();
    expect(within(setup).getByRole("row", { name: /B .*off.*observed off/i })).toBeVisible();
    expect(screen.getByText(/Change is measured from A to B/)).toBeVisible();
  });

  it("shows the measured capability table and probes the selected engine", async () => {
    render(<Benchmarks />);
    expect(await screen.findByText("enforced")).toBeInTheDocument();
    expect(screen.getByText("not enforced")).toBeInTheDocument();
    expect(screen.getByText("ignored")).toBeInTheDocument();
    expect(screen.getByText(/1\.69x/)).toBeInTheDocument();
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.click(screen.getByRole("button", { name: /probe the selected engine/i }));
    expect(benchApi.capabilityProbe).toHaveBeenCalledWith({ base_url: "http://127.0.0.1:1235", model: "qwen3.6-35b-a3b", api_key: null, engine: "lmstudio", engine_version: null, context_length: 131072, quantization: "Q4_K_M" });
  });

  it("keeps a selected unloaded model out of the capability probe", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    await userEvent.selectOptions(screen.getByLabelText(/^model/i), "inkling-2-mini");
    expect(screen.getByRole("button", { name: "Probe the selected engine" })).toBeDisabled();
    expect(benchApi.capabilityProbe).not.toHaveBeenCalled();
  });

  it("shows accuracy next to speed and the quality detail", async () => {
    vi.mocked(api.resultsList).mockResolvedValueOnce([f.qualityResult, f.agentResult, f.sweepResult]);
    render(<Benchmarks />);
    expect(await screen.findByText("80%")).toBeInTheDocument();
    await userEvent.click(screen.getByText(f.qualityResult.id));
    expect(await screen.findByText(/33 of 41 correct/)).toBeInTheDocument();
    expect(screen.getByText(/Not a substitute for published/)).toBeInTheDocument();
    await userEvent.click(screen.getAllByText(f.agentResult.id)[0]);
    expect(await screen.findByRole("img", { name: "Total tokens per second by agents" })).toBeInTheDocument();
    expect(screen.getByText("93%")).toBeInTheDocument();
    await userEvent.click(screen.getAllByText(f.sweepResult.id)[0]);
    expect(await screen.findByRole("img", { name: /requests in flight/ })).toBeInTheDocument();
    expect(screen.getByText("VRAM near full: spill risk")).toBeInTheDocument();
  });

  it("shows a tool check's verdict per way of sending tools", async () => {
    vi.mocked(api.resultsList).mockResolvedValueOnce([f.toolCheckResult]);
    render(<Benchmarks />);
    expect(await screen.findByText("tools 4/7 · 6/7")).toBeInTheDocument();
    await userEvent.click(screen.getByText(f.toolCheckResult.id));
    expect(await screen.findByText("Works with tools when only the needed ones are sent")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /All 40 tools in full 4 of 7 2,210/ })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /Loadout \(needed tools only\) 6 of 7 640/ })).toBeInTheDocument();
    expect(screen.getByText(/wrote the call as text/)).toBeInTheDocument();
  });

  it("runs a code check and shows what was solved", async () => {
    vi.mocked(api.resultsList).mockResolvedValueOnce([f.codeCheckResult]);
    render(<Benchmarks />);
    expect(await screen.findByText("code 2/3")).toBeInTheDocument();
    await userEvent.click(screen.getByText(f.codeCheckResult.id));
    expect(await screen.findByText("Solved 2 of 3")).toBeInTheDocument();
    expect(screen.getByText(/4\.20 Wh per solved task \(GPU only\)/)).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /Undo and redo.*a failed batch leaves no trace.*not solved 9 of 11/ })).toBeInTheDocument();
    expect(screen.getByLabelText("src/store.js")).toHaveTextContent("the model's version");

    await userEvent.selectOptions(await screen.findByLabelText(/run type/i), "code-check");
    await userEvent.selectOptions(screen.getByLabelText(/times to run each task/i), "3");
    await userEvent.click(screen.getByRole("button", { name: /^run/i }));
    await waitFor(() => expect(benchApi.runTyped).toHaveBeenCalledWith(expect.objectContaining({ run_type: "code-check", passes: 3, agent_turns: null, thinking: "off", suite: null })));
  });

  it("imports and exports llmbench files", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    const file = new File(['{"schema":"llmbench-result/2"}'], "run.json", { type: "application/json" });
    await userEvent.upload(screen.getByLabelText(/import llmbench result/i), file);
    expect(benchApi.resultImportLlmbench).toHaveBeenCalledWith('{"schema":"llmbench-result/2"}');
    expect(await screen.findByText(/Imported llmbench-/)).toBeInTheDocument();
    await userEvent.click(screen.getByText("20261128-120000-qwen3.6-35b-a3b"));
    const detail = await screen.findByRole("article", { name: /result 20261128-120000-qwen3.6-35b-a3b/i });
    await userEvent.click(within(detail).getByRole("button", { name: /^export/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /export as llmbench format/i }));
    await waitFor(() => expect(benchApi.resultExportLlmbench).toHaveBeenCalledWith("20261128-120000-qwen3.6-35b-a3b"));
    await userEvent.click(within(detail).getByRole("button", { name: /^export/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /export as markdown/i }));
    await waitFor(() => expect(api.resultMarkdown).toHaveBeenCalledWith("20261128-120000-qwen3.6-35b-a3b", null));
  });

  it("exports all results, or the selected ones, from the list", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    await userEvent.click(screen.getByRole("button", { name: /^export all/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^as json/i }));
    await waitFor(() => expect(api.exportSave).toHaveBeenCalledWith(expect.stringMatching(/^anvil-results-\d{8}-\d{4}\.json$/), expect.any(Blob)));
    expect(await screen.findByText(/Exported \d+ results as JSON/)).toBeInTheDocument();
  });

  it("opens the latest eligible card by keyboard and keeps excluded power out of the link", async () => {
    window.localStorage.clear();
    const user = userEvent.setup();
    vi.mocked(api.resultsList).mockResolvedValueOnce([{ ...f.results[0], endpoint: "remote" }, f.sweepResult]);
    render(<Benchmarks />);
    const shortcut = await screen.findByRole("button", { name: "Make a card" });
    shortcut.focus();
    await user.keyboard("{Enter}");
    const dialog = within(await screen.findByRole("dialog", { name: "Make a card" }));
    expect(dialog.getByText(/0.208 Wh/)).toBeInTheDocument();
    await user.click(dialog.getByLabelText("Include GPU power"));
    await user.click(dialog.getByRole("button", { name: "Copy link" }));
    await dialog.findByText(/link copied/i);
    const { decodeCard } = await import("../lib/card");
    const result = decodeCard(new URL(await navigator.clipboard.readText()).hash);
    expect(result?.tps).toBe(226);
    expect(result?.power).toBeUndefined();
    await user.keyboard("{Escape}");
    expect(shortcut).toHaveFocus();
    window.localStorage.clear();
  });

  it("never confirms that an edited preview was copied when an earlier link finishes", async () => {
    const user = userEvent.setup();
    const copying = deferred<void>();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockReturnValueOnce(copying.promise);
    try {
      render(<Benchmarks />);
      await user.click(await screen.findByRole("button", { name: "Make a card" }));
      const dialog = within(screen.getByRole("dialog", { name: "Make a card" }));
      await user.click(dialog.getByRole("button", { name: "Copy link" }));
      expect(write).toHaveBeenCalledOnce();
      await user.type(dialog.getByLabelText("Title"), "New title");
      await act(async () => { copying.resolve(); await copying.promise; });
      expect(dialog.queryByText(/link copied/i)).not.toBeInTheDocument();
    } finally {
      write.mockRestore();
    }
  });

  it("makes a card of a result: flips it, names it and copies its link", async () => {
    const user = userEvent.setup();
    render(<Benchmarks />);
    await user.click(await screen.findByRole("button", { name: "Make a card of 20261128-120000-qwen3.6-35b-a3b" }));
    const dialog = await screen.findByRole("dialog", { name: "Make a card" });
    await user.type(within(dialog).getByLabelText(/your name/i), "L");
    const face = within(dialog).getByRole("button", { name: /212 tokens per second.*flip to the setup/i });
    const [front, back] = face.querySelectorAll("canvas");
    expect(front.style.visibility).toBe("visible");
    expect(back.style.visibility).toBe("hidden");
    await user.click(face);
    expect(front.style.visibility).toBe("hidden");
    expect(back.style.visibility).toBe("visible");
    expect(within(dialog).getByRole("button", { name: /L's setup: RTX 5090, 32 GiB VRAM.*flip to the result/i })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Copy link" }));
    expect(await within(dialog).findByText(/link copied/i)).toBeInTheDocument();
    const { decodeCard } = await import("../lib/card");
    expect(decodeCard(new URL(await navigator.clipboard.readText()).hash)).toMatchObject({ tps: 212.4, machine: "RTX 5090", owner: "L" });
    // Making a card is not sharing with the community: nothing is sent.
    expect(api.resultShare).not.toHaveBeenCalled();
  });

  it("puts a card online only when asked, copies its embed code and deletes it", async () => {
    const user = userEvent.setup();
    render(<Benchmarks />);
    await user.click(await screen.findByRole("button", { name: "Make a card of 20261128-120000-qwen3.6-35b-a3b" }));
    const dialog = await screen.findByRole("dialog", { name: "Make a card" });
    const get = await within(dialog).findByRole("button", { name: "Get a short link" });
    expect(api.cardLinkMake).not.toHaveBeenCalled();
    await user.click(get);
    await user.click(await within(dialog).findByRole("button", { name: "Embed code" }));
    expect(await within(dialog).findByText("Embed code copied.")).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toContain('<iframe src="https://anvil-results.convex.site/c/AbCdEfGh23/embed"');
    // Copy link now gives the short one.
    await user.click(within(dialog).getByRole("button", { name: "Copy link" }));
    expect(await navigator.clipboard.readText()).toBe("https://anvil-results.convex.site/c/AbCdEfGh23");
    // A changed card is another card: it has no short link until asked, and the first stays listed.
    await user.type(within(dialog).getByLabelText("Title"), "Other");
    expect(within(dialog).getByRole("button", { name: "Get a short link" })).toBeInTheDocument();
    expect(within(dialog).getByText("Other cards you put online (1)")).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText("Title"));
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(api.cardLinkDelete).toHaveBeenCalledWith("https://anvil-results.convex.site/c/AbCdEfGh23");
    expect(await within(dialog).findByRole("button", { name: "Get a short link" })).toBeInTheDocument();
  });

  it("has no short links in a build that cannot sign", async () => {
    vi.mocked(api.shareInfo).mockResolvedValue({ available: false, enabled: false, community_url: "" });
    render(<Benchmarks />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Make a card of 20261128-120000-qwen3.6-35b-a3b" }));
    const dialog = await screen.findByRole("dialog", { name: "Make a card" });
    await waitFor(() => expect(api.cardLinks).toHaveBeenCalled());
    expect(within(dialog).queryByRole("button", { name: "Get a short link" })).not.toBeInTheDocument();
  });

  it("builds a card of several results, with the maker's title, colour and lines left off", async () => {
    window.localStorage.clear();
    const user = userEvent.setup();
    const second = { ...f.results[0], id: "20261222-150000-basalt", engine: "basalt" as const, scenarios: f.results[0].scenarios.map((s) => ({ ...s, decode_tps: { ...s.decode_tps, median: 367 } })) };
    vi.mocked(api.resultsList).mockResolvedValueOnce([...f.results, second]);
    render(<Benchmarks />);
    await user.click(await screen.findByRole("button", { name: "Make a card of 20261128-120000-qwen3.6-35b-a3b" }));
    const dialog = await screen.findByRole("dialog", { name: "Make a card" });
    await user.click(within(dialog).getByRole("checkbox", { name: /Basalt/ }));
    await user.type(within(dialog).getByLabelText("Title"), "My race");
    await user.click(within(dialog).getByRole("button", { name: "Copper" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Processor" }));
    expect(within(dialog).getByRole("button", { name: /^My race on RTX 5090: Basalt.* 367; .* 212.*flip to the setup/i })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Copy link" }));
    await within(dialog).findByText(/link copied/i);
    const { decodeCard } = await import("../lib/card");
    const card = decodeCard(new URL(await navigator.clipboard.readText()).hash);
    expect(card).toMatchObject({ model: "My race", look: "copper", cpu: null });
    expect(card?.rows).toHaveLength(2);
  });

  it("asks before a code check on a hosted model, and sends its prices and limit", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    await waitFor(() => expect(screen.getByRole("option", { name: "Code check" })).toBeInTheDocument());
    await userEvent.selectOptions(screen.getByLabelText(/^run type/i), "code-check");
    expect(screen.queryByLabelText(/^input price/i)).toBeNull();
    await userEvent.type(screen.getByLabelText(/^hosted endpoint/i), "https://api.example.com");
    await userEvent.type(screen.getByLabelText(/^hosted model id/i), "frontier-1");
    await userEvent.type(screen.getByLabelText(/^api key/i), "sk-test");
    await userEvent.type(screen.getByLabelText(/^input price/i), "5");
    const run = screen.getByRole("button", { name: /^run$/i });
    expect(run).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/^output price/i), "25");
    // An address the run would refuse is said here, before the question about money.
    const address = screen.getByLabelText(/^hosted endpoint/i);
    fireEvent.change(address, { target: { value: "http://api.example.com" } });
    expect(screen.getByText(/needs an https:\/\/ address/)).toBeVisible();
    expect(run).toBeDisabled();
    fireEvent.change(address, { target: { value: "https://api.example.com" } });
    expect(run).toBeEnabled();
    const key = screen.getByLabelText(/^api key/i);
    fireEvent.change(key, { target: { value: "" } });
    expect(screen.getByText(/^No API key/)).toBeVisible();
    fireEvent.change(key, { target: { value: "sk-test" } });
    expect(screen.queryByText(/^No API key/)).toBeNull();
    vi.mocked(benchApi.runTyped).mockClear();
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    await userEvent.click(run);
    expect(benchApi.runTyped).not.toHaveBeenCalled();
    await userEvent.click(run);
    expect(ask).toHaveBeenLastCalledWith(expect.stringContaining("$2.00"));
    ask.mockRestore();
    expect(benchApi.runTyped).toHaveBeenCalledWith(expect.objectContaining({
      run_type: "code-check", base_url: "https://api.example.com", model: "frontier-1", engine: "openai", api_key: "sk-test",
      spend: { price: { input_per_m: 5, cached_per_m: null, output_per_m: 25 }, limit_usd: 2 },
    }));
  });

  it("runs the quality check against a hosted model with its key", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    await waitFor(() => expect(screen.getByRole("option", { name: "Quality check" })).toBeInTheDocument());
    await userEvent.selectOptions(screen.getByLabelText(/^run type/i), "quality");
    await userEvent.type(screen.getByLabelText(/^hosted endpoint/i), "https://api.example.com/v1/");
    await userEvent.type(screen.getByLabelText(/^hosted model id/i), "frontier-1");
    await userEvent.type(screen.getByLabelText(/^api key/i), "sk-test");
    expect(screen.getByRole("button", { name: "Probe the selected engine" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: /^run$/i }));
    expect(benchApi.runTyped).toHaveBeenCalledWith(expect.objectContaining({ run_type: "quality", base_url: "https://api.example.com", model: "frontier-1", engine: "openai", api_key: "sk-test" }));
  });
});

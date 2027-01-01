import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockBenchApi, mockEngineOpsApi, mockAppuxApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), benchApi: mockBenchApi(), engineOpsApi: mockEngineOpsApi(), appuxApi: mockAppuxApi() };
});

import { api, appuxApi, engineOpsApi, type EngineStatus, type Suite } from "../lib/api";
import * as f from "../test/fixtures";
import Benchmarks from "./Benchmarks";
import { STARTING_POLL_MS } from "../lib/engineStatus";

const quick: Suite = {
  id: "quick",
  name: "Quick",
  description: "About a minute",
  scenarios: [
    { id: "chat", description: "Short prompt, 256 tokens out", prompt_tokens: 64, max_tokens: 256, concurrency: 1, repeats: 3 },
    { id: "prefill-4k", description: "4K-token prompt, 128 tokens out", prompt_tokens: 4096, max_tokens: 128, concurrency: 1, repeats: 2 },
  ],
};

const idleLms: EngineStatus = { kind: "lmstudio", base_url: "http://127.0.0.1:1234", running: true, version: null, note: null, models: [] };
const loadedLms: EngineStatus = {
  ...idleLms,
  models: [{ id: "gemma-3-4b", loaded: true, context_length: 8192, quantization: "Q4_K_M", embedding: false }],
};

describe("Benchmarks: suite context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.suites).mockResolvedValue([quick]);
  });

  it("shows prompt, output and context per test, and what the suite needs", async () => {
    render(<Benchmarks />);
    const table = await screen.findByRole("table", { name: /quick suite scenarios/i });
    const row = within(table).getByText("prefill-4k").closest("tr")!;
    expect(row).toHaveTextContent("4K");
    expect(row).toHaveTextContent("128");
    expect(row).toHaveTextContent("4646");
    expect(screen.getByLabelText("Context this suite needs")).toHaveTextContent("Needs at least 4646 of context");
    expect(screen.getByRole("option", { name: "quick (needs 4646 context)" })).toBeInTheDocument();
  });

  it("warns before a run when the loaded context is too small", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([{ ...loadedLms, models: [{ ...loadedLms.models[0], context_length: 4096 }] }]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Benchmarks />);
    expect(await screen.findByText(/loaded with 4K of context; this suite needs 4646/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^run$/i }));
    expect(confirm).toHaveBeenCalled();
    expect(api.benchRun).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});

describe("Benchmarks: the model selected first", () => {
  it("is the one started last when a server holds several", async () => {
    vi.clearAllMocks();
    vi.mocked(api.suites).mockResolvedValue([quick]);
    const base_url = "http://127.0.0.1:9931";
    const model = (id: string) => ({ id, loaded: true, context_length: 32768, quantization: null, embedding: false });
    const run = (id: string, started_at: string) => ({ ...f.engineRuns[0], key: id, base_url, pid: null, started_at, loaded_models: [id] });
    vi.mocked(api.enginesDetect).mockResolvedValue([{ kind: "llamacpp", base_url, running: true, version: null, note: null, models: [model("older-9b"), model("newer-27b")] }]);
    vi.mocked(api.engineRuns).mockResolvedValueOnce([run("newer-27b", "2026-12-28T11:00:00Z"), run("older-9b", "2026-12-28T10:00:00Z")]);
    render(<Benchmarks />);
    const select = await screen.findByLabelText("Model");
    await waitFor(() => expect(select).toHaveValue("newer-27b"));
    await userEvent.selectOptions(select, "older-9b");
    expect(select).toHaveValue("older-9b");
  });
});

describe("Benchmarks: start a model", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.suites).mockResolvedValue([quick]);
  });
  afterEach(() => vi.useRealTimers());

  it("offers to load a model when nothing is ready, shows the command, waits and selects it", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([idleLms]);
    vi.mocked(engineOpsApi.localModels).mockResolvedValue(f.lmsLocalModels);
    let resolveLoad: (v: Awaited<ReturnType<typeof engineOpsApi.load>>) => void = () => {};
    vi.mocked(engineOpsApi.load).mockImplementation(() => new Promise((r) => { resolveLoad = r; }));

    render(<Benchmarks />);
    const card = await screen.findByRole("generic", { name: "Start a model" });
    expect(within(card).getByText(/No running engine has a chat model yet/)).toBeInTheDocument();
    await waitFor(() => expect(within(card).getByText("lms load qwen3.6-35b-a3b -y -c 8192")).toBeInTheDocument());
    expect(appuxApi.loadPreview).toHaveBeenCalledWith("lmstudio", "qwen3.6-35b-a3b", 8192);

    await userEvent.click(within(card).getByRole("button", { name: /load in lm studio/i }));
    expect(engineOpsApi.load).toHaveBeenCalledWith("lmstudio", "qwen3.6-35b-a3b", 8192);
    expect(await within(card).findByRole("progressbar", { name: /loading qwen3.6 35b a3b/i })).toBeInTheDocument();

    // The load returns, the next poll sees the model loaded, and the page selects it.
    vi.mocked(api.enginesDetect).mockResolvedValue([{ ...idleLms, models: [{ id: "qwen3.6-35b-a3b", loaded: true, context_length: 8192, quantization: null, embedding: false }] }]);
    // Fake time from here: the next poll comes at once instead of after a real 1.5 s.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    resolveLoad({ engine: "lmstudio", model: "qwen3.6-35b-a3b", base_url: "http://127.0.0.1:1234", message: "loaded", command: "lms load" });
    await act(() => vi.advanceTimersByTimeAsync(STARTING_POLL_MS * 2));
    expect(await screen.findByText(/qwen3.6-35b-a3b is ready in LM Studio and selected below/)).toBeInTheDocument();
    expect(screen.queryByRole("generic", { name: "Start a model" })).not.toBeInTheDocument();
    expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b");
  });

  it("shows the error when the load fails, and offers the way to Engines", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([]);
    vi.mocked(engineOpsApi.localModels).mockResolvedValue(f.lmsLocalModels);
    vi.mocked(engineOpsApi.load).mockRejectedValue("lms load failed: not enough memory");
    render(<Benchmarks />);
    const card = await screen.findByRole("generic", { name: "Start a model" });
    expect(within(card).getByRole("button", { name: /go to engines/i })).toBeInTheDocument();
    await waitFor(() => expect(within(card).getByRole("button", { name: /load in lm studio/i })).toBeEnabled());
    await userEvent.click(within(card).getByRole("button", { name: /load in lm studio/i }));
    expect(await within(card).findByText(/not enough memory/)).toBeInTheDocument();
  });

  it("says plainly that nothing was started when the model was already served", async () => {
    const served: EngineStatus = { ...idleLms, models: [{ id: "qwen3.6-35b-a3b", loaded: true, context_length: 8192, quantization: null, embedding: false }] };
    vi.mocked(api.enginesDetect).mockResolvedValue([served]);
    vi.mocked(engineOpsApi.localModels).mockResolvedValue(f.lmsLocalModels);
    const note = "qwen3.6-35b-a3b is already loaded in LM Studio on :1234; nothing new was loaded.";
    vi.mocked(engineOpsApi.load).mockResolvedValue({ engine: "lmstudio", model: "qwen3.6-35b-a3b", base_url: "http://127.0.0.1:1234", message: note, command: "", reused: true, note, key: null });
    render(<Benchmarks />);
    await userEvent.click(await screen.findByRole("button", { name: /load a model/i }));
    const card = screen.getByRole("generic", { name: "Start a model" });
    await waitFor(() => expect(within(card).getByRole("button", { name: /load in lm studio/i })).toBeEnabled());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await userEvent.click(within(card).getByRole("button", { name: /load in lm studio/i }));
    await act(() => vi.advanceTimersByTimeAsync(STARTING_POLL_MS * 2));
    const ready = await screen.findByText(/qwen3.6-35b-a3b is ready in LM Studio and selected below/);
    expect(ready).toHaveTextContent("nothing new was loaded");
  });

  it("offers another port when the start guard refuses the load, shows that command, then loads there", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([]);
    vi.mocked(engineOpsApi.localModels).mockResolvedValue(f.lmsLocalModels);
    vi.mocked(engineOpsApi.load).mockRejectedValueOnce("Port 1234 is used by Open WebUI, which is not LM Studio.");
    vi.mocked(api.enginePreflight).mockResolvedValueOnce({ action: "refuse", reason: "Port 1234 is in use.", suggested_port: 1235, can_replace: false, examined_port: 1234, default_port: 1234, key: "lmstudio-quick", message: null });
    vi.mocked(engineOpsApi.load).mockImplementationOnce(() => new Promise(() => {}));
    render(<Benchmarks />);
    const card = await screen.findByRole("generic", { name: "Start a model" });
    await waitFor(() => expect(within(card).getByRole("button", { name: /load in lm studio/i })).toBeEnabled());
    await userEvent.click(within(card).getByRole("button", { name: /load in lm studio/i }));
    // The start's own words, and the way out the guard offers.
    expect(await within(card).findByText("Port 1234 is used by Open WebUI, which is not LM Studio.")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Replace" })).not.toBeInTheDocument();
    await userEvent.click(within(card).getByRole("button", { name: "Use port 1235" }));
    // That port's command is shown first; Load runs it.
    await waitFor(() => expect(appuxApi.loadPreview).toHaveBeenLastCalledWith("lmstudio", "qwen3.6-35b-a3b", 8192, { port: 1235 }));
    await userEvent.click(await within(card).findByRole("button", { name: /load in lm studio/i }));
    expect(engineOpsApi.load).toHaveBeenLastCalledWith("lmstudio", "qwen3.6-35b-a3b", 8192, { port: 1235 });
    expect(await within(card).findByRole("progressbar", { name: /loading qwen3.6 35b a3b/i })).toBeInTheDocument();
  });

  it("says before a llama.cpp start that the guard refuses it, and previews the free port", async () => {
    const gguf = "D:/m/gemma-3-4b-Q4_K_M.gguf";
    vi.mocked(api.enginesDetect).mockResolvedValue([]);
    vi.mocked(api.enginesInstalled).mockResolvedValueOnce([{ ...f.installed[1], installation: { kind: "llamacpp", installed: true, path: "C:/Anvil/engines/llamacpp/llama-server.exe" } }]);
    vi.mocked(engineOpsApi.localModels).mockResolvedValue([{ id: gguf, name: "gemma-3-4b-Q4_K_M.gguf", size_bytes: 3_000_000_000, loaded: false, loaded_as: null, quantization: null, context_length: null, file_name: "gemma-3-4b-Q4_K_M.gguf", embedding: false }]);
    const reason = "llama.cpp already runs other.gguf on :9931 (a quick launch by Anvil). Replace it, stop it first, or use port 9932 for a second server.";
    vi.mocked(appuxApi.loadPreview).mockRejectedValueOnce(reason);
    vi.mocked(api.enginePreflight).mockResolvedValueOnce({ action: "refuse", reason, suggested_port: 9932, can_replace: true, examined_port: 9931, default_port: 9931, key: "llamacpp-quick", message: null });
    vi.mocked(engineOpsApi.load).mockImplementationOnce(() => new Promise(() => {}));
    render(<Benchmarks />);
    const card = await screen.findByRole("generic", { name: "Start a model" });
    expect(await within(card).findByText(reason)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Replace" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: /load in llama.cpp/i })).toBeDisabled();
    await userEvent.click(within(card).getByRole("button", { name: "Use port 9932" }));
    expect(await within(card).findByText(/--port 9932/)).toBeInTheDocument();
    await userEvent.click(within(card).getByRole("button", { name: /load in llama.cpp/i }));
    expect(engineOpsApi.load).toHaveBeenLastCalledWith("llamacpp", gguf, 8192, { port: 9932, ownServer: true });
  });

  it("can be opened on demand when a model is already ready", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
    render(<Benchmarks />);
    await userEvent.click(await screen.findByRole("button", { name: /load a model/i }));
    expect(screen.getByRole("generic", { name: "Start a model" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /close start a model/i }));
    expect(screen.queryByRole("generic", { name: "Start a model" })).not.toBeInTheDocument();
  });

  it("puts Start a model above the close-programs checklist and says why Run is off", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([idleLms]);
    vi.mocked(engineOpsApi.localModels).mockResolvedValue(f.lmsLocalModels);
    const { container } = render(<Benchmarks />);
    const start = await screen.findByRole("generic", { name: "Start a model" });
    const later = container.querySelector("details.preflight-later");
    expect(later).not.toBeNull();
    expect(start.compareDocumentPosition(later!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: /^run$/i })).toHaveAccessibleDescription(/load a model first|choose a model first/i);
  });
});

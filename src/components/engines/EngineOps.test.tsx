// Engine presence, API keys and model operations: the Models drawer, the key dialog, Run, the
// status bar summary and the Engines cards.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockEngineOpsApi, mockEngineMoreApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), engineOpsApi: mockEngineOpsApi(), engineMoreApi: mockEngineMoreApi() };
});

import { publishDetected } from "../../lib/engineStatus";
import { deferred } from "../../test/deferred";
import { ExperienceProvider } from "../../lib/experience";
import { NavContext, parseModelIntent } from "../../lib/nav";
import { api, engineOpsApi, type RunPlan, type ModelActionOutcome } from "../../lib/api";
import * as f from "../../test/fixtures";
import EngineModels from "./EngineModels";
import EngineKeyDialog from "./EngineKeyDialog";
import RunModelButton from "./RunModelButton";
import StatusBar from "../StatusBar";
import Engines from "../../pages/Engines";
import { ToastProvider } from "../ui";

describe("Models drawer", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists LM Studio's downloaded models and loads one", async () => {
    render(<EngineModels kind="lmstudio" onClose={() => {}} />);
    const row = await screen.findByRole("listitem", { name: "Gemma 3 4B" });
    expect(within(row).getByText("On disk")).toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: /^load/i }));
    expect(engineOpsApi.load).toHaveBeenCalledWith("lmstudio", "gemma-3-4b", null);
    expect(await screen.findByText(/gemma-3-4b is loaded \(ran: lms load gemma-3-4b -y\)/)).toBeInTheDocument();
  });

  it("shows the pull command before pulling, then pulls", async () => {
    render(<EngineModels kind="ollama" onClose={() => {}} />);
    await screen.findByRole("listitem", { name: "qwen3:4b" });
    await userEvent.type(screen.getByLabelText(/pull a model/i), "llama3.2:3b");
    await userEvent.click(screen.getByRole("button", { name: /review pull/i }));
    expect(await screen.findByText(/api\/pull \{"model":"llama3.2:3b"\}/)).toBeInTheDocument();
    expect(engineOpsApi.pull).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /pull llama3.2:3b/i }));
    expect(engineOpsApi.pull).toHaveBeenCalledWith("ollama", "llama3.2:3b");
    expect(await screen.findByRole("progressbar", { name: /pulling llama3.2:3b/i })).toBeInTheDocument();
  });

  it("unloads a loaded Ollama model", async () => {
    render(<EngineModels kind="ollama" onClose={() => {}} />);
    const row = await screen.findByRole("listitem", { name: "qwen3:4b" });
    expect(within(row).getByText("Loaded")).toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: /unload/i }));
    expect(engineOpsApi.unload).toHaveBeenCalledWith("ollama", "qwen3:4b");
  });
});

describe("API key dialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("stores the key through the backend and never shows it", async () => {
    render(<EngineKeyDialog kind="lmstudio" baseUrl="http://127.0.0.1:1234" onClose={() => {}} />);
    expect(screen.getByText(/no key set for this address/i)).toBeInTheDocument();
    const input = screen.getByLabelText(/^api key$/i);
    expect(input).toHaveAttribute("type", "password");
    await userEvent.type(input, "sk-lm-secret-abcdef");
    await userEvent.click(screen.getByRole("button", { name: /save key/i }));
    expect(engineOpsApi.keySet).toHaveBeenCalledWith("http://127.0.0.1:1234", "sk-lm-secret-abcdef");
    expect(await screen.findByText(/saved for http:\/\/127\.0\.0\.1:1234 \(in your os credential store\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/sk-lm-secret/)).not.toBeInTheDocument();
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("clears a stored key", async () => {
    vi.mocked(engineOpsApi.keys).mockResolvedValue([{ endpoint: "http://127.0.0.1:8000", backend: "keychain", hint: "...9f2a" }]);
    render(<EngineKeyDialog kind="vllm" onClose={() => {}} />);
    expect(await screen.findByText(/key set for this address \(\.\.\.9f2a\)/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /clear key/i }));
    expect(engineOpsApi.keyClear).toHaveBeenCalledWith("http://127.0.0.1:8000");
  });
});

describe("Run this model", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps only the latest plan, explains both waits, then focuses Chat for the loaded model", async () => {
    const old = deferred<RunPlan>();
    const latest = deferred<RunPlan>();
    const load = deferred<ModelActionOutcome>();
    const nav = vi.fn();
    vi.mocked(engineOpsApi.runPlan).mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    vi.mocked(engineOpsApi.run).mockReturnValueOnce(load.promise);
    render(<NavContext.Provider value={nav}><RunModelButton target={{ path: "m.gguf", name: null, file_name: null }} label="m" /></NavContext.Provider>);
    const run = screen.getByRole("button", { name: "Run m" });
    await userEvent.click(run);
    expect(screen.getByRole("status")).toHaveTextContent(/checking installed engines/i);
    await userEvent.keyboard("{Escape}");
    expect(run).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const post = "POST /api/v1/models/load";
    await act(async () => latest.resolve({ ...f.runPlan, steps: [post] }));
    await act(async () => old.resolve({ ...f.runPlan, engine: "ollama" }));
    const details = screen.getByText(post).closest("details");
    expect(details).not.toHaveAttribute("open");
    await userEvent.tab();
    expect(screen.getByText(/technical details of the request/i)).toHaveFocus();
    await userEvent.click(screen.getByText(/technical details of the request/i));
    expect(details).toHaveAttribute("open");
    expect(engineOpsApi.run).not.toHaveBeenCalled();
    const confirm = screen.getByRole("button", { name: "Run with LM Studio" });
    await userEvent.click(confirm);
    expect(screen.getByRole("status")).toHaveTextContent(/loading the model into memory/i);
    expect(screen.queryByRole("button", { name: "Chat with it" })).toBeNull();
    await userEvent.click(confirm);
    expect(engineOpsApi.run).toHaveBeenCalledTimes(1);
    const base_url = "http://127.0.0.1:1235";
    await act(async () => load.resolve({ engine: "lmstudio", model: "m", base_url, message: "Loaded", command: post, key: null, reused: false, note: null }));
    expect(screen.getByRole("button", { name: "Chat with it" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(nav).toHaveBeenCalledWith("chat", expect.any(String));
    expect(parseModelIntent(nav.mock.lastCall?.[1])).toEqual({ model: "m", engine_url: base_url });
  });

  it("opens request details for experts and retries a failed check without starting anything", async () => {
    vi.mocked(api.settingsGet).mockResolvedValueOnce({ ...f.settings, experience: "expert" });
    vi.mocked(engineOpsApi.runPlan).mockRejectedValueOnce("Check failed").mockResolvedValueOnce({ ...f.runPlan, steps: ["POST /api/v1/models/load"] });
    render(<ExperienceProvider><RunModelButton target={{ path: "m.gguf", name: null, file_name: null }} label="m" /></ExperienceProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Run m" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check failed");
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect((await screen.findByText(/POST/)).closest("details")).toHaveAttribute("open");
    expect(engineOpsApi.run).not.toHaveBeenCalled();
  });

  it("offers Chat directly when the guard finds an existing server", async () => {
    vi.mocked(engineOpsApi.runPlan).mockResolvedValueOnce({ ...f.runPlan, steps: [], decision: { action: "reuse", base_url: "http://127.0.0.1:1235", owner: null, note: "Already serving." } });
    render(<RunModelButton target={{ path: "m.gguf", name: null, file_name: null }} label="m" />);
    await userEvent.click(screen.getByRole("button", { name: "Run m" }));
    expect(await screen.findByRole("button", { name: "Chat with it" })).toHaveFocus();
    expect(engineOpsApi.run).not.toHaveBeenCalled();
  });

  it("preselects an already loaded LM Studio model only at a matching detected address", async () => {
    const nav = vi.fn();
    publishDetected(f.engines);
    vi.mocked(engineOpsApi.runPlan)
      .mockResolvedValueOnce({ ...f.runPlan, steps: [] })
      .mockResolvedValueOnce({ ...f.runPlan, steps: [], model: "another-id" });
    render(<NavContext.Provider value={nav}><RunModelButton target={{ path: "m.gguf", name: null, file_name: null }} label="m" /></NavContext.Provider>);
    const run = screen.getByRole("button", { name: "Run m" });
    await userEvent.click(run);
    await userEvent.click(await screen.findByRole("button", { name: "Chat with it" }));
    expect(parseModelIntent(nav.mock.lastCall?.[1])).toEqual({ model: f.runPlan.model, engine_url: f.engines[0].base_url });
    await userEvent.click(run);
    expect(await screen.findByRole("button", { name: "Open Chat" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Chat with it" })).toBeNull();
    expect(engineOpsApi.run).not.toHaveBeenCalled();
  });

  it("shows the chosen engine and its command, and runs on confirmation", async () => {
    render(<RunModelButton target={{ path: "D:/m/q.gguf", file_name: "q.gguf", name: null }} label="q.gguf" />);
    await userEvent.click(screen.getByRole("button", { name: "Run q.gguf" }));
    expect(engineOpsApi.runPlan).toHaveBeenCalledWith({ path: "D:/m/q.gguf", file_name: "q.gguf", name: null });
    expect(await screen.findByText("lms load qwen3.6-35b-a3b -y")).toBeInTheDocument();
    expect(engineOpsApi.run).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /run with lm studio/i }));
    expect(await screen.findByText(/is loaded in LM Studio/)).toBeInTheDocument();
  });

  it("shows the start guard's decision and port, and plans again on another port after a refusal", async () => {
    const target = { path: "D:/m/q.gguf", file_name: "q.gguf", name: null };
    const line = (port: number) => `llama-server -m D:/m/q.gguf -c 8192 -np 1 -ngl all --host 127.0.0.1 --port ${port}`;
    vi.mocked(engineOpsApi.runPlan)
      .mockResolvedValueOnce({ engine: "llamacpp", model: "D:/m/q.gguf", steps: [line(9931)], reason: "llama.cpp serves any GGUF file", port: null, decision: { action: "refuse", reason: "Port 9931 is used by a quick launch of llama.cpp with other.gguf.", suggested_port: 9932, can_replace: true } })
      .mockResolvedValueOnce({ engine: "llamacpp", model: "D:/m/q.gguf", steps: [line(9932)], reason: "llama.cpp serves any GGUF file", port: 9932, decision: { action: "start", port: 9932, note: null } });
    vi.mocked(engineOpsApi.run).mockResolvedValueOnce({ engine: "llamacpp", model: "D:/m/q.gguf", base_url: "http://127.0.0.1:9932", message: "llama.cpp is starting with q.gguf on :9932", command: line(9932), reused: false, note: null, key: "llamacpp-quick-9932" });
    render(<RunModelButton target={target} label="q.gguf" />);
    await userEvent.click(screen.getByRole("button", { name: "Run q.gguf" }));
    // Refused: the reason and the ways forward, and nothing to run on the taken port.
    expect(await screen.findByText(/Port 9931 is used by a quick launch/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Replace" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /run with llama.cpp/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Use port 9932" }));
    expect(engineOpsApi.runPlan).toHaveBeenLastCalledWith({ ...target, port: 9932 });
    // The new plan: where it starts and the exact command, before anything runs.
    expect(await screen.findByText("Will start on :9932.")).toBeInTheDocument();
    expect(screen.getByText(line(9932))).toBeInTheDocument();
    expect(engineOpsApi.run).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /run with llama.cpp/i }));
    expect(engineOpsApi.run).toHaveBeenCalledWith({ ...target, port: 9932 });
    // The mock engine snapshot has no such run. A failed readiness check must not offer Chat.
    expect(await screen.findByRole("alert")).toHaveTextContent(/llama.cpp is not running.*9932/);
    expect(screen.queryByRole("button", { name: "Chat with it" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
  });

  it("says nothing was started when Run finds the model already served", async () => {
    vi.mocked(engineOpsApi.run).mockResolvedValueOnce({ engine: "lmstudio", model: "qwen3.6-35b-a3b", base_url: "http://127.0.0.1:1234", message: "qwen3.6-35b-a3b is already loaded in LM Studio", command: "", reused: true, note: null, key: null });
    render(<RunModelButton target={{ path: null, file_name: null, name: "qwen3.6-35b-a3b" }} label="qwen3.6-35b-a3b" />);
    await userEvent.click(screen.getByRole("button", { name: "Run qwen3.6-35b-a3b" }));
    await userEvent.click(await screen.findByRole("button", { name: /run with lm studio/i }));
    expect(await screen.findByText(/Nothing was started\. qwen3.6-35b-a3b is already loaded in LM Studio\./)).toBeInTheDocument();
  });

  it("explains when no engine can run it", async () => {
    vi.mocked(engineOpsApi.runPlan).mockResolvedValueOnce(null);
    render(<RunModelButton target={{ path: "D:/m/q.gguf", file_name: null, name: null }} label="q.gguf" />);
    await userEvent.click(screen.getByRole("button", { name: "Run q.gguf" }));
    expect(await screen.findByText(/no installed engine can run this model/i)).toBeInTheDocument();
  });
});

describe("Presence in the status bar and on engine cards", () => {
  beforeEach(() => vi.clearAllMocks());

  it("says what is loaded instead of 'running'", () => {
    render(<ToastProvider><StatusBar engines={f.engines} presence={f.presence} hardware={null} jobs={[]} version="0.3.0" preview={false} onOpenEngines={() => {}} /></ToastProvider>);
    expect(screen.getByText("llama.cpp: local-coder · 1 idle server")).toBeInTheDocument();
  });

  it("marks LM Studio as server on with no model, not running a model", async () => {
    render(<Engines />);
    const card = await screen.findByRole("article", { name: "LM Studio" });
    expect(await within(card).findByText("Server on, no model")).toBeInTheDocument();
    expect(within(card).getByText(/window is closed/)).toBeInTheDocument();
    expect(within(card).queryByText(/^running$/i)).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: /show lm studio models/i })).toBeInTheDocument();
    expect(api.engineCatalog).toHaveBeenCalled();
  });
});

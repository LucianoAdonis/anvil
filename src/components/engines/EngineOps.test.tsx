// Engine presence, API keys and model operations: the Models drawer, the key dialog, Run, the
// status bar summary and the Engines cards.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockEngineOpsApi, mockEngineMoreApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), engineOpsApi: mockEngineOpsApi(), engineMoreApi: mockEngineMoreApi() };
});

import { api, engineOpsApi } from "../../lib/api";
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

  it("shows the chosen engine and its command, and runs on confirmation", async () => {
    render(<RunModelButton target={{ path: "D:/m/q.gguf", file_name: "q.gguf", name: null }} label="q.gguf" />);
    await userEvent.click(screen.getByRole("button", { name: "Run q.gguf" }));
    expect(engineOpsApi.runPlan).toHaveBeenCalledWith({ path: "D:/m/q.gguf", file_name: "q.gguf", name: null });
    expect(await screen.findByText("lms load qwen3.6-35b-a3b -y")).toBeInTheDocument();
    expect(engineOpsApi.run).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /run with lm studio/i }));
    expect(await screen.findByText(/is loaded in LM Studio/)).toBeInTheDocument();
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

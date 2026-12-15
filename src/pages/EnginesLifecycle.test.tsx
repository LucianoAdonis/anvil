// Engine lifecycle on the Engines page (critique A1, A3, D1, F1): a running engine's card offers
// Restart, Stop and Logs instead of Launch; the Launch dialog says what Start will do before it
// runs (start on port N, already serving, load, refused with "Use port N" and "Replace"); a start
// that reused a running server says nothing was started; one picker entry per model; LM Studio's
// own models in a list; one install at a time; what runs comes first.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockEngineOpsApi, mockEngineMoreApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), engineOpsApi: mockEngineOpsApi(), engineMoreApi: mockEngineMoreApi() };
});

import { api, engineOpsApi, type CatalogEntry, type EngineKind, type EngineRun, type EngineStatus, type JobDoneEvent, type JobProgressEvent, type LibraryFile, type StartPreflight } from "../lib/api";
import * as f from "../test/fixtures";
import Engines from "./Engines";

const card = async (name: string) => (await screen.findByRole("article", { name })) as HTMLElement;
const showCatalog = async () => userEvent.click(await screen.findByRole("button", { name: /show \d+ engines to install/i }));

function installedToo(kinds: EngineKind[]): CatalogEntry[] {
  return f.catalog.map((c) => (kinds.includes(c.info.kind) ? { ...c, installation: { ...c.installation, installed: true, path: `C:/engines/${c.info.kind}` } } : c));
}

const GEMMA = "C:/Users/me/Anvil/models/unsloth/gemma-3-4b-GGUF/gemma-3-4b-Q4_K_M.gguf";

const myRun: EngineRun = {
  key: "llamacpp-quick", engine: "llamacpp", base_url: "http://127.0.0.1:9931", state: "running", pid: 5150, exit_code: null,
  started_at: "2026-12-06T09:00:00Z", command: ["llama-server", "-m", GEMMA], last_lines: [], loaded_models: [GEMMA], version: "b11600",
  can_restart: true, note: null, context: 8192, slots: 1,
};
const myServer: EngineStatus = {
  kind: "llamacpp", base_url: "http://127.0.0.1:9931", running: true, version: "b11600", note: null,
  models: [{ id: GEMMA, loaded: true, context_length: 8192, quantization: null, embedding: false }],
};

function refuse(extra: Partial<Extract<StartPreflight, { action: "refuse" }>> = {}): StartPreflight {
  return {
    action: "refuse", reason: "Port 8080 is used by llama-swap (started outside Anvil). Pick another port, or stop it first.",
    suggested_port: 8081, can_replace: false, examined_port: 8080, default_port: 8080, key: "strata-quick", message: null, ...extra,
  };
}

describe("Engines: lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.engineCatalog).mockResolvedValue(f.catalog);
    vi.mocked(api.enginesDetect).mockResolvedValue([]);
    vi.mocked(api.engineRuns).mockResolvedValue([]);
    vi.mocked(api.enginesStarted).mockResolvedValue([]);
    vi.mocked(api.libraryScan).mockResolvedValue(f.library);
    vi.mocked(api.enginePreflight).mockImplementation(async (req) => {
      const def = f.defaultStartPort[req.engine] ?? 8080;
      const port = req.port ?? def;
      return { action: "start", port, note: null, examined_port: port, default_port: def, key: `${req.engine}-quick`, message: null };
    });
    vi.mocked(api.engineLaunch).mockImplementation(async (req) => ({ profile: `${req.engine}-quick`, engine: req.engine, base_url: `http://127.0.0.1:${req.port ?? 8080}`, pid: 4242, command: [req.engine] }));
  });

  it("puts what runs first and keeps the install catalog collapsed", async () => {
    render(<Engines />);
    await card("LM Studio");
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings.indexOf("Running now")).toBeLessThan(headings.indexOf("On this PC"));
    expect(headings.indexOf("On this PC")).toBeLessThan(headings.indexOf("Install an engine"));
    expect(screen.getByText("Nothing is running")).toBeInTheDocument();
    // Not installed: in the collapsed catalog until asked for.
    expect(screen.queryByRole("article", { name: "Ollama" })).not.toBeInTheDocument();
    await showCatalog();
    expect(await card("Ollama")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /hide the engines to install/i })).toHaveAttribute("aria-expanded", "true");
  });

  it("shows a running engine's port and model on its card, with Restart, Stop and Logs instead of Launch", async () => {
    vi.mocked(api.engineCatalog).mockResolvedValue(installedToo(["llamacpp"]));
    vi.mocked(api.enginesDetect).mockResolvedValue([myServer]);
    vi.mocked(api.engineRuns).mockResolvedValue([myRun]);
    vi.mocked(api.engineStop).mockResolvedValue({ stopped: true, message: "Stopped llama.cpp on :9931. Nothing answers on :9931 now." });
    render(<Engines />);
    const c = await card("llama.cpp");
    expect(await within(c).findByText("Running on :9931, gemma-3-4b-Q4_K_M")).toBeInTheDocument();
    expect(within(c).queryByRole("button", { name: /launch llama\.cpp/i })).not.toBeInTheDocument();
    expect(within(c).getByRole("button", { name: /^restart/i })).toBeInTheDocument();
    expect(within(c).getByRole("button", { name: /^logs/i })).toBeInTheDocument();

    // The running table has the same run first, with its context, slots and PID.
    const row = within(screen.getByRole("table", { name: "Running engines" })).getByRole("row", { name: "llama.cpp on :9931" });
    expect(row).toHaveTextContent("5150");
    expect(row).toHaveTextContent("8,192");

    await userEvent.click(within(c).getByRole("button", { name: /^logs/i }));
    expect(api.engineLogs).toHaveBeenCalledWith("llamacpp-quick");
    expect(await screen.findByRole("dialog", { name: "llama.cpp console" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /close/i }));

    await userEvent.click(within(c).getByRole("button", { name: /^restart/i }));
    expect(api.engineRestart).toHaveBeenCalledWith("llamacpp-quick");

    await userEvent.click(within(c).getByRole("button", { name: /^stop/i }));
    expect(api.engineStop).toHaveBeenCalledWith("llamacpp-quick");
    expect(await screen.findByText("Stopped llama.cpp on :9931. Nothing answers on :9931 now.")).toBeInTheDocument();
  });

  it("shows a preflight refusal with Use port N, which starts on that port", async () => {
    vi.mocked(api.enginePreflight).mockResolvedValue(refuse());
    render(<Engines />);
    await userEvent.click(within(await card("Strata")).getByRole("button", { name: /launch strata/i }));
    const dialog = await screen.findByRole("dialog", { name: /launch strata/i });
    expect(await within(dialog).findByText(/Port 8080 is used by llama-swap/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /^start/i })).toBeDisabled();
    expect(within(dialog).queryByRole("button", { name: /^replace/i })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Use port 8081" }));
    expect(api.engineLaunch).toHaveBeenCalledTimes(1);
    expect(api.engineLaunch).toHaveBeenCalledWith(expect.objectContaining({ engine: "strata", model: "qwen3.6-35b-a3b", port: 8081 }));
  });

  it("offers Replace when Anvil started what is in the way, and asks for it", async () => {
    vi.mocked(api.enginePreflight).mockResolvedValue(refuse({ reason: "Strata already runs another model on :8080 (a quick launch by Anvil). Replace it, stop it first, or use port 8081 for a second server.", can_replace: true }));
    render(<Engines />);
    await userEvent.click(within(await card("Strata")).getByRole("button", { name: /launch strata/i }));
    const dialog = await screen.findByRole("dialog", { name: /launch strata/i });
    await userEvent.click(await within(dialog).findByRole("button", { name: /^replace/i }));
    expect(api.engineLaunch).toHaveBeenCalledWith(expect.objectContaining({ engine: "strata", replace: true }));
  });

  it("says why a Start was refused after it was pressed, and retries on the free port", async () => {
    vi.mocked(api.engineCatalog).mockResolvedValue(installedToo(["llamacpp"]));
    // Free when the dialog asks; taken by the time Start runs.
    vi.mocked(api.enginePreflight).mockImplementation(async () =>
      vi.mocked(api.engineLaunch).mock.calls.length === 0
        ? { action: "start", port: 9931, note: null, examined_port: 9931, default_port: 9931, key: "llamacpp-quick", message: null }
        : refuse({ reason: "x", suggested_port: 9932, examined_port: 9931, default_port: 9931, key: "llamacpp-quick" }));
    vi.mocked(api.engineLaunch).mockRejectedValueOnce("Port 9931 is used by another program (not an LLM server Anvil knows), and the profile names it.");
    render(<Engines />);
    await userEvent.click(within(await card("llama.cpp")).getByRole("button", { name: /launch llama\.cpp/i }));
    const dialog = await screen.findByRole("dialog", { name: /launch llama\.cpp/i });
    expect(await within(dialog).findByText("Will start on :9931.")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /^start/i }));
    // The reason is what the start said; the free port comes from asking again.
    expect(await within(dialog).findByText(/Port 9931 is used by another program/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Use port 9932" }));
    expect(api.engineLaunch).toHaveBeenLastCalledWith(expect.objectContaining({ engine: "llamacpp", port: 9932 }));
  });

  it("says plainly that nothing was started when the engine already served the model", async () => {
    const note = "A quick launch of Strata is already running on :8080 (started by Anvil); nothing new was started.";
    vi.mocked(api.enginePreflight).mockResolvedValue({ action: "reuse", base_url: "http://127.0.0.1:8080", owner: "strata-quick", note, examined_port: 8080, default_port: 8080, key: "strata-quick", message: note });
    vi.mocked(api.engineLaunch).mockResolvedValue({ profile: "strata-quick", engine: "strata", base_url: "http://127.0.0.1:8080", pid: 4242, command: ["strata"], reused: true, note });
    render(<Engines />);
    await userEvent.click(within(await card("Strata")).getByRole("button", { name: /launch strata/i }));
    const dialog = await screen.findByRole("dialog", { name: /launch strata/i });
    expect(await within(dialog).findByText("Already serving this model on :8080 (started by Anvil). Nothing new starts.")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Use it" }));
    expect(await screen.findByText(note)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Nothing to follow: no console, no "Starting".
    expect(api.engineLogs).not.toHaveBeenCalled();
    expect(within(await card("Strata")).queryByRole("status", { name: /is starting/i })).not.toBeInTheDocument();
  });

  it("lists a split model once, with the size of all its parts, and never its projector", async () => {
    const lib: LibraryFile[] = [
      { path: "D:/m/x/Big-Q8_0-00001-of-00002.gguf", root: "D:/m", repo: "x/big", file_name: "Big-Q8_0-00001-of-00002.gguf", size: 40_000_000_000, mmproj: false, extra_shard: false, model_size: 80_000_000_000, shards: 2 },
      { path: "D:/m/x/Big-Q8_0-00002-of-00002.gguf", root: "D:/m", repo: "x/big", file_name: "Big-Q8_0-00002-of-00002.gguf", size: 40_000_000_000, mmproj: false, extra_shard: true },
      { path: "D:/m/x/mmproj-Big-F16.gguf", root: "D:/m", repo: "x/big", file_name: "mmproj-Big-F16.gguf", size: 900_000_000, mmproj: true, extra_shard: false },
    ];
    vi.mocked(api.libraryScan).mockResolvedValue(lib);
    vi.mocked(api.engineCatalog).mockResolvedValue(installedToo(["llamacpp"]));
    render(<Engines />);
    await userEvent.click(within(await card("llama.cpp")).getByRole("button", { name: /launch llama\.cpp/i }));
    const model = (await screen.findByLabelText(/^model/i)) as HTMLSelectElement;
    const options = Array.from(model.options).filter((o) => o.value).map((o) => o.textContent);
    expect(options).toEqual(["Big-Q8_0.gguf (Q8_0, 74.5 GiB, 2 parts)"]);
    expect(model.value).toBe("D:/m/x/Big-Q8_0-00001-of-00002.gguf");
  });

  it("offers LM Studio's own models in a list, with typing a key as the fallback", async () => {
    vi.mocked(api.engineCatalog).mockResolvedValue(f.catalog);
    render(<Engines />);
    await userEvent.click(within(await card("LM Studio")).getByRole("button", { name: /launch lm studio/i }));
    const dialog = await screen.findByRole("dialog", { name: /launch lm studio/i });
    const select = (await within(dialog).findByLabelText(/^model$/i)) as HTMLSelectElement;
    expect(engineOpsApi.localModels).toHaveBeenCalledWith("lmstudio");
    const labels = Array.from(select.options).map((o) => o.textContent);
    expect(labels).toEqual([
      "Start the server only",
      "Qwen3.6 35B A3B (qwen3.6-35b-a3b), Q4_K_M, 20.6 GiB, 262,144 ctx",
      "Gemma 3 4B (gemma-3-4b), Q4_K_M, 2.8 GiB, 131,072 ctx",
      "Type a model key",
    ]);
    await userEvent.selectOptions(select, "Type a model key");
    await userEvent.type(within(dialog).getByLabelText(/^model key/i), "my-org/my-model");
    await userEvent.click(within(dialog).getByRole("button", { name: /^start/i }));
    expect(api.engineLaunch).toHaveBeenCalledWith(expect.objectContaining({ engine: "lmstudio", model: "my-org/my-model", port: null }));
  });

  it("keeps Install busy with the installer's progress, and never installs twice", async () => {
    let progress: (e: JobProgressEvent) => void = () => {};
    let done: (e: JobDoneEvent) => void = () => {};
    vi.mocked(api.onJobProgress).mockImplementation(async (cb) => { progress = cb as (e: JobProgressEvent) => void; return () => {}; });
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => { done = cb; return () => {}; });
    vi.mocked(api.engineInstall).mockResolvedValue(7);
    render(<Engines />);
    await showCatalog();
    const c = await card("Ollama");
    await userEvent.click(within(c).getByRole("button", { name: /install ollama/i }));
    const busy = await within(c).findByRole("button", { name: /installing ollama/i });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    progress({ job: 7, kind: "install", data: "Running: winget install --id Ollama.Ollama -e" });
    expect(await within(c).findByText("Running: winget install --id Ollama.Ollama -e", { selector: "span" })).toBeInTheDocument();
    await userEvent.click(busy);
    expect(api.engineInstall).toHaveBeenCalledTimes(1);
    done({ job: 7, kind: "install", ok: true, message: "Installed", value: null });
    await waitFor(() => expect(within(c).getByRole("button", { name: /^install ollama/i })).toBeEnabled());
  });
});

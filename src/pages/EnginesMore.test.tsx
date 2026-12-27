// The engines added after the first four: explainer, also-called terms, detect-and-connect
// cards, release-file installs and launches with the right model input and port.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockEngineMoreApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), engineMoreApi: mockEngineMoreApi() };
});

import { api, engineMoreApi } from "../lib/api";
import * as f from "../test/fixtures";
import Engines from "./Engines";

const card = async (name: string) => (await screen.findByRole("article", { name })) as HTMLElement;
/** The install catalog starts collapsed; open it. */
// Detect and connect starts collapsed, and engines for other systems (vLLM, SGLang on Linux)
// are behind their own toggle: open both to see every card.
const showAll = async () => {
  await userEvent.click(await screen.findByRole("button", { name: /engines? for other systems/i }));
  await userEvent.click(await screen.findByRole("button", { name: /show \d+ engines to connect/i }));
};
const showCatalog = async () => userEvent.click(await screen.findByRole("button", { name: /show \d+ engines to install/i }));

function withInstalled(kinds: string[]) {
  return [...f.catalog, ...f.moreCatalog].map((c) =>
    kinds.includes(c.info.kind) ? { ...c, installation: { ...c.installation, installed: true, path: `C:/engines/${c.info.kind}` } } : c,
  );
}

describe("Engines: more engines", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.engineCatalog).mockResolvedValue([...f.catalog, ...f.moreCatalog]);
  });

  it("explains what an engine is and the other words for it", async () => {
    render(<Engines />);
    const explainer = await screen.findByRole("region", { name: /what is an engine/i });
    for (const word of ["runtime", "backend", "inference server", "loader"]) {
      expect(within(explainer).getAllByText(new RegExp(word, "i")).length).toBeGreaterThan(0);
    }
  });

  it("shows each new engine's also-called terms", async () => {
    render(<Engines />);
    await showAll();
    expect(within(await card("text-generation-webui")).getByText(/oobabooga, ooba, TextGen, loader/)).toBeInTheDocument();
    expect(within(await card("KoboldCpp")).getByText(/Also called/)).toBeInTheDocument();
    expect(within(await card("vLLM")).getByText(/inference server/)).toBeInTheDocument();
  });

  it("puts engines Anvil cannot start under Detect and connect, with the note and the manual command", async () => {
    render(<Engines />);
    await showAll();
    const section = (await screen.findByRole("heading", { name: "Detect and connect" })).closest("section") as HTMLElement;
    const names = within(section).getAllByRole("article").map((a) => a.getAttribute("aria-label"));
    expect(names).toEqual(expect.arrayContaining(["vLLM", "SGLang", "TabbyAPI", "text-generation-webui", "Jan", "LocalAI", "Lemonade Server", "GPT4All", "Msty Studio"]));
    expect(names).not.toContain("KoboldCpp");
    const vllm = await card("vLLM");
    expect(within(vllm).getByText(/WSL2/)).toBeInTheDocument();
    expect(within(vllm).getByText("uv pip install vllm --torch-backend=auto")).toHaveAttribute("title", expect.stringMatching(/Anvil does not run it/));
    expect(within(vllm).queryByRole("button", { name: /install/i })).not.toBeInTheDocument();
    expect(within(vllm).queryByRole("button", { name: /launch/i })).not.toBeInTheDocument();
  });

  /** Detect and connect starts closed while none of its engines runs; open it. */
  const openConnect = async () => {
    const section = (await screen.findByRole("heading", { name: "Detect and connect" })).closest("section") as HTMLElement;
    const more = within(section).queryByRole("button", { name: /show \d+ engines to connect/i });
    if (more) await userEvent.click(more);
    return section;
  };

  it("lists Basalt under Detect and connect, with no install or launch button", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([]);
    render(<Engines />);
    const basalt = within(await openConnect()).getByRole("article", { name: "Basalt" });
    expect(within(basalt).getByText(/Anvil finds it on port 8080/)).toBeInTheDocument();
    expect(within(basalt).queryByText("Untested")).not.toBeInTheDocument();
    expect(within(basalt).getByText("Not installed")).toBeInTheDocument();
    expect(within(basalt).queryByRole("button", { name: /install/i })).not.toBeInTheDocument();
    expect(within(basalt).queryByRole("button", { name: /launch/i })).not.toBeInTheDocument();
  });

  it("lists Magnitude with its own logo and shows its installer script without running it", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([]);
    render(<Engines />);
    const magnitude = within(await openConnect()).getByRole("article", { name: "Magnitude" });
    expect(within(magnitude).getByRole("img", { name: "Magnitude logo" })).toBeInTheDocument();
    expect(within(magnitude).getByText(/Anvil finds it on port 10100/)).toBeInTheDocument();
    expect(within(magnitude).getByText("irm https://magnitude.dev/install.ps1 | iex")).toBeInTheDocument();
    expect(within(magnitude).queryByRole("button", { name: /install/i })).not.toBeInTheDocument();
  });

  it("marks an engine Anvil has not tested with an Untested badge", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([]);
    vi.mocked(api.engineCatalog).mockResolvedValue([...f.catalog, ...f.moreCatalog].map((c) => (c.info.kind === "basalt" ? { ...c, info: { ...c.info, untested: true } } : c)));
    render(<Engines />);
    const section = await openConnect();
    expect(within(within(section).getByRole("article", { name: "Basalt" })).getByText("Untested")).toHaveAttribute("title", expect.stringMatching(/not yet checked against a real server/));
  });

  it("does not call a detect-and-connect engine not installed while its server answers", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([{
      kind: "basalt", base_url: "http://127.0.0.1:8080", running: true, version: "0.9.0",
      models: [{ id: "qwen4", loaded: true, context_length: 32768, quantization: null, embedding: false, remote: false, status: "loaded" }], note: null,
    } as never]);
    render(<Engines />);
    const basalt = within(await openConnect()).getByRole("article", { name: "Basalt" });
    expect(within(basalt).getByText("Running")).toBeInTheDocument();
    expect(within(basalt).queryByText("Not installed")).not.toBeInTheDocument();
  });

  it("installs release-file engines through engine_install_release", async () => {
    render(<Engines />);
    await showAll();
    await showCatalog();
    await userEvent.click(within(await card("llamafile")).getByRole("button", { name: /install llamafile/i }));
    expect(engineMoreApi.installRelease).toHaveBeenCalledWith("llamafile");
    expect(api.engineInstall).not.toHaveBeenCalled();
    await userEvent.click(within(await card("Jan")).getByRole("button", { name: /install jan/i }));
    expect(api.engineInstall).toHaveBeenCalledWith("jan");
  });

  it("launches KoboldCpp with a GGUF file from the library on port 5001", async () => {
    render(<Engines />);
    await userEvent.click(within(await card("KoboldCpp")).getByRole("button", { name: /launch koboldcpp/i }));
    await screen.findByLabelText(/^model/i);
    expect(api.libraryScan).toHaveBeenCalled();
    expect((screen.getByLabelText(/^port/i) as HTMLInputElement).placeholder).toBe("5001");
    expect(await screen.findByText("Will start on :5001.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    // No port typed: the start guard takes 5001, or the next free port.
    expect(api.engineLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ engine: "koboldcpp", model: expect.stringContaining("Qwen3.6-UD-Q4_K_XL.gguf"), port: null }),
    );
  });

  it("launches llama-swap with a config path and MLX-LM with a model id", async () => {
    vi.mocked(api.engineCatalog).mockResolvedValue(withInstalled(["llamaswap", "mlxlm"]));
    render(<Engines />);
    await userEvent.click(within(await card("llama-swap")).getByRole("button", { name: /launch llama-swap/i }));
    const start = await screen.findByRole("button", { name: /^start/i });
    expect(start).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/^config file/i), "C:/ai/llama-swap.yaml");
    await userEvent.click(start);
    expect(api.engineLaunch).toHaveBeenCalledWith({ engine: "llamaswap", model: "C:/ai/llama-swap.yaml", port: null, context: null, parallel: null });

    await userEvent.click(within(await card("MLX-LM")).getByRole("button", { name: /launch mlx-lm/i }));
    await userEvent.type(await screen.findByLabelText(/^model/i), "mlx-community/Qwen3-4B-4bit");
    expect((screen.getByLabelText(/^port/i) as HTMLInputElement).placeholder).toBe("8090");
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    expect(api.engineLaunch).toHaveBeenLastCalledWith(expect.objectContaining({ engine: "mlxlm", model: "mlx-community/Qwen3-4B-4bit", port: null }));
  });

  it("names detected servers of the new kinds in the running table", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([...f.engines, ...f.moreEngines]);
    render(<Engines />);
    const table = await screen.findByRole("table", { name: "Running engines" });
    const kobold = await within(table).findByRole("row", { name: "KoboldCpp on :5001" });
    expect(within(kobold).getByText(":5001")).toHaveAttribute("title", "http://127.0.0.1:5001");
    expect(within(kobold).getByText("koboldcpp/Qwen3-8B-Q4_K_M")).toBeInTheDocument();
  });

  it("hides engines that cannot run on this OS, and keeps Detect and connect closed while nothing runs", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([]);
    render(<Engines />);
    const connect = (await screen.findByRole("heading", { name: "Detect and connect" })).closest("section") as HTMLElement;
    expect(within(connect).queryAllByRole("article")).toHaveLength(0);
    await userEvent.click(within(connect).getByRole("button", { name: /show \d+ engines to connect/i }));
    const names = within(connect).getAllByRole("article").map((a) => a.getAttribute("aria-label"));
    // The fixture PC runs Windows: vLLM and SGLang (Linux only) wait behind "other systems".
    expect(names).not.toContain("vLLM");
    await userEvent.click(screen.getByRole("button", { name: /engines? for other systems/i }));
    expect(within(connect).getByRole("article", { name: "vLLM" })).toBeInTheDocument();
  });

  it("flags an outdated engine on its card and updates it from there", async () => {
    render(<Engines />);
    const card = await screen.findByRole("article", { name: "llama.cpp" });
    expect(await within(card).findByText("Outdated: b11600 is out")).toBeInTheDocument();
    expect(screen.getByText(/one engine is behind the latest release: llama\.cpp \(b11541, latest b11600\)/i)).toBeInTheDocument();
    await userEvent.click(within(card).getByRole("button", { name: "Update" }));
    expect(api.engineInstall).not.toHaveBeenCalled();
    const review = within(await screen.findByRole("dialog", { name: "Review updates" }));
    expect(review.getByText(/Download the official llama.cpp release build/)).toBeVisible();
    await userEvent.click(review.getByRole("button", { name: "Install 1 update" }));
    expect(api.engineInstall).toHaveBeenCalledWith("llamacpp");
  });
});

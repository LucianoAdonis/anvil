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
    expect(within(await card("text-generation-webui")).getByText(/oobabooga, ooba, TextGen, loader/)).toBeInTheDocument();
    expect(within(await card("KoboldCpp")).getByText(/Also called/)).toBeInTheDocument();
    expect(within(await card("vLLM")).getByText(/inference server/)).toBeInTheDocument();
  });

  it("puts engines Anvil cannot start under Detect and connect, with the note and the manual command", async () => {
    render(<Engines />);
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

  it("installs release-file engines through engine_install_release", async () => {
    render(<Engines />);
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
    expect((screen.getByLabelText(/^port/i) as HTMLInputElement).value).toBe("5001");
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    expect(api.engineLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ engine: "koboldcpp", model: expect.stringContaining("Qwen3.6-UD-Q4_K_XL.gguf"), port: 5001 }),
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
    expect(api.engineLaunch).toHaveBeenCalledWith({ engine: "llamaswap", model: "C:/ai/llama-swap.yaml", port: 8080, context: null, parallel: null });

    await userEvent.click(within(await card("MLX-LM")).getByRole("button", { name: /launch mlx-lm/i }));
    await userEvent.type(await screen.findByLabelText(/^model/i), "mlx-community/Qwen3-4B-4bit");
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    expect(api.engineLaunch).toHaveBeenLastCalledWith(expect.objectContaining({ engine: "mlxlm", model: "mlx-community/Qwen3-4B-4bit", port: 8090 }));
  });

  it("names detected servers of the new kinds in the running table", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([...f.engines, ...f.moreEngines]);
    render(<Engines />);
    expect(await screen.findByText("http://127.0.0.1:5001")).toBeInTheDocument();
    expect(screen.getByText("koboldcpp/Qwen3-8B-Q4_K_M")).toBeInTheDocument();
  });
});

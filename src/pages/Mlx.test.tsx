// MLX-LM as a first-class engine on a Mac: the install checks on its card, the 8090 launch port
// with downloaded folders offered, the Models drawer (download a whole repo, Start and Stop), the
// MLX tab on Discover and the MLX folders on Models. docs/MLX.md.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockEngineOpsApi, mockEngineMoreApi, mockMlxApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), engineOpsApi: mockEngineOpsApi(), engineMoreApi: mockEngineMoreApi(), mlxApi: mockMlxApi() };
});

import { api, engineOpsApi, mlxApi } from "../lib/api";
import * as f from "../test/fixtures";
import Engines from "./Engines";
import Discover from "./Discover";
import EngineModels from "../components/engines/EngineModels";
import MlxLibrary from "../components/library/MlxLibrary";

const card = async (name: string) => (await screen.findByRole("article", { name })) as HTMLElement;
/** The install catalog starts collapsed; open it. */
const showCatalog = async () => userEvent.click(await screen.findByRole("button", { name: /show \d+ engines to install/i }));

describe("MLX-LM engine card", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows what Anvil checked on this Mac and the per-user command before installing", async () => {
    vi.mocked(api.engineCatalog).mockResolvedValue([...f.catalog, f.mlxCatalogMacMissing]);
    vi.mocked(api.appInfo).mockResolvedValue({ version: "0.1.0", home: "/Users/me/Anvil", os: "macos" });
    render(<Engines />);
    await showCatalog();
    const c = await card("MLX-LM");
    const checks = within(c).getByLabelText(/what anvil checked for mlx-lm/i);
    expect(within(checks).getByText(/uv: \/Users\/me\/.local\/bin\/uv/)).toBeInTheDocument();
    expect(within(checks).getByText(/Python 3.13.1/)).toBeInTheDocument();
    expect(within(c).getByText("/Users/me/.local/bin/uv tool install --python 3.12 mlx-lm")).toBeInTheDocument();
    await userEvent.click(within(c).getByRole("button", { name: /install mlx-lm/i }));
    expect(api.engineInstall).toHaveBeenCalledWith("mlxlm");
  });

  it("explains why there is no install on a PC", async () => {
    const pc = { ...f.mlxCatalogMacMissing, plan: { ...f.mlxCatalogMacMissing.plan, command: null, notes: [], summary: "MLX-LM serves models on Apple Silicon Macs (M1 or later). Anvil does not install it on Windows; use llama.cpp, Ollama or LM Studio here." } };
    vi.mocked(api.engineCatalog).mockResolvedValue([...f.catalog, pc]);
    vi.mocked(api.appInfo).mockResolvedValue({ version: "0.1.0", home: "C:/Users/me/Anvil", os: "windows" });
    render(<Engines />);
    // On Windows the Mac-only engine waits behind "other systems".
    await userEvent.click(await screen.findByRole("button", { name: /engines? for other systems/i }));
    await showCatalog();
    const c = await card("MLX-LM");
    expect(within(c).getByText(/Anvil does not install it on Windows/)).toBeInTheDocument();
    expect(within(c).queryByRole("button", { name: /install mlx-lm/i })).toBeNull();
  });

  it("launches on port 8090 with a downloaded MLX folder offered", async () => {
    vi.mocked(api.engineCatalog).mockResolvedValue([...f.catalog, f.mlxCatalogMac]);
    render(<Engines />);
    await userEvent.click(within(await card("MLX-LM")).getByRole("button", { name: /launch mlx-lm/i }));
    const input = (await screen.findByLabelText(/^model/i)) as HTMLInputElement;
    // The first complete folder is filled in; the others are offered as suggestions.
    await vi.waitFor(() => expect(input.value).toBe(f.MLX_FOLDER));
    expect(document.querySelectorAll("datalist option")).toHaveLength(2);
    expect((screen.getByLabelText(/^port/i) as HTMLInputElement).placeholder).toBe("8090");
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    // No port typed: the start guard takes 8090, or the next free port.
    expect(api.engineLaunch).toHaveBeenLastCalledWith({ engine: "mlxlm", model: f.MLX_FOLDER, port: null, context: null, parallel: null });
  });

  it("opens the MLX Models drawer from the card", async () => {
    vi.mocked(api.engineCatalog).mockResolvedValue([...f.catalog, f.mlxCatalogMac]);
    render(<Engines />);
    await userEvent.click(within(await card("MLX-LM")).getByRole("button", { name: /show mlx-lm models/i }));
    expect(await screen.findByRole("listitem", { name: "mlx-community/Qwen3-1.7B-4bit" })).toBeInTheDocument();
  });
});

describe("MLX Models drawer", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists MLX folders with their quantization, and starts and stops the server", async () => {
    render(<EngineModels kind="mlxlm" onClose={() => {}} />);
    const loaded = await screen.findByRole("listitem", { name: "mlx-community/Qwen3-1.7B-4bit" });
    expect(within(loaded).getByText("4-bit (4.5 bpw)")).toBeInTheDocument();
    expect(within(loaded).getByText("Loaded")).toBeInTheDocument();
    await userEvent.click(within(loaded).getByRole("button", { name: /^stop/i }));
    expect(engineOpsApi.unload).toHaveBeenCalledWith("mlxlm", f.MLX_FOLDER);
    const other = screen.getByRole("listitem", { name: "mlx-community/Qwen3.5-9B-4bit" });
    await userEvent.click(within(other).getByRole("button", { name: /^start/i }));
    expect(engineOpsApi.load).toHaveBeenCalledWith("mlxlm", "/Users/me/Anvil/models/mlx/mlx-community/Qwen3.5-9B-4bit", null);
  });

  it("downloads a whole repo after showing what it will do", async () => {
    vi.mocked(engineOpsApi.pullCommand).mockResolvedValueOnce("Download every file of huggingface.co/mlx-community/Qwen3-4B-4bit into models/mlx/mlx-community/Qwen3-4B-4bit (resumable, on the Downloads page)");
    render(<EngineModels kind="mlxlm" onClose={() => {}} />);
    await screen.findByRole("listitem", { name: "mlx-community/Qwen3-1.7B-4bit" });
    await userEvent.type(screen.getByLabelText(/download an mlx model/i), "mlx-community/Qwen3-4B-4bit");
    await userEvent.click(screen.getByRole("button", { name: /review pull/i }));
    expect(await screen.findByText(/Download every file of huggingface.co\/mlx-community\/Qwen3-4B-4bit/)).toBeInTheDocument();
    expect(engineOpsApi.pull).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /pull mlx-community\/qwen3-4b-4bit/i }));
    expect(engineOpsApi.pull).toHaveBeenCalledWith("mlxlm", "mlx-community/Qwen3-4B-4bit");
  });
});

describe("MLX on Discover and Models", () => {
  beforeEach(() => vi.clearAllMocks());

  it("has no MLX tab on a PC", async () => {
    render(<Discover />);
    await screen.findByRole("group", { name: "Model list" });
    expect(screen.queryByRole("button", { name: /mlx \(mac\)/i })).toBeNull();
  });

  it("lists MLX builds with fit and bits per weight on a Mac, and downloads one after a preview", async () => {
    vi.mocked(api.hardware).mockResolvedValue(f.hardwareMac);
    vi.mocked(api.engineCatalog).mockResolvedValue([...f.catalog, f.mlxCatalogMac]);
    render(<Discover />);
    await userEvent.click(await screen.findByRole("button", { name: /mlx \(mac\)/i }));
    const list = await screen.findByRole("list", { name: "MLX downloads" });
    const oss = within(list).getByRole("listitem", { name: "gpt-oss 20B MXFP4" });
    expect(within(oss).getByText("4.25 bits per weight")).toBeInTheDocument();
    expect(within(list).getByRole("listitem", { name: "Qwen3.6 35B A3B 8bit" })).toHaveTextContent("Too big for this Mac");
    const small = within(list).getByRole("listitem", { name: "Qwen3 1.7B 4bit" });
    expect(within(small).getByText("Downloaded")).toBeInTheDocument();
    await userEvent.click(within(small).getByRole("button", { name: /start mlx-community\/qwen3-1.7b-4bit/i }));
    expect(engineOpsApi.load).toHaveBeenCalledWith("mlxlm", f.MLX_FOLDER, null);

    await userEvent.click(within(list).getByRole("button", { name: "Download mlx-community/Qwen3.5-9B-4bit" }));
    expect(mlxApi.downloadPlan).toHaveBeenCalledWith("mlx-community/Qwen3.5-9B-4bit");
    expect(await screen.findByText(/12 files from huggingface.co\/mlx-community\/Qwen3.5-9B-4bit/)).toBeInTheDocument();
    expect(mlxApi.download).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByLabelText("MLX download preview")).getByRole("button", { name: "Start download" }));
    expect(mlxApi.download).toHaveBeenCalledWith("mlx-community/Qwen3.5-9B-4bit");
    expect(await screen.findByText(/Queued 3 files of mlx-community\/Qwen3.5-9B-4bit/)).toBeInTheDocument();
  });

  it("shows MLX folders in the library with Run", async () => {
    render(<MlxLibrary />);
    expect(await screen.findByRole("region", { name: "MLX models" })).toBeInTheDocument();
    const row = screen.getByLabelText("mlx-community/Qwen3-1.7B-4bit");
    expect(within(row).getByRole("button", { name: /run mlx-community\/qwen3-1.7b-4bit/i })).toBeInTheDocument();
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Engines from "./Engines";

const card = async (name: string) => (await screen.findByRole("article", { name })) as HTMLElement;

describe("Engines", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows one card per engine with icon, tagline, install state and website", async () => {
    render(<Engines />);
    for (const name of ["LM Studio", "llama.cpp", "Ollama", "Strata"]) {
      const c = await card(name);
      expect(within(c).getByRole("heading", { name })).toBeInTheDocument();
      expect(within(c).getByRole("img")).toBeInTheDocument();
      expect(within(c).getByText(`${name} tagline`)).toBeInTheDocument();
      expect(within(c).getByRole("link", { name: /website/i })).toHaveAttribute("href", expect.stringContaining("https://"));
    }
    expect(within(await card("LM Studio")).getByText(/^installed$/i)).toBeInTheDocument();
    expect(within(await card("Ollama")).getByText(/not installed/i)).toBeInTheDocument();
  });

  it("orders cards by recommendation and badges the best one with its reason", async () => {
    render(<Engines />);
    await card("llama.cpp");
    const titles = screen.getAllByRole("article").map((a) => a.getAttribute("aria-label"));
    expect(titles).toEqual(["llama.cpp", "LM Studio", "Strata", "Ollama"]);
    const best = await card("llama.cpp");
    expect(within(best).getByText(/recommended/i)).toBeInTheDocument();
    expect(within(best).getByText(/Official CUDA build/)).toBeInTheDocument();
    expect(within(await card("Ollama")).queryByText(/recommended/i)).not.toBeInTheDocument();
  });

  it("installs an engine that is missing and shows the installer command first", async () => {
    render(<Engines />);
    const ollama = await card("Ollama");
    expect(within(ollama).getByText(/winget install --id Ollama\.Ollama -e/)).toBeInTheDocument();
    await userEvent.click(within(await card("llama.cpp")).getByRole("button", { name: /install llama\.cpp/i }));
    expect(api.engineInstall).toHaveBeenCalledWith("llamacpp");
    expect(api.onJobProgress).toHaveBeenCalled();
    expect(api.onJobDone).toHaveBeenCalled();
  });

  it("launches Strata with one of its runnable models and shows the console", async () => {
    render(<Engines />);
    await userEvent.click(within(await card("Strata")).getByRole("button", { name: /launch strata/i }));
    const model = (await screen.findByLabelText(/^model/i)) as HTMLSelectElement;
    expect(api.strataModels).toHaveBeenCalled();
    const options = Array.from(model.options).map((o) => o.textContent ?? "");
    expect(options.some((o) => o.includes("Qwen3.6 35B A3B"))).toBe(true);
    const deepseek = Array.from(model.options).find((o) => (o.textContent ?? "").includes("DeepSeek"));
    expect(deepseek?.disabled).toBe(true);
    expect((screen.getByLabelText(/^port/i) as HTMLInputElement).value).toBe("8080");
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    expect(api.engineLaunch).toHaveBeenCalledWith({ engine: "strata", model: "qwen3.6-35b-a3b", port: 8080, context: null, parallel: null });
    expect(api.onEngineLog).toHaveBeenCalled();
    expect(await screen.findByText(/server ready on 127\.0\.0\.1:8080/)).toBeInTheDocument();
    expect(api.engineLogs).toHaveBeenCalledWith("strata-quick");
  });

  it("launches llama.cpp with a model file from the library", async () => {
    vi.mocked(api.engineCatalog).mockResolvedValueOnce(
      (await import("../test/fixtures")).catalog.map((c) =>
        c.info.kind === "llamacpp" ? { ...c, installation: { ...c.installation, installed: true, path: "C:/llama-server.exe" } } : c,
      ),
    );
    render(<Engines />);
    await userEvent.click(within(await card("llama.cpp")).getByRole("button", { name: /launch llama\.cpp/i }));
    const model = (await screen.findByLabelText(/^model/i)) as HTMLSelectElement;
    expect(api.libraryScan).toHaveBeenCalled();
    const labels = Array.from(model.options).map((o) => o.textContent ?? "");
    expect(labels.some((l) => l.includes("Qwen3.6-UD-Q4_K_XL.gguf"))).toBe(true);
    expect(labels.some((l) => l.includes("mmproj"))).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    expect(api.engineLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ engine: "llamacpp", model: expect.stringContaining("Qwen3.6-UD-Q4_K_XL.gguf"), port: 8080 }),
    );
  });

  it("stops an engine it started", async () => {
    vi.mocked(api.enginesStarted).mockResolvedValue([{ profile: "strata-quick", engine: "strata", base_url: "http://127.0.0.1:8080", pid: 4242, command: ["strata"] }]);
    render(<Engines />);
    const strata = await card("Strata");
    await userEvent.click(await within(strata).findByRole("button", { name: /^stop/i }));
    expect(api.engineStop).toHaveBeenCalledWith("strata-quick");
  });

  it("lists running engines with their chat models, hiding embedding models", async () => {
    render(<Engines />);
    expect(await screen.findByText("http://127.0.0.1:1235")).toBeInTheDocument();
    expect(screen.getByText("qwen3.6-35b-a3b")).toBeInTheDocument();
    expect(screen.getByText("local-coder")).toBeInTheDocument();
    expect(screen.queryByText("text-embedding-nomic")).not.toBeInTheDocument();
    expect(screen.getByText(/llama-swap router/)).toBeInTheDocument();
  });

  it("creates a starter profile from a loaded model", async () => {
    render(<Engines />);
    await screen.findByText("http://127.0.0.1:1235");
    const buttons = screen.getAllByRole("button", { name: /create profile/i });
    await userEvent.click(buttons[0]);
    await waitFor(() => expect(api.profileSave).toHaveBeenCalled());
    const p = vi.mocked(api.profileSave).mock.calls[0][0];
    expect(p.engine).toBe("lmstudio");
    expect(p.port).toBe(1235);
    expect(p.thinking).toBe("off");
    expect(await screen.findByText(/profile .* created/i)).toBeInTheDocument();
  });

  it("refreshes and reports detection errors", async () => {
    vi.mocked(api.enginesDetect).mockRejectedValueOnce("connection refused");
    render(<Engines />);
    expect(await screen.findByText(/connection refused/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /refresh/i }));
    await waitFor(() => expect(api.enginesDetect).toHaveBeenCalledTimes(2));
  });
});

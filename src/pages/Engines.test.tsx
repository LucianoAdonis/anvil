import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import { NavContext } from "../lib/nav";
import * as f from "../test/fixtures";
import Engines from "./Engines";

const card = async (name: string) => (await screen.findByRole("article", { name })) as HTMLElement;
/** The install catalog starts collapsed; open it. */
const showCatalog = async () => userEvent.click(await screen.findByRole("button", { name: /show \d+ engines to install/i }));

describe("Engines", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
    vi.mocked(api.engineRuns).mockResolvedValue(f.engineRuns);
    vi.mocked(api.enginesStarted).mockResolvedValue([]);
  });

  it("separates editorial listings from the install catalog and filters locally", async () => {
    const goTo = vi.fn();
    render(<NavContext.Provider value={goTo}><Engines /></NavContext.Provider>);
    expect(await screen.findByText("No current listings for this system.")).toBeInTheDocument();
    expect(screen.queryByText("oMLX")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "All platforms" }));
    expect(screen.queryByText("Share a benchmark card")).not.toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "oMLX" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "oMLX" }));
    expect(api.openFeedLink).toHaveBeenCalledWith("https://github.com/jundot/omlx");
    await userEvent.click(screen.getByRole("button", { name: /Settings → Extra servers/ }));
    expect(goTo).toHaveBeenCalledWith("settings", "engines");
    expect(api.feedRefresh).not.toHaveBeenCalled();
    expect(api.engineInstall).not.toHaveBeenCalled();
    expect(api.engineLaunch).not.toHaveBeenCalled();
  });

  it("shows matching listings on refresh", async () => {
    vi.mocked(api.feedRefresh).mockResolvedValueOnce({ ...f.feed, platform: "macos-arm64", revision: 5 });
    render(<Engines />);
    await screen.findByText("No current listings for this system.");
    await userEvent.click(screen.getByRole("button", { name: "Refresh feed" }));
    expect(await screen.findByText("oMLX")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All platforms" })).not.toBeInTheDocument();
    expect(api.feedRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows one card per engine with icon, tagline, install state and website", async () => {
    render(<Engines />);
    await showCatalog();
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
    await showCatalog();
    await card("Ollama");
    const titles = screen.getAllByRole("article").map((a) => a.getAttribute("aria-label"));
    expect(titles).toEqual(["llama.cpp", "LM Studio", "Strata", "Ollama"]);
    const best = await card("llama.cpp");
    expect(within(best).getByText(/recommended/i)).toBeInTheDocument();
    expect(within(best).getByText(/Official CUDA build/)).toBeInTheDocument();
    expect(within(await card("Ollama")).queryByText(/recommended/i)).not.toBeInTheDocument();
  });

  it("installs an engine that is missing and shows the installer command first", async () => {
    render(<Engines />);
    await showCatalog();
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
    // No port typed: the start guard's default, shown as the placeholder and in one line.
    const port = screen.getByLabelText(/^port/i) as HTMLInputElement;
    expect(port.value).toBe("");
    expect(port.placeholder).toBe("8080");
    expect(await screen.findByText("Will start on :8080.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    expect(api.engineLaunch).toHaveBeenCalledWith({ engine: "strata", model: "qwen3.6-35b-a3b", port: null, context: null, parallel: null });
    expect(api.onEngineLog).toHaveBeenCalled();
    expect(await screen.findByText(/server ready on 127\.0\.0\.1:8080/)).toBeInTheDocument();
    expect(api.engineLogs).toHaveBeenCalledWith("strata-quick");
  });

  it("launches llama.cpp with a model file from the library", async () => {
    // No llama.cpp server runs (a running one shows Restart and Stop instead of Launch).
    vi.mocked(api.enginesDetect).mockResolvedValue(f.engines.filter((e) => e.kind !== "llamacpp"));
    vi.mocked(api.engineRuns).mockResolvedValue([]);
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
    expect(labels).toContain("Qwen3.6-UD-Q4_K_XL.gguf (UD-Q4_K_XL, 20.6 GiB)");
    expect(labels.some((l) => l.includes("mmproj"))).toBe(false);
    expect(labels.some((l) => l.includes("00002-of-00002"))).toBe(false);
    // llama-server's default port since llama.cpp 0.7.0, from the start guard.
    expect(await screen.findByText("Will start on :9931.")).toBeInTheDocument();
    expect((screen.getByLabelText(/^port/i) as HTMLInputElement).placeholder).toBe("9931");
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    expect(api.engineLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ engine: "llamacpp", model: expect.stringContaining("Qwen3.6-UD-Q4_K_XL.gguf"), port: null }),
    );
  });

  it("stops an engine it started", async () => {
    vi.mocked(api.enginesStarted).mockResolvedValue([{ profile: "strata-quick", engine: "strata", base_url: "http://127.0.0.1:8080", pid: 4242, command: ["strata"] }]);
    render(<Engines />);
    const strata = await card("Strata");
    await userEvent.click(await within(strata).findByRole("button", { name: /^stop/i }));
    expect(api.engineStop).toHaveBeenCalledWith("strata-quick");
  });

  it("lists running engines with their chat models, hiding embedding models, Anvil's own runs first", async () => {
    render(<Engines />);
    const table = await screen.findByRole("table", { name: "Running engines" });
    const lms = await within(table).findByRole("row", { name: "LM Studio on :1235" });
    expect(within(lms).getByText(":1235")).toHaveAttribute("title", "http://127.0.0.1:1235");
    expect(within(lms).getByText("qwen3.6-35b-a3b")).toBeInTheDocument();
    expect(within(lms).getByText("started outside Anvil")).toBeInTheDocument();
    expect(within(lms).queryByRole("button", { name: /^stop/i })).not.toBeInTheDocument();
    expect(within(table).getByText("local-coder")).toBeInTheDocument();
    expect(within(table).queryByText("text-embedding-nomic")).not.toBeInTheDocument();
    expect(within(table).getByText(/llama-swap router/)).toBeInTheDocument();
    // Anvil's run comes first, with its build, PID, uptime and Stop, Restart and Logs.
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveAccessibleName("llama.cpp on :8081");
    expect(rows[0]).toHaveTextContent("b11600");
    expect(rows[0]).toHaveTextContent("4242");
    for (const b of [/^stop llama\.cpp on :8081/i, /^restart llama\.cpp on :8081/i, /^logs of llama\.cpp on :8081/i]) {
      expect(within(rows[0]).getByRole("button", { name: b })).toBeInTheDocument();
    }
  });

  it("creates a starter profile from a loaded model", async () => {
    render(<Engines />);
    const lms = await screen.findByRole("row", { name: "LM Studio on :1235" });
    await userEvent.click(within(lms).getByRole("button", { name: /create profile/i }));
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
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(api.enginesDetect).toHaveBeenCalledTimes(2));
    expect(api.feedRefresh).not.toHaveBeenCalled();
  });
});

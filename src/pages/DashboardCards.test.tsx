// Dashboard: presence on engine cards, cards that open their section, hideable cards and the
// versions card fed by the Engines page's update check.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockEngineOpsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), engineOpsApi: mockEngineOpsApi() };
});

import { takeJump } from "../lib/jump";
import Dashboard from "./Dashboard";

// An in-memory Storage: the test runtime may not provide one.
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => { m.delete(k); },
    setItem: (k, v) => { m.set(k, String(v)); },
  };
}

describe("Dashboard cards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("localStorage", memoryStorage());
  });

  it("names the loaded model and calls an idle server idle", async () => {
    render(<Dashboard onNavigate={() => {}} />);
    const lms = await screen.findByRole("article", { name: "LM Studio dashboard" });
    expect(within(lms).getByText("Server on, no model")).toBeInTheDocument();
    expect(within(lms).getByText("None loaded")).toBeInTheDocument();
    const llama = screen.getByRole("article", { name: "llama.cpp dashboard" });
    expect(within(llama).getByText("Model loaded")).toBeInTheDocument();
    expect(within(llama).getAllByText("local-coder").length).toBeGreaterThan(0);
  });

  it("fills the versions card from the update check, with install and update actions that open Engines", async () => {
    const nav = vi.fn();
    render(<Dashboard onNavigate={nav} />);
    const table = await screen.findByRole("table");
    const row = (name: string) => within(table).getByText(name).closest("tr") as HTMLElement;
    expect(within(row("llama.cpp")).getByText("b11541")).toBeInTheDocument();
    expect(within(row("llama.cpp")).getByText("b11600")).toBeInTheDocument();
    expect(within(row("Strata")).getByText("Up to date")).toBeInTheDocument();
    await userEvent.click(within(row("llama.cpp")).getByRole("button", { name: /update llama\.cpp/i }));
    expect(nav).toHaveBeenCalledWith("engines");
    expect(takeJump("engines")).toBe("engine-versions");
    await userEvent.click(within(row("Ollama")).getByRole("button", { name: /install ollama/i }));
    expect(takeJump("engines")).toBe("engine-packages");
  });

  it("opens the engine section when a card is clicked", async () => {
    const nav = vi.fn();
    render(<Dashboard onNavigate={nav} />);
    await userEvent.click(await screen.findByRole("heading", { name: "llama.cpp" }));
    expect(nav).toHaveBeenCalledWith("engines");
    expect(takeJump("engines")).toBe("engine-status");
  });

  it("hides and shows cards, and remembers the choice", async () => {
    const { unmount } = render(<Dashboard onNavigate={() => {}} />);
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: /customize/i }));
    await userEvent.click(screen.getByRole("checkbox", { name: /engine versions/i }));
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    unmount();
    render(<Dashboard onNavigate={() => {}} />);
    await screen.findByRole("article", { name: "LM Studio dashboard" });
    expect(screen.queryByRole("heading", { name: "Engine versions" })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("anvil.dashboard.hidden") ?? "[]")).toEqual(["versions"]);
  });

  it("explains what to do when nothing is loaded", async () => {
    const { engineOpsApi } = await import("../lib/api");
    vi.mocked(engineOpsApi.presence).mockResolvedValue({ engines: [f_idle()], summary: "LM Studio server on, no model" });
    render(<Dashboard onNavigate={() => {}} />);
    expect(await screen.findByText("No model is loaded")).toBeInTheDocument();
    expect(screen.getByText(/LM Studio answers with nothing in memory/)).toBeInTheDocument();
  });
});

function f_idle() {
  return {
    kind: "lmstudio" as const, base_url: "http://127.0.0.1:1234", app: "background" as const, server: "no_model" as const, loaded: [], available: 2, version: null,
    label: "Server on, no model", tone: "idle" as const, detail: "The LM Studio window is closed.",
  };
}

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import { NavContext, parseModelIntent } from "../lib/nav";
import { engines } from "../test/fixtures";
import Home from "./Home";

describe("Home", () => {
  beforeEach(() => vi.clearAllMocks());

  it("names the rig, then shows memory, running engines and the latest results", async () => {
    const nav = vi.fn();
    render(<Home onNavigate={nav} />);
    expect(await screen.findByRole("heading", { level: 1, name: /RTX 5090, Ryzen 9 9950X3D, 128 GiB RAM, Windows 11/ })).toBeInTheDocument();
    expect(screen.getByText("VRAM in use")).toBeInTheDocument();
    expect(await screen.findByText(/2 engines running/i)).toBeInTheDocument();
    // The LM Studio row carries its last measured decode, and so does the latest results table.
    expect((await screen.findAllByText("212.4")).length).toBe(2);
    expect(screen.getAllByRole("columnheader", { name: "To best" })).toHaveLength(1);
    expect(api.enginesDetect).toHaveBeenCalled();
    expect(api.resultsSummaries).toHaveBeenCalled();
    expect(api.hardware).toHaveBeenCalled();
  });

  it("has one primary action and keeps engines one click away", async () => {
    const nav = vi.fn();
    const goTo = vi.fn();
    render(<NavContext.Provider value={goTo}><Home onNavigate={nav} /></NavContext.Provider>);
    await userEvent.click(await screen.findByRole("button", { name: "Open Chat" }));
    expect(goTo).toHaveBeenCalledWith("chat", expect.any(String));
    expect(parseModelIntent(goTo.mock.lastCall?.[1])?.model).toBe("qwen3.6-35b-a3b");
    await userEvent.click(screen.getByRole("button", { name: /manage engines/i }));
    expect(nav).toHaveBeenCalledWith("engines");
  });

  it("acts from a running row: Chat and Benchmark open with that engine and model chosen", async () => {
    const goTo = vi.fn();
    render(
      <NavContext.Provider value={goTo}>
        <Home onNavigate={() => {}} />
      </NavContext.Provider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: /^Chat with qwen3\.6-35b-a3b on LM Studio/ }));
    expect(goTo).toHaveBeenLastCalledWith("chat", expect.any(String));
    expect(parseModelIntent(goTo.mock.lastCall?.[1])).toEqual({ engine_url: "http://127.0.0.1:1235", model: "qwen3.6-35b-a3b" });
    await userEvent.click(screen.getByRole("button", { name: /^Benchmark local-coder on llama\.cpp/ }));
    expect(goTo).toHaveBeenLastCalledWith("benchmarks", expect.any(String));
    expect(parseModelIntent(goTo.mock.lastCall?.[1])).toEqual({ engine_url: "http://127.0.0.1:8080", model: "local-coder" });
  });

  it("puts the last run's thinking state under each running model, and the timing key on Running", async () => {
    render(<Home onNavigate={() => {}} />);
    // Results can arrive before the engines: wait for the Running rows, then look inside them.
    await screen.findByText(/2 engines running/i);
    const running = document.querySelector<HTMLElement>("table.home-running");
    expect(running).not.toBeNull();
    expect(within(running!).getAllByText(/^Thinking/).length).toBeGreaterThan(0);
    // One key per screen, beside the first table that carries a mark.
    expect(screen.queryAllByText("Fastest like for like").length).toBeLessThanOrEqual(1);
  });

  it("labels navigation to the library as a choice when no local model is loaded", async () => {
    const nav = vi.fn();
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([
      { ...engines[0], base_url: "https://example.org/v1" },
      { ...engines[1], models: [{ ...engines[1].models[0], remote: true }] },
    ]);
    render(<Home onNavigate={nav} />);
    await screen.findByText(/2 engines running/i);
    expect(screen.queryByRole("button", { name: "Open Chat" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Choose a model" }));
    expect(nav).toHaveBeenCalledWith("models");
  });

  it("says when nothing is running", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([]);
    render(<Home onNavigate={() => {}} />);
    expect(await screen.findByText(/no engine is running/i)).toBeInTheDocument();
  });
});

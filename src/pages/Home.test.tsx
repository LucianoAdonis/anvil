import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import { NavContext, parseModelIntent } from "../lib/nav";
import { engines, feed } from "../test/fixtures";
import Home from "./Home";

describe("Home", () => {
  beforeEach(() => vi.clearAllMocks());

  it("carries a pending refresh across a page change without another request", async () => {
    let finish!: (data: typeof feed) => void;
    vi.mocked(api.feedRefresh).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const first = render(<Home onNavigate={vi.fn()} />);
    await screen.findByText("Share a benchmark card");
    await userEvent.click(screen.getByRole("button", { name: "Refresh feed" }));
    first.unmount();
    render(<Home onNavigate={vi.fn()} />);
    finish({ ...feed, revision: 5, items: [] });
    expect(await screen.findByText("No current news or listings.")).toBeInTheDocument();
    expect(api.feedRefresh).toHaveBeenCalledTimes(1);
  });

  it("remembers hidden entries across visits and restores them without a network request", async () => {
    const home = render(<Home onNavigate={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Hide Share a benchmark card" }));
    home.unmount();
    render(<Home onNavigate={vi.fn()} />);
    const restore = await screen.findByRole("button", { name: "Restore hidden (1)" });
    expect(screen.queryByText("Share a benchmark card")).not.toBeInTheDocument();
    await userEvent.click(restore);
    expect(screen.getByText("Share a benchmark card")).toBeInTheDocument();
    expect(api.feedRefresh).not.toHaveBeenCalled();
  });

  it("reads local news first and keeps it on a failed manual refresh", async () => {
    vi.mocked(api.feedRefresh).mockRejectedValueOnce(new Error("offline"));
    render(<Home onNavigate={vi.fn()} />);
    expect(await screen.findByText("Share a benchmark card")).toBeInTheDocument();
    expect(api.feedRefresh).not.toHaveBeenCalled();
    expect(screen.queryByText("oMLX")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Refresh feed" }));
    expect(await screen.findByText(/Showing the saved copy/)).toBeInTheDocument();
    expect(screen.getByText("Share a benchmark card")).toBeInTheDocument();
    vi.mocked(api.feedRefresh).mockResolvedValueOnce({ ...feed, revision: 5, items: [] });
    await userEvent.click(screen.getByRole("button", { name: "Refresh feed" }));
    expect(await screen.findByText("No current news or listings.")).toBeInTheDocument();
    expect(screen.queryByText("Share a benchmark card")).not.toBeInTheDocument();
    expect(screen.queryByText(/Showing the saved copy/)).not.toBeInTheDocument();
  });

  it("uses the article's actual language for the link and falls back per entry", async () => {
    vi.mocked(api.feedRead).mockResolvedValueOnce({ ...feed, items: [
      ...feed.items, { kind: "article", id: "english-only", published: "2026-12-10", title: { en: "In English" } },
    ] });
    render(<Home onNavigate={vi.fn()} />);
    await screen.findByText("Share a benchmark card");
    await userEvent.click(screen.getByRole("button", { name: "Español" }));
    expect(screen.getByText("Comparte una tarjeta de benchmark")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Deja que Anvil/ }));
    expect(api.openFeedLink).toHaveBeenCalledWith("https://anvil.neorgon.org/es/blog/anvil-tuner-llama-cpp/");
    await userEvent.click(screen.getByRole("button", { name: "In English" }));
    expect(api.openFeedLink).toHaveBeenCalledWith("https://anvil.neorgon.org/blog/english-only/");
    expect(api.feedRefresh).not.toHaveBeenCalled();
  });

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

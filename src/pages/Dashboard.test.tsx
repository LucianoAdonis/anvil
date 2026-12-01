import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import { IDLE_POLL_MS } from "../lib/engineStatus";
import Dashboard from "./Dashboard";

describe("Dashboard", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows a heading and refresh button", async () => {
    render(<Dashboard />);
    expect(screen.getByRole("heading", { name: /dashboard/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /refresh/i })).toBeInTheDocument();
  });

  it("reads the shared engine state on mount", async () => {
    render(<Dashboard />);
    await waitFor(() => expect(api.enginesDetect).toHaveBeenCalled());
    expect(api.enginesStarted).toHaveBeenCalled();
  });

  it("shows engine cards from detection when presence is unavailable", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([
      { kind: "lmstudio", base_url: "http://127.0.0.1:1235", running: true, version: null, note: null, models: [{ id: "qwen3.6-35b-a3b", loaded: true, context_length: 131072, quantization: null, embedding: false }] },
    ]);
    vi.mocked(api.engineCheckUpdate).mockResolvedValueOnce([]);

    render(<Dashboard />);
    expect(await screen.findByRole("article", { name: /lm studio dashboard/i })).toBeInTheDocument();
    expect(screen.getAllByText(/model loaded/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/endpoint/i)).toBeInTheDocument();
  });

  it("shows update available badge when version differs", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([]);
    vi.mocked(api.engineCheckUpdate).mockResolvedValueOnce([
      {
        kind: "llamacpp",
        name: "llama.cpp",
        installed_version: "b11540",
        latest_version: "b11541",
        update_available: true,
        release_url: "https://github.com/ggml-org/llama.cpp/releases/latest",
      },
    ]);

    render(<Dashboard />);
    expect(await screen.findByText(/update available/i)).toBeInTheDocument();
  });

  it("shows a version summary table when versions are fetched", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([]);
    vi.mocked(api.engineCheckUpdate).mockResolvedValueOnce([
      {
        kind: "llamacpp",
        name: "llama.cpp",
        installed_version: "b11540",
        latest_version: "b11541",
        update_available: true,
        release_url: "https://github.com/ggml-org/llama.cpp/releases/latest",
      },
    ]);

    render(<Dashboard />);
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });

  it("shows error when detection fails", async () => {
    vi.mocked(api.enginesDetect).mockRejectedValueOnce("connection refused");
    vi.mocked(api.engineCheckUpdate).mockResolvedValueOnce([]);

    render(<Dashboard />);
    expect(await screen.findByText(/connection refused/i)).toBeInTheDocument();
  });

  it("refreshes on the shared clock while it is open", async () => {
    const spy = vi.spyOn(global, "setTimeout");
    render(<Dashboard />);
    await waitFor(() => expect(spy.mock.calls.some((c) => c[1] === IDLE_POLL_MS)).toBe(true));
    spy.mockRestore();
  });
});

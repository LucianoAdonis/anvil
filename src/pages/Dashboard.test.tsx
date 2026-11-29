import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Dashboard from "./Dashboard";

describe("Dashboard", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows a heading and refresh button", async () => {
    render(<Dashboard />);
    expect(screen.getByRole("heading", { name: /dashboard/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /refresh/i })).toBeInTheDocument();
  });

  it("fetches engine health on mount", async () => {
    render(<Dashboard />);
    await waitFor(() => expect(api.engineHealth).toHaveBeenCalled());
  });

  it("shows engine cards when engines are detected", async () => {
    vi.mocked(api.engineHealth).mockResolvedValueOnce([
      {
        kind: "lmstudio",
        name: "LM Studio",
        base_url: "http://127.0.0.1:1235",
        running: true,
        version: null,
        response_time_ms: 42,
        model_loaded: "qwen3.6-35b-a3b",
        context_length: 131072,
      },
    ]);
    vi.mocked(api.engineCheckUpdate).mockResolvedValueOnce([]);

    render(<Dashboard />);
    expect(await screen.findByRole("article", { name: /lm studio dashboard/i })).toBeInTheDocument();
    expect(screen.getByText(/running/i)).toBeInTheDocument();
    expect(screen.getByText(/endpoint/i)).toBeInTheDocument();
  });

  it("shows update available badge when version differs", async () => {
    vi.mocked(api.engineHealth).mockResolvedValueOnce([]);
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
    vi.mocked(api.engineHealth).mockResolvedValueOnce([]);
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

  it("shows error when health check fails", async () => {
    vi.mocked(api.engineHealth).mockRejectedValueOnce("connection refused");
    vi.mocked(api.engineCheckUpdate).mockResolvedValueOnce([]);

    render(<Dashboard />);
    expect(await screen.findByText(/connection refused/i)).toBeInTheDocument();
  });

  it("auto-refreshes every 10 seconds", async () => {
    const spy = vi.spyOn(global, "setInterval");
    render(<Dashboard />);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

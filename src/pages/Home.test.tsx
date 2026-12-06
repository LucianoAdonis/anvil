import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Home from "./Home";

describe("Home", () => {
  beforeEach(() => vi.clearAllMocks());

  it("names the rig, then shows memory, running engines and the latest results", async () => {
    const nav = vi.fn();
    render(<Home onNavigate={nav} />);
    expect(await screen.findByRole("heading", { level: 1, name: /RTX 5090, Ryzen 9 9950X3D, 128 GB, Windows 11/ })).toBeInTheDocument();
    expect(screen.getByText("VRAM in use")).toBeInTheDocument();
    expect(await screen.findByText(/2 engines running/i)).toBeInTheDocument();
    // The LM Studio row carries its last measured decode, and so does the latest results table.
    expect((await screen.findAllByText("212.4")).length).toBe(2);
    expect(screen.getAllByRole("columnheader", { name: "To best" })).toHaveLength(1);
    expect(api.enginesDetect).toHaveBeenCalled();
    expect(api.resultsList).toHaveBeenCalled();
    expect(api.hardware).toHaveBeenCalled();
  });

  it("has one primary action and keeps engines one click away", async () => {
    const nav = vi.fn();
    render(<Home onNavigate={nav} />);
    await userEvent.click(await screen.findByRole("button", { name: /run a benchmark/i }));
    expect(nav).toHaveBeenCalledWith("benchmarks");
    await userEvent.click(screen.getByRole("button", { name: /manage engines/i }));
    expect(nav).toHaveBeenCalledWith("engines");
  });

  it("says when nothing is running", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([]);
    render(<Home onNavigate={() => {}} />);
    expect(await screen.findByText(/no engine is running/i)).toBeInTheDocument();
  });
});

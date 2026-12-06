import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Home from "./Home";

describe("Home", () => {
  beforeEach(() => vi.clearAllMocks());

  it("summarises engines, the machine and the last benchmark", async () => {
    const nav = vi.fn();
    render(<Home onNavigate={nav} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Anvil");
    expect(await screen.findByText("2 models loaded")).toBeInTheDocument();
    expect(screen.getByText(/your local llm workbench/i)).toBeInTheDocument();
    expect(await screen.findByText(/RTX 5090/)).toBeInTheDocument();
    expect(await screen.findByText(/212\.4/)).toBeInTheDocument();
    expect(api.enginesDetect).toHaveBeenCalled();
    expect(api.resultsList).toHaveBeenCalled();
    expect(api.hardware).toHaveBeenCalled();
  });

  it("navigates from the cards", async () => {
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

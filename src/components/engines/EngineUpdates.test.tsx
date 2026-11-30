import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

import { api } from "../../lib/api";
import EngineUpdates from "./EngineUpdates";

describe("EngineUpdates", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows installed and latest versions for each engine", async () => {
    render(<EngineUpdates />);
    const row = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;
    await screen.findByText("llama.cpp");
    expect(within(row("llama.cpp")).getByText("b11541")).toBeInTheDocument();
    expect(within(row("llama.cpp")).getByText("b11600")).toBeInTheDocument();
    expect(within(row("llama.cpp")).getByText(/update available/i)).toBeInTheDocument();
    expect(within(row("LM Studio")).getByText(/updates itself in its app/)).toBeInTheDocument();
    expect(within(row("Ollama")).getByText(/not installed/i)).toBeInTheDocument();
    expect(within(row("Strata")).getByText(/up to date/i)).toBeInTheDocument();
    expect(within(row("llama.cpp")).getByRole("link", { name: /release page/i })).toHaveAttribute("href", expect.stringContaining("b11600"));
  });

  it("offers to install a llama.cpp update and checks again on request", async () => {
    const onUpdate = vi.fn();
    render(<EngineUpdates onUpdate={onUpdate} />);
    await userEvent.click(await screen.findByRole("button", { name: /install b11600/i }));
    expect(onUpdate).toHaveBeenCalledWith("llamacpp");
    await userEvent.click(screen.getByRole("button", { name: /check for updates/i }));
    expect(api.engineUpdates).toHaveBeenCalledTimes(2);
  });
});

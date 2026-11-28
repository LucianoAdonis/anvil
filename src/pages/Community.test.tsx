import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Community from "./Community";

describe("Community", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists shared results with model, engine, GPU and chat decode", async () => {
    render(<Community />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Community");
    expect(await screen.findByText("qwen3.6-35b-a3b")).toBeInTheDocument();
    expect(screen.getByText("llama3.1:8b")).toBeInTheDocument();
    expect(screen.getByText("NVIDIA GeForce RTX 5090")).toBeInTheDocument();
    expect(screen.getByText("216.8")).toBeInTheDocument();
    expect(screen.getAllByText(/LM Studio|Ollama/).length).toBeGreaterThanOrEqual(2);
    expect(api.communityResults).toHaveBeenCalledWith(null);
  });

  it("sorts by chat decode, fastest first", async () => {
    render(<Community />);
    await screen.findByText("qwen3.6-35b-a3b");
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("qwen3.6-35b-a3b");
    expect(rows[1]).toHaveTextContent("llama3.1:8b");
  });

  it("filters by model", async () => {
    render(<Community />);
    await screen.findByText("qwen3.6-35b-a3b");
    await userEvent.type(screen.getByLabelText(/^model/i), "llama3.1:8b{Enter}");
    await waitFor(() => expect(api.communityResults).toHaveBeenLastCalledWith("llama3.1:8b"));
  });

  it("says when the server cannot be reached", async () => {
    vi.mocked(api.communityResults).mockRejectedValueOnce("community results returned 503");
    render(<Community />);
    expect(await screen.findByText(/503/)).toBeInTheDocument();
  });

  it("marks results whose thinking state differs", async () => {
    render(<Community />);
    await screen.findByText("qwen3.6-35b-a3b");
    expect(screen.getByText("off")).toBeInTheDocument();
    expect(screen.getByText("default")).toBeInTheDocument();
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Community from "./Community";

const section = (name: string) => screen.getByRole("region", { name });

describe("Community", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps community, reported and reference results in separate sections", async () => {
    render(<Community />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Community");
    expect((await screen.findAllByText("qwen3.6-35b-a3b")).length).toBeGreaterThan(0);
    const shared = section("Community");
    expect(within(shared).getAllByText("llama3.1:8b").length).toBeGreaterThan(0);
    expect(within(shared).getAllByText("216.8").length).toBeGreaterThan(0);
    expect(within(section("Reported")).getAllByText(/gpt-oss-120b/).length).toBeGreaterThan(0);
    expect(within(section("Reported")).queryAllByText("Reference")).toHaveLength(0);
    expect(within(section("Reference")).getAllByRole("row").length).toBeGreaterThan(1);
    expect(api.communityResults).toHaveBeenCalledWith(null, undefined);
  });

  it("sorts by chat decode, fastest first, within a source", async () => {
    render(<Community />);
    await screen.findAllByText("qwen3.6-35b-a3b");
    const rows = [...section("Community").querySelectorAll("tr[data-source]")];
    expect(rows[0]).toHaveTextContent("qwen3.6-35b-a3b");
    expect(rows[1]).toHaveTextContent("llama3.1:8b");
  });

  it("shows v2 quality accuracy, multi-agent throughput and observed thinking", async () => {
    render(<Community />);
    await screen.findAllByText("qwen3.6-35b-a3b");
    const shared = section("Community");
    expect(within(shared).getByText(/78% right/)).toBeInTheDocument();
    expect(within(shared).getByText(/123\.4 tok\/s at 4 agents/)).toBeInTheDocument();
    expect(within(shared).getByText("seen on")).toBeInTheDocument();
  });

  it("filters by model as you type, across sources", async () => {
    render(<Community />);
    await screen.findAllByText("qwen3.6-35b-a3b");
    await userEvent.type(screen.getByLabelText(/^model/i), "llama3.1");
    expect(screen.queryAllByText("qwen3.6-35b-a3b")).toHaveLength(0);
    expect(screen.getAllByText("llama3.1:8b").length).toBeGreaterThan(0);
  });

  it("asks the server to filter, and filters again locally", async () => {
    render(<Community />);
    await screen.findAllByText("qwen3.6-35b-a3b");
    await userEvent.selectOptions(screen.getByLabelText(/^engine/i), "ollama");
    await waitFor(() => expect(api.communityResults).toHaveBeenLastCalledWith(null, { engine: "ollama" }));
    // The mock server ignores the filter, like the production server before the deploy.
    expect(screen.queryAllByText("qwen3.6-35b-a3b")).toHaveLength(0);
    expect(screen.getAllByText("llama3.1:8b").length).toBeGreaterThan(0);
  });

  it("hides a source when unticked", async () => {
    render(<Community />);
    await screen.findAllByText("qwen3.6-35b-a3b");
    await userEvent.click(screen.getByRole("checkbox", { name: /reported/i }));
    expect(screen.queryByRole("region", { name: "Reported" })).toBeNull();
    expect(section("Community")).toBeInTheDocument();
  });

  it("groups by model with a chart per group", async () => {
    render(<Community />);
    await screen.findAllByText("qwen3.6-35b-a3b");
    await userEvent.selectOptions(screen.getByLabelText(/^group by/i), "model");
    expect(screen.getByRole("heading", { level: 3, name: /qwen3\.8 27b/ })).toBeInTheDocument();
    expect(screen.getAllByRole("table", { name: /in gpt oss 120b/i }).length).toBe(1);
    const bars = screen.getAllByTestId("chart-bar");
    const sources = new Set(bars.map((b) => b.getAttribute("data-source")));
    expect(sources.has("community") && sources.has("reported")).toBe(true);
  });

  it("says when the server cannot be reached, and still shows the bundled reports", async () => {
    vi.mocked(api.communityResults).mockRejectedValueOnce("community results returned 503");
    render(<Community />);
    expect(await screen.findByText(/503/)).toBeInTheDocument();
    expect(section("Reported")).toBeInTheDocument();
  });
});

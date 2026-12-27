import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api, type CommunityResult } from "../lib/api";
import { community } from "../test/fixtures";
import Community from "./Community";

const section = (name: string) => screen.getByRole("region", { name });
const bySource = () => userEvent.selectOptions(screen.getByLabelText(/^group by/i), "none");

describe("Community", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps community, reported and reference results in separate sections without ranks", async () => {
    render(<Community />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Community");
    expect((await screen.findAllByText("qwen3.6-35b-a3b")).length).toBeGreaterThan(0);
    await bySource();
    expect(screen.queryAllByRole("columnheader", { name: "#" })).toHaveLength(0);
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
    await bySource();
    const rows = [...section("Community").querySelectorAll("tr[data-source]")];
    expect(rows[0]).toHaveTextContent("qwen3.6-35b-a3b");
    expect(rows[1]).toHaveTextContent("llama3.1:8b");
  });

  it("never substitutes decode speed for missing prefill, quality or multi-agent results", async () => {
    render(<Community />);
    await screen.findAllByText("qwen3.6-35b-a3b");
    await bySource();
    const shared = within(section("Community"));
    const sort = screen.getByLabelText(/^sort by/i);
    for (const key of ["prefill", "accuracy", "agents"]) {
      await userEvent.selectOptions(sort, key);
      const row = shared.getByRole("row", { name: /qwen3\.6-35b-a3b/ });
      expect(row).toHaveTextContent("n/a");
      expect(row).not.toHaveTextContent("216.8");
    }
    await userEvent.selectOptions(sort, "date");
    expect(shared.getByRole("columnheader", { name: "Decode tok/s" })).toBeInTheDocument();
    expect(shared.getByText("216.8")).toBeInTheDocument();
  });

  it("shows v2 quality accuracy, multi-agent throughput and observed thinking", async () => {
    render(<Community />);
    await screen.findAllByText("qwen3.6-35b-a3b");
    await bySource();
    const shared = section("Community");
    expect(within(shared).getByText(/78% right/)).toBeInTheDocument();
    expect(within(shared).getByText(/123\.4 tok\/s at 4 agents/)).toBeInTheDocument();
    expect(within(shared).getByText("seen on")).toBeInTheDocument();
  });

  it("shows what an engine default did and filters out a request without an observation", async () => {
    const observed = { ...community[0], _id: "observed", thinking: "default", thinkingObserved: "off", chatDecodeTps: 175 };
    vi.mocked(api.communityResults).mockResolvedValueOnce([...community, observed]);
    render(<Community />);
    await screen.findAllByText("qwen3.6-35b-a3b");
    await bySource();
    const shared = within(section("Community"));
    expect(shared.getByText("216.8").closest("tr")).toHaveTextContent("requested off");
    const row = shared.getByText("175.0").closest("tr");
    expect(row).toHaveTextContent("requested default");
    expect(row).toHaveTextContent("seen off");
    await userEvent.selectOptions(screen.getByLabelText(/^thinking observed/i), "off");
    expect(shared.queryByText("216.8")).toBeNull();
    expect(shared.getByText("175.0")).toBeInTheDocument();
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
    await bySource();
    await userEvent.click(screen.getByRole("checkbox", { name: /reported/i }));
    expect(screen.queryByRole("region", { name: "Reported" })).toBeNull();
    expect(section("Community")).toBeInTheDocument();
  });

  it("groups by model and quant with a chart per group, mixing sources", async () => {
    render(<Community />);
    await screen.findAllByText("qwen3.6-35b-a3b");
    await userEvent.selectOptions(screen.getByLabelText(/^group by/i), "model");
    expect(screen.getByRole("heading", { level: 3, name: /qwen3\.8 27b UD-Q4_K_XL/ })).toBeInTheDocument();
    const qwen = screen.getByRole("table", { name: "qwen3.8 27b UD-Q4_K_XL results" });
    expect(within(qwen).getAllByText("Community")).toHaveLength(1);
    expect(within(qwen).getAllByText("Reference")).toHaveLength(2);
    expect(within(qwen).queryByRole("columnheader", { name: "#" })).toBeNull();
    // gpt-oss-120b in MXFP4 has enough rows for a chart; its Q4_0 run is a group of its own.
    expect(screen.getAllByRole("table", { name: /in gpt oss 120b/i }).length).toBe(1);
    expect(screen.getByRole("heading", { level: 3, name: /gpt oss 120b Q4_0/ })).toBeInTheDocument();
    const bars = screen.getAllByTestId("chart-bar");
    const sources = new Set(bars.map((b) => b.getAttribute("data-source")));
    expect(sources.has("reported") && sources.has("reference")).toBe(true);
  });

  it("says when the server cannot be reached, and still shows the bundled reports", async () => {
    vi.mocked(api.communityResults).mockRejectedValueOnce("community results returned 503");
    render(<Community />);
    expect(await screen.findByText(/503/)).toBeInTheDocument();
    await bySource();
    expect(section("Reported")).toBeInTheDocument();
  });

  it("keeps a flagged speed visible with its reason but out of ranks and chart bars", async () => {
    const clean = { ...community[0], thinkingObserved: "off" };
    vi.mocked(api.communityResults).mockResolvedValueOnce([
      clean,
      { ...clean, _id: "other", chatDecodeTps: 200, flags: ["aggregate_implausible:parallel-4"] },
      { ...clean, _id: "flagged", chatDecodeTps: 900, flags: ["few_runs:chat"] },
    ]);
    render(<Community />);
    const table = await screen.findByRole("table", { name: "qwen3.6 35b a3b (quant unknown) results" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getAllByRole("cell")[0].textContent)).toEqual(["1", "2", ""]);
    expect(rows[1]).toHaveTextContent("Server warning");
    expect(rows[2]).toHaveTextContent("900.0");
    expect(rows[2]).toHaveTextContent("Unranked");
    expect(screen.getAllByTestId("chart-bar")).toHaveLength(2);
    expect(screen.getAllByText("900.0")).toHaveLength(1);
    await userEvent.click(within(rows[2]).getByRole("button"));
    expect(within(table).getByText(/fewer than 3 successful requests in chat/i)).toBeInTheDocument();
  });

  it("groups like for like by default and ranks only inside a group", async () => {
    const k1 = community[0];
    const more: CommunityResult[] = [
      { ...k1, _id: "k5", hardware: { ...k1.hardware, gpus: ["NVIDIA GeForce RTX 4090"], vram_gb: 24 }, chatDecodeTps: 150 },
      { ...k1, _id: "k7", quant: "Q8_0", chatDecodeTps: 300 },
    ];
    vi.mocked(api.communityResults).mockResolvedValueOnce([...community, ...more]);
    render(<Community />);
    const table = await screen.findByRole("table", { name: "qwen3.6 35b a3b (quant unknown) results" });
    expect(screen.getByRole("region", { name: "Like for like" })).toBeInTheDocument();
    expect(screen.getByText("LM Studio, Quick suite, thinking requested off, observation unavailable")).toBeInTheDocument();
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getAllByRole("cell")[0].textContent)).toEqual(["1", "2"]);
    expect(rows[0]).toHaveTextContent("RTX 5090");
    expect(rows[1]).toHaveTextContent("RTX 4090");
    // The faster Q8_0 run has nothing like it: listed apart, with no rank column.
    const alone = screen.getByRole("table", { name: "Nothing to compare with results" });
    expect(within(alone).getByText("qwen3.6-35b-a3b").closest("tr")).toHaveTextContent("300.0");
    expect(within(alone).queryByRole("columnheader", { name: "#" })).toBeNull();
    // Details open per row.
    await userEvent.click(within(table).getByRole("button", { name: "Show details of qwen3.6-35b-a3b on RTX 4090" }));
    expect(within(table).getByText("Context and slots")).toBeInTheDocument();
    expect(within(table).getByText("32768 tokens, 2 slots")).toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "Hide details of qwen3.6-35b-a3b on RTX 4090" })).toHaveAttribute("aria-expanded", "true");
  });
});

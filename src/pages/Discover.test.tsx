import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import type { DownloadItem } from "../lib/api";
import * as f from "../test/fixtures";
import { hubView } from "../test/fixtures";
import Discover from "./Discover";

const card = async (name: string) => {
  const heading = await screen.findByRole("heading", { name });
  return heading.closest("article") as HTMLElement;
};

describe("Discover", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists hub models with size, quants, fit badges, license and strengths", async () => {
    render(<Discover />);
    const qwen = await card("Qwen3.8 27B");
    expect(within(qwen).getByText(/27\.8B dense/)).toBeInTheDocument();
    expect(within(qwen).getByText("UD-Q4_K_XL")).toBeInTheDocument();
    expect(within(qwen).getByText("16.4 GiB")).toBeInTheDocument();
    expect(within(qwen).getAllByText("Fits your GPU").length).toBeGreaterThan(0);
    expect(within(qwen).getByText("Tight fit")).toBeInTheDocument();
    expect(within(qwen).getByText("Apache-2.0")).toBeInTheDocument();
    expect(within(qwen).getByText("coding")).toBeInTheDocument();
    expect(within(qwen).getByText(/ollama: qwen3\.8:27b/)).toBeInTheDocument();
    const gpt = await card("gpt-oss 120B");
    expect(within(gpt).getByText(/116\.8B total, 5\.1B active/)).toBeInTheDocument();
    expect(within(gpt).getByText("58.7 GiB in 2 files")).toBeInTheDocument();
    expect(within(gpt).getAllByText("Needs RAM offload").length).toBeGreaterThan(0);
    // Custom licenses drop the LicenseRef- prefix.
    expect(within(await card("Qwen3.6 35B A3B")).getByText("qwen-community-1.0")).toBeInTheDocument();
    expect(api.hubModels).toHaveBeenCalledWith(expect.objectContaining({ fits_only: false, sort: "intelligence" }));
  });

  it("compares each model with the frontier reference and cites the index", async () => {
    render(<Discover />);
    const qwen = await card("Qwen3.8 27B");
    expect(within(qwen).getByText(/34% of Claude Opus 5\.5/)).toBeInTheDocument();
    const cite = within(qwen).getByRole("link", { name: "Artificial Analysis Intelligence Index, as of 2026-11-30" });
    expect(cite).toHaveAttribute("href", "https://artificialanalysis.ai/models/qwen3-8-27b");
    expect(within(qwen).getByRole("meter", { name: "Qwen3.8 27B index score" })).toHaveAttribute("aria-valuenow", "20.1");
    expect(within(await card("Qwen3.6 35B A3B")).getByText(/Not scored on Artificial Analysis Intelligence Index v5\.0\.2/)).toBeInTheDocument();
    // The summary chart shows frontier references and the best local models on one scale.
    const chart = screen.getByRole("heading", { name: "Local vs frontier" }).closest("section") as HTMLElement;
    expect(within(chart).getByText(/as of 2026-11-30/)).toBeInTheDocument();
    expect(within(chart).getByRole("meter", { name: "Claude Fable 5.2 index score" })).toHaveAttribute("aria-valuemax", "70");
    expect(within(chart).getByRole("meter", { name: "Qwen3.8 27B index score" })).toBeInTheDocument();
  });

  it("sends filters and sort to hub_models", async () => {
    render(<Discover />);
    await card("Qwen3.8 27B");
    await userEvent.click(screen.getByRole("checkbox", { name: /fits my pc/i }));
    await waitFor(() => expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ fits_only: true })));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Strength" }), "coding");
    await waitFor(() => expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ strength: "coding" })));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "License" }), "permissive");
    await waitFor(() => expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ license: "permissive" })));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort" }), "size");
    await waitFor(() => expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "size" })));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Compare with" }), "claude-fable-5-2");
    await waitFor(() => expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ reference: "claude-fable-5-2" })));
    await userEvent.type(screen.getByRole("searchbox", { name: "Search models" }), "gemma");
    await waitFor(() => expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ query: "gemma" })));
  });

  it("queues every file of a quant and marks it downloaded when the queue finishes them", async () => {
    let update: ((items: DownloadItem[]) => void) | null = null;
    vi.mocked(api.onDownloads).mockImplementation(async (cb) => { update = cb; return () => {}; });
    let n = 0;
    vi.mocked(api.downloadEnqueue).mockImplementation(async (req) => ({ ...f.downloadItems[0], id: `q${++n}`, repo: req.repo, path: req.path, state: "queued" }));
    render(<Discover />);
    const gpt = await card("gpt-oss 120B");
    await userEvent.click(within(gpt).getByRole("button", { name: "Download gpt-oss 120B UD-Q4_K_XL" }));
    expect(api.downloadEnqueue).toHaveBeenCalledTimes(2);
    expect(api.downloadEnqueue).toHaveBeenNthCalledWith(1, expect.objectContaining({ repo: "unsloth/gpt-oss-120b-GGUF", path: "UD-Q4_K_XL/gpt-oss-120b-UD-Q4_K_XL-00001-of-00002.gguf" }));
    expect(api.downloadEnqueue).toHaveBeenNthCalledWith(2, expect.objectContaining({ path: "UD-Q4_K_XL/gpt-oss-120b-UD-Q4_K_XL-00002-of-00002.gguf" }));
    expect(await within(gpt).findByText("Downloading")).toBeInTheDocument();
    const item = (id: string, state: DownloadItem["state"]) => ({ ...f.downloadItems[0], id, state });
    act(() => update!([item("q1", "done"), item("q2", "running")]));
    expect(within(gpt).getByText("Downloading")).toBeInTheDocument();
    act(() => update!([item("q1", "done"), item("q2", "done")]));
    expect(await within(gpt).findByText("Downloaded")).toBeInTheDocument();
    // Already in the library: no button.
    const qwen36 = await card("Qwen3.6 35B A3B");
    expect(within(qwen36).getByText("Downloaded")).toBeInTheDocument();
    expect(within(qwen36).queryByRole("button", { name: /download/i })).not.toBeInTheDocument();
  });

  it("refreshes the model list", async () => {
    render(<Discover />);
    await card("Qwen3.8 27B");
    await userEvent.click(screen.getByRole("button", { name: "Refresh list" }));
    expect(api.hubRefresh).toHaveBeenCalled();
    expect(await screen.findByText(/Model list 2026\.12\.01 \(36 models/)).toBeInTheDocument();
  });

  it("shows an error when the list cannot load, and an empty state for no matches", async () => {
    vi.mocked(api.hubModels).mockRejectedValueOnce("offline");
    const { unmount } = render(<Discover />);
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    unmount();
    vi.mocked(api.hubModels).mockResolvedValueOnce({ ...hubView, entries: [] });
    render(<Discover />);
    expect(await screen.findByText(/no models match/i)).toBeInTheDocument();
  });
});

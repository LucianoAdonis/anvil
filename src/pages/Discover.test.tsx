import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { deferred } from "../test/deferred";
import { NavContext } from "../lib/nav";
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
    expect(qwen.querySelector(".model-icon")).toHaveAttribute("data-family", "qwen");
    expect(within(qwen).getByText(/27\.8B dense/)).toBeInTheDocument();
    expect(within(qwen).getByText("UD-Q4_K_XL")).toBeInTheDocument();
    expect(within(qwen).getByText("16.4 GiB")).toBeInTheDocument();
    expect(within(qwen).getAllByText("Likely fits GPU").length).toBeGreaterThan(0);
    expect(within(qwen).getByText("Tight fit")).toBeInTheDocument();
    expect(within(qwen).getByText("Apache-2.0")).toBeInTheDocument();
    expect(within(qwen).getByText("coding")).toBeInTheDocument();
    expect(within(qwen).getByText(/ollama: qwen3\.8:27b/)).toBeInTheDocument();
    const gpt = await card("gpt-oss 120B");
    expect(within(gpt).getByText(/116\.8B total, 5\.1B active/)).toBeInTheDocument();
    expect(within(gpt).getByText("58.7 GiB in 2 files")).toBeInTheDocument();
    expect(within(gpt).getAllByText("CPU offload likely").length).toBeGreaterThan(0);
    // Custom licenses drop the LicenseRef- prefix.
    expect(within(await card("Qwen3.6 35B A3B")).getByText("qwen-community-1.0")).toBeInTheDocument();
    expect(api.hubModels).toHaveBeenCalledWith(expect.objectContaining({ fits_only: true, sort: "fit" }));
  });

  it("shows each model's index score with the index name, version and date, not a share of a cloud model", async () => {
    render(<Discover />);
    const qwen = await card("Qwen3.8 27B");
    await userEvent.click(within(qwen).getByText(/Scores and settings/));
    const cite = within(qwen).getByRole("link", { name: "Artificial Analysis Intelligence Index v5.0.2" });
    expect(cite).toHaveAttribute("href", "https://artificialanalysis.ai/models/qwen3-8-27b");
    expect(cite.closest("p")).toHaveTextContent("Artificial Analysis Intelligence Index v5.0.2: 20.1, as of 2026-11-30. Scored as Qwen3.8 27B (Xhigh).");
    // Index points are not a ratio scale: no "34% of Claude Opus 5.5".
    expect(within(qwen).queryByText(/% of /)).not.toBeInTheDocument();
    expect(screen.queryByText(/compare with frontier models/i)).not.toBeInTheDocument();
    expect(within(qwen).getByRole("meter", { name: "Qwen3.8 27B index score" })).toHaveAttribute("aria-valuenow", "20.1");
    expect(within(await card("Qwen3.6 35B A3B")).getByText(/Not scored on Artificial Analysis Intelligence Index v5\.0\.2/)).toBeInTheDocument();
    // The summary chart shows frontier references and the best local models on one scale.
    const summary = screen.getByText("Compare intelligence scores");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    await userEvent.click(summary);
    const chart = screen.getByRole("heading", { name: "Local vs frontier" }).closest("section") as HTMLElement;
    expect(within(chart).getByText(/as of 2026-11-30/)).toBeInTheDocument();
    expect(within(chart).getByRole("meter", { name: "Claude Fable 5.2 index score" })).toHaveAttribute("aria-valuemax", "70");
    expect(within(chart).getByRole("meter", { name: "Qwen3.8 27B index score" })).toBeInTheDocument();
  });

  it("distinguishes a disk-only lookup table from the memory used for offload", async () => {
    const entry = hubView.entries[0];
    const size = 60 * 1024 ** 3;
    const q = { ...entry.quants[0], bytes: size, fit: "offload" as const, downloaded: false };
    const gguf = { ...entry.model.gguf, quants: [{ ...entry.model.gguf.quants[0], label: q.label, bytes: size, lookup_bytes: 20 * 1024 ** 3 }] };
    vi.mocked(api.hubModels).mockResolvedValueOnce({
      ...hubView, entries: [{ ...entry, model: { ...entry.model, gguf }, quants: [q], best_fit: "offload" }],
    });
    render(<Discover />);
    const model = await card(entry.model.name);
    expect(within(model).getByText(/40.0 GiB excluding disk-only lookup tables/)).toBeInTheDocument();
    await userEvent.click(within(model).getByRole("button", { name: /Download/ }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(/60.0 GiB on disk.*40.0 GiB after excluding lookup tables/);
  });

  it("shows separate download estimates and the shared memory budget, with a keyboard route to Builds", async () => {
    const gib = 1024 ** 3;
    const entry = hubView.entries[0];
    const quants = [19.4, 27, 32.8].map((size, index) => ({
      label: ["Q4", "Q6", "Q8"][index], bytes: size * gib, downloaded: false,
      fit: index === 0 ? "offload" as const : "too_big" as const,
    }));
    vi.mocked(api.hubModels).mockResolvedValueOnce({
      ...hubView, entries: [{ ...entry, quants, best_fit: "offload" }], unified: true,
      vram_bytes: 18 * gib, ram_bytes: 6 * gib, ram_available_bytes: 12 * gib,
    });
    const goTo = vi.fn();
    render(<NavContext.Provider value={goTo}><Discover /></NavContext.Provider>);
    const model = await card(entry.model.name);
    expect(screen.getByRole("checkbox", { name: /fits my pc/i })).toBeChecked();
    expect(screen.getByText(/24.0 GiB unified memory/)).toHaveTextContent(/18.0 GiB GPU share.*12.0 GiB RAM available/);
    const variants = within(model).getAllByRole("listitem");
    expect(variants[0]).toHaveTextContent(/19.4 GiB.*CPU offload likely/);
    expect(variants[1]).toHaveTextContent(/27.0 GiB.*Likely too large/);
    expect(variants[2]).toHaveTextContent(/32.8 GiB.*Likely too large/);
    await userEvent.click(within(variants[1]).getByRole("button", { name: /Download/ }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(/70% of 6.0 GiB remaining shared memory/);
    await userEvent.keyboard("{Escape}");
    screen.getByRole("button", { name: "What runs on my PC" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(goTo).toHaveBeenCalledWith("builds");
  });

  it("refreshes the current filters even when changed mid-refresh", async () => {
    const refresh = deferred<Awaited<ReturnType<typeof api.hubRefresh>>>();
    vi.mocked(api.hubRefresh).mockReturnValueOnce(refresh.promise);
    render(<Discover />);
    await card("Qwen3.8 27B");
    await userEvent.click(screen.getByRole("button", { name: "Refresh list" }));
    await userEvent.selectOptions(screen.getByLabelText("Sort"), "intelligence");
    await act(async () => refresh.resolve({ version: "sample", models: 3, updated: "today" }));
    await waitFor(() => expect(api.hubModels).toHaveBeenCalledTimes(3));
    expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "intelligence", fits_only: true }));
  });

  it("sends filters and sort to hub_models", async () => {
    render(<Discover />);
    await card("Qwen3.8 27B");
    await userEvent.click(screen.getByRole("checkbox", { name: /fits my pc/i }));
    await waitFor(() => expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ fits_only: false })));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Strength" }), "coding");
    await waitFor(() => expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ strength: "coding" })));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "License" }), "permissive");
    await waitFor(() => expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ license: "permissive" })));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort" }), "size");
    await waitFor(() => expect(api.hubModels).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "size" })));
    await userEvent.click(screen.getByText("Compare intelligence scores"));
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
    // It spills to RAM on this PC, so Anvil asks first.
    const dialog = await screen.findByRole("dialog", { name: "CPU offload likely" });
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Download anyway" }));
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

  it("asks before a quant that does not fit the GPU, offers a smaller one, and can be cancelled", async () => {
    vi.mocked(api.downloadEnqueue).mockImplementation(async (req) => ({ ...f.downloadItems[0], id: "q1", repo: req.repo, path: req.path, state: "queued" }));
    const big = { label: "Q8_0", bytes: 70_000_000_000, fit: "offload" as const, downloaded: false };
    const view = {
      ...hubView,
      entries: hubView.entries.map((e) => (e.model.id === "qwen3.8-27b"
        ? {
            ...e,
            quants: [e.quants[0], big],
            model: { ...e.model, gguf: { ...e.model.gguf, quants: [e.model.gguf.quants[0], { label: "Q8_0", bytes: big.bytes, files: [{ path: "Qwen3.8-27B-Q8_0.gguf", bytes: big.bytes }] }] } },
          }
        : e)),
    };
    vi.mocked(api.hubModels).mockResolvedValueOnce(view);
    render(<Discover />);
    const qwen = await card("Qwen3.8 27B");
    await userEvent.click(within(qwen).getByRole("button", { name: "Download Qwen3.8 27B Q8_0" }));
    let dialog = await screen.findByRole("dialog", { name: "CPU offload likely" });
    expect(dialog).toHaveTextContent("Qwen3.8 27B Q8_0 is 65.2 GiB. The GPU memory budget is 32.0 GiB. Part of the model may run on the CPU, slowing replies.");
    expect(dialog).toHaveTextContent("UD-Q4_K_XL from the same repository is 16.4 GiB and likely fits your GPU.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    // The smaller quant instead.
    await userEvent.click(within(qwen).getByRole("button", { name: "Download Qwen3.8 27B Q8_0" }));
    dialog = await screen.findByRole("dialog", { name: "CPU offload likely" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Download UD-Q4_K_XL instead" }));
    // The model, then its vision projector ("Include vision" is on by default).
    await waitFor(() => expect(api.downloadEnqueue).toHaveBeenCalledTimes(2));
    expect(api.downloadEnqueue).toHaveBeenCalledWith(expect.objectContaining({ path: "Qwen3.8-27B-UD-Q4_K_XL.gguf" }));
    expect(api.downloadEnqueue).toHaveBeenCalledWith(expect.objectContaining({ path: "mmproj-F16.gguf" }));
  });

  it("downloads a quant that fits at once, and asks when the drive is short of space", async () => {
    vi.mocked(api.downloadEnqueue).mockImplementation(async (req) => ({ ...f.downloadItems[0], id: "q1", repo: req.repo, path: req.path, state: "queued" }));
    const { unmount } = render(<Discover />);
    const qwen = await card("Qwen3.8 27B");
    // Without vision: the model file only.
    await userEvent.click(within(qwen).getByLabelText(/include vision/i));
    await userEvent.click(within(qwen).getByRole("button", { name: "Download Qwen3.8 27B UD-Q4_K_XL" }));
    await waitFor(() => expect(api.downloadEnqueue).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    unmount();
    vi.mocked(api.downloadEnqueue).mockClear();
    const home = (await api.appInfo()).home;
    const hw = await api.hardware();
    vi.mocked(api.hardware).mockResolvedValueOnce({ ...hw, disks: [{ name: "Data", mount: home, kind: "SSD", total_bytes: 500e9, available_bytes: 10 * 1024 ** 3 }] });
    render(<Discover />);
    const again = await card("Qwen3.8 27B");
    // The drive is read after the hardware.
    await waitFor(() => expect(api.appInfo).toHaveBeenCalled());
    await act(async () => {});
    await userEvent.click(within(again).getByRole("button", { name: "Download Qwen3.8 27B UD-Q4_K_XL" }));
    const dialog = await screen.findByRole("dialog", { name: "Not enough disk space" });
    expect(dialog).toHaveTextContent("It needs 17.3 GiB on C:/Users/me/Anvil, which has 10.0 GiB free, and Anvil keeps 2.0 GiB spare: the download will not start until there is room.");
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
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

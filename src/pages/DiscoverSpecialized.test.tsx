import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import type { DownloadItem } from "../lib/api";
import { specializedView } from "../test/fixtures";
import Discover from "./Discover";

const openSpecialized = async () => {
  render(<Discover />);
  await userEvent.click(screen.getByRole("button", { name: /specialized/i }));
};

const card = async (name: string) => {
  const heading = await screen.findByRole("heading", { name });
  return heading.closest("article") as HTMLElement;
};

const item = (id: string, path: string, state: DownloadItem["state"]): DownloadItem => ({
  id, repo: "Comfy-Org/z_image_turbo", path, dest: `C:/m/${path}`, sha256: null, total: 1, downloaded: 1, state, error: null,
  added_at: "2026-11-30T00:00:00Z", finished_at: null, speed_bps: 0, eta_s: null, connections: 1,
});

describe("Discover: specialized models", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps the general list by default and switches to specialized models", async () => {
    render(<Discover />);
    expect(await screen.findByRole("heading", { name: "Qwen3.8 27B" })).toBeInTheDocument();
    expect(api.specializedModels).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /specialized/i }));
    expect(await screen.findByRole("heading", { name: "Z-Image Turbo" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Qwen3.8 27B" })).not.toBeInTheDocument();
    // Grouped by category, with category headings.
    expect(screen.getByRole("heading", { name: "Images" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Documents & OCR" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /general/i }));
    expect(await screen.findByRole("heading", { name: "Qwen3.8 27B" })).toBeInTheDocument();
  });

  it("shows fit, license, how-to-run steps and popularity on each card", async () => {
    await openSpecialized();
    const z = await card("Z-Image Turbo");
    expect(within(z).getAllByText("Fits your GPU").length).toBeGreaterThan(0);
    expect(within(z).getByText("Commercial use OK")).toBeInTheDocument();
    expect(within(z).getByRole("group", { name: "How to run Z-Image Turbo" })).toHaveTextContent("ComfyUI");
    expect(within(z).getByRole("link", { name: /Hugging Face, as of 2026-11-30/ })).toHaveAttribute("href", "https://huggingface.co/Comfy-Org/z_image_turbo");
    expect(within(z).getByText(/About 16 GB of VRAM/)).toBeInTheDocument();

    // Non-commercial licenses are flagged with the license note and a link.
    const qwen = await card("Qwen-Image 2.1");
    expect(within(qwen).getByText("Non-commercial")).toBeInTheDocument();
    expect(within(qwen).getByText(/research and evaluation only/i)).toBeInTheDocument();
    expect(within(qwen).getByRole("link", { name: "Read the license" })).toBeInTheDocument();
    const flux = await card("FLUX.3 Image klein");
    expect(within(flux).getByText("Commercial use restricted")).toBeInTheDocument();
  });

  it("links instead of downloading gated repos and models with no file download", async () => {
    await openSpecialized();
    const flux = await card("FLUX.3 Image klein");
    expect(within(flux).queryByRole("button", { name: /^Download/ })).not.toBeInTheDocument();
    expect(within(flux).getByRole("link", { name: /Gated: get it on Hugging Face/ })).toHaveAttribute("href", "https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy");
    const florence = await card("Florence-2-large");
    expect(within(florence).getByText(/No single-file download/)).toBeInTheDocument();
    expect(within(florence).getByRole("link", { name: /Set it up with Python \(transformers\)/ })).toBeInTheDocument();
    // Already in the library.
    const ocr = await card("GLM-OCR");
    expect(within(ocr).getByText("Downloaded")).toBeInTheDocument();
  });

  it("queues every file of an option and marks it downloaded when the queue finishes", async () => {
    let push: ((items: DownloadItem[]) => void) | null = null;
    vi.mocked(api.onDownloads).mockImplementation(async (cb) => { push = cb; return () => {}; });
    vi.mocked(api.downloadEnqueue)
      .mockResolvedValueOnce(item("a", "z_image_turbo_bf16.safetensors", "queued"))
      .mockResolvedValueOnce(item("b", "qwen_3_4b.safetensors", "queued"))
      .mockResolvedValueOnce(item("c", "ae.safetensors", "queued"));
    await openSpecialized();
    const z = await card("Z-Image Turbo");
    await userEvent.click(within(z).getByRole("button", { name: "Download Z-Image Turbo ComfyUI bf16" }));
    expect(api.downloadEnqueue).toHaveBeenCalledTimes(3);
    expect(api.downloadEnqueue).toHaveBeenNthCalledWith(1, {
      repo: "Comfy-Org/z_image_turbo", path: "split_files/diffusion_models/z_image_turbo_bf16.safetensors", sha256: null, size: 12309866400,
    });
    expect(await within(z).findByText("Queued")).toBeInTheDocument();
    expect(screen.getByText(/Queued 3 files for Z-Image Turbo/)).toBeInTheDocument();
    push!([item("a", "x", "done"), item("b", "y", "done"), item("c", "z", "done")]);
    expect(await within(z).findByText("Downloaded")).toBeInTheDocument();
  });

  it("sends category and filters to specialized_models and refreshes the list", async () => {
    await openSpecialized();
    await card("Z-Image Turbo");
    await userEvent.click(screen.getByRole("button", { name: /Documents & OCR/ }));
    await waitFor(() => expect(api.specializedModels).toHaveBeenLastCalledWith(expect.objectContaining({ category: "documents" })));
    await userEvent.click(screen.getByRole("checkbox", { name: /fits my pc/i }));
    await waitFor(() => expect(api.specializedModels).toHaveBeenLastCalledWith(expect.objectContaining({ fits_only: true })));
    await userEvent.click(screen.getByRole("checkbox", { name: /commercial use ok/i }));
    await waitFor(() => expect(api.specializedModels).toHaveBeenLastCalledWith(expect.objectContaining({ commercial_only: true })));
    await userEvent.type(screen.getByRole("searchbox", { name: "Search specialized models" }), "ocr");
    await waitFor(() => expect(api.specializedModels).toHaveBeenLastCalledWith(expect.objectContaining({ query: "ocr" })));
    await userEvent.click(screen.getByRole("button", { name: "Refresh list" }));
    expect(api.specializedRefresh).toHaveBeenCalled();
    expect(await screen.findByText(/Specialized list 2026\.12\.01 \(41 models/)).toBeInTheDocument();
  });

  it("shows an empty state when nothing matches", async () => {
    vi.mocked(api.specializedModels).mockResolvedValue({ ...specializedView, entries: [] });
    await openSpecialized();
    expect(await screen.findByText(/no specialized models match/i)).toBeInTheDocument();
  });
});

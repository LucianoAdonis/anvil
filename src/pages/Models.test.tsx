import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockStorageApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), storageApi: mockStorageApi() };
});

import { api, storageApi } from "../lib/api";
import Models from "./Models";

describe("Models", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists library files, hiding vision projectors and extra shards", async () => {
    render(<Models />);
    expect(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf")).toBeInTheDocument();
    expect(screen.getByText("20.6 GiB")).toBeInTheDocument();
    expect(screen.queryByText("mmproj-F16.gguf")).not.toBeInTheDocument();
    expect(screen.queryByText("Big-Q8_0-00002-of-00002.gguf")).not.toBeInTheDocument();
  });

  it("opens a file: header details and a fit estimate", async () => {
    render(<Models />);
    await userEvent.click(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf"));
    expect(await screen.findByText(/qwen3moe/)).toBeInTheDocument();
    expect(api.ggufInfo).toHaveBeenCalledWith(expect.stringContaining("Qwen3.6-UD-Q4_K_XL.gguf"));
    await waitFor(() => expect(api.fitEstimate).toHaveBeenCalled());
    expect(await screen.findByText(/fits in VRAM/i)).toBeInTheDocument();
  });

  it("exposes a file to LM Studio", async () => {
    render(<Models />);
    await userEvent.click(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf"));
    await userEvent.click(await screen.findByRole("button", { name: /add to lm studio/i }));
    expect(api.modelExpose).toHaveBeenCalledWith(expect.stringContaining("Qwen3.6"), "lmstudio", false);
    expect(await screen.findByText(/hard link/i)).toBeInTheDocument();
  });

  it("searches Hugging Face and downloads a file", async () => {
    render(<Models />);
    // Click the Downloads tab first
    await userEvent.click(screen.getByRole("button", { name: "Downloads" }));
    const box = await screen.findByPlaceholderText(/search hugging face/i);
    await userEvent.type(box, "qwen3.6{Enter}");
    expect(api.hfSearch).toHaveBeenCalledWith("qwen3.6");
    await userEvent.click(await screen.findByText("unsloth/Qwen3.6-35B-A3B-GGUF"));
    expect(api.hfFiles).toHaveBeenCalledWith("unsloth/Qwen3.6-35B-A3B-GGUF");
    expect(await screen.findByText("UD-Q4_K_XL")).toBeInTheDocument();
    // Click the download button for the GGUF file (not the suggested model buttons)
    const dl = await screen.findAllByRole("button", { name: /Download Qwen3\.6-35B-A3B-UD-Q4_K_XL/i });
    expect(dl.length).toBeGreaterThan(0);
    await userEvent.click(dl[0]);
    expect(api.downloadEnqueue).toHaveBeenCalledWith({ repo: "unsloth/Qwen3.6-35B-A3B-GGUF", path: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", sha256: "abc", size: 22_100_000_000 });
  });

  it("suggests starter models with size, fit and a download button", async () => {
    render(<Models />);
    expect(await screen.findByRole("heading", { name: /suggested models/i })).toBeInTheDocument();
    expect(api.suggestedModels).toHaveBeenCalled();
    expect(await screen.findByText("Qwen3.5 9B")).toBeInTheDocument();
    expect(screen.getByText("5.3 GiB")).toBeInTheDocument();
    expect(screen.getByText(/fits your gpu/i)).toBeInTheDocument();
    expect(screen.getByText(/tight fit/i)).toBeInTheDocument();
    expect(screen.getByText(/too big for this pc/i)).toBeInTheDocument();
    expect(screen.getByText(/^downloaded$/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /download qwen3\.5 9b/i }));
    expect(api.downloadEnqueue).toHaveBeenCalledWith({ repo: "unsloth/Qwen3.5-9B-GGUF", path: "Qwen3.5-9B-Q4_K_M.gguf", sha256: null, size: 5_680_522_464 });
    expect(screen.queryByRole("button", { name: /download qwen3\.6 35b a3b/i })).not.toBeInTheDocument();
  });

  it("shows Hugging Face metadata for a library file from a known repo", async () => {
    render(<Models />);
    await userEvent.click(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf"));
    expect(api.hfModelInfo).toHaveBeenCalledWith("unsloth/Qwen3.6-GGUF");
    expect(await screen.findByText(/License apache-2\.0/)).toBeInTheDocument();
    expect(screen.getByText(/Base model: Qwen\/Qwen3\.6-35B-A3B/)).toBeInTheDocument();
  });

  it("has a Storage tab with shared storage", async () => {
    render(<Models />);
    await userEvent.click(screen.getByRole("button", { name: "Storage" }));
    expect(await screen.findByRole("heading", { name: /shared storage/i })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: /engine folders/i })).toBeInTheDocument();
    expect(api.libraryAdoptPlan).toHaveBeenCalled();
  });

  it("shows the download queue on the Downloads tab", async () => {
    render(<Models />);
    await userEvent.click(screen.getByRole("button", { name: "Downloads" }));
    expect(await screen.findByRole("group", { name: "Qwen3.5-9B-Q4_K_M.gguf" })).toBeInTheDocument();
    expect(api.downloadsList).toHaveBeenCalled();
  });
});

describe("Models storage hint", () => {
  it("warns on the Downloads tab when downloads land on a hard drive", async () => {
    vi.mocked(storageApi.hint).mockResolvedValueOnce({ level: "warn", drive_id: "disk0", title: "Downloads go to D: on a hard drive", detail: "Models load from the library, so the drive sets load time." });
    render(<Models />);
    await userEvent.click(await screen.findByRole("button", { name: "Downloads" }));
    expect(await screen.findByText(/Downloads go to D: on a hard drive/)).toBeInTheDocument();
  });
});

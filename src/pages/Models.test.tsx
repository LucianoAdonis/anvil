import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockStorageApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), storageApi: mockStorageApi() };
});

import { api, storageApi } from "../lib/api";
import * as f from "../test/fixtures";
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

  it("shows each model's disk and moves a model to another disk", async () => {
    vi.mocked(api.hardware).mockResolvedValueOnce({
      ...f.hardware,
      disks: [...f.hardware.disks, { name: "Big", mount: "E:\\", kind: "SSD", total_bytes: 4_000_000_000_000, available_bytes: 3_000_000_000_000 }],
    });
    render(<Models />);
    await userEvent.click(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf"));
    expect(await screen.findByTitle("On C:\\")).toHaveTextContent("C:");
    await userEvent.click(await screen.findByRole("button", { name: /move to another disk/i }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Move Qwen3.6-UD-Q4_K_XL.gguf");
    await waitFor(() => expect(api.libraryMovePlan).toHaveBeenCalledWith(expect.stringContaining("Qwen3.6-UD-Q4_K_XL.gguf"), "E:\\Anvil\\models"));
  });

  it("deletes a model after saying what it frees and what stops working", async () => {
    render(<Models />);
    await userEvent.click(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf"));
    await userEvent.click(await screen.findByRole("button", { name: /^delete$/i }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete Qwen3.6-UD-Q4_K_XL.gguf?");
    expect(await within(dialog).findByText(/Deletes 2 files and frees/)).toBeInTheDocument();
    expect(dialog).toHaveTextContent("LM Studio also had this model");
    expect(dialog).toHaveTextContent("Profile qwen-fast uses this model");
    expect(api.libraryRemove).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: /delete and free/i }));
    expect(api.libraryRemove).toHaveBeenCalledWith(expect.stringContaining("Qwen3.6-UD-Q4_K_XL.gguf"));
    expect(await screen.findByText(/Deleted Qwen3\.6-UD-Q4_K_XL\.gguf: .* freed\./)).toBeInTheDocument();
  });

  it("exposes a file to LM Studio", async () => {
    render(<Models />);
    await userEvent.click(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf"));
    await userEvent.click(await screen.findByRole("button", { name: /add to lm studio/i }));
    expect(api.modelExpose).toHaveBeenCalledWith(expect.stringContaining("Qwen3.6"), "lmstudio", false);
    expect(await screen.findByText(/hard link/i)).toBeInTheDocument();
  });

  it("searches Hugging Face and downloads a file", async () => {
    vi.mocked(api.downloadsList).mockResolvedValueOnce([]);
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

  it("asks before a file that spills to RAM, and offers the smaller quant that fits", async () => {
    render(<Models />);
    await userEvent.click(screen.getByRole("button", { name: "Downloads" }));
    await userEvent.type(await screen.findByPlaceholderText(/search hugging face/i), "qwen3.6{Enter}");
    await userEvent.click(await screen.findByText("unsloth/Qwen3.6-35B-A3B-GGUF"));
    expect(await screen.findByText("Needs RAM offload")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Download Qwen3.6-35B-A3B-Q8_0.gguf" }));
    const dialog = await screen.findByRole("dialog", { name: "Runs partly on the CPU" });
    expect(dialog).toHaveTextContent("Qwen3.6-35B-A3B-Q8_0.gguf is 34.5 GiB and this PC's GPU has 31.8 GiB of VRAM, so it runs partly on the CPU, slower.");
    expect(dialog).toHaveTextContent("UD-Q4_K_XL from the same repository is 20.6 GiB and fits your GPU.");
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Download UD-Q4_K_XL instead" }));
    expect(api.downloadEnqueue).toHaveBeenCalledTimes(1);
    expect(api.downloadEnqueue).toHaveBeenCalledWith({ repo: "unsloth/Qwen3.6-35B-A3B-GGUF", path: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", sha256: "abc", size: 22_100_000_000 });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks before a suggested model too big for this PC, and can be cancelled or confirmed", async () => {
    render(<Models />);
    await userEvent.click(await screen.findByRole("button", { name: /download huge model/i }));
    const dialog = await screen.findByRole("dialog", { name: "Too big for this PC" });
    expect(dialog).toHaveTextContent("Huge Model Q2_K is 186 GiB, more than this PC's 31.8 GiB of VRAM and 128 GiB of RAM can hold, so it will not run here.");
    // The repository's own file list offers a smaller quant once it is read.
    expect(api.hfFiles).toHaveBeenCalledWith("x/huge-GGUF");
    expect(await screen.findByRole("button", { name: "Download UD-Q4_K_XL instead" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /download huge model/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Download anyway" }));
    expect(api.downloadEnqueue).toHaveBeenCalledWith({ repo: "x/huge-GGUF", path: "huge.gguf", sha256: null, size: 200_000_000_000 });
  });

  it("asks when the file is larger than the free disk", async () => {
    vi.mocked(api.hardware).mockResolvedValueOnce({ ...f.hardware, disks: [{ ...f.hardware.disks[0], available_bytes: 6_000_000_000 }] });
    vi.mocked(api.downloadsList).mockResolvedValueOnce([]);
    render(<Models />);
    await waitFor(() => expect(api.appInfo).toHaveBeenCalled());
    await userEvent.click(await screen.findByRole("button", { name: /download qwen3\.5 9b/i }));
    const dialog = await screen.findByRole("dialog", { name: "Not enough disk space" });
    expect(dialog).toHaveTextContent("It needs 5.3 GiB on C:\\, which has 5.6 GiB free, and Anvil keeps 2.0 GiB spare: the download will not start until there is room.");
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("suggests starter models with size, fit and a download button", async () => {
    vi.mocked(api.downloadsList).mockResolvedValueOnce([]);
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

  it("marks files the download queue is still working on, and offers one row per split model", async () => {
    vi.mocked(api.hfFiles).mockResolvedValueOnce([
      ...f.hfFiles,
      { path: "Q8/Big-Q8_0-00001-of-00002.gguf", size: 40_000_000_000, sha256: "a1", quant: "Q8_0" },
      { path: "Q8/Big-Q8_0-00002-of-00002.gguf", size: 40_000_000_000, sha256: "a2", quant: "Q8_0" },
      { path: "mmproj-F16.gguf", size: 900_000_000, sha256: "p1", quant: null },
    ]);
    render(<Models />);
    await userEvent.click(screen.getByRole("button", { name: "Downloads" }));
    await userEvent.type(await screen.findByPlaceholderText(/search hugging face/i), "qwen3.6{Enter}");
    await userEvent.click(await screen.findByText("unsloth/Qwen3.6-35B-A3B-GGUF"));
    // The queue (fixtures) is downloading the UD-Q4_K_XL file.
    expect(await screen.findByText("Downloading")).toBeInTheDocument();
    expect(screen.getByText("2 parts")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download Q8/Big-Q8_0-00002-of-00002.gguf" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/include vision/i)).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Download Q8/Big-Q8_0-00001-of-00002.gguf" }));
    await userEvent.click(await screen.findByRole("button", { name: "Download anyway" }));
    await waitFor(() => expect(api.downloadEnqueue).toHaveBeenCalledTimes(3));
    expect(api.downloadEnqueue).toHaveBeenCalledWith({ repo: "unsloth/Qwen3.6-35B-A3B-GGUF", path: "Q8/Big-Q8_0-00002-of-00002.gguf", sha256: "a2", size: 40_000_000_000 });
    expect(api.downloadEnqueue).toHaveBeenCalledWith({ repo: "unsloth/Qwen3.6-35B-A3B-GGUF", path: "mmproj-F16.gguf", sha256: "p1", size: 900_000_000 });
  });

  it("flags a split model with missing parts and hides Run for it", async () => {
    vi.mocked(api.libraryScan).mockResolvedValueOnce([
      { path: "C:/m/u/r/Big-Q4_K_M-00001-of-00003.gguf", root: "C:/m", repo: "u/r", file_name: "Big-Q4_K_M-00001-of-00003.gguf", size: 10, mmproj: false, extra_shard: false, shards: 1, shards_expected: 3, model_size: 10 },
    ]);
    render(<Models />);
    expect(await screen.findByText("Incomplete: 1 of 3 parts")).toBeInTheDocument();
    await userEvent.click(screen.getByText("Big-Q4_K_M-00001-of-00003.gguf"));
    expect(await screen.findByRole("button", { name: "Download the missing parts" })).toBeInTheDocument();
    expect(screen.getByText(/cannot load/)).toBeInTheDocument();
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

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockStorageApi, mockEngineOpsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), storageApi: mockStorageApi(), engineOpsApi: mockEngineOpsApi() };
});

import { ExperienceProvider } from "../lib/experience";
import { deferred } from "../test/deferred";
import { api, storageApi, type FitEstimate, type GgufInfo, type HfModelInfo } from "../lib/api";
import * as f from "../test/fixtures";
import Models from "./Models";

describe("Models", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists library files, hiding vision projectors and extra shards", async () => {
    render(<Models />);
    const file = (await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf")).closest("button")!;
    expect(file.querySelector(".model-icon")).toHaveAttribute("data-family", "qwen");
    expect(file).toHaveAccessibleName(/Qwen3.6-UD-Q4_K_XL.gguf/);
    expect(screen.getByText("20.6 GiB")).toBeInTheDocument();
    expect(screen.queryByText("mmproj-F16.gguf")).not.toBeInTheDocument();
    expect(screen.queryByText("Big-Q8_0-00002-of-00002.gguf")).not.toBeInTheDocument();
  });

  it("uses the same family in the MLX library and the selected GGUF details", async () => {
    render(<Models />);
    const mlx = await screen.findByLabelText(f.mlxLocalModels[0].name);
    expect(mlx.querySelector(".model-icon")).toHaveAttribute("data-family", "qwen");
    await userEvent.click(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf"));
    expect(screen.getByLabelText("Model details").querySelector(".model-icon")).toHaveAttribute("data-family", "qwen");
  });

  it("focuses Run before metadata and keeps it in place when late details arrive", async () => {
    const gguf = deferred<GgufInfo>();
    const fit = deferred<FitEstimate>();
    const info = await api.ggufInfo("sample");
    vi.mocked(api.ggufInfo).mockReturnValueOnce(gguf.promise);
    vi.mocked(api.fitEstimate).mockReturnValueOnce(fit.promise);
    render(<main><Models /></main>);
    const main = screen.getByRole("main");
    main.scrollTop = 600;
    (await screen.findByRole("button", { name: /^Qwen3.6-UD/ })).focus();
    await userEvent.keyboard("{Enter}");
    const panel = screen.getByLabelText("Model details");
    const run = within(panel).getByRole("button", { name: /^Run / });
    expect(run).toHaveFocus();
    expect(main.scrollTop).toBe(0);
    expect(run).toHaveClass("btn-primary");
    const details = panel.querySelector("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(run.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => gguf.resolve(info));
    await act(async () => fit.resolve({ total_bytes: 1e9, kv_cache_bytes: 1e6, verdict: "does_not_fit", gpu_fraction: 0 }));
    expect(within(panel).getByRole("status")).toHaveTextContent("Likely too large");
    expect(run).toHaveFocus();
    expect(details).not.toHaveAttribute("open");
  });

  it("opens technical controls for experts and clears a superseded context estimate", async () => {
    vi.mocked(api.settingsGet).mockResolvedValueOnce({ ...f.settings, experience: "expert" });
    render(<ExperienceProvider><Models /></ExperienceProvider>);
    await userEvent.click(await screen.findByText(f.library[0].file_name));
    expect((await screen.findByText("Architecture")).closest("details")).toHaveAttribute("open");
    await screen.findByText(/likely fits in GPU memory/i);
    const old = deferred<FitEstimate>();
    vi.mocked(api.fitEstimate).mockReturnValueOnce(old.promise);
    await userEvent.click(screen.getByRole("button", { name: "8K" }));
    expect(screen.queryByText(/likely fits in GPU memory/i)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "128K" }));
    await act(async () => old.resolve({ total_bytes: 1e9, kv_cache_bytes: 1e6, verdict: "does_not_fit", gpu_fraction: 0 }));
    expect(await screen.findByText(/likely fits in GPU memory/i)).toBeInTheDocument();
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
    const repo = (await screen.findByText("unsloth/Qwen3.6-35B-A3B-GGUF")).closest("button")!;
    expect(repo.querySelector(".model-icon")).toHaveAttribute("data-family", "qwen");
    await userEvent.click(repo);
    expect(api.hfFiles).toHaveBeenCalledWith("unsloth/Qwen3.6-35B-A3B-GGUF");
    expect(await screen.findByText("UD-Q4_K_XL")).toBeInTheDocument();
    // Click the download button for the GGUF file (not the suggested model buttons)
    const dl = await screen.findAllByRole("button", { name: /Download Qwen3\.6-35B-A3B-UD-Q4_K_XL/i });
    expect(dl.length).toBeGreaterThan(0);
    await userEvent.click(dl[0]);
    expect(api.downloadEnqueue).toHaveBeenCalledWith({ repo: "unsloth/Qwen3.6-35B-A3B-GGUF", path: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", sha256: "abc", size: 22_100_000_000 });
  });

  it("asks before a file that spills to RAM, and offers the smaller quant that fits", async () => {
    vi.mocked(api.downloadsList).mockResolvedValueOnce([]);
    render(<Models />);
    await userEvent.click(screen.getByRole("button", { name: "Downloads" }));
    await userEvent.type(await screen.findByPlaceholderText(/search hugging face/i), "qwen3.6{Enter}");
    await userEvent.click(await screen.findByText("unsloth/Qwen3.6-35B-A3B-GGUF"));
    expect(await screen.findByText("CPU offload likely")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Download Qwen3.6-35B-A3B-Q8_0.gguf" }));
    const dialog = await screen.findByRole("dialog", { name: "CPU offload likely" });
    expect(dialog).toHaveTextContent("Qwen3.6-35B-A3B-Q8_0.gguf is 34.5 GiB. The GPU memory budget is 31.8 GiB. Part of the model may run on the CPU, slowing replies.");
    expect(dialog).toHaveTextContent("UD-Q4_K_XL from the same repository is 20.6 GiB and likely fits your GPU.");
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Download UD-Q4_K_XL instead" }));
    expect(api.downloadEnqueue).toHaveBeenCalledTimes(1);
    expect(api.downloadEnqueue).toHaveBeenCalledWith({ repo: "unsloth/Qwen3.6-35B-A3B-GGUF", path: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", sha256: "abc", size: 22_100_000_000 });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks before a suggested model too big for this PC, and can be cancelled or confirmed", async () => {
    render(<Models />);
    await userEvent.click(await screen.findByRole("button", { name: /download huge model/i }));
    const dialog = await screen.findByRole("dialog", { name: "Likely too large" });
    expect(dialog).toHaveTextContent("Huge Model Q2_K is 186 GiB. That exceeds the estimated limit of 31.8 GiB for the GPU plus 70% of 128 GiB RAM.");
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
    expect(screen.getByText(/likely fits gpu/i)).toBeInTheDocument();
    expect(screen.getByText(/tight fit/i)).toBeInTheDocument();
    expect(screen.getByText(/likely too large/i)).toBeInTheDocument();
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

  it("keeps the second selection when the previous metadata lookup fails late", async () => {
    const first = f.library[0];
    const next = { ...first, path: "/library/second.gguf", file_name: "second.gguf" };
    vi.mocked(api.libraryScan).mockResolvedValueOnce([first, next]);
    const late = deferred<HfModelInfo>();
    vi.mocked(api.hfModelInfo).mockReturnValueOnce(late.promise);
    render(<Models />);
    await userEvent.click(await screen.findByText(first.file_name));
    await userEvent.click(screen.getByText("Model details and memory estimate"));
    await userEvent.click(screen.getByRole("button", { name: "Look up on Hugging Face" }));
    await userEvent.click(screen.getByText(next.file_name));
    expect(screen.getByRole("button", { name: "Run second.gguf" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Look up on Hugging Face" }));
    await screen.findByText(/License apache-2/);
    screen.getByRole("button", { name: "Run second.gguf" }).focus();
    await act(async () => late.reject(new Error("Offline")));
    expect(screen.getByText(/License apache-2/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run second.gguf" })).toHaveFocus();
  });

  it("looks up a library file on Hugging Face only when explicitly requested", async () => {
    render(<Models />);
    await userEvent.click(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf"));
    expect(api.hfModelInfo).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText("Model details and memory estimate"));
    expect(screen.getByText(/Send unsloth\/Qwen3\.6-GGUF/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Look up on Hugging Face" }));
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

  it("opens transfer review from a manual folder check without changing the queue", async () => {
    render(<Models />);
    await userEvent.click(screen.getByRole("button", { name: "Storage" }));
    expect(api.modelMaintenance).not.toHaveBeenCalled();
    const card = within(await screen.findByRole("region", { name: "Model folder check" }));
    await userEvent.click(card.getByRole("button", { name: "Choose a folder" }));
    await userEvent.selectOptions(card.getByLabelText("Model folder"), f.maintenance(null).roots[0]);
    await userEvent.click(card.getByRole("button", { name: "Check folder" }));
    await userEvent.click(card.getByRole("button", { name: "Review downloads" }));
    expect(await screen.findByRole("group", { name: "Qwen3.5-9B-Q4_K_M.gguf" })).toBeVisible();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    expect(api.hfModelInfo).not.toHaveBeenCalled();
    expect(api.libraryDedupe).not.toHaveBeenCalled();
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

  it("downloads from a gated repository after signing in to Hugging Face", async () => {
    vi.mocked(api.downloadsList).mockResolvedValueOnce([]);
    vi.mocked(api.hfModelInfo).mockResolvedValueOnce({ ...(await api.hfModelInfo("x")), gated: true });
    vi.mocked(api.hfTokenSet).mockRejectedValueOnce("Hugging Face does not accept this token.");
    render(<Models />);
    await userEvent.click(screen.getByRole("button", { name: "Downloads" }));
    await userEvent.type(await screen.findByPlaceholderText(/search hugging face/i), "qwen{Enter}");
    await userEvent.click(await screen.findByText(f.hfModels[0].id));
    expect(await screen.findByText(/This repository is gated/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Download Qwen3\.6-35B-A3B-UD-Q4_K_XL/ })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const dialog = screen.getByRole("dialog", { name: "Sign in to Hugging Face" });
    await userEvent.type(within(dialog).getByLabelText("Access token"), "hf_wrong");
    await userEvent.click(within(dialog).getByRole("button", { name: "Sign in" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("does not accept this token");

    vi.mocked(api.hfToken).mockResolvedValueOnce({ endpoint: "https://huggingface.co", backend: "keychain", hint: "...a1b2" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Sign in" }));
    expect((await screen.findAllByRole("button", { name: /^Download Qwen3\.6-35B-A3B-UD-Q4_K_XL/ })).length).toBeGreaterThan(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

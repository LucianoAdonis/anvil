import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockStorageApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), storageApi: mockStorageApi() };
});

import { api, storageApi } from "../lib/api";
import Hardware from "./Hardware";
import { previewCheck } from "../lib/previewCheck";
import type { HardwareReading } from "../lib/api";
import { gbps, linkLabel, loadTime } from "../components/storage/StorageSection";
import * as f from "../test/fixtures";

describe("Hardware", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows CPU, memory, GPU and the storage section", async () => {
    render(<Hardware />);
    expect((await screen.findAllByText(/Ryzen 9 9950X3D/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/16 cores/).length).toBeGreaterThan(0);
    // Memory is shown in GiB, the one unit the app uses for files, VRAM and RAM.
    expect(screen.getByText("Memory", { selector: ".stat-top" }).closest(".stat")).toHaveTextContent(/128 GiB/);
    expect(screen.getByRole("heading", { name: "NVIDIA GeForce RTX 5090" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "NVIDIA GeForce RTX 5090" }).closest(".card")).toHaveTextContent(/2\.0 GiB used of 31\.8 GiB/);
    expect(screen.getByText(/621\.01/)).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Storage" })).toBeInTheDocument();
  });

  it("distinguishes same-name adapters by system position and capacity", async () => {
    const gpu = { ...f.hardware.gpus[0], name: "Twin GPU", vram_total_mb: 8192 };
    vi.mocked(api.hardware).mockResolvedValueOnce({ ...f.hardware, gpus: [gpu, { ...gpu, vram_total_mb: 16384 }] });
    const reading = previewCheck({ action: "read", programs: false }) as HardwareReading;
    reading.cards = [gpu.name, gpu.name];
    reading.snapshot.adapters = [8192, 16384].map((size) => ({
      ...reading.snapshot.adapters[0], total_mib: size, free_mib: size / 2,
    }));
    vi.mocked(api.hardwareReading).mockResolvedValueOnce(reading);
    render(<Hardware />);
    expect(await screen.findByRole("heading", { name: "Twin GPU (adapter 1)" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Twin GPU (adapter 2)" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Take reading" }));
    const adapter = await screen.findByLabelText("Adapter to check");
    expect(adapter).toHaveTextContent("1 · Twin GPU · 8.0 GiB");
    expect(adapter).toHaveTextContent("2 · Twin GPU · 16.0 GiB");
    await userEvent.selectOptions(adapter, "1");
    await waitFor(() => expect(within(screen.getByRole("table", { name: "Resource comparison" })).getByRole("row", { name: /Free VRAM/ })).toHaveTextContent("8 GiB"));
  });

  it("keeps local readings visible if a later hardware refresh fails", async () => {
    render(<Hardware />);
    const checks = within(await screen.findByRole("region", { name: "Benchmark conditions" }));
    expect(api.hardwareReading).not.toHaveBeenCalled();
    await userEvent.click(checks.getByRole("button", { name: "Take reading" }));
    await checks.findByRole("table", { name: "Resource comparison" });
    vi.mocked(api.hardware).mockRejectedValueOnce(new Error("device unavailable"));
    await userEvent.click(screen.getAllByRole("button", { name: "Refresh" })[0]);
    expect(await screen.findByText(/Previous hardware details/i)).toBeVisible();
    expect(screen.getByRole("table", { name: "Resource comparison" })).toBeVisible();
    expect(api.hardwareReading).toHaveBeenCalledOnce();
  });

  it("distinguishes shared memory caps and missing GPU totals from dedicated free memory", async () => {
    vi.mocked(api.hardware).mockResolvedValueOnce({ ...f.hardwareMac, gpus: [...f.hardwareMac.gpus, {
      ...f.hardware.gpus[0], name: "Unknown capacity", vram_total_mb: 0,
    }] });
    render(<Hardware />);
    expect(await screen.findByText("Shared RAM budget")).toBeVisible();
    const card = screen.getByRole("heading", { name: "Unknown capacity" }).closest(".card")!;
    expect(card).toHaveTextContent("Capacity unavailable");
    expect(card).not.toHaveTextContent("GiB used of 0.0");
  });

  it("shows the upgrade advisor with evidence, and the memory modules it read", async () => {
    render(<Hardware />);
    const advisor = await screen.findByRole("region", { name: "Upgrade advisor" });
    const ram = await within(advisor).findByRole("listitem", { name: "RAM runs below its rated speed" });
    expect(within(ram).getByText("Rule of thumb")).toBeInTheDocument();
    expect(within(ram).getByText(/Enable XMP/)).toBeInTheDocument();
    const offload = within(advisor).getByRole("listitem", { name: "Your largest model runs partly from RAM" });
    expect(within(offload).getByText("Measured")).toBeInTheDocument();
    expect(within(offload).getByText(/50\.4 tok\/s/)).toBeInTheDocument();
    expect(within(advisor).getByText(/Checked against Big-Q8_0/)).toBeInTheDocument();
    const table = within(advisor).getByRole("table", { name: "Memory modules" });
    expect(within(table).getAllByText("F5-6000J3038F16G")).toHaveLength(4);
    expect(within(table).getAllByText(/XMP\/EXPO 6000/)).toHaveLength(4);
  });

  it("shows the PC as a parts list when WebGL is missing (jsdom)", async () => {
    render(<Hardware />);
    const view = await screen.findByRole("region", { name: "This PC" });
    expect(within(view).getByText(/3D needs WebGL/)).toBeInTheDocument();
    const list = within(view).getByRole("list", { name: "Parts of this PC" });
    expect(within(list).getAllByText("DIMM_A1").length).toBeGreaterThan(0);
    expect(within(list).getByText("NVIDIA GeForce RTX 5090")).toBeInTheDocument();
    expect(within(list).getAllByText("See advisor").length).toBeGreaterThan(0);
  });

  it("keeps the page usable when the advisor fails", async () => {
    vi.mocked(api.hardwareAdvice).mockRejectedValueOnce("powershell missing");
    render(<Hardware />);
    expect(await screen.findByText(/Could not read memory and power details: powershell missing/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "NVIDIA GeForce RTX 5090" })).toBeInTheDocument();
  });

  it("shows a message while reading and on error", async () => {
    vi.mocked(api.hardware).mockRejectedValueOnce("nvidia-smi failed");
    render(<Hardware />);
    expect(screen.getByText(/reading/i)).toBeInTheDocument();
    expect(await screen.findByText(/nvidia-smi failed/)).toBeInTheDocument();
  });
});

describe("Storage section", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows each drive with its link, likely lanes and measured speed", async () => {
    render(<Hardware />);
    const c = await screen.findByLabelText("Drive C:");
    expect(within(c).getByText("PCIe 5.0 x4")).toBeInTheDocument();
    expect(within(c).getByText("Likely CPU lanes")).toBeInTheDocument();
    expect(within(c).getByText("Best for models")).toBeInTheDocument();
    expect(within(c).getByText("10.4 GB/s")).toBeInTheDocument();
    const e = screen.getByLabelText("Drive E:");
    expect(within(e).getByText("Likely chipset lanes")).toBeInTheDocument();
    expect(within(e).getByText(/Shares the chipset uplink with 6 devices/)).toBeInTheDocument();
    const d = screen.getByLabelText("Drive D:");
    expect(within(d).getByText("SMR suspected")).toBeInTheDocument();
    // Advice and the load-time table.
    expect(screen.getByText(/Keep models on C:/)).toBeInTheDocument();
    expect(screen.getByText(/Do not keep models on D:/)).toBeInTheDocument();
    expect(screen.getByText(/Expected load time per model and drive/)).toBeInTheDocument();
  });

  it("runs a read test and asks before a write test on a hard drive", async () => {
    render(<Hardware />);
    const c = await screen.findByLabelText("Drive C:");
    await userEvent.click(within(c).getByRole("button", { name: /Test read/ }));
    await waitFor(() => expect(storageApi.speedTest).toHaveBeenCalledWith("disk1", "read", false));

    const d = screen.getByLabelText("Drive D:");
    await userEvent.click(within(d).getByRole("button", { name: /Test write/ }));
    expect(storageApi.speedTest).toHaveBeenCalledTimes(1);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/hard drive/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /Write and delete 1 GB/ }));
    await waitFor(() => expect(storageApi.speedTest).toHaveBeenCalledWith("disk0", "write", true));
  });

  it("shows the move plan steps without moving anything", async () => {
    render(<Hardware />);
    const e = await screen.findByLabelText("Drive E:");
    await userEvent.click(within(e).getByRole("button", { name: /Move library here/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/This drive is slower/)).toBeInTheDocument();
    expect(within(dialog).getByText(/robocopy/)).toBeInTheDocument();
    expect(within(dialog).getByText(/does not move files/)).toBeInTheDocument();
  });

  it("reports errors from a speed test", async () => {
    vi.mocked(storageApi.speedTest).mockRejectedValueOnce("no model file of at least 512 MB on this drive");
    render(<Hardware />);
    const e = await screen.findByLabelText("Drive E:");
    await userEvent.click(within(e).getByRole("button", { name: /Test read/ }));
    expect(await screen.findByText(/no model file/)).toBeInTheDocument();
  });

  it("formats speeds, links and load times", () => {
    expect(gbps(10359.6)).toBe("10.4 GB/s");
    expect(gbps(180)).toBe("180 MB/s");
    expect(loadTime(11.24)).toBe("11 s");
    expect(loadTime(570)).toBe("9.5 min");
    expect(loadTime(4.25)).toBe("4.3 s");
    const kingston = f.storageView.drives.find((d) => d.id === "disk1")!;
    expect(linkLabel(kingston)).toEqual({ text: "PCIe 5.0 x4", below: false, max: "PCIe 5.0 x4" });
    expect(linkLabel({ ...kingston, link: { current_gen: 4, current_width: 4, max_gen: 5, max_width: 4 } })?.below).toBe(true);
    expect(linkLabel({ ...kingston, link: null })).toBeNull();
  });
});

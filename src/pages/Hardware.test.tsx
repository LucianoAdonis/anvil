import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockStorageApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), storageApi: mockStorageApi() };
});

import { api, storageApi } from "../lib/api";
import Hardware from "./Hardware";
import { gbps, linkLabel, loadTime } from "../components/storage/StorageSection";
import * as f from "../test/fixtures";

describe("Hardware", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows CPU, memory, GPU and the storage section", async () => {
    render(<Hardware />);
    expect(await screen.findByText(/Ryzen 9 9950X3D/)).toBeInTheDocument();
    expect(screen.getByText(/16 cores/)).toBeInTheDocument();
    expect(screen.getByText(/137 GB/)).toBeInTheDocument();
    expect(screen.getByText("NVIDIA GeForce RTX 5090")).toBeInTheDocument();
    expect(screen.getByText(/32607 MiB/)).toBeInTheDocument();
    expect(screen.getByText(/621\.01/)).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Storage" })).toBeInTheDocument();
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

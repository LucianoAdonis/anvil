import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockStorageApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), storageApi: mockStorageApi() };
});

import { api, type Disk, type JobDoneEvent, type JobProgressEvent } from "../../lib/api";
import * as f from "../../test/fixtures";
import MoveModel, { defaultFolder, diskLabel, moveTargets } from "./MoveModel";

const disks: Disk[] = [
  { name: "Kingston", mount: "C:\\", kind: "SSD", total_bytes: 1_000_000_000_000, available_bytes: 30_000_000_000 },
  { name: "Big", mount: "E:\\", kind: "SSD", total_bytes: 4_000_000_000_000, available_bytes: 3_000_000_000_000 },
];
const lib = "C:\\Users\\me\\Anvil\\models";

describe("move helpers", () => {
  it("suggests <disk>\\Anvil\\models, or the library on its own disk", () => {
    expect(defaultFolder(disks[1], lib, disks)).toBe("E:\\Anvil\\models");
    expect(defaultFolder(disks[0], lib, disks)).toBe(lib);
    const mac: Disk[] = [
      { name: "Macintosh HD", mount: "/", kind: "SSD", total_bytes: 1, available_bytes: 1 },
      { name: "T7", mount: "/Volumes/T7", kind: "SSD", total_bytes: 1, available_bytes: 1 },
      { name: "Data", mount: "/System/Volumes/Data", kind: "SSD", total_bytes: 1, available_bytes: 1 },
    ];
    expect(moveTargets(mac).map((d) => d.mount)).toEqual(["/", "/Volumes/T7"]);
    expect(defaultFolder(mac[1], "/Users/me/.anvil/models", mac)).toBe("/Volumes/T7/Anvil/models");
    expect(diskLabel(disks[1])).toBe("E:");
    expect(diskLabel(mac[1])).toBe("T7");
  });
});

describe("MoveModel", () => {
  beforeEach(() => vi.clearAllMocks());

  it("plans a move to the disk with the most room, then moves and reports", async () => {
    let done: ((e: JobDoneEvent) => void) | null = null;
    let progress: ((e: JobProgressEvent<unknown>) => void) | null = null;
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => { done = cb; return () => {}; });
    vi.mocked(api.onJobProgress).mockImplementation(async (cb) => { progress = cb as typeof progress; return () => {}; });
    const onMoved = vi.fn();
    render(<MoveModel file={f.library[0]} disks={disks} libraryDir={lib} onClose={() => {}} onMoved={onMoved} />);

    expect(screen.getByDisplayValue("E:\\Anvil\\models")).toBeInTheDocument();
    await waitFor(() => expect(api.libraryMovePlan).toHaveBeenCalledWith(f.library[0].path, "E:\\Anvil\\models"));
    expect(await screen.findByText(/frees 20\.5 GiB on C:/)).toBeInTheDocument();
    expect(screen.getByText(/adds E:\\Anvil\\models to its model folders/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^move 20\.5 gib/i }));
    expect(api.libraryMove).toHaveBeenCalledWith(f.library[0].path, "E:\\Anvil\\models");
    await waitFor(() => expect(screen.getByRole("button", { name: /stop/i })).toBeInTheDocument());
    act(() => progress!({ job: 7, kind: "move", data: { done: 11_000_000_000, total: 22_000_000_000, file: "Qwen3.6-UD-Q4_K_XL.gguf" } }));
    expect(screen.getByRole("progressbar", { name: /moving the model/i })).toHaveAttribute("aria-valuenow", "50");

    const outcome = { moved: [], new_path: "E:\\Anvil\\models\\unsloth\\Qwen3.6-GGUF\\Qwen3.6-UD-Q4_K_XL.gguf", left_behind: [], profiles_updated: ["qwen"], folder_added: true };
    act(() => done!({ job: 7, kind: "move", ok: true, message: "done", value: JSON.stringify(outcome) }));
    expect(onMoved).toHaveBeenCalledWith(outcome);
  });

  it("refuses a disk without room", async () => {
    render(<MoveModel file={f.library[0]} disks={[disks[1], { ...disks[0], mount: "D:\\", available_bytes: 1_000 }]} libraryDir={lib} onClose={() => {}} onMoved={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: /^D:/ }));
    expect(await screen.findByText(/D: has 1000 B free/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^move/i })).toBeDisabled();
  });

  it("a stopped move says the model stayed", async () => {
    let done: ((e: JobDoneEvent) => void) | null = null;
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => { done = cb; return () => {}; });
    render(<MoveModel file={f.library[0]} disks={disks} libraryDir={lib} onClose={() => {}} onMoved={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: /^move 20/i }));
    await userEvent.click(await screen.findByRole("button", { name: /stop/i }));
    expect(api.jobCancel).toHaveBeenCalledWith(7);
    act(() => done!({ job: 7, kind: "move", ok: false, message: "stopped", value: null }));
    expect(await screen.findByText(/still where it was/)).toBeInTheDocument();
  });
});

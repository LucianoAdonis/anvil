import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockStorageApi, mockEngineOpsApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), storageApi: mockStorageApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, type HfFile, type LibraryFile } from "../../lib/api";
import { GIB } from "../../lib/format";
import { deferred } from "../../test/deferred";
import { hardware, hfModels, library } from "../../test/fixtures";
import Models from "../../pages/Models";

const repo = hfModels[0].id;
const remote = (path: string, size = GIB): HfFile => ({ path, size, quant: "Q8_0", sha256: "abc" });
const local = (file: HfFile, extras: Partial<LibraryFile> = {}): LibraryFile => {
  const file_name = file.path.split("/").pop()!;
  const root = library[0].root;
  return { ...library[0], file_name, root, path: `${root}/${repo}/${file_name}`, size: file.size, repo, ...extras };
};
const m = remote("Beta-Q8_0.gguf", 8 * GIB);
const one = remote("Q8/Beta-Q8_0-00001-of-00002.gguf", 8 * GIB);
const two = remote("Q8/Beta-Q8_0-00002-of-00002.gguf", 4 * GIB);
const vision = remote("mmproj-F16.gguf", GIB);

async function browse(files: LibraryFile[], available: HfFile[]) {
  vi.mocked(api.libraryScan).mockResolvedValueOnce(files);
  vi.mocked(api.hfFiles).mockResolvedValueOnce(available);
  vi.mocked(api.downloadsList).mockResolvedValueOnce([]);
  render(<Models />);
  await userEvent.click(screen.getByRole("button", { name: "Downloads" }));
  await userEvent.type(screen.getByRole("searchbox"), "beta{Enter}");
  await userEvent.click(await screen.findByText(repo));
  return within(await screen.findByRole("table"));
}

describe("download choices against the local library", () => {
  beforeEach(() => vi.clearAllMocks());

  it("opens the same local filename instead of queuing a duplicate and identifies an existing size conflict", async () => {
    const conflict = remote("Beta-Q4_0.gguf");
    const table = await browse([local(m), local(conflict, { size: 123 })], [m, conflict]);
    expect(table.queryByRole("button", { name: "Download " + m.path })).toBeNull();
    expect(table.getByText("Different size on disk")).toBeVisible();
    await userEvent.click(table.getByRole("button", { name: "Open " + m.path + " in Library" }));
    expect(await screen.findByRole("button", { name: "Run " + m.path })).toBeVisible();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("ignores an unrelated repository instead of matching by name alone", async () => {
    const table = await browse([local(m, { repo: "different/repo", path: "/different/repo/" + m.path })], [m]);
    expect(table.getByRole("button", { name: "Download " + m.path })).toBeEnabled();
    expect(table.queryByText("Different size on disk")).toBeNull();
  });

  it("offers only the remaining destination parts with the real disk cost and keeps the full model size", async () => {
    vi.mocked(api.hardware).mockResolvedValueOnce({ ...hardware, disks: [{ ...hardware.disks[0], available_bytes: 7 * GIB }] });
    const table = await browse([local(one, { shards: 1, shards_expected: 2 })], [one, two, vision]);
    expect(table.getByText("12.0 GiB")).toBeVisible();
    expect(table.getByText("5.0 GiB to download")).toBeVisible();
    await userEvent.click(table.getByRole("button", { name: "Download missing parts for " + one.path }));
    expect(api.downloadEnqueue).toHaveBeenCalledTimes(2);
    expect(api.downloadEnqueue).toHaveBeenCalledWith(expect.objectContaining({ path: two.path }));
    expect(api.downloadEnqueue).toHaveBeenCalledWith(expect.objectContaining({ path: vision.path }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("counts new vision data in the disk warning and removes it when unchecked", async () => {
    vi.mocked(api.hardware).mockResolvedValueOnce({ ...hardware, disks: [{ ...hardware.disks[0], available_bytes: 10 * GIB }] });
    const table = await browse([], [m, vision]);
    const download = table.getByRole("button", { name: "Download " + m.path });
    await userEvent.click(download);
    const dialog = await screen.findByRole("dialog", { name: "Not enough disk space" });
    expect(dialog).toHaveTextContent("9.0 GiB");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByLabelText(/include vision/i));
    await userEvent.click(download);
    expect(api.downloadEnqueue).toHaveBeenCalledTimes(1);
    expect(api.downloadEnqueue).toHaveBeenCalledWith(expect.objectContaining({ path: m.path }));
  });

  it("separates different split counts and offers no download or smaller-quant shortcut for an incomplete set", async () => {
    const wrong = remote("Q8/Beta-Q8_0-00002-of-00003.gguf", 2 * GIB);
    const huge = remote("Huge.gguf", 200 * GIB);
    const table = await browse([], [one, wrong, huge]);
    expect(table.getByText("1 of 2 parts listed")).toBeVisible();
    expect(table.getByText("1 of 3 parts listed")).toBeVisible();
    expect(table.getAllByRole("button", { name: /^Download/ })).toHaveLength(1);
    await userEvent.click(table.getByRole("button", { name: "Download Huge.gguf" }));
    expect(await screen.findByRole("dialog")).toBeVisible();
    expect(screen.queryByRole("button", { name: /instead/ })).toBeNull();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("repairs a split only against a complete listing and ignores copies of missing parts in other roots", async () => {
    const first = local(one, { shards: 1, shards_expected: 2 });
    const second = local(two, { extra_shard: true, path: "/other/" + two.path, root: "/other" });
    vi.mocked(api.libraryScan).mockResolvedValueOnce([first, second]);
    vi.mocked(api.hfFiles).mockResolvedValueOnce([one]).mockResolvedValueOnce([one, two]);
    render(<Models />);
    await userEvent.click(await screen.findByText(first.file_name));
    const repair = screen.getByRole("button", { name: "Download the missing parts" });
    await userEvent.click(repair);
    expect(await screen.findByText(/complete set of parts/i)).toBeVisible();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    await userEvent.click(repair);
    expect(api.downloadEnqueue).toHaveBeenCalledOnce();
    expect(api.downloadEnqueue).toHaveBeenCalledWith(expect.objectContaining({ path: two.path }));
  });

  it("does not offer a smaller model that is already in the queue", async () => {
    render(<Models />);
    await userEvent.click(screen.getByRole("button", { name: "Downloads" }));
    await userEvent.type(screen.getByRole("searchbox"), "qwen{Enter}");
    await userEvent.click(await screen.findByText(repo));
    await userEvent.click(await screen.findByRole("button", { name: /Download .*Q8_0.gguf/ }));
    expect(await screen.findByRole("dialog")).toBeVisible();
    expect(screen.queryByRole("button", { name: /instead/ })).toBeNull();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("discards stale repository files and clears old download actions while the next list loads", async () => {
    const late = deferred<HfFile[]>();
    vi.mocked(api.hfSearch).mockResolvedValueOnce([hfModels[0], { ...hfModels[0], id: "new/repo" }]);
    vi.mocked(api.hfFiles).mockReturnValueOnce(late.promise).mockResolvedValueOnce([m]);
    render(<Models />);
    await userEvent.click(screen.getByRole("button", { name: "Downloads" }));
    await userEvent.type(screen.getByRole("searchbox"), "beta{Enter}");
    await userEvent.click(await screen.findByText(repo));
    await userEvent.click(await screen.findByText("new/repo"));
    await act(async () => late.resolve([one, two]));
    expect(await screen.findByRole("button", { name: "Download " + m.path })).toBeEnabled();
    expect(screen.queryByText(one.path)).toBeNull();
    expect(screen.getByText("Models in new/repo")).toBeVisible();
  });
});

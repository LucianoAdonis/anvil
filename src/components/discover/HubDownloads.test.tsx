import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { api, type DownloadItem } from "../../lib/api";
import { deferred } from "../../test/deferred";
import { downloadItems, hubView } from "../../test/fixtures";
import Discover from "../../pages/Discover";
import { DISK_RESERVE, downloadWarning } from "../library/downloadCheck";

vi.mock("../../lib/api", async orig => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

const listing = hubView.entries[0];
const files = listing.model.gguf;
const file = files.quants[0].files[0];
const button = "Download Qwen3.8 27B UD-Q4_K_XL";
const run = "Run Qwen3.8 27B UD-Q4_K_XL";
const job = (state: DownloadItem["state"], id = "model") => ({
  ...downloadItems[0], id, state, repo: files.repo, path: file.path, total: file.bytes,
});
const setup = async (vision = false) => {
  render(<Discover />);
  const heading = await screen.findByRole("heading", { name: listing.model.name });
  if (!vision) fireEvent.click(screen.getByLabelText(/Include vision/));
  const card = within(heading.closest("article")!);
  fireEvent.click(card.getByRole("button", { name: button }));
  return card;
};

describe("Discover queue checks", () => {
  let update: (items: DownloadItem[]) => void;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.onDownloads).mockImplementation(async cb => { update = cb; return () => { /* detached */ }; });
  });

  it("counts the selected projector for the disk limit and the smaller alternative", () => {
    const extra = files.mmproj!.bytes;
    const disk = { name: "Data", mount: "/", kind: "SSD", total_bytes: 100e9, available_bytes: file.bytes + extra + DISK_RESERVE - 1 };
    const base = { name: "Sample", bytes: file.bytes, disk, fit: "fits" as const, budget: null };
    expect(downloadWarning(base)).toBeNull();
    const warning = downloadWarning({ ...base, extraDiskBytes: extra });
    expect(warning?.title).toBe("Not enough disk space");
    expect(warning?.reasons.join(" ")).toMatch(/17.3 GiB.*vision projector/);
    const option = { label: "Q4", key: "Q4", bytes: file.bytes, fit: "fits" as const };
    const bigger = { ...base, bytes: file.bytes * 2, extraDiskBytes: extra, others: [option] };
    expect(downloadWarning(bigger)?.smaller).toBeNull();
    disk.available_bytes++;
    expect(downloadWarning(bigger)?.smaller).toEqual(option);
  });

  it("accounts for existing parts and additional projector space together", () => {
    const transferBytes = 2e9;
    const extraDiskBytes = 1e9;
    const disk = { name: "Data", mount: "/", kind: "SSD", total_bytes: 100e9, available_bytes: transferBytes + extraDiskBytes + DISK_RESERVE };
    const offer = { name: "Sample", bytes: 15e9, transferBytes, extraDiskBytes, disk, fit: "fits" as const, budget: null };
    expect(downloadWarning(offer)).toBeNull();
    disk.available_bytes--;
    expect(downloadWarning(offer)?.title).toBe("Not enough disk space");
    expect(downloadWarning({ ...offer, extraDiskBytes: 0 })).toBeNull();
  });

  it("locks an adding package and observes completion events that race enqueue", async () => {
    const pending = deferred<DownloadItem>();
    vi.mocked(api.downloadEnqueue).mockReturnValueOnce(pending.promise);
    const card = await setup();
    expect(card.getByText("Adding to queue")).toBeVisible();
    expect(card.queryByRole("button", { name: button })).toBeNull();
    act(() => update([job("done")]));
    await act(async () => pending.resolve(job("queued")));
    expect(card.getByText("Downloaded")).toBeVisible();
    expect(card.queryByRole("button", { name: run })).toBeNull();
    const checked = structuredClone(hubView);
    checked.entries[0].quants[0].downloaded = true;
    vi.mocked(api.hubModels).mockResolvedValueOnce(checked);
    fireEvent.click(card.getByRole("button", { name: "Rescan to verify" }));
    expect(await screen.findByRole("button", { name: run })).toBeVisible();
    expect(api.hubRefresh).not.toHaveBeenCalled();
  });

  it("follows a verified paused queue item and requires completion before reporting success", async () => {
    vi.mocked(api.downloadEnqueue).mockRejectedValueOnce(new Error("already in the download queue"));
    vi.mocked(api.downloadsList).mockResolvedValueOnce([job("paused")]);
    const card = await setup();
    expect(await card.findByText("Paused")).toBeVisible();
    act(() => update([job("running")]));
    expect(card.getByText("Downloading")).toBeVisible();
    act(() => update([job("done")]));
    expect(card.getByText("Downloaded")).toBeVisible();
    expect(card.queryByRole("button", { name: run })).toBeNull();
  });

  it.each(["library", "download queue"])("does not mistake an unverified %s duplicate for a completed package", async source => {
    vi.mocked(api.downloadEnqueue).mockRejectedValueOnce(new Error(`/private/path is already in the ${source}`));
    if (source === "download queue") vi.mocked(api.downloadsList).mockResolvedValueOnce([{ ...job("running"), repo: "other/project" }]);
    const card = await setup();
    await screen.findByRole("alert");
    expect(card.queryByText("Downloaded")).toBeNull();
    expect(card.queryByRole("button", { name: run })).toBeNull();
    expect(document.body.textContent).not.toContain("/private/path");
  });

  it("reports partial enqueue without claiming success or leaking raw paths", async () => {
    vi.mocked(api.downloadEnqueue).mockResolvedValueOnce(job("queued")).mockRejectedValueOnce(new Error("/private/projector"));
    const card = await setup(true);
    expect(await screen.findByText(/Only some files/)).toBeVisible();
    expect(api.downloadEnqueue).toHaveBeenCalledTimes(2);
    act(() => update([job("done")]));
    expect(card.queryByText("Downloaded")).toBeNull();
    expect(document.body.textContent).not.toContain("/private/projector");
  });

  it("requires new local evidence after a tracked item disappears or fails", async () => {
    vi.mocked(api.downloadEnqueue).mockResolvedValueOnce(job("queued"));
    const card = await setup();
    await card.findByText("Downloading");
    act(() => update([]));
    expect(card.getByText("Check files")).toBeVisible();
    expect(card.queryByText("Downloaded")).toBeNull();
    expect(card.queryByRole("button", { name: run })).toBeNull();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("could not be confirmed"));
  });

  it("resyncs busy jobs on a local rescan even if no queue events arrived", async () => {
    vi.mocked(api.downloadEnqueue).mockResolvedValueOnce(job("queued"));
    vi.mocked(api.downloadsList).mockResolvedValueOnce([job("paused")]);
    const card = await setup();
    await card.findByText("Downloading");
    fireEvent.click(screen.getByRole("button", { name: "Rescan local files" }));
    expect(await screen.findByText("Paused")).toBeVisible();
    expect(api.hubRefresh).not.toHaveBeenCalled();
  });

  it.each([true, false])("checks disk space and queues only missing destination parts with local projector %s", async projector => {
    const data = structuredClone(hubView);
    const entry = data.entries[0];
    const missing = { path: "m-00002-of-00002.gguf", bytes: 1_000_000_000 };
    entry.model.gguf.quants[0].files = [{path: "m-00001-of-00002.gguf", bytes: file.bytes - missing.bytes}, missing];
    entry.quants[0].inventory = { state: "partial", present: [true,false], outside_destination: false, projector: projector ? "complete" : "missing" };
    vi.mocked(api.hubModels).mockResolvedValueOnce(data);
    const home = (await api.appInfo()).home;
    const hw = await api.hardware();
    vi.mocked(api.hardware).mockResolvedValueOnce({ ...hw, disks: [{ name: "Data", mount: home, kind: "SSD", total_bytes: 100e9,
      available_bytes: missing.bytes + DISK_RESERVE + (projector ? 0 : files.mmproj!.bytes) }] });
    vi.mocked(api.downloadEnqueue).mockResolvedValueOnce(job("queued", "m"));
    if (!projector) vi.mocked(api.downloadEnqueue).mockResolvedValueOnce(job("queued", "p"));
    const card = await setup(true);
    expect(await card.findByText("Downloading")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(vi.mocked(api.downloadEnqueue).mock.calls.map(([req]) => req.path))
      .toEqual(projector ? [missing.path] : [missing.path, files.mmproj!.path]);
  });

  it("keeps the vision selection and projector path in queue identity", async () => {
    vi.mocked(api.downloadEnqueue).mockResolvedValueOnce(job("done"));
    const card = await setup();
    expect(await card.findByText("Downloaded")).toBeVisible();
    fireEvent.click(card.getByLabelText(/Include vision/));
    expect(card.queryByText("Downloaded")).toBeNull();
    vi.mocked(api.downloadEnqueue).mockResolvedValueOnce(job("done", "weights")).mockResolvedValueOnce(job("done", "vision"));
    fireEvent.click(card.getByRole("button",{ name: button }));
    expect(await card.findByText("Downloaded")).toBeVisible();
    const data = structuredClone(hubView);
    data.entries[0].model.gguf.mmproj!.path = "mmproj-new.gguf";
    vi.mocked(api.hubModels).mockResolvedValueOnce(data);
    fireEvent.click(screen.getByRole("checkbox", { name: "Fits my PC" }));
    const changed = await screen.findByRole("button", { name: button });
    expect(within(changed.closest("article")!).queryByText("Downloaded")).toBeNull();
  });

  it("offers the missing projector alone after a failed vision enqueue and rescan", async () => {
    vi.mocked(api.downloadEnqueue).mockResolvedValueOnce(job("queued")).mockRejectedValueOnce(new Error("failed"));
    await setup(true);
    await screen.findByRole("alert");
    const data = structuredClone(hubView);
    const q = data.entries[0].quants[0];
    q.inventory = { state: "complete", present: [true], outside_destination: false, projector: "missing" };
    q.downloaded = true;
    vi.mocked(api.hubModels).mockResolvedValueOnce(data);
    fireEvent.click(screen.getByRole("button", { name: "Rescan local files" }));
    const vision = await screen.findByRole("button", { name: "Add vision to Qwen3.8 27B UD-Q4_K_XL" });
    expect(within(vision.closest("li")!).queryByText("Downloaded")).toBeNull();
    expect(screen.queryByRole("button", { name: run })).toBeNull();
    vi.mocked(api.downloadEnqueue).mockResolvedValueOnce(job("queued", "vision"));
    fireEvent.click(vision);
    expect(await screen.findByText("Downloading")).toBeVisible();
    expect(api.downloadEnqueue).toHaveBeenCalledTimes(3);
    expect(api.downloadEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ path: files.mmproj!.path }));
  });

  it("cannot silently put a missing projector beside a complete set outside the queue destination", async () => {
    const data = structuredClone(hubView);
    const q = data.entries[0].quants[0];
    q.inventory = {state: "complete", present: [true], outside_destination: true, projector: "missing"};
    q.downloaded = true;
    vi.mocked(api.hubModels).mockResolvedValueOnce(data);
    render(<Discover />);
    expect(await screen.findByText("Parts outside the download folder")).toBeVisible();
    expect(screen.queryByRole("button",{name:/Add vision/})).toBeNull();
    fireEvent.click(screen.getByLabelText(/Include vision/));
    expect(screen.getByRole("button",{name:run})).toBeVisible();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("withholds both run and download actions on a conflicting library scan", async () => {
    const ambiguous = structuredClone(hubView);
    ambiguous.entries[0].quants[0].inventory = { state: "conflict", present: [false] };
    vi.mocked(api.hubModels).mockResolvedValueOnce(ambiguous);
    render(<Discover />);
    expect(await screen.findByRole("button", { name: "Review matching files" })).toBeVisible();
    expect(screen.queryByRole("button", { name: button })).toBeNull();
    expect(screen.queryByRole("button", { name: run })).toBeNull();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });
});

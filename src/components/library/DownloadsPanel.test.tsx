import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

import { api, type DownloadItem } from "../../lib/api";
import { downloadItems } from "../../test/fixtures";
import DownloadsPanel, { eta } from "./DownloadsPanel";

const card = (name: string) => screen.findByRole("group", { name });

describe("DownloadsPanel", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows progress, speed, time left and connections", async () => {
    render(<DownloadsPanel />);
    const running = await card("Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf");
    expect(within(running).getByText("running")).toBeInTheDocument();
    expect(within(running).getByText(/10\.3 GiB \/ 20\.6 GiB \(50%\) · 81\.1 MiB\/s · 3 min left · 4 connections/)).toBeInTheDocument();
    expect(within(running).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText(/1 downloading at 81\.1 MiB\/s/)).toBeInTheDocument();
    expect(within(await card("bad.gguf")).getByText("checksum mismatch")).toBeInTheDocument();
  });

  it("pauses, resumes, cancels after confirmation and removes finished entries", async () => {
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<DownloadsPanel />);
    const running = await card("Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf");
    await userEvent.click(within(running).getByRole("button", { name: /^pause/i }));
    expect(api.downloadPause).toHaveBeenCalledWith("d1");
    await userEvent.click(within(await card("Qwen3.5-9B-Q4_K_M.gguf")).getByRole("button", { name: /^resume/i }));
    expect(api.downloadResume).toHaveBeenCalledWith("d2");
    const cancel = within(running).getByRole("button", { name: /^cancel/i });
    await userEvent.click(cancel);
    expect(api.downloadCancel).not.toHaveBeenCalled();
    await userEvent.click(cancel);
    expect(api.downloadCancel).toHaveBeenCalledWith("d1");
    await userEvent.click(within(await card("done.gguf")).getByRole("button", { name: /remove done\.gguf from the list/i }));
    expect(api.downloadRemove).toHaveBeenCalledWith("d4");
    // A finished file offers the next step: Run loads it.
    expect(within(await card("done.gguf")).getByRole("button", { name: "Run done.gguf" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /clear finished/i }));
    expect(api.downloadsClearFinished).toHaveBeenCalled();
  });

  it("follows live updates and reports a finished download once", async () => {
    let push: (items: DownloadItem[]) => void = () => {};
    vi.mocked(api.onDownloads).mockImplementationOnce(async (cb) => {
      push = cb;
      return () => {};
    });
    const onDone = vi.fn();
    render(<DownloadsPanel onDone={onDone} />);
    await card("Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf");
    await waitFor(() => expect(api.onDownloads).toHaveBeenCalled());
    const finished = downloadItems.map((i) => (i.id === "d1" ? { ...i, state: "done" as const, downloaded: i.total } : i));
    act(() => push(finished));
    act(() => push(finished));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0][0].id).toBe("d1");
  });

  it("says when the queue is empty", async () => {
    vi.mocked(api.downloadsList).mockResolvedValueOnce([]);
    render(<DownloadsPanel />);
    expect(await screen.findByText(/no downloads/i)).toBeInTheDocument();
  });

  it("formats time left", () => {
    expect(eta(130)).toBe("3 min left");
    expect(eta(12)).toBe("12 s left");
    expect(eta(7300)).toBe("2 h 2 min left");
    expect(eta(null)).toBe("");
  });
});

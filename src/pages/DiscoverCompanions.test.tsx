import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import type { DownloadItem } from "../lib/api";
import { companionView } from "../test/fixtures";
import Discover from "./Discover";

const open = async () => {
  render(<Discover />);
  await userEvent.click(screen.getByRole("button", { name: /companions/i }));
  return screen.findByRole("heading", { name: companionView.matches[0].model.name });
};
const cardOf = (h: HTMLElement) => within(h.closest("article") as HTMLElement);

const item = (state: DownloadItem["state"], error: string | null = null): DownloadItem => ({
  id: "d1", repo: "r/x", path: "x.gguf", dest: "C:/m/x.gguf", sha256: null, total: 1, downloaded: 1, state, error,
  added_at: "2026-12-27T00:00:00Z", finished_at: null, speed_bps: 0, eta_s: null, connections: 1,
});

describe("Discover: companion models", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.companionMatches).mockResolvedValue(companionView);
  });

  it("shows the best match first, three at a time, with the reasons for its rank", async () => {
    const first = cardOf(await open());
    expect(first.getByText("Best match")).toBeInTheDocument();
    expect(screen.getAllByText("Best match")).toHaveLength(1);
    expect(screen.getAllByRole("article")).toHaveLength(3);
    const m = companionView.matches[0];
    expect(first.getByText(`Why this rank: ${m.score} points`)).toBeInTheDocument();
    expect(first.getByText(/Fits in GPU memory/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: `Show all ${companionView.matches.length}` }));
    expect(screen.getAllByRole("article")).toHaveLength(companionView.matches.length);
  });

  it("asks again when the style, chat length or license changes", async () => {
    await open();
    expect(api.companionMatches).toHaveBeenLastCalledWith({ style: "balanced", context_tokens: 8192, commercial_only: false });
    await userEvent.click(screen.getByRole("button", { name: "Long narration" }));
    await userEvent.selectOptions(screen.getByLabelText("Chat length"), "16384");
    await userEvent.click(screen.getByLabelText("Commercial use OK"));
    await waitFor(() => expect(api.companionMatches).toHaveBeenLastCalledWith({ style: "prose", context_tokens: 16384, commercial_only: true }));
  });

  it("downloads the suggested file and follows it to Downloaded", async () => {
    let push: (items: DownloadItem[]) => void = () => {};
    vi.mocked(api.onDownloads).mockImplementation(async (cb) => { push = cb; return () => {}; });
    vi.mocked(api.downloadEnqueue).mockResolvedValue(item("queued"));
    const card = cardOf(await open());
    const { model, quant } = companionView.matches[0];
    await userEvent.click(card.getByRole("button", { name: `Download ${model.name} ${quant.label}` }));
    expect(api.downloadEnqueue).toHaveBeenCalledWith({ repo: model.gguf.repo, path: quant.path, sha256: null, size: quant.bytes });
    expect(await card.findByText("Downloading")).toBeInTheDocument();
    act(() => push([item("done")]));
    expect(await card.findByText("Downloaded")).toBeInTheDocument();
  });

  it("confirms before a model that spills to RAM", async () => {
    vi.mocked(api.companionMatches).mockResolvedValue({ ...companionView, matches: [{ ...companionView.matches[0], fit: "offload" }] });
    const card = cardOf(await open());
    await userEvent.click(card.getByRole("button", { name: /^Download/ }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("CPU offload likely");
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("warns about unclear licenses, and says when nothing fits", async () => {
    const odd = companionView.matches.find((m) => m.model.license.commercial !== "yes")!;
    vi.mocked(api.companionMatches).mockResolvedValueOnce({ ...companionView, matches: [companionView.matches[0], odd] });
    await open();
    expect(screen.getByText(odd.model.license.note!)).toBeInTheDocument();
    vi.mocked(api.companionMatches).mockResolvedValue({ ...companionView, matches: [] });
    await userEvent.click(screen.getByLabelText("Commercial use OK"));
    expect(await screen.findByText("No companion model fits these options")).toBeInTheDocument();
  });

  it("refreshes the list and reports a failure", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Refresh list" }));
    expect(await screen.findByText(/Companion list 2027.01.01/)).toBeInTheDocument();
    vi.mocked(api.companionRefresh).mockRejectedValueOnce(new Error("offline"));
    await userEvent.click(screen.getByRole("button", { name: "Refresh list" }));
    expect(await screen.findByText(/Could not refresh the companion list: .*offline/)).toBeInTheDocument();
  });
});

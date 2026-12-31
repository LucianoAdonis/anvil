// Asking about a folder: pick one, send a message with the parts that fit, see the files used.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockChatApi, mockToolsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), chatApi: mockChatApi(), toolsApi: mockToolsApi(), sourceApi: { pick: vi.fn(), open: vi.fn(), document: vi.fn(), documentText: vi.fn(), search: vi.fn() } };
});

import { api, chatApi, sourceApi, type SourceFound } from "../lib/api";
import { deferred } from "../test/deferred";
import * as f from "../test/fixtures";
import Chat from "./Chat";

const PATH = "/w/tea-shop";
const found: SourceFound = { text: "Parts of files\n\n--- src/pay.ts, lines 1-9 ---\ncharge()", sources: [], files: 12, matched: true };
const box = () => screen.getByLabelText(/^message/i);
const start = async () => {
  render(<Chat />);
  await waitFor(() => expect((screen.getByLabelText(/^model$/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
  await userEvent.click(screen.getByRole("button", { name: "Ask about a folder" }));
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
  vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 131072, source: "engine" });
  vi.mocked(sourceApi.pick).mockResolvedValue(PATH);
  vi.mocked(sourceApi.open).mockResolvedValue({ path: PATH, name: "tea-shop", files: 12, pending: [], unreadable: 0, private: 1, limited: false });
  vi.mocked(sourceApi.search).mockResolvedValue(found);
});

describe("Chat about a folder", () => {
  it("sends the parts that fit with the message and lists their files", async () => {
    await start();
    expect(await screen.findByText("12 files · 1 file that may hold a password was left out")).toBeVisible();
    await userEvent.type(box(), "How do we charge?");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await waitFor(() => expect(chatApi.stream).toHaveBeenCalled());
    expect(sourceApi.search).toHaveBeenCalledWith(PATH, "How do we charge?", "", 24_000, true);
    const sent = vi.mocked(chatApi.stream).mock.calls[0][0].messages;
    expect(sent[sent.length - 1].content).toBe(`${found.text}\n\n--- end of the files ---\n\nHow do we charge?`);
    expect(vi.mocked(chatApi.save).mock.calls[0][0].settings.source_folder).toBe(PATH);
    const used = await screen.findByText("tea-shop: 1 file used");
    await userEvent.click(used);
    expect(screen.getByText("src/pay.ts")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Show what the model got" }));
    expect(within(screen.getByRole("dialog")).getByRole("textbox")).toHaveValue(found.text);
  });

  it("sends nothing when the folder cannot be read, and keeps the message", async () => {
    await start();
    await screen.findByText(/^12 files/);
    vi.mocked(sourceApi.open).mockRejectedValue("invalid input: this folder is not there any more, or cannot be opened");
    await userEvent.type(box(), "How do we charge?");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(await screen.findByText(/not there any more/)).toBeVisible();
    expect(chatApi.stream).not.toHaveBeenCalled();
    expect(box()).toHaveValue("How do we charge?");
    await userEvent.click(screen.getByRole("button", { name: "Stop asking about tea-shop" }));
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await waitFor(() => expect(chatApi.stream).toHaveBeenCalled());
    expect(sourceApi.search).not.toHaveBeenCalled();
  });

  it("does not send into another chat opened while it searches", async () => {
    const slow = deferred<SourceFound>();
    vi.mocked(sourceApi.search).mockReturnValue(slow.promise);
    await start();
    await screen.findByText(/^12 files/);
    await userEvent.type(box(), "How do we charge?");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await waitFor(() => expect(sourceApi.search).toHaveBeenCalled());
    expect(box()).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: /^send/i })).toBeDisabled();
    await userEvent.click(within(screen.getByRole("navigation", { name: "Chats" })).getByText(f.savedChats[1].title));
    await waitFor(() => expect(chatApi.get).toHaveBeenCalled());
    slow.resolve(found);
    await waitFor(() => expect(box()).not.toHaveAttribute("readonly"));
    expect(chatApi.stream).not.toHaveBeenCalled();
  });

  it("changes nothing when the window is closed without a choice", async () => {
    vi.mocked(sourceApi.pick).mockResolvedValue(null);
    await start();
    expect(sourceApi.open).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Ask about a folder" })).toBeVisible();
  });
});

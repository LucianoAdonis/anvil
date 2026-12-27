import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockChatApi, mockToolsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), chatApi: mockChatApi(), toolsApi: mockToolsApi() };
});

import { api, chatApi, toolsApi, type ChatSummary, type SavedChat } from "../lib/api";
import { ToastProvider } from "../components/ui";
import * as attachments from "../lib/attachments";
import { deferred } from "../test/deferred";
import * as f from "../test/fixtures";
import Chat from "./Chat";

const [kv, gguf, lab] = f.savedChats;
const list = () => within(screen.getByRole("navigation", { name: "Chats" }));
const thread = () => within(screen.getByRole("log", { name: "Conversation messages" }));
const box = () => screen.getByRole("textbox", { name: "Message" });
const header = () => within(screen.getByRole("region", { name: "Conversation" }));
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const load = async (chat?: SavedChat) => {
  if (chat) {
    localStorage.setItem("anvil.chat.last", chat.id);
    vi.mocked(chatApi.get).mockResolvedValueOnce(structuredClone(chat));
  }
  const app = render(<ToastProvider><Chat /></ToastProvider>);
  await list().findByText(gguf.title);
  if (chat) await header().findByRole("button", { name: chat.title });
  return app;
};
const open = async (chat: SavedChat) => {
  fireEvent.click(list().getByText(chat.title));
  await header().findByRole("button", { name: chat.title });
};
const noSend = () => {
  expect(chatApi.stream).not.toHaveBeenCalled();
  expect(chatApi.suggest).not.toHaveBeenCalled();
  expect(toolsApi.agentRun).not.toHaveBeenCalled();
  expect(api.engineStart).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(chatApi.list).mockResolvedValue(f.chatSummaries);
  vi.mocked(chatApi.get).mockImplementation(async id => structuredClone(f.savedChats.find(c => c.id === id)!));
  vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
});

describe("Chat navigation and drafts", () => {
  it("keeps text and attached files in their own local draft across switches and edits", async () => {
    await load(gguf);
    type("unpublished note");
    await userEvent.upload(screen.getByTestId("attach-input"), new File(["sensitive text"], "draft.md", { type: "text/plain" }));
    expect(await screen.findByRole("button", { name: "Remove draft.md" })).toBeVisible();
    await open(kv);
    expect(box()).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Remove draft.md" })).toBeNull();
    expect(list().getByText("Draft")).toBeVisible();
    type("separate draft");
    await open(gguf);
    expect(box()).toHaveValue("unpublished note");
    expect(screen.getByRole("button", { name: "Remove draft.md" })).toBeVisible();
    fireEvent.click(thread().getByRole("button", { name: "Edit" }));
    type("a different edit");
    await open(kv);
    expect(box()).toHaveValue("separate draft");
    await open(gguf);
    expect(box()).toHaveValue("a different edit");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(box()).toHaveValue("unpublished note");
    expect(screen.getByRole("button", { name: "Remove draft.md" })).toBeVisible();
    expect(JSON.stringify(localStorage)).not.toContain("unpublished");
    expect(JSON.stringify(localStorage)).not.toContain("draft.md");
    expect(chatApi.save).not.toHaveBeenCalled();
    noSend();
  });

  it("restores never-sent chats from memory and asks before discarding one", async () => {
    await load();
    type("Unsent plan");
    await open(lab);
    expect(list().getByText("Drafts in this window")).toBeVisible();
    fireEvent.click(list().getByText("Unsent plan"));
    expect(box()).toHaveValue("Unsent plan");
    expect(localStorage.getItem("anvil.chat.last")).toBeNull();
    await open(lab);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    try {
      fireEvent.click(list().getByRole("button", { name: "Discard unsent draft" }));
      expect(list().getByText("Unsent plan")).toBeVisible();
      fireEvent.click(list().getByRole("button", { name: "Discard unsent draft" }));
      expect(list().queryByText("Unsent plan")).toBeNull();
    } finally {
      confirm.mockRestore();
    }
    expect(chatApi.save).not.toHaveBeenCalled();
    expect(chatApi.remove).not.toHaveBeenCalled();
    noSend();
  });

  it("does not attach a late file to whichever chat happens to be open", async () => {
    await load(kv);
    const pending = deferred<Awaited<ReturnType<typeof attachments.readAttachment>>>();
    const read = vi.spyOn(attachments, "readAttachment").mockReturnValueOnce(pending.promise);
    try {
      await userEvent.upload(screen.getByTestId("attach-input"), new File(["text"], "late.md", { type: "text/plain" }));
      expect(read).toHaveBeenCalledOnce();
      await open(gguf);
      await act(async () => pending.resolve({ kind: "text", name: "late.md", data: "text", mime: "text/plain" }));
      expect(screen.queryByRole("button", { name: "Remove late.md" })).toBeNull();
      expect(screen.getByText("Attachment skipped")).toBeVisible();
    } finally {
      read.mockRestore();
    }
    noSend();
  });

  it("ignores an older open or initial restore that finishes after a later choice", async () => {
    const pending = deferred<SavedChat>();
    localStorage.setItem("anvil.chat.last", kv.id);
    vi.mocked(chatApi.get).mockReturnValueOnce(pending.promise);
    await load();
    await open(lab);
    type("stay in the lab");
    await act(async () => pending.resolve(kv));
    expect(box()).toHaveValue("stay in the lab");
    expect(localStorage.getItem("anvil.chat.last")).toBe(lab.id);
    const slow = deferred<SavedChat>();
    vi.mocked(chatApi.get).mockReturnValueOnce(slow.promise);
    fireEvent.click(list().getByText(gguf.title));
    await open(kv);
    await act(async () => slow.resolve(gguf));
    expect(localStorage.getItem("anvil.chat.last")).toBe(kv.id);
    expect(header().getByRole("button", { name: kv.title })).toBeVisible();
  });

  it("won't replace an active draft with a late last-chat restore", async () => {
    const pending = deferred<SavedChat>();
    localStorage.setItem("anvil.chat.last", kv.id);
    vi.mocked(chatApi.get).mockReturnValueOnce(pending.promise);
    await load();
    type("keep writing here");
    await act(async () => pending.resolve(kv));
    expect(box()).toHaveValue("keep writing here");
    expect(screen.getByText("Start the conversation")).toBeVisible();
  });

  it("ignores stale search results after another query finishes", async () => {
    await load();
    const pending = deferred<ChatSummary[]>();
    vi.mocked(chatApi.list).mockImplementation(async q => q === "old" ? pending.promise : q === "latest" ? [f.chatSummary(gguf)] : f.chatSummaries);
    const search = list().getByRole("searchbox", { name: "Search chats" });
    fireEvent.change(search, { target: { value: "old" } });
    await waitFor(() => expect(chatApi.list).toHaveBeenCalledWith("old"));
    fireEvent.change(search, { target: { value: "latest" } });
    await waitFor(() => expect(list().queryByText(lab.title)).toBeNull());
    await act(async () => pending.resolve([f.chatSummary(lab)]));
    expect(list().getByText(gguf.title)).toBeVisible();
    expect(list().queryByText(lab.title)).toBeNull();
  });
});

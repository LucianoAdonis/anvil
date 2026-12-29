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

describe("Local chat organization", () => {
  const menu = (chat: SavedChat) => fireEvent.click(list().getByRole("button", { name: `Actions for ${chat.title}` }));
  const choose = (name: string) => fireEvent.click(screen.getByRole("menuitem", { name }));
  const filter = (name: string, value: string) => fireEvent.change(list().getByLabelText(name), { target: { value } });

  it("filters by folder, recent model, message count and drafts, and sorts across folders", async () => {
    await load(gguf);
    type("pending");
    fireEvent.click(list().getByRole("button", { name: "Filter chats" }));
    filter("Sort chats", "oldest");
    expect(list().getAllByRole("listitem")[0]).toHaveTextContent(lab.title);
    filter("Minimum messages", "2");
    expect(list().queryByText(lab.title)).toBeNull();
    filter("Filter by folder", "f-work");
    expect(list().getByText(kv.title)).toBeVisible();
    expect(list().queryByText(gguf.title)).toBeNull();
    filter("Filter by folder", "");
    filter("Last model", "local-coder");
    filter("Chat status", "draft");
    expect(list().getByText(gguf.title)).toBeVisible();
    expect(list().queryByText(kv.title)).toBeNull();
    filter("Chat status", "pinned");
    expect(list().getByText("No chats match this view.")).toBeVisible();
    fireEvent.click(list().getByRole("button", { name: "Clear chat filters" }));
    expect(list().getAllByRole("listitem")).toHaveLength(3);
    expect(chatApi.save).not.toHaveBeenCalled();
  });

  it("archives and restores locally without deleting or rewriting any chat", async () => {
    const app = await load(kv);
    menu(kv);
    choose("Archive chat");
    expect(list().queryByText(kv.title)).toBeNull();
    expect(header().getByText("Archived")).toBeVisible();
    expect(localStorage.getItem("anvil.chat.index.v1")).toContain(kv.id);
    expect(localStorage.getItem("anvil.chat.index.v1")).not.toContain(kv.title);
    app.unmount();
    await load();
    fireEvent.click(list().getByRole("button", { name: "Archive (1)" }));
    expect(list().getByText(kv.title)).toBeVisible();
    menu(kv);
    choose("Restore from archive");
    fireEvent.click(list().getByRole("button", { name: "Back to chats" }));
    expect(list().getByText(kv.title)).toBeVisible();
    expect(chatApi.save).not.toHaveBeenCalled();
    expect(chatApi.remove).not.toHaveBeenCalled();
    noSend();
  });

  it("keeps archived chats out of a visible folder deletion and offers undo for the right chat", async () => {
    vi.mocked(chatApi.list).mockResolvedValue([f.chatSummary(kv), { ...f.chatSummary(gguf), folder_id: kv.folder_id }]);
    await load(gguf);
    type("restore my draft");
    menu(kv);
    choose("Archive chat");
    fireEvent.click(list().getByRole("button", { name: "Folder actions for Work" }));
    choose("Delete all unarchived chats in folder (1)");
    const dialog = within(screen.getByRole("dialog", { name: "Delete every unarchived chat in Work?" }));
    expect(dialog.getByText(/Archived chats stay/)).toBeVisible();
    expect(dialog.getByText(/removes unsent drafts/)).toBeVisible();
    fireEvent.click(dialog.getByRole("button", { name: "Delete 1 chat" }));
    expect(await screen.findByText("Start the conversation")).toBeVisible();
    expect(chatApi.remove).toHaveBeenCalledExactlyOnceWith(gguf.id);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(box()).toHaveValue("restore my draft"));
    expect(chatApi.save).toHaveBeenCalledExactlyOnceWith(gguf);
  });

  it("keeps a failed deletion open with its draft and offers no misleading Undo", async () => {
    vi.mocked(chatApi.remove).mockRejectedValueOnce(new Error("Read-only drive"));
    await load(gguf);
    type("important");
    fireEvent.click(header().getByRole("button", { name: "Delete this chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));
    expect(await screen.findByText("Read-only drive")).toBeVisible();
    expect(box()).toHaveValue("important");
    expect(header().getByRole("button", { name: gguf.title })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(chatApi.save).not.toHaveBeenCalled();
  });
});

const convo: SavedChat = {
  ...gguf, messages: [
    { ...gguf.messages[0], content: "The first location", attachments: [{ kind: "text", name: "project.txt", mime: "text/plain", data: "<b>private contents</b>" }] },
    { ...gguf.messages[1], content: "Another LOCATION", reasoning: "private thoughts", tool_calls: [{ type: "assistant", step: 1, content: "private tool trace", reasoning: "" }] },
    { ...kv.messages[0], content: "A third prompt" },
    { ...kv.messages[1], content: "~~~ts\nconst total = 3\n~~~", stats: { ...kv.messages[1].stats!, finish_reason: "length" } },
  ],
};

describe("Finding and reusing conversation messages", () => {
  const tools = () => within(screen.getByRole("region", { name: "Conversation navigator" }));
  const find = () => tools().getByRole("searchbox", { name: "Find in this chat" });
  const choose = (value: string) => fireEvent.change(tools().getByLabelText("Show messages"), { target: { value } });
  const start = () => fireEvent.click(header().getByRole("button", { name: "Find in this chat" }));

  it("jumps between matching messages, handles keyboard navigation, and leaves excluded data out of search", async () => {
    await load(convo);
    fireEvent.keyDown(window, { ctrlKey: true, key: "f" });
    expect(find()).toHaveFocus();
    fireEvent.change(find(), { target: { value: "LOCATION" } });
    expect(tools().getByText("1 of 2")).toBeVisible();
    expect(tools().getByText("location", { selector: "mark" })).toBeVisible();
    fireEvent.keyDown(find(), { key: "Enter" });
    expect(tools().getByText("2 of 2")).toBeVisible();
    expect(document.querySelector(".msg.thread-match")).toHaveAttribute("data-message-id", "a2");
    fireEvent.keyDown(find(), { key: "Enter", shiftKey: true });
    expect(document.querySelector(".msg.thread-match")).toHaveAttribute("data-message-id", "u2");
    for (const value of ["private contents", "private thoughts", "private tool trace"]) {
      fireEvent.change(find(), { target: { value } });
      expect(tools().getByText("No matching messages")).toBeVisible();
    }
    fireEvent.change(find(), { target: { value: "project.txt" } });
    expect(tools().getByText("1 of 1")).toBeVisible();
    fireEvent.keyDown(find(), { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Conversation navigator" })).toBeNull();
    expect(api.jobCancel).not.toHaveBeenCalled();
    noSend();
  });

  it("navigates prompts, code blocks, cut-off replies, tools and attachments", async () => {
    await load(convo);
    start();
    choose("user");
    expect(tools().getByText("1 of 2")).toBeVisible();
    for (const [value, expected] of [["code", "a1"], ["problems", "a1"], ["tools", "a2"], ["files", "u2"]]) {
      choose(value);
      expect(tools().getByText("1 of 1")).toBeVisible();
      expect(document.querySelector(".msg.thread-match")).toHaveAttribute("data-message-id", expected);
    }
    expect(chatApi.save).not.toHaveBeenCalled();
    noSend();
  });

  it("remembers bookmarked messages by chat and message IDs, never by text", async () => {
    const app = await load(convo);
    const mark = thread().getAllByRole("button", { name: "Bookmark message" })[1];
    fireEvent.click(mark);
    expect(mark).toHaveAttribute("aria-pressed", "true");
    expect(localStorage.getItem("anvil.chat.index.v1")).toContain("a2");
    expect(localStorage.getItem("anvil.chat.index.v1")).not.toContain("LOCATION");
    app.unmount();
    await load(convo);
    start();
    choose("bookmarks");
    expect(tools().getByText("1 of 1")).toBeVisible();
    expect(document.querySelector(".msg.thread-match")).toHaveAttribute("data-message-id", "a2");
    fireEvent.click(list().getByRole("button", { name: "Filter chats" }));
    fireEvent.change(list().getByLabelText("Chat status"), { target: { value: "bookmarks" } });
    expect(list().getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(thread().getAllByRole("button", { name: "Bookmark message" })[1]);
    expect(tools().getByText("No matching messages")).toBeVisible();
    expect(chatApi.save).not.toHaveBeenCalled();
    noSend();
  });

  it("previews a conversation excerpt in chronological order, copies it, and appends it to a draft", async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText");
    try {
      await load(convo);
      type("existing draft");
      start();
      fireEvent.click(tools().getByRole("button", { name: "Next match" }));
      fireEvent.click(tools().getByRole("button", { name: "Include in excerpt" }));
      fireEvent.click(tools().getByRole("button", { name: "Previous match" }));
      fireEvent.click(tools().getByRole("button", { name: "Include in excerpt" }));
      fireEvent.click(tools().getByRole("button", { name: "Review excerpt (2)" }));
      const dialog = within(screen.getByRole("dialog", { name: "Review excerpt" }));
      const excerpt = "**You**\n\nThe first location\n\n**Assistant**\n\nAnother LOCATION";
      expect(dialog.getByLabelText("Excerpt text")).toHaveValue(excerpt);
      write.mockRejectedValueOnce(new Error("Denied"));
      await user.click(dialog.getByRole("button", { name: "Copy excerpt" }));
      expect(await dialog.findByRole("alert")).toHaveTextContent("Clipboard unavailable");
      await user.click(dialog.getByRole("button", { name: "Copy excerpt" }));
      expect(write).toHaveBeenLastCalledWith(excerpt);
      await user.click(dialog.getByRole("button", { name: "Add quote to draft" }));
      expect(box()).toHaveValue("existing draft\n\n> " + excerpt.split("\n").join("\n> ") + "\n\n");
      noSend();
      expect(chatApi.save).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it("previews attached text literally and never embeds an imported remote image", async () => {
    const msg = convo.messages[0];
    await load({ ...convo, messages: [{ ...msg, attachments: [
      ...msg.attachments, { kind: "image", mime: "image/png", data: "https://invalid.example/image.png", name: "remote.png" },
    ] }] });
    expect(document.querySelector('img[src^="https://"]')).toBeNull();
    fireEvent.click(thread().getByRole("button", { name: "Preview project.txt" }));
    const dialog = within(screen.getByRole("dialog", { name: "project.txt" }));
    expect(dialog.getByLabelText("Attached text")).toHaveValue("<b>private contents</b>");
    expect(dialog.queryByText("private contents")).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(thread().getByText(/Image unavailable/)).toBeVisible();
    noSend();
  });
});

describe("Conversation navigation edge cases", () => {
  it("jumps from a sidebar content search and clears the navigator on chat switch", async () => {
    await load(kv);
    vi.mocked(chatApi.list).mockImplementationOnce(async () => [{ ...f.chatSummary(gguf), snippet: "Another LOCATION" }, f.chatSummary(kv)]);
    vi.mocked(chatApi.get).mockResolvedValueOnce(convo);
    fireEvent.change(list().getByRole("searchbox", { name: "Search chats" }), { target: { value: "Another" } });
    await list().findByText("Another LOCATION");
    await open(gguf);
    expect(screen.getByRole("searchbox", { name: "Find in this chat" })).toHaveValue("Another");
    await waitFor(() => expect(document.querySelector(".msg.thread-match")).toHaveAttribute("data-message-id", "a2"));
    await open(kv);
    expect(screen.queryByRole("searchbox", { name: "Find in this chat" })).toBeNull();
    expect(document.querySelector(".msg.thread-match")).toBeNull();
    noSend();
  });

  it("keeps a delayed reply out of search until its reveal is finished", async () => {
    await load({ ...gguf, settings: { ...gguf.settings, delivery: {
      mode: "whole", delay: "fixed", seconds: 60, split: false, chars_per_second: 30, min_seconds: 0, max_seconds: 60,
    } } });
    type("What is next?");
    fireEvent.click(screen.getByRole("button", { name: /^Send/ }));
    await act(async () => {});
    const delta = vi.mocked(api.onChatDelta).mock.calls.at(-1)![0];
    const done = vi.mocked(api.onJobDone).mock.calls.at(-1)![0];
    act(() => delta({ job: 31, content: "Delayed reply", reasoning: "" }));
    fireEvent.keyDown(window, { metaKey: true, key: "f" });
    const search = screen.getByRole("searchbox", { name: "Find in this chat" });
    fireEvent.change(search, { target: { value: "Delayed reply" } });
    expect(screen.getByText("No matching messages")).toBeVisible();
    act(() => done({ job: 31, kind: "chat", ok: true, message: "done", value: null }));
    expect(screen.getByText("No matching messages")).toBeVisible();
    fireEvent.click(thread().getByRole("button", { name: "Show all" }));
    expect(screen.getByText("1 of 1")).toBeVisible();
    expect(screen.getByText("Delayed reply", { selector: "mark" })).toBeVisible();
  });

  it("isolates duplicate or invalid imported message IDs without rewriting the chat", async () => {
    const duplicate = { ...gguf.messages[1], id: "private file:/example/path" };
    await load({ ...gguf, messages: [...gguf.messages, { ...gguf.messages[0], content: "Also a prompt" }, duplicate] });
    const marks = thread().getAllByRole("button", { name: "Bookmark message" });
    fireEvent.click(marks[2]);
    expect(marks[0]).toHaveAttribute("aria-pressed", "false");
    expect(marks[2]).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(marks[3]);
    expect(localStorage.getItem("anvil.chat.index.v1")).not.toContain("private file");
    expect(chatApi.save).not.toHaveBeenCalled();
    noSend();
  });

  it("can undo a bookmarked deletion without restoring a different deleted message", async () => {
    await load(convo);
    fireEvent.click(thread().getAllByRole("button", { name: "Bookmark message" })[1]);
    fireEvent.click(thread().getAllByRole("button", { name: "Delete this reply" })[0]);
    expect(localStorage.getItem("anvil.chat.index.v1")).not.toContain("a2");
    const undo = screen.getByRole("button", { name: "Undo" });
    fireEvent.click(thread().getAllByRole("button", { name: "Delete this reply" })[0]);
    fireEvent.click(undo);
    expect(thread().getAllByRole("button", { name: "Bookmark message" })[1]).toHaveAttribute("aria-pressed", "true");
    expect(vi.mocked(chatApi.save).mock.calls.at(-1)![0].messages.map(m => m.id)).toEqual(["u2", "a2", "u1"]);
  });

  it("keeps the draft, bookmarks and original messages when an edit cannot fit", async () => {
    vi.mocked(chatApi.modelCaps).mockResolvedValueOnce({ vision: false, context_length: 1, source: "engine" });
    await load(gguf);
    fireEvent.click(thread().getAllByRole("button", { name: "Bookmark message" })[1]);
    fireEvent.click(thread().getByRole("button", { name: "Edit" }));
    type("an oversized edit");
    fireEvent.click(screen.getByRole("button", { name: /^(Re)?[Ss]end/ }));
    expect(await screen.findByText(/longer than the model's context allows/)).toBeVisible();
    expect(box()).toHaveValue("an oversized edit");
    expect(thread().getAllByRole("button", { name: "Bookmark message" })[1]).toHaveAttribute("aria-pressed", "true");
    expect(chatApi.save).not.toHaveBeenCalled();
    noSend();
  });
});

describe("Independent local chat branches", () => {
  const start = (at: number) => fireEvent.click(thread().getAllByRole("button", { name: "Branch here" })[at]);
  const branch = () => within(screen.getByRole("dialog", { name: "Branch this chat" }));
  const create = () => fireEvent.click(branch().getByRole("button", { name: "Create branch" }));
  const title = (value: string) => fireEvent.change(branch().getByLabelText("Branch title"), { target: { value } });
  const action = (name: string) => {
    fireEvent.click(header().getByRole("button", { name: "Chat actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name }));
  };

  it("saves a new unpinned branch through a reply and returns to the original draft", async () => {
    const source = { ...convo, pinned: true, folder_id: kv.folder_id };
    await load(source);
    type("a private unsent draft");
    start(1);
    expect(branch().getByText(/2 messages/)).toBeVisible();
    expect(branch().queryByRole("checkbox")).toBeNull();
    title("   ");
    expect(branch().getByRole("button", { name: "Create branch" })).toBeDisabled();
    title("  New approach  ");
    create();
    await header().findByRole("button", { name: "New approach" });
    expect(chatApi.save).toHaveBeenCalledTimes(1);
    const child = vi.mocked(chatApi.save).mock.calls[0][0];
    expect(child.id).not.toBe(source.id);
    expect(child).toEqual({
      ...source, id: child.id, pinned: false, created_at: "", updated_at: "", title: "New approach", messages: source.messages.slice(0, 2),
    });
    expect(box()).toHaveValue("");
    expect(localStorage.getItem("anvil.chat.index.v1")).not.toContain("New approach");
    expect(localStorage.getItem("anvil.chat.index.v1")).toContain(child.id);
    vi.mocked(chatApi.get).mockResolvedValueOnce(source);
    action("Open original chat");
    await header().findByRole("button", { name: source.title });
    expect(box()).toHaveValue("a private unsent draft");
    expect(thread().getAllByRole("button", { name: "Branch here" })).toHaveLength(4);
    expect(chatApi.remove).not.toHaveBeenCalled();
    noSend();
  });

  it("retains the selected prompt and its attachments as an unsent draft only when revising", async () => {
    await load(convo);
    start(0);
    fireEvent.click(branch().getByRole("checkbox", { name: "Revise this prompt in the new draft" }));
    expect(branch().getByText(/only in this window/)).toBeVisible();
    title("Try different wording");
    create();
    await header().findByRole("button", { name: "Try different wording" });
    expect(box()).toHaveValue("The first location");
    expect(screen.getByRole("button", { name: "Remove project.txt" })).toBeVisible();
    expect(vi.mocked(chatApi.save).mock.calls[0][0].messages).toEqual([]);
    expect(screen.queryByText(/Editing a message/)).toBeNull();
    expect(localStorage.getItem("anvil.chat.index.v1")).not.toContain("project.txt");
    noSend();
  });

  it("reports a failed save, keeps the original intact and allows a retry", async () => {
    vi.mocked(chatApi.save).mockRejectedValueOnce(new Error("Disk full"));
    await load(convo);
    action("Branch this chat");
    title("Retry this");
    create();
    expect(await branch().findByRole("alert")).toHaveTextContent("Disk full");
    expect(localStorage.getItem("anvil.chat.index.v1")).toBeNull();
    expect(localStorage.getItem("anvil.chat.last")).toBe(convo.id);
    expect(thread().getAllByRole("button", { name: "Branch here" })).toHaveLength(4);
    create();
    await header().findByRole("button", { name: "Retry this" });
    expect(chatApi.save).toHaveBeenCalledTimes(2);
    expect(vi.mocked(chatApi.save).mock.calls[1][0].messages).toHaveLength(4);
    noSend();
  });

  it("never opens a late branch over a newer chat", async () => {
    const pending = deferred<SavedChat>();
    vi.mocked(chatApi.save).mockReturnValueOnce(pending.promise);
    await load(convo);
    start(1);
    title("Late result");
    create();
    const child = vi.mocked(chatApi.save).mock.calls[0][0];
    expect(branch().getByRole("button", { name: "Saving…" })).toBeDisabled();
    await open(kv);
    type("new draft");
    await act(async () => pending.resolve({ ...child, created_at: "today" }));
    expect(header().getByRole("button", { name: kv.title })).toBeVisible();
    expect(box()).toHaveValue("new draft");
    expect(localStorage.getItem("anvil.chat.last")).toBe(kv.id);
    noSend();
  });

  it("prevents branching while a response is streaming", async () => {
    await load(gguf);
    type("A new reply");
    fireEvent.click(screen.getByRole("button", { name: /^Send/ }));
    await act(async () => {});
    expect(thread().getAllByRole("button", { name: "Branch here" })[0]).toBeDisabled();
    fireEvent.click(header().getByRole("button", { name: "Chat actions" }));
    expect(screen.getByRole("menuitem", { name: "Branch this chat" })).toBeDisabled();
    expect(chatApi.save).toHaveBeenCalledTimes(1);
  });
});

describe("Reviewing related chats", () => {
  const child: SavedChat = {
    ...convo, id: "branch-1", title: "Alternative", messages: [
      ...convo.messages.slice(0, 2), { ...convo.messages[2], id: "alternative", content: "A different third prompt" },
    ],
  };
  const review = () => within(screen.getByRole("dialog", { name: "Compare branches" }));
  const compare = async () => {
    localStorage.setItem("anvil.chat.index.v1", JSON.stringify({ parents: [[child.id, convo.id], [lab.id, convo.id]] }));
    vi.mocked(chatApi.list).mockResolvedValue([child, convo, lab].map(f.chatSummary));
    await load(child);
    fireEvent.click(header().getByRole("button", { name: "Chat actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Compare branches" }));
  };

  it("starts where the visible text diverges, handles unequal lengths and opens a related chat", async () => {
    vi.mocked(chatApi.get).mockImplementation(async id => id === convo.id ? convo : lab);
    await compare();
    expect(await review().findByText(/2 shared messages/)).toBeVisible();
    expect(review().getByText("A third prompt")).toBeVisible();
    expect(review().getByText("A different third prompt")).toBeVisible();
    expect(review().queryByText("Another LOCATION")).toBeNull();
    expect(review().queryByText(/private/)).toBeNull();
    fireEvent.click(review().getByRole("button", { name: "Next difference" }));
    expect(review().getByText(/No message here/)).toBeVisible();
    expect(review().getByText(/const total/)).toBeVisible();
    fireEvent.change(review().getByLabelText("Compare current chat with"), { target: { value: lab.id } });
    expect(await review().findByText(lab.messages[0].content)).toBeVisible();
    fireEvent.click(review().getByRole("button", { name: "Open related chat" }));
    expect(header().getByRole("button", { name: lab.title })).toBeVisible();
    expect(chatApi.get).toHaveBeenCalledTimes(3);
    expect(chatApi.save).not.toHaveBeenCalled();
    noSend();
  });

  it("can retry a missing original and report an unchanged branch", async () => {
    vi.mocked(chatApi.get).mockImplementation(async id => {
      if (id === child.id) return child;
      throw new Error("The original is unavailable.");
    });
    await compare();
    expect(await review().findByRole("alert")).toHaveTextContent("unavailable");
    vi.mocked(chatApi.get).mockResolvedValueOnce({ ...convo, messages: child.messages });
    fireEvent.click(review().getByRole("button", { name: "Retry" }));
    expect(await review().findByText("No differences in message text or file names.")).toBeVisible();
    expect(chatApi.save).not.toHaveBeenCalled();
    noSend();
  });

  it("discards a stale comparison when a different branch is selected", async () => {
    const pending = deferred<SavedChat>();
    vi.mocked(chatApi.get).mockImplementation(async id => id === convo.id ? pending.promise : lab);
    await compare();
    fireEvent.change(review().getByLabelText("Compare current chat with"), { target: { value: lab.id } });
    expect(await review().findByText(lab.messages[0].content)).toBeVisible();
    await act(async () => pending.resolve(convo));
    expect(review().getByText(lab.messages[0].content)).toBeVisible();
    expect(review().queryByText("A third prompt")).toBeNull();
    expect(chatApi.save).not.toHaveBeenCalled();
    noSend();
  });
});

describe("Draft privacy while sending", () => {
  it("drops a pending file read after sending and starting another draft in the same chat", async () => {
    await load(gguf);
    type("send now");
    const pending = deferred<Awaited<ReturnType<typeof attachments.readAttachment>>>();
    const read = vi.spyOn(attachments, "readAttachment").mockReturnValueOnce(pending.promise);
    try {
      await userEvent.upload(screen.getByTestId("attach-input"), new File(["private"], "late.md", { type: "text/plain" }));
      fireEvent.click(screen.getByRole("button", { name: /^Send/ }));
      type("next draft");
      await act(async () => pending.resolve({ kind: "text", name: "late.md", data: "private", mime: "text/plain" }));
      expect(box()).toHaveValue("next draft");
      expect(screen.queryByRole("button", { name: "Remove late.md" })).toBeNull();
      expect(screen.getByText("Attachment skipped")).toBeVisible();
      expect(JSON.stringify(vi.mocked(chatApi.stream).mock.calls)).not.toContain("private");
    } finally {
      read.mockRestore();
    }
  });

  it("adds a suggestion to a branch revision instead of sending its files or replacing the draft", async () => {
    await load({
      ...convo, settings: { ...convo.settings, suggestions: true, suggest_send: true },
      messages: [convo.messages[0], { ...convo.messages[1], suggestions: ["Go deeper"] },
        { ...convo.messages[2], attachments: convo.messages[0].attachments }],
    });
    fireEvent.click(thread().getAllByRole("button", { name: "Branch here" })[2]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Revise this prompt in the new draft" }));
    fireEvent.click(screen.getByRole("button", { name: "Create branch" }));
    const suggestion = await screen.findByRole("button", { name: "Go deeper" });
    expect(suggestion).not.toHaveAttribute("title", "Send this reply");
    fireEvent.click(suggestion);
    expect(box()).toHaveValue("A third prompt\n\nGo deeper");
    expect(screen.getByRole("button", { name: "Remove project.txt" })).toBeVisible();
    noSend();
  });

  it("shows in-memory unsent chats when filtering for drafts and respects folder filters", async () => {
    await load();
    type("Draft for later");
    await open(kv);
    fireEvent.click(list().getByRole("button", { name: "Filter chats" }));
    fireEvent.change(list().getByLabelText("Chat status"), { target: { value: "draft" } });
    expect(list().getByText("Draft for later")).toBeVisible();
    expect(list().queryByText("No chats match this view.")).toBeNull();
    fireEvent.change(list().getByLabelText("Filter by folder"), { target: { value: "f-work" } });
    expect(list().queryByText("Draft for later")).toBeNull();
    noSend();
  });
});

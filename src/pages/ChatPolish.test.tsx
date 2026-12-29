// Chat: restoring the last chat, titles (never a path), rename, naming with the model, delete
// with undo (chat, folder, message), focus mode and header controls, avatars, your own messages
// as Markdown, and saving a reply while it streams.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockChatApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), chatApi: mockChatApi() };
});

import { api, chatApi, type ChatDelta, type JobDoneEvent, type SavedChat } from "../lib/api";
import { ToastProvider } from "../components/ui";
import * as f from "../test/fixtures";
import Chat from "./Chat";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => { m.delete(k); },
    setItem: (k, v) => { m.set(k, String(v)); },
  };
}

function captureListeners() {
  let onDelta: ((e: ChatDelta) => void) | undefined;
  let onDone: ((e: JobDoneEvent) => void) | undefined;
  vi.mocked(api.onChatDelta).mockImplementation(async (cb) => { onDelta = cb; return () => {}; });
  vi.mocked(api.onJobDone).mockImplementation(async (cb) => { onDone = cb; return () => {}; });
  return { delta: (e: ChatDelta) => onDelta?.(e), done: (e: JobDoneEvent) => onDone?.(e) };
}

const ready = () => waitFor(() => expect((screen.getByLabelText(/^model$/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
const withToasts = (ui: React.ReactElement) => render(<ToastProvider>{ui}</ToastProvider>);
const titlebar = () => screen.getByRole("region", { name: /conversation$/i }).querySelector(".chat-titlebar") as HTMLElement;

describe("Chat polish", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("localStorage", memoryStorage());
    vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 131072, source: "engine" });
    // Tests below override these; put the fixtures back.
    vi.mocked(chatApi.list).mockResolvedValue(f.chatSummaries);
    vi.mocked(chatApi.get).mockImplementation(async (id: string) => structuredClone(f.savedChats.find((c) => c.id === id)!));
    vi.mocked(chatApi.library).mockResolvedValue(f.chatLibrary);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reopens the chat that was open last time, and remembers the one you open", async () => {
    localStorage.setItem("anvil.chat.last", "c-gguf");
    render(<Chat />);
    await waitFor(() => expect(within(titlebar()).getByText("Parse a GGUF header")).toBeInTheDocument());
    expect(chatApi.get).toHaveBeenCalledWith("c-gguf");
    const list = screen.getByRole("navigation", { name: /chats/i });
    await userEvent.click(await within(list).findByText("Fan curve for the lab box"));
    await waitFor(() => expect(localStorage.getItem("anvil.chat.last")).toBe("c-lab"));
    await userEvent.click(within(titlebar()).getByRole("button", { name: /^new chat$/i }));
    expect(localStorage.getItem("anvil.chat.last")).toBeNull();
  });

  it("forgets a last chat that no longer exists", async () => {
    localStorage.setItem("anvil.chat.last", "gone");
    vi.mocked(chatApi.get).mockRejectedValueOnce(new Error("chat gone does not exist"));
    render(<Chat />);
    await waitFor(() => expect(localStorage.getItem("anvil.chat.last")).toBeNull());
    expect(screen.getByText("Start the conversation")).toBeInTheDocument();
  });

  it("shows a path title as the model name, and the first message renames it", async () => {
    const pathChat: SavedChat = { ...f.savedChats[2], id: "c-path", title: "C:\\models\\unsloth\\Qwen3-8B-Q4_K_M.gguf", messages: [] };
    vi.mocked(chatApi.list).mockResolvedValue([f.chatSummary(pathChat)]);
    vi.mocked(chatApi.get).mockResolvedValue(structuredClone(pathChat));
    render(<Chat />);
    await ready();
    const list = screen.getByRole("navigation", { name: /chats/i });
    await userEvent.click(await within(list).findByText("Qwen3-8B-Q4_K_M"));
    expect(screen.queryByText(/C:\\models/)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^message/i), "How big is the KV cache?{Enter}");
    expect(vi.mocked(chatApi.save).mock.calls[0][0].title).toBe("How big is the KV cache?");
  });

  it("renames inline from the header and names a chat with the model", async () => {
    localStorage.setItem("anvil.chat.last", "c-gguf");
    render(<Chat />);
    await ready();
    await waitFor(() => expect(within(titlebar()).getByText("Parse a GGUF header")).toBeInTheDocument());
    await userEvent.click(within(titlebar()).getByRole("button", { name: /parse a gguf header/i }));
    const input = within(titlebar()).getByRole("textbox", { name: /chat title/i });
    await userEvent.clear(input);
    await userEvent.type(input, "GGUF reader{Enter}");
    await waitFor(() => expect(chatApi.save).toHaveBeenCalledWith(expect.objectContaining({ id: "c-gguf", title: "GGUF reader" })));

    await userEvent.click(within(titlebar()).getByRole("button", { name: /^chat actions$/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /name with the model/i }));
    expect(chatApi.suggestTitle).toHaveBeenCalledWith("http://127.0.0.1:1235", "qwen3.6-35b-a3b", f.savedChats[1].messages[0].content, f.savedChats[1].messages[1].content);
    await waitFor(() => expect(chatApi.save).toHaveBeenCalledWith(expect.objectContaining({ id: "c-gguf", title: "KV cache quantization" })));
  });

  it("deletes the open chat from the header, and Undo stores it again", async () => {
    localStorage.setItem("anvil.chat.last", "c-gguf");
    withToasts(<Chat />);
    await ready();
    await waitFor(() => expect(within(titlebar()).getByText("Parse a GGUF header")).toBeInTheDocument());
    await userEvent.click(within(titlebar()).getByRole("button", { name: /^delete this chat$/i }));
    const dialog = screen.getByRole("dialog", { name: /delete this chat/i });
    await userEvent.click(within(dialog).getByRole("button", { name: /delete chat/i }));
    await waitFor(() => expect(chatApi.remove).toHaveBeenCalledWith("c-gguf"));
    expect(await screen.findByText("Start the conversation")).toBeInTheDocument();
    vi.mocked(chatApi.save).mockClear();
    await userEvent.click(await screen.findByRole("button", { name: /^undo$/i }));
    await waitFor(() => expect(chatApi.save).toHaveBeenCalledWith(expect.objectContaining({ id: "c-gguf", created_at: "2026-11-29T15:00:00.000Z" })));
    await waitFor(() => expect(within(titlebar()).getByText("Parse a GGUF header")).toBeInTheDocument());
  });

  it("deletes a chat from its hover button in the list, and every chat in a folder", async () => {
    withToasts(<Chat />);
    await ready();
    const list = screen.getByRole("navigation", { name: /chats/i });
    await userEvent.click(await within(list).findByRole("button", { name: /^delete fan curve for the lab box$/i }));
    await userEvent.click(within(screen.getByRole("dialog", { name: /delete this chat/i })).getByRole("button", { name: /delete chat/i }));
    await waitFor(() => expect(chatApi.remove).toHaveBeenCalledWith("c-lab"));

    vi.mocked(chatApi.remove).mockClear();
    await userEvent.click(within(list).getByRole("button", { name: /folder actions for work/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /delete all chats in folder \(1\)/i }));
    const dialog = screen.getByRole("dialog", { name: /delete every chat in work/i });
    await userEvent.click(within(dialog).getByRole("button", { name: /delete 1 chat/i }));
    await waitFor(() => expect(chatApi.remove).toHaveBeenCalledWith("c-kv"));
    expect(chatApi.remove).toHaveBeenCalledTimes(1);
    expect(chatApi.folderDelete).not.toHaveBeenCalled();
  });

  it("deletes one message, with Undo", async () => {
    localStorage.setItem("anvil.chat.last", "c-gguf");
    withToasts(<Chat />);
    await ready();
    const thread = await screen.findByRole("log", { name: /messages/i });
    await within(thread).findByText(/parses a GGUF header/);
    await userEvent.click(within(thread).getByRole("button", { name: /delete this reply/i }));
    await waitFor(() => expect(chatApi.save).toHaveBeenCalledWith(expect.objectContaining({ id: "c-gguf", messages: [expect.objectContaining({ id: "u2" })] })));
    expect(within(thread).queryByRole("button", { name: /copy code/i })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: /^undo$/i }));
    await waitFor(() => expect(vi.mocked(chatApi.save).mock.calls.at(-1)![0].messages).toHaveLength(2));
  });

  it("has a focus mode that hides the list, settings and pickers, remembered, with Ctrl+Shift+M", async () => {
    render(<Chat />);
    await ready();
    expect(screen.getByRole("navigation", { name: /chats/i })).toBeInTheDocument();
    await userEvent.click(within(titlebar()).getByRole("button", { name: /^focus mode$/i }));
    expect(screen.queryByRole("navigation", { name: /chats/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: /chat settings/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^engine$/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^message/i)).toBeInTheDocument();
    expect(localStorage.getItem("anvil.chat.focus")).toBe("1");
    await userEvent.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    expect(screen.getByRole("navigation", { name: /chats/i })).toBeInTheDocument();
    expect(localStorage.getItem("anvil.chat.focus")).toBe("0");
  });

  it("lets you hide header controls", async () => {
    render(<Chat />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /customize the chat header/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /hide the engine picker/i }));
    expect(screen.queryByLabelText(/^engine$/i)).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("anvil.chat.header")!).engine).toBe(false);
    expect(screen.getByLabelText(/^model$/i)).toBeInTheDocument();
  });

  it("ignores shortcuts while another page is shown", async () => {
    const { container } = render(<Chat active={false} />);
    expect(container.querySelector(".chat-page")).toHaveAttribute("hidden");
    await userEvent.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    expect(localStorage.getItem("anvil.chat.focus")).toBeNull();
  });

  it("draws the app's avatars and saves new ones from the library", async () => {
    vi.mocked(chatApi.library).mockResolvedValue({ ...f.chatLibrary, avatars: { user: { kind: "initials", text: "LA", color: "#2f6690", image: "" }, assistant: { kind: "emoji", text: "🦊", color: "", image: "" } } });
    localStorage.setItem("anvil.chat.last", "c-gguf");
    render(<Chat />);
    await ready();
    const thread = await screen.findByRole("log", { name: /messages/i });
    await waitFor(() => expect(within(thread).getByText("LA")).toBeInTheDocument());
    expect(within(thread).getByText("🦊")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /folders and memories/i }));
    const drawer = screen.getByRole("dialog", { name: /folders and memories/i });
    await userEvent.click(within(drawer).getByRole("button", { name: /^avatars/i }));
    const ai = within(drawer).getByRole("group", { name: /^assistant avatar style$/i });
    await userEvent.click(within(ai).getByRole("button", { name: /^initials$/i }));
    await userEvent.click(within(drawer).getByRole("button", { name: /save avatars/i }));
    expect(chatApi.avatarsSave).toHaveBeenCalledWith(expect.objectContaining({ assistant: expect.objectContaining({ kind: "initials", text: "AI" }) }));
  });

  it("renders your own messages as Markdown, keeping line breaks", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    const box = screen.getByLabelText(/^message/i);
    await userEvent.type(box, "first line{Shift>}{Enter}{/Shift}second with `code`");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await act(async () => {});
    act(() => l.done({ job: 31, kind: "chat", ok: true, message: "done", value: null }));
    const thread = screen.getByRole("log", { name: /messages/i });
    const bubble = (await within(thread).findByText("code", { selector: "code" })).closest(".msg.user")!;
    expect(bubble.querySelector("br")).not.toBeNull();
  });

  it("saves a reply while it streams, so closing Anvil keeps most of it", async () => {
    const l = captureListeners();
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    render(<Chat />);
    await ready();
    await userEvent.type(screen.getByLabelText(/^message/i), "Write a lot{Enter}");
    await waitFor(() => expect(vi.mocked(chatApi.stream).mock.results[0]?.value).toBeDefined());
    await act(async () => {});
    const saves = () => vi.mocked(chatApi.save).mock.calls.length;
    const before = saves();
    act(() => l.delta({ job: 31, content: "Part one. ", reasoning: "" }));
    expect(saves()).toBe(before);
    now += 3000;
    act(() => l.delta({ job: 31, content: "Part two.", reasoning: "" }));
    await waitFor(() => expect(saves()).toBe(before + 1));
    expect(vi.mocked(chatApi.save).mock.calls.at(-1)![0].messages[1].content).toBe("Part one. Part two.");
    vi.mocked(Date.now).mockRestore();
  });

  it("marks a reply that was cut off by closing the app", async () => {
    const cut: SavedChat = { ...f.savedChats[2], messages: [...f.savedChats[2].messages, { id: "a9", role: "assistant", content: "", reasoning: "", attachments: [], model: "qwen3.6-35b-a3b", stats: null, error: null, created_at: "" }] };
    vi.mocked(chatApi.get).mockResolvedValue(cut);
    localStorage.setItem("anvil.chat.last", "c-lab");
    render(<Chat />);
    expect(await screen.findByText(/interrupted before it finished/i)).toBeInTheDocument();
  });
});

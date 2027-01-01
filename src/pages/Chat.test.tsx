import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, act, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockChatApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), chatApi: mockChatApi() };
});

import { api, chatApi, type ChatDelta, type DownloadItem, type JobDoneEvent } from "../lib/api";
import * as f from "../test/fixtures";
import * as attachments from "../lib/attachments";
import { ScannedPdf } from "../lib/documents";
import Chat from "./Chat";
import { setIntent } from "../lib/intents";
import { modelIntent } from "../lib/nav";

function captureListeners() {
  let onDelta: ((e: ChatDelta) => void) | undefined;
  let onDone: ((e: JobDoneEvent) => void) | undefined;
  vi.mocked(api.onChatDelta).mockImplementation(async (cb) => {
    onDelta = cb;
    return () => {};
  });
  vi.mocked(api.onJobDone).mockImplementation(async (cb) => {
    onDone = cb;
    return () => {};
  });
  return { delta: (e: ChatDelta) => onDelta?.(e), done: (e: JobDoneEvent) => onDone?.(e) };
}

const modelSelect = () => screen.getByLabelText(/^model$/i) as HTMLSelectElement;
const ready = () => waitFor(() => expect(modelSelect().value).toBe("qwen3.6-35b-a3b"));
const lastStream = () => vi.mocked(chatApi.stream).mock.calls.at(-1)![0];

describe("Chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 131072, source: "engine" });
  });

  it("picks a running engine and its loaded model, thinking off", async () => {
    render(<Chat />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Chat");
    await ready();
    expect((screen.getByLabelText(/^engine$/i) as HTMLSelectElement).value).toBe("http://127.0.0.1:1235");
    const thinking = screen.getByLabelText(/^thinking/i) as HTMLSelectElement;
    expect(thinking.selectedOptions[0].textContent).toMatch(/^off/);
    expect(Array.from(modelSelect().options).map((o) => o.value)).not.toContain("text-embedding-nomic");
    expect(await screen.findByText(/128K tokens, as loaded/)).toBeInTheDocument();
    expect(chatApi.modelCaps).toHaveBeenCalledWith("http://127.0.0.1:1235", "lmstudio", "qwen3.6-35b-a3b");
  });

  it("puts an everyday starter in the composer for editing without sending it", async () => {
    render(<Chat />);
    await ready();
    const starter = await screen.findByRole("button", { name: /cook with rice/i });
    await userEvent.click(starter);
    const box = screen.getByLabelText(/^message/i);
    expect(box).toHaveValue(starter.textContent);
    expect(box).toHaveFocus();
    expect(chatApi.stream).not.toHaveBeenCalled();
  });

  it("starts an everyday job, and sends it only once there is a text to work on", async () => {
    render(<Chat />);
    await ready();
    const box = screen.getByLabelText(/^message/i);
    await userEvent.type(box, "me and laura has finish");
    await userEvent.click(await screen.findByRole("button", { name: "Fix my writing" }));
    expect((box as HTMLTextAreaElement).value).toMatch(/^Correct the spelling[^]+\n\nme and laura has finish$/);
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    await userEvent.clear(box);
    const picker = vi.spyOn(screen.getByTestId("attach-input"), "click");
    await userEvent.click(screen.getByRole("button", { name: "Summarize a document" }));
    expect(picker).toHaveBeenCalledOnce();
    expect(screen.getByText(/Attach the document with the paperclip/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await waitFor(() => expect(box).toHaveFocus());
    await userEvent.type(box, "Water is cut on Tuesday.");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    expect(chatApi.stream).not.toHaveBeenCalled();
  });

  it("opens on the engine and model chosen from Home's Running row", async () => {
    setIntent("chat", modelIntent({ engine_url: "http://127.0.0.1:8080", model: "local-coder" }));
    render(<Chat />);
    await waitFor(() => expect((screen.getByLabelText(/^engine$/i) as HTMLSelectElement).value).toBe("http://127.0.0.1:8080"));
    await waitFor(() => expect(modelSelect().value).toBe("local-coder"));
  });

  it("sends with the system prompt and memories, streams Markdown and saves the chat", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    await userEvent.type(screen.getByLabelText(/^system prompt/i), "Be brief.");
    await userEvent.type(screen.getByLabelText(/^message/i), "Hello there");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(chatApi.stream).toHaveBeenCalledWith({
      base_url: "http://127.0.0.1:1235",
      model: "qwen3.6-35b-a3b",
      messages: [
        { role: "system", content: "Be brief.\n\nNotes the user asked you to remember:\n- I use Windows 11 and PowerShell." },
        { role: "user", content: "Hello there" },
      ],
      thinking: "off",
      max_tokens: 4096,
      temperature: null,
    });
    const saved = vi.mocked(chatApi.save).mock.calls[0][0];
    expect(saved.title).toBe("Hello there");
    expect(saved.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect((screen.getByLabelText(/^message/i) as HTMLTextAreaElement).value).toBe("");
    await waitFor(() => expect(vi.mocked(chatApi.stream).mock.results[0].value).toBeDefined());
    await act(async () => {});
    act(() => {
      l.delta({ job: 31, content: "Use **q8_0**.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n", reasoning: "" });
      l.delta({ job: 99, content: "other job", reasoning: "" });
    });
    expect(await screen.findByText("q8_0", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.queryByText(/other job/)).not.toBeInTheDocument();
    act(() => {
      l.done({ job: 31, kind: "chat", ok: true, message: "done", value: JSON.stringify({ ttft_s: 0.08, seconds: 1.2, completion_tokens: 9, tokens_per_s: 212.4, finish_reason: "stop" }) });
    });
    expect(await screen.findByText(/212\.4 tok\/s/)).toBeInTheDocument();
    expect(screen.getByText("9 tokens")).toBeInTheDocument();
    const final = vi.mocked(chatApi.save).mock.calls.at(-1)![0];
    expect(final.messages[1].content).toContain("Use **q8_0**.");
    expect(final.messages[1].stats?.tokens_per_s).toBe(212.4);
  });

  it("keeps a reply that arrives before the job id (an instant answer or error)", async () => {
    const l = captureListeners();
    let resolveId: (id: number) => void = () => {};
    vi.mocked(chatApi.stream).mockImplementationOnce(() => new Promise<number>((r) => { resolveId = r; }));
    render(<Chat />);
    await ready();
    await userEvent.type(screen.getByLabelText(/^message/i), "Quick");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    act(() => {
      l.delta({ job: 77, content: "Instant answer", reasoning: "" });
      l.done({ job: 77, kind: "chat", ok: true, message: "done", value: JSON.stringify({ ttft_s: 0.01, seconds: 0.1, completion_tokens: 2, tokens_per_s: 20, finish_reason: "stop" }) });
    });
    await act(async () => resolveId(77));
    expect(await screen.findByText("Instant answer")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^stop/i })).not.toBeInTheDocument();
  });

  it("Stop works before the job id comes back, and cancels that job on arrival", async () => {
    captureListeners();
    let resolveId: (id: number) => void = () => {};
    vi.mocked(chatApi.stream).mockImplementationOnce(() => new Promise<number>((r) => { resolveId = r; }));
    render(<Chat />);
    await ready();
    await userEvent.type(screen.getByLabelText(/^message/i), "Slow");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await userEvent.click(screen.getByRole("button", { name: /^stop/i }));
    expect(screen.queryByRole("button", { name: /^stop/i })).not.toBeInTheDocument();
    await act(async () => resolveId(88));
    expect(api.jobCancel).toHaveBeenCalledWith(88);
  });

  it("keeps history, can stop, regenerate and edit and resend", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    await userEvent.click(screen.getByRole("switch", { name: /include memories/i }));
    await userEvent.type(screen.getByLabelText(/^message/i), "One");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await act(async () => {});
    act(() => {
      l.delta({ job: 31, content: "Uno", reasoning: "Let me consider" });
    });
    expect(await screen.findByText(/Let me consider/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^stop/i }));
    expect(api.jobCancel).toHaveBeenCalledWith(31);
    act(() => l.done({ job: 31, kind: "chat", ok: true, message: "done", value: null }));
    await screen.findByText("Uno");

    await userEvent.type(screen.getByLabelText(/^message/i), "Two");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(lastStream().messages).toEqual([
      { role: "user", content: "One" },
      { role: "assistant", content: "Uno" },
      { role: "user", content: "Two" },
    ]);
    await act(async () => {});
    act(() => {
      l.delta({ job: 31, content: "Dos", reasoning: "" });
      l.done({ job: 31, kind: "chat", ok: true, message: "done", value: null });
    });
    await screen.findByText("Dos");

    await userEvent.click(screen.getByRole("button", { name: /regenerate/i }));
    expect(lastStream().messages.at(-1)).toEqual({ role: "user", content: "Two" });
    expect(lastStream().messages).toHaveLength(3);
    await act(async () => {});
    act(() => l.done({ job: 31, kind: "chat", ok: true, message: "done", value: null }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^stop/i })).not.toBeInTheDocument());

    const edits = screen.getAllByRole("button", { name: /^edit$/i });
    await userEvent.click(edits[0]);
    const box = screen.getByLabelText(/^message/i) as HTMLTextAreaElement;
    expect(box.value).toBe("One");
    await userEvent.clear(box);
    await userEvent.type(box, "Uno, please");
    await userEvent.click(screen.getByRole("button", { name: /^resend/i }));
    expect(lastStream().messages).toEqual([{ role: "user", content: "Uno, please" }]);
  });

  it("lists saved chats with pinned and folders, opens, searches and deletes with confirm", async () => {
    render(<Chat />);
    await ready();
    const list = screen.getByRole("navigation", { name: /chats/i });
    expect(await within(list).findByText("Pinned")).toBeInTheDocument();
    expect(within(list).getByText("KV cache: f16 or q8_0?")).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: /work/i, expanded: true })).toBeInTheDocument();

    await userEvent.click(within(list).getByText("Parse a GGUF header"));
    expect(chatApi.get).toHaveBeenCalledWith("c-gguf");
    expect(await screen.findByText("import", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /copy code/i })).toBeInTheDocument();

    await userEvent.type(within(list).getByRole("searchbox", { name: /search chats/i }), "fan");
    await waitFor(() => expect(chatApi.list).toHaveBeenLastCalledWith("fan"));

    await userEvent.click(within(list).getByRole("button", { name: /actions for parse a gguf header/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /delete/i }));
    const dialog = screen.getByRole("dialog", { name: /delete this chat/i });
    await userEvent.click(within(dialog).getByRole("button", { name: /delete chat/i }));
    expect(chatApi.remove).toHaveBeenCalledWith("c-gguf");
  });

  it("renames, pins, exports and imports chats", async () => {
    render(<Chat />);
    await ready();
    const list = screen.getByRole("navigation", { name: /chats/i });
    await within(list).findByText("Parse a GGUF header");
    await userEvent.click(within(list).getByRole("button", { name: /actions for parse a gguf header/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /rename/i }));
    const title = within(list).getByRole("textbox", { name: /chat title/i });
    await userEvent.clear(title);
    await userEvent.type(title, "GGUF header parser{Enter}");
    await waitFor(() => expect(chatApi.save).toHaveBeenCalledWith(expect.objectContaining({ id: "c-gguf", title: "GGUF header parser" })));

    await userEvent.click(within(list).getByRole("button", { name: /actions for fan curve/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /pin to top/i }));
    await waitFor(() => expect(chatApi.save).toHaveBeenCalledWith(expect.objectContaining({ id: "c-lab", pinned: true })));

    await userEvent.click(within(list).getByRole("button", { name: /actions for fan curve/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /export as markdown/i }));
    expect(chatApi.exportChats).toHaveBeenCalledWith(["c-lab"], "markdown");

    await userEvent.click(within(list).getByRole("button", { name: /chat list options/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /export all as json/i }));
    expect(chatApi.exportChats).toHaveBeenCalledWith(null, "json");

    const file = new File([JSON.stringify({ schema: "anvil-chats/1", chats: [] })], "chats.json", { type: "application/json" });
    await userEvent.upload(screen.getByTestId("import-input"), file);
    await waitFor(() => expect(chatApi.importChats).toHaveBeenCalledWith(expect.stringContaining("anvil-chats/1")));
  });

  it("manages folders and memories, and a folder's prompt and memories reach its chats", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /folders and memories/i }));
    const drawer = screen.getByRole("dialog", { name: /folders and memories/i });
    expect(within(drawer).getByText("Work")).toBeInTheDocument();
    await userEvent.click(within(drawer).getByRole("button", { name: /^memories/i }));
    expect(within(drawer).getByText("I use Windows 11 and PowerShell.")).toBeInTheDocument();
    await userEvent.type(within(drawer).getByLabelText(/^new memory/i), "Answer in metric units.");
    await userEvent.click(within(drawer).getByRole("button", { name: /add memory/i }));
    expect(chatApi.memorySave).toHaveBeenCalledWith(expect.objectContaining({ id: "", text: "Answer in metric units.", folder_id: null, enabled: true }));
    await userEvent.click(within(drawer).getByRole("button", { name: /export memories/i }));
    expect(chatApi.exportChats).toHaveBeenCalledWith(null, "memories");
    await userEvent.click(within(drawer).getByRole("button", { name: /close panel/i }));

    // A new chat in the Work folder uses the folder's prompt and its memory.
    const list = screen.getByRole("navigation", { name: /chats/i });
    await userEvent.click(within(list).getByRole("button", { name: /new chat in work/i }));
    await userEvent.type(screen.getByLabelText(/^message/i), "Hi");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    const sys = lastStream().messages[0];
    expect(sys.role).toBe("system");
    expect(sys.content).toContain("Answer briefly. Cite file names.");
    expect(sys.content).toContain("My GPU is an RTX 5090");
    expect(sys.content).not.toContain("Prefer Python examples.");
    void l;
  });

  it("attaches a scan as pictures of its pages, and offers the ones that fit the model", async () => {
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: true, context_length: 8192, source: "engine" });
    const page = (n: number) => ({ kind: "image" as const, name: `bill.pdf, page ${n}`, mime: "image/jpeg", data: "data:image/jpeg;base64,AAAA" });
    const read = vi.spyOn(attachments, "readAttachment").mockRejectedValue(new ScannedPdf("bill.pdf has no text"));
    const scan = vi.spyOn(attachments, "readScan").mockResolvedValue({ pages: 12, attachments: Array.from({ length: 10 }, (_, i) => page(i + 1)) });
    try {
      render(<Chat />);
      await ready();
      await userEvent.upload(screen.getByTestId("attach-input"), new File(["x"], "bill.pdf", { type: "application/pdf" }));
      expect(await screen.findByRole("button", { name: "Remove bill.pdf, page 10" })).toBeInTheDocument();
      expect(screen.queryByText("bill.pdf has no text")).toBeNull();
      await userEvent.type(screen.getByLabelText(/^message/i), "When is it due?");
      expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
      const keep = screen.getByRole("button", { name: /^Keep the first \d$/ });
      await userEvent.click(keep);
      const left = screen.getAllByRole("button", { name: /^Remove bill\.pdf, page/ });
      expect(left).toHaveLength(Number(/\d/.exec(keep.textContent ?? "")?.[0]));
      expect(left[0]).toHaveAccessibleName("Remove bill.pdf, page 1");
      expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
      await userEvent.click(screen.getByRole("button", { name: "Remove all pictures" }));
      expect(screen.queryByRole("button", { name: /^Remove bill/ })).toBeNull();
    } finally {
      read.mockRestore();
      scan.mockRestore();
    }
  });

  it("says which pages of a PDF are pictures, and attaches just those", async () => {
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: true, context_length: 32768, source: "engine" });
    const read = vi.spyOn(attachments, "readAttachment").mockImplementation(async (file, onScanned) => {
      if (file.name === "lease.pdf") onScanned?.([2, 5]);
      return { kind: "text", name: file.name, mime: "application/pdf", data: "[Page 1]\nLease" };
    });
    const picture = (n: number) => ({ kind: "image" as const, name: `lease.pdf, page ${n}`, mime: "image/jpeg", data: "data:image/jpeg;base64,AAAA" });
    const scan = vi.spyOn(attachments, "readScan").mockResolvedValue({ pages: 6, attachments: [picture(2), picture(5)] });
    try {
      render(<Chat />);
      await ready();
      const lease = new File(["x"], "lease.pdf", { type: "application/pdf" });
      await userEvent.upload(screen.getByTestId("attach-input"), [lease, new File(["x"], "plain.pdf", { type: "application/pdf" })]);
      expect(await screen.findByText(/Pages 2, 5 of lease\.pdf are pictures/)).toBeInTheDocument();
      // Without the file there is nothing to say; attached again, it is said again.
      await userEvent.click(screen.getByRole("button", { name: "Remove lease.pdf" }));
      expect(screen.queryByText(/are pictures/)).toBeNull();
      await userEvent.upload(screen.getByTestId("attach-input"), lease);
      await userEvent.click(await screen.findByRole("button", { name: "Attach them as pictures" }));
      expect(scan).toHaveBeenCalledWith(lease, [2, 5]);
      expect(await screen.findByRole("button", { name: "Remove lease.pdf, page 5" })).toBeInTheDocument();
      expect(screen.queryByText(/are pictures/)).toBeNull();
    } finally {
      read.mockRestore();
      scan.mockRestore();
    }
  });

  it("offers to keep the part of a long file that fits the model", async () => {
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 8192, source: "engine" });
    render(<Chat />);
    await screen.findByLabelText("Message");
    const text = Array.from({ length: 40 }, (_, i) => `[Page ${i + 1}]\n${"word ".repeat(200)}`).join("\n\n");
    const file = Object.assign(new File([text], "manual.txt", { type: "text/plain" }), { text: async () => text });
    fireEvent.change(screen.getByTestId("attach-input"), { target: { files: [file] } });
    const keep = await screen.findByRole("button", { name: /^Keep the first \d+ of 40 pages$/ });
    expect(screen.getByText(/manual.txt is too long for this model/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await userEvent.click(keep);
    expect(screen.queryByText(/is too long for this model/)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  it("keeps the parts of a long file that the question is about", async () => {
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 8192, source: "engine" });
    render(<Chat />);
    const box = await screen.findByLabelText("Message");
    const text = Array.from({ length: 40 }, (_, i) => `[Page ${i + 1}]\n${"word ".repeat(200)}${i === 32 ? "The warranty lasts three years." : ""}`).join("\n\n");
    const file = Object.assign(new File([text], "manual.txt", { type: "text/plain" }), { text: async () => text });
    fireEvent.change(screen.getByTestId("attach-input"), { target: { files: [file] } });
    expect(await screen.findByText(/Write your question first/)).toBeInTheDocument();
    await userEvent.type(box, "zebras");
    await userEvent.click(screen.getByRole("button", { name: "Keep the parts about my question" }));
    expect(screen.getByText(/has the words of your question/)).toBeInTheDocument();
    await userEvent.clear(box);
    await userEvent.type(box, "How long is the warranty?");
    await userEvent.click(screen.getByRole("button", { name: "Keep the parts about my question" }));
    expect(screen.queryByText(/is too long for this model|has the words of your question/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const sent = JSON.stringify(lastStream().messages);
    expect(sent).toContain("three years");
    expect(sent).toContain("[Page 33]");
    expect(sent).not.toContain("[Page 39]");
  });

  it("keeps every answer, and asks another model for one", async () => {
    const l = captureListeners();
    vi.mocked(chatApi.stream).mockResolvedValue(31);
    render(<Chat />);
    await ready();
    await userEvent.type(screen.getByLabelText(/^message/i), "Capital of Peru?");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await act(async () => {});
    const answer = (content: string) => act(() => {
      l.delta({ job: 31, content, reasoning: "" });
      l.done({ job: 31, kind: "chat", ok: true, message: "done", value: JSON.stringify({ seconds: 2, tokens_per_s: 40, completion_tokens: 80 }) });
    });
    answer("Lima.");
    await screen.findByText("Lima.");
    expect(screen.queryByText(/^Answer 1/)).toBeNull();
    await new Promise((r) => setTimeout(r, 5));

    await userEvent.click(screen.getByRole("button", { name: "Ask another model" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^local-coder/ }));
    await waitFor(() => expect(lastStream()).toMatchObject({ base_url: "http://127.0.0.1:8080", model: "local-coder" }));
    expect(lastStream().messages.filter((m) => m.role !== "system")).toEqual([{ role: "user", content: "Capital of Peru?" }]);
    answer("It is Lima, in Peru.");
    expect(await screen.findByText("Answer 2 of 2")).toBeInTheDocument();
    // The chat itself stays on its own model.
    expect(modelSelect().value).toBe("qwen3.6-35b-a3b");

    await userEvent.click(screen.getByRole("button", { name: "Compare" }));
    const dialog = screen.getByRole("dialog", { name: "Compare answers" });
    expect(within(dialog).getByText("Lima.")).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "local-coder" })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Go on with this one" }));
    expect(screen.getByText("Answer 1 of 2")).toBeInTheDocument();
    const saved = vi.mocked(chatApi.save).mock.calls.at(-1)![0].messages.at(-1)!;
    expect(saved).toMatchObject({ content: "Lima.", model: "qwen3.6-35b-a3b" });
    expect(saved.versions).toMatchObject([{ content: "It is Lima, in Peru.", model: "local-coder" }]);

    // The next message goes on with the answer that is shown, and then the choice is made.
    await userEvent.type(screen.getByLabelText(/^message/i), "And of Chile?");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(lastStream().messages.filter((m) => m.role === "assistant")).toEqual([{ role: "assistant", content: "Lima." }]);
    await act(async () => {});
    answer("Santiago.");
    expect(screen.queryByRole("button", { name: "Next answer" })).toBeNull();
    expect(screen.getByRole("button", { name: "Compare" })).toBeInTheDocument();
  });

  describe("a document read whole, in parts", () => {
    const text = Array.from({ length: 40 }, (_, i) => `[Page ${i + 1}]\n${"word ".repeat(200)}`).join("\n\n");
    // The other tests get the usual stand-ins back.
    afterEach(() => {
      vi.mocked(chatApi.stream).mockReset().mockResolvedValue(31);
      vi.mocked(api.onChatDelta).mockReset().mockResolvedValue(() => {});
      vi.mocked(api.onJobDone).mockReset().mockResolvedValue(() => {});
    });
    /** Every listener hears every event, as in the app: Chat's own and the one that takes notes. */
    function hearAll() {
      const [deltas, dones] = [new Set<(e: ChatDelta) => void>(), new Set<(e: JobDoneEvent) => void>()];
      vi.mocked(api.onChatDelta).mockImplementation(async (cb) => { deltas.add(cb); return () => { deltas.delete(cb); }; });
      vi.mocked(api.onJobDone).mockImplementation(async (cb) => { dones.add(cb); return () => { dones.delete(cb); }; });
      return {
        listeners: () => deltas.size,
        reply: (job: number, content: string, end: Partial<JobDoneEvent> = {}) => {
          deltas.forEach((f) => f({ job, content, reasoning: "" }));
          dones.forEach((f) => f({ job, kind: "chat", ok: true, message: "done", value: null, ...end }));
        },
      };
    }
    async function attachLong() {
      vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 8192, source: "engine" });
      render(<Chat />);
      const box = await screen.findByLabelText("Message");
      const file = Object.assign(new File([text], "manual.txt", { type: "text/plain" }), { text: async () => text });
      fireEvent.change(screen.getByTestId("attach-input"), { target: { files: [file] } });
      const all = await screen.findByRole("button", { name: /^Read all of it in \d+ parts$/ });
      return { box, all };
    }

    it("sends notes on every part in its place, about the question", async () => {
      const engine = hearAll();
      let job = 100;
      vi.mocked(chatApi.stream).mockImplementation(async () => {
        const id = ++job;
        // The first answer is there before the call says which job it is.
        if (id === 101) engine.reply(id, "fact 101");
        else setTimeout(() => act(() => engine.reply(id, `fact ${id}`)), 0);
        return id;
      });
      const { box, all } = await attachLong();
      const parts = Number(/\d+/.exec(all.textContent!)![0]);
      await userEvent.type(box, "What does it cost?");
      await userEvent.click(all);
      expect(await screen.findByRole("button", { name: "Remove manual.txt (notes)" })).toBeInTheDocument();
      const asked = vi.mocked(chatApi.stream).mock.calls.map((c) => c[0]);
      expect(asked).toHaveLength(parts);
      expect(asked[0]).toMatchObject({ thinking: "off", model: "qwen3.6-35b-a3b" });
      expect(JSON.stringify(asked[0].messages)).toContain("What does it cost?");
      // Every page was read once.
      const read = asked.map((a) => JSON.stringify(a.messages)).join("");
      for (let n = 1; n <= 40; n++) expect(read.split(`[Page ${n}]`)).toHaveLength(2);
      expect(engine.listeners()).toBe(1);
      expect(chatApi.save).not.toHaveBeenCalled();

      await userEvent.click(screen.getByRole("button", { name: "Send" }));
      const sent = JSON.stringify(lastStream().messages);
      expect(sent).toContain("[Notes on part 1 of");
      expect(sent).toContain("pages 1 to ");
      expect(sent).toContain(`fact ${100 + parts}`);
      expect(sent).not.toContain("word word");
    });

    it("can be stopped, and says when it fails", async () => {
      const engine = hearAll();
      vi.mocked(chatApi.stream).mockResolvedValue(7);
      const { all } = await attachLong();
      await userEvent.click(all);
      expect(await screen.findByText(/Taking notes on manual\.txt: part 1 of/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
      await waitFor(() => expect(chatApi.stream).toHaveBeenCalledTimes(1));
      await userEvent.click(screen.getByRole("button", { name: "Stop" }));
      expect(api.jobCancel).toHaveBeenCalledWith(7);
      await userEvent.click(await screen.findByRole("button", { name: /^Read all of it/ }));
      await waitFor(() => expect(chatApi.stream).toHaveBeenCalledTimes(2));
      act(() => engine.reply(7, "", { ok: false, message: "the engine went away" }));
      expect(await screen.findByText(/Could not read all of manual\.txt: the engine went away/)).toBeInTheDocument();
      // Taking the file off ends it as well.
      await userEvent.click(await screen.findByRole("button", { name: /^Read all of it/ }));
      await waitFor(() => expect(chatApi.stream).toHaveBeenCalledTimes(3));
      await userEvent.click(screen.getByRole("button", { name: "Remove manual.txt" }));
      await waitFor(() => expect(api.jobCancel).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByText(/Taking notes/)).toBeNull());
    });
  });

  it("attaches images and text files, and warns when the model cannot read images", async () => {
    render(<Chat />);
    await ready();
    await waitFor(() => expect(chatApi.modelCaps).toHaveBeenCalled());
    const png = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    const notes = new File(["alpha\nbeta"], "notes.txt", { type: "text/plain" });
    fireEvent.change(screen.getByTestId("attach-input"), { target: { files: [png, notes] } });
    expect(await screen.findByText("shot.png")).toBeInTheDocument();
    expect(await screen.findByText("notes.txt")).toBeInTheDocument();
    expect(screen.getByText(/does not read images/i)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^message/i), "What is this?");
    expect(screen.getByRole("button", { name: /^send/i })).toBeDisabled();

    // A vision model takes it as OpenAI content parts with a data: URL.
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: true, context_length: 32768, source: "engine" });
    await userEvent.selectOptions(screen.getByLabelText(/^engine$/i), "http://127.0.0.1:8080");
    await waitFor(() => expect(screen.getByRole("button", { name: /^send/i })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    const user = lastStream().messages.at(-1)!;
    expect(lastStream().model).toBe("local-coder");
    expect(Array.isArray(user.content)).toBe(true);
    const parts = user.content as { type: string; text?: string; image_url?: { url: string } }[];
    expect(parts[0]).toEqual({ type: "text", text: "Attached file notes.txt:\n```\nalpha\nbeta\n```\n\nWhat is this?" });
    expect(parts[1].type).toBe("image_url");
    expect(parts[1].image_url!.url).toMatch(/^data:image\/png;base64,/);
  });

  describe("a model without its vision file", () => {
    const at = "http://127.0.0.1:8080";
    const file = "C:/Users/me/Anvil/models/unsloth/Coder-GGUF/Coder-Q4_K_M.gguf";
    const download = { repo: "unsloth/Coder-GGUF", path: "mmproj-F16.gguf", bytes: 900_000_000 };
    const item = { id: "d1", repo: download.repo, path: download.path, dest: "", total: download.bytes, downloaded: 90_000_000, state: "running" } as unknown as DownloadItem;
    let queue: (items: DownloadItem[]) => void = vi.fn();
    const attach = async () => {
      render(<Chat />);
      await ready();
      await userEvent.selectOptions(screen.getByLabelText(/^engine$/i), at);
      fireEvent.change(screen.getByTestId("attach-input"), { target: { files: [new File([new Uint8Array([137, 80])], "bill.png", { type: "image/png" })] } });
      await screen.findByText("bill.png");
    };
    beforeEach(() => {
      vi.mocked(api.onDownloads).mockImplementation(async (cb) => { queue = cb; return () => undefined; });
      vi.mocked(api.downloadEnqueue).mockResolvedValue(item);
    });

    it("downloads it, loads the model again and then sends the picture", async () => {
      vi.mocked(chatApi.visionFile).mockResolvedValue({ model: file, download });
      await attach();
      await userEvent.click(await screen.findByRole("button", { name: /^Add it/ }));
      expect(api.downloadEnqueue).toHaveBeenCalledWith({ repo: download.repo, path: download.path, sha256: null, size: download.bytes });
      act(() => queue([item]));
      expect(await screen.findByText(/Downloading mmproj-F16.gguf, 10%.*loads again when it is done/)).toBeInTheDocument();
      expect(chatApi.modelReload).not.toHaveBeenCalled();
      vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: true, context_length: 32768, source: "engine" });
      act(() => queue([{ ...item, state: "done" }]));
      await waitFor(() => expect(chatApi.modelReload).toHaveBeenCalledWith(at, "local-coder"));
      await userEvent.type(screen.getByLabelText(/^message/i), "How much is it?");
      await waitFor(() => expect(screen.getByRole("button", { name: /^send/i })).toBeEnabled());
      expect(screen.queryByText(/can read pictures|does not read images/)).toBeNull();
      expect(chatApi.modelReload).toHaveBeenCalledTimes(1);
    });

    it("says why when the download or the load fails, and does not offer it twice in vain", async () => {
      vi.mocked(chatApi.visionFile).mockResolvedValue({ model: file, download });
      await attach();
      await userEvent.click(await screen.findByRole("button", { name: /^Add it/ }));
      act(() => queue([{ ...item, state: "failed", error: "No room on the disk" }]));
      expect(await screen.findByText("No room on the disk")).toBeInTheDocument();
      expect(chatApi.modelReload).not.toHaveBeenCalled();
      // The file is here now, and the load is refused; then it loads and still takes no pictures.
      vi.mocked(chatApi.visionFile).mockResolvedValue({ model: file, download: null });
      vi.mocked(chatApi.modelReload).mockRejectedValueOnce("the router does not answer");
      vi.mocked(api.downloadEnqueue).mockResolvedValue({ ...item, id: "d2" });
      await userEvent.click(screen.getByRole("button", { name: /^Add it/ }));
      act(() => queue([{ ...item, id: "d2", state: "done" }]));
      expect(await screen.findByText(/the router does not answer/)).toBeInTheDocument();
      await userEvent.click(await screen.findByRole("button", { name: "Load the model again" }));
      expect(await screen.findByText(/does not read images/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Load the model again" })).toBeNull();
    });

    it("keeps the plain message for a server Anvil did not start", async () => {
      vi.mocked(chatApi.visionFile).mockResolvedValue(null);
      await attach();
      await waitFor(() => expect(chatApi.visionFile).toHaveBeenCalledWith(at, "local-coder"));
      expect(screen.getByText(/does not read images/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Add it|Load the model again/ })).toBeNull();
    });
  });

  it("refuses unsupported files", async () => {
    render(<Chat />);
    await ready();
    const exe = new File([new Uint8Array([77, 90])], "tool.exe", { type: "application/x-msdownload" });
    fireEvent.change(screen.getByTestId("attach-input"), { target: { files: [exe] } });
    expect(await screen.findByText(/only images .* and text files can be attached/i)).toBeInTheDocument();
  });

  it("answers with a model that has a 4K context, without touching a setting", async () => {
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 4096, source: "engine" });
    render(<Chat />);
    await ready();
    await screen.findByText(/4K tokens, as loaded/);
    await userEvent.type(screen.getByLabelText(/^message/i), "Hello");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(chatApi.stream).toHaveBeenCalledTimes(1);
    const asked = lastStream().max_tokens!;
    expect(asked).toBeGreaterThan(3000);
    expect(asked).toBeLessThan(4096);
  });

  it("warns when the conversation is longer than the context", async () => {
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 4608, source: "engine" });
    render(<Chat />);
    await ready();
    await screen.findByText(/5K tokens, as loaded/);
    fireEvent.change(screen.getByLabelText(/^message/i), { target: { value: "x".repeat(4000) } });
    // The default room for a reply gives way in a small context: this message can be sent.
    expect(screen.queryByText(/newest message alone does not fit/i)).toBeNull();
    expect(screen.getByRole("button", { name: /^send/i })).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/^message/i), { target: { value: "x".repeat(16000) } });
    expect(await screen.findByText(/longer than the context/i)).toBeInTheDocument();
    expect(screen.getByText(/newest message alone does not fit/i)).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText(/^max tokens per reply/i));
    await userEvent.type(screen.getByLabelText(/^max tokens per reply/i), "256");
    await waitFor(() => expect(screen.queryByText(/newest message alone does not fit/i)).not.toBeInTheDocument());
  });

  it("renders Markdown safely: links open in the browser, raw HTML and images never run or load", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    await userEvent.type(screen.getByLabelText(/^message/i), "Links");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await act(async () => {});
    act(() => {
      l.delta({ job: 31, content: 'See [the docs](https://example.com/docs) <img src="x" onerror="alert(1)"><script>alert(2)</script> ![chart](https://example.com/c.png) [bad](javascript:alert(3))', reasoning: "" });
      l.done({ job: 31, kind: "chat", ok: true, message: "done", value: null });
    });
    const link = await screen.findByRole("link", { name: /the docs/i });
    await userEvent.click(link);
    expect(chatApi.openLink).toHaveBeenCalledWith("https://example.com/docs");
    const thread = screen.getByRole("log", { name: /messages/i });
    expect(thread.querySelector("script")).toBeNull();
    expect(thread.querySelectorAll(".bubble img")).toHaveLength(0);
    expect(within(thread).getByText(/chart \(not loaded\)/)).toBeInTheDocument();
    const bad = within(thread).getByText("bad").closest("a");
    expect(bad?.getAttribute("href") ?? "").not.toMatch(/javascript/i);
  });

  it("offers to start an engine when none is running", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([]).mockResolvedValue(f.engines);
    render(<Chat />);
    expect(await screen.findByText(/no engine is running/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^send/i })).toBeDisabled();
    const region = screen.getByRole("region", { name: /start an engine/i });
    const start = await within(region).findAllByRole("button", { name: /^start/i });
    await userEvent.click(start[0]);
    expect(api.engineStart).toHaveBeenCalledWith(f.profiles[0]);
    await ready();
  });

  it("offers to load a model when the engine has none loaded", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValue([{ ...f.engines[0], models: f.engines[0].models.map((m) => ({ ...m, loaded: false })) }]);
    render(<Chat />);
    const region = await screen.findByRole("region", { name: /load a model/i });
    await userEvent.click(within(region).getAllByRole("button", { name: /^load/i })[0]);
    expect(api.engineLaunch).toHaveBeenCalledWith({ engine: "lmstudio", model: "qwen3.6-35b-a3b", port: 1235, context: null, parallel: null });
  });

  it("has keyboard shortcuts for a new chat and stopping a reply", async () => {
    captureListeners();
    render(<Chat />);
    await ready();
    await userEvent.type(screen.getByLabelText(/^message/i), "Long one{Enter}");
    expect(chatApi.stream).toHaveBeenCalled();
    await act(async () => {});
    await userEvent.keyboard("{Escape}");
    expect(api.jobCancel).toHaveBeenCalledWith(31);
    await userEvent.keyboard("{Control>}{Shift>}o{/Shift}{/Control}");
    expect(screen.queryByText("Long one", { selector: "p" })).not.toBeInTheDocument();
    expect(screen.getByText("Start the conversation")).toBeInTheDocument();
  });
});

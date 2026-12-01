// Chat: reading pace, suggested replies and presets (docs/CHAT.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockChatApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), chatApi: mockChatApi() };
});

import { api, chatApi, type ChatDelta, type JobDoneEvent } from "../lib/api";
import * as f from "../test/fixtures";
import Chat from "./Chat";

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
const message = () => screen.getByLabelText(/^message/i) as HTMLTextAreaElement;
const STATS = JSON.stringify({ ttft_s: 0.08, seconds: 1.2, completion_tokens: 100, tokens_per_s: 212.4, finish_reason: "stop" });

async function sendAndFinish(l: ReturnType<typeof captureListeners>, text: string, reply = "Sure, here it is.") {
  await userEvent.type(message(), text);
  await userEvent.click(screen.getByRole("button", { name: /^send/i }));
  await act(async () => {});
  act(() => l.delta({ job: 31, content: reply, reasoning: "" }));
  act(() => l.done({ job: 31, kind: "chat", ok: true, message: "done", value: STATS }));
}

describe("Chat suggested replies", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 131072, source: "engine" });
  });

  it("asks after the reply, shows chips, fills the box and stores them on the reply", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    await userEvent.click(screen.getByRole("switch", { name: /suggest replies/i }));
    await sendAndFinish(l, "Tell me a story");
    await waitFor(() => expect(chatApi.suggest).toHaveBeenCalledTimes(1));
    const req = vi.mocked(chatApi.suggest).mock.calls[0][0];
    expect(req).toMatchObject({ base_url: "http://127.0.0.1:1235", model: "qwen3.6-35b-a3b" });
    expect(req.messages.at(-1)).toEqual({ role: "assistant", content: "Sure, here it is." });
    expect(await screen.findByText(/suggesting replies/i)).toBeInTheDocument();

    await act(async () => {});
    act(() => l.done({ job: 41, kind: "suggest", ok: true, message: "done", value: JSON.stringify(["Go on", "Make it scarier"]) }));
    const group = await screen.findByRole("group", { name: /suggested replies/i });
    await userEvent.click(within(group).getByRole("button", { name: "Make it scarier" }));
    expect(message().value).toBe("Make it scarier");
    const saved = vi.mocked(chatApi.save).mock.calls.at(-1)![0];
    expect(saved.messages[1].suggestions).toEqual(["Go on", "Make it scarier"]);
    expect(chatApi.stream).toHaveBeenCalledTimes(1);
  });

  it("hides suggestions when the answer fails or does not parse, and leaves the reply alone", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    await userEvent.click(screen.getByRole("switch", { name: /suggest replies/i }));
    await sendAndFinish(l, "Hi");
    await waitFor(() => expect(chatApi.suggest).toHaveBeenCalled());
    await act(async () => {});
    act(() => l.done({ job: 41, kind: "suggest", ok: true, message: "done", value: "not a list" }));
    await waitFor(() => expect(screen.queryByText(/suggesting replies/i)).not.toBeInTheDocument());
    expect(screen.queryByRole("group", { name: /suggested replies/i })).not.toBeInTheDocument();
    expect(screen.getByText("Sure, here it is.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("is off by default, cancels when a new message is sent, and can send on click", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    await sendAndFinish(l, "First");
    expect(chatApi.suggest).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("switch", { name: /suggest replies/i }));
    await userEvent.click(screen.getByRole("switch", { name: /send on click/i }));
    await userEvent.click(screen.getByRole("button", { name: /^regenerate/i }));
    await act(async () => {});
    act(() => l.delta({ job: 31, content: "Again", reasoning: "" }));
    act(() => l.done({ job: 31, kind: "chat", ok: true, message: "done", value: STATS }));
    await waitFor(() => expect(chatApi.suggest).toHaveBeenCalledTimes(1));
    await act(async () => {});
    // A new message while suggestions are being asked cancels them.
    await userEvent.type(message(), "Never mind");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(api.jobCancel).toHaveBeenCalledWith(41);
    await act(async () => {});
    act(() => l.delta({ job: 31, content: "Ok", reasoning: "" }));
    act(() => l.done({ job: 31, kind: "chat", ok: true, message: "done", value: STATS }));
    await waitFor(() => expect(chatApi.suggest).toHaveBeenCalledTimes(2));
    await act(async () => {});
    act(() => l.done({ job: 41, kind: "suggest", ok: true, message: "done", value: JSON.stringify(["Send me"]) }));
    await userEvent.click(await screen.findByRole("button", { name: "Send me" }));
    expect(vi.mocked(chatApi.stream).mock.calls.at(-1)![0].messages.at(-1)).toEqual({ role: "user", content: "Send me" });
  });

  it("shows stored suggestions of a saved chat", async () => {
    render(<Chat />);
    await ready();
    const list = screen.getByRole("navigation", { name: /chats/i });
    await userEvent.click(await within(list).findByText("KV cache: f16 or q8_0?"));
    const group = await screen.findByRole("group", { name: /suggested replies/i });
    expect(within(group).getByRole("button", { name: f.chatSuggestions[1] })).toBeInTheDocument();
    await userEvent.click(within(group).getByRole("button", { name: /hide suggested replies/i }));
    expect(screen.queryByRole("group", { name: /suggested replies/i })).not.toBeInTheDocument();
    expect(vi.mocked(chatApi.save).mock.calls.at(-1)![0].messages[1].suggestions).toEqual([]);
  });
});

describe("Chat reading pace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 131072, source: "engine" });
  });

  it("reveals a reply at the chosen pace, Show all shows the rest, and the footer has both speeds", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /^reading pace ~8/i }));
    const long = `Start ${"word ".repeat(200)}END`;
    await userEvent.type(message(), "Go");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await act(async () => {});
    act(() => l.delta({ job: 31, content: long, reasoning: "" }));
    act(() => l.done({ job: 31, kind: "chat", ok: true, message: "done", value: STATS }));
    // The model is done, the display is not: about 32 characters a second at 8 tok/s.
    expect(await screen.findByText(/shown at 8 tok\/s, the model is \d+ tokens ahead/i)).toBeInTheDocument();
    expect(screen.queryByText(/END/)).not.toBeInTheDocument();
    // The stored reply is the whole text, with the pace it was shown at.
    const saved = vi.mocked(chatApi.save).mock.calls.map((c) => c[0]).reverse().find((c) => c.messages?.[1]?.content === long)!;
    expect(saved).toBeDefined();
    expect(saved.messages[1].content).toBe(long);
    expect(saved.messages[1].pace).toBe(8);

    await userEvent.click(screen.getByRole("button", { name: /^show all$/i }));
    expect(await screen.findByText(/END/)).toBeInTheDocument();
    expect(screen.getByText(/model 212\.4 tok\/s/)).toBeInTheDocument();
    expect(screen.getByText(/shown at 8 tok\/s$/)).toBeInTheDocument();
  });

  it("Stop shows everything at once", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /^fast reader ~15/i }));
    await userEvent.type(message(), "Go");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await act(async () => {});
    act(() => l.delta({ job: 31, content: `Begin ${"text ".repeat(100)}TAIL`, reasoning: "" }));
    expect(screen.queryByText(/TAIL/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^stop/i }));
    expect(await screen.findByText(/TAIL/)).toBeInTheDocument();
  });
});

describe("Chat presets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 131072, source: "engine" });
  });

  it("a new chat starts from a preset: prompt, sampling and pace go into the request", async () => {
    const l = captureListeners();
    render(<Chat />);
    await ready();
    const picker = await screen.findByRole("group", { name: /chat setups/i });
    await userEvent.click(within(picker).getByRole("button", { name: /roleplay and story/i }));
    expect(within(picker).getByRole("button", { name: /roleplay and story/i })).toHaveAttribute("aria-pressed", "true");
    expect((screen.getByLabelText(/^chat preset/i) as HTMLSelectElement).value).toBe("story");
    expect((screen.getByLabelText(/^system prompt/i) as HTMLTextAreaElement).value).toMatch(/storyteller/);
    expect(screen.getByRole("switch", { name: /suggest replies/i })).toBeChecked();
    await userEvent.type(message(), "Once upon a time");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(chatApi.stream).toHaveBeenCalledWith(expect.objectContaining({ temperature: 1, top_p: 0.95, max_tokens: 1024, thinking: "off" }));
    await act(async () => {});
    act(() => l.delta({ job: 31, content: "The door creaked.", reasoning: "" }));
    expect(screen.getByText(/shown at 8 tok\/s/i)).toBeInTheDocument();
    // Changing a setting makes the chat custom again.
    await userEvent.click(screen.getByRole("button", { name: /^off$/i }));
    expect((screen.getByLabelText(/^chat preset/i) as HTMLSelectElement).selectedOptions[0].textContent).toMatch(/changed from a preset/i);
  });

  it("saves the current setup as a preset and applies it", async () => {
    render(<Chat />);
    await ready();
    await userEvent.type(screen.getByLabelText(/^system prompt/i), "Answer in Spanish.");
    await userEvent.click(screen.getByRole("button", { name: /save as preset/i }));
    const dialog = screen.getByRole("dialog", { name: /new preset/i });
    expect(within(dialog).getByLabelText(/^system prompt/i)).toHaveValue("Answer in Spanish.");
    await userEvent.type(within(dialog).getByLabelText(/^name/i), "Spanish");
    await userEvent.click(within(dialog).getByRole("button", { name: /save preset/i }));
    expect(chatApi.presetSave).toHaveBeenCalledWith(expect.objectContaining({ id: "", name: "Spanish", settings: expect.objectContaining({ system_prompt: "Answer in Spanish." }) }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect((screen.getByLabelText(/^chat preset/i) as HTMLSelectElement).value).toBe("p-new");
  });

  it("manages presets: built-ins are hidden and restored, the user's edited and deleted, app defaults saved", async () => {
    vi.mocked(chatApi.presets).mockResolvedValue({ ...structuredClone(f.chatPresetView), presets: [...f.chatPresetView.presets, { id: "mine", name: "Mine", description: "", settings: { temperature: 0.3 }, builtin: false, created_at: "", updated_at: "" }] });
    render(<Chat />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /manage presets/i }));
    const dialog = screen.getByRole("dialog", { name: /chat presets/i });
    expect(within(dialog).queryByRole("button", { name: /edit quick chat/i })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /hide brainstorm/i }));
    expect(chatApi.presetDelete).toHaveBeenCalledWith("brainstorm");
    expect(await within(dialog).findByRole("button", { name: /restore 1 hidden built-in/i })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /restore 1 hidden/i }));
    expect(chatApi.presetsRestore).toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole("switch", { name: /suggest replies in new chats/i }));
    expect(chatApi.defaultsSave).toHaveBeenCalledWith(expect.objectContaining({ suggestions: true }));

    await userEvent.click(within(dialog).getByRole("button", { name: /copy thoughtful/i }));
    const editor = screen.getByRole("dialog", { name: /new preset/i });
    expect(within(editor).getByLabelText(/^name/i)).toHaveValue("Thoughtful (copy)");
  });

  it("the app-default pace slider saves once when it settles, and at once on release", async () => {
    render(<Chat />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /manage presets/i }));
    const dialog = screen.getByRole("dialog", { name: /chat presets/i });
    const slider = within(dialog).getByRole("slider", { name: /default reading pace in tokens/i });
    fireEvent.change(slider, { target: { value: "5" } });
    fireEvent.change(slider, { target: { value: "9" } });
    fireEvent.change(slider, { target: { value: "12" } });
    expect(within(dialog).getByText("12 tok/s")).toBeInTheDocument();
    expect(chatApi.defaultsSave).not.toHaveBeenCalled();
    await waitFor(() => expect(chatApi.defaultsSave).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(chatApi.defaultsSave).toHaveBeenLastCalledWith(expect.objectContaining({ pace: 12 }));
    fireEvent.change(slider, { target: { value: "20" } });
    fireEvent.pointerUp(slider);
    expect(chatApi.defaultsSave).toHaveBeenCalledTimes(2);
    expect(chatApi.defaultsSave).toHaveBeenLastCalledWith(expect.objectContaining({ pace: 20 }));
    await new Promise((r) => setTimeout(r, 500));
    expect(chatApi.defaultsSave).toHaveBeenCalledTimes(2);
  });

  it("refuses to open the editor without presets loaded, and keeps working when presets fail to load", async () => {
    vi.mocked(chatApi.presets).mockRejectedValue(new Error("broken"));
    render(<Chat />);
    await ready();
    expect(screen.queryByRole("group", { name: /chat setups/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^chat preset/i)).toBeDisabled();
    await userEvent.type(message(), "Still works");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(chatApi.stream).toHaveBeenCalled();
  });
});

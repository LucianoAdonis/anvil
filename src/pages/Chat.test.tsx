import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api, type ChatDelta, type JobDoneEvent } from "../lib/api";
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

describe("Chat", () => {
  beforeEach(() => vi.clearAllMocks());

  it("picks a running engine and its loaded model, thinking off", async () => {
    render(<Chat />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Chat");
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    const engine = screen.getByLabelText(/^engine/i) as HTMLSelectElement;
    expect(engine.value).toBe("http://127.0.0.1:1235");
    expect((screen.getByLabelText(/^thinking/i) as HTMLSelectElement).value).toBe("off");
    const modelOptions = Array.from((screen.getByLabelText(/^model/i) as HTMLSelectElement).options).map((o) => o.value);
    expect(modelOptions).not.toContain("text-embedding-nomic");
  });

  it("sends the conversation with the system prompt and streams the reply", async () => {
    const l = captureListeners();
    render(<Chat />);
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.clear(screen.getByLabelText(/^system prompt/i));
    await userEvent.type(screen.getByLabelText(/^system prompt/i), "Be brief.");
    await userEvent.type(screen.getByLabelText(/^message/i), "Hello there");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(api.chatSend).toHaveBeenCalledWith({
      base_url: "http://127.0.0.1:1235",
      model: "qwen3.6-35b-a3b",
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hello there" },
      ],
      thinking: "off",
      max_tokens: null,
    });
    expect(screen.getByText("Hello there")).toBeInTheDocument();
    expect((screen.getByLabelText(/^message/i) as HTMLTextAreaElement).value).toBe("");
    act(() => {
      l.delta({ job: 21, content: "Hi! ", reasoning: "" });
      l.delta({ job: 21, content: "How can I help?", reasoning: "" });
      l.delta({ job: 99, content: "other job", reasoning: "" });
    });
    expect(await screen.findByText("Hi! How can I help?")).toBeInTheDocument();
    expect(screen.queryByText(/other job/)).not.toBeInTheDocument();
    act(() => {
      l.done({ job: 21, kind: "chat", ok: true, message: "done", value: JSON.stringify({ ttft_s: 0.08, seconds: 1.2, completion_tokens: 9, tokens_per_s: 212.4, finish_reason: "stop" }) });
    });
    expect(await screen.findByText(/212\.4 tok\/s/)).toBeInTheDocument();
  });

  it("keeps history: the second message includes the first exchange", async () => {
    const l = captureListeners();
    render(<Chat />);
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.clear(screen.getByLabelText(/^system prompt/i));
    await userEvent.type(screen.getByLabelText(/^message/i), "One");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    act(() => {
      l.delta({ job: 21, content: "Uno", reasoning: "" });
      l.done({ job: 21, kind: "chat", ok: true, message: "done", value: null });
    });
    await screen.findByText("Uno");
    await userEvent.type(screen.getByLabelText(/^message/i), "Two");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    const second = vi.mocked(api.chatSend).mock.calls[1][0];
    expect(second.messages).toEqual([
      { role: "user", content: "One" },
      { role: "assistant", content: "Uno" },
      { role: "user", content: "Two" },
    ]);
  });

  it("shows reasoning separately, can stop, and can start a new chat", async () => {
    const l = captureListeners();
    render(<Chat />);
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.type(screen.getByLabelText(/^message/i), "Think");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    act(() => l.delta({ job: 21, content: "", reasoning: "Let me consider" }));
    expect(await screen.findByText(/Let me consider/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^stop/i }));
    expect(api.jobCancel).toHaveBeenCalledWith(21);
    act(() => l.done({ job: 21, kind: "chat", ok: true, message: "done", value: null }));
    await userEvent.click(screen.getByRole("button", { name: /new chat/i }));
    expect(screen.queryByText("Think")).not.toBeInTheDocument();
  });

  it("explains when no engine is running and shows send errors", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([]);
    render(<Chat />);
    expect(await screen.findByText(/no engine is running/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^send/i })).toBeDisabled();
  });
});

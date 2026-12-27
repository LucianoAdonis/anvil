// Chat with tools: the per-chat Tools card, the tool loop instead of a plain stream, tool calls
// inline with Allow / Deny, results fed back, and the note when the model does not call tools.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockChatApi, mockToolsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), chatApi: mockChatApi(), toolsApi: mockToolsApi() };
});

import { api, chatApi, toolsApi, type ToolsDone, type ToolsEvent } from "../lib/api";
import * as f from "../test/fixtures";
import Chat, { withSkill } from "./Chat";

function captureTools() {
  let onEvent: ((e: ToolsEvent) => void) | undefined;
  let onDone: ((e: ToolsDone) => void) | undefined;
  vi.mocked(toolsApi.onEvent).mockImplementation(async (cb) => {
    onEvent = cb;
    return () => {};
  });
  vi.mocked(toolsApi.onDone).mockImplementation(async (cb) => {
    onDone = cb;
    return () => {};
  });
  return { event: (e: ToolsEvent) => onEvent?.(e), done: (e: ToolsDone) => onDone?.(e) };
}

const ready = () => waitFor(() => expect((screen.getByLabelText(/^model$/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));

async function turnOnTools(server: string) {
  await userEvent.click(await screen.findByRole("switch", { name: /use tools in this chat/i }));
  const pick = await screen.findByRole("group", { name: /servers this chat may use/i });
  await userEvent.click(within(pick).getByLabelText(new RegExp(server, "i")));
}

describe("Chat with tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
    vi.mocked(chatApi.modelCaps).mockResolvedValue({ vision: false, context_length: 131072, source: "engine" });
  });

  it("without tools a chat streams as before", async () => {
    render(<Chat />);
    await ready();
    await userEvent.type(screen.getByLabelText(/^message/i), "Hi");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(chatApi.stream).toHaveBeenCalled();
    expect(toolsApi.agentRun).not.toHaveBeenCalled();
  });

  it("rechecks saved access on return, including blocked settings and named exceptions", async () => {
    const page = render(<Chat />);
    await ready();
    await turnOnTools("Filesystem");
    expect(await screen.findByText(/can skip prompts for local models .*read_text_file/i)).toBeVisible();
    page.rerender(<Chat active={false} />);
    vi.mocked(toolsApi.view).mockResolvedValueOnce({ ...f.toolsView, revision: "next",
      problems: { ...f.toolsView.problems, filesystem: ["Missing folder."] } });
    page.rerender(<Chat active />);
    await waitFor(() => expect(screen.queryByText(/can skip prompts for local models .*read_text_file/i)).toBeNull());
    expect(screen.queryByRole("checkbox", { name: /filesystem/i })).toBeNull();
  });

  it("marks an engine-advertised remote model even on a loopback engine", async () => {
    const local = f.engines[0];
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([{ ...local, models: [{ ...local.models[0], remote: true }] }]);
    render(<Chat />);
    await ready();
    await turnOnTools("Time");
    await userEvent.type(screen.getByLabelText(/^message/i), "Hi");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(toolsApi.agentRun).toHaveBeenCalledWith(expect.objectContaining({ remote_model: true, base_url: local.base_url }));
  });

  it("runs the tool loop, shows calls inline with Allow and Deny, and stores the answer", async () => {
    const t = captureTools();
    render(<Chat />);
    await ready();
    await turnOnTools("Time");
    expect(await screen.findByText(/this chat will start: time/i)).toBeInTheDocument();
    expect(toolsApi.modelSupport).toHaveBeenCalledWith("http://127.0.0.1:1235", "lmstudio", "qwen3.6-35b-a3b");
    await userEvent.type(screen.getByLabelText(/^message/i), "What time is it in Tokyo?");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    expect(chatApi.stream).not.toHaveBeenCalled();
    const req = vi.mocked(toolsApi.agentRun).mock.calls[0][0];
    expect(req.servers).toEqual(["time"]);
    expect(req.remote_model).toBe(false);
    expect(req.tools_revision).toBe(f.toolsView.revision);
    expect(req.model).toBe("qwen3.6-35b-a3b");
    expect(req.thinking).toBe("off");
    expect(req.messages.at(-1)).toEqual({ role: "user", content: "What time is it in Tokyo?" });
    // Token efficiency: loadout left to its default, and no skill fits the Time server alone.
    expect(req.loadout).toBeNull();
    expect(req.skills).toEqual([]);
    // Settings, including the tools choice, are stored with the chat.
    expect(vi.mocked(chatApi.save).mock.calls.at(-1)![0].settings.tools).toMatchObject({ enabled: true, servers: ["time"] });

    await act(async () => {});
    act(() => {
      t.event({ job: 1_000_000, event: null, status: "Starting Time: uvx mcp-server-time" });
      for (const e of f.toolLoopEvents) t.event({ job: 1_000_000, event: e, status: null });
      t.event({ job: 42, event: { type: "assistant", step: 1, content: "other run", reasoning: "" }, status: null });
    });
    expect(await screen.findByText("time.get_current_time")).toBeInTheDocument();
    expect(screen.getByText(/Done \(automatic\)/)).toBeInTheDocument();
    expect(screen.getByText(/2026-12-01T04:12:09/)).toBeInTheDocument();
    expect(screen.queryByText("other run")).not.toBeInTheDocument();
    // The fetch call waits for the user.
    const ask = screen.getByRole("group", { name: /approve fetch/i });
    await userEvent.click(within(ask).getByRole("button", { name: /allow/i }));
    expect(toolsApi.agentApprove).toHaveBeenCalledWith(1_000_000, "c2", true);

    act(() => {
      t.event({ job: 1_000_000, event: { type: "result", id: "c2", ok: true, text: "Tokyo 04:12", seconds: 0.4 }, status: null });
      t.event({ job: 1_000_000, event: { type: "assistant", step: 2, content: "It is 04:12 in Tokyo.", reasoning: "" }, status: null });
      t.done({ job: 1_000_000, ok: true, message: "done", outcome: { messages: [], answer: "It is 04:12 in Tokyo.", steps: 2, reason: "answered" } });
    });
    expect(await screen.findByText("It is 04:12 in Tokyo.")).toBeInTheDocument();
    const final = vi.mocked(chatApi.save).mock.calls.at(-1)![0];
    const reply = final.messages[1];
    expect(reply.content).toBe("It is 04:12 in Tokyo.");
    expect(reply.tool_calls?.filter((e) => e.type === "call")).toHaveLength(2);
    expect(reply.error).toBeNull();
    // Once the run is over nothing waits for an answer.
    expect(screen.queryByRole("button", { name: /^allow$/i })).not.toBeInTheDocument();
  });

  it("stop cancels the tool run, and a failed run shows its error", async () => {
    const t = captureTools();
    render(<Chat />);
    await ready();
    await turnOnTools("Fetch");
    await userEvent.type(screen.getByLabelText(/^message/i), "Read example.com");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    await act(async () => {});
    await userEvent.click(screen.getByRole("button", { name: /^stop/i }));
    expect(toolsApi.agentCancel).toHaveBeenCalledWith(1_000_000);
    expect(api.jobCancel).not.toHaveBeenCalled();
    act(() => t.done({ job: 1_000_000, ok: false, message: "fetch did not answer within 120 s", outcome: null }));
    expect(await screen.findByText(/did not answer within 120 s/)).toBeInTheDocument();
  });

  it("says when the model does not call tools", async () => {
    vi.mocked(toolsApi.modelSupport).mockResolvedValue({ supported: false, note: "The engine reports that this model does not call tools." });
    render(<Chat />);
    await ready();
    await turnOnTools("Time");
    expect((await screen.findAllByText(/does not call tools/)).length).toBeGreaterThan(0);
  });

  it("a skill adds its procedure and its servers", async () => {
    render(<Chat />);
    await ready();
    await userEvent.click(await screen.findByRole("switch", { name: /use tools in this chat/i }));
    await userEvent.selectOptions(screen.getByLabelText(/^skill/i), "summarize-folder");
    expect(await screen.findByText(/this chat will start: filesystem/i)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^message/i), "C:/notes");
    await userEvent.click(screen.getByRole("button", { name: /^send/i }));
    const req = vi.mocked(toolsApi.agentRun).mock.calls[0][0];
    expect(req.servers).toEqual(["filesystem"]);
    expect(JSON.stringify(req.messages[0])).toContain("Skill: Summarize a folder");
  });

  it("withSkill merges into an existing system prompt", () => {
    const skill = f.skillsView.skills[1];
    expect(withSkill([{ role: "user", content: "x" }], null)).toEqual([{ role: "user", content: "x" }]);
    const out = withSkill([{ role: "system", content: "Be brief." }, { role: "user", content: "x" }], skill);
    expect(out).toHaveLength(2);
    expect(out[0].content).toMatch(/^Be brief\.\n\nSkill: Summarize a folder/);
  });
});

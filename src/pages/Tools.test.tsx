import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockToolsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), toolsApi: mockToolsApi() };
});

import { api, toolsApi } from "../lib/api";
import * as f from "../test/fixtures";
import { ToastProvider } from "../components/ui";
import Tools from "./Tools";
import { foldCalls, ToolCalls } from "../components/tools/ToolCalls";

const page = () => render(<ToastProvider><Tools /></ToastProvider>);

describe("Tools page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
  });

  it("lists the catalog by group with privacy and runtime, and the prerequisites", async () => {
    page();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Tools");
    const fetch = await screen.findByLabelText("Fetch");
    expect(within(fetch).getByText("internet")).toBeInTheDocument();
    expect(within(fetch).getByText("uvx")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Web search and fetch" })).toBeInTheDocument();
    expect(screen.getByText(/22 servers, each checked against its source/)).toBeInTheDocument();
    const pre = screen.getByLabelText("Prerequisites");
    expect(within(pre).getByText("v26.7.0")).toBeInTheDocument();
    expect(within(pre).getByRole("link", { name: "Get it" })).toHaveAttribute("href", expect.stringContaining("deno"));
    expect(within(screen.getByLabelText("Brave Search")).getByText("API key")).toBeInTheDocument();
  });

  it("puts each server straight in the list's grid, so its row spans every column", async () => {
    page();
    const row = await screen.findByLabelText("Fetch");
    expect(row.parentElement).toHaveClass("tools-grid");
  });

  it("filters to local servers", async () => {
    page();
    await screen.findByLabelText("Fetch");
    await userEvent.click(screen.getByRole("switch", { name: /local only/i }));
    expect(screen.queryByLabelText("Fetch")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Filesystem")).toBeInTheDocument();
  });

  it("enables a server into tools.json", async () => {
    page();
    await userEvent.click(await screen.findByRole("switch", { name: "Enable Git" }));
    expect(toolsApi.settingSave).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("Allowed folders"), "/fixture/project");
    await userEvent.click(screen.getByRole("button", { name: "Review settings" }));
    expect(await screen.findByText("fixture-command git")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    expect(toolsApi.settingSave).toHaveBeenCalledWith(expect.objectContaining({ id: "git", enabled: true, dirs: ["/fixture/project"] }), f.toolsView.revision);
  });

  it("shows the install command before running it", async () => {
    page();
    const card = await screen.findByLabelText("Time");
    await userEvent.click(within(card).getByRole("button", { name: "Install" }));
    expect(await screen.findByText("uv tool install mcp-server-time")).toBeInTheDocument();
    expect(toolsApi.install).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Run this command" }));
    expect(toolsApi.install).toHaveBeenCalledWith("time");
    expect(await screen.findByText("Installed.")).toBeInTheDocument();
  });

  it("tests a server: shows the command, then its tools over MCP", async () => {
    page();
    const card = await screen.findByLabelText("Time");
    await userEvent.click(within(card).getByRole("button", { name: "Test" }));
    expect(await screen.findByText("uvx mcp-server-time")).toBeInTheDocument();
    expect(toolsApi.test).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Start and list tools" }));
    expect(toolsApi.test).toHaveBeenCalledWith("time", f.toolsView.revision);
    expect(await screen.findByText(/answered over MCP 2026-07-28/)).toBeInTheDocument();
    expect(within(screen.getByLabelText("Tools")).getByText("get_current_time")).toBeInTheDocument();
  });

  it("configures folders and secrets in a drawer", async () => {
    page();
    const card = await screen.findByLabelText("Brave Search");
    await userEvent.click(within(card).getByRole("button", { name: "Configure" }));
    const key = await screen.findByLabelText(/BRAVE_API_KEY/);
    expect(key).toHaveAttribute("type", "password");
    await userEvent.type(key, "secret-key");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toolsApi.settingSave).toHaveBeenCalledWith(expect.objectContaining({ id: "brave-search", env: { BRAVE_API_KEY: "secret-key" } }), f.toolsView.revision));
  });

  it("generates client configs and saves them", async () => {
    page();
    expect(await screen.findByText("~/.lmstudio/mcp.json")).toBeInTheDocument();
    expect(toolsApi.clientRender).toHaveBeenCalledWith("lm-studio", false);
    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    await waitFor(() => expect(toolsApi.clientRender).toHaveBeenLastCalledWith("claude-code", false));
  });

  it("lists skills with the tools they still need", async () => {
    page();
    const research = await screen.findByLabelText("Skill Research a topic with sources");
    expect(within(research).getByText("needs tools")).toBeInTheDocument();
    const folder = screen.getByLabelText("Skill Summarize a folder");
    expect(within(folder).getByText("ready")).toBeInTheDocument();
  });
});

describe("ToolCalls", () => {
  it("folds events into calls and asks only for the waiting one", async () => {
    const calls = foldCalls(f.toolLoopEvents);
    expect(calls.map((c) => c.status)).toEqual(["done", "waiting"]);
    expect(calls[0].automatic).toBe(true);
    const onDecide = vi.fn();
    render(<ToolCalls events={f.toolLoopEvents} onDecide={onDecide} live />);
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[1]).getByText("internet")).toBeInTheDocument();
    await userEvent.click(within(items[1]).getByRole("button", { name: /deny/i }));
    expect(onDecide).toHaveBeenCalledWith("c2", false);
  });

  it("marks denied and unanswered calls once the run is over", () => {
    render(<ToolCalls events={[...f.toolLoopEvents, { type: "decision", id: "c2", approved: false, automatic: false }]} />);
    expect(screen.getByText("Denied")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /allow/i })).not.toBeInTheDocument();
  });
});

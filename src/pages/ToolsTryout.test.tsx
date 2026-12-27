import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { api, toolsApi, type ToolsEvent, type ToolsDone } from "../lib/api";
import { deferred } from "../test/deferred";
import * as f from "../test/fixtures";
import { ToastProvider } from "../components/ui";
import { accessRows } from "../components/tools/access";
import { TryTools } from "../components/tools/TryTools";
import Tools from "./Tools";

vi.mock("../lib/api", async orig => {
  const { mockApi, mockToolsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), toolsApi: mockToolsApi() };
});

const rows = accessRows(f.toolsView, f.toolPrereqs);
const revision = f.toolsView.revision;
const local = f.engines[0];
const model = local.models[0];
const preview = { id: "time", line: "uvx mcp-server-time", network: "local" as const, revision, exceptions: [], env: [] };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const example = (rev = revision) => <TryTools rows={rows} revision={rev} busy={false} />;
const choose = async () => {
  click("Check running engines");
  await screen.findByLabelText("Tryout model");
  set("Tryout model", model.id);
  click("Select local readers");
};
const review = async () => {
  await choose();
  click("Review tryout");
  return screen.findByRole("dialog");
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.enginesDetect).mockResolvedValue([local]);
});

describe("Tool discovery audit", () => {
  it("names stale exceptions and filters permissions and reported tool capabilities", async () => {
    vi.mocked(toolsApi.launchPreview).mockResolvedValueOnce({ ...preview, exceptions: ["convert_time", "absent_name"] });
    const [first, second, third] = f.toolTestReport.tools;
    vi.mocked(toolsApi.test).mockResolvedValueOnce({ ...f.toolTestReport,
      tools: [first, second, { ...third, hints: { ...third.hints, destructive: true, open_world: true } }],
      approval: ["local_read", "named_exception", "ask"] });
    render(<ToastProvider><Tools /></ToastProvider>);
    fireEvent.click(within(await screen.findByLabelText("Time")).getByRole("button", { name: "Test" }));
    await screen.findByText(preview.line);
    expect(toolsApi.test).not.toHaveBeenCalled();
    click("Start and list tools");
    expect(await screen.findByText(/Saved exceptions absent.*absent_name/)).toBeVisible();
    expect(screen.getByText(/1 ask first and 2 can run automatically/)).toBeVisible();
    const inventory = screen.getByLabelText("Tools");
    set("Approval policy", "named_exception");
    expect(inventory).toHaveTextContent("convert_time");
    expect(inventory).not.toHaveTextContent("get_current_time");
    set("Approval policy", "flags");
    expect(inventory).toHaveTextContent("Destructive");
    expect(inventory).toHaveTextContent("External access");
    set("Find listed tools", "no-match");
    expect(screen.getByText("No matching tools.")).toBeVisible();
    expect(toolsApi.agentRun).not.toHaveBeenCalled();
  });

  it("retires an old test result and disables retry when the preview no longer applies", async () => {
    vi.mocked(toolsApi.test).mockResolvedValueOnce(f.toolTestReport).mockRejectedValueOnce(new Error("Reload settings."));
    render(<ToastProvider><Tools /></ToastProvider>);
    fireEvent.click(within(await screen.findByLabelText("Time")).getByRole("button", { name: "Test" }));
    await screen.findByText(preview.line);
    click("Start and list tools");
    await screen.findByText("get_current_time");
    click("Test again");
    expect(await screen.findByRole("alert")).toHaveTextContent("Reload settings.");
    expect(screen.queryByText("get_current_time")).toBeNull();
    expect(screen.getByRole("button", { name: "Start and list tools" })).toBeDisabled();
  });
});

describe("Review a tryout", () => {
  it("checks only on request, lists loaded chat models and starts with an empty selection", async () => {
    render(example());
    expect(api.enginesDetect).not.toHaveBeenCalled();
    expect(screen.getByRole("checkbox", { name: /Time/ })).not.toBeChecked();
    click("Check running engines");
    await screen.findByLabelText("Tryout model");
    expect(screen.queryByRole("option", { name: "inkling-2-mini" })).toBeNull();
    expect(screen.queryByRole("option", { name: "text-embedding-nomic" })).toBeNull();
    set("Tryout model", model.id);
    expect(toolsApi.modelSupport).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Review tryout" })).toBeDisabled();
    expect(toolsApi.launchPreview).not.toHaveBeenCalled();
    expect(toolsApi.agentRun).not.toHaveBeenCalled();
  });

  it("reviews exact local read commands, step budget and revision before a run", async () => {
    render(example());
    await choose();
    set("Maximum steps", "2");
    expect(screen.getByRole("checkbox", { name: /Time/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Fetch/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Filesystem/ })).not.toBeChecked();
    click("Review tryout");
    expect(await screen.findByRole("dialog")).toHaveTextContent(/2 step limit.*uvx mcp-server-time/);
    expect(toolsApi.agentRun).not.toHaveBeenCalled();
    click("Run with tools");
    await waitFor(() => expect(toolsApi.agentRun).toHaveBeenCalledWith(expect.objectContaining({
      servers: ["time"], max_steps: 2, thinking: "off", confirm_all: true, tools_revision: revision,
      model: model.id, remote_model: false, context_tokens: model.context_length,
    })));
    expect(screen.getByLabelText("Tryout model")).toBeDisabled();
  });

  it.each(["remote label", "other host"])("requires a separate confirmation for %s", async kind => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([kind === "other host"
      ? { ...local, base_url: "https://models.example" }
      : { ...local, models: [{ ...model, remote: true }] }]);
    render(example());
    await review();
    expect(screen.getByRole("switch", { name: "Ask before every MCP call" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Run with tools" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /approved results off this PC/ }));
    click("Run with tools");
    await waitFor(() => expect(toolsApi.agentRun).toHaveBeenCalledWith(expect.objectContaining({ remote_model: true, confirm_all: true })));
  });

  it("drops selected servers when the reviewed revision changes and rejects mismatched commands", async () => {
    vi.mocked(toolsApi.launchPreview).mockResolvedValueOnce({ ...preview, id: "git" });
    const page = render(example());
    await choose();
    click("Review tryout");
    expect(await screen.findByRole("alert")).toHaveTextContent("Reload settings");
    expect(screen.queryByRole("dialog")).toBeNull();
    click("Review tryout");
    await screen.findByRole("dialog");
    page.rerender(example("changed"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("checkbox", { name: /Time/ })).not.toBeChecked();
    expect(toolsApi.agentRun).not.toHaveBeenCalled();
  });

  it("does not run without an approval event subscription", async () => {
    vi.mocked(toolsApi.onEvent).mockRejectedValueOnce(new Error("Could not subscribe."));
    render(example());
    await review();
    click("Run with tools");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not subscribe.");
    expect(toolsApi.agentRun).not.toHaveBeenCalled();
  });

  it.each(["Stop", "unmount"])("honors %s while waiting for the job identifier", async action => {
    const start = deferred<number>();
    vi.mocked(toolsApi.agentRun).mockReturnValueOnce(start.promise);
    const page = render(example());
    await review();
    click("Run with tools");
    await waitFor(() => expect(toolsApi.agentRun).toHaveBeenCalledOnce());
    if (action === "Stop") click("Stop");
    else page.unmount();
    await act(async () => start.resolve(234));
    expect(toolsApi.agentCancel).toHaveBeenCalledWith(234);
  });

  it("shows a rejected approval and keeps the waiting call actionable until confirmed", async () => {
    let event: ((e: ToolsEvent) => void) | undefined;
    let done: ((e: ToolsDone) => void) | undefined;
    vi.mocked(toolsApi.onEvent).mockImplementationOnce(async fn => { event = fn; return vi.fn<() => void>(); });
    vi.mocked(toolsApi.onDone).mockImplementationOnce(async fn => { done = fn; return vi.fn<() => void>(); });
    vi.mocked(toolsApi.agentRun).mockImplementationOnce(async () => {
      event?.({ job: 77, event: f.toolLoopEvents[4], status: null });
      event?.({ job: 3, event: null, status: "private unrelated" });
      return 77;
    });
    vi.mocked(toolsApi.agentApprove).mockResolvedValueOnce(false);
    render(example());
    await review();
    click("Run with tools");
    fireEvent.click(await screen.findByRole("button", { name: /Allow/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("did not confirm");
    expect(screen.queryByText("private unrelated")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Deny/i }));
    expect(toolsApi.agentApprove).toHaveBeenLastCalledWith(77, "c2", false);
    act(() => {
      event?.({ job: 77, event: { type: "decision", id: "c2", approved: false, automatic: false }, status: null });
      done?.({ job: 77, ok: true, message: "done", outcome: null });
    });
    expect(screen.getByText("Denied")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });
});

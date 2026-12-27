import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { api, toolsApi, type ToolServerSetting } from "../lib/api";
import * as f from "../test/fixtures";
import { ToastProvider } from "../components/ui";
import { accessRows, changesFor, countSummary, skillChanges } from "../components/tools/access";
import Tools from "./Tools";

vi.mock("../lib/api", async orig => {
  const { mockApi, mockToolsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), toolsApi: mockToolsApi() };
});

const custom: ToolServerSetting = {
  ...f.toolsView.config.servers[0], id: "private-id", enabled: true,
  custom: { name: "Local Helper", command: "private-command", args: [], risk: "execute", network: "cloud" },
  auto_approve: ["private-tool"], env: { SECRET_NAME: "private-value" },
};
const snapshot = {
  ...f.toolsView, revision: "latest",
  config: { ...f.toolsView.config, servers: [...f.toolsView.config.servers, custom] },
};
async function page() {
  render(<ToastProvider><Tools /></ToastProvider>);
  await screen.findByLabelText("Fetch");
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const access = () => fireEvent.click(screen.getByText(/Review saved access/));
const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
  vi.mocked(toolsApi.view).mockResolvedValue(snapshot);
});

describe("MCP access", () => {
  it("includes custom declarations, configured destinations and disabled exceptions without copying identifiers", () => {
    const customOff = { ...custom, enabled: false };
    const rows = accessRows({ ...snapshot, network: { ...snapshot.network, time: "cloud" },
      config: { ...snapshot.config, servers: [...f.toolsView.config.servers, customOff] } }, f.toolPrereqs);
    expect(changesFor("pause_network", rows).map(s => s.id)).toEqual(["fetch", "time"]);
    expect(changesFor("clear_exceptions", rows).map(s => s.id)).toEqual(["filesystem", "private-id"]);
    expect(countSummary(rows)).not.toMatch(/private|filesystem|read_text_file|Users|SECRET_NAME/);
  });

  it("explains disabled skill dependencies and the first usable alternative", () => {
    const [research] = f.skillsView.skills;
    expect(skillChanges([research], ["fetch", "markitdown", "duckduckgo"], ["fetch"])[0])
      .toMatchObject({ after: ["duckduckgo", "markitdown"], missing: [] });
    expect(skillChanges([research], ["fetch", "duckduckgo"], ["fetch"])[0].missing).toEqual(["fetch|markitdown"]);
    expect(skillChanges([research], ["fetch", "markitdown", "duckduckgo"], ["markitdown"])).toEqual([]);
  });

  it("shows custom permissions without environment values or command text and copies only aggregate counts", async () => {
    await page();
    access();
    set("Saved access", "custom");
    const row = screen.getByLabelText("Saved access for Local Helper");
    expect(row).toHaveTextContent("private-tool");
    expect(row).toHaveTextContent("SECRET_NAME");
    expect(row).not.toHaveTextContent(/private-command|private-value/);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      click("Copy counts only");
      expect(await screen.findByText(/Copied counts only/)).toBeVisible();
      expect(writeText).toHaveBeenCalledWith(countSummary(accessRows(snapshot, f.toolPrereqs)));
    } finally { Reflect.deleteProperty(navigator, "clipboard"); }
  });

  it("reviews both internet and cloud servers and leaves settings untouched on cancel", async () => {
    await page();
    click("Pause network servers");
    expect(screen.getByRole("dialog")).toHaveTextContent(/Fetch.*Local Helper/);
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/Filesystem|private-value/);
    click("Cancel");
    expect(toolsApi.restrict).not.toHaveBeenCalled();
    click("Pause network servers");
    click("Confirm changes");
    expect(toolsApi.restrict).toHaveBeenCalledWith("pause_network", "latest");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("lists the exact exceptions and keeps the current view when a bulk change is stale", async () => {
    vi.mocked(toolsApi.restrict).mockRejectedValueOnce(new Error("Reload settings before changing exceptions."));
    await page();
    click("Clear named exceptions");
    expect(screen.getByRole("dialog")).toHaveTextContent(/read_text_file.*private-tool/);
    click("Confirm changes");
    expect(await screen.findByRole("alert")).toHaveTextContent("Reload settings before changing exceptions.");
    expect(toolsApi.restrict).toHaveBeenCalledWith("clear_exceptions", "latest");
    click("Cancel");
    vi.mocked(toolsApi.view).mockResolvedValueOnce(f.toolsView);
    click("Reload settings");
    expect(await screen.findByText("Review saved access (4)")).toBeInTheDocument();
  });

  it("requires confirmation before forgetting a server and shows the skill impact", async () => {
    await page();
    access();
    fireEvent.click(within(screen.getByLabelText("Saved access for Filesystem")).getByRole("button", { name: "Remove setup" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(/Summarize a folder.*Will need filesystem/);
    expect(toolsApi.settingRemove).not.toHaveBeenCalled();
    click("Remove setup and saved keys");
    expect(toolsApi.settingRemove).toHaveBeenCalledWith("filesystem", "latest");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each([["SearXNG", "SEARXNG_URL"], ["Qdrant", "QDRANT_URL"], ["LLM Sandbox", "DOCKER_HOST"]])(
    "masks user-provided service addresses for %s", async (_title, key) => {
      await page();
      const server = f.toolsView.catalog.servers.find(s => s.env.some(v => v.name === key))!;
      fireEvent.click(within(screen.getByLabelText(server.name)).getByRole("button", { name: "Configure" }));
      const input = within(screen.getByRole("dialog")).getByLabelText(new RegExp("^" + key));
      expect(input).toHaveAttribute("type", "password");
      fireEvent.change(input, { target: { value: "https://guest:example-secret@example.invalid?token=private" } });
      click("Review settings");
      expect(await screen.findByText("fixture-command " + server.id)).toBeVisible();
      expect(screen.getByRole("dialog")).not.toHaveTextContent("example-secret");
      expect(toolsApi.settingSave).not.toHaveBeenCalled();
    }
  );

  it("keeps custom server settings intact when disabling it", async () => {
    await page();
    access();
    fireEvent.click(within(screen.getByLabelText("Saved access for Local Helper")).getByRole("button", { name: "Disable" }));
    click("Confirm changes");
    expect(toolsApi.settingSave).toHaveBeenCalledWith({ ...custom, enabled: false }, "latest");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("uses effective network and combines runtime, risk and setup filters", async () => {
    vi.mocked(toolsApi.view).mockResolvedValueOnce({ ...snapshot, network: { ...snapshot.network, time: "cloud" } });
    await page();
    set("Setup status", "enabled");
    set("Tool runtime", "uvx");
    set("Tool risk", "read");
    expect(screen.getByLabelText("Time")).toHaveTextContent("cloud");
    expect(screen.queryByLabelText("Fetch")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Local only" }));
    expect(await screen.findByText("No server matches")).toBeVisible();
    click("Clear filters");
    expect(screen.getByLabelText("Fetch")).toBeVisible();
    set("Search tools", "BRAVE_API_KEY");
    expect(screen.getByLabelText("Brave Search")).toBeVisible();
    expect(screen.queryByLabelText("Time")).toBeNull();
  });

  it("excludes missing runtimes and invalid settings from skill readiness and tryout", async () => {
    vi.mocked(toolsApi.prereqs).mockResolvedValueOnce(f.toolPrereqs.map(p => p.program === "node" ? { ...p, found: false } : p));
    vi.mocked(toolsApi.view).mockResolvedValueOnce({ ...snapshot, problems: { ...snapshot.problems, time: ["Invalid setup"] } });
    await page();
    set("Setup status", "runtime");
    expect(screen.getByLabelText("Filesystem")).toHaveTextContent("Missing runtime");
    expect(screen.getByLabelText("Skill Summarize a folder")).toHaveTextContent("needs tools");
    expect(screen.getByLabelText("Servers for the tryout")).not.toHaveTextContent(/filesystem|time/);
  });

  it("blocks incomplete active settings and lets the user correct the draft without a write", async () => {
    vi.mocked(toolsApi.settingReview).mockResolvedValueOnce({
      id: "brave-search", line: null, env: [], warnings: [], problems: ["Key missing."], network: "cloud",
    });
    await page();
    fireEvent.click(screen.getByRole("switch", { name: "Enable Brave Search" }));
    click("Review settings");
    expect(await screen.findByText("Key missing.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirm and save" })).toBeDisabled();
    click("Edit settings");
    fireEvent.change(screen.getByLabelText(/BRAVE_API_KEY/), { target: { value: "private-value" } });
    fireEvent.change(screen.getByLabelText(/Run without asking/), { target: { value: "web_search, web_search" } });
    click("Review settings");
    expect(await screen.findByText(/New named exceptions .*web_search/)).toBeVisible();
    expect(screen.getByRole("dialog")).not.toHaveTextContent("private-value");
    expect(toolsApi.settingSave).not.toHaveBeenCalled();
    click("Confirm and save");
    expect(toolsApi.settingSave).toHaveBeenCalledWith(expect.objectContaining({ auto_approve: ["web_search"] }), "latest");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ignores mismatched draft previews and never starts a tool to inspect a change", async () => {
    vi.mocked(toolsApi.settingReview).mockResolvedValueOnce({
      id: "other", line: "different-command", env: [], warnings: [], problems: [], network: "local",
    });
    await page();
    fireEvent.click(within(screen.getByLabelText("Time")).getByRole("button", { name: "Configure" }));
    click("Review settings");
    expect(await screen.findByRole("alert")).toHaveTextContent("different server");
    expect(screen.queryByText("different-command")).toBeNull();
    expect(toolsApi.settingSave).not.toHaveBeenCalled();
    expect(toolsApi.test).not.toHaveBeenCalled();
    expect(toolsApi.install).not.toHaveBeenCalled();
  });
});

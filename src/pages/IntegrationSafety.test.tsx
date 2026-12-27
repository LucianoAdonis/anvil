import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../test/deferred";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockToolsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), toolsApi: mockToolsApi() };
});

import { api, toolsApi, type ConfigReview, type GeneratedFile, type Integration } from "../lib/api";
import * as f from "../test/fixtures";
import Integrations from "./Integrations";

const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const load = async () => {
  render(<Integrations />);
  await screen.findByLabelText("Token budget");
};
const open = async () => {
  click("Claude Code");
  return within(await screen.findByRole("dialog", { name: f.claudeCodeIntegration.title }));
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
  vi.mocked(api.integrationRender).mockResolvedValue(f.claudeCodeIntegration);
});

describe("Integration targets", () => {
  it("keeps a manually typed endpoint if detection finishes late", async () => {
    const request = deferred<typeof f.engines>();
    vi.mocked(api.enginesDetect).mockReturnValueOnce(request.promise);
    render(<Integrations />);
    change("Base URL", "http://127.0.0.1:10100/inference");
    change("Engine kind", "magnitude");
    change("Model", "writer");
    await screen.findByText("http://127.0.0.1:10100/inference/anthropic");
    await act(async () => request.resolve(f.engines));
    expect(screen.getByLabelText("Model")).toHaveValue("writer");
    expect(screen.getByLabelText("Engine")).toHaveValue("-1");
    expect(screen.getByText("http://127.0.0.1:10100/inference/v1")).toBeInTheDocument();
    expect(screen.getByText("http://host.docker.internal:10100/inference/v1")).toBeInTheDocument();
    expect(api.integrationRender).not.toHaveBeenCalled();
  });

  it("explains invalid targets before generation without leaking credentials into errors", async () => {
    await load();
    change("Base URL", "http://private-name:private-key@localhost:8080");
    await screen.findByText(/Remove credentials/);
    expect(screen.queryByText(/private-key/)).toBeNull();
    click("Claude Code");
    expect(screen.queryByRole("dialog")).toBeNull();
    change("Base URL", "https://localhost:8080/v1/chat/completions");
    await screen.findByText(/Remove the request path/);
    change("Base URL", "https://localhost:8080/v1");
    change("Model", "--write");
    await screen.findByText(/leading dash/);
    expect(api.integrationRender).not.toHaveBeenCalled();
  });

  it("reserves custom output, restores loaded context and prevents contradictory limits", async () => {
    await load();
    change("Context", "8192");
    change("Maximum output", "1536");
    await screen.findByText("6656 input + 1536 output tokens");
    expect(screen.getByText(/reports a context of 131072/)).toBeVisible();
    click("Use loaded context");
    await screen.findByText("122880 input + 8192 output tokens");
    expect(screen.getByLabelText("Maximum output")).toHaveValue(null);
    change("Maximum output", "131072");
    expect(screen.getByText(/below the context limit/)).toBeVisible();
    click("Claude Code");
    expect(api.integrationRender).not.toHaveBeenCalled();
    change("Maximum output", "126");
    await waitFor(() => expect(api.integrationRender).toHaveBeenCalledWith("claude-code", expect.objectContaining({ max_output: 126 })));
  });

  it("holds network settings until reviewed and resets that decision on destination edits", async () => {
    await load();
    change("Base URL", "http://localhost.example.org:1235");
    await screen.findByText(/without encryption/);
    click("Claude Code");
    expect(api.integrationRender).not.toHaveBeenCalled();
    const confirm = screen.getByLabelText(/I reviewed where/);
    fireEvent.click(confirm);
    await waitFor(() => expect(api.integrationRender).toHaveBeenCalledTimes(1));
    change("Base URL", "https://other.example.org");
    expect(await screen.findByLabelText(/I reviewed where/)).not.toBeChecked();
    expect(api.integrationRender).toHaveBeenCalledTimes(1);
    expect(api.enginesDetect).toHaveBeenCalledTimes(1);
  });

  it("defaults to local models before hosted options and preserves remote warnings after a manual switch", async () => {
    const lm = f.engines[0];
    const local = lm.models[0];
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([{ ...lm, models: [
      { ...local, id: "hosted", remote: true }, local, { ...local, id: "model:cloud" },
    ] }]);
    await load();
    expect(screen.getByLabelText("Model")).toHaveValue(local.id);
    change("Model", "hosted");
    await screen.findByText(/hosted provider/);
    change("Engine", "-1");
    expect(screen.getByText(/hosted provider/)).toBeVisible();
    change("Model", "model:cloud");
    await screen.findByText(/hosted provider/);
    click("Claude Code");
    expect(api.integrationRender).not.toHaveBeenCalled();
  });

  it("keeps keys out of inspection, defaults and Strata, and clears them on close or target edits", async () => {
    await load();
    const key = "private-credential";
    const keyField = screen.getByLabelText("API key");
    expect(keyField).toHaveAttribute("type", "password");
    change("API key", key);
    const first = await open();
    expect(api.integrationRender).toHaveBeenLastCalledWith("claude-code", expect.objectContaining({ api_key: null }));
    fireEvent.click(first.getByRole("button", { name: "Change" }));
    expect(keyField).toHaveValue("");
    change("API key", key);
    fireEvent.click(screen.getByLabelText(/Include my key/));
    const next = await open();
    expect(next.getByText(/plain text. Check the destination/)).toBeVisible();
    expect(api.integrationRender).toHaveBeenLastCalledWith("claude-code", expect.objectContaining({ api_key: key }));
    fireEvent.click(next.getByRole("button", { name: /Show Strata/ }));
    await next.findByText(/Strata has no setup/);
    expect(api.integrationStrata).toHaveBeenCalledWith("claude-code", expect.objectContaining({ api_key: null }));
    expect(JSON.stringify(vi.mocked(api.integrationTarget).mock.calls)).not.toContain(key);
    fireEvent.click(next.getByRole("button", { name: "Close dialog" }));
    change("API key", key);
    change("Base URL", "http://localhost:9999");
    expect(keyField).toHaveValue("");
    expect(api.integrationWrite).not.toHaveBeenCalled();
  });

  it("does not show stale replies, even for repeated requests to the same tool", async () => {
    const stale = deferred<Integration>();
    vi.mocked(api.integrationRender).mockReturnValueOnce(stale.promise).mockRejectedValueOnce("Local generation failed");
    await load();
    click("Claude Code");
    change("Thinking", "on");
    await screen.findByText(/Local generation failed/);
    await act(async () => stale.resolve({ ...f.claudeCodeIntegration, title: "Obsolete" }));
    expect(screen.queryByText("Obsolete")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save to file" })).toBeNull();
    click("Retry");
    await screen.findByText(f.claudeCodeIntegration.title);
    expect(screen.queryByText(/Local generation failed/)).toBeNull();
    expect(api.integrationWrite).not.toHaveBeenCalled();
  });
});

const review: ConfigReview = {
  path: "/settings/project.json", revision: "revision-a", backup: "/settings/project.json.anvil-backup", action: "merge",
  previous_bytes: 43, proposed_bytes: 123, kept: 2, blocked: null,
  changes: [
    { field: "/env/ANTHROPIC_BASE_URL", state: "different" },
    { field: "/env/ANTHROPIC_MODEL", state: "match" },
    { field: "/models", state: "structure" },
    { field: "/env/CLAUDE_CODE_MAX_CONTEXT_TOKENS", state: "missing" },
  ],
};
const generated = f.claudeCodeIntegration.files[0];
const openFile = async () => {
  await load();
  const modal = await open();
  const file = within(modal.getByLabelText("File .claude/settings.local.json"));
  fireEvent.click(file.getByRole("button", { name: "Save to file" }));
  return file;
};

describe("File review", () => {
  it("diagnoses changed JSON fields without writing and filters already-matching fields", async () => {
    vi.mocked(api.integrationReview).mockResolvedValueOnce([review, generated]);
    const file = await openFile();
    fireEvent.click(file.getByRole("button", { name: "Review file" }));
    await file.findByText("Merge into existing settings");
    expect(file.getByText("3 of 4 fields differ · 2 unrelated settings kept")).toBeVisible();
    expect(file.getByText("/env/ANTHROPIC_MODEL")).toBeVisible();
    expect(file.getByText("Replace group or list")).toBeVisible();
    fireEvent.click(file.getByLabelText("Only differences"));
    expect(file.queryByText("/env/ANTHROPIC_MODEL")).toBeNull();
    expect(file.getByText("/env/ANTHROPIC_BASE_URL")).toBeVisible();
    expect(file.getByText(review.backup!)).toBeVisible();
    expect(api.integrationWrite).not.toHaveBeenCalled();
  });

  it("invalidates completed and pending reviews when the path changes", async () => {
    const pending = deferred<[ConfigReview, GeneratedFile]>();
    vi.mocked(api.integrationReview).mockReturnValueOnce(pending.promise);
    const file = await openFile();
    fireEvent.click(file.getByRole("button", { name: "Review file" }));
    fireEvent.change(file.getByLabelText("Save path"), { target: { value: "/settings/second.json" } });
    await act(async () => pending.resolve([review, generated]));
    expect(file.queryByLabelText("File review")).toBeNull();
    fireEvent.click(file.getByRole("button", { name: "Review file" }));
    await file.findByText("/settings/second.json");
    expect(file.getByRole("button", { name: "Save merge" })).toBeVisible();
    fireEvent.change(file.getByLabelText("Save path"), { target: { value: "/settings/third.json" } });
    expect(file.queryByRole("button", { name: "Save merge" })).toBeNull();
    expect(api.integrationWrite).not.toHaveBeenCalled();
  });

  it("refuses a regenerated snippet that no longer matches and requires review after a failed write", async () => {
    vi.mocked(api.integrationReview).mockResolvedValueOnce([review, { ...generated, content: "different" }]);
    vi.mocked(api.integrationWrite).mockRejectedValueOnce("The destination changed");
    const file = await openFile();
    fireEvent.click(file.getByRole("button", { name: "Review file" }));
    await file.findByText(/generated settings changed/);
    expect(file.queryByRole("button", { name: "Save merge" })).toBeNull();
    fireEvent.click(file.getByRole("button", { name: "Review file" }));
    fireEvent.click(await file.findByRole("button", { name: "Save merge" }));
    await file.findByText("The destination changed");
    expect(file.queryByRole("button", { name: "Save merge" })).toBeNull();
    expect(api.integrationWrite).toHaveBeenCalledTimes(1);
  });

  it("keeps comment-bearing and already matching files read-only, and explains complete replacement", async () => {
    vi.mocked(api.integrationReview)
      .mockResolvedValueOnce([{ ...review, backup: null, blocked: "This file has comments." }, generated])
      .mockResolvedValueOnce([{ ...review, backup: null, action: "unchanged" }, generated])
      .mockResolvedValueOnce([{ ...review, changes: [], action: "replace" }, generated]);
    const file = await openFile();
    fireEvent.click(file.getByRole("button", { name: "Review file" }));
    await file.findByText("This file has comments.");
    expect(file.queryByRole("button", { name: "Save merge" })).toBeNull();
    fireEvent.click(file.getByRole("button", { name: "Check again" }));
    await file.findByText("Already matches");
    expect(file.queryByRole("button", { name: "Save merge" })).toBeNull();
    fireEvent.click(file.getByRole("button", { name: "Check again" }));
    await file.findByText(/replace all existing settings/);
    expect(file.getByRole("button", { name: "Replace file" })).toBeVisible();
    expect(api.integrationWrite).not.toHaveBeenCalled();
  });

  it("keeps recovery steps after closing the setup without copying secrets", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const file = await openFile();
    fireEvent.click(file.getByRole("button", { name: "Review file" }));
    const save = await file.findByRole("button", { name: "Save merge" });
    fireEvent.click(save);
    fireEvent.click(save);
    await file.findByText(/Previous file kept/);
    click("Close dialog");
    fireEvent.click(screen.getByText("Saved files and recovery (1)"));
    fireEvent.click(screen.getByText("C:/work/.claude/settings.local.json"));
    click("Copy recovery steps");
    expect(writeText).toHaveBeenCalledOnce();
    const [text] = writeText.mock.calls[0] as string[];
    expect(text).toContain("C:/work/.claude/settings.local.json.anvil-backup");
    expect(text).not.toContain("ANTHROPIC_");
    expect(text).not.toContain("qwen");
    expect(api.integrationWrite).toHaveBeenCalledOnce();
  });

  it("applies the same confirmation to MCP files and discards pending key-revealing settings on a toggle", async () => {
    await load();
    const modal = await open();
    const section = within(await modal.findByLabelText("MCP tools for LM Studio"));
    const key = section.getByRole("switch");
    fireEvent.click(section.getByRole("button", { name: "Save to file" }));
    fireEvent.click(section.getByRole("button", { name: "Review file" }));
    await section.findByText("Create a file");
    expect(toolsApi.clientWrite).not.toHaveBeenCalled();
    const next = deferred<typeof f.lmStudioMcp>();
    vi.mocked(toolsApi.clientRender).mockReturnValueOnce(next.promise);
    fireEvent.click(key);
    expect(modal.queryByText("Create a file")).toBeNull();
    await act(async () => next.resolve({ ...f.lmStudioMcp, client: "claude-code" }));
    const refreshed = within(modal.getByLabelText("MCP tools for LM Studio"));
    expect(refreshed.queryByLabelText("File review")).toBeNull();
    expect(refreshed.getByText(/include private keys/)).toBeVisible();
    expect(toolsApi.clientWrite).not.toHaveBeenCalled();
  });
});

describe("Environment diagnosis", () => {
  it("clears pasted assignments on check, filters issues and never displays a credential value", async () => {
    await load();
    change("API key", "manually-typed-secret");
    fireEvent.click(screen.getByLabelText(/Include my key/));
    const modal = await open();
    fireEvent.click(modal.getByText("Check existing environment variables"));
    const input = modal.getByLabelText("Existing assignments");
    fireEvent.change(input, { target: { value: "ANTHROPIC_AUTH_TOKEN=pasted-token\nANTHROPIC_MODEL=old" } });
    fireEvent.click(modal.getByRole("button", { name: "Check assignments" }));
    await modal.findByText("Repeated assignment");
    expect(api.integrationEnvironment).toHaveBeenCalledWith("claude-code", expect.objectContaining({ api_key: null }), expect.any(String));
    expect(input).toHaveValue("");
    expect(modal.queryByText(/pasted-token/)).toBeNull();
    expect(modal.queryByText(/Key present/)).toBeNull();
    fireEvent.click(modal.getByLabelText("Only issues"));
    expect(modal.getByText(/Key present/)).toBeVisible();
    fireEvent.click(modal.getByRole("button", { name: "Clear check" }));
    expect(modal.queryByRole("table", { name: "Environment check" })).toBeNull();
    expect(api.integrationWrite).not.toHaveBeenCalled();
  });

  it("keeps rejected input and raw errors out of the report", async () => {
    vi.mocked(api.integrationEnvironment).mockRejectedValueOnce("private-token");
    await load();
    const modal = await open();
    fireEvent.click(modal.getByText("Check existing environment variables"));
    const input = modal.getByLabelText("Existing assignments");
    fireEvent.change(input, { target: { value: "ANTHROPIC_AUTH_TOKEN=private-token" } });
    fireEvent.click(modal.getByRole("button", { name: "Check assignments" }));
    await modal.findByText(/Could not check this text/);
    expect(input).toHaveValue("");
    expect(modal.queryByText(/private-token/)).toBeNull();
  });
});

it("clears obsolete template reads when the selected GGUF changes", async () => {
  const request = deferred<string>();
  vi.mocked(api.integrationTolerantTemplate).mockReturnValueOnce(request.promise);
  await load();
  const modal = await open();
  change("GGUF path", "/models/first.gguf");
  click("Make tolerant template");
  change("GGUF path", "/models/second.gguf");
  await act(async () => request.resolve("first-template"));
  expect(modal.queryByText("first-template")).toBeNull();
  click("Make tolerant template");
  await modal.findByText(/set sysns/);
  change("GGUF path", "/models/third.gguf");
  expect(modal.queryByText(/set sysns/)).toBeNull();
});

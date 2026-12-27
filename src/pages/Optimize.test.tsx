import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockBenchApi, mockBuildsApi, mockStorageApi, mockOptimizeApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), benchApi: mockBenchApi(), buildsApi: mockBuildsApi(), storageApi: mockStorageApi(), optimizeApi: mockOptimizeApi() };
});

import { deferred } from "../test/deferred";
import { api, benchApi, optimizeApi, type Recommendation } from "../lib/api";
import * as f from "../test/fixtures";
import Optimize, { matchFile } from "./Optimize";

describe("Optimize: optimizer", () => {
  beforeEach(() => vi.clearAllMocks());

  it("starts with plain chat and never shows or saves recommendations from older inputs", async () => {
    const chat = { ...f.recommendation, goal: "chat" as const, slots: 1, clients: [] };
    const old = deferred<Recommendation>();
    const latest = deferred<Recommendation>();
    vi.mocked(optimizeApi.setup).mockResolvedValueOnce(chat).mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    render(<Optimize />);
    const goal = screen.getByLabelText(/^goal/i);
    expect(goal).toHaveValue("chat");
    await screen.findByRole("table", { name: "Recommended settings" });
    expect(optimizeApi.setup).toHaveBeenCalledWith(expect.objectContaining({ goal: "chat", agents: null }));
    expect(screen.getByText(/Plain chat · 1 slot/)).toBeInTheDocument();
    await userEvent.selectOptions(goal, "subagents");
    expect(screen.getByRole("status")).toHaveTextContent("Updating estimate");
    expect(screen.queryByRole("button", { name: "Create profile" })).toBeNull();
    expect(screen.queryByText("Expected VRAM")).toBeNull();
    await waitFor(() => expect(optimizeApi.setup).toHaveBeenCalledTimes(2));
    await userEvent.selectOptions(goal, "long-documents");
    await waitFor(() => expect(optimizeApi.setup).toHaveBeenCalledTimes(3));
    await act(async () => latest.resolve({ ...chat, goal: "long-documents" }));
    await act(async () => old.resolve(f.recommendation));
    expect(screen.getByText(/Long documents · 1 slot/)).toBeInTheDocument();
    expect(api.profileSave).not.toHaveBeenCalled();
  });

  it("drops a previous file when choosing an unmatched model and clears estimates on failure", async () => {
    render(<Optimize />);
    await screen.findByRole("table", { name: "Recommended settings" });
    const file = screen.getByLabelText(/^model file/i);
    await userEvent.selectOptions(file, f.library[0].path);
    vi.mocked(optimizeApi.setup).mockRejectedValueOnce("Could not inspect this file");
    await userEvent.selectOptions(screen.getByLabelText(/^model$/i), "");
    expect(file).toHaveValue("");
    expect(await screen.findByText("Pick a model")).toBeInTheDocument();
    await userEvent.selectOptions(file, f.library[0].path);
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not inspect this file/i);
    expect(screen.queryByText("Expected VRAM")).toBeNull();
    expect(screen.queryByText(/Updating estimate/)).toBeNull();
  });

  it("asks for settings for the running engine and its loaded model", async () => {
    render(<Optimize />);
    await userEvent.selectOptions(screen.getByLabelText(/^goal/i), "subagents");
    await waitFor(() => expect(optimizeApi.setup).toHaveBeenCalled());
    const req = vi.mocked(optimizeApi.setup).mock.calls.at(-1)![0];
    expect(req).toMatchObject({ goal: "subagents", engine: "lmstudio", model: "qwen3.6-35b-a3b", agents: 4, base_url: "http://127.0.0.1:1235" });
    const table = await screen.findByRole("table", { name: /recommended settings/i });
    expect(within(table).getByText("Parallel slots")).toBeInTheDocument();
    expect(within(table).getAllByText("Measured").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("Rule of thumb").length).toBeGreaterThan(0);
    expect(screen.getByText(/lms load qwen3.6-35b-a3b -c 131072 --parallel 4/)).toBeInTheDocument();
  });

  it("sends the goal, agents and file the user picks", async () => {
    render(<Optimize />);
    await screen.findByRole("table", { name: /recommended settings/i });
    await userEvent.selectOptions(screen.getByLabelText(/^goal/i), "extraction");
    await userEvent.selectOptions(screen.getByLabelText(/^model file/i), f.library[0].path);
    const n = screen.getByLabelText(/requests at once/i);
    fireEvent.change(n, { target: { value: "6" } });
    await waitFor(() => expect(vi.mocked(optimizeApi.setup).mock.calls.at(-1)![0]).toMatchObject({ goal: "extraction", agents: 6, model_path: f.library[0].path }));
  });

  it("creates the profile and starts the multi-agent run with matching levels", async () => {
    render(<Optimize />);
    await userEvent.selectOptions(screen.getByLabelText(/^goal/i), "subagents");
    await screen.findByRole("table", { name: /recommended settings/i });
    await userEvent.click(screen.getByRole("button", { name: /create profile/i }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalled());
    expect(vi.mocked(api.profileSave).mock.calls[0][0]).toMatchObject({ name: "opt-subagents-lmstudio", parallel: 4, context: 32768, thinking: "off" });
    await userEvent.click(screen.getByRole("button", { name: /verify with the multi-agent benchmark/i }));
    await waitFor(() => expect(benchApi.runTyped).toHaveBeenCalled());
    const run = vi.mocked(benchApi.runTyped).mock.calls[0][0];
    expect(run).toMatchObject({ run_type: "multi-agent", levels: [1, 2, 4], base_url: "http://127.0.0.1:1235", engine: "lmstudio" });
    expect(run.profile?.parallel).toBe(4);
  });

  it("shows client configs with one subagent file per agent", async () => {
    render(<Optimize />);
    await userEvent.selectOptions(screen.getByLabelText(/^goal/i), "subagents");
    expect(await screen.findByLabelText("File .claude/agents/explorer.md")).toBeInTheDocument();
    expect(screen.getByLabelText("File .claude/agents/tester.md")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /opencode with 4 subagents/i }));
    expect(await screen.findByLabelText("File ~/.config/opencode/opencode.json")).toBeInTheDocument();
  });

  it("matches library files to model ids", () => {
    const files = [...f.library, { ...f.library[0], path: "C:/m/qwen3.6-35b-a3b-Q4.gguf", file_name: "qwen3.6-35b-a3b-Q4.gguf" }];
    expect(matchFile("qwen3.6-35b-a3b", files)?.file_name).toBe("qwen3.6-35b-a3b-Q4.gguf");
    expect(matchFile("Qwen3.6-UD-Q4_K_XL", files)?.file_name).toBe("Qwen3.6-UD-Q4_K_XL.gguf");
    expect(matchFile("mmproj-F16", files)).toBeNull();
  });
});

describe("Optimize: prompt builder", () => {
  beforeEach(() => vi.clearAllMocks());

  async function open() {
    render(<Optimize />);
    await userEvent.click(screen.getByRole("button", { name: /prompt builder/i }));
    return screen.findByLabelText("Prompt text");
  }

  it("fills the first template from this machine", async () => {
    const pre = await open();
    await waitFor(() => expect(pre.textContent).toContain("I'm running **qwen3.6-35b-a3b** in **LM Studio**"));
    expect(pre.textContent).toContain("# Troubleshoot slow speed");
    expect(pre.textContent).toContain("NVIDIA GeForce RTX 5090");
    expect(pre.textContent).toContain("## What was measured on the Anvil author's PC (RTX 5090)");
    expect(screen.getByRole("option", { name: /this machine \(.+ tier\)/i })).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(7);
    expect(screen.getByText("Why is Strata slower with 4 agents?")).toBeInTheDocument();
  });

  it("switches templates and keeps the request specific", async () => {
    const pre = await open();
    await userEvent.click(screen.getByRole("radio", { name: /write a system prompt/i }));
    await waitFor(() => expect(pre.textContent).toContain("# Write a system prompt for this model"));
    expect(pre.textContent).not.toContain("## What was measured");
    await userEvent.type(screen.getByLabelText(/^task/i), "Classify support emails");
    expect(pre.textContent).toContain("## Task\n\nClassify support emails");
  });

  it("adds a custom option and uses it", async () => {
    const pre = await open();
    await userEvent.click(screen.getByRole("radio", { name: /choose a model/i }));
    await userEvent.selectOptions(screen.getByLabelText(/^goal/i), "__add__");
    await userEvent.type(screen.getByLabelText(/new goal/i), "translate menus");
    await userEvent.click(screen.getByRole("button", { name: /^add$/i }));
    await waitFor(() => expect(optimizeApi.promptOptionAdd).toHaveBeenCalledWith("goal", "translate menus"));
    await waitFor(() => expect(pre.textContent).toContain("My goal is: translate menus."));
  });

  it("saves a sanitized prompt", async () => {
    const pre = await open();
    await userEvent.type(screen.getByLabelText(/anything else/i), "Logs in C:\\Users\\me\\Anvil\\logs");
    await waitFor(() => expect(pre.textContent).toContain("~\\Anvil\\logs"));
    await userEvent.click(screen.getByRole("button", { name: /save prompt/i }));
    await waitFor(() => expect(optimizeApi.promptSave).toHaveBeenCalled());
    const [name, template, markdown] = vi.mocked(optimizeApi.promptSave).mock.calls[0];
    expect(name).toBe("Troubleshoot slow speed");
    expect(template).toBe("troubleshoot-speed");
    expect(markdown).not.toMatch(/Users[\\/]me/);
    // The template tile plus the new saved entry.
    await waitFor(() => expect(screen.getAllByText("Troubleshoot slow speed", { selector: "strong" })).toHaveLength(2));
  });
});

it("opens offline response checks without starting a benchmark or saving replies", async () => {
  vi.clearAllMocks();
  render(<Optimize />);
  await userEvent.click(screen.getByRole("button", { name: "Response checks" }));
  fireEvent.change(screen.getByLabelText("Candidate reply"), { target: { value: "{}" } });
  await userEvent.click(screen.getByRole("button", { name: "Check responses" }));
  await screen.findByRole("table", { name: "Counts by rule" });
  expect(optimizeApi.evaluate).toHaveBeenCalledTimes(1);
  expect(optimizeApi.promptSave).not.toHaveBeenCalled();
  expect(benchApi.runTyped).not.toHaveBeenCalled();
});
it("filters saved text again and saves reviewed edits as a new prompt", async () => {
  vi.clearAllMocks();
  const old = { ...f.promptLibrary.saved[0], markdown: "url https://private.example/v1\napi_key=private" };
  vi.mocked(optimizeApi.promptsGet).mockResolvedValueOnce({ ...f.promptLibrary, saved: [old] });
  render(<Optimize />);
  await userEvent.click(screen.getByRole("button", { name: "Prompt builder" }));
  await userEvent.click(await screen.findByRole("button", { name: "Review and revise" }));
  const preview = screen.getByLabelText("Reviewed prompt");
  expect(preview).not.toHaveTextContent("private");
  fireEvent.change(screen.getByLabelText("Edit saved prompt"), { target: { value: "New text\nBearer private" } });
  expect(preview).toHaveTextContent("New text Bearer [redacted token]");
  await userEvent.click(screen.getByRole("button", { name: "Save as new prompt" }));
  await waitFor(() => expect(optimizeApi.promptSave).toHaveBeenCalledWith(old.name + " (revision)", old.template, "New text\nBearer [redacted token]"));
  expect(optimizeApi.promptDelete).not.toHaveBeenCalled();
  expect(screen.getByText(old.name)).toBeInTheDocument();
});

it("omits setup details without discarding the original selections", async () => {
  render(<Optimize />);
  await userEvent.click(screen.getByRole("button", { name: "Prompt builder" }));
  const preview = await screen.findByLabelText("Prompt text");
  await waitFor(() => expect(preview).toHaveTextContent("qwen3.6-35b-a3b"));
  const omit = screen.getByRole("switch", { name: /Omit setup details/ });
  await userEvent.click(omit);
  expect(preview).not.toHaveTextContent("qwen3.6-35b-a3b");
  expect(preview).not.toHaveTextContent("9950X3D");
  await userEvent.click(omit);
  expect(preview).toHaveTextContent("qwen3.6-35b-a3b");
});
it("protects the original when a saved revision would evict an older prompt", async () => {
  const saved = Array.from({ length: 100 }, (_, i) => ({ ...f.promptLibrary.saved[0], id: String(i), name: `Prompt ${i}` }));
  vi.mocked(optimizeApi.promptsGet).mockResolvedValueOnce({ ...f.promptLibrary, saved });
  render(<Optimize />);
  await userEvent.click(screen.getByRole("button", { name: "Prompt builder" }));
  const actions = await screen.findAllByText("Review and revise");
  fireEvent.click(actions[99]);
  expect(screen.getByText(/All 100 saved slots/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save as new prompt" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Copy reviewed prompt" })).toBeEnabled();
});

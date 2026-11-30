import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Integrations from "./Integrations";

const expectedEndpoint = {
  engine: "lmstudio",
  base_url: "http://127.0.0.1:1235",
  model: "qwen3.6-35b-a3b",
  api_key: null,
  context: 131072,
  max_output: null,
  thinking: "off",
};

describe("Integrations", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists tool cards and picks the running engine's loaded model", async () => {
    render(<Integrations />);
    expect(await screen.findByRole("button", { name: "Claude Code" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "OpenCode" })).toBeInTheDocument();
    await waitFor(() => expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe("http://127.0.0.1:1235");
    expect((screen.getByLabelText("Thinking") as HTMLSelectElement).value).toBe("off");
    const models = within(screen.getByLabelText("Model")).getAllByRole("option").map((o) => o.textContent);
    expect(models).not.toContain("text-embedding-nomic");
  });

  it("renders the Claude Code setup for the chosen endpoint", async () => {
    render(<Integrations />);
    await waitFor(() => expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    await waitFor(() => expect(api.integrationRender).toHaveBeenCalledWith("claude-code", expectedEndpoint));
    expect(await screen.findByText("Claude Code on LM Studio")).toBeInTheDocument();
    expect(screen.getAllByText("ANTHROPIC_BASE_URL").length).toBeGreaterThan(0);
    expect(screen.getByText(/Claude Code adds \/v1\/messages itself/)).toBeInTheDocument();
    expect(screen.getByLabelText("Tolerant template")).toBeInTheDocument();
  });

  it("re-renders when thinking changes", async () => {
    render(<Integrations />);
    await waitFor(() => expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.click(screen.getByRole("button", { name: "OpenCode" }));
    await userEvent.selectOptions(screen.getByLabelText("Thinking"), "on");
    await waitFor(() =>
      expect(api.integrationRender).toHaveBeenLastCalledWith("opencode", expect.objectContaining({ thinking: "on" })),
    );
  });

  it("copies a file and saves it to the chosen path", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<Integrations />);
    await waitFor(() => expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    const file = await screen.findByLabelText("File .claude/settings.local.json");
    await userEvent.click(within(file).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("ANTHROPIC_BASE_URL"));

    await userEvent.click(within(file).getByRole("button", { name: "Save to file" }));
    const path = within(file).getByLabelText("Save path");
    expect((path as HTMLInputElement).value).toBe(".claude/settings.local.json");
    await userEvent.clear(path);
    await userEvent.type(path, "C:/work/.claude/settings.local.json");
    await userEvent.click(within(file).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.integrationWrite).toHaveBeenCalledWith("claude-code", expectedEndpoint, "C:/work/.claude/settings.local.json", 0),
    );
    expect(await within(file).findByText(/Previous file kept at .*anvil-backup/)).toBeInTheDocument();
    // Shell snippets are for copying, not saving.
    const shell = screen.getByLabelText("File bash / zsh");
    expect(within(shell).queryByRole("button", { name: "Save to file" })).toBeNull();
  });

  it("asks Strata for its own tested setup, read-only", async () => {
    render(<Integrations />);
    await waitFor(() => expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    await userEvent.click(await screen.findByRole("button", { name: /Strata's tested setup/ }));
    expect(api.integrationStrata).toHaveBeenCalledWith("claude-code", expectedEndpoint);
  });

  it("works without a running engine from typed values", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([]);
    render(<Integrations />);
    expect(await screen.findByText(/No engine is running/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "curl" }));
    expect(screen.getByText(/Pick an engine address and a model/)).toBeInTheDocument();
    expect(api.integrationRender).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("Base URL"), "http://127.0.0.1:8080");
    await userEvent.type(screen.getByLabelText("Model"), "m");
    await waitFor(() =>
      expect(api.integrationRender).toHaveBeenLastCalledWith(
        "curl",
        expect.objectContaining({ engine: "lmstudio", base_url: "http://127.0.0.1:8080", model: "m", context: 32768 }),
      ),
    );
  });

  it("shows presets for the selected engine and creates a profile in one click", async () => {
    render(<Integrations />);
    await waitFor(() => expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    const card = await screen.findByRole("article", { name: "LM Studio: Agent and coding" });
    expect(within(card).getByText("thinking off")).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Strata: Batch extraction (JSON)" })).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: "Create profile" }));
    await waitFor(() => expect(api.presetApply).toHaveBeenCalledWith("lmstudio-agent", "qwen3.6-35b-a3b", null));
    expect(await screen.findByText(/Created profile lmstudio-agent/)).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("Preset engine"), "all");
    expect(screen.getByRole("article", { name: "Strata: Batch extraction (JSON)" })).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Bionic (LM Studio's agent app)" })).toBeInTheDocument();
  });

  it("shows a preset error from the store", async () => {
    vi.mocked(api.presetApply).mockRejectedValueOnce("invalid input: model is required");
    render(<Integrations />);
    const card = await screen.findByRole("article", { name: "LM Studio: Batch extraction (JSON)" });
    await userEvent.clear(within(card).getByLabelText("Model for lmstudio-extraction"));
    await userEvent.click(within(card).getByRole("button", { name: "Create profile" }));
    expect(await screen.findByText(/model is required/)).toBeInTheDocument();
  });
});

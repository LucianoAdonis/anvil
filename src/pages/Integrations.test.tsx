import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Integrations from "./Integrations";
import { NavContext } from "../lib/nav";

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
    await userEvent.click(within(file).getByRole("button", { name: "Review file" }));
    expect(api.integrationReview).toHaveBeenCalledWith("claude-code", expectedEndpoint, "C:/work/.claude/settings.local.json", 0);
    expect(api.integrationWrite).not.toHaveBeenCalled();
    await userEvent.click(await within(file).findByRole("button", { name: "Save merge" }));
    await waitFor(() =>
      expect(api.integrationWrite).toHaveBeenCalledWith("claude-code", expectedEndpoint, "C:/work/.claude/settings.local.json", 0, "fixture-v1"),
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

  it("opens the generated settings in a dialog and closes it again", async () => {
    render(<Integrations />);
    await waitFor(() => expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    const dialog = await screen.findByRole("dialog", { name: "Claude Code on LM Studio" });
    expect(within(dialog).getByLabelText("Endpoint in use")).toHaveTextContent("http://127.0.0.1:1235");
    expect(within(dialog).getByLabelText("File .claude/settings.local.json")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // The tool stays picked; its settings open again from the notice.
    await userEvent.click(screen.getByRole("button", { name: "Show Claude Code settings" }));
    expect(await screen.findByRole("dialog", { name: "Claude Code on LM Studio" })).toBeInTheDocument();
  });

  it("points to the built-in defaults on Profiles and keeps the guides", async () => {
    const goTo = vi.fn();
    render(
      <NavContext.Provider value={goTo}>
        <Integrations />
      </NavContext.Provider>,
    );
    await waitFor(() => expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    expect(screen.queryByRole("button", { name: "Create profile" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open built-in defaults" }));
    expect(goTo).toHaveBeenCalledWith("profiles", "engine:lmstudio");
    expect(await screen.findByText("Bionic (LM Studio's agent app)")).toBeInTheDocument();
  });
});

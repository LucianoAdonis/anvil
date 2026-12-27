import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockEngineMoreApi, mockEngineOpsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), engineMoreApi: mockEngineMoreApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, engineMoreApi, engineOpsApi } from "../lib/api";
import * as f from "../test/fixtures";
import Engines from "./Engines";
import { shellPreview } from "../components/engines/EngineChooser";

const all = [...f.catalog, ...f.moreCatalog];
const load = async () => {
  render(<Engines />);
  await screen.findByRole("article", { name: "LM Studio" });
  await screen.findByRole("row", { name: "LM Studio on :1235" });
};
const open = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Engine tools" }));
  fireEvent.click(screen.getByRole("menuitem", { name }));
  return within(await screen.findByRole("dialog", { name }));
};
const noChanges = () => {
  expect(api.engineInstall).not.toHaveBeenCalled();
  expect(api.engineLaunch).not.toHaveBeenCalled();
  expect(api.engineStop).not.toHaveBeenCalled();
  expect(api.profileSave).not.toHaveBeenCalled();
  expect(engineMoreApi.installRelease).not.toHaveBeenCalled();
  expect(engineMoreApi.versionsDownload).not.toHaveBeenCalled();
  expect(engineMoreApi.versionUse).not.toHaveBeenCalled();
  expect(engineMoreApi.versionsRemove).not.toHaveBeenCalled();
  expect(engineMoreApi.releases).not.toHaveBeenCalled();
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.engineCatalog).mockResolvedValue(all);
  vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
  vi.mocked(api.engineRuns).mockResolvedValue(f.engineRuns);
  vi.mocked(api.enginesStarted).mockResolvedValue([]);
  vi.mocked(engineOpsApi.presence).mockResolvedValue(f.presence);
});

describe("Choosing an engine", () => {
  it("matches aliases together with platform, setup and availability, and resets empty results", async () => {
    await load();
    const picker = await open("Choose engines");
    const change = (name: string, value: string) => fireEvent.change(picker.getByLabelText(name), { target: { value } });
    change("Search engines", "KoboldAI API");
    expect(picker.getByText("KoboldCpp")).toBeVisible();
    change("Installation method", "release");
    change("Availability", "installed");
    expect(picker.getByText("KoboldCpp")).toBeVisible();
    change("Availability", "running");
    expect(picker.getByText("No engines match.")).toBeVisible();
    fireEvent.click(picker.getByRole("button", { name: "Reset filters" }));
    change("Search engines", "mlx_lm.server");
    expect(picker.getByText("No engines match.")).toBeVisible();
    change("Platform", "macos");
    expect(picker.getByText("MLX-LM")).toBeVisible();
    noChanges();
  });

  it("keeps a selection across filters and compares setup trade-offs side by side", async () => {
    await load();
    const picker = await open("Choose engines");
    fireEvent.click(picker.getByLabelText("Compare llama.cpp"));
    fireEvent.change(picker.getByLabelText("Search engines"), { target: { value: "KoboldCpp" } });
    fireEvent.click(picker.getByLabelText("Compare KoboldCpp"));
    fireEvent.click(picker.getByRole("button", { name: "Compare (2)" }));
    const table = within(picker.getByRole("table", { name: "Engine comparison" }));
    expect(table.getByText("llama.cpp")).toBeVisible();
    expect(table.getByText("KoboldCpp")).toBeVisible();
    expect(table.getByText("AGPL-3.0")).toBeVisible();
    expect(table.getByText(/Official CUDA build/)).toBeVisible();
    expect(table.getByText("LostRuins/koboldcpp")).toBeVisible();
    fireEvent.click(picker.getByRole("button", { name: "Browse" }));
    expect(picker.getByLabelText("Compare KoboldCpp")).toBeChecked();
    noChanges();
  });

  it("previews a platform-specific installer command and handles clipboard denial without running it", async () => {
    userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("Denied")).mockResolvedValue(undefined);
    try {
      await load();
      const picker = await open("Choose engines");
      fireEvent.click(picker.getByRole("button", { name: "Setup for Ollama" }));
      const expected = "& 'winget' 'install' '--id' 'Ollama.Ollama' '-e'";
      expect(picker.getByLabelText("PowerShell command")).toHaveValue(expected);
      expect(picker.getByText("https://ollama.com/download")).toBeVisible();
      expect(write).not.toHaveBeenCalled();
      fireEvent.click(picker.getByRole("button", { name: "Copy command" }));
      expect(await picker.findByRole("alert")).toHaveTextContent("Clipboard unavailable");
      fireEvent.click(picker.getByRole("button", { name: "Copy command" }));
      expect(await picker.findByText("Copied.")).toBeVisible();
      expect(write).toHaveBeenLastCalledWith(expected);
      noChanges();
    } finally {
      write.mockRestore();
    }
  });

  it("does not offer an executable copy for an ambiguous, multi-line or cross-platform plan", async () => {
    vi.mocked(api.engineCatalog).mockResolvedValueOnce(all.map(c => c.info.kind === "ollama"
      ? { ...c, plan: { ...c.plan, command: ["winget", "unexpected\ncommand"] } } : c));
    await load();
    const picker = await open("Choose engines");
    fireEvent.click(picker.getByRole("button", { name: "Setup for Ollama" }));
    expect(picker.queryByRole("button", { name: "Copy command" })).toBeNull();
    expect(picker.getByText(/cannot safely format/)).toBeVisible();
    fireEvent.click(picker.getByRole("button", { name: "Browse" }));
    fireEvent.change(picker.getByLabelText("Platform"), { target: { value: "macos" } });
    fireEvent.click(picker.getByRole("button", { name: "Setup for MLX-LM" }));
    expect(picker.getByText(/another operating system/)).toBeVisible();
    expect(picker.queryByRole("button", { name: "Copy command" })).toBeNull();
    noChanges();
  });
});

describe("Installer command previews", () => {
  it("preserves spaces, empty args, single quotes and shell metacharacters as data", () => {
    const args = ["installer path", "O'Reilly", "", "$HOME (test)"];
    expect(shellPreview(args, "windows")).toBe("& 'installer path' 'O''Reilly' '' '$HOME (test)'");
    expect(shellPreview(args, "linux")).toBe("'installer path' 'O'\"'\"'Reilly' '' '$HOME (test)'");
    expect(shellPreview(args, "macos")).toBe(shellPreview(args, "linux"));
  });

  it("withholds unsafe command previews", () => {
    for (const value of ["a\nb", "bad\r", "bidi\u202e", "a\0b", "a“", "--%"]) {
      expect(shellPreview(["installer", value], "windows")).toBeNull();
    }
    expect(shellPreview([], "linux")).toBeNull();
  });
});

describe("Server diagnosis from existing engine status", () => {
  it("distinguishes a locked endpoint from a ready one and opens settings for just the locked server", async () => {
    vi.mocked(engineOpsApi.presence).mockResolvedValueOnce({ ...f.presence, engines: [{ ...f.presence.engines[0], server: "locked" }] });
    await load();
    const tools = await open("Diagnose servers");
    const locked = within(tools.getByRole("region", { name: "LM Studio on :1234" }));
    expect(locked.getByText("Key required")).toBeVisible();
    const ok = within(tools.getByRole("region", { name: "LM Studio on :1235" }));
    expect(ok.getByText("Local chat loaded")).toBeVisible();
    expect(ok.getByText("qwen3.6-35b-a3b")).toBeVisible();
    fireEvent.click(locked.getByRole("button", { name: "Review API key" }));
    expect(await screen.findByDisplayValue("http://127.0.0.1:1234")).toBeVisible();
    expect(engineOpsApi.keySet).not.toHaveBeenCalled();
    noChanges();
  });

  it("separates network servers, remote and embedding models, load errors and insufficient contexts", async () => {
    const [lm, llama] = f.engines;
    const model = lm.models[0];
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([
      lm, { ...llama, models: [
        { ...model, id: "remote-name", remote: true },
        { ...model, id: "remote-tag:cloud" },
        { ...model, id: "failed-model", status: "failed", exit_code: 8 },
        { ...model, id: "vectors", embedding: true },
      ] },
      { ...lm, base_url: "https://server.example:11434", models: [model] },
    ]);
    await load();
    const tools = await open("Diagnose servers");
    expect(tools.getAllByText("Local chat loaded", { selector: "span" })).toHaveLength(1);
    expect(tools.getByText("Model load failed")).toBeVisible();
    expect(tools.getByText("Network server")).toBeVisible();
    expect(tools.getAllByText("Remote model")).toHaveLength(2);
    expect(tools.getAllByText("Embedding")).toHaveLength(2);
    expect(tools.getByText("Failed (exit 8)")).toBeVisible();
    fireEvent.change(tools.getByLabelText("Minimum loaded context"), { target: { value: "200000" } });
    expect(tools.getByText("No local model meets this context")).toBeVisible();
    fireEvent.change(tools.getByLabelText("Show servers"), { target: { value: "ready" } });
    expect(tools.getByText("No servers match.")).toBeVisible();
    noChanges();
  });

  it("compares baseline versions, contexts, model states and arrivals without retaining anything in storage", async () => {
    await load();
    const tools = await open("Diagnose servers");
    fireEvent.click(tools.getByRole("button", { name: "Capture baseline" }));
    expect(tools.getByText("No changes since capture.")).toBeVisible();
    fireEvent.click(tools.getByRole("button", { name: "Close dialog" }));
    const [lm, llama] = f.engines;
    vi.mocked(api.enginesDetect).mockResolvedValue([
      { ...lm, base_url: "http://localhost:1235/v1", version: "1.2.3", models: [
        { ...lm.models[0], context_length: 32768 }, { ...lm.models[1], loaded: true },
      ] },
      { ...llama, base_url: "http://127.0.0.1:9000" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByRole("row", { name: "llama.cpp on :9000" });
    const reopened = await open("Diagnose servers");
    fireEvent.click(reopened.getByRole("button", { name: "Changes" }));
    expect(reopened.getByText("Version changed from unknown to 1.2.3.")).toBeVisible();
    expect(reopened.getByText(/qwen3.6-35b-a3b.*131072.*32768/)).toBeVisible();
    expect(reopened.getByText(/inkling-2-mini.*Available.*Loaded/)).toBeVisible();
    expect(reopened.getByText(/No longer listed.*text-embedding-nomic/)).toBeVisible();
    expect(reopened.getByText("No longer detected.")).toBeVisible();
    expect(reopened.getByText("Newly detected.")).toBeVisible();
    expect(JSON.stringify(localStorage)).not.toContain("inkling-2-mini");
    fireEvent.click(reopened.getByRole("button", { name: "Clear baseline" }));
    expect(reopened.queryByRole("button", { name: "Changes" })).toBeNull();
    noChanges();
  });

  it("copies only the reviewed allowlisted report, excluding raw engine data", async () => {
    userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      const lm = f.engines[0];
      vi.mocked(api.enginesDetect).mockResolvedValueOnce([{ ...lm, version: "/private/version", note: "SECRET",
        models: [{ ...lm.models[0], id: "/Users/private/model", status: "SECRET" }] }]);
      await load();
      const tools = await open("Diagnose servers");
      fireEvent.click(tools.getByRole("button", { name: "Support report" }));
      const report = (tools.getByLabelText("Report preview") as HTMLTextAreaElement).value;
      expect(report).toMatch(/LM Studio.*Local chat loaded/);
      expect(report).not.toMatch(/private|127\.0\.0\.1|1235|SECRET|cudaMalloc|C:\//);
      expect(write).not.toHaveBeenCalled();
      fireEvent.click(tools.getByRole("button", { name: "Copy report" }));
      expect(await tools.findByText("Copied.")).toBeVisible();
      expect(write).toHaveBeenCalledExactlyOnceWith(report);
      noChanges();
    } finally { write.mockRestore(); }
  });

  it("refuses captures and reports after failed detection, preserving the last baseline", async () => {
    await load();
    const tools = await open("Diagnose servers");
    fireEvent.click(tools.getByRole("button", { name: "Capture baseline" }));
    fireEvent.click(tools.getByRole("button", { name: "Close dialog" }));
    vi.mocked(api.enginesDetect).mockRejectedValueOnce(new Error("Disconnected"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText("Disconnected");
    const failed = await open("Diagnose servers");
    expect(failed.getByText(/Detection failed/)).toBeVisible();
    expect(failed.getByRole("button", { name: "Replace baseline" })).toBeDisabled();
    expect(failed.getByRole("button", { name: "Support report" })).toBeDisabled();
    expect(failed.getByRole("button", { name: "Changes" })).toBeDisabled();
  });
});

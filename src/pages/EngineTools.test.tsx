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

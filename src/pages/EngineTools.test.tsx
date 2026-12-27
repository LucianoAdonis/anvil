import { StrictMode } from "react";
import { deferred } from "../test/deferred";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

  it("keeps fresh model lists over stale locks and warns before key entry for network servers", async () => {
    const locked = { ...f.presence.engines[0], server: "locked" as const };
    vi.mocked(engineOpsApi.presence).mockResolvedValueOnce({ ...f.presence, engines: [
      { ...locked, base_url: "http://localhost:1235/v1" },
      { ...locked, base_url: "https://server.example:1235" },
    ] });
    await load();
    const tools = await open("Diagnose servers");
    const here = within(tools.getByRole("region", { name: "LM Studio on :1235" }));
    expect(here.getByText("Local chat loaded")).toBeVisible();
    expect(here.queryByText("Review API key")).toBeNull();
    const remote = within(tools.getByRole("region", { name: "LM Studio on server.example:1235" }));
    expect(remote.getByText("Key required")).toBeVisible();
    expect(remote.getByText(/outside the local loopback/)).toBeVisible();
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

describe("Update and rollback planning", () => {
  const llama = f.updates[0];
  const kobold = { ...llama, kind: "koboldcpp" as const, name: "KoboldCpp", installed: "v1", latest: "v2" };

  it("distinguishes the initial unchecked state from a completed review", async () => {
    await load();
    const { resetEngineUpdates } = await import("../lib/engineUpdates");
    act(() => resetEngineUpdates());
    const review = await open("Review updates");
    expect(review.getByText(/Updates have not been checked yet/)).toBeVisible();
    expect(review.queryByText(/No updates or installed versions/)).toBeNull();
    noChanges();
  });

  it("blocks stale plans through pending and failed refreshes, then accepts only the newest result", async () => {
    await load();
    const stale = deferred<typeof all>();
    const pending = deferred<typeof all>();
    vi.mocked(api.engineCatalog).mockReturnValueOnce(stale.promise).mockReturnValueOnce(pending.promise);
    const refresh = screen.getByRole("button", { name: "Refresh" });
    fireEvent.click(refresh);
    fireEvent.click(refresh);
    const review = await open("Review updates");
    fireEvent.click(review.getByLabelText("Update llama.cpp"));
    const install = review.getByRole("button", { name: "Install 1 update" });
    expect(install).toBeDisabled();
    await act(async () => pending.reject("Catalog unavailable"));
    expect(await review.findByText(/Installer plans could not refresh/)).toBeVisible();
    await act(async () => stale.resolve(all));
    expect(install).toBeDisabled();
    fireEvent.click(review.getByRole("button", { name: "Cancel" }));
    fireEvent.click(refresh);
    await waitFor(() => expect(screen.queryByText("Catalog unavailable")).toBeNull());
    const retry = await open("Review updates");
    fireEvent.click(retry.getByLabelText("Update llama.cpp"));
    expect(retry.getByRole("button", { name: "Install 1 update" })).toBeEnabled();
    noChanges();
  });

  it("reviews selected updates, excludes held releases, and runs only the requested installer", async () => {
    vi.mocked(api.engineUpdates).mockResolvedValueOnce([llama, kobold, { ...f.updates[3], held: true, state: "update_available" }]);
    await load();
    fireEvent.click(await screen.findByRole("button", { name: "Update all" }));
    const review = within(await screen.findByRole("dialog", { name: "Review updates" }));
    expect(review.getByLabelText("Update llama.cpp")).toBeChecked();
    expect(review.getByLabelText("Update KoboldCpp")).toBeChecked();
    expect(review.getByLabelText("Update Strata")).toBeDisabled();
    expect(review.getByText(/Older version held/)).toBeVisible();
    expect(review.getByText("LostRuins/koboldcpp")).toBeVisible();
    expect(review.getByText(/running server/)).toBeVisible();
    noChanges();
    fireEvent.click(review.getByLabelText("Update llama.cpp"));
    fireEvent.click(review.getByRole("button", { name: "Install 1 update" }));
    await waitFor(() => expect(engineMoreApi.installRelease).toHaveBeenCalledExactlyOnceWith("koboldcpp"));
    expect(api.engineInstall).not.toHaveBeenCalled();
    expect(api.engineStop).not.toHaveBeenCalled();
  });

  it("checks the on-disk fallback without probing binaries or requesting release data", async () => {
    await load();
    const review = await open("Review updates");
    expect(engineMoreApi.versions).not.toHaveBeenCalled();
    fireEvent.click(review.getByRole("button", { name: "Check local copies of llama.cpp" }));
    expect(await review.findByText("Default on disk · b11541")).toBeVisible();
    expect(review.getByText("b11490 · Anvil-managed")).toBeVisible();
    expect(review.getByText("b11400 · External")).toBeVisible();
    expect(review.getByText(/2 other versions on disk/)).toBeVisible();
    expect(engineMoreApi.versions).toHaveBeenCalledExactlyOnceWith("llamacpp", false);
    expect(review.queryByText(/Users\/|C:\//)).toBeNull();
    noChanges();
  });

  it("shows an unavailable inventory and permits retry without claiming a fallback", async () => {
    vi.mocked(engineMoreApi.versions).mockRejectedValueOnce(new Error("Read failed"))
      .mockResolvedValueOnce({ ...f.engineVersions, versions: [
        f.engineVersions.versions[0], { ...f.engineVersions.versions[1], version: "unknown" },
        { ...f.engineVersions.versions[1], version: f.engineVersions.versions[0].version },
      ] });
    await load();
    const review = await open("Review updates");
    const inspect = () => fireEvent.click(review.getByRole("button", { name: "Check local copies of llama.cpp" }));
    inspect();
    expect(await review.findByRole("alert")).toHaveTextContent("Read failed");
    inspect();
    expect(await review.findByText(/No other confirmed version on disk/)).toBeVisible();
    expect(review.getByText(/1 unlabelled copy/)).toBeVisible();
    noChanges();
  });

  it("removes stale selected updates when newer checks complete", async () => {
    await load();
    const review = await open("Review updates");
    fireEvent.click(review.getByLabelText("Update llama.cpp"));
    expect(review.getByRole("button", { name: "Install 1 update" })).toBeEnabled();
    vi.mocked(api.engineUpdates).mockResolvedValueOnce([{ ...llama, latest: "b77777" }]);
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await review.findByText(/b77777/);
    expect(review.getByLabelText("Update llama.cpp")).not.toBeChecked();
    expect(review.getByRole("button", { name: "Install 0 updates" })).toBeDisabled();
    noChanges();
  });

  it("shows the reviewed script but never offers to paste a managed relative script command", async () => {
    vi.mocked(api.engineCatalog).mockResolvedValueOnce(all.map(c => c.info.kind === "strata" ? {
      ...c, plan: { ...c.plan, managed: true, command: ["powershell", "-File", "install.ps1"] },
    } : c));
    vi.mocked(api.engineUpdates).mockResolvedValueOnce([{ ...f.updates[3], latest: "v0.3", state: "update_available" }]);
    await load();
    const review = await open("Review updates");
    fireEvent.click(review.getByLabelText("Update Strata"));
    expect(review.getByText(/install\.ps1/)).toBeVisible();
    expect(review.queryByRole("button", { name: "Copy command" })).toBeNull();
    fireEvent.click(review.getByRole("button", { name: "Cancel" }));
    noChanges();
  });
});

describe("Installation activity", () => {
  const begin = async (title = "Install Ollama") => {
    fireEvent.click(screen.getByRole("button", { name: /show \d+ engines to install/i }));
    fireEvent.click(screen.getByRole("button", { name: title }));
    return within(await screen.findByRole("dialog", { name: "Install activity" }));
  };

  it("retains failures delivered before the job ID and ignores other jobs", async () => {
    await load();
    const done = vi.mocked(api.onJobDone).mock.calls.at(-1)![0];
    vi.mocked(api.engineInstall).mockImplementationOnce(async () => {
      done({ kind: "install", job: 10, ok: false, message: "Permission denied", value: null });
      done({ kind: "install", job: 99, ok: true, message: "Other job", value: null });
      return 10;
    });
    const activity = await begin();
    expect(await activity.findByText("Permission denied")).toBeVisible();
    expect(activity.getByText("Failed")).toBeVisible();
    expect(activity.queryByText(/Other job/)).toBeNull();
    expect(screen.queryByText("Installation complete.")).toBeNull();
    expect(screen.getByRole("button", { name: "Install Ollama" })).toBeEnabled();
  });

  it("keeps each installer separate and can reopen its outcome after a console visit", async () => {
    vi.mocked(api.engineUpdates).mockResolvedValueOnce([f.updates[0], {
      ...f.updates[0], kind: "koboldcpp", name: "KoboldCpp", installed: "v1", latest: "v2",
    }]);
    vi.mocked(api.engineInstall).mockResolvedValueOnce(55);
    vi.mocked(engineMoreApi.installRelease).mockResolvedValueOnce(66);
    await load();
    fireEvent.click(await screen.findByRole("button", { name: "Update all" }));
    fireEvent.click(screen.getByRole("button", { name: "Install 2 updates" }));
    const activity = within(await screen.findByRole("dialog", { name: "Install activity" }));
    const progress = vi.mocked(api.onJobProgress).mock.calls.at(-1)![0];
    const done = vi.mocked(api.onJobDone).mock.calls.at(-1)![0];
    act(() => {
      progress({ kind: "install", job: 55, data: "Step one" });
      progress({ kind: "install", job: 66, data: "Other target" });
      progress({ kind: "install", job: 90, data: "Foreign installer" });
    });
    expect(within(activity.getByRole("region", { name: "llama.cpp" })).getByText("Step one")).toBeVisible();
    expect(within(activity.getByRole("region", { name: "KoboldCpp" })).getByText("Other target")).toBeVisible();
    expect(activity.queryByText("Foreign installer")).toBeNull();
    act(() => done({ kind: "install", job: 55, ok: false, message: "Old binary held", value: null }));
    fireEvent.click(activity.getByRole("button", { name: "Close panel" }));
    fireEvent.click(screen.getByRole("button", { name: "Logs of llama.cpp on :8081" }));
    const logs = within(await screen.findByRole("dialog", { name: "llama.cpp console" }));
    expect(logs.queryByText("Other target")).toBeNull();
    fireEvent.click(logs.getByRole("button", { name: "Close panel" }));
    const reopened = await open("Install activity");
    expect(reopened.getByText("Old binary held")).toBeVisible();
    expect(reopened.getByText("Other target")).toBeVisible();
  });

  it("does not start an installer without a completion listener", async () => {
    await vi.mocked(api.onJobDone).withImplementation(async () => { throw new Error("Listener unavailable"); }, async () => {
      await load();
      const activity = await begin();
      expect(await activity.findByText(/Cannot follow installation progress/)).toBeVisible();
      expect(api.engineInstall).not.toHaveBeenCalled();
    });
  });
});

describe("Local engine console", () => {
  const show = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Logs of llama.cpp on :8081" }));
    return within(await screen.findByRole("dialog", { name: "llama.cpp console" }));
  };
  const incoming = (line: string, profile = "qwen36-llama") => {
    const send = vi.mocked(api.onEngineLog).mock.calls.at(-1)![0];
    act(() => send({ profile, line }));
  };

  it("filters by severity and search text, optionally showing surrounding lines", async () => {
    vi.mocked(api.engineLogs).mockResolvedValueOnce(["startup", "warning: lower context", "before", "error: CUDA allocation", "after", "shutdown"]);
    await load();
    const logs = await show();
    const output = await logs.findByLabelText("Console output");
    expect(output).toHaveTextContent("shutdown");
    fireEvent.change(logs.getByLabelText("Log level"), { target: { value: "issues" } });
    expect(output).toHaveTextContent("lower context");
    expect(output).not.toHaveTextContent("startup");
    fireEvent.change(logs.getByLabelText("Find in output"), { target: { value: "cuda" } });
    expect(output).toHaveTextContent("CUDA allocation");
    expect(output).not.toHaveTextContent("lower context");
    fireEvent.click(logs.getByLabelText("Show surrounding lines"));
    expect(output).toHaveTextContent("before");
    expect(output).toHaveTextContent("after");
    expect(output).not.toHaveTextContent("shutdown");
    fireEvent.change(logs.getByLabelText("Find in output"), { target: { value: "not here" } });
    expect(logs.getByText("No matching lines.")).toBeVisible();
    noChanges();
  });

  it("buffers early lines without duplication, keeps a paused view still and catches up safely in StrictMode", async () => {
    const pending = deferred<string[]>();
    vi.mocked(api.engineLogs).mockReturnValueOnce(pending.promise);
    render(<StrictMode><Engines /></StrictMode>);
    const logs = await show();
    incoming("early one");
    incoming("early two");
    incoming("other profile", "another");
    await act(async () => pending.resolve(["start", "early one"]));
    const output = await logs.findByLabelText("Console output");
    expect(output.textContent).toBe("start\nearly one\nearly two");
    fireEvent.click(logs.getByRole("button", { name: "Pause display" }));
    incoming("next line");
    expect(await logs.findByText("More output is available.")).toBeVisible();
    expect(output).not.toHaveTextContent("next line");
    fireEvent.click(logs.getByRole("button", { name: "Resume display" }));
    expect(output).toHaveTextContent("next line");
    expect(output).not.toHaveTextContent("other profile");
    expect(JSON.stringify(localStorage)).not.toContain("early one");
    noChanges();
  });

  it("reports failed reads, continues live output, and ignores a stale reload of the same console", async () => {
    const pending = deferred<string[]>();
    vi.mocked(api.engineLogs).mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error("History unavailable"));
    await load();
    const first = await show();
    fireEvent.click(first.getByRole("button", { name: "Close panel" }));
    const next = await show();
    expect(await next.findByRole("alert")).toHaveTextContent("History unavailable");
    incoming("new session");
    await act(async () => pending.resolve(["old session"]));
    const output = await next.findByLabelText("Console output");
    expect(output).toHaveTextContent("new session");
    expect(output).not.toHaveTextContent("old session");
    noChanges();
  });
});

describe("Starter profile safety", () => {
  it("keeps saved profiles intact even when the generated name collides across case variants", async () => {
    const name = "lmstudio-qwen3.6-35b-a3b";
    vi.mocked(api.profilesList).mockResolvedValue([name.toUpperCase(), name + "-2"].map(n => ({ ...f.profiles[0], name: n })));
    await load();
    const row = within(screen.getByRole("row", { name: "LM Studio on :1235" }));
    const button = row.getByRole("button", { name: /Create profile/ });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      name: name + "-3", engine: "lmstudio", thinking: "off", parallel: 1,
    })));
  });

  it("refuses to save when current names cannot be checked", async () => {
    await load();
    vi.mocked(api.profilesList).mockRejectedValueOnce("Storage unavailable");
    const row = within(screen.getByRole("row", { name: "LM Studio on :1235" }));
    fireEvent.click(row.getByRole("button", { name: /Create profile/ }));
    expect(await screen.findByText(/Could not create a starter profile. Storage unavailable/)).toBeVisible();
    noChanges();
  });

  it("labels hosted models without offering local profile actions", async () => {
    const [lm, llama] = f.engines;
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([{ ...lm, models: [
      { ...lm.models[0], id: "remote-name", remote: true }, { ...lm.models[0], id: "tag:cloud" },
    ] }, llama]);
    await load();
    const row = within(screen.getByRole("row", { name: "LM Studio on :1235" }));
    expect(row.getAllByText("Remote")).toHaveLength(2);
    expect(row.queryByRole("button", { name: /Create profile|Optimize/ })).toBeNull();
    noChanges();
  });
});

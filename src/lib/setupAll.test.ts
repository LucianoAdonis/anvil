import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async (orig) => {
  const { mockApi, mockEngineOpsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, engineOpsApi, type DownloadItem, type JobDoneEvent } from "./api";
import { parseModelIntent } from "./nav";
import * as f from "../test/fixtures";
import { clearSetup, engineDownload, getSetup, resumeSetup, startSetup, stopSetup, type SetupPlan } from "./setupAll";

const first = f.suggested[0];
const everything: SetupPlan = { install: "llamacpp", download: first, file: null };
let jobDone: (e: JobDoneEvent) => void;
let queue: (l: DownloadItem[]) => void;
const item = (over: Partial<DownloadItem>): DownloadItem => ({ ...f.downloadItems[0], id: "new", repo: first.model.repo, path: first.model.file, dest: `C:/ai/models/${first.model.file}`, ...over });
const kept = () => JSON.parse(sessionStorage.getItem("anvil.setup") ?? "null");
const installed = (ok = true, message = "") => jobDone({ job: 7, kind: "install", ok, message, value: null } as JobDoneEvent);

describe("one-button setup", () => {
  beforeEach(async () => {
    await stopSetup();
    clearSetup();
    vi.clearAllMocks();
    sessionStorage.clear();
    vi.mocked(api.downloadsList).mockResolvedValue([]);
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => { jobDone = cb; return () => {}; });
    vi.mocked(api.onDownloads).mockImplementation(async (cb) => { queue = cb; return () => {}; });
  });

  it("installs the engine, downloads the model, loads it and ends at its chat", async () => {
    const run = startSetup(everything);
    await vi.waitFor(() => expect(api.engineInstall).toHaveBeenCalledWith("llamacpp"));
    expect(getSetup().phase).toBe("engine");
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    installed();
    await vi.waitFor(() => expect(api.onDownloads).toHaveBeenCalled());
    expect(getSetup()).toMatchObject({ phase: "model", downloadId: "new" });
    queue([item({ state: "running" })]);
    expect(engineOpsApi.run).not.toHaveBeenCalled();
    queue([item({ state: "done" })]);
    await run;
    expect(engineOpsApi.run).toHaveBeenCalledWith({ path: `C:/ai/models/${first.model.file}`, file_name: first.model.file, name: null });
    expect(getSetup().phase).toBe("ready");
    expect(parseModelIntent(getSetup().chat)).toEqual({ engine_url: "http://127.0.0.1:1234", model: "qwen3.6-35b-a3b" });
  });

  it("stops with the reason when a part fails, and does not go on", async () => {
    const run = startSetup(everything);
    await vi.waitFor(() => expect(api.engineInstall).toHaveBeenCalled());
    await Promise.resolve();
    installed(false, "GitHub did not answer.");
    await run;
    expect(getSetup()).toMatchObject({ phase: "failed", error: "GitHub did not answer." });
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("says why the start guard refused, without starting anything", async () => {
    vi.mocked(engineOpsApi.runPlan).mockResolvedValueOnce({ ...f.runPlan, decision: { action: "refuse", reason: "Port 9931 is in use.", suggested_port: 9932, can_replace: false } });
    await startSetup({ install: null, download: null, file: { path: "C:/m.gguf", file_name: "m.gguf" } });
    expect(getSetup()).toMatchObject({ phase: "failed", error: "Port 9931 is in use." });
    expect(engineOpsApi.run).not.toHaveBeenCalled();
  });

  it("pauses the download on Stop, and goes on with the same one next time", async () => {
    const run = startSetup({ ...everything, install: null });
    await vi.waitFor(() => expect(api.onDownloads).toHaveBeenCalled());
    await stopSetup();
    await run;
    expect(api.downloadPause).toHaveBeenCalledWith("new");
    expect(getSetup().phase).toBe("idle");
    expect(engineOpsApi.run).not.toHaveBeenCalled();

    vi.mocked(api.downloadsList).mockResolvedValue([item({ state: "paused" })]);
    vi.mocked(api.downloadEnqueue).mockClear();
    const again = startSetup({ ...everything, install: null });
    await vi.waitFor(() => expect(api.downloadResume).toHaveBeenCalledWith("new"));
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(api.onDownloads).toHaveBeenCalledTimes(2));
    queue([item({ state: "done" })]);
    await again;
    expect(getSetup().phase).toBe("ready");
  });

  it("cancels the install on Stop, also when its job had no id yet", async () => {
    let gotJob: (n: number) => void = () => {};
    vi.mocked(api.engineInstall).mockImplementationOnce(() => new Promise((ok) => { gotJob = ok; }));
    const run = startSetup(everything);
    await vi.waitFor(() => expect(api.engineInstall).toHaveBeenCalled());
    await stopSetup();
    gotJob(9);
    await run;
    await vi.waitFor(() => expect(api.jobCancel).toHaveBeenCalledWith(9));
    expect(getSetup().phase).toBe("idle");
  });

  it("shows how much of the engine is downloaded", async () => {
    let progress: (e: { job: number; kind: "install"; data: unknown }) => void = () => {};
    vi.mocked(api.onJobProgress).mockImplementationOnce(async (cb) => { progress = cb as typeof progress; return () => {}; });
    const run = startSetup(everything);
    await vi.waitFor(() => expect(kept()?.job).toEqual(expect.any(Number)));
    progress({ job: 99, kind: "install", data: "Downloading other.zip: 90% of 10 MB" });
    expect(getSetup().engine).toBeNull();
    progress({ job: kept().job, kind: "install", data: "Downloading llama.zip: 40% of 212 MB" });
    expect(getSetup().engine).toEqual({ file: "llama.zip", percent: 40, mb: 212 });
    await stopSetup();
    await run;
    expect(getSetup().engine).toBeNull();
    expect(engineDownload("Downloading llama.zip (212 MB)")).toEqual({ file: "llama.zip", percent: 0, mb: 212 });
    expect(engineDownload("Checking the files")).toBeNull();
  });

  describe("after the window reloads", () => {
    const before = (over: object) => sessionStorage.setItem("anvil.setup", JSON.stringify({ plan: everything, phase: "engine", job: 7, started: null, ...over }));

    it("does nothing when no setup was under way", async () => {
      await resumeSetup();
      expect(getSetup().phase).toBe("idle");
      expect(api.engineInstall).not.toHaveBeenCalled();
    });

    it("keeps what is under way, and forgets it on Stop", async () => {
      const run = startSetup({ ...everything, install: null });
      await vi.waitFor(() => expect(api.onDownloads).toHaveBeenCalled());
      expect(kept()).toMatchObject({ phase: "model", plan: { install: null } });
      await stopSetup();
      await run;
      expect(kept()).toBeNull();
    });

    it("waits for the same installation, then goes on", async () => {
      before({});
      const run = resumeSetup();
      await vi.waitFor(() => expect(api.jobRunning).toHaveBeenCalledWith(7));
      expect(getSetup().phase).toBe("engine");
      installed();
      await vi.waitFor(() => expect(api.onDownloads).toHaveBeenCalled());
      expect(api.engineInstall).not.toHaveBeenCalled();
      queue([item({ state: "done" })]);
      await run;
      expect(getSetup().phase).toBe("ready");
      expect(kept()).toBeNull();
    });

    it("goes on when the installation ended meanwhile, and says so when it failed", async () => {
      vi.mocked(api.jobRunning).mockResolvedValue(false);
      vi.mocked(api.enginesInstalled).mockResolvedValueOnce([{ installation: { kind: "llamacpp", installed: true } }] as Awaited<ReturnType<typeof api.enginesInstalled>>);
      before({});
      const run = resumeSetup();
      await vi.waitFor(() => expect(getSetup().phase).toBe("model"));
      await stopSetup();
      await run;
      vi.mocked(api.enginesInstalled).mockResolvedValueOnce([]);
      before({});
      await resumeSetup();
      expect(getSetup()).toMatchObject({ phase: "failed", error: "The installation of llama.cpp did not finish. Try again." });
      vi.mocked(api.jobRunning).mockResolvedValue(true);
    });

    it("does not download the model again when it arrived meanwhile", async () => {
      vi.mocked(api.downloadsList).mockResolvedValue([item({ state: "done" })]);
      before({ phase: "model" });
      await resumeSetup();
      expect(api.downloadEnqueue).not.toHaveBeenCalled();
      expect(engineOpsApi.run).toHaveBeenCalledTimes(1);
      expect(getSetup().phase).toBe("ready");
    });
  });
});

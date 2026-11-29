// A full mock of `api` for page tests: every command resolves with fixture data.
// Usage in a test file:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi() }));
import { vi } from "vitest";
import * as f from "./fixtures";

export function mockApi() {
  return {
    appInfo: vi.fn().mockResolvedValue({ version: "0.1.0", home: "C:/Users/me/Anvil", os: "windows" }),
    hardware: vi.fn().mockResolvedValue(f.hardware),
    enginesDetect: vi.fn().mockResolvedValue(f.engines),
    enginesInstalled: vi.fn().mockResolvedValue(f.installed),
    engineInstall: vi.fn().mockResolvedValue(7),
    engineStart: vi.fn().mockResolvedValue({ profile: "qwen36-lmstudio", engine: "lmstudio", base_url: "http://127.0.0.1:1235", pid: null, command: ["lms", "load"] }),
    engineStop: vi.fn().mockResolvedValue(true),
    engineLaunch: vi.fn().mockResolvedValue({ profile: "strata-quick", engine: "strata", base_url: "http://127.0.0.1:8080", pid: 4242, command: ["strata", "serve"] }),
    engineLogs: vi.fn().mockResolvedValue(["$ strata serve --profile C:/S/install/strata-qwen36.json", "server ready on 127.0.0.1:8080"]),
    strataModels: vi.fn().mockResolvedValue(f.strataModels),
    engineCatalog: vi.fn().mockResolvedValue(f.catalog),
    suggestedModels: vi.fn().mockResolvedValue(f.suggested),
    enginesStarted: vi.fn().mockResolvedValue([]),
    libraryScan: vi.fn().mockResolvedValue(f.library),
    ggufInfo: vi.fn().mockResolvedValue({
      version: 3, tensor_count: 579, architecture: "qwen3moe", name: "Qwen3.6 35B A3B", file_type: 15,
      block_count: 48, context_length: 262144, embedding_length: 2048, head_count: 32, head_count_kv: 4,
      key_length: 128, value_length: 128, expert_count: 128, metadata: {},
    }),
    fitEstimate: vi.fn().mockResolvedValue({ kv_cache_bytes: 3_221_225_472, total_bytes: 26_000_000_000, verdict: "fits_vram", gpu_fraction: 1 }),
    modelExpose: vi.fn().mockResolvedValue("hardlink"),
    hfSearch: vi.fn().mockResolvedValue(f.hfModels),
    hfFiles: vi.fn().mockResolvedValue(f.hfFiles),
    hfDownload: vi.fn().mockResolvedValue(9),
    jobCancel: vi.fn().mockResolvedValue(true),
    profilesList: vi.fn().mockResolvedValue(f.profiles),
    profileSave: vi.fn().mockResolvedValue(undefined),
    profileDelete: vi.fn().mockResolvedValue(undefined),
    profileValidate: vi.fn().mockResolvedValue([]),
    suites: vi.fn().mockResolvedValue(f.suites),
    benchRun: vi.fn().mockResolvedValue(11),
    resultsList: vi.fn().mockResolvedValue(f.results),
    resultDelete: vi.fn().mockResolvedValue(undefined),
    resultMarkdown: vi.fn().mockResolvedValue("# Anvil benchmark: qwen3.6-35b-a3b\n\n| chat | 1 |"),
    settingsGet: vi.fn().mockResolvedValue(f.settings),
    settingsSave: vi.fn().mockResolvedValue(undefined),
    shareInfo: vi.fn().mockResolvedValue({ available: true, enabled: true, community_url: "https://anvil-results.convex.site" }),
    resultShare: vi.fn().mockResolvedValue({ status: "stored", id: "k9" }),
    communityResults: vi.fn().mockResolvedValue(f.community),
    engineCheckUpdate: vi.fn().mockResolvedValue([]),
    engineHealth: vi.fn().mockResolvedValue([]),
    onJobProgress: vi.fn().mockResolvedValue(() => {}),
    onJobDone: vi.fn().mockResolvedValue(() => {}),
    onEngineLog: vi.fn().mockResolvedValue(() => {}),
    chatSend: vi.fn().mockResolvedValue(21),
    onChatDelta: vi.fn().mockResolvedValue(() => {}),
  };
}

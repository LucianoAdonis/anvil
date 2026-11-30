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
    libraryDuplicates: vi.fn().mockResolvedValue([
      { file_name: "Qwen3.6-UD-Q4_K_XL.gguf", size: 22_100_000_000, paths: ["C:/Users/me/.lmstudio/models/u/Q/Qwen3.6-UD-Q4_K_XL.gguf", "C:/ai/models/u/Q/Qwen3.6-UD-Q4_K_XL.gguf"], wasted_bytes: 22_100_000_000 },
      { file_name: "small.gguf", size: 2_000_000_000, paths: ["C:/a/small.gguf", "C:/b/small.gguf", "D:/c/small.gguf"], wasted_bytes: 4_000_000_000 },
    ]),
    libraryDedupe: vi.fn().mockResolvedValue("hardlink"),
    libraryLinkAll: vi.fn().mockResolvedValue([
      { source: "C:/Users/me/Anvil/models/u/Q/a.gguf", target: "C:/Users/me/.lmstudio/models/u/Q/a.gguf", mode: "hardlink", error: null },
      { source: "C:/Users/me/Anvil/models/u/Q/b.gguf", target: "C:/Users/me/.lmstudio/models/u/Q/b.gguf", mode: "existing", error: null },
      { source: "D:/x/c.gguf", target: "C:/Users/me/.lmstudio/models/anvil/library/c.gguf", mode: null, error: "could not link (different drive)" },
    ]),
    hfModelInfo: vi.fn().mockResolvedValue({ id: "unsloth/Qwen3.6-GGUF", license: "apache-2.0", downloads: 120345, likes: 321, pipeline_tag: "text-generation", base_model: "Qwen/Qwen3.6-35B-A3B", gated: false, last_modified: "2026-11-01T00:00:00Z", tags: ["gguf", "qwen"] }),
    onChatDelta: vi.fn().mockResolvedValue(() => {}),
  };
}

// The benchmark additions (`benchApi` in src/lib/api.ts). Usage:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() }));
export function mockBenchApi() {
  return {
    runTypes: vi.fn().mockResolvedValue(f.runTypes),
    runTyped: vi.fn().mockResolvedValue(12),
    capabilityProbe: vi.fn().mockResolvedValue(13),
    capabilitiesList: vi.fn().mockResolvedValue(f.capabilities),
    resultCompare: vi.fn().mockResolvedValue(f.comparisonRefused),
    resultImportLlmbench: vi.fn().mockResolvedValue(f.importedResult),
    resultExportLlmbench: vi.fn().mockResolvedValue('{"schema":"llmbench-result/2"}'),
  };
}

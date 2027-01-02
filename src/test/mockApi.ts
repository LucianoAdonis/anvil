// A full mock of `api` for page tests: every command resolves with fixture data.
// Usage in a test file:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi() }));
import { vi } from "vitest";
import * as f from "./fixtures";
import { previewCases, previewRecipe, previewReport } from "../lib/previewResponses";
import { previewWorkload } from "../lib/previewWorkload";
import { previewCheck } from "../lib/previewCheck";
import type { HardwareReview } from "../lib/api";
import { previewIntegrationTarget } from "../lib/previewIntegrations";

export function mockApi() {
  return {
    recoverStartupWindow: vi.fn().mockResolvedValue(undefined),
    appInfo: vi.fn().mockResolvedValue({ version: "0.1.0", home: "C:/Users/me/Anvil", os: "windows" }),
    feedRead: vi.fn().mockResolvedValue(f.feed),
    feedRefresh: vi.fn().mockResolvedValue(f.feed),
    openFeedLink: vi.fn().mockResolvedValue(undefined),
    exportSave: vi.fn().mockImplementation(async (name: string) => `C:/Users/me/Downloads/${name}`),
    workloadPlan: vi.fn().mockImplementation(async (req) => previewWorkload(req)),
    hardware: vi.fn().mockResolvedValue(f.hardware),
    hardwareAdvice: vi.fn().mockResolvedValue(f.hardwareAdvice),
    hardwareReading: vi.fn().mockImplementation(async (programs: boolean) => previewCheck({ action: "read", programs })),
    hardwareReview: vi.fn().mockImplementation(async (query: HardwareReview) => previewCheck({ action: "review", query })),
    enginesDetect: vi.fn().mockResolvedValue(f.engines),
    enginesInstalled: vi.fn().mockResolvedValue(f.installed),
    windowZoom: vi.fn().mockResolvedValue(undefined),
    engineInstall: vi.fn().mockResolvedValue(7),
    engineStart: vi.fn().mockResolvedValue({ profile: "qwen36-lmstudio", engine: "lmstudio", base_url: "http://127.0.0.1:1235", pid: null, command: ["lms", "load"] }),
    engineStopConfirmed: vi.fn().mockResolvedValue({ stopped: true, message: "Stopped a confirmed run." }),
    engineStop: vi.fn().mockResolvedValue({ stopped: true, message: "Stopped llama.cpp on :9931." }),
    engineLaunch: vi.fn().mockResolvedValue({ profile: "strata-quick", engine: "strata", base_url: "http://127.0.0.1:8080", pid: 4242, command: ["strata", "serve"] }),
    engineLogs: vi.fn().mockResolvedValue(["$ strata serve --profile C:/S/install/strata-qwen36.json", "server ready on 127.0.0.1:8080"]),
    strataModels: vi.fn().mockResolvedValue(f.strataModels),
    engineCatalog: vi.fn().mockResolvedValue(f.catalog),
    suggestedModels: vi.fn().mockResolvedValue(f.suggested),
    enginesStarted: vi.fn().mockResolvedValue([]),
    libraryScan: vi.fn().mockResolvedValue(f.library),
    modelMaintenance: vi.fn().mockImplementation(async (root: string | null) => f.maintenance(root)),
    ggufInfo: vi.fn().mockResolvedValue({
      version: 3, tensor_count: 579, architecture: "qwen3moe", name: "Qwen3.6 35B A3B", file_type: 15,
      block_count: 48, context_length: 262144, embedding_length: 2048, head_count: 32, head_count_kv: 4,
      key_length: 128, value_length: 128, expert_count: 128, metadata: {},
    }),
    fitEstimate: vi.fn().mockResolvedValue({ kv_cache_bytes: 3_221_225_472, total_bytes: 26_000_000_000, verdict: "fits_vram", gpu_fraction: 1 }),
    modelExpose: vi.fn().mockResolvedValue("hardlink"),
    hfSearch: vi.fn().mockResolvedValue(f.hfModels),
    hfFiles: vi.fn().mockResolvedValue(f.hfFiles),
    hfToken: vi.fn().mockResolvedValue(null),
    hfTokenSet: vi.fn().mockResolvedValue({ endpoint: "https://huggingface.co", backend: "keychain", hint: "...a1b2" }),
    hfTokenClear: vi.fn().mockResolvedValue(undefined),
    jobCancel: vi.fn().mockResolvedValue(true),
    jobRunning: vi.fn().mockResolvedValue(true),
    profilesList: vi.fn().mockResolvedValue(f.profiles),
    profileSave: vi.fn().mockResolvedValue(undefined),
    profileDelete: vi.fn().mockResolvedValue(undefined),
    profileValidate: vi.fn().mockResolvedValue([]),
    suites: vi.fn().mockResolvedValue(f.suites),
    benchRun: vi.fn().mockResolvedValue(11),
    benchActive: vi.fn().mockResolvedValue(null),
    changeCheck: vi.fn().mockRejectedValue("No local measurements."),
    trialStudy: vi.fn().mockRejectedValue("No complete local trials."),
    performanceTargets: vi.fn().mockRejectedValue("No full result available."),
    agentCapacity: vi.fn().mockRejectedValue("No complete agent trials in the preview."),
    resultsList: vi.fn().mockResolvedValue(f.results),
    resultsSummaries: vi.fn().mockResolvedValue(f.results),
    auditData: vi.fn().mockResolvedValue(Object.fromEntries(["home", "settings", "backup", "profiles", "results", "library", "chats"]
      .map(key => [key, { files: 0, readable: 0, bytes: 0, issues: {} }]))),
    diagnosticsInfo: vi.fn().mockResolvedValue({ logs_dir: "C:\\Users\\me\\Anvil\\logs", log_file: "C:\\Users\\me\\Anvil\\logs\\anvil.log", recent_crashes: [], problems: [] }),
    diagnosticsBundle: vi.fn().mockResolvedValue({ path: "C:\\Users\\me\\Anvil\\exports\\anvil-diagnostics-20261215-100000.md", text: "# Anvil diagnostics" }),
    logFrontend: vi.fn().mockResolvedValue(undefined),
    revealPath: vi.fn().mockResolvedValue(undefined),
    resultDelete: vi.fn().mockResolvedValue(undefined),
    resultMarkdown: vi.fn().mockResolvedValue("# Anvil benchmark: qwen3.6-35b-a3b\n\n| chat | 1 |"),
    settingsGet: vi.fn().mockResolvedValue(f.settings),
    settingsSave: vi.fn().mockResolvedValue(undefined),
    shareInfo: vi.fn().mockResolvedValue({ available: true, enabled: true, community_url: "https://anvil-results.convex.site" }),
    resultShare: vi.fn().mockResolvedValue({ status: "stored", id: "k9" }),
    resultSharePreview: vi.fn().mockImplementation(async (id: string) => ({ ...f.sharePreview, result_id: id })),
    cardLinks: vi.fn().mockResolvedValue([]),
    cardLinkMake: vi.fn().mockImplementation(async (card: string, title: string) => ({ id: "AbCdEfGh23", url: "https://anvil-results.convex.site/c/AbCdEfGh23", server: "https://anvil-results.convex.site", card, title, made_at: "2026-12-23T12:00:00Z" })),
    cardLinkDelete: vi.fn().mockResolvedValue(undefined),
    resultWithdraw: vi.fn().mockResolvedValue("withdrawn"),
    communityResults: vi.fn().mockResolvedValue(f.community),
    engineHealth: vi.fn().mockResolvedValue([]),
    onJobProgress: vi.fn().mockResolvedValue(() => {}),
    onJobDone: vi.fn().mockResolvedValue(() => {}),
    onEngineLog: vi.fn().mockResolvedValue(() => {}),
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
    checkForUpdates: vi.fn().mockResolvedValue(null),
    installUpdate: vi.fn().mockResolvedValue(undefined),
    jobsActive: vi.fn().mockResolvedValue(0),
    relaunch: vi.fn().mockResolvedValue(undefined),
    hubModels: vi.fn().mockResolvedValue(f.hubView),
    hubRefresh: vi.fn().mockResolvedValue({ version: "2026.12.01", updated: "2026-12-01", models: 36 }),
    integrationsList: vi.fn().mockResolvedValue(f.tools),
    integrationTarget: vi.fn(async (endpoint) => previewIntegrationTarget(endpoint)),
    integrationRender: vi.fn().mockResolvedValue(f.claudeCodeIntegration),
    integrationEnvironment: vi.fn().mockResolvedValue({
      entries: [
        { name: "ANTHROPIC_BASE_URL", state: "match" }, { name: "ANTHROPIC_MODEL", state: "different" },
        { name: "ANTHROPIC_AUTH_TOKEN", state: "present" }, { name: "CLAUDE_CODE_SUBAGENT_MODEL", state: "repeated" },
      ], ignored: 1,
    }),
    integrationReview: vi.fn(async (_tool, _endpoint, path: string, file: number) => [
      { path, action: "merge", previous_bytes: 210, proposed_bytes: 280, backup: path + ".anvil-backup", revision: "fixture-v1",
        changes: [{ field: "/env/ANTHROPIC_BASE_URL", state: "different" }], kept: 1, blocked: null },
      f.claudeCodeIntegration.files[file],
    ]),
    integrationWrite: vi.fn().mockResolvedValue({ path: "C:/work/.claude/settings.local.json", backup: "C:/work/.claude/settings.local.json.anvil-backup", unchanged: false, merged: true }),
    integrationStrata: vi.fn().mockResolvedValue(null),
    integrationTolerantTemplate: vi.fn().mockResolvedValue("{%- set sysns = namespace(text='') %}"),
    presetsList: vi.fn().mockResolvedValue(f.presetsView),
    presetApply: vi.fn().mockResolvedValue({ name: "lmstudio-agent", engine: "lmstudio", model: "qwen3.6-35b-a3b", context: 65536, parallel: 1, gpu_layers: "max", kv_cache: null, flash_attention: null, thinking: "off", port: null, temperature: null }),
    strataPresets: vi.fn().mockResolvedValue(f.strataPresetsList),
    llamacppBuilds: vi.fn().mockResolvedValue(f.llamacppBuilds),
    routerStatus: vi.fn().mockResolvedValue(f.routerStatus),
    routerStart: vi.fn().mockResolvedValue("http://127.0.0.1:9931"),
    routerStop: vi.fn().mockResolvedValue({ stopped: true, message: "Stopped llama.cpp on :9931. Every model in it was unloaded with it." }),
    routerLoad: vi.fn().mockResolvedValue("Loading \"gemma-fast\" into the llama.cpp router on :9931."),
    routerUnload: vi.fn().mockResolvedValue("Unloaded \"qwen-32k\" from the llama.cpp router; the router keeps running"),
    llamacppSetActive: vi.fn().mockImplementation(async (id: string) => ({ ...f.llamacppBuilds.find((b) => b.id === id)!, active: true })),
    llamacppRemoveBuild: vi.fn().mockResolvedValue(undefined),
    engineUpdates: vi.fn().mockResolvedValue(f.updates),
    engineRuns: vi.fn().mockResolvedValue(f.engineRuns),
    engineRestart: vi.fn().mockResolvedValue({ profile: "big-llama", engine: "llamacpp", base_url: "http://127.0.0.1:8082", pid: 5000, command: ["llama-server"] }),
    // What a start would do: by default a start on the engine's default port.
    enginePreflight: vi.fn().mockImplementation(async (req: { engine: string; port?: number | null; profile?: { name: string; port?: number | null } | null }) => {
      const def = f.defaultStartPort[req.engine] ?? 8080;
      const port = req.port ?? req.profile?.port ?? def;
      return { action: "start", port, note: null, examined_port: port, default_port: def, key: req.profile?.name ?? `${req.engine}-quick`, message: null };
    }),
    // The engine store asks for one snapshot first; rejecting like an older backend makes it use
    // the separate commands above, which tests mock one by one. Tests of the snapshot path give
    // it a value (src/lib/engineStatus.test.ts).
    enginesSnapshot: vi.fn().mockRejectedValue("command engines_snapshot not found"),
    downloadsList: vi.fn().mockResolvedValue(f.downloadItems),
    downloadEnqueue: vi.fn().mockImplementation(async (req: { repo: string; path: string; sha256: string | null; size: number | null }) => ({
      ...f.downloadItems[0], id: "new", repo: req.repo, path: req.path, sha256: req.sha256, total: req.size ?? 0, downloaded: 0, state: "queued",
    })),
    downloadPause: vi.fn().mockResolvedValue(undefined),
    downloadResume: vi.fn().mockResolvedValue(undefined),
    downloadCancel: vi.fn().mockResolvedValue(undefined),
    downloadRemove: vi.fn().mockResolvedValue(undefined),
    downloadsClearFinished: vi.fn().mockResolvedValue(undefined),
    onDownloads: vi.fn().mockResolvedValue(() => {}),
    libraryAdoptPlan: vi.fn().mockResolvedValue(f.adoptPlan),
    libraryAdopt: vi.fn().mockImplementation(async (path: string, mode: string) => ({ source: path, target: "C:/Users/me/Anvil/models/unsloth/Q/Qwen3.6-Q4.gguf", mode, verified: true })),
    libraryMovePlan: vi.fn().mockImplementation(async (path: string, dest: string) => ({
      items: [{ from: path, to: `${dest}/${path.split("/").pop()}`, size: 22_000_000_000, action: "move" }],
      total_bytes: 22_000_000_000,
      freed_bytes: 22_000_000_000,
      dest_root: dest,
      same_drive: false,
      adds_folder: true,
      linked_elsewhere: [],
      leaves_engine_folder: null,
    })),
    libraryMove: vi.fn().mockResolvedValue(7),
    libraryRemovePlan: vi.fn().mockImplementation(async (path: string) => ({
      items: [{ path, size: 20_000_000_000, link: false, projector: false }, { path: path.replace("Anvil", ".lmstudio"), size: 20_000_000_000, link: true, projector: false }],
      freed_bytes: 20_000_000_000,
      kept_projectors: [],
      engines: ["LM Studio"],
      unseen_links: false,
      profiles: ["qwen-fast"],
    })),
    libraryRemove: vi.fn().mockImplementation(async (path: string) => ({ removed: [path], failed: [], freed_bytes: 20_000_000_000 })),
    llamacppMoveBuild: vi.fn().mockResolvedValue(8),
    libraryHash: vi.fn().mockResolvedValue("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
    specializedModels: vi.fn().mockResolvedValue(f.specializedView),
    specializedRefresh: vi.fn().mockResolvedValue({ version: "2026.12.01", updated: "2026-12-01", models: 41 }),
  };
}

// The benchmark additions (`benchApi` in src/lib/api.ts). Usage:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() }));
export function mockBenchApi() {
  return {
    checkStudy: vi.fn().mockRejectedValue(new Error("Saved checks unavailable.")),
    verificationReview: vi.fn().mockRejectedValue(new Error("No verification report.")),
    repeatPreview: vi.fn().mockResolvedValue(f.repeatPreview),
    repeatStart: vi.fn().mockResolvedValue(17),
    runTypes: vi.fn().mockResolvedValue(f.runTypes),
    runTyped: vi.fn().mockResolvedValue(12),
    capabilityProbe: vi.fn().mockResolvedValue(13),
    capabilitiesList: vi.fn().mockResolvedValue(f.capabilities),
    resultCompare: vi.fn().mockResolvedValue(f.comparisonRefused),
    resultImportLlmbench: vi.fn().mockResolvedValue(f.importedResult),
    resultExportLlmbench: vi.fn().mockResolvedValue('{"schema":"llmbench-result/2"}'),
  };
}

// The Builds page additions (`buildsApi` in src/lib/api.ts). Usage:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi(), buildsApi: mockBuildsApi() }));
export function mockBuildsApi() {
  return {
    buildBudget: vi.fn().mockRejectedValue("No catalog in this preview."),
    buildView: vi.fn().mockResolvedValue(f.buildView),
  };
}

// Storage insights (`storageApi` in src/lib/api.ts). Usage:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi(), storageApi: mockStorageApi() }));
export function mockStorageApi() {
  return {
    overview: vi.fn().mockResolvedValue(f.storageView),
    speedTest: vi.fn().mockResolvedValue(f.storageView),
    hint: vi.fn().mockResolvedValue(null),
  };
}


// Newcomer and power-user layer (`uxApi` in src/lib/api.ts). Usage:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi(), uxApi: mockUxApi() }));
export function mockUxApi() {
  return {
    commandPreview: vi.fn().mockResolvedValue(f.argsPreview),
    profilesFromText: vi.fn().mockResolvedValue({ config: false, found: [f.commandImport], notes: [] }),
    exportBundle: vi.fn().mockResolvedValue({ path: "C:/Users/me/Anvil/exports/anvil-export-20261130-100000.json", text: '{"schema":"anvil-bundle/1"}', profiles: 1 }),
    previewImport: vi.fn().mockResolvedValue(f.importPlan),
    importBundle: vi.fn().mockResolvedValue({ added: ["coder-llamacpp"], replaced: [], skipped: ["qwen36-lmstudio", "broken"], settings_applied: false }),
    footprint: vi.fn().mockResolvedValue(f.footprint),
  };
}

// Engines installed from a release file (`engineMoreApi` in src/lib/api.ts).
export function mockEngineMoreApi() {
  return {
    installRelease: vi.fn().mockResolvedValue(8),
    versions: vi.fn().mockImplementation(async (kind: string) => (kind === "strata" ? { kind, can_download: false, can_add_folder: true, versions: f.strataVersions } : { ...f.engineVersions, kind })),
    releases: vi.fn().mockResolvedValue(f.engineReleases),
    versionsDownload: vi.fn().mockResolvedValue(21),
    versionUse: vi.fn().mockResolvedValue(undefined),
    versionsRemove: vi.fn().mockResolvedValue(undefined),
    versionsAddFolder: vi.fn().mockResolvedValue(2),
  };
}
// Optimize page (`optimizeApi` in src/lib/api.ts). Usage:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi(), benchApi: mockBenchApi(), storageApi: mockStorageApi(), optimizeApi: mockOptimizeApi() }));
export function mockTuneApi() {
  return {
    run: vi.fn().mockResolvedValue(31),
    list: vi.fn().mockResolvedValue([]),
  };
}

export function mockOptimizeApi() {
  return {
    setup: vi.fn().mockResolvedValue(f.recommendation),
    evaluate: vi.fn().mockImplementation(async (req) => previewReport(req)),
    parseRecipe: vi.fn().mockImplementation(async (text) => previewRecipe(text)),
    parseCases: vi.fn().mockImplementation(async (text) => previewCases(text)),
    promptsGet: vi.fn().mockResolvedValue(f.promptLibrary),
    promptOptionAdd: vi.fn().mockImplementation(async (category: string, value: string) => ({
      ...f.promptLibrary,
      options: { ...f.promptLibrary.options, [category]: [...(f.promptLibrary.options[category] ?? []), value] },
    })),
    promptOptionRemove: vi.fn().mockResolvedValue(f.promptLibrary),
    promptSave: vi.fn().mockImplementation(async (name: string, template: string, markdown: string) => ({ id: "p2", name, template, created_at: "2026-11-30T10:00:00Z", markdown })),
    promptDelete: vi.fn().mockResolvedValue({ ...f.promptLibrary, saved: [] }),
  };
}

// Engine presence, API keys and model operations (`engineOpsApi` in src/lib/api.ts).
export function mockEngineOpsApi() {
  return {
    presence: vi.fn().mockResolvedValue(f.presence),
    keys: vi.fn().mockResolvedValue(f.endpointKeys),
    keySet: vi.fn().mockImplementation(async (endpoint: string) => ({ endpoint, backend: "keychain", hint: "...cdef" })),
    keyClear: vi.fn().mockResolvedValue(undefined),
    support: vi.fn().mockResolvedValue([
      { kind: "lmstudio", can_pull: true, can_load: true, pull_hint: "A model key or Hugging Face repo, for example qwen/qwen3-4b" },
      { kind: "ollama", can_pull: true, can_load: true, pull_hint: "A tag from ollama.com/library, for example qwen3:4b" },
      { kind: "llamacpp", can_pull: false, can_load: true, pull_hint: "Download GGUF files on the Discover page; they appear here" },
    ]),
    localModels: vi.fn().mockImplementation(async (kind: string) => (kind === "ollama" ? f.ollamaLocalModels : kind === "mlxlm" ? f.mlxLocalModels : f.lmsLocalModels)),
    pullCommand: vi.fn().mockImplementation(async (kind: string, model: string) => (kind === "ollama" ? `POST http://127.0.0.1:11434/api/pull {"model":"${model}"}` : `lms get ${model} -y`)),
    pull: vi.fn().mockResolvedValue(31),
    load: vi.fn().mockImplementation(async (kind: string, model: string) => ({ engine: kind, model, base_url: "http://127.0.0.1:1234", message: `${model} is loaded`, command: `lms load ${model} -y` })),
    unload: vi.fn().mockImplementation(async (kind: string, model: string) => ({ engine: kind, model, base_url: null, message: `${model} is unloaded`, command: `lms unload ${model}` })),
    runPlan: vi.fn().mockResolvedValue(f.runPlan),
    run: vi.fn().mockResolvedValue({ engine: "lmstudio", model: "qwen3.6-35b-a3b", base_url: "http://127.0.0.1:1234", message: "qwen3.6-35b-a3b is loaded in LM Studio", command: "lms load qwen3.6-35b-a3b -y" }),
  };
}

// MLX downloads and suggestions (`mlxApi` in src/lib/api.ts).
export function mockMlxApi() {
  return {
    suggestions: vi.fn().mockResolvedValue(f.mlxSuggestions),
    downloadPlan: vi.fn().mockImplementation(async (repo: string) => ({ ...f.mlxDownloadPlan, repo, dest: `/Users/me/Anvil/models/mlx/${repo}` })),
    download: vi.fn().mockImplementation(async (repo: string) => ({ ...f.mlxDownloadPlan, repo, dest: `/Users/me/Anvil/models/mlx/${repo}`, queued: ["a1", "a2", "a3"] })),
  };
}

// The Chat page additions (`chatApi` in src/lib/api.ts). Usage:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi(), chatApi: mockChatApi() }));
export function mockChatApi() {
  return {
    list: vi.fn().mockResolvedValue(f.chatSummaries),
    get: vi.fn().mockImplementation(async (id: string) => structuredClone(f.savedChats.find((c) => c.id === id)!)),
    save: vi.fn().mockImplementation(async (chat: import("../lib/api").SavedChat) => ({ ...chat, created_at: chat.created_at || "2026-11-30T12:00:00.000Z", updated_at: "2026-11-30T12:00:00.000Z" })),
    remove: vi.fn().mockResolvedValue(true),
    library: vi.fn().mockResolvedValue(f.chatLibrary),
    folderSave: vi.fn().mockImplementation(async (folder: import("../lib/api").ChatFolder) => ({ ...f.chatLibrary, folders: [...f.chatLibrary.folders, { ...folder, id: folder.id || "f-new" }] })),
    folderDelete: vi.fn().mockResolvedValue({ ...f.chatLibrary, folders: f.chatLibrary.folders.slice(1) }),
    memorySave: vi.fn().mockImplementation(async (m: import("../lib/api").ChatMemory) => ({ ...f.chatLibrary, memories: [...f.chatLibrary.memories, { ...m, id: m.id || "m-new" }] })),
    memoryDelete: vi.fn().mockResolvedValue({ ...f.chatLibrary, memories: f.chatLibrary.memories.slice(1) }),
    avatarsSave: vi.fn().mockImplementation(async (avatars: import("../lib/api").ChatAvatars) => ({ ...f.chatLibrary, avatars })),
    suggestTitle: vi.fn().mockResolvedValue("KV cache quantization"),
    exportChats: vi.fn().mockResolvedValue({ path: "C:/Users/me/Anvil/exports/anvil-chats-20261130-120000.md", text: "# KV cache", chats: 3 }),
    importChats: vi.fn().mockResolvedValue({ chats: 2, folders: 1, memories: 0, renamed: 1 }),
    modelCaps: vi.fn().mockResolvedValue({ vision: false, context_length: 131072, source: "engine" }),
    visionFile: vi.fn().mockResolvedValue(null),
    modelReload: vi.fn().mockResolvedValue({ profile: "llamacpp-quick", engine: "llamacpp", base_url: "http://127.0.0.1:8080", pid: null, command: [], reused: true }),
    stream: vi.fn().mockResolvedValue(31),
    presets: vi.fn().mockResolvedValue(structuredClone(f.chatPresetView)),
    presetSave: vi.fn().mockImplementation(async (p: import("../lib/api").ChatPreset) => ({ ...f.chatPresetView, presets: [...f.chatPresetView.presets, { ...p, id: p.id || "p-new", builtin: false }] })),
    presetDelete: vi.fn().mockImplementation(async (id: string) => ({ ...f.chatPresetView, presets: f.chatPresetView.presets.filter((p) => p.id !== id), hidden: f.chatPresetView.presets.filter((p) => p.id === id && p.builtin) })),
    presetsRestore: vi.fn().mockResolvedValue(structuredClone(f.chatPresetView)),
    defaultsSave: vi.fn().mockImplementation(async (defaults: import("../lib/api").ChatDefaults) => ({ ...f.chatPresetView, defaults })),
    suggest: vi.fn().mockResolvedValue(41),
    openLink: vi.fn().mockResolvedValue(undefined),
    revealFile: vi.fn().mockResolvedValue(undefined),
  };
}

// Built-in default profiles and what a profile changes (`defaultsApi` in src/lib/api.ts). Usage:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi(), defaultsApi: mockDefaultsApi() }));
export function mockDefaultsApi() {
  return {
    list: vi.fn().mockResolvedValue(f.defaultsView),
    hide: vi.fn().mockResolvedValue(undefined),
    restore: vi.fn().mockResolvedValue({ unhidden: ["ollama-low-memory"], reset: [] }),
    apply: vi.fn().mockImplementation(async (id: string, model: string, name: string | null) => {
      const d = f.defaultsView.defaults.find((x) => x.id === id)!;
      return { ...d.profile, name: name ?? id, model };
    }),
    effect: vi.fn().mockResolvedValue(f.profileEffect),
  };
}

// Tools page and tool calls (`toolsApi` in src/lib/api.ts). Usage:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi(), toolsApi: mockToolsApi() }));
export function mockToolsApi() {
  return {
    view: vi.fn().mockResolvedValue(f.toolsView),
    settingReview: vi.fn().mockImplementation(async (setting: import("../lib/api").ToolServerSetting) => ({
      id: setting.id, line: "fixture-command " + setting.id, network: f.toolsView.network[setting.id] ?? "local",
      problems: [], warnings: [], env: Object.keys(setting.env),
    })),
    restrict: vi.fn().mockResolvedValue(f.toolsView),
    settingSave: vi.fn().mockImplementation(async (setting: import("../lib/api").ToolServerSetting) => ({
      ...f.toolsView,
      config: { ...f.toolsView.config, servers: [...f.toolsView.config.servers.filter((s) => s.id !== setting.id), setting] },
    })),
    settingRemove: vi.fn().mockResolvedValue(f.toolsView),
    prereqs: vi.fn().mockResolvedValue(f.toolPrereqs),
    installPlan: vi.fn().mockImplementation(async (id: string) => ({ id, command: ["uv", "tool", "install", "mcp-server-time"], line: "uv tool install mcp-server-time", missing: [], note: "Installs the package as a uv tool in your user folder (no administrator rights)." })),
    install: vi.fn().mockResolvedValue({ ok: true, line: "uv tool install mcp-server-time", output: ["Installed 1 executable: mcp-server-time"] }),
    launchPreview: vi.fn().mockImplementation(async (id: string) => ({ id, line: "uvx mcp-server-time", env: [], revision: f.toolsView.revision, network: "local", exceptions: [] })),
    test: vi.fn().mockResolvedValue(f.toolTestReport),
    clients: vi.fn().mockResolvedValue([
      { id: "lm-studio", name: "LM Studio", docs: [] },
      { id: "claude-code", name: "Claude Code", docs: [] },
      { id: "opencode", name: "OpenCode", docs: [] },
      { id: "continue", name: "Continue", docs: [] },
      { id: "cline", name: "Cline", docs: [] },
      { id: "zed", name: "Zed", docs: [] },
    ]),
    clientRender: vi.fn(async client => ({ ...f.lmStudioMcp, client })),
    clientReview: vi.fn(async (_client, _include, path: string, file: number) => [
      { path, action: "create", previous_bytes: null, proposed_bytes: 280, backup: null, revision: "fixture-mcp",
        changes: [], kept: 0, blocked: null }, f.lmStudioMcp.files[file],
    ]),
    clientWrite: vi.fn().mockResolvedValue({ path: "C:/Users/me/.lmstudio/mcp.json", backup: "C:/Users/me/.lmstudio/mcp.json.anvil-backup", unchanged: false, merged: true }),
    skills: vi.fn().mockResolvedValue(f.skillsView),
    skillSave: vi.fn().mockImplementation(async (s: import("../lib/api").Skill) => ({ ...s, id: s.id || "my-skill" })),
    skillDelete: vi.fn().mockResolvedValue(undefined),
    modelSupport: vi.fn().mockResolvedValue({ supported: true, note: "The engine reports that this model calls tools." }),
    agentRun: vi.fn().mockResolvedValue(1_000_000),
    agentApprove: vi.fn().mockResolvedValue(true),
    agentCancel: vi.fn().mockResolvedValue(true),
    onEvent: vi.fn().mockResolvedValue(() => {}),
    onDone: vi.fn().mockResolvedValue(() => {}),
  };
}

// macOS GPU limit, dismissed tips and load previews (`appuxApi` in src/lib/api.ts).
export function mockAppuxApi() {
  let dismissed: import("../lib/api").DismissedTip[] = [];
  return {
    gpuLimit: vi.fn().mockResolvedValue(null),
    tipsDismissed: vi.fn().mockImplementation(async () => dismissed),
    tipDismiss: vi.fn().mockImplementation(async (id: string, title: string) => (dismissed = [...dismissed.filter((t) => t.id !== id), { id, title }])),
    tipsRestore: vi.fn().mockImplementation(async (id: string | null) => (dismissed = id == null ? [] : dismissed.filter((t) => t.id !== id))),
    loadPreview: vi.fn().mockImplementation(async (kind: string, model: string, context: number | null, opts: { port?: number | null } = {}) =>
      kind === "lmstudio" ? ["lms server start", `lms load ${model} -y${context ? ` -c ${context}` : ""}`] : [`llama-server -m "${model}" -c ${context ?? 8192} -np 1 -ngl all --host 127.0.0.1 --port ${opts.port ?? 9931} --jinja --reasoning-budget 0`]),
  };
}

// What a running engine applied (`effectiveApi` in src/lib/api.ts). Usage:
//   vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: mockApi(), effectiveApi: mockEffectiveApi() }));
export function mockEffectiveApi() {
  return {
    read: vi.fn().mockImplementation(async (req: import("../lib/api").EffectiveRequest) => (req.key ? f.appliedLlama : f.appliedExternal)),
    lmstudioLoaded: vi.fn().mockResolvedValue(f.lmstudioLoaded),
    reload: vi.fn().mockResolvedValue(f.lmstudioReloaded),
  };
}

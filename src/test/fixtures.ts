// Sample data for page tests, shaped like the real command results on the reference PC.
import type {
  CatalogEntry,
  StrataModel,
  SuggestedEntry,
  BenchResult,
  CommunityResult,
  EngineInstall,
  EngineStatus,
  HardwareInfo,
  HfFile,
  HfModel,
  LibraryFile,
  Profile,
  Settings,
  Suite,
} from "../lib/api";

export const engines: EngineStatus[] = [
  {
    kind: "lmstudio",
    base_url: "http://127.0.0.1:1235",
    running: true,
    version: null,
    models: [
      { id: "qwen3.6-35b-a3b", loaded: true, context_length: 131072, quantization: "Q4_K_M", embedding: false },
      { id: "inkling-2-mini", loaded: false, context_length: 1048576, quantization: null, embedding: false },
      { id: "text-embedding-nomic", loaded: false, context_length: 2048, quantization: "Q4_K_M", embedding: true },
    ],
    note: null,
  },
  {
    kind: "llamacpp",
    base_url: "http://127.0.0.1:8080",
    running: true,
    version: "b11541",
    models: [{ id: "local-coder", loaded: true, context_length: 65536, quantization: null, embedding: false }],
    note: "llama-swap router",
  },
];

export const installed: EngineInstall[] = [
  {
    installation: { kind: "lmstudio", installed: true, path: "C:/Users/me/.lmstudio/bin/lms.exe" },
    plan: { kind: "lmstudio", summary: "Install LM Studio", official_url: "https://lmstudio.ai/download", command: ["winget", "install", "--id", "ElementLabs.LMStudio", "-e"], managed: false },
  },
  {
    installation: { kind: "llamacpp", installed: false, path: null },
    plan: { kind: "llamacpp", summary: "Download the official llama.cpp release build", official_url: "https://github.com/ggml-org/llama.cpp/releases/latest", command: null, managed: true },
  },
  {
    installation: { kind: "ollama", installed: false, path: null },
    plan: { kind: "ollama", summary: "Install Ollama with its official installer.", official_url: "https://ollama.com/download", command: ["winget", "install", "--id", "Ollama.Ollama", "-e"], managed: false },
  },
  {
    installation: { kind: "strata", installed: true, path: "C:/Users/me/AppData/Local/Strata/terminal/current/bin/strata.exe" },
    plan: { kind: "strata", summary: "Install Strata from its official release page", official_url: "https://github.com/Niko1221/Strata/releases/latest", command: null, managed: false },
  },
];

export const hardware: HardwareInfo = {
  os: "Windows",
  os_version: "11 (26300)",
  cpu_brand: "AMD Ryzen 9 9950X3D 16-Core Processor",
  cpu_cores: 16,
  cpu_threads: 32,
  ram_total_bytes: 137_000_000_000,
  ram_available_bytes: 108_000_000_000,
  gpus: [
    { name: "NVIDIA GeForce RTX 5090", vendor: "nvidia", vram_total_mb: 32607, vram_used_mb: 2010, driver: "621.01", utilization_pct: 5, temperature_c: 47 },
  ],
  disks: [
    { name: "Kingston", mount: "C:\\", kind: "SSD", total_bytes: 4_000_000_000_000, available_bytes: 1_200_000_000_000 },
  ],
};

export const library: LibraryFile[] = [
  { path: "C:/Users/me/Anvil/models/unsloth/Qwen3.6-GGUF/Qwen3.6-UD-Q4_K_XL.gguf", root: "C:/Users/me/Anvil/models", repo: "unsloth/Qwen3.6-GGUF", file_name: "Qwen3.6-UD-Q4_K_XL.gguf", size: 22_100_000_000, mmproj: false, extra_shard: false },
  { path: "C:/Users/me/Anvil/models/unsloth/Qwen3.6-GGUF/mmproj-F16.gguf", root: "C:/Users/me/Anvil/models", repo: "unsloth/Qwen3.6-GGUF", file_name: "mmproj-F16.gguf", size: 900_000_000, mmproj: true, extra_shard: false },
  { path: "C:/ai/models/x/y/Big-Q8_0-00002-of-00002.gguf", root: "C:/ai/models", repo: "x/y", file_name: "Big-Q8_0-00002-of-00002.gguf", size: 40_000_000_000, mmproj: false, extra_shard: true },
];

export const hfModels: HfModel[] = [
  { id: "unsloth/Qwen3.6-35B-A3B-GGUF", downloads: 120345, likes: 321, last_modified: "2026-11-01T10:00:00Z" },
];

export const hfFiles: HfFile[] = [
  { path: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", size: 22_100_000_000, sha256: "abc", quant: "UD-Q4_K_XL" },
  { path: "Qwen3.6-35B-A3B-Q8_0.gguf", size: 37_000_000_000, sha256: "def", quant: "Q8_0" },
];

export const profiles: Profile[] = [
  { name: "qwen36-lmstudio", engine: "lmstudio", model: "qwen3.6-35b-a3b", context: 32768, parallel: 4, gpu_layers: "max", kv_cache: "q8_0", flash_attention: true, thinking: "off", port: 1235, temperature: 0 },
];

export const suites: Suite[] = [
  {
    id: "quick",
    name: "Quick",
    description: "About a minute",
    scenarios: [
      { id: "chat", description: "Short prompt, 256 tokens out", prompt_tokens: 64, max_tokens: 256, concurrency: 1, repeats: 3 },
      { id: "parallel-2", description: "Two at once", prompt_tokens: 64, max_tokens: 256, concurrency: 2, repeats: 2 },
    ],
  },
  { id: "standard", name: "Standard", description: "A few minutes", scenarios: [] },
];

const stats = (median: number) => ({ n: 3, mean: median, median, min: median, max: median, stdev: 0, cv: 0.02 });

export const results: BenchResult[] = [
  {
    schema: "anvil-result/1",
    id: "20261128-120000-qwen3.6-35b-a3b",
    created_at: "2026-11-28T12:00:00Z",
    anvil_version: "0.1.0",
    engine: "lmstudio",
    engine_version: null,
    endpoint: "loopback:1235",
    model: "qwen3.6-35b-a3b",
    suite: "quick",
    thinking: "off",
    profile: null,
    hardware: { os: "Windows", cpu: "AMD Ryzen 9 9950X3D", ram_gb: 128, gpus: ["NVIDIA GeForce RTX 5090"], vram_gb: 32 },
    scenarios: [
      { id: "chat", description: "Short prompt", concurrency: 1, prompt_tokens_target: 64, max_tokens: 256, requests: [], ttft_s: stats(0.08), prefill_tps: stats(900), decode_tps: stats(212.4), aggregate_tps: 205, errors: [] },
    ],
    validity: "valid",
    validity_notes: [],
  },
  {
    schema: "anvil-result/1",
    id: "20261127-090000-local-coder",
    created_at: "2026-11-27T09:00:00Z",
    anvil_version: "0.1.0",
    engine: "llamacpp",
    engine_version: "b11541",
    endpoint: "loopback:8080",
    model: "local-coder",
    suite: "quick",
    thinking: "default",
    profile: null,
    hardware: null,
    scenarios: [
      { id: "chat", description: "Short prompt", concurrency: 1, prompt_tokens_target: 64, max_tokens: 256, requests: [], ttft_s: stats(0.2), prefill_tps: stats(300), decode_tps: stats(61.0), aggregate_tps: 60, errors: ["timeout"] },
    ],
    validity: "noisy",
    validity_notes: ["chat: 1 of 4 requests failed"],
  },
];

export const settings: Settings = {
  model_dirs: ["D:/models"],
  extra_endpoints: [],
  ports: [1234, 1235, 8080, 8081, 11434, 9931],
  theme: "system",
  default_suite: "quick",
  default_thinking: "off",
  share_results: false,
  community_url: "https://anvil-results.convex.site",
  install_id: null,
};

export const community: CommunityResult[] = [
  {
    _id: "k1",
    resultId: "20261128-175430-local-coder-mtp",
    receivedAt: Date.parse("2026-11-28T18:00:00Z"),
    createdAt: "2026-11-28T17:54:30Z",
    anvilVersion: "0.1.0",
    engine: "lmstudio",
    engineVersion: null,
    model: "qwen3.6-35b-a3b",
    suite: "quick",
    thinking: "off",
    context: 32768,
    parallel: 2,
    hardware: { os: "Windows", cpu: "AMD Ryzen 9 9950X3D", ram_gb: 128, gpus: ["NVIDIA GeForce RTX 5090"], vram_gb: 32 },
    validity: "valid",
    chatDecodeTps: 216.8,
    scenarios: [],
  },
  {
    _id: "k2",
    resultId: "20261127-101010-llama-3.1-8b",
    receivedAt: Date.parse("2026-11-27T10:20:00Z"),
    createdAt: "2026-11-27T10:10:10Z",
    anvilVersion: "0.1.0",
    engine: "ollama",
    engineVersion: "0.12.3",
    model: "llama3.1:8b",
    suite: "standard",
    thinking: "default",
    context: null,
    parallel: null,
    hardware: { os: "Darwin", cpu: "Apple M4 Max", ram_gb: 64, gpus: ["Apple GPU (unified memory)"], vram_gb: 64 },
    validity: "noisy",
    chatDecodeTps: 88.4,
    scenarios: [],
  },
];

const info = (kind: CatalogEntry["info"]["kind"], name: string, monogram: string, can_install: boolean) => ({
  kind, name, tagline: `${name} tagline`, description: `${name} description`, website: `https://example.org/${kind}`,
  license: "MIT", platforms: ["windows", "macos", "linux"] as ("windows" | "macos" | "linux")[], monogram, color: "#334155",
  can_install, can_launch: true,
});

export const catalog: CatalogEntry[] = [
  { info: info("lmstudio", "LM Studio", "LM", true), installation: installed[0].installation, plan: installed[0].plan, rank: 2, reason: "Easiest start on NVIDIA, with a model browser and JSON-safe output." },
  { info: info("llamacpp", "llama.cpp", "LC", true), installation: installed[1].installation, plan: installed[1].plan, rank: 1, reason: "Official CUDA build for your NVIDIA GPU; every setting is exposed." },
  { info: info("ollama", "Ollama", "OL", true), installation: installed[2].installation, plan: installed[2].plan, rank: 4, reason: "Simplest setup; fewer tuning options." },
  { info: info("strata", "Strata", "ST", false), installation: installed[3].installation, plan: installed[3].plan, rank: 3, reason: "Fast single-request decode on NVIDIA for the models it supports." },
];

export const strataModels: StrataModel[] = [
  { id: "qwen3.6-35b-a3b", name: "Qwen3.6 35B A3B", config: "C:/S/install/strata-qwen36.json", context_tokens: 32768, runnable: true, note: null },
  { id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", config: "C:/S/install/strata-deepseek.json", context_tokens: 8192, runnable: false, note: "This version of Strata no longer runs DeepSeek models." },
];

export const suggested: SuggestedEntry[] = [
  { model: { id: "qwen3.5-9b-q4", name: "Qwen3.5 9B", params: "9B dense", repo: "unsloth/Qwen3.5-9B-GGUF", file: "Qwen3.5-9B-Q4_K_M.gguf", bytes: 5_680_522_464, quant: "Q4_K_M", tier: "starter", summary: "A good first download.", engines: ["lmstudio", "llamacpp", "ollama"] }, fit: "fits", downloaded: false },
  { model: { id: "qwen3.6-35b-a3b-q4xl", name: "Qwen3.6 35B A3B", params: "35B total / 3B active MoE", repo: "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", file: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", bytes: 22_853_663_008, quant: "UD-Q4_K_XL", tier: "workstation", summary: "Very fast for its size.", engines: ["lmstudio", "llamacpp"] }, fit: "tight", downloaded: true },
  { model: { id: "big", name: "Huge Model", params: "400B", repo: "x/huge-GGUF", file: "huge.gguf", bytes: 200_000_000_000, quant: "Q2_K", tier: "large", summary: "Too big.", engines: ["llamacpp"] }, fit: "too_big", downloaded: false },
];

// Integrations and presets.
import type { Integration, PresetsView, StrataPreset, ToolInfo } from "../lib/api";

export const tools: ToolInfo[] = [
  { id: "claude-code", name: "Claude Code", tagline: "Anthropic's coding agent, through the engine's /v1/messages endpoint", monogram: "CC", color: "#d97757", protocol: "anthropic", docs: ["https://code.claude.com/docs/en/settings"], strata_harness: "claude-code" },
  { id: "opencode", name: "OpenCode", tagline: "Terminal coding agent with a custom OpenAI-compatible provider", monogram: "OC", color: "#4f7cff", protocol: "openai", docs: ["https://opencode.ai/docs/providers/"], strata_harness: "opencode" },
  { id: "continue", name: "Continue", tagline: "VS Code and JetBrains assistant, one model entry in config.yaml", monogram: "Co", color: "#2fb3a1", protocol: "openai", docs: [], strata_harness: null },
  { id: "curl", name: "curl", tagline: "One request from any shell, to check the server answers", monogram: "$_", color: "#334155", protocol: "openai", docs: [], strata_harness: null },
];

export const claudeCodeIntegration: Integration = {
  tool: "claude-code",
  title: "Claude Code on LM Studio",
  files: [
    { path_hint: ".claude/settings.local.json", language: "json", content: '{\n  "env": {\n    "ANTHROPIC_BASE_URL": "http://127.0.0.1:1235"\n  }\n}', merge: true },
    { path_hint: "bash / zsh", language: "bash", content: 'export ANTHROPIC_BASE_URL="http://127.0.0.1:1235"\nclaude\n', merge: false },
  ],
  env: [
    { name: "ANTHROPIC_BASE_URL", value: "http://127.0.0.1:1235" },
    { name: "ANTHROPIC_MODEL", value: "qwen3.6-35b-a3b" },
  ],
  notes: ["ANTHROPIC_BASE_URL is the server root without /v1: Claude Code adds /v1/messages itself."],
  run: "claude",
};

export const presetsView: PresetsView = {
  presets: [
    { id: "lmstudio-agent", engine: "lmstudio", use_case: "agent", title: "LM Studio: Agent and coding", summary: "Claude Code, OpenCode or Cline against LM Studio's server", context: 65536, parallel: 1, thinking: "off", kv_cache: null, flash_attention: null, temperature: null, port: null, why: ["Thinking off: an extraction job ran 4.2 times faster with it off."], tools: ["claude-code"] },
    { id: "lmstudio-extraction", engine: "lmstudio", use_case: "extraction", title: "LM Studio: Batch extraction (JSON)", summary: "Many JSON jobs at once with a response_format schema", context: 32768, parallel: 4, thinking: "off", kv_cache: null, flash_attention: null, temperature: 0, port: null, why: ["4 slots: LM Studio wrote 1.7 times more in total."], tools: ["python"] },
    { id: "strata-extraction", engine: "strata", use_case: "extraction", title: "Strata: Batch extraction (JSON)", summary: "JSON jobs one at a time; validate every answer", context: 32768, parallel: 1, thinking: "off", kv_cache: null, flash_attention: null, temperature: 0, port: 8080, why: ["Strata 0.2.21 does not enforce JSON schemas."], tools: ["python"] },
  ],
  guides: [
    { id: "bionic", title: "Bionic (LM Studio's agent app)", engine: "lmstudio", steps: ["Bionic runs on LM Studio's engine.", "Turn thinking off in that model's settings in LM Studio."] },
  ],
};

export const strataPresetsList: StrataPreset[] = [
  { name: "qwen36-q4-32k", model: "qwen3.6-35b-a3b", context: 32768, use_case: "coding", active: true, decode_tok_s: 305, gain_pct: 0 },
];

// Model Hub (Discover page): a small slice of data/models.json as hub_models returns it.
import type { HubModel, HubView, HubScore } from "../lib/api";

const aaScore = (value: number, variant: string, slug: string): HubScore => ({
  value, variant, index_version: "v5.0.2", source_url: `https://artificialanalysis.ai/models/${slug}`, as_of: "2026-11-30",
});

const hubModel = (m: Partial<HubModel> & Pick<HubModel, "id" | "name" | "gguf">): HubModel => ({
  family: "Qwen", publisher: "Alibaba Qwen", base_repo: `org/${m.id}`, params_b: 27.8, active_params_b: null, context: 262144,
  license: "Apache-2.0", released: "2026-08-14", modalities: ["text"], strengths: ["chat"], ollama: null, lmstudio: null,
  settings: { context: 32768, temperature: 1, top_p: 0.95, top_k: 20, thinking: "hybrid", thinking_default: "off" },
  popularity: { hf_downloads_30d: 1000, source_url: `https://huggingface.co/${m.gguf.repo}`, as_of: "2026-11-30" },
  scores: { aa_intelligence: null, aa_coding: null, aa_math: null }, notes: "",
  ...m,
});

export const hubView: HubView = {
  entries: [
    {
      model: hubModel({
        id: "qwen3.8-27b", name: "Qwen3.8 27B", strengths: ["coding", "reasoning", "vision"], modalities: ["text", "image"],
        ollama: "qwen3.8:27b", lmstudio: "qwen/qwen3.8-27b", notes: "The strongest dense model that fits a 24 GB GPU.",
        gguf: { repo: "unsloth/Qwen3.8-27B-GGUF", mmproj: { path: "mmproj-F16.gguf", bytes: 927_607_488 }, quants: [
          { label: "UD-Q4_K_XL", bytes: 17_659_407_264, files: [{ path: "Qwen3.8-27B-UD-Q4_K_XL.gguf", bytes: 17_659_407_264 }] },
          { label: "Q8_0", bytes: 29_047_086_048, files: [{ path: "Qwen3.8-27B-Q8_0.gguf", bytes: 29_047_086_048 }] },
        ] },
        popularity: { hf_downloads_30d: 8_547_607, source_url: "https://huggingface.co/unsloth/Qwen3.8-27B-GGUF", as_of: "2026-11-30" },
        scores: { aa_intelligence: aaScore(20.1, "Qwen3.8 27B (Xhigh)", "qwen3-8-27b"), aa_coding: null, aa_math: null },
      }),
      quants: [
        { label: "UD-Q4_K_XL", bytes: 17_659_407_264, fit: "fits", downloaded: false },
        { label: "Q8_0", bytes: 29_047_086_048, fit: "tight", downloaded: false },
      ],
      best_fit: "fits",
      pct_of_reference: 34.0,
    },
    {
      model: hubModel({
        id: "gpt-oss-120b", name: "gpt-oss 120B", family: "GPT-OSS", publisher: "OpenAI", params_b: 116.8, active_params_b: 5.1,
        strengths: ["reasoning", "tools"], ollama: "gpt-oss:120b", lmstudio: "openai/gpt-oss-120b",
        settings: { context: 32768, temperature: null, top_p: null, top_k: null, thinking: "effort", thinking_default: "off" },
        gguf: { repo: "unsloth/gpt-oss-120b-GGUF", mmproj: null, quants: [
          { label: "UD-Q4_K_XL", bytes: 63_016_311_392, files: [
            { path: "UD-Q4_K_XL/gpt-oss-120b-UD-Q4_K_XL-00001-of-00002.gguf", bytes: 49_866_326_912 },
            { path: "UD-Q4_K_XL/gpt-oss-120b-UD-Q4_K_XL-00002-of-00002.gguf", bytes: 13_149_984_480 },
          ] },
        ] },
        popularity: { hf_downloads_30d: 135_454, source_url: "https://huggingface.co/unsloth/gpt-oss-120b-GGUF", as_of: "2026-11-30" },
        scores: { aa_intelligence: aaScore(3.8, "gpt-oss-120b (High)", "gpt-oss-120b"), aa_coding: null, aa_math: null },
      }),
      quants: [{ label: "UD-Q4_K_XL", bytes: 63_016_311_392, fit: "offload", downloaded: false }],
      best_fit: "offload",
      pct_of_reference: 6.4,
    },
    {
      model: hubModel({
        id: "qwen3.6-35b-a3b", name: "Qwen3.6 35B A3B", params_b: 36, active_params_b: 3, license: "LicenseRef-qwen-community-1.0",
        gguf: { repo: "unsloth/Qwen3.6-35B-A3B-GGUF", mmproj: null, quants: [
          { label: "UD-Q4_K_XL", bytes: 22_400_000_000, files: [{ path: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", bytes: 22_400_000_000 }] },
        ] },
      }),
      quants: [{ label: "UD-Q4_K_XL", bytes: 22_400_000_000, fit: "fits", downloaded: true }],
      best_fit: "fits",
      pct_of_reference: null,
    },
  ],
  frontier: [
    { id: "claude-fable-5-2", name: "Claude Fable 5.2", organization: "Anthropic", released: "2026-11-09", open_weights: false, scores: { aa_intelligence: aaScore(64.8, "Claude Fable 5.2 (Max)", "claude-fable-5-2"), aa_coding: null, aa_math: null } },
    { id: "claude-opus-5-5", name: "Claude Opus 5.5", organization: "Anthropic", released: "2026-09-22", open_weights: false, scores: { aa_intelligence: aaScore(59.1, "Claude Opus 5.5 (Max)", "claude-opus-5-5"), aa_coding: null, aa_math: null } },
  ],
  reference: "claude-opus-5-5",
  index: { name: "Artificial Analysis Intelligence Index", version: "v5.0.2", url: "https://artificialanalysis.ai/evaluations/artificial-analysis-intelligence-index", note: "" },
  version: "2026.11.30",
  updated: "2026-11-30",
  vram_bytes: 34_359_738_368,
  ram_bytes: 137_438_953_472,
};

// ─── Engines and library management (#8, #9, #12, #13) ───
import type { AdoptCandidate, DownloadItem, EngineRun, LlamaCppBuild, UpdateCheck } from "../lib/api";

export const llamacppBuilds: LlamaCppBuild[] = [
  { id: "b11600", tag: "b11600", dir: "C:/Users/me/Anvil/engines/llamacpp/b11600", server: "C:/Users/me/Anvil/engines/llamacpp/b11600/llama-server.exe", active: true, managed: true },
  { id: "b11541", tag: "b11541", dir: "C:/Users/me/Anvil/engines/llamacpp/b11541", server: "C:/Users/me/Anvil/engines/llamacpp/b11541/llama-server.exe", active: false, managed: true },
  { id: "C:/ai/llama.cpp/b11400", tag: "b11400", dir: "C:/ai/llama.cpp/b11400", server: "C:/ai/llama.cpp/b11400/llama-server.exe", active: false, managed: false },
];

export const updates: UpdateCheck[] = [
  { kind: "llamacpp", name: "llama.cpp", installed: "b11541", latest: "b11600", state: "update_available", source: "github.com/ggml-org/llama.cpp releases", release_url: "https://github.com/ggml-org/llama.cpp/releases/tag/b11600" },
  { kind: "lmstudio", name: "LM Studio", installed: "CLI 138dcff", latest: null, state: "unknown", source: "LM Studio updates itself in its app", release_url: "https://lmstudio.ai/download" },
  { kind: "ollama", name: "Ollama", installed: null, latest: "v0.12.3", state: "not_installed", source: "github.com/ollama/ollama releases", release_url: "https://ollama.com/download" },
  { kind: "strata", name: "Strata", installed: "0.2.21.1", latest: "v0.2.21.1", state: "up_to_date", source: "github.com/Niko1221/Strata releases", release_url: "https://github.com/Niko1221/Strata/releases" },
];

export const engineRuns: EngineRun[] = [
  { key: "qwen36-llama", engine: "llamacpp", base_url: "http://127.0.0.1:8081", state: "running", pid: 4242, exit_code: null, started_at: "2026-11-30T10:00:00Z", command: ["llama-server", "-m", "q.gguf"], last_lines: ["main: server is listening on http://127.0.0.1:8081"], loaded_models: ["qwen3.6-35b-a3b"], version: "b11600", can_restart: true, note: null },
  { key: "big-llama", engine: "llamacpp", base_url: "http://127.0.0.1:8082", state: "crashed", pid: 4343, exit_code: 1, started_at: "2026-11-30T09:00:00Z", command: ["llama-server"], last_lines: ["load_tensors: offloading 48 layers", "cudaMalloc failed: out of memory"], loaded_models: [], version: null, can_restart: true, note: "Out of GPU memory: lower the context, the KV cache type or the GPU layers." },
  { key: "external:http://127.0.0.1:1235", engine: "lmstudio", base_url: "http://127.0.0.1:1235", state: "external", pid: null, exit_code: null, started_at: null, command: [], last_lines: [], loaded_models: ["qwen3.6-35b-a3b"], version: null, can_restart: false, note: null },
];

export const downloadItems: DownloadItem[] = [
  { id: "d1", repo: "unsloth/Qwen3.6-35B-A3B-GGUF", path: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", dest: "C:/Users/me/Anvil/models/unsloth/Qwen3.6-35B-A3B-GGUF/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", sha256: "abc", total: 22_100_000_000, downloaded: 11_050_000_000, state: "running", error: null, added_at: "2026-11-30T10:00:00Z", finished_at: null, speed_bps: 85_000_000, eta_s: 130, connections: 4 },
  { id: "d2", repo: "unsloth/Qwen3.5-9B-GGUF", path: "Qwen3.5-9B-Q4_K_M.gguf", dest: "C:/Users/me/Anvil/models/unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf", sha256: null, total: 5_680_522_464, downloaded: 1_000_000_000, state: "paused", error: null, added_at: "2026-11-30T10:01:00Z", finished_at: null, speed_bps: 0, eta_s: null, connections: 0 },
  { id: "d3", repo: "x/y", path: "bad.gguf", dest: "C:/Users/me/Anvil/models/x/y/bad.gguf", sha256: null, total: 100, downloaded: 50, state: "failed", error: "checksum mismatch", added_at: "2026-11-30T10:02:00Z", finished_at: null, speed_bps: 0, eta_s: null, connections: 0 },
  { id: "d4", repo: "x/y", path: "done.gguf", dest: "C:/Users/me/Anvil/models/x/y/done.gguf", sha256: null, total: 100, downloaded: 100, state: "done", error: null, added_at: "2026-11-30T09:00:00Z", finished_at: "2026-11-30T09:05:00Z", speed_bps: 0, eta_s: null, connections: 0 },
];

export const adoptPlan: AdoptCandidate[] = [
  { path: "C:/Users/me/.lmstudio/models/unsloth/Q/Qwen3.6-Q4.gguf", root: "C:/Users/me/.lmstudio/models", repo: "unsloth/Q", file_name: "Qwen3.6-Q4.gguf", size: 22_000_000_000, target: "C:/Users/me/Anvil/models/unsloth/Q/Qwen3.6-Q4.gguf", status: "ready", mmproj: false, extra_shard: false },
  { path: "C:/ai/models/unsloth/Q/Qwen3.6-Q4.gguf", root: "C:/ai/models", repo: "unsloth/Q", file_name: "Qwen3.6-Q4.gguf", size: 22_000_000_000, target: "C:/Users/me/Anvil/models/unsloth/Q/Qwen3.6-Q4.gguf", status: "duplicate", mmproj: false, extra_shard: false },
  { path: "C:/ai/models/x/y/linked.gguf", root: "C:/ai/models", repo: "x/y", file_name: "linked.gguf", size: 1_000_000_000, target: "C:/Users/me/Anvil/models/x/y/linked.gguf", status: "in_library", mmproj: false, extra_shard: false },
  { path: "D:/models/a/b/far.gguf", root: "D:/models", repo: "a/b", file_name: "far.gguf", size: 3_000_000_000, target: "C:/Users/me/Anvil/models/a/b/far.gguf", status: "other_drive", mmproj: false, extra_shard: false },
];

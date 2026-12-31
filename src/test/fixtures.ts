// Sample data for page tests, shaped like the real command results on the reference PC.
import type { ModelMaintenance, RouterStatus, StorageView } from "../lib/api";
import type {
  CatalogEntry,
  StrataModel,
  SuggestedEntry,
  BenchResult,
  CommunityResult,
  EngineInstall,
  EngineStatus,
  FeedView,
  HardwareAdvice,
  HardwareInfo,
  MemoryModule,
  HfFile,
  HfModel,
  LibraryFile,
  Profile,
  Settings,
  Suite,
} from "../lib/api";

export const feed: FeedView = {
  revision: 4,
  platform: "windows-x64",
  items: [
    { kind: "engine", id: "omlx", name: "oMLX", repo: "jundot/omlx", platforms: ["macos-arm64"],
      published: "2026-12-26", expires: "2027-03-26",
      description: { en: "Run local models from the Mac menu bar with an OpenAI-compatible API and SSD caching.", es: "Corre modelos locales desde la barra de menús de tu Mac." } },
    { kind: "news", id: "cards", published: "2026-12-23",
      title: { en: "Share a benchmark card", es: "Comparte una tarjeta de benchmark" },
      body: { en: "In Benchmarks, choose Make a card to compare up to five compatible results.", es: "En Benchmarks, elige Make a card para comparar hasta cinco resultados compatibles." } },
    { kind: "article", id: "anvil-tuner-llama-cpp", published: "2026-12-20",
      title: { en: "Let Anvil find your fastest llama.cpp settings", es: "Deja que Anvil encuentre tu configuración más rápida de llama.cpp" } },
  ],
};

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

const ddr5 = (slot: string): MemoryModule => ({
  slot, size_bytes: 32 * 1024 ** 3, kind: "DDR5", rated_mts: 4800, configured_mts: 4800, profile_mts: 6000, manufacturer: "G Skill Intl", part: "F5-6000J3038F16G",
});

export const hardwareAdvice: HardwareAdvice = {
  details: {
    board: "ASUSTeK COMPUTER INC. ROG CROSSHAIR X870E HERO",
    memory: [ddr5("DIMM_A1"), ddr5("DIMM_A2"), ddr5("DIMM_B1"), ddr5("DIMM_B2")],
    memory_slots: 4,
    memory_max_bytes: 256 * 1024 ** 3,
    soldered_memory: false,
    power: { plan: "balanced", plan_name: "Balanced", on_battery: null, low_power_mode: null },
  },
  suggestions: [
    {
      rule: "ram_below_rating", part: "memory", level: "warn", title: "RAM runs below its rated speed",
      observed: "F5-6000J3038F16G DIMM_A1 runs at 4800 MT/s; its XMP/EXPO profile (read from the part number) is 6000 MT/s.",
      action: "Enable XMP (Intel) or EXPO (AMD) in the BIOS, then check stability with a memory test.",
      effect: "Memory bandwidth grows with transfer rate (about 25% here). It matters for models that run partly in RAM, not for models fully on the GPU.",
      evidence: "rule_of_thumb", source: "DDR bandwidth = transfer rate x 8 bytes x channels; CPU offload decode is bandwidth-bound. Not measured on the reference PC.",
      confidence: "medium", next_check: "Benchmark an offloaded model before and after enabling the profile.",
    },
    {
      rule: "model_offloads", part: "gpu", level: "info", title: "Your largest model runs partly from RAM",
      observed: "Big-Q8_0 needs about 46 GB; the GPU has 32 GB. The rest runs from RAM. All memory slots are used; the board takes up to 256 GB with larger modules.",
      action: "For full GPU speed on it, a GPU with at least 46 GB of VRAM. With offload, RAM bandwidth decides speed, so keep RAM in dual channel at its rated speed.",
      effect: "A model fully on the GPU decoded about three times faster than a MoE with its experts in RAM on the same PC.",
      evidence: "measured", source: "2026-11-30, reference PC (RTX 5090, llama.cpp b11541): 27B fully on the GPU 50.4 tok/s for one agent; MoE with experts in RAM 15.3 tok/s.",
      confidence: "medium", next_check: "Benchmark the same model at full GPU offload (a smaller quant) and with offload to see the gap on this machine.",
    },
    {
      rule: "power_plan", part: "power", level: "info", title: "Power settings can slow runs down",
      observed: "Windows power plan: Balanced.",
      action: "Switch to High performance or Ultimate Performance (Control Panel > Power Options) before benchmarking, so the CPU does not park cores mid-run.",
      effect: "Steadier clocks, so benchmark results compare fairly between runs.",
      evidence: "rule_of_thumb", source: "llmbench methodology: record the power plan and source with every run, and benchmark on AC with a performance plan.",
      confidence: "medium", next_check: "Run the quick suite twice, once per setting, and compare the spread.",
    },
  ],
  largest_model: ["Big-Q8_0", 40_000_000_000],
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
  onboarded: true,
  update_checks: true,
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
  // anvil-share/2: a quality check and a multi-agent run, with observed thinking.
  {
    _id: "k3",
    resultId: "20261130-152114-qwen3.8-27b-quality",
    receivedAt: Date.parse("2026-11-30T15:30:00Z"),
    createdAt: "2026-11-30T15:21:14Z",
    anvilVersion: "0.3.0",
    engine: "llamacpp",
    engineVersion: "b11541",
    model: "Qwen3.8-27B-UD-Q4_K_XL.gguf",
    suite: "anvil-quality/1",
    thinking: "off",
    context: null,
    parallel: null,
    hardware: { os: "Windows", cpu: "AMD Ryzen 9 9950X3D", ram_gb: 128, gpus: ["NVIDIA GeForce RTX 5090"], vram_gb: 32 },
    validity: "valid",
    chatDecodeTps: null,
    scenarios: [],
    schemaVersion: 2,
    runType: "quality",
    thinkingObserved: "off",
    quality: {
      version: "anvil-quality/1", questions: 41, passed: 32, accuracy: 32 / 41,
      by_category: { arithmetic: { passed: 9, total: 13 }, code: { passed: 7, total: 10 }, format: { passed: 8, total: 10 }, json: { passed: 8, total: 8 } },
      total_s: 15.2, mean_latency_s: 0.37, output_tokens: 491, output_tps: 32.2, errors: 0,
    },
    agents: null,
  },
  {
    _id: "k4",
    resultId: "20261130-152357-deepseek-multi-agent",
    receivedAt: Date.parse("2026-11-30T15:40:00Z"),
    createdAt: "2026-11-30T15:23:57Z",
    anvilVersion: "0.3.0",
    engine: "llamacpp",
    engineVersion: "b11541",
    model: "DeepSeek-R1-Distill-Qwen-32B-Q4_K_M.gguf",
    suite: "multi-agent",
    thinking: "off",
    context: null,
    parallel: null,
    hardware: { os: "Windows", cpu: "AMD Ryzen 9 9950X3D", ram_gb: 128, gpus: ["NVIDIA GeForce RTX 5090"], vram_gb: 32 },
    validity: "noisy",
    chatDecodeTps: null,
    scenarios: [],
    schemaVersion: 2,
    runType: "multi-agent",
    thinkingObserved: "on",
    quality: null,
    agents: {
      turns: 8, system_tokens: 3000,
      levels: [
        { agents: 1, wall_s: 30, output_tokens: 1500, aggregate_tps: 50, latency_p50_s: 3, latency_p95_s: 5, ttft_p50_s: 0.3, fairness: 1, errors: 0, timeouts: 0, cache_reuse_pct: 80 },
        { agents: 4, wall_s: 30, output_tokens: 3700, aggregate_tps: 123.4, latency_p50_s: 4, latency_p95_s: 8, ttft_p50_s: 0.9, fairness: 1.2, errors: 0, timeouts: 0, cache_reuse_pct: 85 },
      ],
    },
  },
];

const info = (kind: CatalogEntry["info"]["kind"], name: string, monogram: string, can_install: boolean) => ({
  kind, name, tagline: `${name} tagline`, description: `${name} description`, website: `https://example.org/${kind}`,
  license: "MIT", platforms: ["windows", "macos", "linux"] as ("windows" | "macos" | "linux")[], monogram, color: "#334155",
  can_install, can_launch: true,
});

export const catalog: CatalogEntry[] = [
  { info: info("lmstudio", "LM Studio", "LM", true), installation: installed[0].installation, plan: installed[0].plan, rank: 2, reason: "Easiest start on NVIDIA, with a model browser and JSON-safe output." },
  { info: info("llamacpp", "llama.cpp", "LC", true), installation: installed[1].installation, plan: installed[1].plan, rank: 1, reason: "Official CUDA build for your NVIDIA GPU. Any llama-server flag can be passed as a raw argument; 29 are built in." },
  { info: info("ollama", "Ollama", "OL", true), installation: installed[2].installation, plan: installed[2].plan, rank: 4, reason: "Simplest setup; fewer tuning options." },
  { info: info("strata", "Strata", "ST", false), installation: installed[3].installation, plan: installed[3].plan, rank: 3, reason: "Fast single-request decode on NVIDIA for the models it supports." },
];

export const strataModels: StrataModel[] = [
  { id: "qwen3.6-35b-a3b", name: "Qwen3.6 35B A3B", config: "C:/S/install/strata-qwen36.json", context_tokens: 32768, runnable: true, note: null },
  { id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", config: "C:/S/install/strata-deepseek.json", context_tokens: 8192, runnable: false, note: "This version of Strata no longer runs DeepSeek models." },
];

export const suggested: SuggestedEntry[] = [
  { model: { id: "qwen3.5-9b-q4", name: "Qwen3.5 9B", params: "9B dense", repo: "unsloth/Qwen3.5-9B-GGUF", file: "Qwen3.5-9B-Q4_K_M.gguf", bytes: 5_680_522_464, quant: "Q4_K_M", tier: "starter", summary: "A good first download: capable, and fits 8 to 12 GB GPUs with room for context.", engines: ["lmstudio", "llamacpp", "ollama"] }, fit: "fits", downloaded: false },
  { model: { id: "qwen3.6-35b-a3b-q4xl", name: "Qwen3.6 35B A3B", params: "35B total / 3B active MoE", repo: "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", file: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", bytes: 22_853_663_008, quant: "UD-Q4_K_XL", tier: "workstation", summary: "Very fast for its size.", engines: ["lmstudio", "llamacpp"] }, fit: "tight", downloaded: true },
  { model: { id: "big", name: "Huge Model", params: "400B", repo: "x/huge-GGUF", file: "huge.gguf", bytes: 200_000_000_000, quant: "Q2_K", tier: "large", summary: "Too big.", engines: ["llamacpp"] }, fit: "too_big", downloaded: false },
];

// ---- Benchmark additions: run types, observed thinking, GPU, quality, multi-agent, capabilities ----
import type { CapabilityReport, Comparison, RunTypeInfo, GpuTimeline, ScenarioResult } from "../lib/api";

export const runTypes: RunTypeInfo[] = [
  { id: "suite", name: "Speed suite", description: "The chosen suite once." },
  { id: "thinking-pair", name: "Thinking off and on", description: "The same suite twice, never an engine race." },
  { id: "parallel-sweep", name: "Parallel sweep", description: "1, 2, 4 and 8 at a time." },
  { id: "code-check", name: "Code check", description: "Can this model fix real code? Ten small projects it edits with tools, graded by hidden tests." },
  { id: "quality", name: "Quality check", description: "41 exact-answer questions. Not a substitute for published indices." },
  { id: "multi-agent", name: "Multi-agent", description: "Simulated coding agents at once." },
];

const sc = (id: string, concurrency: number, decode: number, aggregate: number): ScenarioResult => ({
  id, description: id, concurrency, prompt_tokens_target: 64, max_tokens: 256, requests: [],
  ttft_s: stats(0.1), prefill_tps: stats(900), decode_tps: stats(decode), aggregate_tps: aggregate, errors: [],
});

const gpu: GpuTimeline = {
  power: { mean_w: 250, seconds: 3, energy_wh: 750 / 3600, partial: false },
  interval_s: 1,
  samples: [0, 1, 2, 3].map((t) => ({ t_s: t, vram_used_mb: 31000 + t * 200, vram_total_mb: 32607, utilization_pct: 60 + t * 10, temperature_c: 55 + t, power_w: 250 })),
  vram_total_mb: 32607, vram_peak_mb: 31600, vram_peak_fraction: 0.969, utilization_mean_pct: 75, temperature_max_c: 58, power_max_w: 250,
  spill_risk: true,
  notes: ["VRAM peaked at 97% of 31.8 GiB: near full, so Windows may spill model data into shared system memory"],
};

const base = results[0];
const observedOff = { state: "off", requests: 9, thinking_requests: 0, reasoning_tokens: 0, reasoning_chars: 0, signals: {} };
const observedOn = { state: "on", requests: 9, thinking_requests: 9, reasoning_tokens: 2000, reasoning_chars: 8000, signals: { reasoning_field: 9 } };

export const sweepResult: BenchResult = {
  ...base, id: "20261129-100000-qwen-parallel-sweep-ab12", suite: "parallel-sweep", run_type: "parallel-sweep",
  scenarios: [sc("parallel-1", 1, 226, 226), sc("parallel-2", 2, 180, 330), sc("parallel-4", 4, 100, 383), sc("parallel-8", 8, 48, 370)],
  thinking_requested: "off", thinking_observed: observedOff, thinking_forced: false, gpu,
};

export const forcedResult: BenchResult = {
  ...base, id: "20261129-110000-bionic-forced", engine: "lmstudio", run_type: "suite",
  thinking: "off", thinking_requested: "off", thinking_observed: observedOn, thinking_forced: true,
  validity: "noisy", validity_notes: ["thinking forced by engine: requested off, but the model thought in 9 of 9 requests (reasoning_field)"],
};

export const pairOff: BenchResult = {
  ...base, id: "20261129-120000-qwen-pair-off", run_type: "thinking-pair", group: "g1", thinking: "off", thinking_observed: observedOff,
  scenarios: [{ ...sc("chat", 1, 226, 226), requests: [{ ttft_s: 0.1, e2e_s: 1.2, prompt_tokens: 64, output_tokens: 256, prefill_tps: 640, decode_tps: 226, engine_prefill_tps: null, engine_decode_tps: null, token_source: "usage" }] }],
};
export const pairOn: BenchResult = {
  ...base, id: "20261129-120100-qwen-pair-on", run_type: "thinking-pair", group: "g1", thinking: "on", thinking_observed: observedOn,
  scenarios: [{ ...sc("chat", 1, 240, 240), requests: [{ ttft_s: 0.1, e2e_s: 4.8, prompt_tokens: 64, output_tokens: 1100, prefill_tps: 640, decode_tps: 240, engine_prefill_tps: null, engine_decode_tps: null, token_source: "usage", reasoning_tokens: 900 }] }],
};

export const qualityResult: BenchResult = {
  ...base, id: "20261129-130000-qwen-quality-cd34", suite: "anvil-quality/1", run_type: "quality", scenarios: [],
  thinking_observed: observedOff,
  quality: {
    version: "anvil-quality/1", disclaimer: "Anvil's own quick check: short questions with exact answers, scored automatically. Not a substitute for published benchmarks or indices.",
    questions: 41, passed: 33, accuracy: 33 / 41,
    by_category: { arithmetic: { passed: 12, total: 13 }, code: { passed: 8, total: 10 }, json: { passed: 7, total: 8 }, format: { passed: 6, total: 10 } },
    total_s: 52.3, mean_latency_s: 1.27, output_tokens: 3100, output_tps: 59.3, errors: 0,
    items: [
      { id: "arith-01", category: "arithmetic", passed: true, problem: null, latency_s: 0.8, output_tokens: 4, thinking_signals: [], answer: "215" },
      { id: "format-04", category: "format", passed: false, problem: "contains \"e\"", latency_s: 1.1, output_tokens: 12, thinking_signals: [], answer: "The rain falls." },
    ],
  },
};

export const toolCheckResult: BenchResult = {
  ...base, id: "20261216-150000-qwen-tool-check-ab12", suite: "anvil-toolcheck/1", run_type: "tool-check", scenarios: [],
  thinking_observed: observedOff,
  tool_check: {
    version: "anvil-toolcheck/1", disclaimer: "Anvil's own tool check: seven short tasks against 40 fake local tools, run through the same tool loop as Chat. Not a published benchmark.",
    verdict: "works_with_loadout", errors: 0, total_s: 61.2,
    modes: [
      { mode: "all", passed: 4, total: 7, invalid_calls: 2, text_tool_calls: 1, mean_seconds: 5.1, tool_tokens: 2210 },
      { mode: "loadout", passed: 6, total: 7, invalid_calls: 0, text_tool_calls: 0, mean_seconds: 3.6, tool_tokens: 640 },
    ],
    items: [
      { task: "pick-tool", mode: "all", passed: false, problem: "no working convert_currency call (it wrote the call as text instead of calling the tool)", steps: 1, calls: [], invalid_calls: 0, repeated_failures: 0, text_tool_call: true, tool_tokens: 2210, seconds: 4.2, thinking_signals: [], answer: "{\"name\": \"convert_currency\"}" },
      { task: "pick-tool", mode: "loadout", passed: true, problem: null, steps: 2, calls: [{ tool: "convert_currency", arguments: { amount: 100, from: "USD", to: "CLP" }, ok: true }], invalid_calls: 0, repeated_failures: 0, text_tool_call: false, tool_tokens: 640, seconds: 3.1, thinking_signals: [], answer: "100 USD is 95,000 CLP." },
    ],
  },
};

export const codeCheckResult: BenchResult = {
  ...base, id: "20261224-010000-qwen-code-check-ab34", suite: "anvil-codecheck/1", run_type: "code-check", scenarios: [],
  thinking_observed: observedOff,
  code_check: {
    version: "anvil-codecheck/1", disclaimer: "Anvil's own code check: ten small JavaScript projects graded by hidden tests. Not a published benchmark.",
    passes: 1, tasks: 3, solved: 2, sometimes: 0, median_seconds: 21.4, total_s: 88.1, tool_calls: 19, failed_calls: 1, errors: 0, context: 32768, gpu_wh_per_solved: 4.2,
    items: [
      { task: "pages", title: "Fix a pager that loses the last page", kind: "bug", pass: 1, solved: true, problem: null, request_failed: false, hidden_passed: 6, hidden_total: 6, steps: 5, tool_calls: 4, failed_calls: 0, test_runs: 1, files_changed: ["src/pages.js"], seconds: 12.2, thinking_signals: [], answer: "Fixed." },
      { task: "rename", title: "Change a function used in four files", kind: "refactor", pass: 1, solved: true, problem: null, request_failed: false, hidden_passed: 6, hidden_total: 6, steps: 9, tool_calls: 9, failed_calls: 0, test_runs: 1, files_changed: ["src/users.js"], seconds: 21.4, thinking_signals: [], answer: "Done." },
      { task: "history", title: "Undo and redo with grouped changes", kind: "feature", pass: 1, solved: false, problem: "hidden test failed: a failed batch leaves no trace: expected true, got false", request_failed: false, hidden_passed: 9, hidden_total: 11, steps: 6, tool_calls: 6, failed_calls: 1, test_runs: 2, files_changed: ["src/store.js"], work: { "src/store.js": "class Store {\n  // the model's version\n}\n" }, seconds: 54.5, thinking_signals: [], answer: "Done." },
    ],
  },
};

/** The same tasks on a hosted model, with typed prices. */
export const hostedCodeCheckResult: BenchResult = {
  ...codeCheckResult, id: "20261229-150000-frontier-1-code-check-cd56", model: "frontier-1", engine: "openai",
  endpoint: "remote", engine_version: null, engine_state: undefined, profile: null, hardware: null, thinking: "default", thinking_requested: "default",
  code_check: {
    ...codeCheckResult.code_check!, solved: 3, median_seconds: 9.4, total_s: 31.2, tool_calls: 16, failed_calls: 0, gpu_wh_per_solved: null,
    usage: { replies: 18, unreported: 0, input_tokens: 61200, cached_tokens: 42000, output_tokens: 5100 },
    price: { input_per_m: 5, cached_per_m: 0.5, output_per_m: 25 }, cost_usd: 0.2445,
    items: codeCheckResult.code_check!.items.map((i) => ({ ...i, solved: true, problem: null, hidden_passed: i.hidden_total, seconds: i.seconds / 2.8 })),
  },
};

export const agentResult: BenchResult = {
  ...base, id: "20261129-140000-qwen-multi-agent-ef56", suite: "multi-agent", run_type: "multi-agent",
  thinking_observed: observedOff,
  scenarios: [sc("agents-1", 1, 220, 180), sc("agents-4", 4, 90, 320)],
  agents: {
    config: { levels: [1, 4], turns: 8, system_tokens: 3000, seed: 7, turn_timeout_s: 300 },
    levels: [
      { agents: 1, wall_s: 30, output_tokens: 5400, aggregate_tps: 180, latency_p50_s: 0.9, latency_p95_s: 3.1, ttft_p50_s: 0.2, fairness: 1, errors: 0, timeouts: 0, cache_reuse_pct: 92.5, per_agent: [], turns: [] },
      { agents: 4, wall_s: 67.5, output_tokens: 21600, aggregate_tps: 320, latency_p50_s: 2.1, latency_p95_s: 7.9, ttft_p50_s: 0.6, fairness: 1.3, errors: 1, timeouts: 0, cache_reuse_pct: 88, per_agent: [], turns: [] },
    ],
    notes: ["best total throughput at 4 agents: 320 tok/s, 1.78 times 1 agent"],
  },
};

export const importedResult: BenchResult = {
  ...base, id: "llmbench-20261128152843-lmstudio-thinking-off", run_type: "imported", source: "llmbench", label: "lmstudio thinking off",
  thinking_observed: observedOff,
};

/** llama.cpp ran 1 slot where the profile said 4, and some long answers ended early anyway. */
export const unverifiedResult: BenchResult = {
  ...base, id: "20261205-180000-qwen-unverified-aa11", engine: "llamacpp", engine_version: "b11541", run_type: "suite", suite: "standard",
  thinking_observed: observedOff,
  profile: { name: "fast", engine: "llamacpp", model: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", context: 32768, parallel: 4, gpu_layers: "max", thinking: "off" },
  engine_state: {
    source: "llamacpp-props", quant: "UD-Q4_K_XL", context: 32768, parallel: 1, model: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", kv_type: null, flash_attention: null,
    assumed: { kv_type: "q8_0", flash_attention: true },
    provenance: { model: "engine", quant: "engine", context: "engine", slots: "engine", kv_type: "profile", flash_attention: "profile", thinking: "engine" },
  },
  settings_not_verified: true,
  settings_mismatch: [{ setting: "slots", profile: "4", engine: "1" }],
  scenarios: [
    { ...sc("chat", 1, 212.4, 205), output_tokens: { n: 5, mean: 250, median: 256, min: 230, max: 256, stdev: 11, cv: 0.04 }, prompt_tokens: stats(71), prompt_sizing: "tokenize", decode_tps: { n: 5, mean: 211.9, median: 212.4, min: 205, max: 216.2, stdev: 4.1, cv: 0.02 } },
    { ...sc("long-output", 1, 190, 185), max_tokens: 1024, ignore_eos: true, ended_early: 3, output_tokens: { n: 5, mean: 520, median: 410, min: 300, max: 1024, stdev: 290, cv: 0.56 } },
  ],
  validity_notes: ["settings not verified: the engine does not run what profile fast says (slots: profile 4, engine 1)", "long-output: 3 of 5 requests ended early (median 410 of 1024 tokens), so its speed is for shorter runs and it is not compared as a full-length run"],
};

export const capabilities: CapabilityReport[] = [
  {
    schema_version: "anvil-capability/1", created_at: "2026-11-29T10:00:00Z", engine: "lmstudio", engine_version: null, model: "qwen3.6-35b-a3b", endpoint: "loopback:1235",
    schema: { attempts: 3, fits: 3, statuses: ["fits", "fits", "fits"], problems: [], enforced: true },
    parallel: { single_tps: 226, four_tps: 383, gain: 1.69, errors: 0 },
    thinking: { requested: "off", observed: observedOff, honoured: true },
    notes: [],
  },
  {
    schema_version: "anvil-capability/1", created_at: "2026-11-29T09:00:00Z", engine: "strata", engine_version: "0.2.21", model: "qwen3.6-35b-a3b", endpoint: "loopback:8080",
    schema: { attempts: 3, fits: 0, statuses: ["violates", "violates", "refused"], problems: ["$.items[0].summary: 52 characters, at most 40 allowed"], enforced: false },
    parallel: { single_tps: 305, four_tps: 286, gain: 0.94, errors: 0 },
    thinking: { requested: "off", observed: observedOn, honoured: false },
    notes: ["thinking off was not honoured: the model thought in 9 of 9 requests"],
  },
];

export const comparisonRefused: Comparison = {
  a: results[0].id, b: results[1].id, comparable: false,
  refused: ["THINKING DIFFERS (requested off vs default): this is not an engine comparison."],
  warnings: [], rows: [], quality: null, agents: [],
};

export const comparisonOk: Comparison = {
  a: results[0].id, b: sweepResult.id, comparable: true, refused: [], warnings: ["different suites (quick vs parallel-sweep)"],
  rows: [{ scenario: "chat", concurrency: 1, a_decode: 212.4, b_decode: 226, change_pct: 6.4, a_ttft: 0.08, b_ttft: 0.1, a_aggregate: 205, b_aggregate: 226 }],
  quality: null, agents: [],
};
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
  unified: false,
  ram_available_bytes: hardware.ram_available_bytes,
};

// ─── Engines and library management (#8, #9, #12, #13) ───
import type { AdoptCandidate, DownloadItem, EngineRun, EngineVersion, EngineVersions, LlamaCppBuild, ReleaseRow, UpdateCheck } from "../lib/api";

/** The llama.cpp router with one profile loaded and one llama.cpp cache model. */
export const routerStatus: RouterStatus = {
  supported: true,
  enabled: true,
  running: true,
  base_url: "http://127.0.0.1:9931",
  key: "llamacpp-router",
  models: [
    { id: "qwen-32k", state: "loaded", profile: "qwen 32k", context_length: 40960, exit_code: null },
    { id: "gemma-fast", state: "unloaded", profile: "gemma fast", context_length: null, exit_code: null },
    { id: "ggml-org/gemma-3-4b-it-GGUF:Q4_K_M", state: "failed", profile: null, context_length: null, exit_code: 1 },
  ],
  skipped: [{ name: "pinned gpu", reason: "its environment variables (CUDA_VISIBLE_DEVICES) apply to a whole process" }],
  preset_path: "/home/me/.anvil/llamacpp-router.ini",
  installed: true,
};

export const llamacppBuilds: LlamaCppBuild[] = [
  { id: "b11600", tag: "b11600", dir: "C:/Users/me/Anvil/engines/llamacpp/b11600", server: "C:/Users/me/Anvil/engines/llamacpp/b11600/llama-server.exe", active: true, managed: true },
  { id: "b11541", tag: "b11541", dir: "C:/Users/me/Anvil/engines/llamacpp/b11541", server: "C:/Users/me/Anvil/engines/llamacpp/b11541/llama-server.exe", active: false, managed: true },
  { id: "C:/ai/llama.cpp/b11400", tag: "b11400", dir: "C:/ai/llama.cpp/b11400", server: "C:/ai/llama.cpp/b11400/llama-server.exe", active: false, managed: false },
];

const llamaVersion = (tag: string, in_use: boolean, managed = true): EngineVersion => {
  const dir = managed ? `C:/Users/me/Anvil/engines/llamacpp/${tag}` : `C:/ai/llama.cpp/${tag}`;
  return { kind: "llamacpp", id: managed ? tag : dir, version: tag, dir, path: `${dir}/llama-server.exe`, in_use, managed };
};
export const engineVersions: EngineVersions = {
  kind: "llamacpp", can_download: true, can_add_folder: false,
  versions: [llamaVersion("b11541", true), llamaVersion("b11490", false), llamaVersion("b11400", false, false)],
};
export const strataVersions: EngineVersion[] = ["0.2.35", "0.2.33"].map((v, i) => ({
  kind: "strata", id: `C:/Users/me/AppData/Local/Strata/terminal/${v}`, version: v, dir: `C:/Users/me/AppData/Local/Strata/terminal/${v}`, path: `C:/Users/me/AppData/Local/Strata/terminal/${v}/bin/strata.cmd`, in_use: i === 0, managed: false,
}));
const release = (tag: string, day: string, size: number | null, recommended = false): ReleaseRow => ({
  tag, published_at: `2026-12-${day}T10:00:00Z`, notes_url: `https://github.com/ggml-org/llama.cpp/releases/tag/${tag}`, prerelease: !recommended, recommended, size,
});
export const engineReleases: ReleaseRow[] = [
  release("b11600", "20", 212_000_000, true), release("b11640", "22", null), release("b11632", "22", 213_000_000), release("b11620", "21", 213_000_000), release("b11541", "15", 211_000_000),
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

// What the running servers above applied (engine_effective): the llama.cpp run started from a
// profile with Auto context, slots and GPU layers and a batch the server did not take, and the
// LM Studio server started outside Anvil (no profile, so only what it reports).
export const appliedLlama: import("../lib/api").Applied = {
  engine: "llamacpp",
  profile: "qwen36-llama",
  rows: [
    { setting: "Context per slot", asked: "Auto", actual: "131072", status: "applied", note: "--fit sized it to the free memory (the model's own context, shrunk when it does not fit) (the slots share one cache, so one request can use all of it)" },
    { setting: "Parallel slots", asked: "Auto", actual: "4", status: "applied", note: "llama.cpp's automatic slots" },
    { setting: "GPU layers", asked: "Auto", actual: "all 41 layers", status: "applied", note: "llama.cpp placed them to fit the free memory" },
    { setting: "Flash attention", asked: "on", actual: "on", status: "applied" },
    { setting: "KV cache", asked: "q8_0", actual: "q8_0", status: "applied" },
    { setting: "Batch", asked: "4096", actual: "2048", status: "differs", note: "Asked for 4096; llama.cpp reports 2048" },
    { setting: "Vision", asked: "Auto", actual: "off", status: "applied", note: "no matching mmproj file beside the model" },
    { setting: "GPU memory", asked: "about 25.5 GiB", actual: "26.2 GiB", status: "applied", note: "Anvil estimated 25.5 GiB, the engine allocated 26.2 GiB on the GPU (model 20.4 GiB, KV cache 4.0 GiB, compute 1.8 GiB)" },
  ],
  not_applied: [],
  sources: ["/props", "/slots", "load log"],
  summary: "Batch: asked for 4096; llama.cpp reports 2048.",
};

export const appliedExternal: import("../lib/api").Applied = {
  engine: "lmstudio",
  profile: null,
  rows: [
    { setting: "Context", asked: null, actual: "32768", status: "applied" },
    { setting: "Parallel slots", asked: null, actual: "4", status: "applied" },
    { setting: "Flash attention", asked: null, actual: "on", status: "applied" },
  ],
  not_applied: [],
  sources: ["/api/v1/models"],
  summary: null,
};

// LM Studio holds qwen3.6 with its own 32K context while the profile asks for 64K
// (lmstudio_loaded), and what "Reload with this profile" answers (lmstudio_reload).
export const lmstudioLoaded: import("../lib/api").LmStudioLoaded = {
  base_url: "http://127.0.0.1:1235",
  differs: ["Context: asked for 65536; LM Studio reports 32768"],
};

export const lmstudioReloaded: import("../lib/api").ReloadOutcome = {
  profile: "qwen36-lmstudio",
  engine: "lmstudio",
  base_url: "http://127.0.0.1:1235",
  pid: null,
  command: ["POST", "http://127.0.0.1:1235/api/v1/models/load", "{\"context_length\":65536,\"echo_load_config\":true,\"model\":\"qwen3.6-35b-a3b\"}"],
  not_applied: [],
  note: "Unloaded qwen3.6-35b-a3b from LM Studio and loaded it again with this profile.",
};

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

// Your build (Builds page): `anvil build` on the reference PC (RTX 5090 32 GB, 128 GB RAM), 2026-11-30.
export const buildView: import("../lib/api").BuildView = {
  "version": "2026.11.30",
  "updated": "2026-11-30",
  "label": "community report",
  "note": "Every community figure below was read in the linked source and is what that person reported for their own setup; none of them were measured by Anvil, and none are promises for your PC. Rows marked as Anvil's reference PC are the owner's own runs (docs/RESULTS-exia.md). Engine builds, drivers, quants, context depth and test method differ between reports, so read them as ranges, not a leaderboard. Schema and sources: docs/BUILDS.md.",
  "machine": {
    "kind": "gpu",
    "memory_gb": 31.8427734375,
    "gpu_count": 1,
    "largest_gpu_gb": 31.8427734375,
    "ram_gb": 127.61200714111328
  },
  "matched": {
    "tier_id": "gpu-32gb",
    "exact": true,
    "reason": "32 GB matches the 32 GB GPU tier."
  },
  "tier": {
    "id": "gpu-32gb",
    "name": "32 GB GPU",
    "kind": "gpu",
    "memory_gb": 32.0,
    "typical": {
      "vram_gb": 32.0,
      "ram_gb": 64.0
    },
    "examples": [
      "RTX 5090"
    ],
    "summary": "The best models that fit one consumer GPU (27B to 33B dense at Q4 to Q6, 35B mixture-of-experts at Q4 or Q6) with long context. gpt-oss-120b and 80B coders run at 30 to 70 tok/s with experts in RAM; with 128 GB of RAM, 180B-class mixture-of-experts models load too.",
    "next": "dual-48gb",
    "reports": [
      {
        "model": "Qwen3.8 27B",
        "moe": false,
        "active_b": 27.8,
        "in_ranges": true,
        "hub_id": "qwen3.8-27b",
        "quant": "UD-Q4_K_XL",
        "context": 65536,
        "engine": "llama.cpp b11541",
        "flags": "-ngl 99 -fa on -c 65536 -np 4",
        "placement": "gpu",
        "setup": "Anvil reference PC: RTX 5090 32 GB, Ryzen 9 9950X3D, 128 GB DDR5, Windows 11",
        "decode_tps": 72.5,
        "prefill_tps": 3362.5,
        "test": "Anvil standard suite, thinking off: chat decode median; prefill at a 16K prompt, client side",
        "source_url": "https://github.com/LucianoAdonis/anvil/blob/main/docs/RESULTS-exia.md",
        "date": "2026-11-30",
        "verified": true,
        "note": "67.9 tok/s decode at a 16K prompt. 23.4 GB of VRAM in use, loaded in about 8 s.",
        "origin": "reference_pc"
      },
      {
        "model": "Qwen3.8 Flash Next",
        "moe": true,
        "active_b": 6.0,
        "in_ranges": true,
        "hub_id": "qwen3.8-flash-next",
        "quant": "UD-IQ4_XS (94 GB, 3 files)",
        "context": 65536,
        "engine": "llama.cpp b11541",
        "flags": "-ngl 99 --n-cpu-moe 35 -fa on -c 65536 -np 4 -b 4096 -ub 4096",
        "placement": "moe_offload",
        "setup": "Anvil reference PC: RTX 5090 32 GB, Ryzen 9 9950X3D, 128 GB DDR5, Windows 11",
        "decode_tps": 32.1,
        "prefill_tps": 1305.9,
        "test": "Anvil standard suite, thinking off: chat decode median; prefill at a 16K prompt, client side",
        "source_url": "https://github.com/LucianoAdonis/anvil/blob/main/docs/RESULTS-exia.md",
        "date": "2026-11-30",
        "verified": true,
        "note": "With the default batch (-ub 512) and --n-cpu-moe 38, prefill was 239 tok/s and decode 30.1. 27.5 GB of VRAM and about 76 GB of RAM in use.",
        "origin": "reference_pc"
      },
      {
        "model": "gpt-oss-20b",
        "moe": true,
        "active_b": 3.6,
        "in_ranges": true,
        "hub_id": "gpt-oss-20b",
        "quant": "MXFP4",
        "context": null,
        "engine": "llama.cpp llama-bench",
        "flags": "-b 4096 -ub 2048",
        "placement": "gpu",
        "setup": "RTX 5090 32 GB",
        "decode_tps": 282.51,
        "prefill_tps": 9848.38,
        "test": "pp2048 / tg128",
        "source_url": "https://github.com/ggml-org/llama.cpp/discussions/15396",
        "date": "2025-08",
        "verified": true,
        "note": "pp32768: 6290.76.",
        "origin": "community"
      },
      {
        "model": "Qwen3.5-35B-A3B",
        "moe": true,
        "active_b": 3.0,
        "in_ranges": true,
        "hub_id": null,
        "quant": "UD-Q4_K_XL",
        "context": 32768,
        "engine": "llama.cpp llama-bench",
        "flags": "-ngl 99 -fa 1, q8_0 KV",
        "placement": "gpu",
        "setup": "RTX 5090, Ryzen 9 9900X, CUDA 13.0",
        "decode_tps": 194.0,
        "prefill_tps": 6461.0,
        "test": "pp32768 / average generation",
        "source_url": "https://github.com/ggml-org/llama.cpp/discussions/19890",
        "date": "2026-02-25",
        "verified": true,
        "note": "pp512: 7026.",
        "origin": "community"
      },
      {
        "model": "gpt-oss-120b",
        "moe": true,
        "active_b": 5.1,
        "in_ranges": true,
        "hub_id": "gpt-oss-120b",
        "quant": "MXFP4",
        "context": null,
        "engine": "llama.cpp",
        "flags": "--n-cpu-moe 24",
        "placement": "moe_offload",
        "setup": "RTX 5090 32 GB, 64 GB DDR5-6000",
        "decode_tps": 36.2,
        "prefill_tps": null,
        "test": "generation, stock build",
        "source_url": "https://github.com/ggml-org/llama.cpp/issues/20757",
        "date": "2026-07",
        "verified": true,
        "note": "47.6 tok/s with an unmerged hot/cold expert experiment; the stock figure is the one to expect.",
        "origin": "community"
      },
      {
        "model": "gpt-oss-120b",
        "moe": true,
        "active_b": 5.1,
        "in_ranges": true,
        "hub_id": "gpt-oss-120b",
        "quant": "MXFP4",
        "context": 0,
        "engine": "llama.cpp",
        "flags": "--n-cpu-moe 21",
        "placement": "moe_offload",
        "setup": "RTX 5090 (from the official guide's tips)",
        "decode_tps": 30.0,
        "prefill_tps": null,
        "test": "about, at zero context",
        "source_url": "https://github.com/ggml-org/llama.cpp/discussions/15396",
        "date": "2025-08-18",
        "verified": true,
        "note": "A rounded figure from the guide, not a benchmark table.",
        "origin": "community"
      },
      {
        "model": "Qwen3-Coder-Next 80B-A3B",
        "moe": true,
        "active_b": 3.0,
        "in_ranges": true,
        "hub_id": "qwen3-coder-next",
        "quant": "MXFP4",
        "context": null,
        "engine": "llama.cpp",
        "flags": "--n-cpu-moe 24",
        "placement": "moe_offload",
        "setup": "RTX 5090 32 GB, 64 GB DDR5-6000",
        "decode_tps": 72.1,
        "prefill_tps": null,
        "test": "generation, stock build",
        "source_url": "https://github.com/ggml-org/llama.cpp/issues/20757",
        "date": "2026-07",
        "verified": true,
        "note": "About 91 tok/s with the same unmerged experiment.",
        "origin": "community"
      }
    ],
    "caveats": [
      {
        "text": "Windows can spill VRAM into shared system memory without an error once the card is nearly full; decode then slows sharply. Leave 1 to 2 GB free.",
        "source_url": "https://github.com/ggml-org/llama.cpp/issues/19480"
      },
      {
        "text": "Offloaded decode speed depends on RAM bandwidth and on how many expert layers stay on the GPU, so tune --n-cpu-moe until VRAM is nearly but not completely full.",
        "source_url": "https://github.com/ggml-org/llama.cpp/discussions/15396"
      }
    ]
  },
  "browsing": false,
  "budget": {
    "vram_bytes": 34190917632,
    "ram_bytes": 137022349312
  },
  "plan": {
    "full_gpu": {
      "model_id": "nanbeige4.3-33b",
      "name": "Nanbeige4.3 33B",
      "repo": "bartowski/Nanbeige_Nanbeige4.3-33B-GGUF",
      "quant": "Q4_K_M",
      "bytes": 20788825216,
      "file_bytes": [20788825216],
      "files": [
        "Nanbeige_Nanbeige4.3-33B-Q4_K_M.gguf"
      ],
      "fit": "fits",
      "gpu_share": 1.0,
      "score": 20.4,
      "params_b": 33.1,
      "active_params_b": null,
      "expected": {
        "decode_low": 72.5,
        "decode_high": 72.5,
        "prefill_low": 3362.5,
        "prefill_high": 3362.5,
        "basis": "tier_similar_placement",
        "label": "measured on Anvil's reference PC",
        "reports": [
          {
            "tier_id": "gpu-32gb",
            "model": "Qwen3.8 27B",
            "setup": "Anvil reference PC: RTX 5090 32 GB, Ryzen 9 9950X3D, 128 GB DDR5, Windows 11",
            "decode_tps": 72.5,
            "prefill_tps": 3362.5,
            "test": "Anvil standard suite, thinking off: chat decode median; prefill at a 16K prompt, client side",
            "source_url": "https://github.com/LucianoAdonis/anvil/blob/main/docs/RESULTS-exia.md",
            "date": "2026-11-30",
            "origin": "reference_pc"
          }
        ]
      },
      "notes": [],
      "downloaded": false
    },
    "offload": {
      "model_id": "qwen3.8-flash-next",
      "name": "Qwen3.8 Flash Next",
      "repo": "unsloth/Qwen3.8-Flash-Next-GGUF",
      "quant": "UD-Q4_K_XL",
      "bytes": 111334654778,
      "file_bytes": [10946618, 49720539552, 32803030176, 28800138432],
      "files": [
        "UD-Q4_K_XL/Qwen3.8-Flash-Next-UD-Q4_K_XL-00001-of-00004.gguf",
        "UD-Q4_K_XL/Qwen3.8-Flash-Next-UD-Q4_K_XL-00002-of-00004.gguf",
        "UD-Q4_K_XL/Qwen3.8-Flash-Next-UD-Q4_K_XL-00003-of-00004.gguf",
        "UD-Q4_K_XL/Qwen3.8-Flash-Next-UD-Q4_K_XL-00004-of-00004.gguf"
      ],
      "fit": "offload",
      "gpu_share": 0.30710040553120044,
      "score": 28.5,
      "params_b": 180.0,
      "active_params_b": 6.0,
      "expected": {
        "decode_low": 32.1,
        "decode_high": 32.1,
        "prefill_low": 1305.9,
        "prefill_high": 1305.9,
        "basis": "same_model_this_tier",
        "label": "measured on Anvil's reference PC",
        "reports": [
          {
            "tier_id": "gpu-32gb",
            "model": "Qwen3.8 Flash Next",
            "setup": "Anvil reference PC: RTX 5090 32 GB, Ryzen 9 9950X3D, 128 GB DDR5, Windows 11",
            "decode_tps": 32.1,
            "prefill_tps": 1305.9,
            "test": "Anvil standard suite, thinking off: chat decode median; prefill at a 16K prompt, client side",
            "source_url": "https://github.com/LucianoAdonis/anvil/blob/main/docs/RESULTS-exia.md",
            "date": "2026-11-30",
            "origin": "reference_pc"
          }
        ]
      },
      "notes": [
        "Mixture of experts: keep attention and as many expert layers on the GPU as fit, the rest in RAM (llama.cpp --n-cpu-moe N, raise N until it loads; LM Studio: force expert weights onto the CPU). About 31% of the file fits in GPU memory."
      ],
      "downloaded": false
    },
    "offload_is_step_up": true
  },
  "upgrade": {
    "tier": {
      "id": "dual-48gb",
      "name": "Two GPUs, 48 GB",
      "kind": "multi_gpu",
      "memory_gb": 48.0,
      "typical": {
        "vram_gb": 48.0,
        "ram_gb": 64.0
      },
      "examples": [
        "2x RTX 3090",
        "2x RTX 4090",
        "2x RX 7900 XTX"
      ],
      "summary": "70B dense models at Q4 run entirely in VRAM, at 13 to 32 tok/s depending on the split mode and the cards.",
      "next": null,
      "reports": [
        {
          "model": "Llama 3.3 70B",
          "moe": false,
          "active_b": 70.0,
          "in_ranges": true,
          "hub_id": "llama-3.3-70b",
          "quant": "Q4_K_M",
          "context": null,
          "engine": "llama.cpp b11741",
          "flags": "tensor split",
          "placement": "gpu",
          "setup": "2x RTX 3090 (290 W cap), PCIe Gen3 x16 each, no NVLink, Xeon E5-2680 v4, 62 GB RAM, Ubuntu 24.04",
          "decode_tps": 31.9,
          "prefill_tps": 763.0,
          "test": "generation / prompt",
          "source_url": "https://computingforgeeks.com/build-dual-rtx-3090-llm/",
          "date": "2026-10-19",
          "verified": true,
          "note": "Layer split on the same machine: 19.5 tok/s and 577 prefill. vLLM AWQ tensor parallel: 31.3 tok/s for one user, 148.8 total for eight.",
          "origin": "community"
        },
        {
          "model": "Llama 3.1 70B",
          "moe": false,
          "active_b": 70.0,
          "in_ranges": true,
          "hub_id": null,
          "quant": "Q4_K_M",
          "context": null,
          "engine": "llama.cpp llama-bench (ROCm 7.1.1)",
          "flags": "-ngl 99 -fa 1",
          "placement": "gpu",
          "setup": "2x RX 7900 XTX, Arch Linux",
          "decode_tps": 13.37,
          "prefill_tps": 341.41,
          "test": "pp512 / tg128",
          "source_url": "https://github.com/1337hero/rx7900xtx-llama-bench-rocm",
          "date": "2025",
          "verified": true,
          "note": "Default layer split.",
          "origin": "community"
        },
        {
          "model": "gpt-oss-120b",
          "moe": true,
          "active_b": 5.1,
          "in_ranges": true,
          "hub_id": "gpt-oss-120b",
          "quant": "MXFP4",
          "context": null,
          "engine": "llama.cpp llama-bench",
          "flags": "-ngl 24 --tensor-split 50/50 -ub 2048, no --n-cpu-moe",
          "placement": "layer_offload",
          "setup": "2x RTX 3090 (one on PCIe 3.0 x16, one eGPU on PCIe 3.0 x4), 384 GB DDR4",
          "decode_tps": 7.09,
          "prefill_tps": 544.36,
          "test": "pp2048 / tg128",
          "source_url": "https://gist.github.com/slewsys/da27a118587b6a50abe1218c55f215a0",
          "date": "2026",
          "verified": true,
          "note": "Naive layer offload over a slow eGPU link; expert offload would do better.",
          "origin": "community"
        }
      ],
      "caveats": [
        {
          "text": "Split mode matters: tensor split gave 31.9 tok/s and layer split 19.5 on the same two 3090s.",
          "source_url": "https://computingforgeeks.com/build-dual-rtx-3090-llm/"
        },
        {
          "text": "A PCIe x4 or eGPU link for the second card hurts.",
          "source_url": "https://gist.github.com/slewsys/da27a118587b6a50abe1218c55f215a0"
        }
      ]
    },
    "plan": {
      "full_gpu": {
        "model_id": "nanbeige4.3-33b",
        "name": "Nanbeige4.3 33B",
        "repo": "bartowski/Nanbeige_Nanbeige4.3-33B-GGUF",
        "quant": "Q8_0",
        "bytes": 35195128960,
        "files": [
          "Nanbeige_Nanbeige4.3-33B-Q8_0.gguf"
        ],
        "fit": "fits",
        "gpu_share": 1.0,
        "score": 20.4,
        "params_b": 33.1,
        "active_params_b": null,
        "expected": null,
        "notes": [],
        "downloaded": false
      },
      "offload": {
        "model_id": "qwen3.8-flash-next",
        "name": "Qwen3.8 Flash Next",
        "repo": "unsloth/Qwen3.8-Flash-Next-GGUF",
        "quant": "UD-Q4_K_XL",
        "bytes": 111334654778,
        "files": [
          "UD-Q4_K_XL/Qwen3.8-Flash-Next-UD-Q4_K_XL-00001-of-00004.gguf",
          "UD-Q4_K_XL/Qwen3.8-Flash-Next-UD-Q4_K_XL-00002-of-00004.gguf",
          "UD-Q4_K_XL/Qwen3.8-Flash-Next-UD-Q4_K_XL-00003-of-00004.gguf",
          "UD-Q4_K_XL/Qwen3.8-Flash-Next-UD-Q4_K_XL-00004-of-00004.gguf"
        ],
        "fit": "offload",
        "gpu_share": 0.4629251121743663,
        "score": 28.5,
        "params_b": 180.0,
        "active_params_b": 6.0,
        "expected": {
          "decode_low": 32.1,
          "decode_high": 32.1,
          "prefill_low": 1305.9,
          "prefill_high": 1305.9,
          "basis": "same_model_other_tier",
          "label": "measured on Anvil's reference PC",
          "reports": [
            {
              "tier_id": "gpu-32gb",
              "model": "Qwen3.8 Flash Next",
              "setup": "Anvil reference PC: RTX 5090 32 GB, Ryzen 9 9950X3D, 128 GB DDR5, Windows 11",
              "decode_tps": 32.1,
              "prefill_tps": 1305.9,
              "test": "Anvil standard suite, thinking off: chat decode median; prefill at a 16K prompt, client side",
              "source_url": "https://github.com/LucianoAdonis/anvil/blob/main/docs/RESULTS-exia.md",
              "date": "2026-11-30",
              "origin": "reference_pc"
            }
          ]
        },
        "notes": [
          "Mixture of experts: keep attention and as many expert layers on the GPU as fit, the rest in RAM (llama.cpp --n-cpu-moe N, raise N until it loads; LM Studio: force expert weights onto the CPU). About 46% of the file fits in GPU memory."
        ],
        "downloaded": false
      },
      "offload_is_step_up": true
    },
    "unlocks": [
      "Fully on the GPU: Nanbeige4.3 33B at Q8_0 instead of Q4_K_M."
    ]
  },
  "tiers": [
    {
      "id": "gpu-8gb",
      "name": "8 GB GPU",
      "kind": "gpu",
      "memory_gb": 8.0
    },
    {
      "id": "gpu-12gb",
      "name": "12 GB GPU",
      "kind": "gpu",
      "memory_gb": 12.0
    },
    {
      "id": "gpu-16gb",
      "name": "16 GB GPU",
      "kind": "gpu",
      "memory_gb": 16.0
    },
    {
      "id": "gpu-24gb",
      "name": "24 GB GPU",
      "kind": "gpu",
      "memory_gb": 24.0
    },
    {
      "id": "gpu-32gb",
      "name": "32 GB GPU",
      "kind": "gpu",
      "memory_gb": 32.0
    },
    {
      "id": "dual-48gb",
      "name": "Two GPUs, 48 GB",
      "kind": "multi_gpu",
      "memory_gb": 48.0
    },
    {
      "id": "cpu-64gb",
      "name": "CPU only, 64 GB RAM",
      "kind": "cpu",
      "memory_gb": 64.0
    },
    {
      "id": "cpu-128gb",
      "name": "CPU only, 128 GB RAM",
      "kind": "cpu",
      "memory_gb": 128.0
    },
    {
      "id": "apple-16gb",
      "name": "Apple Silicon, 16 GB",
      "kind": "apple",
      "memory_gb": 16.0
    },
    {
      "id": "apple-36gb",
      "name": "Apple Silicon, 36 GB",
      "kind": "apple",
      "memory_gb": 36.0
    },
    {
      "id": "apple-64gb",
      "name": "Apple Silicon, 64 GB",
      "kind": "apple",
      "memory_gb": 64.0
    },
    {
      "id": "apple-128gb",
      "name": "Apple Silicon, 128 GB",
      "kind": "apple",
      "memory_gb": 128.0
    },
    {
      "id": "strix-halo-128gb",
      "name": "AMD Strix Halo, 128 GB",
      "kind": "apu",
      "memory_gb": 128.0
    }
  ]
};

// Storage view captured with `anvil storage --json` on the reference PC (exia), user folder renamed.
export const storageView: StorageView = {
  "drives": [
    {
      "id": "disk1",
      "model": "KINGSTON SFYR2S2T0",
      "bus": "nvme",
      "media": "ssd",
      "size_bytes": 2048408248320,
      "volumes": [
        {
          "mount": "C:\\",
          "label": null,
          "total_bytes": 2047197835264,
          "free_bytes": 375565434880
        }
      ],
      "link": {
        "current_gen": 5,
        "current_width": 4,
        "max_gen": 5,
        "max_width": 4
      },
      "attachment": "cpu",
      "attachment_basis": "Likely CPU lanes: the controller sits directly on a root port of the CPU's root complex.",
      "chipset": null,
      "shares_uplink_with": [],
      "smr_suspected": false
    },
    {
      "id": "disk0",
      "model": "ST8000DM004-2U9188",
      "bus": "sata",
      "media": "hdd",
      "size_bytes": 8001563222016,
      "volumes": [
        {
          "mount": "D:\\",
          "label": "Nuevo vol",
          "total_bytes": 8001545039872,
          "free_bytes": 6329873747968
        }
      ],
      "link": null,
      "attachment": "chipset",
      "attachment_basis": "Likely chipset lanes: the path to the CPU passes through AMD Promontory 21 (600/800-series chipset) bridges.",
      "chipset": "AMD Promontory 21 (600/800-series chipset)",
      "shares_uplink_with": [
        "AMD USB 3.10 eXtensible Host Controller",
        "AMD USB 3.20 eXtensible Host Controller",
        "NVMe drive (CT4000T500SSD3)",
        "Qualcomm FastConnect 7800 Wi-Fi 7 High Band Simultaneous (HBS) Network Adapter",
        "Realtek PCIe 2.5GbE Family Controller",
        "Standard SATA AHCI Controller"
      ],
      "smr_suspected": true
    },
    {
      "id": "disk2",
      "model": "CT4000T500SSD3",
      "bus": "nvme",
      "media": "ssd",
      "size_bytes": 4000787030016,
      "volumes": [
        {
          "mount": "E:\\",
          "label": "Crucial T500 4TB",
          "total_bytes": 4000768323584,
          "free_bytes": 3733245685760
        }
      ],
      "link": {
        "current_gen": 4,
        "current_width": 4,
        "max_gen": 4,
        "max_width": 4
      },
      "attachment": "chipset",
      "attachment_basis": "Likely chipset lanes: the path to the CPU passes through AMD Promontory 21 (600/800-series chipset) bridges.",
      "chipset": "AMD Promontory 21 (600/800-series chipset)",
      "shares_uplink_with": [
        "AMD USB 3.10 eXtensible Host Controller",
        "AMD USB 3.20 eXtensible Host Controller",
        "Qualcomm FastConnect 7800 Wi-Fi 7 High Band Simultaneous (HBS) Network Adapter",
        "SATA controller (ST8000DM004-2U9188)",
        "Realtek PCIe 2.5GbE Family Controller",
        "Standard SATA AHCI Controller"
      ],
      "smr_suspected": false
    }
  ],
  "speeds": [
    {
      "drive_id": "disk1",
      "mount": "C:\\",
      "kind": "read",
      "bytes": 8589934592,
      "seconds": 0.829,
      "mb_per_s": 10359.6,
      "source": "Qwen3.8-Flash-Next-UD-IQ4_XS-00002-of-00003.gguf",
      "cache_bypassed": true,
      "at": "2026-11-30T15:24:11Z"
    },
    {
      "drive_id": "disk2",
      "mount": "E:\\",
      "kind": "read",
      "bytes": 1073741824,
      "seconds": 0.217,
      "mb_per_s": 4946.1,
      "source": "temporary file",
      "cache_bypassed": true,
      "at": "2026-11-30T15:22:14Z"
    },
    {
      "drive_id": "disk2",
      "mount": "E:\\",
      "kind": "write",
      "bytes": 1073741824,
      "seconds": 0.198,
      "mb_per_s": 5435.3,
      "source": "temporary file",
      "cache_bypassed": true,
      "at": "2026-11-30T15:22:14Z"
    },
    {
      "drive_id": "disk1",
      "mount": "C:\\",
      "kind": "write",
      "bytes": 1073741824,
      "seconds": 0.109,
      "mb_per_s": 9819.4,
      "source": "temporary file",
      "cache_bypassed": true,
      "at": "2026-11-30T15:22:10Z"
    }
  ],
  "advice": {
    "ranking": [
      {
        "drive_id": "disk1",
        "mount": "C:\\",
        "read_mbps": 10359.6,
        "measured": true,
        "load_s": 49.77462799647084,
        "eligible": true,
        "reason": "PCIe 5.0 x4, likely on CPU lanes, 375.6 GB free."
      },
      {
        "drive_id": "disk2",
        "mount": "E:\\",
        "read_mbps": 4946.1,
        "measured": true,
        "load_s": 59.67225592280667,
        "eligible": true,
        "reason": "PCIe 4.0 x4, likely behind the chipset, 3733.2 GB free."
      },
      {
        "drive_id": "disk0",
        "mount": "D:\\",
        "read_mbps": 180.0,
        "measured": false,
        "load_s": 561.1903596027053,
        "eligible": false,
        "reason": "Hard drive: loads take minutes."
      }
    ],
    "best": "disk1",
    "advice": [
      {
        "level": "good",
        "drive_id": "disk1",
        "title": "Keep models on C: (KINGSTON SFYR2S2T0)",
        "detail": "Fastest drive with room for the library: PCIe 5.0 x4, likely on CPU lanes, 375.6 GB free. Expected load of Qwen3.8-Flash-Next-UD-IQ4_XS.gguf: about 50 s (10360 MB/s read, measured)."
      },
      {
        "level": "warn",
        "drive_id": "disk0",
        "title": "Do not keep models on D: (ST8000DM004-2U9188)",
        "detail": "A hard drive reads about 150 to 250 MB/s: loading Qwen3.8-Flash-Next-UD-IQ4_XS.gguf would take about 9.4 min. This model is on public lists of shingled (SMR) drives, so long writes such as a model download can slow to a crawl. Use it for backups and archives."
      },
      {
        "level": "info",
        "drive_id": "disk2",
        "title": "E: (CT4000T500SSD3) likely shares the chipset uplink",
        "detail": "It reaches the CPU through the chipset's single link (PCIe 4.0 x4), shared with AMD USB 3.10 eXtensible Host Controller, AMD USB 3.20 eXtensible Host Controller, Qualcomm FastConnect 7800 Wi-Fi 7 High Band Simultaneous (HBS) Network Adapter, SATA controller (ST8000DM004-2U9188), Realtek PCIe 2.5GbE Family Controller, Standard SATA AHCI Controller. A big copy to or from those devices while a model loads slows the load. Generation speed is unaffected once the model is in memory."
      },
      {
        "level": "info",
        "drive_id": null,
        "title": "The drive changes load time, not generation speed",
        "detail": "Once a model fits in VRAM and RAM, tokens per second are the same from any drive. A second load of the same file is often faster because the OS cache still holds it."
      }
    ],
    "models": [
      {
        "name": "Qwen3.8-Flash-Next-UD-IQ4_XS.gguf",
        "bytes": 93682584224,
        "fits_memory": true,
        "loads": [
          {
            "drive_id": "disk1",
            "seconds": 49.77462799647084
          },
          {
            "drive_id": "disk2",
            "seconds": 59.67225592280667
          },
          {
            "drive_id": "disk0",
            "seconds": 561.1903596027053
          }
        ]
      },
      {
        "name": "Qwen3.6-35B-A3B-Q4_K_M.gguf",
        "bytes": 21166758016,
        "fits_memory": true,
        "loads": [
          {
            "drive_id": "disk1",
            "seconds": 11.246140516561558
          },
          {
            "drive_id": "disk2",
            "seconds": 13.482422713348821
          },
          {
            "drive_id": "disk0",
            "seconds": 126.79603835671497
          }
        ]
      },
      {
        "name": "Qwen3.8-27B-UD-Q5_K_XL.gguf",
        "bytes": 20673612704,
        "fits_memory": true,
        "loads": [
          {
            "drive_id": "disk1",
            "seconds": 10.984126774558963
          },
          {
            "drive_id": "disk2",
            "seconds": 13.168307838011536
          },
          {
            "drive_id": "disk0",
            "seconds": 123.8419311737198
          }
        ]
      }
    ],
    "move_plan": null,
    "move_plans": [
      {
        "from_mount": "C:\\",
        "to_drive_id": "disk2",
        "to_mount": "E:\\",
        "target_dir": "E:\\Anvil\\models",
        "bytes": 197332622464,
        "saves_s": -9.89762792633583,
        "steps": [
          "Stop every running engine and pause downloads, so no model file is open.",
          "Copy the library (197.3 GB) to the new folder, keeping the publisher/repo layout: robocopy \"C:\\Users\\me\\Anvil\\models\" \"E:\\Anvil\\models\" /E /COPY:DAT /R:1 /W:1",
          "In Settings, Models, add E:\\Anvil\\models as a model folder, then check the Models page lists every file from it.",
          "Open one model per engine and load it; use Hash on the Models page to compare a copy with its original if in doubt.",
          "To make it the library itself (where downloads go), copy the rest of the Anvil folder (profiles, results, settings.json) next to it, set ANVIL_HOME to E:\\Anvil and restart Anvil.",
          "Re-run Adopt and Link on the Models page: hard links cannot cross drives, so engine folders on the old drive need their own links or copies.",
          "Only after everything loads from the new drive, delete the old copies in C:\\Users\\me\\Anvil\\models yourself."
        ]
      }
    ]
  },
  "library_dir": "C:\\Users\\me\\Anvil\\models",
  "library_mount": "C:\\"
};

// Specialized models (Discover page): a frozen slice of data/specialized.json, fitted with the
// same rules as anvil-core library::specialized for the 32 GB GPU / 137 GB RAM machine above.
import type { FitLabel, SpecializedCategory, SpecializedEntry, SpecializedModel, SpecializedView } from "../lib/api";
import specializedSlice from "./specialized-fixture.json";

const FIT_ORDER: FitLabel[] = ["fits", "tight", "offload", "too_big"];

/** `catalog::fit_label`: file plus 20% in VRAM, file in VRAM, file in VRAM plus 70% of RAM. */
export function fileFit(bytes: number, vram: number, ram: number): FitLabel {
  if (vram > 0 && bytes * 6 <= 5 * vram) return "fits";
  if (bytes <= vram) return "tight";
  if (bytes * 10 <= vram * 10 + 7 * ram) return "offload";
  return "too_big";
}

/** `specialized::need_fit` for a stated memory need. */
export function needFit(need: number, cpuOk: boolean, vram: number, ram: number): FitLabel {
  if (vram > 0 && need <= vram) return "fits";
  if (vram > 0 && need <= vram * 1.2) return "tight";
  if ((cpuOk && need <= 0.7 * ram) || need <= vram + 0.7 * ram) return "offload";
  return "too_big";
}

/** Build what `specialized_models` returns (no filtering) from dataset rows. */
export function buildSpecializedView(
  data: { version: string; updated: string; categories: SpecializedCategory[]; models: SpecializedModel[] },
  vram: number,
  ram: number,
  downloaded: string[] = [],
): SpecializedView {
  const entries: SpecializedEntry[] = data.models.map((m) => {
    const options = m.downloads.map((d) => {
      const names = d.files.map((f) => f.path.split("/").pop()!.toLowerCase());
      return {
        label: d.label,
        bytes: d.bytes,
        fit: fileFit(d.bytes, vram, ram),
        downloadable: !d.gated && new Set(names).size === names.length,
        downloaded: downloaded.includes(`${m.id}/${d.label}`),
      };
    });
    const best = options.map((o) => o.fit).sort((a, b) => FIT_ORDER.indexOf(a) - FIT_ORDER.indexOf(b))[0] ?? "too_big";
    const fit = m.vram.gb != null ? needFit(m.vram.gb * 1e9, m.vram.cpu_ok, vram, ram) : best;
    return { model: m, fit, options };
  });
  const rank = (c: string) => data.categories.findIndex((x) => x.id === c);
  entries.sort((a, b) => rank(a.model.category) - rank(b.model.category)
    || (b.model.popularity.hf_downloads_30d ?? 0) - (a.model.popularity.hf_downloads_30d ?? 0)
    || a.model.name.localeCompare(b.model.name));
  return {
    entries,
    categories: data.categories,
    counts: data.categories.map((c) => [c.id, data.models.filter((m) => m.category === c.id).length] as [string, number]),
    version: data.version,
    updated: data.updated,
    vram_bytes: vram,
    ram_bytes: ram,
  };
}

export const specializedView: SpecializedView = buildSpecializedView(
  specializedSlice as unknown as Parameters<typeof buildSpecializedView>[0],
  32607 * 1_048_576,
  137_000_000_000,
  ["glm-ocr/Q8_0"],
);

// Engines added after the first four, as the Rust catalog describes them (engines/catalog.rs).
const moreInfo = (
  kind: CatalogEntry["info"]["kind"], name: string, monogram: string, color: string, tagline: string, license: string,
  platforms: ("windows" | "macos" | "linux")[], can_install: boolean, can_launch: boolean, also_called: string[], connect_note: string | null,
): CatalogEntry["info"] => ({
  kind, name, tagline, description: `${name} description`, website: `https://example.org/${kind}`, license, platforms, monogram, color,
  can_install, can_launch, also_called, connect_note,
});
const missing = (kind: CatalogEntry["info"]["kind"]) => ({ kind, installed: false, path: null });
const morePlan = (kind: CatalogEntry["info"]["kind"], extra: Partial<CatalogEntry["plan"]>): CatalogEntry["plan"] => ({
  kind, summary: `Install ${kind}`, official_url: `https://example.org/${kind}/download`, command: null, managed: false, ...extra,
});

export const moreCatalog: CatalogEntry[] = [
  {
    info: moreInfo("koboldcpp", "KoboldCpp", "KC", "#9a3412", "One executable with llama.cpp inside, a chat UI and KoboldAI and OpenAI APIs.", "AGPL-3.0", ["windows", "macos", "linux"], true, true, ["Kobold", "koboldcpp.exe", "KoboldAI API"], null),
    installation: { kind: "koboldcpp", installed: true, path: "C:/Users/me/Anvil/engines/koboldcpp/koboldcpp.exe" },
    plan: morePlan("koboldcpp", { managed: true, release: "LostRuins/koboldcpp" }), rank: null, reason: null,
  },
  {
    info: moreInfo("llamafile", "llamafile", "LF", "#be185d", "llama.cpp's server in one portable executable from Mozilla.", "Apache-2.0", ["windows", "macos", "linux"], true, true, ["Mozilla llamafile", "llama-server in one file"], null),
    installation: missing("llamafile"), plan: morePlan("llamafile", { managed: true, release: "mozilla-ai/llamafile" }), rank: null, reason: null,
  },
  {
    info: moreInfo("llamaswap", "llama-swap", "LS", "#0e7490", "A proxy that starts the right llama-server for each request and swaps models.", "MIT", ["windows", "macos", "linux"], true, true, ["model swapper", "router", "proxy"], null),
    installation: missing("llamaswap"), plan: morePlan("llamaswap", { managed: true, release: "mostlygeek/llama-swap" }), rank: null, reason: null,
  },
  {
    info: moreInfo("mlxlm", "MLX-LM", "MX", "#1f2937", "Apple's MLX models on Apple Silicon, served by mlx_lm.server.", "MIT", ["macos"], true, true, ["mlx_lm.server", "MLX"], null),
    installation: missing("mlxlm"), plan: morePlan("mlxlm", { summary: "MLX-LM runs on Apple Silicon Macs only." }), rank: null, reason: null,
  },
  {
    info: moreInfo("vllm", "vLLM", "VL", "#1d4ed8", "High-throughput serving for many users on Linux GPUs.", "Apache-2.0", ["linux"], false, false, ["inference server", "serving engine", "vllm serve"], "Detect and connect: start `vllm serve <model>` yourself (Linux or WSL2); Anvil finds it on port 8000."),
    installation: missing("vllm"), plan: morePlan("vllm", { manual: "uv pip install vllm --torch-backend=auto" }), rank: null, reason: null,
  },
  {
    info: moreInfo("sglang", "SGLang", "SG", "#7c3aed", "Fast serving runtime for large models on Linux GPUs.", "Apache-2.0", ["linux"], false, false, ["SGLang Runtime", "SRT", "sglang serve"], "Detect and connect: start `sglang serve <model>` yourself on Linux; Anvil finds it on port 30000."),
    installation: missing("sglang"), plan: morePlan("sglang", { manual: "uv pip install --prerelease=allow sglang" }), rank: null, reason: null,
  },
  {
    info: moreInfo("tabbyapi", "TabbyAPI", "TA", "#a16207", "ExLlamaV3 server for EXL3 quantized models.", "AGPL-3.0", ["windows", "linux"], false, false, ["tabbyAPI", "ExLlamaV3 server"], "Detect and connect: run its start script; Anvil finds it on port 5000. Add the api_key from api_tokens.yml in Settings."),
    installation: missing("tabbyapi"), plan: morePlan("tabbyapi", { manual: "git clone https://github.com/theroyallab/tabbyAPI && cd tabbyAPI && start.bat" }), rank: null, reason: null,
  },
  {
    info: moreInfo("textgen", "text-generation-webui", "TG", "#15803d", "The oobabooga web UI; its API answers when started with --api.", "AGPL-3.0", ["windows", "macos", "linux"], false, false, ["oobabooga", "ooba", "TextGen", "loader"], "Detect and connect: start it with --api; Anvil finds it on port 5000."),
    installation: missing("textgen"), plan: morePlan("textgen", { manual: "python server.py --api" }), rank: null, reason: null,
  },
  {
    info: moreInfo("jan", "Jan", "JN", "#2563eb", "Open-source desktop chat app with a Local API Server.", "Apache-2.0 (per its README)", ["windows", "macos", "linux"], true, false, ["Jan Local API Server", "jan serve"], "Detect and connect: in Jan, Settings, Local API Server, Start Server."),
    installation: missing("jan"), plan: morePlan("jan", { command: ["winget", "install", "--id", "Jan.Jan", "-e", "--scope", "user"] }), rank: null, reason: null,
  },
  {
    info: moreInfo("localai", "LocalAI", "LA", "#0369a1", "Many backends (llama.cpp, whisper, diffusers) behind one OpenAI-compatible API.", "MIT", ["windows", "macos", "linux"], true, false, ["local-ai"], "Detect and connect: start `local-ai run`; Anvil finds it on port 8080."),
    installation: missing("localai"), plan: morePlan("localai", { command: ["powershell", "-NoProfile", "-Command", "irm https://localai.io/install.ps1 | iex"] }), rank: null, reason: null,
  },
  {
    info: moreInfo("lemonade", "Lemonade Server", "LE", "#ca8a04", "AMD's local server for Radeon GPUs and Ryzen AI.", "Apache-2.0", ["windows", "macos", "linux"], true, false, ["Lemonade", "lemond", "Lemonade SDK"], "Detect and connect: it runs as a service after install; Anvil finds it on port 13305."),
    installation: missing("lemonade"), plan: morePlan("lemonade", { command: ["winget", "install", "--id", "AMD.LemonadeServer", "-e"] }), rank: null, reason: null,
  },
  {
    info: moreInfo("gpt4all", "GPT4All", "G4", "#059669", "Nomic's desktop chat app with an optional local API server.", "MIT", ["windows", "macos", "linux"], true, false, ["GPT4All API server"], "Detect and connect: Settings, Application, Advanced, Enable Local API Server."),
    installation: missing("gpt4all"), plan: morePlan("gpt4all", { command: ["winget", "install", "--id", "nomic.gpt4all", "-e"] }), rank: null, reason: null,
  },
  {
    info: moreInfo("msty", "Msty Studio", "MS", "#6d28d9", "Desktop app whose Local AI service speaks Ollama's API.", "Proprietary (free to use)", ["windows", "macos"], false, false, ["Msty", "Msty Local AI"], "Detect and connect: start Msty Studio; Anvil finds its Local AI service on port 11964."),
    installation: missing("msty"), plan: morePlan("msty", {}), rank: null, reason: null,
  },
  {
    info: {
      ...moreInfo("basalt", "Basalt", "BA", "#44403c", "Fast server for NVIDIA RTX 50 (Blackwell) cards only; a Strata fork.", "MIT", ["windows", "linux"], false, false, ["basalt serve", "basaltllm", ".basalt packs"], "Detect and connect: start `basalt serve --config basalt_config.json` yourself on an RTX 50 card; Anvil finds it on port 8080."),
    },
    installation: missing("basalt"), plan: morePlan("basalt", { manual: "uv sync && bin/basalt doctor && bin/basalt serve --config basalt_config.json" }), rank: null, reason: null,
  },
  {
    info: moreInfo("magnitude", "Magnitude", "MG", "#0369a1", "Runs models bigger than your memory by spreading them over GPU, RAM and SSD.", "Apache-2.0", ["windows", "macos", "linux"], false, false, ["magnitude serve", "expert streaming", "SSD offload"], "Detect and connect: open the Magnitude app, or run `magnitude serve`; Anvil finds it on port 10100."),
    installation: missing("magnitude"), plan: morePlan("magnitude", { manual: "irm https://magnitude.dev/install.ps1 | iex" }), rank: null, reason: null,
  },
];

/** Servers found on local ports, for the added engines. */
export const moreEngines: EngineStatus[] = [
  {
    kind: "koboldcpp",
    base_url: "http://127.0.0.1:5001",
    running: true,
    version: "1.125.1",
    models: [{ id: "koboldcpp/Qwen3-8B-Q4_K_M", loaded: true, context_length: null, quantization: null, embedding: false }],
    note: null,
  },
];
// Optimize page: a real `optimize_setup` answer (four subagents on LM Studio, Qwen3.6 35B A3B on
// the RTX 5090), generated by anvil-core, and a prompt library with custom options and one prompt.
import type { PromptLibrary, Recommendation } from "../lib/api";
import optimizeSlice from "./optimize-fixture.json";

export const recommendation = optimizeSlice as unknown as Recommendation;

export const promptLibrary: PromptLibrary = {
  options: {
    goal: ["review pull requests overnight with 4 agents"],
    tools: ["my menu-reading pipeline"],
    constraints: ["no cloud calls from the agents"],
  },
  saved: [
    {
      id: "p1",
      name: "Why is Strata slower with 4 agents?",
      template: "multi-agent",
      created_at: "2026-11-29T18:00:00Z",
      markdown: "# Tune settings for multiple agents\n\nI'm running **qwen3.6-35b-a3b** in **Strata 0.2.21**.",
    },
  ],
};

import type { Preflight } from "../lib/api";

export const preflight: Preflight = {
  summary: "1 program will likely change the results. Close it before benchmarking.",
  total_cpu_pct: 120,
  other_vram_bytes: 9_000_000_000,
  findings: [
    { pid: 101, name: "LOP-Win64-Shipping.exe", kind: "game", cpu_pct: 35, ram_bytes: 6_442_450_944, vram_bytes: 8_589_934_592, reason: "A game holds GPU memory and GPU time; close it for a clean test.", impact: "high" },
    { pid: 202, name: "chrome.exe", kind: "browser", cpu_pct: 4, ram_bytes: 6_120_000_000, vram_bytes: 322_122_547, reason: "Holds 5.7 GB of RAM, less room for offloaded layers.", impact: "medium" },
  ],
};

// Newcomer and power-user layer (uxApi in src/lib/api.ts).
export const commandImport: import("../lib/api").CommandImport = {
  profile: {
    name: "Qwen3.5-9B-Q4_K_M", engine: "llamacpp", model: "/home/me/models/Qwen3.5-9B-Q4_K_M.gguf", context: 16384, parallel: 2, gpu_layers: 99,
    flash_attention: true, thinking: "default", port: 8080, own_server: true, args: ["--no-warmup", "-ctxcp", "8"],
  },
  notes: [
    "2 slots share 32768 tokens of context, so each one gets 16384.",
    "It keeps a server of its own, at the address the command uses. Turn off Own server to load it into Anvil's llama.cpp router instead.",
  ],
  problems: [],
};
export const swapImport: import("../lib/api").TextImport = {
  config: true,
  found: [
    { profile: { name: "gemma-4-12b", engine: "llamacpp", model: "/home/me/models/gemma-4-12b-it-Q4_K_M.gguf", context: 65536, parallel: "auto", gpu_layers: 99, thinking: "default", args: ["--alias", "gemma"] }, notes: [], problems: [] },
    {
      profile: { name: "qwen3.5-9b", engine: "llamacpp", model: "/home/me/models/Qwen3.5-9B-Q4_K_M.gguf", context: 16384, parallel: 2, gpu_layers: 99, thinking: "default", args: ["--alias", "qwen3.5:9b,coder"] },
      notes: ["2 slots share 32768 tokens of context, so each one gets 16384."], problems: [],
    },
    {
      profile: { name: "qwen36-lmstudio", engine: "llamacpp", model: "/home/me/models/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", context: 32768, parallel: "auto", gpu_layers: "auto", thinking: "default" },
      notes: [], problems: [],
    },
    {
      profile: { name: "draft", engine: "llamacpp", model: "", context: "auto", parallel: "auto", gpu_layers: "auto", thinking: "default" },
      notes: ["-hf org/repo downloads the model from Hugging Face. Download it on the Models page, then use that file as the model."], problems: ["model is required"],
    },
  ],
  notes: ["Skipped whisper: it runs docker, not llama-server", "Not carried over from llama-swap: groups, ttl."],
};
export const argsPreview: import("../lib/api").ArgsPreview = {
  parsed: ["--mlock"],
  parse_error: null,
  command: {
    program: "C:/Users/me/Anvil/engines/llamacpp/b11541/llama-server.exe",
    args: ["-m", "C:/models/q.gguf", "-c", "32768", "-np", "1", "-ngl", "all", "--host", "127.0.0.1", "--port", "8080", "--jinja", "--reasoning-budget", "0", "--mlock"],
    env: [["CUDA_VISIBLE_DEVICES", "0"]],
    line: "C:/Users/me/Anvil/engines/llamacpp/b11541/llama-server.exe -m C:/models/q.gguf -c 32768 -np 1 -ngl all --host 127.0.0.1 --port 8080 --jinja --reasoning-budget 0 --mlock",
    warnings: [],
    errors: [],
  },
};

export const importPlan: import("../lib/api").ImportPlan = {
  exported_at: "2026-11-30T10:00:00Z",
  anvil_version: "0.3.0",
  profiles: [
    { name: "qwen36-lmstudio", engine: "LM Studio", status: "changed", problems: [] },
    { name: "coder-llamacpp", engine: "llama.cpp", status: "new", problems: [], env: ["CUDA_VISIBLE_DEVICES"], args: ["--no-warmup"], runs_changed: true },
    { name: "broken", engine: "Ollama", status: "invalid", problems: ["parallel must be between 1 and 64"] },
  ],
  has_settings: true,
  settings_changes: ["theme", "ports"],
};

export const footprint: import("../lib/api").Footprint = {
  home: "C:/Users/me/Anvil",
  source: "default",
  total_bytes: 23_480_000_000,
  entries: [
    { name: "settings.json", purpose: "Your settings.", exists: true, bytes: 612, user_data: true },
    { name: "profiles/", purpose: "Engine profiles, one TOML file each.", exists: true, bytes: 1_840, user_data: true },
    { name: "results/", purpose: "Benchmark results, one JSON file each.", exists: true, bytes: 412_000, user_data: true },
    { name: "capabilities/", purpose: "Measured engine capabilities.", exists: true, bytes: 9_200, user_data: false },
    { name: "models/", purpose: "The model library: GGUF files you downloaded through Anvil.", exists: true, bytes: 23_000_000_000, user_data: true },
    { name: "engines/", purpose: "Engines Anvil installed itself (llama.cpp builds, the Strata installer).", exists: true, bytes: 455_000_000, user_data: false },
    { name: "logs/", purpose: "Anvil's log, crash notes and the console of engines it started.", exists: true, bytes: 2_100_000, user_data: false },
    { name: "hub/", purpose: "Cached model lists, news and engine listings.", exists: true, bytes: 310_000, user_data: false },
    { name: "exports/", purpose: "Files you exported from Settings.", exists: false, bytes: 0, user_data: true },
    { name: "downloads.json", purpose: "The download queue, so downloads resume after a restart.", exists: true, bytes: 1_200, user_data: false },
    { name: "hashes.json", purpose: "SHA-256 checksums of model files, so they are not hashed twice.", exists: true, bytes: 900, user_data: false },
    { name: "storage-speed.json", purpose: "Results of drive speed tests you ran.", exists: false, bytes: 0, user_data: false },
  ],
};

// Engine presence, endpoint keys and model operations (engineOpsApi).
import type { EndpointKeyEntry, EngineLocalModel, PresenceView, RunPlan } from "../lib/api";

/** LM Studio with its window closed and its server still up with no model (the owner's case),
 * and llama.cpp serving a model. */
export const presence: PresenceView = {
  engines: [
    {
      kind: "lmstudio", base_url: "http://127.0.0.1:1234", app: "background", server: "no_model", loaded: [], available: 3, version: null,
      label: "Server on, no model", tone: "idle",
      detail: "The LM Studio window is closed, but the app keeps running in the background (tray). The LM Studio server answers at http://127.0.0.1:1234 but no model is loaded (3 on disk). Load one before chatting or benchmarking.",
    },
    {
      kind: "llamacpp", base_url: "http://127.0.0.1:8080", app: "headless", server: "model_loaded", loaded: [{ id: "local-coder", context_length: 65536 }], available: 0, version: "b11541",
      label: "Model loaded", tone: "ok",
      detail: "llama.cpp runs as a background service with no window. llama.cpp is serving local-coder at http://127.0.0.1:8080.",
    },
  ],
  summary: "llama.cpp: local-coder · 1 idle server",
};

export const endpointKeys: EndpointKeyEntry[] = [];

export const lmsLocalModels: EngineLocalModel[] = [
  { id: "qwen3.6-35b-a3b", name: "Qwen3.6 35B A3B", size_bytes: 22_066_041_088, loaded: false, loaded_as: null, quantization: "Q4_K_M", context_length: 262144, file_name: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", embedding: false },
  { id: "gemma-3-4b", name: "Gemma 3 4B", size_bytes: 3_000_000_000, loaded: false, loaded_as: null, quantization: "Q4_K_M", context_length: 131072, file_name: "gemma-3-4b-Q4_K_M.gguf", embedding: false },
];

export const ollamaLocalModels: EngineLocalModel[] = [
  { id: "qwen3:4b", name: "qwen3:4b", size_bytes: 2_500_000_000, loaded: true, loaded_as: "qwen3:4b", quantization: "Q4_K_M", context_length: 8192, file_name: null, embedding: false },
];

// ---- MLX-LM on an Apple Silicon Mac (docs/MLX.md); the preview shows these with `?mac` ----
import type { CatalogEntry as MlxCatalogEntry, EngineStatus as MlxEngineStatus, HardwareInfo as MlxHardware, MlxDownloadPlan, MlxSuggestionEntry } from "../lib/api";

export const hardwareMac: MlxHardware = {
  os: "macOS",
  os_version: "26.1",
  cpu_brand: "Apple M4 Pro",
  cpu_cores: 14,
  cpu_threads: 14,
  ram_total_bytes: 48 * 1024 ** 3,
  ram_available_bytes: 30 * 1024 ** 3,
  gpus: [{ name: "Apple M4 Pro", vendor: "apple", vram_total_mb: 36_864, vram_used_mb: null, driver: null, utilization_pct: null, temperature_c: null }],
  disks: [{ name: "Macintosh HD", mount: "/", kind: "SSD", total_bytes: 1_000_000_000_000, available_bytes: 420_000_000_000 }],
};

export const hardwareAdviceMac: HardwareAdvice = {
  details: {
    board: null,
    memory: [{ slot: "Unified memory", size_bytes: 48 * 1024 ** 3, kind: "LPDDR5", rated_mts: null, configured_mts: null, profile_mts: null, manufacturer: "Hynix", part: null }],
    memory_slots: null,
    memory_max_bytes: 48 * 1024 ** 3,
    soldered_memory: true,
    power: { plan: null, plan_name: null, on_battery: false, low_power_mode: false },
  },
  suggestions: [
    {
      rule: "all_good", part: "gpu", level: "good", title: "Nothing here holds your models back",
      observed: "Qwen3-1.7B-4bit (0.9 GB) fits in GPU memory, and memory and power settings look right.",
      action: "No upgrade needed for the models you have.",
      effect: "A drive change would only shorten load times, not speed up generation.",
      evidence: "measured", source: "2026-11-28, reference PC: a 22.85 GB model loaded in 11.8 s from a CPU-attached Gen5 drive and 14.0 s from a chipset Gen4 drive, and generated at the same speed.",
      confidence: "high", next_check: null,
    },
  ],
  largest_model: ["Qwen3-1.7B-4bit", 938_000_000],
};

export const MLX_FOLDER = "/Users/me/Anvil/models/mlx/mlx-community/Qwen3-1.7B-4bit";

export const mlxLocalModels: EngineLocalModel[] = [
  { id: MLX_FOLDER, name: "mlx-community/Qwen3-1.7B-4bit", size_bytes: 984_014_117, loaded: true, loaded_as: null, quantization: "4-bit (4.5 bpw)", context_length: null, file_name: null, embedding: false },
  { id: "/Users/me/Anvil/models/mlx/mlx-community/Qwen3.5-9B-4bit", name: "mlx-community/Qwen3.5-9B-4bit", size_bytes: 5_977_071_733, loaded: false, loaded_as: null, quantization: "4-bit (4.5 bpw)", context_length: null, file_name: null, embedding: false },
];

/** MLX-LM installed with uv, as the catalog reports it on a Mac. */
export const mlxCatalogMac: MlxCatalogEntry = {
  info: {
    kind: "mlxlm", name: "MLX-LM", tagline: "Apple's MLX models on Apple Silicon, served by mlx_lm.server.", description: "MLX-LM description",
    website: "https://github.com/ml-explore/mlx-lm", license: "MIT", platforms: ["macos"], monogram: "MX", color: "#1f2937",
    can_install: true, can_launch: true, also_called: ["mlx_lm.server", "MLX"], connect_note: null,
  },
  installation: { kind: "mlxlm", installed: true, path: "/Users/me/.local/bin/mlx_lm.server" },
  plan: {
    kind: "mlxlm", official_url: "https://github.com/ml-explore/mlx-lm", managed: false,
    summary: "Install MLX-LM with uv in its own environment, for this user only (uv downloads Python 3.12 if it is missing). mlx_lm.server lands in ~/.local/bin.",
    command: ["/Users/me/.local/bin/uv", "tool", "install", "--python", "3.12", "mlx-lm"],
    notes: ["Python 3.13.1 at /opt/homebrew/bin/python3.13", "uv: /Users/me/.local/bin/uv", "pipx: not found", "Homebrew: /opt/homebrew/bin/brew"],
  },
  rank: 2, reason: "Apple's own MLX engine; serves MLX models on Apple Silicon.",
};

/** The same card before the install. */
export const mlxCatalogMacMissing: MlxCatalogEntry = { ...mlxCatalogMac, installation: { kind: "mlxlm", installed: false, path: null } };

export const mlxEngine: MlxEngineStatus = {
  kind: "mlxlm", base_url: "http://127.0.0.1:8090", running: true, version: null,
  models: [{ id: MLX_FOLDER, loaded: true, context_length: null, quantization: null, embedding: false }],
  note: "MLX-LM (mlx_lm.server)",
};

export const mlxSuggestions: MlxSuggestionEntry[] = [
  {
    suggestion: { id: "qwen3-1.7b-4bit", hub_id: null, name: "Qwen3 1.7B", repo: "mlx-community/Qwen3-1.7B-4bit", label: "4bit", bits: 4, bits_per_weight: 4.5, bytes: 984_014_117, thinking: "hybrid", summary: "About 1 GB: the quickest way to check that MLX works on this Mac." },
    fit: "fits", downloaded: true, partial: false, path: MLX_FOLDER,
  },
  {
    suggestion: { id: "qwen3.5-9b-mlx-4bit", hub_id: "qwen3.5-9b", name: "Qwen3.5 9B", repo: "mlx-community/Qwen3.5-9B-4bit", label: "4bit", bits: 4, bits_per_weight: 4.5, bytes: 5_977_071_733, thinking: "hybrid", summary: "" },
    fit: "fits", downloaded: false, partial: false, path: null,
  },
  {
    suggestion: { id: "gpt-oss-20b-mlx-mxfp4", hub_id: "gpt-oss-20b", name: "gpt-oss 20B", repo: "mlx-community/gpt-oss-20b-MXFP4-Q8", label: "MXFP4", bits: 4, bits_per_weight: 4.25, bytes: 12_104_216_673, thinking: "effort", summary: "" },
    fit: "fits", downloaded: false, partial: false, path: null,
  },
  {
    suggestion: { id: "qwen3.6-35b-a3b-mlx-8bit", hub_id: "qwen3.6-35b-a3b", name: "Qwen3.6 35B A3B", repo: "mlx-community/Qwen3.6-35B-A3B-8bit", label: "8bit", bits: 8, bits_per_weight: 8.5, bytes: 37_748_366_424, thinking: "hybrid", summary: "" },
    fit: "too_big", downloaded: false, partial: false, path: null,
  },
];

export const mlxDownloadPlan: MlxDownloadPlan = {
  repo: "mlx-community/Qwen3.5-9B-4bit", dest: "/Users/me/Anvil/models/mlx/mlx-community/Qwen3.5-9B-4bit", files: 12, bytes: 5_977_071_733, skipped: 0,
  quantization: "4-bit (4.5 bpw)", fit: "fits", queued: [],
};

export const runPlan: RunPlan = {
  engine: "lmstudio", model: "qwen3.6-35b-a3b", steps: ["lms load qwen3.6-35b-a3b -y"], reason: "LM Studio already has this model in its library",
};

// ---- Chat page: saved chats, folders and memories ----
import type { ChatLibrary, ChatSummary, SavedChat } from "../lib/api";

export const chatReplyMarkdown = [
  "Here is how the two compare on this machine:",
  "",
  "| Setting | KV cache | Decode tok/s |",
  "|---|---|---:|",
  "| f16 | 6.0 GB | 212.4 |",
  "| q8_0 | 3.2 GB | 209.8 |",
  "",
  "1. **q8_0** halves the cache with no quality loss you can measure.",
  "2. Use the saved memory for a [longer context](https://github.com/ggml-org/llama.cpp).",
  "",
  "```python",
  "def kv_bytes(ctx: int, layers: int, heads: int, dim: int, bytes_per: float = 1.0) -> float:",
  "    # keys and values, every layer",
  "    return 2 * ctx * layers * heads * dim * bytes_per",
  "```",
].join("\n");

export const chatLibrary: ChatLibrary = {
  folders: [
    { id: "f-work", name: "Work", settings: { system_prompt: "Answer briefly. Cite file names.", model: "qwen3.6-35b-a3b", thinking: "off" }, created_at: "2026-11-20T09:00:00.000Z" },
    { id: "f-home", name: "Home lab", settings: {}, created_at: "2026-11-21T09:00:00.000Z" },
  ],
  memories: [
    { id: "m-os", text: "I use Windows 11 and PowerShell.", folder_id: null, enabled: true, created_at: "2026-11-20T09:00:00.000Z", updated_at: "2026-11-20T09:00:00.000Z" },
    { id: "m-gpu", text: "My GPU is an RTX 5090 with 32 GB of VRAM.", folder_id: "f-work", enabled: true, created_at: "2026-11-20T09:00:00.000Z", updated_at: "2026-11-20T09:00:00.000Z" },
    { id: "m-old", text: "Prefer Python examples.", folder_id: null, enabled: false, created_at: "2026-11-20T09:00:00.000Z", updated_at: "2026-11-20T09:00:00.000Z" },
  ],
};

export const savedChats: SavedChat[] = [
  {
    id: "c-kv", title: "KV cache: f16 or q8_0?", folder_id: "f-work", pinned: true, created_at: "2026-11-30T08:00:00.000Z", updated_at: "2026-11-30T08:05:00.000Z", settings: { suggestions: true },
    messages: [
      { id: "u1", role: "user", content: "Should I quantize the KV cache to q8_0 for a 64K context?", reasoning: "", attachments: [], model: null, stats: null, error: null, created_at: "2026-11-30T08:00:00.000Z" },
      { id: "a1", role: "assistant", content: chatReplyMarkdown, reasoning: "", attachments: [], model: "qwen3.6-35b-a3b", stats: { ttft_s: 0.09, seconds: 2.1, completion_tokens: 182, tokens_per_s: 211.7, finish_reason: "stop" }, error: null, created_at: "2026-11-30T08:00:02.000Z", suggestions: ["Show me the numbers for a 128K context", "Does q4_0 hurt quality?", "How do I set this in LM Studio?"] },
    ],
  },
  {
    id: "c-gguf", title: "Parse a GGUF header", folder_id: null, pinned: false, created_at: "2026-11-29T15:00:00.000Z", updated_at: "2026-11-29T15:10:00.000Z", settings: { temperature: 0.2 },
    messages: [
      { id: "u2", role: "user", content: "Write a Python function that parses a GGUF header.", reasoning: "", attachments: [], model: null, stats: null, error: null, created_at: "2026-11-29T15:00:00.000Z" },
      { id: "a2", role: "assistant", content: "```python\nimport struct\n\ndef header(path):\n    with open(path, 'rb') as f:\n        magic, version = struct.unpack('<4sI', f.read(8))\n    return magic, version\n```", reasoning: "", attachments: [], model: "local-coder", stats: { ttft_s: 0.05, seconds: 1.0, completion_tokens: 60, tokens_per_s: 98.3, finish_reason: "stop" }, error: null, created_at: "2026-11-29T15:00:01.000Z" },
    ],
  },
  {
    id: "c-lab", title: "Fan curve for the lab box", folder_id: "f-home", pinned: false, created_at: "2026-11-27T10:00:00.000Z", updated_at: "2026-11-27T10:20:00.000Z", settings: {},
    messages: [
      { id: "u3", role: "user", content: "What fan curve keeps the GPU under 70 C during long benchmarks?", reasoning: "", attachments: [], model: null, stats: null, error: null, created_at: "2026-11-27T10:00:00.000Z" },
    ],
  },
];

export function chatSummary(c: SavedChat): ChatSummary {
  return { id: c.id, title: c.title, folder_id: c.folder_id, pinned: c.pinned, created_at: c.created_at, updated_at: c.updated_at, messages: c.messages.length, model: c.messages.map((m) => m.model).filter(Boolean).pop() ?? null, snippet: null };
}

export const chatSummaries: ChatSummary[] = savedChats.map(chatSummary);

// Built-in default profiles: the real anvil-core table (defaults-fixture.json is written by
// `ANVIL_WRITE_FIXTURES=1 cargo test -p anvil-core defaults`, and that test fails when it is stale).
import type { DefaultsView, ProfileEffect } from "../lib/api";
import defaultsSlice from "./defaults-fixture.json";

export const defaultsView: DefaultsView = {
  ...(defaultsSlice as unknown as Omit<DefaultsView, "status">),
  status: (defaultsSlice as unknown as Omit<DefaultsView, "status">).defaults.map((d) => ({
    id: d.id,
    hidden: d.id === "ollama-low-memory",
    copy: d.id === "lmstudio-agents-x4" ? "lmstudio-agents-x4" : null,
    changed: false,
  })),
};

export const profileEffect: ProfileEffect = {
  command: {
    program: "lms",
    args: ["load", "qwen3.6-35b-a3b", "--context-length", "131072", "--parallel", "4", "--gpu", "max", "--identifier", "lmstudio-agents-x4", "-y"],
    env: [],
    line: "lms load qwen3.6-35b-a3b --context-length 131072 --parallel 4 --gpu max --identifier lmstudio-agents-x4 -y",
    warnings: [],
    errors: [],
    load_note: "lms load, not the REST API: only lms load takes 4 parallel slots and GPU offload max.",
  },
  request: { reasoning_effort: "none", chat_template_kwargs: { enable_thinking: false } },
  fit: { kv_cache_bytes: 3_221_225_472, total_bytes: 26_394_967_296, verdict: "fits_vram", gpu_fraction: 1 },
  model_file: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf",
  tradeoff: "4 slots: more output in total, but each turn is slower and the context is split 4 ways (32K each).",
};

// Tools page and tool calls (toolsApi): the bundled catalog with three servers enabled.
import toolsCatalog from "../../data/tools.json";
import type { LoopEvent, McpClientConfig, McpTestReport, SkillsView, ToolPrereq, ToolsView } from "../lib/api";

export const toolsView: ToolsView = {
  revision: "fixture-tools",
  network: { fetch: "internet", filesystem: "local", time: "local", "brave-search": "cloud" },
  catalog: toolsCatalog as unknown as ToolsView["catalog"],
  config: {
    schema: "anvil-tools-config/1",
    servers: [
      { id: "fetch", enabled: true, env: {}, dirs: [], file: null, extra_args: [], auto_approve: [], custom: null },
      { id: "filesystem", enabled: true, env: {}, dirs: ["C:/Users/you/Documents/notes"], file: null, extra_args: [], auto_approve: ["read_text_file"], custom: null },
      { id: "time", enabled: true, env: {}, dirs: [], file: null, extra_args: [], auto_approve: [], custom: null },
      { id: "brave-search", enabled: false, env: {}, dirs: [], file: null, extra_args: [], auto_approve: [], custom: null },
    ],
  },
  home: "C:/Users/you/Anvil",
  problems: { fetch: [], filesystem: [], time: [], "brave-search": ["Set BRAVE_API_KEY (Brave Search API key.)."] },
};

export const toolPrereqs: ToolPrereq[] = [
  { program: "node", label: "Node.js (npx)", found: true, path: "C:/Program Files/nodejs/node.exe", version: "v26.7.0", install_url: "https://nodejs.org/en/download" },
  { program: "uvx", label: "uv (uvx)", found: true, path: "C:/Users/you/.local/bin/uvx.exe", version: "uvx 0.13.1", install_url: "https://docs.astral.sh/uv/getting-started/installation/" },
  { program: "docker", label: "Docker", found: true, path: "C:/Program Files/Docker/Docker/resources/bin/docker.exe", version: "Docker version 29.8.2", install_url: "https://docs.docker.com/get-started/get-docker/" },
  { program: "python", label: "Python", found: true, path: "C:/Python314/python.exe", version: "Python 3.14.0", install_url: "https://www.python.org/downloads/" },
  { program: "deno", label: "Deno", found: false, path: null, version: null, install_url: "https://docs.deno.com/runtime/getting_started/installation/" },
];

// Measured on the reference PC (cargo test -p anvil-core --test mcp_real -- --ignored).
export const toolTestReport: McpTestReport = {
  approval: ["local_read", "local_read", "local_read"],
  id: "time",
  command: "uvx mcp-server-time",
  ok: true,
  server: { protocol: "2026-07-28", name: "mcp-time", version: "1.27.0", instructions: null },
  tools: [
    { name: "get_current_time", title: null, description: "Get current time in a specific timezones", input_schema: { type: "object" }, hints: { read_only: null, destructive: null, idempotent: null, open_world: null } },
    { name: "convert_time", title: null, description: "Convert time between timezones", input_schema: { type: "object" }, hints: { read_only: null, destructive: null, idempotent: null, open_world: null } },
    { name: "get_time_ago", title: null, description: "How long ago a time was", input_schema: { type: "object" }, hints: { read_only: null, destructive: null, idempotent: null, open_world: null } },
  ],
  error: null,
  stderr: [],
  seconds: 4.1,
};

export const lmStudioMcp: McpClientConfig = {
  client: "lm-studio",
  title: "MCP tools for LM Studio",
  files: [{
    path_hint: "~/.lmstudio/mcp.json",
    language: "json",
    content: JSON.stringify({ mcpServers: {
      fetch: { command: "uvx", args: ["mcp-server-fetch"] },
      filesystem: { command: "cmd", args: ["/c", "npx", "-y", "@modelcontextprotocol/server-filesystem", "C:/Users/you/Documents/notes"] },
      time: { command: "uvx", args: ["mcp-server-time"] },
    } }, null, 2),
    merge: true,
  }],
  commands: [],
  notes: ["On Windows, npx servers start through cmd /c, because npx is a .cmd file that some apps cannot start directly."],
  servers: ["fetch", "filesystem", "time"],
};

export const skillsView: SkillsView = {
  dir: "C:/Users/you/Anvil/skills",
  broken: [],
  skills: [
    { id: "research-topic", name: "Research a topic with sources", description: "Search the web, read the best pages and answer with links to them.", tools: ["searxng|duckduckgo|brave-search|tavily", "fetch|markitdown"], prompt: "Research this topic: {topic}" },
    { id: "summarize-folder", name: "Summarize a folder", description: "Read the files in an allowed folder and describe what is there.", tools: ["filesystem"], prompt: "Summarize the folder {folder}." },
  ],
};

export const toolLoopEvents: LoopEvent[] = [
  { type: "assistant", step: 1, content: "", reasoning: "" },
  { type: "call", call: { id: "c1", step: 1, server: "time", tool: "get_current_time", arguments: { timezone: "Asia/Tokyo" }, risk: "read", network: "local", needs_approval: false } },
  { type: "decision", id: "c1", approved: true, automatic: true },
  { type: "result", id: "c1", ok: true, text: "{\"timezone\": \"Asia/Tokyo\", \"datetime\": \"2026-12-01T04:12:09+09:00\"}", seconds: 0.02 },
  { type: "call", call: { id: "c2", step: 1, server: "fetch", tool: "fetch", arguments: { url: "https://www.timeanddate.com/worldclock/japan/tokyo" }, risk: "browse", network: "internet", needs_approval: true } },
];

// macOS GPU memory limit on a 64 GB Mac at the default (appuxApi.gpuLimit).
export const gpuLimitMac: import("../lib/api").GpuLimit = {
  ram_mb: 65536,
  current_mb: 49152,
  source: "metal",
  sysctl_mb: 0,
  estimated_default_mb: 49152,
  suggested_mb: 52224,
  reserve_mb: 13312,
  raise_command: "sudo sysctl iogpu.wired_limit_mb=52224",
  reset_command: "sudo sysctl iogpu.wired_limit_mb=0",
  check_command: "sysctl iogpu.wired_limit_mb",
};

// ---- Chat presets and suggested replies (anvil-core chat_presets.rs) ----
// chat-presets-fixture.json is written by `ANVIL_WRITE_FIXTURES=1 cargo test -p anvil-core chat_presets`.
import type { ChatPresetView } from "../lib/api";
import chatPresetsSlice from "./chat-presets-fixture.json";

export const chatPresetView: ChatPresetView = chatPresetsSlice as unknown as ChatPresetView;

export const chatSuggestions = ["Show me the numbers for a 128K context", "Does q4_0 hurt quality?", "How do I set this in LM Studio?"];

/** The port each engine starts on when nothing names one (anvil-core `start_guard::default_start_port`). */
export const defaultStartPort: Record<string, number> = { llamacpp: 9931, lmstudio: 1234, ollama: 11434, koboldcpp: 5001, mlxlm: 8090, strata: 8080, llamafile: 8080, llamaswap: 8080 };

/** What `result_share_preview` returns for a result (anvil-core `share::Submission`). */
export const sharePreview: import("../lib/api").ShareSubmission = {
  schema: "anvil-share/2",
  install_id: "3f2b6c1e-8a4d-4f7b-9c2e-1d5a6b7c8d9e",
  result_id: "20261128-120000-qwen3.6-35b-a3b",
  created_at: "2026-11-28T12:00:00Z",
  anvil_version: "0.6.1",
  engine: "lmstudio",
  engine_version: "0.3.30",
  model: "qwen3.6-35b-a3b",
  suite: "quick",
  thinking: "off",
  context: 32768,
  parallel: 2,
  hardware: { os: "Windows", cpu: "AMD Ryzen 9 9950X3D", ram_gb: 128, gpus: ["NVIDIA GeForce RTX 5090"], vram_gb: 32 },
  validity: "valid",
  scenarios: [{ id: "chat", concurrency: 1, prompt_tokens: 64, max_tokens: 256, n: 5, ttft_s: 0.08, prefill_tps: 900, decode_tps: 212.4, decode_cv: 0.01, aggregate_tps: 205, errors: 0, output_tokens: 256 }],
  run_type: "suite",
  thinking_observed: "off",
  quant: "Q4_K_M",
  kv_type: null,
};

export const repeatPreview: import("../lib/api").RepeatPreview = {
  recipe: { workload: "Quick · 2 scenarios", context_needed: 4646, levels: null, agent_turns: null, passes: null },
  targets: [{
    base_url: "http://127.0.0.1:1235", model: results[0].model, engine: "lmstudio", endpoint: "loopback:1235",
    version: "0.3.31", context: 32768, slots: 4, quant: "Q4_K_M", kv_type: null, flash_attention: null,
  }],
};

export const repeatReview: import("../lib/api").RepeatReview = {
  measures: [
    { metric: "Short chat · first token", before: "80 ms", after: "120 ms", delta: "+50.0%", trend: "regressed" },
    { metric: "Short chat · writing", before: "212.4 tok/s", after: "238.0 tok/s", delta: "+12.1%", trend: "improved" },
    { metric: "4K prompt · first token", before: "1.16 s", after: "1.15 s", delta: "", trend: "within_noise" },
  ],
  notes: [],
};

export function maintenance(root: string | null): ModelMaintenance {
  const roots = ["C:/Users/me/Anvil/models", "C:/ai/models"];
  const base = { target: null, candidate: null, same_as: null, include: false, bytes: null };
  const weight = "demo/Small-Q4.gguf";
  const size = 4 * 1024 ** 3;
  return {
    roots, settings_known: true,
    report: root === roots[0] ? {
      visited: 9, skipped: 0, other_links: 0, limited: false,
      files: 2, projectors: 0, copy_bytes: 2 * size, linked_bytes: size,
      assets: [
        { ...base, path: weight, bytes: size, include: true, flags: [] },
        { ...base, path: "local/alias.gguf", bytes: size, include: true, flags: ["alias"], same_as: weight },
        { ...base, path: "old.gguf", flags: ["missing_link"], target: "gone/Small-Q4.gguf", candidate: weight },
        { ...base, path: "in-progress.gguf.part", flags: ["paused"], bytes: size / 8 },
      ],
    } : root === roots[1] ? {
      visited: 0, skipped: 0, other_links: 0, limited: false,
      files: 0, projectors: 0, copy_bytes: 0, linked_bytes: 0, assets: [],
    } : null,
  };
}

// Small sample of the bundled evidence, including one cross-tier match.
const buildRows = buildView.tier.reports.map((r, i) => ({
  tier: buildView.tier.id, matching: i === 2 ? [7] : [],
  report: { ...r, flags: "", context: r.context || null },
}));
buildRows.push({
  tier: "gpu-16gb", matching: [2],
  report: { ...buildRows[2].report, setup: "RTX 5080 16 GB", decode_tps: 204.85, prefill_tps: 7476.55,
    note: "pp32768: 5531.03.", date: "2025-08", source_url: "https://github.com/ggml-org/llama.cpp/discussions/15396" },
});
const buildSupport = (index: number, pick: import("../lib/api").BuildPick, reasons: import("../lib/api").BuildReason[]) => ({
  model_id: pick.model_id, quant: pick.quant, basis: pick.expected!.basis,
  assessments: reasons.map((reason, i) => ({
    reason, used: i === index, quant_match: buildRows[i].report.quant === pick.quant,
  })),
  withheld: [{ source_row: index, removed: 1, remaining: 0, decode: null, prefill: null }],
});
buildView.evidence = {
  rows: buildRows,
  full_gpu: buildSupport(0, buildView.plan.full_gpu!,
    ["proxy", "placement", "architecture", "architecture", "placement", "placement", "placement", "different_model"]),
  offload: buildSupport(1, buildView.plan.offload!,
    ["placement", "same_tier", "placement", "placement", "proxy", "proxy", "proxy", "placement"]),
};

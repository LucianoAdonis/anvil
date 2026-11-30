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

// ---- Benchmark additions: run types, observed thinking, GPU, quality, multi-agent, capabilities ----
import type { CapabilityReport, Comparison, RunTypeInfo, GpuTimeline, ScenarioResult } from "../lib/api";

export const runTypes: RunTypeInfo[] = [
  { id: "suite", name: "Speed suite", description: "The chosen suite once." },
  { id: "thinking-pair", name: "Thinking off and on", description: "The same suite twice, never an engine race." },
  { id: "parallel-sweep", name: "Parallel sweep", description: "1, 2, 4 and 8 at a time." },
  { id: "quality", name: "Quality check", description: "41 exact-answer questions. Not a substitute for published indices." },
  { id: "multi-agent", name: "Multi-agent", description: "Simulated coding agents at once." },
];

const sc = (id: string, concurrency: number, decode: number, aggregate: number): ScenarioResult => ({
  id, description: id, concurrency, prompt_tokens_target: 64, max_tokens: 256, requests: [],
  ttft_s: stats(0.1), prefill_tps: stats(900), decode_tps: stats(decode), aggregate_tps: aggregate, errors: [],
});

const gpu: GpuTimeline = {
  interval_s: 1,
  samples: [0, 1, 2, 3].map((t) => ({ t_s: t, vram_used_mb: 31000 + t * 200, vram_total_mb: 32607, utilization_pct: 60 + t * 10, temperature_c: 55 + t, power_w: 250 })),
  vram_total_mb: 32607, vram_peak_mb: 31600, vram_peak_fraction: 0.969, utilization_mean_pct: 75, temperature_max_c: 58, power_max_w: 250,
  spill_risk: true,
  notes: ["VRAM peaked at 97% of 31.8 GB: near full, so Windows may spill model data into shared system memory"],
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

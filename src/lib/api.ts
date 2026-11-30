// Typed wrappers around the Tauri commands in src-tauri/src/commands.rs.
// Pages import from here only, so tests can mock this one module.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type EngineKind = "strata" | "lmstudio" | "llamacpp" | "ollama" | "openai";

export const ENGINE_NAMES: Record<EngineKind, string> = {
  strata: "Strata",
  lmstudio: "LM Studio",
  llamacpp: "llama.cpp",
  ollama: "Ollama",
  openai: "OpenAI-compatible",
};

export interface EngineModel {
  id: string;
  loaded: boolean;
  context_length: number | null;
  quantization: string | null;
  embedding: boolean;
}

export interface EngineStatus {
  kind: EngineKind;
  base_url: string;
  running: boolean;
  version: string | null;
  models: EngineModel[];
  note: string | null;
}

export interface Installation {
  kind: EngineKind;
  installed: boolean;
  path: string | null;
}

export interface InstallPlan {
  kind: EngineKind;
  summary: string;
  official_url: string;
  command: string[] | null;
  managed: boolean;
}

export interface EngineInstall {
  installation: Installation;
  plan: InstallPlan;
}

export interface StartedEngine {
  profile: string;
  engine: EngineKind;
  base_url: string;
  pid: number | null;
  command: string[];
}

export interface EngineInfo {
  kind: EngineKind;
  name: string;
  tagline: string;
  description: string;
  website: string;
  license: string;
  platforms: ("windows" | "macos" | "linux")[];
  monogram: string;
  color: string;
  can_install: boolean;
  can_launch: boolean;
}

export interface CatalogEntry {
  info: EngineInfo;
  installation: Installation;
  plan: InstallPlan;
  /** 1 = best engine for this machine. */
  rank: number | null;
  reason: string | null;
}

export interface StrataModel {
  id: string;
  name: string;
  config: string;
  context_tokens: number | null;
  runnable: boolean;
  note: string | null;
}

export interface LaunchRequest {
  engine: EngineKind;
  model: string | null;
  port: number | null;
  context: number | null;
  parallel: number | null;
}

export interface EngineLogEvent {
  profile: string;
  line: string;
}

export type FitLabel = "fits" | "tight" | "offload" | "too_big";

export interface SuggestedModel {
  id: string;
  name: string;
  params: string;
  repo: string;
  file: string;
  bytes: number;
  quant: string;
  tier: "starter" | "workstation" | "large";
  summary: string;
  engines: string[];
}

export interface SuggestedEntry {
  model: SuggestedModel;
  fit: FitLabel;
  downloaded: boolean;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  base_url: string;
  model: string;
  messages: ChatMessage[];
  thinking: Thinking;
  max_tokens: number | null;
}

export interface ChatDelta {
  job: number;
  content: string;
  reasoning: string;
}

export interface ChatStats {
  ttft_s: number | null;
  seconds: number;
  completion_tokens: number | null;
  tokens_per_s: number | null;
  finish_reason: string | null;
}

export interface DuplicateGroup {
  file_name: string;
  size: number;
  paths: string[];
  wasted_bytes: number;
}

export interface LinkOutcome {
  source: string;
  target: string;
  mode: LinkMode | null;
  error: string | null;
}

export interface HfModelInfo {
  id: string;
  license: string | null;
  downloads: number;
  likes: number;
  pipeline_tag: string | null;
  base_model: string | null;
  gated: boolean;
  last_modified: string | null;
  tags: string[];
}

export interface Gpu {
  name: string;
  vendor: "nvidia" | "amd" | "intel" | "apple" | "none";
  vram_total_mb: number;
  vram_used_mb: number | null;
  driver: string | null;
  utilization_pct: number | null;
  temperature_c: number | null;
}

export interface Disk {
  name: string;
  mount: string;
  kind: string;
  total_bytes: number;
  available_bytes: number;
}

export interface HardwareInfo {
  os: string;
  os_version: string | null;
  cpu_brand: string;
  cpu_cores: number;
  cpu_threads: number;
  ram_total_bytes: number;
  ram_available_bytes: number;
  gpus: Gpu[];
  disks: Disk[];
}

export interface LibraryFile {
  path: string;
  root: string;
  repo: string | null;
  file_name: string;
  size: number;
  mmproj: boolean;
  extra_shard: boolean;
}

export interface GgufInfo {
  version: number;
  tensor_count: number;
  architecture: string | null;
  name: string | null;
  file_type: number | null;
  block_count: number | null;
  context_length: number | null;
  embedding_length: number | null;
  head_count: number | null;
  head_count_kv: number | null;
  key_length: number | null;
  value_length: number | null;
  expert_count: number | null;
  metadata: Record<string, string>;
}

export type Verdict = "fits_vram" | "partial_offload" | "does_not_fit";

export interface FitEstimate {
  kv_cache_bytes: number;
  total_bytes: number;
  verdict: Verdict;
  gpu_fraction: number;
}

export type LinkMode = "existing" | "hardlink" | "symlink" | "copy";

export interface HfModel {
  id: string;
  downloads: number;
  likes: number;
  last_modified: string | null;
}

export interface HfFile {
  path: string;
  size: number;
  sha256: string | null;
  quant: string | null;
}

export type Thinking = "off" | "on" | "default";
export type GpuLayers = "max" | "off" | number;

export interface Profile {
  name: string;
  engine: EngineKind;
  model: string;
  context: number;
  parallel: number;
  gpu_layers: GpuLayers;
  kv_cache?: string | null;
  flash_attention?: boolean | null;
  thinking: Thinking;
  port?: number | null;
  temperature?: number | null;
  extra?: Record<string, unknown>;
}

export interface Scenario {
  id: string;
  description: string;
  prompt_tokens: number;
  max_tokens: number;
  concurrency: number;
  repeats: number;
}

export interface Suite {
  id: string;
  name: string;
  description: string;
  scenarios: Scenario[];
}

export interface Stats {
  n: number;
  mean: number;
  median: number;
  min: number;
  max: number;
  stdev: number;
  cv: number;
}

export interface RequestMetrics {
  ttft_s: number;
  e2e_s: number;
  prompt_tokens: number;
  output_tokens: number;
  prefill_tps: number;
  decode_tps: number;
  engine_prefill_tps: number | null;
  engine_decode_tps: number | null;
  token_source: string;
}

export interface ScenarioResult {
  id: string;
  description: string;
  concurrency: number;
  prompt_tokens_target: number;
  max_tokens: number;
  requests: RequestMetrics[];
  ttft_s: Stats;
  prefill_tps: Stats;
  decode_tps: Stats;
  aggregate_tps: number;
  errors: string[];
}

export type Validity = "valid" | "noisy" | "invalid";

export interface HardwareSummary {
  os: string;
  cpu: string;
  ram_gb: number;
  gpus: string[];
  vram_gb: number;
}

export interface BenchResult {
  schema: string;
  id: string;
  created_at: string;
  anvil_version: string;
  engine: EngineKind;
  engine_version: string | null;
  endpoint: string;
  model: string;
  suite: string;
  thinking: string;
  profile: Profile | null;
  hardware: HardwareSummary | null;
  scenarios: ScenarioResult[];
  validity: Validity;
  validity_notes: string[];
}

export interface Settings {
  model_dirs: string[];
  extra_endpoints: string[];
  ports: number[];
  theme: string;
  default_suite: string;
  default_thinking: Thinking;
  share_results: boolean;
  community_url: string;
  install_id?: string | null;
}

export interface ShareInfo {
  /** This build can sign submissions (official releases). */
  available: boolean;
  /** The user turned sharing on in Settings. */
  enabled: boolean;
  community_url: string;
}

export interface SubmitOutcome {
  status: "stored" | "duplicate";
  id: string | null;
}

/** One shared result as the community endpoint returns it. */
export interface CommunityResult {
  _id: string;
  resultId: string;
  receivedAt: number;
  createdAt: string;
  anvilVersion: string;
  engine: EngineKind;
  engineVersion: string | null;
  model: string;
  suite: string;
  thinking: string;
  context: number | null;
  parallel: number | null;
  hardware: { os: string; cpu: string; ram_gb: number; gpus: string[]; vram_gb: number };
  validity: "valid" | "noisy";
  chatDecodeTps: number | null;
  scenarios: {
    id: string;
    concurrency: number;
    prompt_tokens: number;
    max_tokens: number;
    n: number;
    ttft_s: number;
    prefill_tps: number;
    decode_tps: number;
    decode_cv: number;
    aggregate_tps: number;
    errors: number;
  }[];
}

// ─── Engine Version Management (Feature 2) ───

export interface EngineVersionInfo {
  kind: string;
  name: string;
  installed_version: string | null;
  latest_version: string | null;
  update_available: boolean;
  release_url: string;
}

// ─── Multi-engine Dashboard (Feature 3) ───

export interface EngineHealthInfo {
  kind: string;
  name: string;
  base_url: string;
  running: boolean;
  version: string | null;
  response_time_ms: number | null;
  model_loaded: string | null;
  context_length: number | null;
}

export interface AppInfo {
  version: string;
  home: string;
  os: "windows" | "macos" | "linux";
}

export interface BenchRequest {
  base_url: string;
  model: string;
  suite: string;
  engine: EngineKind;
  engine_version: string | null;
  profile: Profile | null;
  thinking: Thinking | null;
}

export type BenchProgress =
  | { type: "warmup" }
  | { type: "scenario"; index: number; total: number; id: string }
  | { type: "request"; scenario: string; done: number; total: number; metrics: RequestMetrics | null; error: string | null }
  | { type: "finished" };

export interface JobProgressEvent<T = unknown> {
  job: number;
  kind: "install" | "download" | "bench";
  data: T;
}

export interface JobDoneEvent {
  job: number;
  kind: "install" | "download" | "bench" | "chat";
  ok: boolean;
  message: string;
  value: string | null;
}

export const api = {
  appInfo: () => invoke<AppInfo>("app_info"),
  hardware: () => invoke<HardwareInfo>("hardware"),
  enginesDetect: () => invoke<EngineStatus[]>("engines_detect"),
  enginesInstalled: () => invoke<EngineInstall[]>("engines_installed"),
  engineInstall: (kind: EngineKind) => invoke<number>("engine_install", { kind }),
  engineStart: (profile: Profile) => invoke<StartedEngine>("engine_start", { profile }),
  engineStop: (profile: string) => invoke<boolean>("engine_stop", { profile }),
  engineLaunch: (req: LaunchRequest) => invoke<StartedEngine>("engine_launch", { req }),
  engineLogs: (profile: string) => invoke<string[]>("engine_logs", { profile }),
  strataModels: () => invoke<StrataModel[]>("strata_models"),
  engineCatalog: () => invoke<CatalogEntry[]>("engine_catalog"),
  suggestedModels: () => invoke<SuggestedEntry[]>("suggested_models"),
  libraryDuplicates: () => invoke<DuplicateGroup[]>("library_duplicates"),
  libraryDedupe: (keep: string, duplicate: string) => invoke<LinkMode>("library_dedupe", { keep, duplicate }),
  libraryLinkAll: () => invoke<LinkOutcome[]>("library_link_all"),
  hfModelInfo: (repo: string) => invoke<HfModelInfo>("hf_model_info", { repo }),
  chatSend: (req: ChatRequest) => invoke<number>("chat_send", { req }),
  onChatDelta: (cb: (e: ChatDelta) => void): Promise<UnlistenFn> =>
    listen<ChatDelta>("chat://delta", (e) => cb(e.payload)),
  enginesStarted: () => invoke<StartedEngine[]>("engines_started"),
  libraryScan: () => invoke<LibraryFile[]>("library_scan"),
  ggufInfo: (path: string) => invoke<GgufInfo>("gguf_info", { path }),
  fitEstimate: (path: string, context: number, cacheType: string) =>
    invoke<FitEstimate | null>("fit_estimate", { path, context, cacheType }),
  modelExpose: (path: string, engine: EngineKind, allowCopy: boolean) =>
    invoke<LinkMode>("model_expose", { path, engine, allowCopy }),
  hfSearch: (query: string) => invoke<HfModel[]>("hf_search", { query }),
  hfFiles: (repo: string) => invoke<HfFile[]>("hf_files", { repo }),
  hfDownload: (repo: string, path: string, sha256: string | null) =>
    invoke<number>("hf_download", { repo, path, sha256 }),
  jobCancel: (job: number) => invoke<boolean>("job_cancel", { job }),
  profilesList: () => invoke<Profile[]>("profiles_list"),
  profileSave: (profile: Profile) => invoke<void>("profile_save", { profile }),
  profileDelete: (name: string) => invoke<void>("profile_delete", { name }),
  profileValidate: (profile: Profile) => invoke<string[]>("profile_validate", { profile }),
  suites: () => invoke<Suite[]>("suites"),
  benchRun: (req: BenchRequest) => invoke<number>("bench_run", { req }),
  resultsList: () => invoke<BenchResult[]>("results_list"),
  resultDelete: (id: string) => invoke<void>("result_delete", { id }),
  resultMarkdown: (id: string, compareTo: string | null) =>
    invoke<string>("result_markdown", { id, compareTo }),
  settingsGet: () => invoke<Settings>("settings_get"),
  settingsSave: (settings: Settings) => invoke<void>("settings_save", { settings }),
  shareInfo: () => invoke<ShareInfo>("share_info"),
  resultShare: (id: string) => invoke<SubmitOutcome>("result_share", { id }),
  communityResults: (model: string | null) => invoke<CommunityResult[]>("community_results", { model }),
  // Feature 2: Engine version checking
  engineCheckUpdate: () => invoke<EngineVersionInfo[]>("engine_check_update"),
  // Feature 3: Multi-engine dashboard health monitoring
  engineHealth: () => invoke<EngineHealthInfo[]>("engine_health"),
  onJobProgress: <T,>(cb: (e: JobProgressEvent<T>) => void): Promise<UnlistenFn> =>
    listen<JobProgressEvent<T>>("job://progress", (e) => cb(e.payload)),
  onEngineLog: (cb: (e: EngineLogEvent) => void): Promise<UnlistenFn> =>
    listen<EngineLogEvent>("engine://log", (e) => cb(e.payload)),
  onJobDone: (cb: (e: JobDoneEvent) => void): Promise<UnlistenFn> =>
    listen<JobDoneEvent>("job://done", (e) => cb(e.payload)),
};

export type Api = typeof api;

// ---- Benchmarks: run types, observed thinking, GPU, quality, multi-agent, capabilities ----

export interface ThinkingObserved {
  /** "off", "on", "mixed" or "unknown". */
  state: string;
  requests: number;
  thinking_requests: number;
  reasoning_tokens: number;
  reasoning_chars: number;
  /** Requests each signal fired in: reasoning_field, think_tags, reasoning_tokens, hidden_tokens. */
  signals: Record<string, number>;
}

export interface GpuSample {
  t_s: number;
  vram_used_mb: number;
  vram_total_mb: number;
  utilization_pct: number | null;
  temperature_c: number | null;
  power_w: number | null;
}

export interface GpuTimeline {
  interval_s: number;
  samples: GpuSample[];
  vram_total_mb: number;
  vram_peak_mb: number;
  vram_peak_fraction: number;
  utilization_mean_pct: number | null;
  temperature_max_c: number | null;
  power_max_w: number | null;
  spill_risk: boolean;
  notes: string[];
}

export interface QualityItem {
  id: string;
  category: string;
  passed: boolean;
  problem: string | null;
  latency_s: number;
  output_tokens: number | null;
  thinking_signals: string[];
  answer: string;
}

export interface QualityReport {
  version: string;
  disclaimer: string;
  questions: number;
  passed: number;
  accuracy: number;
  by_category: Record<string, { passed: number; total: number }>;
  total_s: number;
  mean_latency_s: number;
  output_tokens: number;
  output_tps: number;
  errors: number;
  items: QualityItem[];
}

export interface AgentTurnRecord {
  agent: number;
  turn: number;
  kind: string;
  ok: boolean;
  error: string | null;
  timed_out: boolean;
  start_s: number;
  ttft_s: number;
  latency_s: number;
  prompt_tokens: number;
  output_tokens: number;
  cached_tokens: number | null;
}

export interface AgentSummary {
  agent: number;
  turns_ok: number;
  errors: number;
  timeouts: number;
  total_s: number;
  latency_p50_s: number;
  latency_p95_s: number;
  output_tokens: number;
}

export interface AgentLevel {
  agents: number;
  wall_s: number;
  output_tokens: number;
  aggregate_tps: number;
  latency_p50_s: number;
  latency_p95_s: number;
  ttft_p50_s: number;
  fairness: number;
  errors: number;
  timeouts: number;
  cache_reuse_pct: number | null;
  per_agent: AgentSummary[];
  turns: AgentTurnRecord[];
}

export interface MultiAgentReport {
  config: { levels: number[]; turns: number; system_tokens: number; seed: number; turn_timeout_s: number } | null;
  levels: AgentLevel[];
  notes: string[];
}

/** Fields newer results carry next to BenchResult's; older files may lack them. */
export interface BenchResultExtras {
  thinking_requested?: string;
  thinking_observed?: ThinkingObserved | null;
  thinking_forced?: boolean;
  run_type?: string;
  group?: string | null;
  label?: string | null;
  source?: string | null;
  gpu?: GpuTimeline | null;
  quality?: QualityReport | null;
  agents?: MultiAgentReport | null;
}

export type BenchRunType = "suite" | "thinking-pair" | "parallel-sweep" | "quality" | "multi-agent";

export interface RunTypeInfo {
  id: BenchRunType;
  name: string;
  description: string;
}

export interface TypedBenchRequest {
  run_type: BenchRunType;
  base_url: string;
  model: string;
  /** For hosted endpoints; sent as a bearer token, never stored. */
  api_key: string | null;
  engine: EngineKind;
  engine_version: string | null;
  profile: Profile | null;
  thinking: Thinking | null;
  suite: string | null;
  levels: number[] | null;
  agent_turns: number | null;
  label: string | null;
  gpu_sampling: boolean | null;
}

export interface ProbeRequest {
  base_url: string;
  model: string;
  api_key: string | null;
  engine: EngineKind;
  engine_version: string | null;
}

export interface CapabilityReport {
  schema_version: string;
  created_at: string;
  engine: EngineKind | null;
  engine_version: string | null;
  model: string;
  endpoint: string;
  schema: { attempts: number; fits: number; statuses: string[]; problems: string[]; enforced: boolean };
  parallel: { single_tps: number; four_tps: number; gain: number; errors: number };
  thinking: { requested: string; observed: ThinkingObserved; honoured: boolean };
  notes: string[];
}

export interface CompareRow {
  scenario: string;
  concurrency: number;
  a_decode: number;
  b_decode: number;
  change_pct: number | null;
  a_ttft: number;
  b_ttft: number;
  a_aggregate: number;
  b_aggregate: number;
}

export interface Comparison {
  a: string;
  b: string;
  comparable: boolean;
  refused: string[];
  warnings: string[];
  rows: CompareRow[];
  quality: { a_accuracy: number; b_accuracy: number; a_total_s: number; b_total_s: number } | null;
  agents: { agents: number; a_tps: number; b_tps: number; a_p95_s: number; b_p95_s: number; a_wall_s: number; b_wall_s: number }[];
}

/** Progress events beyond the plain suite's. */
export type BenchProgressExtra =
  | { type: "phase"; index: number; total: number; label: string }
  | { type: "gpu"; sample: GpuSample }
  | { type: "quality"; done: number; total: number; id: string; passed: boolean; error: string | null }
  | { type: "agent_turn"; agents: number; agent: number; turn: number; turns: number; latency_s: number; error: string | null }
  | { type: "probe"; step: string; detail: string };

export const benchApi = {
  runTypes: () => invoke<RunTypeInfo[]>("bench_run_types"),
  runTyped: (req: TypedBenchRequest) => invoke<number>("bench_run_typed", { req }),
  capabilityProbe: (req: ProbeRequest) => invoke<number>("capability_probe", { req }),
  capabilitiesList: () => invoke<CapabilityReport[]>("capabilities_list"),
  resultCompare: (a: string, b: string) => invoke<Comparison>("result_compare", { a, b }),
  resultImportLlmbench: (text: string) => invoke<BenchResult>("result_import_llmbench", { text }),
  resultExportLlmbench: (id: string) => invoke<string>("result_export_llmbench", { id }),
};

// Interface merging: newer result fields, optional so older result files still type-check.
export interface BenchResult extends BenchResultExtras {}

export interface RequestMetrics {
  thinking_signals?: string[];
  reasoning_tokens?: number | null;
  reasoning_chars?: number;
  cached_tokens?: number | null;
}

// Typed wrappers around the Tauri commands in src-tauri/src/commands.rs.
// Pages import from here only, so tests can mock this one module.

import { invoke as rawInvoke } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { relaunch } from "@tauri-apps/plugin-process";
import { msg } from "./i18n";

/** Every command goes through here: a failed one is written to anvil.log with its name. */
function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return rawInvoke<T>(cmd, args).catch((e: unknown) => {
    if (cmd !== "log_frontend") void rawInvoke("log_frontend", { level: "warn", message: `command ${cmd} failed: ${typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e)}` }).catch(() => { /* ignore: logging is best effort */ });
    throw e;
  });
}

export type EngineKind =
  | "strata" | "lmstudio" | "llamacpp" | "ollama" | "openai"
  | "koboldcpp" | "llamafile" | "llamaswap" | "mlxlm" | "vllm" | "sglang" | "tabbyapi" | "textgen"
  | "jan" | "localai" | "lemonade" | "gpt4all" | "msty" | "basalt" | "mistralrs" | "dmr" | "magnitude";

export const ENGINE_NAMES: Record<EngineKind, string> = {
  strata: "Strata",
  lmstudio: "LM Studio",
  llamacpp: "llama.cpp",
  ollama: "Ollama",
  openai: "OpenAI-compatible",
  koboldcpp: "KoboldCpp",
  llamafile: "llamafile",
  llamaswap: "llama-swap",
  mlxlm: "MLX-LM",
  vllm: "vLLM",
  sglang: "SGLang",
  tabbyapi: "TabbyAPI",
  textgen: "text-generation-webui",
  jan: "Jan",
  localai: "LocalAI",
  lemonade: "Lemonade Server",
  gpt4all: "GPT4All",
  msty: "Msty Studio",
  basalt: "Basalt",
  mistralrs: "mistral.rs",
  dmr: "Docker Model Runner",
  magnitude: "Magnitude",
};

export interface EngineModel {
  id: string;
  loaded: boolean;
  context_length: number | null;
  quantization: string | null;
  embedding: boolean;
  /** Served from someone else's servers (Ollama cloud, Jan remote): never benchmarked. */
  remote?: boolean;
  /** Per-model status when the server reports one (llama.cpp router: loaded, loading, unloaded, failed, ...). */
  status?: string;
  /** Exit code of a failed model's child process. */
  exit_code?: number;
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
  /** GitHub repo Anvil installs a release file from (KoboldCpp, llamafile, llama-swap); use engineMoreApi.installRelease. */
  release?: string | null;
  /** A command the user runs themselves; Anvil never runs it. */
  manual?: string | null;
  /** What Anvil checked before choosing the command (MLX-LM: Python, uv, pipx, Homebrew). */
  notes?: string[];
}

export interface EngineInstall {
  installation: Installation;
  plan: InstallPlan;
}

export interface StartedEngine {
  /** Unique to one ordinary child process spawned in the current app session. */
  launch_id?: string | null;
  /** Anvil's run key (profile name, or `<engine>-quick`); empty when the server that was
   *  reused is not one Anvil started. */
  profile: string;
  engine: EngineKind;
  base_url: string;
  pid: number | null;
  command: string[];
  /** Profile fields this engine could not take from Anvil, with where to set them. */
  not_applied?: string[];
  /** Nothing was started or loaded: the engine already served what was asked at `base_url`. */
  reused?: boolean;
  /** What happened in plain words when it is more than "started": reused, loaded into a running
   *  server, moved to a free port, settings that did not apply. */
  note?: string | null;
}

/** What the start guard decides for a start (anvil-core `engines::start_guard`). */
export type StartDecision =
  | { action: "start"; port: number; note: string | null }
  | { action: "reuse"; base_url: string; owner: string | null; note: string }
  | { action: "load"; base_url: string; owner: string | null; note: string }
  | { action: "replace"; stop: string; port: number; note: string }
  | { action: "refuse"; reason: string; suggested_port: number | null; can_replace: boolean };

/** `engine_preflight`: what a start would do, without doing it. */
export type StartPreflight = StartDecision & {
  /** The port examined: the one asked for, or the engine's default. */
  examined_port: number;
  default_port: number;
  /** The run key the start would use. */
  key: string;
  message: string | null;
};

export interface StartPreflightRequest {
  engine: EngineKind;
  model?: string | null;
  port?: number | null;
  /** A saved or edited profile to check instead of a quick launch. */
  profile?: Profile | null;
  replace?: boolean;
  /** llama.cpp: the start gets a server of its own (benchmarks), not the router. */
  own_server?: boolean;
}

/** What Stop did, and what still answers on the port. */
export interface StopOutcome {
  stopped: boolean;
  message: string;
}

/** Everything the engine views show, from one detection sweep (`engines_snapshot`). */
export interface EnginesSnapshotView {
  detected: EngineStatus[];
  presence: PresenceView | null;
  started: StartedEngine[];
  runs: EngineRun[];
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
  /** Other names people use for it. */
  also_called?: string[];
  /** For engines Anvil finds but does not start: how to get it answering. */
  connect_note?: string | null;
  /** Added from the project's docs and code but not yet checked against a real server. */
  untested?: boolean;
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
  /** A port the user chose; null lets Anvil use the engine's default, or the next free port. */
  port: number | null;
  context: number | null;
  parallel: number | null;
  /** Stop the run Anvil started that is in the way first. */
  replace?: boolean;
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

export interface ChatDelta {
  job: number;
  content: string;
  reasoning: string;
}

/** What filled a request's context, in estimated tokens. Stored with the reply in its stats. */
export interface ContextBreakdown {
  /** The chat's system prompt (a skill's text is not counted here). */
  system: number;
  /** Memories appended to the system prompt. */
  memories: number;
  /** Earlier messages sent, with their tool turns. */
  history: number;
  /** The newest message, the one being answered. */
  newest: number;
  /** Conversation messages left out to fit the context. */
  dropped: number;
  /** Tool descriptions sent with every step of a tool run. */
  tools?: number;
  /** What the tool descriptions and offered skills would have cost sent in full. */
  tools_full?: number;
}

export interface ChatStats {
  ttft_s: number | null;
  seconds: number;
  completion_tokens: number | null;
  tokens_per_s: number | null;
  finish_reason: string | null;
  /** Characters at the start of the answer that were thinking (a lone </think> came later). */
  moved_to_reasoning?: number | null;
  /** Prompt tokens the engine counted, cached ones included. */
  prompt_tokens?: number | null;
  /** Prompt tokens served from the engine's prompt cache; absent when the engine did not say. */
  cached_tokens?: number | null;
  /** Seconds the engine spent reading the prompt (llama.cpp). */
  prompt_seconds?: number | null;
  /** What filled the context for this reply (Anvil's estimates), stored by the Chat page. */
  context?: ContextBreakdown | null;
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
  /** Integrated GPU that uses system RAM (Apple, AMD APUs, Intel iGPUs). */
  unified?: boolean;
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

/** Offline benchmark checks. Hardware names and program details never enter evaluation. */
export type CheckMetric = "ram" | "vram" | "load" | "temperature" | "cpu" | "heavy" | "battery" | "saver";
export type CheckStatus = "unset" | "met" | "missed" | "unknown";
export interface ResourceSample {
  ram_mib: number;
  available_mib: number | null;
  adapters: {
    vendor: Gpu["vendor"];
    shared: boolean;
    total_mib: number | null;
    free_mib: number | null;
    load_pct: number | null;
    temperature_c: number | null;
  }[];
  plan: PowerPlan | null;
  battery: boolean | null;
  low_power: boolean | null;
  activity: { cpu_cores: number | null; flagged: number; high_impact: number } | null;
}

export interface HardwareReading {
  snapshot: ResourceSample;
  cards: string[];
  findings: PreflightFinding[];
}

export interface HardwareReview {
  samples: ResourceSample[];
  reference: number;
  card: number | null;
  limits: Partial<Record<CheckMetric, number>>;
}

export interface ResourceSeries {
  metric: CheckMetric;
  values: (number | null)[];
  checks: CheckStatus[];
  low: number | null;
  high: number | null;
  delta: number | null;
}

export interface ResourceReport {
  series: ResourceSeries[];
  checks: CheckStatus[];
  redacted: string;
}

export interface MemoryModule {
  slot: string;
  size_bytes: number;
  kind: string | null;
  rated_mts: number | null;
  configured_mts: number | null;
  /** XMP/EXPO speed read from the part number. */
  profile_mts: number | null;
  manufacturer: string | null;
  part: string | null;
}

export type PowerPlan = "power_saver" | "balanced" | "high_performance" | "ultimate" | "other";

export interface MachineDetails {
  board: string | null;
  memory: MemoryModule[];
  memory_slots: number | null;
  memory_max_bytes: number | null;
  soldered_memory: boolean;
  power: { plan: PowerPlan | null; plan_name: string | null; on_battery: boolean | null; low_power_mode: boolean | null };
}

export type AdvicePart = "gpu" | "memory" | "power" | "driver";

/** One upgrade advisor rule that applies to this machine (anvil-core advisor.rs). */
export interface UpgradeSuggestion {
  rule: string;
  part: AdvicePart;
  level: "warn" | "info" | "good";
  title: string;
  observed: string;
  action: string;
  effect: string;
  evidence: Evidence;
  source: string;
  confidence: "low" | "medium" | "high";
  next_check: string | null;
}

export interface HardwareAdvice {
  details: MachineDetails;
  suggestions: UpgradeSuggestion[];
  /** [name, bytes] of the model the advice was computed for. */
  largest_model: [string, number] | null;
}

// Local, point-in-time model folder check. No model content is read.
export type MaintenanceFlag =
  | "internal_link" | "missing_link" | "outside_link" | "unknown_link" | "unsupported"
  | "active" | "paused" | "finished" | "untracked" | "missing_part"
  | "move_copy" | "link_backup" | "empty" | "isolated_projector"
  | "alias" | "collision" | "windows_name" | "identity_unknown" | "changing";
export interface MaintenanceAsset {
  path: string;
  bytes: number | null;
  include: boolean;
  same_as: string | null;
  target: string | null;
  candidate: string | null;
  flags: MaintenanceFlag[];
}
export interface MaintenanceReport {
  visited: number;
  skipped: number;
  other_links: number;
  limited: boolean;
  files: number;
  projectors: number;
  copy_bytes: number | null;
  linked_bytes: number | null;
  assets: MaintenanceAsset[];
}
export interface ModelMaintenance {
  roots: string[];
  settings_known: boolean;
  report: MaintenanceReport | null;
}

export interface LibraryFile {
  path: string;
  root: string;
  repo: string | null;
  file_name: string;
  size: number;
  mmproj: boolean;
  extra_shard: boolean;
  /** The whole model: all parts of a split model summed (0 or missing in older data). */
  model_size?: number;
  /** Parts of a split model found on disk (1 when not split). */
  shards?: number;
  /** Parts the split model's name says it has; more than `shards`: incomplete, cannot load. */
  shards_expected?: number;
  /** Other paths of this same file (hard links), listed once. */
  also_at?: string[];
}

/** Files offered as runnable models in the guide and pickers. */
export const runnableFile = (f: LibraryFile): boolean => !f.mmproj && !f.extra_shard && (f.shards ?? 1) >= (f.shards_expected ?? 1);

/** Bytes of the whole model a library file stands for (split parts summed). */
export const modelBytes = (f: { size: number; model_size?: number }): number => f.model_size || f.size;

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
/** "auto" (the engine decides: llama.cpp's --fit), "max", "off", or a layer count. */
export type GpuLayers = "auto" | "max" | "off" | number;

export interface Profile {
  name: string;
  engine: EngineKind;
  model: string;
  /** Context per slot, or "auto". */
  context: AutoNumber;
  /** Parallel slots, or "auto". */
  parallel: AutoNumber;
  gpu_layers: GpuLayers;
  kv_cache?: string | null;
  flash_attention?: boolean | null;
  thinking: Thinking;
  port?: number | null;
  temperature?: number | null;
  extra?: Record<string, unknown>;
}

// ─── Engine settings (0.5.1): Auto sizing, typed performance fields, what the engine applied ───
// Rust: anvil-core profiles.rs, engines::effective and engines::flags; src-tauri engine_settings.rs.

/** A count the engine may size itself: a number, or "auto" (no flag, so the engine decides). */
export type AutoNumber = number | "auto";

export function isAuto(v: AutoNumber | null | undefined): boolean {
  return v == null || v === "auto";
}

/** The number, or null for Auto. */
export function autoValue(v: AutoNumber | null | undefined): number | null {
  return v == null || v === "auto" ? null : v;
}

/** Context times slots, or null when the context is Auto (Auto slots share one cache). */
export function totalContext(p: Pick<Profile, "context" | "parallel">): number | null {
  const c = autoValue(p.context);
  return c == null ? null : c * (autoValue(p.parallel) ?? 1);
}

export interface Profile {
  /** MoE expert weights on the CPU: "all", or those of the first N layers. */
  cpu_moe?: "all" | number | null;
  /** Experts used per token (LM Studio, KoboldCpp). */
  experts?: number | null;
  batch?: number | null;
  ubatch?: number | null;
  threads?: number | null;
  threads_batch?: number | null;
  /** Keep the model in RAM. */
  mlock?: boolean;
  /** Read the model into memory instead of mapping the file. */
  no_mmap?: boolean;
  /** MiB llama.cpp's --fit leaves free on each GPU. */
  fit_target?: number | null;
  /** Share of the model per GPU, like "3,1". */
  tensor_split?: string | null;
  main_gpu?: number | null;
  /** Vision projector: a GGUF path, "off", or unset (a matching mmproj file beside the model is used). */
  mmproj?: string | null;
  /** Draft model for speculative decoding. */
  draft_model?: string | null;
  draft_max?: number | null;
  draft_min?: number | null;
  /** llama.cpp --spec-type (ngram-mod, draft-mtp, ...). */
  spec_type?: string | null;
  /** llama.cpp --moe-cache-mib: GPU cache for experts kept on the CPU. */
  moe_cache_mib?: number | null;
  /** llama.cpp --cache-ram: MiB of host RAM for prompt caches. */
  cache_ram_mib?: number | null;
  /** A different type for the V cache. */
  kv_cache_v?: string | null;
  top_k?: number | null;
  top_p?: number | null;
  min_p?: number | null;
  repeat_penalty?: number | null;
}

export interface CommandPreview {
  /** Fields this engine takes no flag for, with where to set them instead. */
  not_applied?: string[];
  /** "this llama-server build's --help" when the flags were checked against the installed build. */
  checked_against?: string | null;
  /** The vision projector passed (file name): vision is on. */
  vision?: string | null;
  /** LM Studio: for a REST load (the line is the request), the lms load line used when LM Studio
   * is older than 0.4; for an lms load, why it is not the REST API. */
  load_note?: string | null;
}

export interface StartedEngine {
  /** LM Studio already had the model loaded with other settings: each one that differs.
   * "Reload with this profile" (effectiveApi.reload) applies them. */
  differs?: string[];
}

export interface ProfileEffect {
  /** With an Auto context: who sizes it, and what the model alone needs. */
  fit_note?: string | null;
}

/** How a setting compares with the profile: "applied" (match), "differs" (mismatch), "unknown"
 * (the engine does not report it), "not_applied" (the engine cannot take it from Anvil). */
export type AppliedStatus = "applied" | "differs" | "unknown" | "not_applied";

export interface AppliedRow {
  setting: string;
  /** What the profile asked for ("Auto", "32768"); null for a server Anvil did not start. */
  asked: string | null;
  /** What the engine reports; null when it does not say. */
  actual: string | null;
  status: AppliedStatus;
  note?: string | null;
}

/** What a running engine applied, against the profile Anvil started it with. */
export interface Applied {
  engine: EngineKind | null;
  /** The profile that started it; null for a server started elsewhere. */
  profile: string | null;
  rows: AppliedRow[];
  /** Profile fields the engine cannot take from Anvil, with where to set them. */
  not_applied: string[];
  /** What was read: "/props", "/slots", "load log", "/api/ps", "/api/v1/models". */
  sources: string[];
  /** The differences in plain words, when there are any. */
  summary: string | null;
}

export interface EffectiveRequest {
  engine: EngineKind;
  /** The server; "" for the LM Studio or Ollama instance that answers. */
  base_url: string;
  /** The run key when Anvil started it; null for a server started elsewhere. */
  key: string | null;
  /** The loaded model, for a server that holds several. */
  model: string | null;
  /** A profile to compare with instead of the run's. */
  profile?: Profile | null;
}

/** What LM Studio holds of a profile's model (lmstudio_loaded). */
export interface LmStudioLoaded {
  base_url: string;
  /** Settings of the loaded copy that differ from the profile and a reload would change. */
  differs: string[];
}

export const effectiveApi = {
  /** What the engine at `base_url` applied, row by row (engine_settings.rs). */
  read: (req: EffectiveRequest) => invoke<Applied>("engine_effective", { req }),
  /** Whether the running LM Studio holds the profile's model, and with which other settings. */
  lmstudioLoaded: (profile: Profile) => invoke<LmStudioLoaded | null>("lmstudio_loaded", { profile }),
  /** "Reload with this profile": unload LM Studio's copies of the model, then load it with the
   * profile (a run's, by key, or the one given). */
  reload: (req: { key: string | null; profile: Profile | null }) => invoke<ReloadOutcome>("lmstudio_reload", { req }),
};

/** A reload's answer: the run it made, with what happened in plain words. */
export type ReloadOutcome = StartedEngine & { note?: string | null };

/** Low to high speeds or shortest to longest times. */
export type WorkloadBand = [number, number];

export interface SimWorkload {
  prefix: number;
  prompt: number;
  answer: number;
  thinking: number;
  turns: number;
  conversation: boolean;
  deadline_s: number;
  rates: { prefill: WorkloadBand; decode: WorkloadBand }[];
}

export interface WorkloadProjection {
  read_s: WorkloadBand;
  thinking_s: WorkloadBand;
  write_s: WorkloadBand;
  first_s: WorkloadBand;
  last_s: WorkloadBand;
  total_s: WorkloadBand;
  reused_s: WorkloadBand;
  saved_s: WorkloadBand;
  reply_budget: WorkloadBand;
  required_prefill: number | null;
  required_decode: number | null;
  deadline: "within" | "uncertain" | "over";
}

export interface WorkloadPlan {
  required_context: number;
  fitting_turns: number;
  last_prompt: number;
  read_tokens: number;
  reusable_tokens: number;
  generated_tokens: number;
  /** One projection per input rate pair, or empty when the 8K assumption fails. */
  projections: WorkloadProjection[];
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
  /** Folders of llama.cpp builds kept outside Anvil: a folder with llama-server in it (or in
   *  bin/ or build/bin/), or a folder with one build per subfolder. */
  llamacpp_build_folders?: string[];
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

/** A card put online behind a short link (anvil-core `share::CardLink`). */
export interface CardLink {
  id: string;
  url: string;
  server: string;
  /** The card's text, as encodeCard writes it. */
  card: string;
  title: string;
  made_at: string;
}

export interface SubmitOutcome {
  /** "queued": stored, shown once the server's moderators release it (its hourly limit was hit). */
  status: "stored" | "duplicate" | "queued";
  id: string | null;
  /** The format the server took: "anvil-share/2", or "anvil-share/1" from a server without v2. */
  schema?: string | null;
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
    output_tokens?: number;
    ended_early?: number;
  }[];
  /** 0.6.2: the engine contradicted the run's profile (absent on older rows). */
  settingsNotVerified?: boolean;
  settingsMismatch?: string[];
  // anvil-share/2 (absent on results shared in the v1 format: read them as a speed suite)
  schemaVersion?: number;
  runType?: string;
  thinkingObserved?: string | null;
  quality?: {
    version: string;
    questions: number;
    passed: number;
    accuracy: number;
    by_category: Record<string, { passed: number; total: number }>;
    total_s: number;
    mean_latency_s: number;
    output_tokens: number;
    output_tps: number;
    errors: number;
  } | null;
  agents?: {
    turns: number;
    system_tokens: number;
    levels: {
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
    }[];
  } | null;
  qualityAccuracy?: number | null;
  peakAgentTps?: number | null;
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

/** A downloaded update, ready to install (src-tauri/src/updates.rs). */
export interface UpdateInfo {
  version: string;
  current_version: string;
  notes: string | null;
  date: string | null;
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
  kind: "install" | "download" | "bench" | "tune" | "move";
  data: T;
}

export interface JobDoneEvent {
  job: number;
  kind: "install" | "download" | "bench" | "chat" | "suggest" | "tune" | "move";
  ok: boolean;
  message: string;
  value: string | null;
}

/** A store file that could not be read: skipped, or (settings.json, downloads.json) moved aside and reset. */
export interface StoreProblem {
  area: string;
  file: string;
  error: string;
  moved_to?: string;
}

export type DataIssue = "unavailable" | "skipped" | "limit" | "invalid" | "unsupported" | "wrong_file" | "duplicate" | "unresolved_baseline" | "cycle" | "unresolved_folder";
export type DataArea = "home" | "settings" | "backup" | "profiles" | "results" | "library" | "chats";
export type DataAudit = Record<DataArea, { files: number; bytes: number; readable: number; issues: Partial<Record<DataIssue, number>> }>;

export interface DiagnosticsInfo {
  logs_dir: string;
  log_file: string;
  /** Crash notes written since the previous start, newest first. */
  recent_crashes: string[];
  problems: StoreProblem[];
}

export interface DiagnosticsBundle {
  path: string;
  text: string;
}

export type FeedLanguage = "en" | "es";
type FeedText = Partial<Record<FeedLanguage, string>>;
export type FeedItem = { id: string; published: string } & (
  | { kind: "news"; title: FeedText; body: FeedText; expires?: string }
  | { kind: "article"; title: FeedText }
  | { kind: "engine"; name: string; description: FeedText; repo: string; platforms: string[]; expires: string }
);
export interface FeedView {
  revision: number;
  platform: string;
  items: FeedItem[];
}

export const api = {
  recoverStartupWindow: () => emit("anvil:startup-hidden"),
  appInfo: () => invoke<AppInfo>("app_info"),
  feedRead: () => invoke<FeedView>("feed_read"),
  feedRefresh: () => invoke<FeedView>("feed_refresh"),
  openFeedLink: async (url: string) => {
    if (!/^https:\/\/(?:anvil\.neorgon\.(?:org|com)\/(?:es\/)?blog\/[a-z0-9-]+\/|github\.com\/[a-zA-Z0-9-]+\/[a-zA-Z0-9][a-zA-Z0-9_.-]*)$/.test(url)) {
      throw new Error("Invalid feed link");
    }
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  },
  /** Logs folder, crash notes since the last start and store files that could not be read. */
  auditData: () => invoke<DataAudit>("audit_data"),
  diagnosticsInfo: () => invoke<DiagnosticsInfo>("diagnostics_info"),
  /** Write exports/anvil-diagnostics-<time>.md (redacted) and return its path and text. */
  diagnosticsBundle: () => invoke<DiagnosticsBundle>("diagnostics_bundle"),
  /** A line for anvil.log from the UI (render errors, unhandled rejections). */
  logFrontend: (level: "error" | "warn" | "info", message: string) => invoke<void>("log_frontend", { level, message }),
  /** Show a file (a log, a crash note, a moved-aside settings file) in the system file manager. */
  revealPath: async (path: string) => {
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path);
  },
  /** Save a file to Downloads (or Anvil's exports folder) and return its path. The macOS web view
   *  cancels browser downloads, so files are written by the Rust side. */
  exportSave: async (name: string, file: Blob) =>
    invoke<string>("export_save", { name, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) }),
  /** Read-only token projections for the speed simulator, with no engine access. */
  workloadPlan: (req: SimWorkload) => invoke<WorkloadPlan>("workload_plan", { req }),
  hardware: () => invoke<HardwareInfo>("hardware"),
  hardwareAdvice: () => invoke<HardwareAdvice>("hardware_advice"),
  hardwareReading: (programs: boolean) => invoke<HardwareReading>("hardware_check", { request: { action: "read", programs } }),
  hardwareReview: (query: HardwareReview) => invoke<ResourceReport>("hardware_check", { request: { action: "review", query } }),
  enginesDetect: () => invoke<EngineStatus[]>("engines_detect"),
  enginesInstalled: () => invoke<EngineInstall[]>("engines_installed"),
  engineInstall: (kind: EngineKind) => invoke<number>("engine_install", { kind }),
  engineStart: (profile: Profile, opts: { replace?: boolean } = {}) => invoke<StartedEngine>("engine_start", { profile, replace: opts.replace ?? false }),
  engineStopConfirmed: (profile: string, launchId: string) => invoke<StopOutcome>("engine_stop_confirmed", { profile, launchId }),
  engineStop: (profile: string) => invoke<StopOutcome>("engine_stop", { profile }),
  engineLaunch: (req: LaunchRequest) => invoke<StartedEngine>("engine_launch", { req }),
  engineLogs: (profile: string) => invoke<string[]>("engine_logs", { profile }),
  strataModels: () => invoke<StrataModel[]>("strata_models"),
  engineCatalog: () => invoke<CatalogEntry[]>("engine_catalog"),
  suggestedModels: () => invoke<SuggestedEntry[]>("suggested_models"),
  libraryDuplicates: () => invoke<DuplicateGroup[]>("library_duplicates"),
  libraryDedupe: (keep: string, duplicate: string) => invoke<LinkMode>("library_dedupe", { keep, duplicate }),
  libraryLinkAll: () => invoke<LinkOutcome[]>("library_link_all"),
  hfModelInfo: (repo: string) => invoke<HfModelInfo>("hf_model_info", { repo }),
  onChatDelta: (cb: (e: ChatDelta) => void): Promise<UnlistenFn> =>
    listen<ChatDelta>("chat://delta", (e) => cb(e.payload)),
  enginesStarted: () => invoke<StartedEngine[]>("engines_started"),
  libraryScan: () => invoke<LibraryFile[]>("library_scan"),
  modelMaintenance: (root: string | null) => invoke<ModelMaintenance>("model_maintenance", { root }),
  ggufInfo: (path: string) => invoke<GgufInfo>("gguf_info", { path }),
  fitEstimate: (path: string, context: number, cacheType: string) =>
    invoke<FitEstimate | null>("fit_estimate", { path, context, cacheType }),
  modelExpose: (path: string, engine: EngineKind, allowCopy: boolean) =>
    invoke<LinkMode>("model_expose", { path, engine, allowCopy }),
  hfSearch: (query: string) => invoke<HfModel[]>("hf_search", { query }),
  hfFiles: (repo: string) => invoke<HfFile[]>("hf_files", { repo }),
  /** The stored Hugging Face token (its last characters only), or null when signed out. */
  hfToken: () => invoke<EndpointKeyEntry | null>("hf_token"),
  /** Check a token with Hugging Face and store it. Downloads send it, for gated repositories. */
  hfTokenSet: (token: string) => invoke<EndpointKeyEntry>("hf_token_set", { token }),
  hfTokenClear: () => invoke<void>("hf_token_clear"),
  jobCancel: (job: number) => invoke<boolean>("job_cancel", { job }),
  /** Whether a job is still under way, for a window that was reloaded and missed its end. */
  jobRunning: (job: number) => invoke<boolean>("job_running", { job }),
  profilesList: () => invoke<Profile[]>("profiles_list"),
  profileSave: (profile: Profile) => invoke<void>("profile_save", { profile }),
  profileDelete: (name: string) => invoke<void>("profile_delete", { name }),
  profileValidate: (profile: Profile) => invoke<string[]>("profile_validate", { profile }),
  suites: () => invoke<Suite[]>("suites"),
  benchRun: (req: BenchRequest) => invoke<number>("bench_run", { req }),
  /** The benchmark job running now (to follow it again after leaving the page), or null. */
  benchActive: () => invoke<number | null>("bench_active"),
  changeCheck: (baseline: BenchResult, repeat: BenchResult | null, intent: ChangeIntent, limits: PerformanceLimits) => {
    const select = ({ id, created_at, engine, model, suite, thinking }: BenchResult) => ({ id, created_at, engine, model, suite, thinking });
    return invoke<ChangeCheck>("change_check", { baseline: select(baseline), repeat: repeat && select(repeat), intent, limits });
  },
  trialStudy: (before: string[], after: string[]) => invoke<TrialStudyReport>("trial_study", { before, after }),
  performanceTargets: (id: string, targets: PerformanceLimits) => invoke<PerformanceReport>("performance_targets", { id, targets }),
  agentCapacity: (ids: string[], limits: CapacityLimits) => invoke<AgentCapacity>("agent_capacity", { ids, limits }),
  resultsList: () => invoke<BenchResult[]>("results_list"),
  /** Every result without per-request metrics or the GPU timeline, for lists (Home). */
  resultsSummaries: () => invoke<BenchResult[]>("results_summaries"),
  resultDelete: (id: string) => invoke<void>("result_delete", { id }),
  resultMarkdown: (id: string, compareTo: string | null) =>
    invoke<string>("result_markdown", { id, compareTo }),
  settingsGet: () => invoke<Settings>("settings_get"),
  settingsSave: (settings: Settings) => invoke<void>("settings_save", { settings }),
  shareInfo: () => invoke<ShareInfo>("share_info"),
  resultShare: (id: string, model?: string | null) => invoke<SubmitOutcome>("result_share", { id, model: model ?? null }),
  /** Exactly what Share would send, without sending it. */
  resultSharePreview: (id: string, model?: string | null) => invoke<ShareSubmission>("result_share_preview", { id, model: model ?? null }),
  /** Withdraw a shared result: "withdrawn", or "not_found" when the server never had it. */
  resultWithdraw: (id: string) => invoke<string>("result_withdraw", { id }),
  /** Put a card online behind a short link that previews and embeds. */
  cardLinkMake: (card: string, title: string) => invoke<CardLink>("card_link_make", { card, title }),
  /** Cards this install put online, newest first. */
  cardLinks: () => invoke<CardLink[]>("card_links"),
  cardLinkDelete: (url: string) => invoke<void>("card_link_delete", { url }),
  /** `filters` are hints for servers that filter (convex/filters.ts); older ones ignore them. */
  communityResults: (model: string | null, filters?: Record<string, string>) =>
    invoke<CommunityResult[]>("community_results", { model, filters: filters ?? null }),
  // Feature 2: Engine version checking
  // Feature 3: Multi-engine dashboard health monitoring
  engineHealth: () => invoke<EngineHealthInfo[]>("engine_health"),
  checkForUpdates: () => invoke<UpdateInfo | null>("check_for_updates"),
  installUpdate: () => invoke<void>("install_update"),
  jobsActive: () => invoke<number>("jobs_active"),
  relaunch: () => relaunch(),
  onJobProgress: <T,>(cb: (e: JobProgressEvent<T>) => void): Promise<UnlistenFn> =>
    listen<JobProgressEvent<T>>("job://progress", (e) => cb(e.payload)),
  onEngineLog: (cb: (e: EngineLogEvent) => void): Promise<UnlistenFn> =>
    listen<EngineLogEvent>("engine://log", (e) => cb(e.payload)),
  onJobDone: (cb: (e: JobDoneEvent) => void): Promise<UnlistenFn> =>
    listen<JobDoneEvent>("job://done", (e) => cb(e.payload)),
  /** A system notification, shown only while the window is in the background and Settings allows it. */
  notifyUser: (title: string, body: string) => invoke<boolean>("notify_user", { title, body }),
  // Integrations and presets
  integrationsList: () => invoke<ToolInfo[]>("integrations_list"),
  integrationTarget: (endpoint: IntegrationEndpoint) => invoke<IntegrationTarget>("integration_target", { endpoint }),
  integrationRender: (tool: ToolId, endpoint: IntegrationEndpoint) =>
    invoke<Integration>("integration_render", { tool, endpoint }),
  integrationEnvironment: (tool: ToolId, endpoint: IntegrationEndpoint, text: string) =>
    invoke<EnvironmentReport>("integration_environment", { tool, endpoint, text }),
  integrationReview: (tool: ToolId, endpoint: IntegrationEndpoint, path: string, file: number) =>
    invoke<[ConfigReview, GeneratedFile]>("integration_review", { tool, endpoint, path, file }),
  integrationWrite: (tool: ToolId, endpoint: IntegrationEndpoint, path: string, file: number, revision: string) =>
    invoke<WriteOutcome>("integration_write", { tool, endpoint, path, file, revision }),
  integrationStrata: (tool: ToolId, endpoint: IntegrationEndpoint | null) =>
    invoke<Integration | null>("integration_strata", { tool, endpoint }),
  integrationTolerantTemplate: (path: string) => invoke<string>("integration_tolerant_template", { path }),
  presetsList: () => invoke<PresetsView>("presets_list"),
  presetApply: (id: string, model: string, name: string | null) => invoke<Profile>("preset_apply", { id, model, name }),
  strataPresets: () => invoke<StrataPreset[]>("strata_presets"),
  // Model Hub (Discover page), see docs/MODEL-HUB.md
  hubModels: (filter: HubFilter) => invoke<HubView>("hub_models", { filter }),
  hubRefresh: () => invoke<HubRefreshInfo>("hub_refresh"),
  // llama.cpp builds side by side, engine updates and status (#8, #9)
  llamacppBuilds: () => invoke<LlamaCppBuild[]>("llamacpp_builds"),
  /** The llama.cpp router (0.6): one llama-server that serves every llama.cpp profile by name. */
  routerStatus: () => invoke<RouterStatus>("router_status"),
  routerStart: () => invoke<string>("router_start"),
  routerStop: () => invoke<StopOutcome>("router_stop"),
  routerLoad: (id: string) => invoke<string>("router_load", { id }),
  routerUnload: (id: string) => invoke<string>("router_unload", { id }),
  llamacppSetActive: (id: string) => invoke<LlamaCppBuild>("llamacpp_set_active", { id }),
  llamacppRemoveBuild: (id: string) => invoke<void>("llamacpp_remove_build", { id }),
  /** Installed versus latest version of each engine; `force` skips the hour-long cache. */
  engineUpdates: (force = false) => invoke<UpdateCheck[]>("engine_updates", { force }),
  engineRuns: () => invoke<EngineRun[]>("engine_runs"),
  engineRestart: (key: string) => invoke<StartedEngine>("engine_restart", { key }),
  /** What a start would do (start on which port, reuse, load, refuse with a free port). */
  enginePreflight: (req: StartPreflightRequest) => invoke<StartPreflight>("engine_preflight", { req }),
  /** Detected servers, presence, Anvil's starts and run states from one sweep. */
  enginesSnapshot: () => invoke<EnginesSnapshotView>("engines_snapshot"),
  /** Draw the window larger or smaller, 1 is 100% (src/lib/textSize.ts). */
  windowZoom: (value: number) => invoke<void>("plugin:webview|set_webview_zoom", { value }),
  // Download queue (#12)
  downloadsList: () => invoke<DownloadItem[]>("downloads_list"),
  downloadEnqueue: (req: EnqueueRequest) => invoke<DownloadItem>("download_enqueue", { req }),
  downloadPause: (id: string) => invoke<void>("download_pause", { id }),
  downloadResume: (id: string) => invoke<void>("download_resume", { id }),
  downloadCancel: (id: string) => invoke<void>("download_cancel", { id }),
  downloadRemove: (id: string) => invoke<void>("download_remove", { id }),
  downloadsClearFinished: () => invoke<void>("downloads_clear_finished"),
  onDownloads: (cb: (items: DownloadItem[]) => void): Promise<UnlistenFn> =>
    listen<DownloadItem[]>("downloads://update", (e) => cb(e.payload)),
  // Adopt engine model folders (#13)
  libraryAdoptPlan: () => invoke<AdoptCandidate[]>("library_adopt_plan"),
  libraryAdopt: (path: string, mode: AdoptMode, confirmed: boolean) =>
    invoke<AdoptOutcome>("library_adopt", { path, mode, confirmed }),
  libraryHash: (path: string) => invoke<string>("library_hash", { path }),
  // Move a model to another folder or drive instead of deleting it (anvil-core library::relocate)
  libraryMovePlan: (path: string, dest: string) => invoke<ModelMovePlan>("library_move_plan", { path, dest }),
  /** Start a move; progress arrives as `job://progress` kind "move" (`MoveProgress`), `job://done` carries the `MoveOutcome` as JSON. Stop with `api.jobCancel`. */
  libraryMove: (path: string, dest: string) => invoke<number>("library_move", { path, dest }),
  /** What deleting a library model would remove and free (anvil-core library::remove). */
  libraryRemovePlan: (path: string) => invoke<RemovePlan>("library_remove_plan", { path }),
  /** Delete a library model from disk: every part, its projector when nothing else uses it, and its hard links. */
  libraryRemove: (path: string) => invoke<RemoveOutcome>("library_remove", { path }),
  /** Move an Anvil-installed llama.cpp build to `dest/<build>`; `job://done` kind "move" carries the new folder. */
  llamacppMoveBuild: (id: string, dest: string) => invoke<number>("llamacpp_move_build", { id, dest }),
  // Specialized models (Discover page), see docs/SPECIALIZED.md
  specializedModels: (filter: SpecializedFilter) => invoke<SpecializedView>("specialized_models", { filter }),
  specializedRefresh: () => invoke<SpecializedRefreshInfo>("specialized_refresh"),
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

export interface GpuPower {
  mean_w: number;
  energy_wh: number;
  seconds: number;
  partial: boolean;
}

export interface GpuTimeline {
  power?: GpuPower | null;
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
  /** Wilson 95% interval around accuracy, and accuracy over the answered questions. */
  accuracy_low?: number;
  accuracy_high?: number;
  answered_accuracy?: number;
  by_category: Record<string, { passed: number; total: number }>;
  total_s: number;
  mean_latency_s: number;
  output_tokens: number;
  output_tps: number;
  errors: number;
  items: QualityItem[];
}

export interface ToolCheckCall {
  tool: string;
  arguments: unknown;
  ok: boolean;
}

export interface ToolCheckItem {
  task: string;
  /** "all" (every tool in full) or "loadout". */
  mode: string;
  passed: boolean;
  problem: string | null;
  steps: number;
  calls: ToolCheckCall[];
  invalid_calls: number;
  repeated_failures: number;
  text_tool_call: boolean;
  tool_tokens: number;
  seconds: number;
  thinking_signals: string[];
  answer: string;
}

export interface ToolCheckModeScore {
  mode: string;
  passed: number;
  total: number;
  invalid_calls: number;
  text_tool_calls: number;
  mean_seconds: number;
  tool_tokens: number;
}

export interface ToolCheckReport {
  version: string;
  disclaimer: string;
  verdict: "works" | "works_with_loadout" | "not_usable";
  modes: ToolCheckModeScore[];
  errors: number;
  total_s: number;
  items: ToolCheckItem[];
}

export interface CodeCheckItem {
  task: string;
  title: string;
  kind: string;
  /** 1 for the first time through the set. */
  pass: number;
  solved: boolean;
  problem: string | null;
  request_failed: boolean;
  hidden_passed: number;
  hidden_total: number;
  steps: number;
  tool_calls: number;
  failed_calls: number;
  test_runs: number;
  files_changed: string[];
  /** The changed files as the model left them, kept when the task was not solved. */
  work?: Record<string, string>;
  seconds: number;
  thinking_signals: string[];
  answer: string;
}

export interface CodeCheckReport {
  version: string;
  disclaimer: string;
  passes: number;
  /** Tasks tried, and tasks solved in every pass. */
  tasks: number;
  solved: number;
  /** Tasks solved in some passes but not all. */
  sometimes: number;
  median_seconds: number;
  total_s: number;
  tool_calls: number;
  failed_calls: number;
  errors: number;
  context: number | null;
  /** The GPU only, not the whole PC. */
  gpu_wh_per_solved: number | null;
  usage?: { replies: number; unreported: number; input_tokens: number; cached_tokens: number; output_tokens: number };
  price?: Price;
  /** Reported tokens at the typed prices: an estimate, not a bill. */
  cost_usd?: number;
  items: CodeCheckItem[];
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
  /** Local result ID only. Replay targets and credentials are never saved. */
  repeat_of?: string | null;
  thinking_requested?: string;
  thinking_observed?: ThinkingObserved | null;
  thinking_forced?: boolean;
  run_type?: string;
  group?: string | null;
  label?: string | null;
  source?: string | null;
  gpu?: GpuTimeline | null;
  quality?: QualityReport | null;
  /** Tool check tasks and verdict (run type "tool-check"). */
  tool_check?: ToolCheckReport | null;
  /** Code check tasks and score (run type "code-check"). */
  code_check?: CodeCheckReport | null;
  agents?: MultiAgentReport | null;
}

interface TrialGroup {
  count: number;
  slots: number;
  context: number;
}
export interface TrialStudyReport {
  before: TrialGroup;
  after: TrialGroup;
  thinking: string;
  changes: string[];
  clears: boolean;
  rows: {
    metric: string;
    before: string[];
    after: string[];
    finding: "improved" | "regressed" | "no_direction" | "mixed" | "review";
    pairs: { a: number; b: number; trend: "improved" | "regressed" | "unchanged" | "within_noise" | "review"; delta: string }[];
  }[];
}

export type ChangeIntent = "build" | "slots" | "context" | "cache" | "control";
export interface ChangeReading {
  stamp: string;
  outcome: PerformanceOutcome;
  slots: number;
  context: number;
  thinking: string;
  scenarios: { scenario: string; matched: number; attempted: number; needed: number; outcome: PerformanceOutcome }[];
}
export interface ChangeCheck {
  before: ChangeReading;
  after: ChangeReading | null;
  intent_met: boolean | null;
  changes: string[];
  relative: "regression" | "inconclusive" | "no_regression_detected" | null;
  reasons: string[];
}

export interface PerformanceLimits {
  first_ms: number | null;
  reply_ms: number | null;
  min_tps: number | null;
  meet: number;
  scenario: string | null;
}
export type PerformanceOutcome = "met" | "missed" | "review";
export interface PerformanceReport {
  targets: PerformanceLimits;
  thinking: string;
  slots: number | null;
  outcome: PerformanceOutcome;
  reasons: string[];
  rows: {
    scenario: string;
    concurrency: number;
    attempted: number;
    needed: number;
    matched: number;
    misses: number[];
    missing: number[];
    errors: number;
    early: number;
    late_first: number;
    late_reply: number;
    slow_decode: number;
    first_p95_ms: number | null;
    reply_p95_ms: number | null;
    outcome: PerformanceOutcome;
  }[];
}

export interface CapacityLimits {
  p95_s: number;
  wall_s: number | null;
  fairness: number | null;
  min_tps: number | null;
}

export interface AgentCapacity {
  limits: CapacityLimits;
  highest: number | null;
  slots: number | null;
  thinking: string;
  turns: number;
  reasons: string[];
  levels: {
    agents: number;
    clears: boolean;
    trials: {
      run: number;
      p95_s: number | null;
      wall_s: number;
      fairness: number | null;
      tps: number;
      estimated_tps: boolean;
      errors: number;
      timeouts: number;
      misses: string[];
    }[];
  }[];
}

export type BenchRunType = "suite" | "thinking-pair" | "parallel-sweep" | "quality" | "multi-agent" | "tool-check" | "code-check";

export interface RunTypeInfo {
  id: BenchRunType;
  name: string;
  description: string;
}

/** US dollars per million tokens. Without a cached price, cached input is priced in full. */
export interface Price {
  input_per_m: number;
  cached_per_m: number | null;
  output_per_m: number;
}

/** What a run on a hosted model may cost (crates/anvil-core/src/bench/cost.rs). */
export interface Spend {
  price: Price | null;
  /** Start no further request once the run has cost this much. Needs `price`. */
  limit_usd: number | null;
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
  /** Code check: times to run the whole set (1 to 5). */
  passes?: number | null;
  /** Code check on a hosted model. */
  spend?: Spend;
  label: string | null;
  gpu_sampling: boolean | null;
}

export interface ProbeRequest {
  context_length?: number | null;
  quantization?: string | null;
  base_url: string;
  model: string;
  api_key: string | null;
  engine: EngineKind;
  engine_version: string | null;
}

export interface CapabilityPhase {
  expected: number;
  errors: number;
  empty: number;
  estimated: number;
  min_output: number | null;
  max_output: number | null;
  thinking: ThinkingObserved;
}

export interface CapabilityEvidence {
  context_length: number | null;
  quantization: string | null;
  correct_items: (number | null)[];
  schema_thinking: ThinkingObserved;
  single: CapabilityPhase;
  four: CapabilityPhase;
}

export interface CapabilityReport {
  /** Older reports cannot establish strict JSON or per-phase observations. */
  evidence?: CapabilityEvidence | null;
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

/** Ephemeral identity and observed setup returned by local detection. */
export interface VerificationRun {
  id: string;
  wait_s: number;
  battery: boolean | null;
  low_power: boolean | null;
  cpu_cores: number | null;
  gpu_pct: number | null;
  high_impact: number | null;
}
export interface VerificationReview {
  trend: RepeatReview["measures"][number]["trend"];
  pairs: [VerificationReview["trend"], VerificationReview["trend"]];
  reasons: ("order" | "setup" | "thinking" | "workload" | "conditions" | "timing" | "disagreement")[];
  markdown: string;
}

export interface RepeatTarget {
  base_url: string;
  model: string;
  engine: EngineKind;
  endpoint: string;
  version: string | null;
  context: number | null;
  slots: number | null;
  quant: string | null;
  kv_type: string | null;
  flash_attention: boolean | null;
}

export interface RepeatPreview {
  recipe: {
    workload: string;
    context_needed: number | null;
    levels: number[] | null;
    agent_turns: number | null;
    passes: number | null;
  };
  targets: RepeatTarget[];
}

export interface RepeatReview {
  notes: string[];
  measures: {
    metric: string;
    before: string;
    after: string;
    delta: string;
    trend: "improved" | "regressed" | "within_noise" | "unchanged" | "review";
    /** Sampling evidence or the specific reason a direction was withheld. */
    detail?: string;
  }[];
}

/** Matched questions or tasks. Counts describe outcomes only. */
export interface CheckRow {
  task: string;
  group: string;
  attempts: number;
  a_passed: number;
  b_passed: number;
  a_seconds: number;
  b_seconds: number;
}

export interface CodeSide {
  hosted: boolean;
  solved: number;
  tasks: number;
  passes: number;
  total_s: number;
  median_seconds: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  /** The GPU only, not the whole PC. */
  gpu_wh: number | null;
}

export interface Comparison {
  /** Two Code checks of the same tasks and number of runs. */
  code?: { a: CodeSide; b: CodeSide } | null;
  checks?: CheckRow[];
  /** Allowlisted measurements only, ready to preview and save locally. */
  private_markdown?: string | null;
  repeat?: RepeatReview | null;
  a: string;
  b: string;
  comparable: boolean;
  refused: string[];
  warnings: string[];
  rows: CompareRow[];
  quality: { a_accuracy: number; b_accuracy: number; within_noise?: boolean; a_total_s: number; b_total_s: number } | null;
  agents: { agents: number; a_tps: number; b_tps: number; a_p95_s: number; b_p95_s: number; a_wall_s: number; b_wall_s: number }[];
}

/** Progress events beyond the plain suite's. */
export type BenchProgressExtra =
  | { type: "phase"; index: number; total: number; label: string }
  | { type: "gpu"; sample: GpuSample }
  | { type: "quality"; done: number; total: number; id: string; passed: boolean; error: string | null }
  | { type: "tool_check"; done: number; total: number; id: string; mode: string; passed: boolean; error: string | null }
  | { type: "code_check"; done: number; total: number; id: string; title: string; solved: boolean; seconds: number; problem: string | null }
  | { type: "agent_turn"; agents: number; agent: number; turn: number; turns: number; latency_s: number; error: string | null }
  | { type: "probe"; step: string; detail: string };

import type { CheckStudyReport } from "./checkStudy";

export const benchApi = {
  checkStudy: (id: string, limit: number, cleanOnly: boolean) =>
    invoke<CheckStudyReport>("check_study", { id, limit, cleanOnly }),
  verificationReview: (template: string, runs: VerificationRun[], pause: number) =>
    invoke<VerificationReview>("verification_review", { template, runs, pause }),
  repeatPreview: (id: string) => invoke<RepeatPreview>("bench_repeat_preview", { id }),
  repeatStart: (id: string, target: RepeatTarget) => invoke<number>("bench_repeat_start", { id, target }),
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
  /** A whole reply delivered in one chunk has no client decode timing. */
  buffered?: boolean;
  draft_tokens?: number | null;
  draft_accepted?: number | null;
  /** A fixed-length request that stopped under 80% of its target. */
  ended_early?: boolean;
}

// Benchmark honesty (crates/anvil-core/src/bench/snapshot.rs, mod.rs, suite.rs). Optional: older
// result files lack them.

/** Where a setting came from: the engine's own report, the profile (assumed, not verified), or nobody. */
export type SettingProvenance = "engine" | "profile" | "unknown";

/** The settings every result records a source for, in display order. */
export const RESULT_SETTINGS = ["model", "quant", "context", "slots", "kv_type", "flash_attention", "thinking"] as const;
export type ResultSetting = (typeof RESULT_SETTINGS)[number];

/** Values a profile set: what the run assumed, never what the engine reported. */
export interface AssumedSettings {
  model?: string | null;
  quant?: string | null;
  /** Per slot, like the profile. */
  context?: number | null;
  parallel?: number | null;
  kv_type?: string | null;
  flash_attention?: boolean | null;
  thinking?: string | null;
}

/** The engine's report at run start. Top-level values are the engine's only (results from before
 *  0.5.1 have no `provenance` and may hold profile values: `source` "profile" says so). */
export interface ResultEngineState {
  /** "lmstudio-api", "ollama-ps", "llamacpp-props", "basalt-props", "none" (nothing reported), "profile" (old files). */
  source: string;
  quant?: string | null;
  /** llama.cpp: per slot; LM Studio: the whole loaded context; Ollama: per request. */
  context?: number | null;
  kv_type?: string | null;
  parallel?: number | null;
  model?: string | null;
  flash_attention?: boolean | null;
  assumed?: AssumedSettings;
  provenance?: Partial<Record<ResultSetting, SettingProvenance>>;
}

/** A setting the engine reported differently from the profile the run named. */
export interface SettingMismatch {
  setting: ResultSetting;
  profile: string;
  engine: string;
}

/** The payload sent to the community server (anvil-core `share::Submission`). */
export interface ShareSubmission {
  schema: string;
  install_id: string;
  result_id: string;
  created_at: string;
  anvil_version: string;
  engine: string;
  engine_version: string | null;
  model: string;
  suite: string;
  thinking: string;
  context: number | null;
  parallel: number | null;
  hardware: { os: string; cpu: string; ram_gb: number; gpus: string[]; vram_gb: number };
  validity: string;
  scenarios: { id: string; concurrency: number; prompt_tokens: number; max_tokens: number; n: number; ttft_s: number; prefill_tps: number; decode_tps: number; decode_cv: number; aggregate_tps: number; errors: number; output_tokens?: number; ended_early?: number }[];
  run_type?: string | null;
  thinking_observed?: string | null;
  quality?: { questions: number; passed: number; accuracy: number } | null;
  agents?: { turns: number; levels: { agents: number; aggregate_tps: number }[] } | null;
  quant?: string | null;
  kv_type?: string | null;
  settings_not_verified?: boolean;
  settings_mismatch?: string[];
}

export interface BenchResultExtras {
  /** Set while this result is shared with the community. */
  shared?: { at: string; server_id?: string | null; model: string } | null;
  engine_state?: ResultEngineState | null;
  /** The engine contradicted the profile: shown as "settings not verified". */
  settings_not_verified?: boolean;
  settings_mismatch?: SettingMismatch[];
}

export interface ScenarioResult {
  /** Output tokens per request: the length each rate was measured over. */
  output_tokens?: Stats;
  /** Prompt tokens per request as the server counted them. */
  prompt_tokens?: Stats;
  /** Total output tok/s of each round. */
  round_tps?: Stats;
  /** Requests of a fixed-length scenario that stopped under 80% of max_tokens. */
  ended_early?: number;
  /** ignore_eos was sent (the engine honours it), so the output length was fixed. */
  ignore_eos?: boolean;
  /** "tokenize" (the server counted the prompt) or "estimate" (about 4 characters per token). */
  prompt_sizing?: string;
}

export interface Scenario {
  /** Asks for exactly max_tokens (ignore_eos where the engine honours it). */
  fixed_output?: boolean;
}

export interface CompareRow {
  /** Either side ended early: its decode is for a shorter run and is not compared. */
  ended_early?: boolean;
  /** The number the scenario is read for ("decode speed", "prefill speed", "total throughput"). */
  metric?: string;
  a_primary?: number;
  b_primary?: number;
  /** The change is within the runs' own spread; change_pct is then null. */
  within_noise?: boolean;
}

export interface CommunityResult {
  /** v2: quant as the engine reported it (or read from the file name); null when unknown. */
  quant?: string | null;
  kvType?: string | null;
  /** Server plausibility flags ("aggregate_implausible:parallel-4", "few_runs:chat"). */
  flags?: string[];
}

// Integrations and presets (crates/anvil-core/src/integrations.rs, presets.rs).

export type ToolId =
  | "claude-code"
  | "opencode"
  | "continue"
  | "aider"
  | "cline"
  | "roo-code"
  | "zed"
  | "open-webui"
  | "curl"
  | "python"
  | "typescript";

export interface ToolInfo {
  id: ToolId;
  name: string;
  tagline: string;
  monogram: string;
  color: string;
  protocol: "anthropic" | "openai";
  docs: string[];
  strata_harness: string | null;
}

export interface IntegrationEndpoint {
  engine: EngineKind;
  /** Server root, e.g. http://127.0.0.1:1234 (a trailing /v1 is ignored). */
  base_url: string;
  model: string;
  api_key: string | null;
  context: number | null;
  max_output: number | null;
  thinking: Thinking;
}

/** Derived from the selected endpoint, without contacting it or retrieving stored credentials. */
export interface IntegrationTarget {
  root: string;
  openai: string;
  anthropic: string;
  docker: string;
  loopback: boolean;
  https: boolean;
  anthropic_supported: boolean;
  cloud_tag: boolean;
  max_input: number;
  max_output: number;
}

export interface GeneratedFile {
  path_hint: string;
  language: string;
  content: string;
  merge: boolean;
}

export interface EnvVar {
  name: string;
  value: string;
}

export interface Integration {
  tool: ToolId;
  title: string;
  files: GeneratedFile[];
  env: EnvVar[];
  notes: string[];
  run: string | null;
}

export interface EnvironmentReport {
  entries: { name: string; state: "match" | "different" | "missing" | "repeated" | "unverified" | "present" | "empty" }[];
  ignored: number;
}

/** Field names come only from the generated settings. The existing values stay in Rust. */
export interface ConfigReview {
  path: string;
  action: "create" | "merge" | "replace" | "unchanged";
  previous_bytes: number | null;
  proposed_bytes: number;
  backup: string | null;
  changes: { field: string; state: "missing" | "different" | "match" | "structure" }[];
  kept: number;
  blocked: string | null;
  revision: string;
}

export interface WriteOutcome {
  path: string;
  backup: string | null;
  unchanged: boolean;
  merged: boolean;
}

export type UseCase = "agent" | "chat" | "extraction" | "long-documents";

export interface Preset {
  id: string;
  engine: EngineKind;
  use_case: UseCase;
  title: string;
  summary: string;
  context: number;
  parallel: number;
  thinking: Thinking;
  kv_cache: string | null;
  flash_attention: boolean | null;
  temperature: number | null;
  port: number | null;
  why: string[];
  tools: string[];
}

export interface Guide {
  id: string;
  title: string;
  engine: EngineKind | null;
  steps: string[];
}

export interface PresetsView {
  presets: Preset[];
  guides: Guide[];
}

export interface StrataPreset {
  name: string;
  model: string | null;
  context: number | null;
  use_case: string | null;
  active: boolean;
  decode_tok_s: number | null;
  gain_pct: number | null;
}

// Model Hub (Discover page). Shapes mirror anvil-core library::hub; schema in docs/MODEL-HUB.md.

export type HubSort = "fit" | "intelligence" | "size" | "popularity" | "newest";

export type HubPresence = "complete" | "partial" | "missing" | "conflict";
export interface HubRequirements {
  min_context?: number;
  recommended?: boolean;
  input?: "image" | "audio";
  runtime?: "ollama" | "lmstudio" | "mlx";
  thinking?: "off" | "always" | "none" | "hybrid" | "effort";
  scored?: boolean;
  max_bytes?: number;
  quant?: string;
  single?: boolean;
  gpu?: "headroom" | "gpu";
  library?: HubPresence;
}

export type HubCriterion = Exclude<keyof HubRequirements, "recommended"> | "fits_only";

export interface HubScreen {
  licenses: string[];
  labels: string[];
  models_before: number;
  variants_before: number;
  /** Number of extra models after dropping just one requirement. */
  relax: Partial<Record<HubCriterion, number>>;
}

export interface HubFilter {
  requirements?: HubRequirements;
  /** Keep models with at least one variant estimated to fit, including CPU offload. */
  fits_only?: boolean;
  strength?: string | null;
  /** "permissive" (Apache-2.0 or MIT) or an exact license id. */
  license?: string | null;
  query?: string | null;
  sort?: HubSort;
  /** Frontier model id to compare against; Claude Opus 5.5 when empty. */
  reference?: string | null;
}

export interface HubScore {
  value: number;
  variant: string;
  index_version: string;
  source_url: string;
  as_of: string;
}

export interface HubScores {
  aa_intelligence: HubScore | null;
  aa_coding: HubScore | null;
  aa_math: HubScore | null;
}

export interface HubQuantFile {
  path: string;
  bytes: number;
}

export interface HubQuant {
  label: string;
  bytes: number;
  /** The part of bytes that stays on disk (lookup tables); absent when there is none. */
  lookup_bytes?: number;
  files: HubQuantFile[];
}

export interface HubModel {
  id: string;
  family: string;
  name: string;
  publisher: string;
  base_repo: string;
  params_b: number | null;
  active_params_b: number | null;
  context: number;
  license: string;
  released: string | null;
  modalities: string[];
  strengths: string[];
  gguf: { repo: string; quants: HubQuant[]; mmproj: HubQuantFile | null };
  ollama: string | null;
  lmstudio: string | null;
  /** MLX builds (whole Hugging Face repos for mlx_lm.server), smallest first. */
  mlx?: MlxBuild[];
  settings: {
    context: number;
    temperature: number | null;
    top_p: number | null;
    top_k: number | null;
    thinking: "hybrid" | "always" | "effort" | "none";
    thinking_default: "on" | "off";
  };
  popularity: { hf_downloads_30d: number | null; source_url: string; as_of: string };
  scores: HubScores;
  notes: string;
}

export interface HubQuantFit {
  /** Name and byte counts from the local scan, in required file order. No paths. */
  inventory?: { state: HubPresence; present: boolean[]; outside_destination?: boolean; projector?: HubPresence | null };
  label: string;
  bytes: number;
  fit: FitLabel;
  downloaded: boolean;
}

export interface HubEntry {
  model: HubModel;
  quants: HubQuantFit[];
  best_fit: FitLabel;
  pct_of_reference: number | null;
}

export interface FrontierModel {
  id: string;
  name: string;
  organization: string;
  released: string | null;
  open_weights: boolean;
  scores: HubScores;
}

export interface HubIndexInfo {
  name: string;
  version: string;
  url: string;
  note: string;
}

export interface HubView {
  screen?: HubScreen;
  entries: HubEntry[];
  frontier: FrontierModel[];
  reference: string | null;
  index: HubIndexInfo;
  version: string;
  updated: string;
  vram_bytes: number;
  /** RAM left after the GPU allocation on unified systems. */
  ram_bytes: number;
  unified: boolean;
  ram_available_bytes: number;
}

export interface HubRefreshInfo {
  version: string;
  updated: string;
  models: number;
}


// ─── Model library and engine management (issues #6, #8, #9, #11, #12, #13) ───
// Declaration merging keeps the additions to existing types in this block.

export interface SsmShape {
  conv_kernel: number;
  state_size: number;
  inner_size: number;
  group_count: number;
}

export interface GgufInfo {
  /** Per-layer KV heads when the header stores an array (0 = no KV cache in that layer). */
  head_count_kv_per_layer?: number[] | null;
  /** Hybrid attention: only every n-th layer keeps a KV cache (Qwen3-Next, Qwen3.5, Qwen3.6). */
  full_attention_interval?: number | null;
  ssm?: SsmShape | null;
}

export interface FitEstimate {
  /** Recurrent state of hybrid and state-space models, included in the total. */
  recurrent_state_bytes?: number;
  /** GPU memory the verdict was measured against (75% of RAM on Apple Silicon by default). */
  vram_bytes?: number;
  /** How the estimate was made, in plain language. */
  notes?: string[];
}

export interface Settings {
  /** Share of RAM counted as GPU memory on unified-memory machines, 0.1 to 1.0. */
  unified_gpu_share?: number | null;
}

export interface LlamaCppBuild {
  /** Folder name (Anvil's builds) or absolute folder path (external builds). */
  id: string;
  tag: string;
  dir: string;
  server: string;
  active: boolean;
  /** Installed by Anvil; external builds are never removed by Anvil. */
  managed: boolean;
}

export type UpdateState = "up_to_date" | "update_available" | "newer" | "not_installed" | "unknown";

export interface UpdateCheck {
  kind: EngineKind;
  name: string;
  installed: string | null;
  latest: string | null;
  state: UpdateState;
  source: string;
  release_url: string;
  /** The user picked an older version while a newer one is on disk: not flagged. */
  held?: boolean;
  /** `installed` is what the running server says (engines Anvil only connects to). */
  running?: boolean;
}

/** One version of an engine on this PC (the Versions dialog). */
export interface EngineVersion {
  kind: EngineKind;
  id: string;
  version: string;
  dir: string;
  path: string;
  in_use: boolean;
  /** Downloaded by Anvil, so Anvil can remove it. */
  managed: boolean;
}

export interface EngineVersions {
  kind: EngineKind;
  versions: EngineVersion[];
  can_download: boolean;
  can_add_folder: boolean;
}

export interface ReleaseRow {
  tag: string;
  published_at: string | null;
  notes_url: string;
  prerelease: boolean;
  /** The one Update installs. */
  recommended: boolean;
  /** Download size for this PC: `null` when it has no build for it, 0 when unknown. */
  size: number | null;
}

export type RunState = "starting" | "running" | "external" | "stopped" | "crashed";

export interface EngineRun {
  key: string;
  engine: EngineKind;
  base_url: string;
  state: RunState;
  pid: number | null;
  exit_code: number | null;
  started_at: string | null;
  command: string[];
  last_lines: string[];
  loaded_models: string[];
  version: string | null;
  can_restart: boolean;
  note: string | null;
  /** Context of the loaded model, as the server reports it. */
  context?: number | null;
  /** Parallel slots of the profile Anvil started it with. */
  slots?: number | null;
}

export type DownloadState = "queued" | "running" | "paused" | "done" | "failed" | "cancelled";

export interface DownloadItem {
  id: string;
  repo: string;
  path: string;
  dest: string;
  sha256: string | null;
  total: number;
  downloaded: number;
  state: DownloadState;
  error: string | null;
  added_at: string;
  finished_at: string | null;
  speed_bps: number;
  eta_s: number | null;
  connections: number;
  /** A passing note while it runs, such as an automatic retry after a lost connection. */
  notice?: string | null;
}

/** How model downloads use the network (anvil-core downloads::DownloadSettings). */
export interface DownloadSettings {
  /** Megabytes per second for all downloads together; 0 is no limit. */
  speed_limit_mbps: number;
  /** Connections per large file, 1 to 8. */
  connections: number;
  /** Files at once, 1 to 4. */
  max_active: number;
  /** Wait and resume on its own when a connection drops or stalls. */
  auto_retry: boolean;
  /** Hold downloads while a benchmark runs, and start them again when it ends. */
  pause_during_bench: boolean;
}

export const DEFAULT_DOWNLOAD_SETTINGS: DownloadSettings = { speed_limit_mbps: 0, connections: 4, max_active: 2, auto_retry: true, pause_during_bench: true };
/** The stable preset (anvil-core DownloadSettings::stable): keeps the user's limit, else 10 MB/s. */
export function stableDownloadSettings(d: DownloadSettings): DownloadSettings {
  return { speed_limit_mbps: d.speed_limit_mbps > 0 ? d.speed_limit_mbps : 10, connections: 1, max_active: 1, auto_retry: true, pause_during_bench: d.pause_during_bench ?? true };
}

export interface Settings {
  downloads?: DownloadSettings;
}

export interface EnqueueRequest {
  repo: string;
  path: string;
  sha256: string | null;
  size: number | null;
}

export type AdoptStatus = "ready" | "in_library" | "conflict" | "duplicate" | "other_drive";
export type AdoptMode = "link" | "move_and_link_back";

export interface AdoptCandidate {
  path: string;
  root: string;
  repo: string | null;
  file_name: string;
  size: number;
  target: string;
  status: AdoptStatus;
  mmproj: boolean;
  extra_shard: boolean;
}

export interface ModelMoveItem {
  from: string;
  to: string;
  size: number;
  /** "copy": a vision projector other models in the folder still use (the original stays). */
  action: "move" | "copy";
}

/** One file a delete removes (anvil-core library::remove::RemoveItem). */
export interface RemoveItem {
  path: string;
  size: number;
  /** Another name (hard link) of the file listed before it: frees no more space. */
  link: boolean;
  projector: boolean;
}

export interface RemovePlan {
  items: RemoveItem[];
  freed_bytes: number;
  kept_projectors: string[];
  /** Engines whose own folder held the model: they stop seeing it. */
  engines: string[];
  /** Names outside the scanned folders keep the data on disk (macOS and Linux tell). */
  unseen_links: boolean;
  /** Profiles that use the model. */
  profiles: string[];
}

export interface RemoveOutcome {
  removed: string[];
  failed: [string, string][];
  freed_bytes: number;
}

export interface ModelMovePlan {
  items: ModelMoveItem[];
  /** Bytes written at the destination (0 for a rename on the same drive). */
  total_bytes: number;
  /** Bytes freed where the model was. */
  freed_bytes: number;
  dest_root: string;
  same_drive: boolean;
  /** The destination joins the folders Anvil scans, so the model stays in the library. */
  adds_folder: boolean;
  /** Hard links of the file elsewhere: after a move to another drive they keep their own copy. */
  linked_elsewhere: string[];
  /** The engine whose own folder the model leaves (it stops seeing the model). */
  leaves_engine_folder: string | null;
}

export interface MoveProgress {
  done: number;
  total: number;
  file: string;
}

export interface MoveOutcome {
  moved: [string, string][];
  new_path: string;
  left_behind: string[];
  profiles_updated: string[];
  folder_added: boolean;
}

export interface AdoptOutcome {
  source: string;
  target: string;
  mode: AdoptMode;
  verified: boolean;
}

// "Your build: what to expect" (Builds page). Shapes mirror anvil-core library::builds; data and
// sources in data/builds.json and docs/BUILDS.md. Every speed is a community report.
export type BuildTierKind = "gpu" | "multi_gpu" | "cpu" | "apple" | "apu";
export type BuildPlacement = "gpu" | "moe_offload" | "layer_offload" | "cpu" | "unified";
export type BuildBasis = "same_model_this_tier" | "same_model_other_tier" | "tier_similar_placement";

export interface BuildReport {
  model: string;
  moe: boolean | null;
  active_b: number | null;
  in_ranges: boolean;
  hub_id: string | null;
  quant: string | null;
  context: number | null;
  engine: string;
  flags: string;
  placement: BuildPlacement;
  setup: string;
  decode_tps: number;
  prefill_tps: number | null;
  test: string;
  source_url: string;
  date: string;
  verified: boolean;
  note: string;
  /** "community", or "reference_pc" for the owner's own runs (docs/RESULTS-exia.md). */
  origin: string;
}

export interface BuildCaveat {
  text: string;
  source_url: string;
}

export interface BuildTier {
  id: string;
  name: string;
  kind: BuildTierKind;
  memory_gb: number;
  typical: { vram_gb: number; ram_gb: number };
  examples: string[];
  summary: string;
  next: string | null;
  reports: BuildReport[];
  caveats: BuildCaveat[];
}

export interface BuildReportRef {
  tier_id: string;
  model: string;
  setup: string;
  decode_tps: number;
  prefill_tps: number | null;
  test: string;
  source_url: string;
  date: string;
  origin: string;
}

export interface BuildSpeed {
  decode_low: number;
  decode_high: number;
  prefill_low: number | null;
  prefill_high: number | null;
  basis: BuildBasis;
  label: string;
  reports: BuildReportRef[];
}

export type BuildReason = "same_tier" | "other_tier" | "proxy" | "snippet" | "atypical"
  | "placement" | "different_model" | "architecture" | "active_size" | "invalid_speed";
export interface BuildAssessment {
  reason: BuildReason;
  used: boolean;
  quant_match: boolean | null;
}
export interface BuildSupport {
  model_id: string;
  quant: string;
  basis: BuildBasis | null;
  assessments: BuildAssessment[];
  withheld: {
    source_row: number;
    removed: number;
    remaining: number;
    decode: [number, number] | null;
    prefill: [number, number] | null;
  }[];
}
export interface BuildObservation {
  tier: string;
  report: BuildReport;
  matching: number[];
}
export interface BuildEvidenceBook {
  rows: BuildObservation[];
  full_gpu: BuildSupport | null;
  offload: BuildSupport | null;
}

export interface BuildPick {
  model_id: string;
  name: string;
  repo: string;
  quant: string;
  bytes: number;
  files: string[];
  file_bytes?: number[];
  fit: FitLabel;
  gpu_share: number;
  score: number | null;
  params_b: number | null;
  active_params_b: number | null;
  expected: BuildSpeed | null;
  notes: string[];
  downloaded: boolean;
}

export interface BuildPlan {
  full_gpu: BuildPick | null;
  offload: BuildPick | null;
  offload_is_step_up: boolean;
}

export interface BuildView {
  evidence?: BuildEvidenceBook;
  version: string;
  updated: string;
  label: string;
  note: string;
  machine: { kind: BuildTierKind; memory_gb: number; gpu_count: number; largest_gpu_gb: number; ram_gb: number };
  matched: { tier_id: string; exact: boolean; reason: string };
  tier: BuildTier;
  browsing: boolean;
  budget: { vram_bytes: number; ram_bytes: number };
  plan: BuildPlan;
  upgrade: { tier: BuildTier; plan: BuildPlan; unlocks: string[] } | null;
  tiers: { id: string; name: string; kind: BuildTierKind; memory_gb: number }[];
}

export interface BudgetMachine {
  gpu_gib: number;
  ram_gib: number;
  shared: boolean;
  gpu_reserve_gib: number;
  ram_reserve_gib: number;
}
export interface BudgetChoice { model_id: string; quant: string }
export interface BudgetPlacement { fit: FitLabel; extra_gpu_bytes: number; extra_ram_bytes: number }
export interface BudgetLoad {
  resident_bytes: number;
  disk_bytes: number;
  projector_bytes: number;
  before: BudgetPlacement;
  after: BudgetPlacement;
}
export interface BudgetComparison {
  baseline: BuildView["budget"];
  proposed: BuildView["budget"];
  stack: BudgetLoad | null;
  options: { choice: BudgetChoice; name: string; context: number; load: BudgetLoad }[];
}

export const buildsApi = {
  /** This PC's tier and plan, or another tier's (`tier`) with that tier's typical memory. */
  buildBudget: (baseline: BuildView["budget"], machine: BudgetMachine, vision: boolean, choices: BudgetChoice[]) =>
    invoke<BudgetComparison>("build_budget", { baseline, machine, vision, choices }),
  buildView: (tier: string | null) => invoke<BuildView>("build_view", { tier }),
};

// ─── Storage insights (Hardware page, Models hint) ───

export type StorageBus = "nvme" | "sata" | "usb" | "sas" | "raid" | "virtual" | "other";
export type StorageMedia = "ssd" | "hdd" | "unknown";
/** Always inferred from the PCI parent chain: show it as "likely". */
export type StorageAttachment = "cpu" | "chipset" | "unknown";

export interface PcieLink {
  current_gen: number | null;
  current_width: number | null;
  max_gen: number | null;
  max_width: number | null;
}

export interface StorageVolume {
  mount: string;
  label: string | null;
  total_bytes: number;
  free_bytes: number;
}

export interface StorageDrive {
  id: string;
  model: string;
  bus: StorageBus;
  media: StorageMedia;
  size_bytes: number;
  volumes: StorageVolume[];
  link: PcieLink | null;
  attachment: StorageAttachment;
  attachment_basis: string;
  chipset: string | null;
  shares_uplink_with: string[];
  smr_suspected: boolean;
}

export type SpeedKind = "read" | "write";

export interface SpeedResult {
  drive_id: string;
  mount: string;
  kind: SpeedKind;
  bytes: number;
  seconds: number;
  /** Decimal MB/s. */
  mb_per_s: number;
  /** File name read, or "temporary file". */
  source: string;
  cache_bypassed: boolean;
  at: string;
}

export type AdviceLevel = "good" | "info" | "warn";

export interface StorageAdviceItem {
  level: AdviceLevel;
  drive_id: string | null;
  title: string;
  detail: string;
}

export interface DriveRank {
  drive_id: string;
  mount: string | null;
  read_mbps: number;
  measured: boolean;
  load_s: number;
  eligible: boolean;
  reason: string;
}

export interface ModelLoad {
  name: string;
  bytes: number;
  fits_memory: boolean;
  loads: { drive_id: string; seconds: number }[];
}

export interface MovePlan {
  from_mount: string;
  to_drive_id: string;
  to_mount: string;
  target_dir: string;
  bytes: number;
  saves_s: number;
  steps: string[];
}

export interface StorageView {
  drives: StorageDrive[];
  speeds: SpeedResult[];
  advice: {
    ranking: DriveRank[];
    best: string | null;
    advice: StorageAdviceItem[];
    models: ModelLoad[];
    move_plan: MovePlan | null;
    /** Plans for every other suitable drive; `saves_s` below zero means slower. */
    move_plans: MovePlan[];
  };
  library_dir: string;
  library_mount: string | null;
}

export const storageApi = {
  overview: (fresh = false) => invoke<StorageView>("storage_overview", { fresh }),
  /** Read is read-only. Write needs `confirmed` on a hard drive. Returns the updated view. */
  speedTest: (drive: string, kind: SpeedKind, confirmed: boolean) =>
    invoke<StorageView>("storage_speed_test", { drive, kind, confirmed }),
  hint: () => invoke<StorageAdviceItem | null>("storage_hint"),
};

// Specialized models (Discover page). Shapes mirror anvil-core library::specialized; schema in docs/SPECIALIZED.md.

export type SpecializedCategoryId = "images" | "documents" | "speech" | "embeddings" | "vision" | "code" | "other";
export type CommercialUse = "yes" | "restricted" | "no";

export interface SpecializedFilter {
  category?: string | null;
  fits_only?: boolean;
  commercial_only?: boolean;
  query?: string | null;
}

export interface SpecializedCategory {
  id: string;
  label: string;
  description: string;
}

export interface SpecializedLicense {
  id: string;
  commercial: CommercialUse;
  note: string | null;
  url: string | null;
}

export interface SpecializedVram {
  gb: number | null;
  precision: string | null;
  cpu_ok: boolean;
  source: string | null;
  note: string | null;
}

export interface SpecializedRun {
  runtime: string;
  url: string | null;
  steps: string[];
}

export interface SpecializedFile {
  path: string;
  bytes: number;
  role: string | null;
}

export interface SpecializedDownload {
  label: string;
  repo: string;
  gated: boolean;
  bytes: number;
  files: SpecializedFile[];
  note: string | null;
}

export interface SpecializedModel {
  id: string;
  name: string;
  publisher: string;
  category: string;
  tasks: string[];
  summary: string;
  good_at: string[];
  limits: string[];
  params_b: number | null;
  released: string | null;
  license: SpecializedLicense;
  vram: SpecializedVram;
  run: SpecializedRun[];
  downloads: SpecializedDownload[];
  popularity: { hf_downloads_30d: number | null; likes: number | null; source_url: string; as_of: string };
  links: { label: string; url: string }[];
  notes: string;
}

export interface SpecializedOptionFit {
  label: string;
  bytes: number;
  fit: FitLabel;
  downloadable: boolean;
  downloaded: boolean;
}

export interface SpecializedEntry {
  model: SpecializedModel;
  fit: FitLabel;
  options: SpecializedOptionFit[];
}

export interface SpecializedView {
  entries: SpecializedEntry[];
  categories: SpecializedCategory[];
  /** [category id, models in it] over the whole list. */
  counts: [string, number][];
  version: string;
  updated: string;
  vram_bytes: number;
  ram_bytes: number;
}

export interface SpecializedRefreshInfo {
  version: string;
  updated: string;
  models: number;
}

// Engines installed from one GitHub release file (KoboldCpp, llamafile, llama-swap).
export const engineMoreApi = {
  /** Download the engine's release file into the Anvil engines folder; progress arrives as `install` job events. */
  installRelease: (kind: EngineKind) => invoke<number>("engine_install_release", { kind }),
  /** Every version of an engine on this PC. */
  /** Set probe to false for an on-disk inventory that never runs an executable. */
  versions: (kind: EngineKind, probe?: boolean) => invoke<EngineVersions>("engine_versions", { kind, probe }),
  /** Recent releases, for engines Anvil downloads. */
  releases: (kind: EngineKind, force = false) => invoke<ReleaseRow[]>("engine_releases", { kind, force }),
  /** Download versions next to the others, as one `install` job; the one in use stays in use. */
  versionsDownload: (kind: EngineKind, tags: string[]) => invoke<number>("engine_versions_download", { kind, tags }),
  versionUse: (kind: EngineKind, id: string) => invoke<void>("engine_version_use", { kind, id }),
  versionsRemove: (kind: EngineKind, ids: string[]) => invoke<void>("engine_versions_remove", { kind, ids }),
  /** List the versions in a folder the user keeps; how many it holds. */
  versionsAddFolder: (kind: EngineKind, folder: string) => invoke<number>("engine_versions_add_folder", { kind, folder }),
};
// ---- Optimize page: setup optimizer and prompt builder (docs/OPTIMIZE.md) ----

export type OptimizeGoal = "subagents" | "coding-agent" | "extraction" | "long-documents" | "chat";

export const GOAL_LABELS: Record<OptimizeGoal, string> = {
  subagents: msg("Several subagents on one model"),
  "coding-agent": msg("Coding agent (Claude Code, OpenCode)"),
  extraction: msg("Batch JSON extraction"),
  "long-documents": msg("Long documents"),
  chat: msg("Plain chat"),
};

/** Where a recommendation comes from. */
export type Evidence = "measured" | "estimate" | "rule_of_thumb" | "engine_default";

export interface OptimizeRequest {
  goal: OptimizeGoal;
  engine: EngineKind;
  /** The engine's model id; used in client configs. */
  model: string;
  /** GGUF file for the memory estimate and llama.cpp profiles. Never put into client configs. */
  model_path: string | null;
  agents: number | null;
  context: number | null;
  draft_model: string | null;
  base_url: string | null;
}

export interface OptimizeAdvice {
  id: string;
  label: string;
  value: string;
  why: string;
  evidence: Evidence;
  apply: string | null;
}

export interface TradeOff {
  title: string;
  text: string;
  evidence: Evidence;
}

export interface Recommendation {
  goal: OptimizeGoal;
  engine: EngineKind;
  profile: Profile;
  slots: number;
  context_per_slot: number;
  total_context: number;
  kv_cache: string;
  fit: (FitEstimate & { vram_bytes?: number; notes?: string[] }) | null;
  kv_per_slot_bytes: number | null;
  advice: OptimizeAdvice[];
  tradeoffs: TradeOff[];
  warnings: string[];
  launch: string[];
  verify_levels: number[];
  clients: Integration[];
}

export interface SavedPrompt {
  id: string;
  name: string;
  template: string;
  created_at: string;
  markdown: string;
}

export interface PromptLibrary {
  /** Category id to the user's own dropdown options. */
  options: Record<string, string[]>;
  saved: SavedPrompt[];
}

// ---- Tuner: measured search over llama.cpp settings (docs/TUNER.md) ----

export type TuneSpec = { kind: "off" } | { kind: "mtp"; n_max: number | null } | { kind: "draft"; n_max: number | null };

export interface TuneSettings {
  spec: TuneSpec;
  cpu_moe: number | null;
  gpu_layers: number | null;
  batch: [number, number] | null;
  kv: string | null;
  threads: number | null;
}

export type TuneAxis = "baseline" | "speculative" | "draft-length" | "offload" | "batch" | "kv-cache" | "threads" | "confirm";
export type TrialStatus = "ok" | "does-not-fit" | "failed" | "cancelled";

export interface TuneMeasures {
  decode_tps: number;
  decode_cv: number;
  decode_n: number;
  prompt_tps: number;
  prompt_wait_s: number;
  parallel_tps: number | null;
  vram_peak_mb: number | null;
  vram_total_mb: number | null;
  ram_mb: number | null;
  load_s: number;
  draft_acceptance: number | null;
}

export interface TuneCandidate {
  index: number;
  axis: TuneAxis;
  settings: TuneSettings;
  description: string;
}

export interface TuneTrial extends TuneCandidate {
  status: TrialStatus;
  message: string | null;
  measures: TuneMeasures | null;
  score: number;
  kept: boolean;
}

export type TuneProgress = { kind: "starting"; candidate: TuneCandidate } | { kind: "finished"; trial: TuneTrial; leader: string | null };

export interface TuneOutcome {
  best: TuneSettings;
  improved: boolean;
  speedup: number | null;
  baseline_score: number | null;
  best_score: number | null;
  note: string | null;
}

export interface TuneReport {
  id: string;
  created_at: string;
  anvil_version: string;
  goal: OptimizeGoal;
  model: string;
  engine_version: string | null;
  trials: TuneTrial[];
  outcome: TuneOutcome;
  profile: Profile;
  minutes: number;
}

export interface TuneRequest {
  goal: OptimizeGoal;
  model_path: string;
  profile: Profile | null;
  draft_model: string | null;
  context: number | null;
  agents: number | null;
  max_trials: number | null;
  minutes: number | null;
}

export const TUNE_AXIS_LABELS: Record<TuneAxis, string> = {
  baseline: msg("Optimizer's pick"),
  speculative: msg("Speculative decoding"),
  "draft-length": msg("Draft length"),
  offload: msg("GPU / RAM split"),
  batch: msg("Batch sizes"),
  "kv-cache": msg("KV cache"),
  threads: msg("CPU threads"),
  confirm: msg("Confirm run"),
};

export const tuneApi = {
  /** Start a tune; progress arrives as `job://progress` kind "tune" (`TuneProgress`), `job://done` carries the report id. Stop with `api.jobCancel`. */
  run: (req: TuneRequest) => invoke<number>("tune_run", { req }),
  list: () => invoke<TuneReport[]>("tune_list"),
};

export type ResponseRuleKind = "expected" | "contains" | "excludes" | "starts_with" | "max_chars" | "object" | "field" | "string_at";
export interface ResponseRule { kind: ResponseRuleKind; pointer?: string; value?: string }
export interface ResponseRecipe { version: 1; rules: ResponseRule[] }
export interface ResponseCase { baseline: string | null; candidate: string | null; expected: string | null }
export interface ResponseRequest { recipe: ResponseRecipe; cases: ResponseCase[] }
export type ResponseStatus = "passed" | "empty" | "different" | "missing_text" | "forbidden" | "prefix" | "too_long" | "invalid_json" | "wrong_type" | "missing_field";
export interface ResponseCounts {
  baseline_n: number;
  baseline_pass: number;
  candidate_n: number;
  candidate_pass: number;
  both_pass: number;
  both_fail: number;
  gained: number;
  lost: number;
}
export interface ResponseReport {
  overall: ResponseCounts;
  per_rule: ResponseCounts[];
  rows: { baseline: ResponseStatus[] | null; candidate: ResponseStatus[] | null }[];
  /** Contains only counts and fixed labels. No replies, pointers or literals. */
  markdown: string;
}

export const optimizeApi = {
  evaluate: (req: ResponseRequest) => invoke<ResponseReport>("prompt_evaluate", { req }),
  parseRecipe: (text: string) => invoke<ResponseRecipe>("prompt_recipe_parse", { text }),
  parseCases: (text: string) => invoke<ResponseCase[]>("prompt_cases_parse", { text }),
  setup: (req: OptimizeRequest) => invoke<Recommendation>("optimize_setup", { req }),
  promptsGet: () => invoke<PromptLibrary>("prompts_get"),
  promptOptionAdd: (category: string, value: string) => invoke<PromptLibrary>("prompt_option_add", { category, value }),
  promptOptionRemove: (category: string, value: string) => invoke<PromptLibrary>("prompt_option_remove", { category, value }),
  promptSave: (name: string, template: string, markdown: string) => invoke<SavedPrompt>("prompt_save", { name, template, markdown }),
  promptDelete: (id: string) => invoke<PromptLibrary>("prompt_delete", { id }),
};


// Pre-run check: programs that would skew a benchmark.
export interface PreflightFinding {
  pid: number;
  name: string;
  kind: "game" | "llm_server" | "browser" | "creative" | "capture" | "launcher" | "other";
  cpu_pct: number;
  ram_bytes: number;
  vram_bytes: number | null;
  reason: string;
  impact: "high" | "medium";
}

export interface Preflight {
  findings: PreflightFinding[];
  other_vram_bytes: number | null;
  total_cpu_pct: number;
  summary: string;
}

export const preflightApi = {
  check: (engine: EngineKind | null) => invoke<Preflight>("bench_preflight", { engine }),
};

// Newcomer and power-user layer: raw arguments and environment per profile, the command preview,
// import/export bundles (anvil-core transfer), the disk footprint and the first-run guide state.

export interface Profile {
  /** Raw arguments appended last, verbatim (llama.cpp and `lms load`). */
  args?: string[];
  /** Environment variables for the engine process. */
  env?: Record<string, string>;
}

/** How much the UI explains: "new" to local models, "some" (uses LM Studio or Ollama), or
 * "expert" (runs llama.cpp themselves). See src/lib/experience.tsx. */
export type Experience = "new" | "some" | "expert";

export interface Settings {
  /** The first-run guide was finished or skipped. */
  onboarded?: boolean;
  /** Missing or null until the user picks a level (the first-run guide asks). */
  experience?: Experience | null;
  /** Check for Anvil updates at start-up and every 6 hours (default on). */
  update_checks?: boolean;
  /** System notifications when long work ends while Anvil is in the background (default on). */
  notifications?: boolean;
  /** Open editors with advanced options showing. */
  show_advanced?: boolean;
}

export interface CommandPreview {
  program: string;
  args: string[];
  env: [string, string][];
  line: string;
  warnings: string[];
  errors: string[];
}

export interface ArgsPreview {
  parsed: string[];
  parse_error: string | null;
  command: CommandPreview;
}

export type BundleFormat = "json" | "toml";
export type ImportStatus = "new" | "same" | "changed" | "invalid";

export interface ImportItem {
  name: string;
  engine: string;
  status: ImportStatus;
  problems: string[];
  /** Environment variable names the profile sets (values left out). */
  env?: string[];
  /** Raw arguments added to the engine command line. */
  args?: string[];
  /** The environment or raw arguments are new here or differ from the local profile. */
  runs_changed?: boolean;
}

export interface ImportPlan {
  exported_at: string;
  anvil_version: string;
  profiles: ImportItem[];
  has_settings: boolean;
  settings_changes: string[];
}

export interface ImportOutcome {
  added: string[];
  replaced: string[];
  skipped: string[];
  settings_applied: boolean;
}

export interface ExportOutcome {
  path: string;
  text: string;
  profiles: number;
}

export type HomeSource = "env" | "portable" | "default";

export interface FootprintEntry {
  name: string;
  purpose: string;
  exists: boolean;
  bytes: number;
  user_data: boolean;
}

export interface Footprint {
  home: string;
  source: HomeSource;
  entries: FootprintEntry[];
  total_bytes: number;
}

/** A llama-server command read into a profile, unsaved (anvil-core command_import). */
export interface CommandImport {
  profile: Profile;
  notes: string[];
  /** Why it cannot be saved as it is. */
  problems: string[];
}

/** What a pasted text held: one command, or the models of a llama-swap configuration. */
export interface TextImport {
  config: boolean;
  found: CommandImport[];
  notes: string[];
}

export const uxApi = {
  /** Read a pasted llama-server command or llama-swap configuration into profiles. Saves nothing;
   *  rejects with what to paste instead. */
  profilesFromText: (text: string) => invoke<TextImport>("profiles_from_text", { text }),
  /** The exact command a profile would run; `argsText` is the raw-arguments box, split by Rust. */
  commandPreview: (profile: Profile, argsText: string | null) =>
    invoke<ArgsPreview>("profile_command_preview", { profile, argsText }),
  exportBundle: (format: BundleFormat, includeSettings: boolean, names: string[] | null) =>
    invoke<ExportOutcome>("bundle_export", { format, includeSettings, names }),
  previewImport: (text: string) => invoke<ImportPlan>("bundle_preview", { text }),
  importBundle: (text: string, options: { overwrite: boolean; settings: boolean }) =>
    invoke<ImportOutcome>("bundle_import", { text, options }),
  footprint: () => invoke<Footprint>("footprint"),
};

// ─── Engine presence, API keys per endpoint and model operations (engine_extras.rs) ───

/** The engine's desktop app or background service. */
export type AppPresence = "window_open" | "background" | "headless" | "running" | "not_running" | "unknown";
/** The engine's HTTP server: off, asking for a key, on with no model, or serving a model. */
export type ServerPresence = "off" | "locked" | "no_model" | "model_loaded";
export type PresenceTone = "ok" | "idle" | "warn" | "off";

export interface EnginePresence {
  kind: EngineKind;
  base_url: string | null;
  app: AppPresence;
  server: ServerPresence;
  loaded: { id: string; context_length: number | null }[];
  /** Models the server lists but has not loaded. */
  available: number;
  version: string | null;
  /** Short badge text: "Model loaded", "Server on, no model", "App open, server off". */
  label: string;
  /** One sentence naming the model, or saying none is loaded. */
  detail: string;
  tone: PresenceTone;
}

export interface PresenceView {
  engines: EnginePresence[];
  /** One line for the status bar. */
  summary: string;
}

/** An endpoint that has an API key stored (the key itself never reaches the UI). */
export interface EndpointKeyEntry {
  endpoint: string;
  backend: "keychain" | "file";
  /** Last four characters, e.g. "...a1b2". */
  hint: string;
}

export interface EngineLocalModel {
  id: string;
  name: string;
  size_bytes: number | null;
  loaded: boolean;
  loaded_as: string | null;
  quantization: string | null;
  context_length: number | null;
  file_name: string | null;
  embedding: boolean;
}

export interface ModelOpsSupport {
  kind: EngineKind;
  can_pull: boolean;
  can_load: boolean;
  pull_hint: string;
}

export interface RunTarget {
  path: string | null;
  file_name: string | null;
  /** An Ollama tag or LM Studio key. */
  name: string | null;
  /** Start on this port (after "Use port N"). */
  port?: number | null;
  /** Stop the server Anvil started that is in the way first (after "Replace"). */
  replace?: boolean;
}

export interface RunPlan {
  engine: EngineKind;
  model: string;
  /** Commands shown before anything runs (empty when the model is already loaded). For
   *  llama.cpp and MLX-LM, the exact line the start spawns. */
  steps: string[];
  reason: string;
  /** The port the server will listen on, when Anvil starts one. */
  port?: number | null;
  /** What the start guard decided (llama.cpp and MLX-LM). */
  decision?: StartDecision | null;
}

export interface ModelActionOutcome {
  engine: EngineKind;
  model: string;
  base_url: string | null;
  message: string;
  command: string;
  /** Nothing was started or loaded: the engine already served the model. */
  reused?: boolean;
  /** What else happened, in plain words. */
  note?: string | null;
  /** Anvil's run key, for its console and Stop. */
  key?: string | null;
}

/** "Use port N" and "Replace" after a refused load. */
export interface LoadOptions {
  port?: number | null;
  replace?: boolean;
  /** llama.cpp: a server of its own instead of the router (benchmarks, so other loaded models
   *  do not change the numbers). */
  ownServer?: boolean;
}

export const engineOpsApi = {
  presence: () => invoke<PresenceView>("engines_presence"),
  keys: () => invoke<EndpointKeyEntry[]>("endpoint_keys"),
  keySet: (endpoint: string, key: string) => invoke<EndpointKeyEntry>("endpoint_key_set", { endpoint, key }),
  keyClear: (endpoint: string) => invoke<void>("endpoint_key_clear", { endpoint }),
  support: () => invoke<ModelOpsSupport[]>("model_ops_support"),
  localModels: (kind: EngineKind) => invoke<EngineLocalModel[]>("engine_local_models", { kind }),
  pullCommand: (kind: EngineKind, model: string) => invoke<string>("model_pull_command", { kind, model }),
  pull: (kind: EngineKind, model: string) => invoke<number>("model_pull", { kind, model }),
  load: (kind: EngineKind, model: string, context: number | null, opts: LoadOptions = {}) => invoke<ModelActionOutcome>("model_load", { kind, model, context, port: opts.port ?? null, replace: opts.replace ?? null, ownServer: opts.ownServer ?? null }),
  unload: (kind: EngineKind, model: string) => invoke<ModelActionOutcome>("model_unload", { kind, model }),
  runPlan: (target: RunTarget) => invoke<RunPlan | null>("model_run_plan", { target }),
  run: (target: RunTarget) => invoke<ModelActionOutcome>("model_run", { target }),
};

// ---- MLX-LM models (Apple Silicon; anvil-core library::mlx, docs/MLX.md) ----

/** One MLX build of a hub model: a whole repo, downloaded as a folder. */
export interface MlxBuild {
  label: string;
  repo: string;
  bytes: number;
  bits: number;
  group_size: number;
  mode: string;
}

export interface MlxSuggestion {
  id: string;
  hub_id: string | null;
  name: string;
  repo: string;
  /** "4bit", "8bit", "MXFP4". */
  label: string;
  bits: number;
  bits_per_weight: number;
  bytes: number;
  thinking: string;
  summary: string;
}

export interface MlxSuggestionEntry {
  suggestion: MlxSuggestion;
  fit: FitLabel;
  downloaded: boolean;
  partial: boolean;
  path: string | null;
}

/** What downloading one MLX repo fetches (preview), or what was queued. */
export interface MlxDownloadPlan {
  repo: string;
  dest: string;
  files: number;
  bytes: number;
  skipped: number;
  quantization: string | null;
  fit: FitLabel | null;
  queued: string[];
}

export const mlxApi = {
  suggestions: () => invoke<MlxSuggestionEntry[]>("mlx_suggestions"),
  downloadPlan: (repo: string) => invoke<MlxDownloadPlan>("mlx_download_plan", { repo }),
  download: (repo: string) => invoke<MlxDownloadPlan>("mlx_download", { repo }),
};

// ---- Chat page: saved chats, folders, memories, images (anvil-core chats, docs/CHAT.md) ----

/** Settings a chat or folder can set; null inherits (chat from folder, folder from defaults). */
export interface ChatSettings {
  engine_url?: string | null;
  model?: string | null;
  system_prompt?: string | null;
  temperature?: number | null;
  thinking?: Thinking | null;
  max_tokens?: number | null;
  /** Recent messages to send; null sends everything that fits. */
  history?: number | null;
  /** Add enabled memories to the system prompt (null is on). */
  use_memories?: boolean | null;
  /** MCP tools this chat may call (src/components/tools). */
  tools?: ChatTools | null;
  /** Avatars for this chat only; a side left at "default" uses the app's avatars. */
  avatars?: ChatAvatars | null;
  /** Nucleus sampling, 0 to 1 (null: the engine's). */
  top_p?: number | null;
  /** The context a setup is meant for (a hint; the engine decides what is loaded). */
  context_hint?: number | null;
  /** Reading pace in tokens per second; 0 is off (display only, src/lib/chatPace.ts). */
  pace?: number | null;
  /** Ask for suggested replies after each reply. */
  suggestions?: boolean | null;
  /** Clicking a suggestion sends it instead of putting it in the message box. */
  suggest_send?: boolean | null;
  /** How many suggested replies, how long, what style (null: inherit). */
  suggest_options?: SuggestOptions | null;
  /** Streamed, or the whole reply after a delay (null: inherit, finally streamed). */
  delivery?: Delivery | null;
  /** The preset this chat was set up from (display only). */
  preset?: string | null;
  /** A folder on this PC the chat asks about (src/lib/sourceFolder.ts); never exported. */
  source_folder?: string | null;
}

/** How a reply reaches the screen (anvil-core chats::Delivery, src/lib/chatDelivery.ts). */
export interface Delivery {
  /** "stream": as it is written (at the reading pace, if set); "whole": after a delay. */
  mode: "stream" | "whole";
  /** "fixed": wait `seconds`; "typing": as long as typing it at `chars_per_second` takes. */
  delay: "fixed" | "typing";
  seconds: number;
  chars_per_second: number;
  min_seconds: number;
  max_seconds: number;
  /** One bubble per paragraph, each after its own delay. */
  split: boolean;
}

/** What suggested replies to ask for (anvil-core chats::SuggestOptions). */
export interface SuggestOptions {
  /** 2 to 8. */
  count: number;
  length: "short" | "sentence" | "mixed";
  style: "varied" | "questions" | "actions" | "in_character";
  /** The user's own words on how to write them; "" for none. */
  instruction: string;
}

/** How one side of a conversation is drawn (anvil-core `chats::Avatar`). */
export interface ChatAvatar {
  kind: "default" | "initials" | "emoji" | "image";
  /** Up to two initials, or one emoji. */
  text: string;
  /** "#rrggbb", or "" for the theme's colour. */
  color: string;
  /** For "image": a small data:image URL made from the picked file (never a path or link). */
  image: string;
}

export interface ChatAvatars {
  user: ChatAvatar;
  assistant: ChatAvatar;
}

export interface ChatAttachment {
  kind: "image" | "text";
  name: string;
  mime: string;
  /** A data: URL for images, the file's text for text files. */
  data: string;
  /** Text Anvil picked from the chat's folder for this message, not a file the user chose. */
  from_folder?: boolean;
}

export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning: string;
  attachments: ChatAttachment[];
  model: string | null;
  stats: ChatStats | null;
  error: string | null;
  created_at: string;
  /** Tool loop events of this reply (ToolCalls shows them). */
  tool_calls?: LoopEvent[];
  /** The tool loop's own turns (calls, results, answer), sent again on later tool runs. */
  tool_turns?: unknown[];
  /** Replies the model suggested the user could send next. */
  suggestions?: string[];
  /** The reading pace this reply was shown at (tokens per second). */
  pace?: number | null;
  /** Other answers to the same message, kept when it was asked again (src/lib/answers.ts). */
  versions?: AnswerVersion[];
}

export type AnswerVersion = Omit<StoredMessage, "id" | "role" | "attachments" | "versions">;

export interface SavedChat {
  id: string;
  title: string;
  folder_id: string | null;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  settings: ChatSettings;
  messages: StoredMessage[];
}

export interface ChatSummary {
  id: string;
  title: string;
  folder_id: string | null;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  messages: number;
  model: string | null;
  snippet: string | null;
}

export interface ChatFolder {
  id: string;
  name: string;
  settings: ChatSettings;
  created_at: string;
}

export interface ChatMemory {
  id: string;
  text: string;
  folder_id: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface ChatLibrary {
  folders: ChatFolder[];
  memories: ChatMemory[];
  /** App-wide avatars; absent until the user sets one. */
  avatars?: ChatAvatars;
}

export interface ChatExportOutcome {
  path: string;
  text: string;
  chats: number;
}

export interface ChatImportOutcome {
  chats: number;
  folders: number;
  memories: number;
  renamed: number;
}

/** The file a running model needs before it reads pictures (anvil-core `library::vision`). */
export interface VisionFile {
  /** The model it belongs to, as a path. */
  model: string;
  /** What to download; null when it is beside the model already and only a reload is missing. */
  download: { repo: string; path: string; bytes: number } | null;
}

export interface ModelCaps {
  /** true: takes images; false: the engine says it does not; null: unknown. */
  vision: boolean | null;
  context_length: number | null;
  source: "engine" | "name" | "unknown";
}

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface RichMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

export interface ChatStreamRequest {
  base_url: string;
  model: string;
  messages: RichMessage[];
  thinking: Thinking;
  max_tokens: number | null;
  temperature: number | null;
  top_p?: number | null;
}

/** What a chat preset sets (anvil-core chat_presets::PresetSettings); null leaves the chat's value. */
export interface ChatPresetSettings {
  system_prompt?: string | null;
  temperature?: number | null;
  top_p?: number | null;
  thinking?: Thinking | null;
  max_tokens?: number | null;
  context_hint?: number | null;
  pace?: number | null;
  suggestions?: boolean | null;
  suggest_options?: SuggestOptions | null;
  delivery?: Delivery | null;
  /** Tools on or off (which servers stay as the chat has them). */
  tools?: boolean | null;
}

export interface ChatPreset {
  id: string;
  name: string;
  description: string;
  settings: ChatPresetSettings;
  builtin: boolean;
  created_at: string;
  updated_at: string;
}

/** App-wide Chat defaults, used where a chat and its folder set nothing. */
export interface ChatDefaults {
  pace: number | null;
  suggestions: boolean;
  suggest_send: boolean;
  new_chat_preset: string | null;
  suggest_options?: SuggestOptions | null;
  delivery?: Delivery | null;
}

export interface ChatPresetView {
  presets: ChatPreset[];
  hidden: ChatPreset[];
  defaults: ChatDefaults;
}

export interface ChatSuggestRequest {
  base_url: string;
  model: string;
  messages: RichMessage[];
  options?: SuggestOptions | null;
  /** Suggestions already shown ("More"): the new ones differ. */
  exclude?: string[];
}

export type ChatExportFormat = "markdown" | "json" | "memories";

/** What a folder on this PC holds (anvil-core source_folder::Summary). */
export interface SourceSummary {
  path: string;
  name: string;
  files: number;
  /** PDF and Office files whose text the window still has to read. */
  pending: string[];
  unreadable: number;
  /** Files left out because they usually hold keys or passwords. */
  private: number;
  limited: boolean;
}

/** The parts of a folder that fit a question (anvil-core source_folder::Found). */
export interface SourceFound {
  text: string;
  sources: { path: string; places: string[] }[];
  files: number;
  matched: boolean;
}

/** Read-only: nothing here writes to the folder. */
export const sourceApi = {
  /** The system's folder window; null when it is closed without a choice. */
  pick: (title: string) => invoke<string | null>("source_pick", { title }),
  open: (path: string) => invoke<SourceSummary>("source_open", { path }),
  document: (path: string, file: string) => invoke<ArrayBuffer>("source_document", { path, file }),
  documentText: (path: string, file: string, text: string | null) => invoke<void>("source_document_text", { path, file, text }),
  search: (path: string, question: string, before: string, chars: number, overview: boolean) => invoke<SourceFound>("source_search", { path, question, before, chars, overview }),
};

export const chatApi = {
  list: (query: string | null) => invoke<ChatSummary[]>("chats_list", { query }),
  get: (id: string) => invoke<SavedChat>("chat_get", { id }),
  save: (chat: SavedChat) => invoke<SavedChat>("chat_save", { chat }),
  remove: (id: string) => invoke<boolean>("chat_delete", { id }),
  library: () => invoke<ChatLibrary>("chat_library"),
  folderSave: (folder: ChatFolder) => invoke<ChatLibrary>("chat_folder_save", { folder }),
  folderDelete: (id: string) => invoke<ChatLibrary>("chat_folder_delete", { id }),
  memorySave: (memory: ChatMemory) => invoke<ChatLibrary>("chat_memory_save", { memory }),
  memoryDelete: (id: string) => invoke<ChatLibrary>("chat_memory_delete", { id }),
  /** Store the app-wide avatars in chats/_library.json. */
  avatarsSave: (avatars: ChatAvatars) => invoke<ChatLibrary>("chat_avatars_save", { avatars }),
  /** Ask the model for a short chat title (thinking off); rejects when it gives nothing usable. */
  suggestTitle: (baseUrl: string, model: string, firstUser: string, firstReply: string) => invoke<string>("chat_title", { baseUrl, model, firstUser, firstReply }),
  /** Writes to `<home>/exports/`; ids null exports every chat. */
  exportChats: (ids: string[] | null, format: ChatExportFormat) => invoke<ChatExportOutcome>("chats_export", { ids, format }),
  importChats: (text: string) => invoke<ChatImportOutcome>("chats_import", { text }),
  modelCaps: (baseUrl: string, engine: EngineKind, model: string) => invoke<ModelCaps>("chat_model_caps", { baseUrl, engine, model }),
  /** For a model Anvil started; null when there is no such file, or none Anvil knows. */
  visionFile: (baseUrl: string, model: string) => invoke<VisionFile | null>("chat_vision_file", { baseUrl, model }),
  /** Stop the run that serves the model and start it again from the same profile. */
  modelReload: (baseUrl: string, model: string) => invoke<StartedEngine>("chat_model_reload", { baseUrl, model }),
  stream: (req: ChatStreamRequest) => invoke<number>("chat_stream", { req }),
  /** Presets offered (built-ins not hidden, then the user's), hidden built-ins and app defaults. */
  presets: () => invoke<ChatPresetView>("chat_presets"),
  presetSave: (preset: ChatPreset) => invoke<ChatPresetView>("chat_preset_save", { preset }),
  /** Deletes one of the user's presets, or hides a built-in. */
  presetDelete: (id: string) => invoke<ChatPresetView>("chat_preset_delete", { id }),
  presetsRestore: () => invoke<ChatPresetView>("chat_presets_restore"),
  defaultsSave: (defaults: ChatDefaults) => invoke<ChatPresetView>("chat_defaults_save", { defaults }),
  /** Ask for suggested replies as a cancelable job (`api.jobCancel`); `job://done` kind "suggest". */
  suggest: (req: ChatSuggestRequest) => invoke<number>("chat_suggest", { req }),
  /** Open a link from a reply in the system browser (http, https and mailto only). */
  openLink: async (url: string) => {
    if (!/^(https?:|mailto:)/i.test(url)) return;
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  },
  /** Show an exported file in the system file manager. */
  revealFile: async (path: string) => {
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path);
  },
};

// Built-in default profiles (anvil-core defaults.rs): read-only templates on the Profiles page,
// hidden and restored, applied with a model, and what any profile changes.

export interface Settings {
  /** Built-in default profiles hidden from the Profiles page. */
  hidden_defaults?: string[];
}

export interface DefaultFamily {
  id: string;
  title: string;
  summary: string;
  goal: OptimizeGoal;
  agents: number | null;
  not_for: { engine: EngineKind; reason: string }[];
}

export interface DefaultProfile {
  id: string;
  family: string;
  title: string;
  engine: EngineKind;
  tradeoff: string;
  why: string[];
  evidence: Evidence;
  /** `model` is the placeholder `<model>` until one is picked. */
  profile: Profile;
}

export interface DefaultStatus {
  id: string;
  hidden: boolean;
  copy: string | null;
  changed: boolean;
}

export interface DefaultsView {
  families: DefaultFamily[];
  defaults: DefaultProfile[];
  status: DefaultStatus[];
}

export interface RestoreOutcome {
  unhidden: string[];
  reset: string[];
}

export interface ProfileEffect {
  command: CommandPreview;
  request: Record<string, unknown>;
  fit: FitEstimate | null;
  model_file: string | null;
  tradeoff: string;
}

export const MODEL_PLACEHOLDER = "<model>";

export const defaultsApi = {
  list: () => invoke<DefaultsView>("defaults_list"),
  hide: (id: string, hidden: boolean) => invoke<void>("default_hide", { id, hidden }),
  restore: () => invoke<RestoreOutcome>("defaults_restore"),
  apply: (id: string, model: string, name: string | null) => invoke<Profile>("default_apply", { id, model, name }),
  /** What a profile changes; `modelPath` is the GGUF file for the VRAM estimate. */
  effect: (profile: Profile, modelPath: string | null) => invoke<ProfileEffect>("profile_effect", { profile, modelPath }),
};

// Tools: MCP servers (catalog, <Anvil home>/tools.json), client configs, skills and the
// tool-calling loop (crates/anvil-core/src/tools, src-tauri/src/tools_run.rs, docs/TOOLS.md).

export type ToolRuntime = "npx" | "uvx" | "docker" | "deno" | "binary";
export type ToolNetwork = "local" | "internet" | "cloud";
export type ToolRisk = "read" | "write" | "execute" | "browse";

export interface ToolGroup {
  id: string;
  name: string;
  description: string;
}

export interface ToolEnvSpec {
  name: string;
  description: string;
  default: string | null;
  secret: boolean;
  required: boolean;
}

export interface ToolServerEntry {
  id: string;
  name: string;
  group: string;
  summary: string;
  publisher: string;
  license: string;
  homepage: string;
  sources: string[];
  runtime: ToolRuntime;
  command: string;
  args: string[];
  env: ToolEnvSpec[];
  needs_api_key: boolean;
  network: ToolNetwork;
  privacy: string;
  risk: ToolRisk;
  self_hostable: boolean;
  status: "maintained" | "archived";
  notes: string[];
  install?: string[] | null;
}

export interface ToolsCatalog {
  schema: string;
  checked: string;
  groups: ToolGroup[];
  servers: ToolServerEntry[];
}

export interface CustomToolServer {
  name: string;
  command: string;
  args: string[];
  risk: ToolRisk;
  network: ToolNetwork;
}

export interface ToolServerSetting {
  id: string;
  enabled: boolean;
  env: Record<string, string>;
  dirs: string[];
  file: string | null;
  extra_args: string[];
  auto_approve: string[];
  custom: CustomToolServer | null;
}

export interface ToolsConfig {
  schema: string;
  servers: ToolServerSetting[];
}

export type ToolRestriction = "clear_exceptions" | "pause_network";
export interface ToolDraft {
  id: string;
  line: string | null;
  env: string[];
  network: ToolNetwork;
  problems: string[];
  warnings: string[];
}

export interface ToolsView {
  revision: string;
  /** Effective destinations after accounting for configured database and daemon addresses. */
  network: Record<string, ToolNetwork>;
  catalog: ToolsCatalog;
  config: ToolsConfig;
  home: string;
  problems: Record<string, string[]>;
  /** Risks that do not block a server, such as an allowed folder that holds keys. */
  warnings?: Record<string, string[]>;
}

export interface ToolPrereq {
  program: string;
  label: string;
  found: boolean;
  path: string | null;
  version: string | null;
  install_url: string;
}

export interface ToolInstallPlan {
  id: string;
  command: string[] | null;
  line: string | null;
  missing: string[];
  note: string;
}

export interface ToolInstallOutcome {
  ok: boolean;
  line: string;
  output: string[];
}

export interface ToolLaunchPreview {
  revision: string;
  network: ToolNetwork;
  exceptions: string[];
  id: string;
  line: string;
  env: string[];
}

export interface McpToolHints {
  read_only: boolean | null;
  destructive: boolean | null;
  idempotent: boolean | null;
  open_world: boolean | null;
}

export interface McpTool {
  name: string;
  title: string | null;
  description: string | null;
  input_schema: unknown;
  hints: McpToolHints;
}

export interface McpServerSummary {
  protocol: string;
  name: string | null;
  version: string | null;
  instructions: string | null;
}

export type ToolApproval = "ask" | "named_exception" | "local_read";
export interface McpTestReport {
  approval: ToolApproval[];
  id: string;
  command: string;
  ok: boolean;
  server: McpServerSummary | null;
  tools: McpTool[];
  error: string | null;
  stderr: string[];
  seconds: number;
}

export type McpClientId = "lm-studio" | "claude-code" | "opencode" | "continue" | "cline" | "zed";

export interface McpClientInfo {
  id: McpClientId;
  name: string;
  docs: string[];
}

export interface McpClientConfig {
  client: McpClientId;
  title: string;
  files: GeneratedFile[];
  commands: string[];
  notes: string[];
  servers: string[];
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  /** Server ids; "a|b" means either one. */
  tools: string[];
  prompt: string;
}

export interface SkillsView {
  skills: Skill[];
  broken: string[];
  dir: string;
}

export interface ToolSupport {
  supported: boolean | null;
  note: string;
}

export interface ToolCallView {
  id: string;
  step: number;
  server: string;
  tool: string;
  arguments: unknown;
  risk: ToolRisk;
  network: ToolNetwork;
  needs_approval: boolean;
}

export type LoopEvent =
  | { type: "assistant"; step: number; content: string; reasoning: string }
  | { type: "call"; call: ToolCallView }
  | { type: "decision"; id: string; approved: boolean; automatic: boolean }
  | { type: "result"; id: string; ok: boolean; text: string; seconds: number }
  | { type: "finished"; steps: number; reason: "answered" | "max_steps" | "cancelled" };

export interface ToolsEvent {
  job: number;
  event: LoopEvent | null;
  status: string | null;
}

export interface LoopOutcome {
  messages: unknown[];
  answer: string;
  steps: number;
  reason: "answered" | "max_steps" | "cancelled";
  /** What this run added: tool-call turns, results and the answer (OpenAI messages). */
  turns?: unknown[];
  /** Estimated tokens of the tool descriptions sent with every step. */
  tool_tokens?: number;
  /** Tool descriptions (and offered skills) as they would have been sent in full. */
  full_tool_tokens?: number;
}

export interface ToolsDone {
  job: number;
  ok: boolean;
  message: string;
  outcome: LoopOutcome | null;
}

export interface AgentRequest {
  base_url: string;
  model: string;
  /** Also require approval for models served remotely through a local engine. */
  remote_model?: boolean;
  confirm_all?: boolean;
  tools_revision?: string;
  /** OpenAI chat messages, ending with the user's turn. */
  messages: unknown[];
  /** Enabled server ids from tools.json. */
  servers: string[];
  thinking: Thinking;
  max_tokens: number | null;
  temperature: number | null;
  max_steps: number | null;
  /** The model's context in tokens: tool results and history are trimmed to fit it. */
  context_tokens?: number | null;
  /** The chat's id: its MCP servers keep running between messages. */
  chat_id?: string | null;
  /** With many tools, send only the ones a step needs (absent: on). */
  loadout?: boolean | null;
  /** Skills the model may load by name during the run. */
  skills?: SkillOffer[];
}

/** A skill offered to a tool run, sent to the model only when it asks for it. */
export interface SkillOffer {
  id: string;
  name: string;
  description: string;
  prompt: string;
}

/** A chat's tool choice (ChatSettings.tools). */
export interface ChatTools {
  enabled: boolean;
  servers: string[];
  skill: string | null;
  max_steps?: number | null;
  /** With many tools, send only the ones a step needs (absent: on). */
  loadout?: boolean | null;
  /** Offer the other skills this chat's servers can run, loaded only when asked for (absent: on). */
  skills_on_demand?: boolean | null;
}

export const toolsApi = {
  view: () => invoke<ToolsView>("tools_view"),
  settingReview: (setting: ToolServerSetting) => invoke<ToolDraft>("tools_setting_review", { setting }),
  settingSave: (setting: ToolServerSetting, revision: string) => invoke<ToolsView>("tools_setting_save", { setting, revision }),
  settingRemove: (id: string, revision: string) => invoke<ToolsView>("tools_setting_remove", { id, revision }),
  restrict: (action: ToolRestriction, revision: string) => invoke<ToolsView>("tools_restrict", { action, revision }),
  prereqs: () => invoke<ToolPrereq[]>("tools_prereqs"),
  installPlan: (id: string) => invoke<ToolInstallPlan>("tools_install_plan", { id }),
  /** Runs the command from installPlan; only after the user saw it and confirmed. */
  install: (id: string) => invoke<ToolInstallOutcome>("tools_install", { id, confirmed: true }),
  launchPreview: (id: string) => invoke<ToolLaunchPreview>("tools_launch_preview", { id }),
  test: (id: string, revision: string) => invoke<McpTestReport>("tools_test", { id, revision }),
  clients: () => invoke<McpClientInfo[]>("tools_clients"),
  clientRender: (client: McpClientId, includeSecrets: boolean) => invoke<McpClientConfig>("tools_client_render", { client, includeSecrets }),
  clientReview: (client: McpClientId, includeSecrets: boolean, path: string, file: number) =>
    invoke<[ConfigReview, GeneratedFile]>("tools_client_review", { client, includeSecrets, path, file }),
  clientWrite: (client: McpClientId, includeSecrets: boolean, path: string, file: number, revision: string) =>
    invoke<WriteOutcome>("tools_client_write", { client, includeSecrets, path, file, revision }),
  skills: () => invoke<SkillsView>("skills_list"),
  skillSave: (skill: Skill) => invoke<Skill>("skill_save", { skill }),
  skillDelete: (id: string) => invoke<void>("skill_delete", { id }),
  modelSupport: (baseUrl: string, engine: EngineKind, model: string) => invoke<ToolSupport>("tools_model_support", { baseUrl, engine, model }),
  agentRun: (req: AgentRequest) => invoke<number>("agent_run", { req }),
  agentApprove: (job: number, callId: string, allow: boolean) => invoke<boolean>("agent_approve", { job, callId, allow }),
  agentCancel: (job: number) => invoke<boolean>("agent_cancel", { job }),
  onEvent: (cb: (e: ToolsEvent) => void): Promise<UnlistenFn> => listen<ToolsEvent>("tools://event", (e) => cb(e.payload)),
  onDone: (cb: (e: ToolsDone) => void): Promise<UnlistenFn> => listen<ToolsDone>("tools://done", (e) => cb(e.payload)),
};

// ---- macOS GPU memory limit, dismissed tips, and model load previews (src-tauri/src/appux.rs) ----

/** Where `GpuLimit.current_mb` came from. */
export type GpuLimitSource = "metal" | "sysctl" | "estimate";

/** The GPU memory limit of this Mac (anvil-core gpu_limit.rs). Anvil only shows the command. */
export interface GpuLimit {
  ram_mb: number;
  current_mb: number;
  source: GpuLimitSource;
  /** iogpu.wired_limit_mb as read: 0 is the macOS default, null when the key does not exist. */
  sysctl_mb: number | null;
  estimated_default_mb: number;
  /** The highest limit Anvil suggests, or null when raising it is not advised. */
  suggested_mb: number | null;
  reserve_mb: number | null;
  raise_command: string | null;
  reset_command: string;
  check_command: string;
}

/** A tip or advice banner the user dismissed. */
export interface DismissedTip {
  id: string;
  title: string;
}

export interface Settings {
  dismissed_tips?: DismissedTip[];
}

export const appuxApi = {
  /** null on Windows and Linux. */
  gpuLimit: () => invoke<GpuLimit | null>("gpu_memory_limit"),
  tipsDismissed: () => invoke<DismissedTip[]>("tips_dismissed"),
  tipDismiss: (id: string, title: string) => invoke<DismissedTip[]>("tip_dismiss", { id, title }),
  /** Restore one tip, or every dismissed tip with null. */
  tipsRestore: (id: string | null) => invoke<DismissedTip[]>("tips_restore", { id }),
  /** The commands model_load would run (LM Studio, Ollama, llama.cpp), shown before it runs. */
  /** `opts`: the port or Replace chosen after a refusal (llama.cpp and MLX-LM). */
  loadPreview: (kind: EngineKind, model: string, context: number | null, opts: LoadOptions = {}) => invoke<string[]>("model_load_preview", { kind, model, context, port: opts.port ?? null, replace: opts.replace ?? null, ownServer: opts.ownServer ?? null }),
};

// ─── llama.cpp router (0.6): anvil-core engines::router, src-tauri router_run.rs ───

export type RouterModelState = "unloaded" | "loading" | "loaded" | "sleeping" | "downloading" | "incomplete" | "failed" | "unknown";

export interface RouterModelView {
  /** The model name tools send (a profile's name, made safe). */
  id: string;
  state: RouterModelState;
  /** The Anvil profile or quick launch it comes from; null for models llama.cpp found itself. */
  profile: string | null;
  context_length: number | null;
  exit_code: number | null;
}

export interface RouterSkipped {
  name: string;
  reason: string;
}

export interface RouterStatus {
  /** The installed llama.cpp has router mode. */
  supported: boolean;
  /** Settings: llama.cpp starts go through the router. */
  enabled: boolean;
  running: boolean;
  base_url: string | null;
  /** Run key of the router, for its console. */
  key: string;
  models: RouterModelView[];
  /** Saved llama.cpp profiles that start on a server of their own, and why. */
  skipped: RouterSkipped[];
  preset_path: string;
  installed: boolean;
}

export interface Profile {
  /** llama.cpp: start on a server of its own instead of in the router. */
  own_server?: boolean;
  /** Lets `env` set PATH, LD_LIBRARY_PATH and other variables that change which code the
   *  engine loads. Only the user turns it on; an import clears it. */
  allow_loader_env?: boolean;
}

export interface Settings {
  /** llama.cpp profiles and quick launches load into one router (default on). */
  llamacpp_router?: boolean;
  /** Engines started from now on stay when Anvil closes (default off). */
  keep_engines_running?: boolean;
  /** The router's own options (anvil-core router::RouterSettings). */
  llamacpp_router_options?: RouterSettings;
  /** Which llama.cpp builds Install and Update offer (default stable). */
  llamacpp_channel?: "stable" | "nightly";
}

/** Router-wide options. Empty fields keep llama.cpp's and Anvil's defaults. */
export interface RouterSettings {
  /** Port instead of 9931. */
  port?: number | null;
  /** Fail when the port is taken instead of moving to the next free one. */
  strict_port?: boolean;
  /** --models-max: models loaded at once (llama.cpp default 4). */
  models_max?: number | null;
  /** --host; 127.0.0.1 when unset. Serving the network needs api_key. */
  host?: string | null;
  /** Require an API key (Anvil makes one and keeps it in its key store). */
  api_key?: boolean;
  /** sleep-idle-seconds for every model. */
  sleep_idle_seconds?: number | null;
  /** cache-ram (MiB) for every model. */
  cache_ram_mib?: number | null;
  /** More router flags. */
  extra_args?: string[];
}

// Browser preview mode: when the UI runs in a plain browser (no Tauri), every command
// answers with the sample data in src/test/fixtures.ts and jobs are simulated, so the
// interface can be seen and screenshotted without the Rust side. main.tsx loads this
// module only when window.__TAURI_INTERNALS__ is missing, so the desktop app never runs it.
import { mockIPC } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import * as f from "../test/fixtures";
import specializedData from "../../data/specialized.json";
import { budgetOf, fitLabel, hubMemoryBytes } from "../components/library/downloadCheck";
import { version as appVersion } from "../../package.json";
import { previewClient, previewConfig, previewEnvironment, previewIntegrationTarget } from "./previewIntegrations";
import { ENGINE_NAMES, type IntegrationEndpoint, type ToolId } from "./api";
import { previewDraft, previewSetup } from "./previewTools";
import { previewCommand } from "./previewCommand";
import { previewCases, previewRecipe, previewReport } from "./previewResponses";
import { previewHub } from "./previewHub";
import studySamples from "../test/check-study-fixture.json";
import { previewWorkload } from "./previewWorkload";
import { compareGuard } from "../components/bench/logic";
import { autoValue, totalContext, type HubFilter, type SimWorkload, type SpecializedFilter } from "./api";
import { previewCheck, type PreviewCheck } from "./previewCheck";
import type { CardLink, FitEstimate, HardwareInfo, CatalogEntry, DownloadItem, EngineHealthInfo, Profile, Settings, StartedEngine } from "./api";
import type { ResponseRequest, OptimizeRequest, PromptLibrary, Recommendation, SavedPrompt } from "./api";
import type { ChatFolder, ChatLibrary, ChatMemory, SavedChat } from "./api";
import type { ChatDefaults, ChatPreset, ChatPresetView } from "./api";
import type { AgentRequest, BenchResult, Comparison, RepeatTarget } from "./api";

declare global {
  interface Window {
    __ANVIL_PREVIEW__?: boolean;
  }
}

// Fuller catalog copy than the test fixtures, so the preview reads like the real app.
const CATALOG_COPY: Record<string, Partial<CatalogEntry["info"]>> = {
  llamacpp: { tagline: "The reference GGUF engine; Anvil installs the right build for your GPU.", color: "#0f766e", license: "MIT", also_called: ["llama-server", "ggml"] },
  lmstudio: { tagline: "A desktop app with a model browser and a local server.", color: "#4f46e5", license: "Proprietary (free)", also_called: ["LM Studio server", "llmster", "lms"] },
  strata: { tagline: "Fast single-request decode on NVIDIA.", color: "#b45309", license: "Apache-2.0", also_called: ["strata serve"] },
  ollama: { tagline: "One command to pull and run a model.", color: "#334155", license: "MIT", also_called: ["model runner"] },
};

// Like-for-like runs on the sample machine, so the preview shows the timing marks
// (src/lib/timing.ts): another engine on the same model, suite and thinking state, an older and
// slower run of the same engine, and an invalid run that stays struck in place.
function raceRun(id: string, created: string, engine: "llamacpp" | "lmstudio" | "ollama", version: string | null, decode: number, prefill: number, validity: "valid" | "invalid" = "valid") {
  const base = f.results[0];
  const chat = base.scenarios[0];
  return {
    ...base, id, created_at: created, engine, engine_version: version, validity,
    thinking_observed: { state: "off", requests: 3, thinking_requests: 0, reasoning_chars: 0, reasoning_tokens: 0, signals: {} },
    engine_state: { source: "preview", context: 32768, parallel: 4, quant: "Q4_K_M" },
    validity_notes: validity === "invalid" ? ["chat: 3 of 3 requests failed (server returned 500)"] : [],
    scenarios: [{ ...chat, decode_tps: { ...chat.decode_tps, median: decode }, prefill_tps: { ...chat.prefill_tps, median: prefill } }],
  };
}
const PREVIEW_RACE = [
  raceRun("20261129-180000-qwen3.6-35b-a3b", "2026-11-29T18:00:00Z", "llamacpp", "b11541", 231.7, 1480),
  raceRun("20261126-210000-qwen3.6-35b-a3b", "2026-11-26T21:00:00Z", "lmstudio", null, 198.2, 860),
  raceRun("20261126-213000-qwen3.6-35b-a3b", "2026-11-26T21:30:00Z", "ollama", "0.12.3", 174.9, 610, "invalid"),
];
const repeated: BenchResult[] = [];
const PREVIEW_RESULTS = (): BenchResult[] => [...repeated, PREVIEW_RACE[0], ...f.results, PREVIEW_RACE[1], PREVIEW_RACE[2], f.unverifiedResult, f.qualityResult, f.toolCheckResult, f.codeCheckResult, f.hostedCodeCheckResult, f.agentResult, f.sweepResult];

const health: EngineHealthInfo[] = [
  { kind: "lmstudio", name: "LM Studio", base_url: "http://127.0.0.1:1235", running: true, version: "0.3.31", response_time_ms: 12, model_loaded: "qwen3.6-35b-a3b", context_length: 131072 },
  { kind: "llamacpp", name: "llama.cpp", base_url: "http://127.0.0.1:8080", running: true, version: "b11541", response_time_ms: 4, model_loaded: "local-coder", context_length: 65536 },
  { kind: "ollama", name: "Ollama", base_url: "http://127.0.0.1:11434", running: false, version: null, response_time_ms: null, model_loaded: null, context_length: null },
];

let nextJob = 100;
let profiles: Profile[] = [...f.profiles];
let settings: Settings = { ...f.settings };
let cardLinks: CardLink[] = [];
const started: StartedEngine[] = [];
let launchSerial = 1;
/** The port each engine starts on when nothing names one (anvil-core `start_guard::default_start_port`). */
const PREVIEW_PORT: Partial<Record<StartedEngine["engine"], number>> = { llamacpp: 9931, lmstudio: 1234, ollama: 11434, koboldcpp: 5001, mlxlm: 8090, strata: 8080, llamafile: 8080, llamaswap: 8080 };
function previewPort(url: string): string {
  return /:(\d+)/.exec(url)?.[1] ?? url;
}

function later(ms: number, fn: () => void) {
  window.setTimeout(fn, ms);
}

function simulateBench(job: number, repeat?: BenchResult) {
  const steps: unknown[] = [
    { type: "warmup" },
    { type: "scenario", index: 0, total: 2, id: "chat" },
    ...[1, 2, 3].map((n) => ({ type: "request", scenario: "chat", done: n, total: 3, metrics: { ttft_s: 0.08, e2e_s: 1.3, prompt_tokens: 64, output_tokens: 256, prefill_tps: 900, decode_tps: 210 + n, engine_prefill_tps: null, engine_decode_tps: null, token_source: "usage" }, error: null })),
    { type: "scenario", index: 1, total: 2, id: "parallel-2" },
    { type: "finished" },
  ];
  steps.forEach((data, i) => later(500 * (i + 1), () => void emit("job://progress", { job, kind: "bench", data })));
  later(500 * (steps.length + 1), () => {
    if (repeat) repeated.unshift(repeat);
    void emit("job://done", { job, kind: "bench", ok: true, message: "Benchmark saved", value: repeat?.id ?? null });
  });
}

let queue: DownloadItem[] = typeof window !== "undefined" && window.location.hash.includes("fresh") ? [] : [...f.downloadItems];

function setState(id: string, state: DownloadItem["state"]) {
  queue = queue.map((i) => (i.id === id ? { ...i, state } : i));
  void emit("downloads://update", queue);
}

function simulateQueue(id: string) {
  const tick = () => {
    const item = queue.find((i) => i.id === id);
    if (!item || item.state !== "running") return;
    const downloaded = Math.min(item.total, item.downloaded + item.total / 40);
    const done = downloaded >= item.total;
    queue = queue.map((i) => (i.id === id ? { ...i, downloaded, speed_bps: 85_000_000, eta_s: done ? null : ((item.total - downloaded) / 85_000_000), state: done ? "done" : "running" } : i));
    void emit("downloads://update", queue);
    if (!done) later(400, tick);
  };
  later(300, tick);
}

// The real suites (anvil-core bench/suite.rs), so the preview shows their token sizes and runs.
const sc = (id: string, description: string, prompt_tokens: number, max_tokens: number, concurrency: number, repeats: number) => ({ id, description, prompt_tokens, max_tokens, concurrency, repeats });
const long = (max: number, repeats: number) => ({ ...sc("long-output", `Short prompt, up to ${max} tokens out (exactly ${max} where the engine can ignore the end of text)`, 64, max, 1, repeats), fixed_output: true });
const PREVIEW_SUITES = [
  { id: "quick", name: "Quick", description: "About a minute on a mid-range GPU: short chat and a 4K prompt, 5 runs each. Parallel requests are in Standard and the parallel sweep.", scenarios: [
    sc("chat", "Short prompt, up to 256 tokens out", 64, 256, 1, 5), sc("prefill-4k", "4K-token prompt, up to 128 tokens out", 4096, 128, 1, 5)] },
  { id: "standard", name: "Standard", description: "Several minutes: decode, long output, 4K and 16K prefill, 4 parallel requests.", scenarios: [
    sc("chat", "Short prompt, up to 256 tokens out", 64, 256, 1, 5), long(1024, 5), sc("prefill-4k", "4K-token prompt, up to 128 tokens out", 4096, 128, 1, 5),
    sc("prefill-16k", "16K-token prompt, up to 128 tokens out", 16384, 128, 1, 3), sc("parallel-4", "Four short requests at once, up to 256 tokens each", 64, 256, 4, 5)] },
  { id: "deep", name: "Deep", description: "Ten minutes or more: adds 32K prefill and 8 parallel requests. Needs about 36K of context per request.", scenarios: [
    sc("chat", "Short prompt, up to 256 tokens out", 64, 256, 1, 8), long(2048, 5), sc("prefill-4k", "4K-token prompt, up to 128 tokens out", 4096, 128, 1, 5),
    sc("prefill-16k", "16K-token prompt, up to 128 tokens out", 16384, 128, 1, 3), sc("prefill-32k", "32K-token prompt, up to 128 tokens out", 32768, 128, 1, 3),
    sc("parallel-4", "Four short requests at once, up to 256 tokens each", 64, 256, 4, 5), sc("parallel-8", "Eight short requests at once, up to 256 tokens each", 64, 256, 8, 5)] },
];

function handle(cmd: string, args: Record<string, unknown> | undefined): unknown {
  switch (cmd) {
    case "app_info": return { version: appVersion, home: "C:/Users/you/Anvil", os: "windows" };
    case "feed_read":
    case "feed_refresh": return previewMac ? { ...f.feed, platform: "macos-arm64" } : f.feed;
    // A second disk, so the preview can show which disk a model is on and move it there.
    case "hardware": return { ...f.hardware, disks: [...f.hardware.disks, { name: "Samsung 990 Pro", mount: "E:\\", kind: "SSD", total_bytes: 4_000_000_000_000, available_bytes: 3_100_000_000_000 }] };
    case "hardware_advice": return f.hardwareAdvice;
    case "hardware_check": return previewCheck(args?.request as PreviewCheck, previewMac);
    case "engines_detect": return [...f.engines, ...f.moreEngines];
    case "engines_installed": return f.installed;
    case "engine_catalog": return [...f.catalog.map((c) => ({ ...c, info: { ...c.info, ...CATALOG_COPY[c.info.kind] } })), ...f.moreCatalog];
    case "engines_started": return started;
    case "engine_install": return nextJob++;
    case "job_running": return false;
    case "engine_install_release": return nextJob++;
    case "engine_start": {
      const p = (args?.profile ?? {}) as Profile;
      const again = started.find((x) => x.profile === p.name);
      if (again) return { ...again, reused: true, note: `Profile "${p.name}" is already running on :${previewPort(again.base_url)} (started by Anvil); nothing new was started.` };
      const s: StartedEngine = { profile: p.name, engine: p.engine, base_url: `http://127.0.0.1:${p.port ?? PREVIEW_PORT[p.engine] ?? 8080}`, pid: 4242, command: ["preview"], reused: false, note: null };
      if (s.engine !== "lmstudio") s.launch_id = "preview-" + launchSerial++;
      started.push(s);
      return s;
    }
    case "engine_stop_confirmed":
    case "engine_stop": {
      const i = started.findIndex((x) => x.profile === args?.profile);
      if (i < 0) return { stopped: false, message: `Anvil holds no run named ${String(args?.profile)}, so nothing was stopped.` };
      if (cmd === "engine_stop_confirmed" && (!args?.launchId || started[i].launch_id !== args.launchId)) {
        return { stopped: false, message: "The confirmed server changed." };
      }
      const [s] = started.splice(i, 1);
      return { stopped: true, message: `Stopped ${s.engine} on :${previewPort(s.base_url)}.` };
    }
    case "engine_launch": {
      const req = args?.req as { engine: StartedEngine["engine"]; port: number | null; model: string | null };
      const key = `${req.engine}-quick`;
      const again = started.find((x) => x.profile === key);
      if (again) return { ...again, reused: true, note: `A quick launch of ${req.engine} is already running on :${previewPort(again.base_url)} (started by Anvil); nothing new was started.` };
      const s: StartedEngine = { profile: key, engine: req.engine, base_url: `http://127.0.0.1:${req.port ?? PREVIEW_PORT[req.engine] ?? 8080}`, pid: 4242, command: [req.engine, "serve"], reused: false, note: null };
      if (s.engine !== "lmstudio") s.launch_id = "preview-" + launchSerial++;
      started.push(s);
      return s;
    }
    case "engine_preflight": {
      const req = (args?.req ?? {}) as { engine: StartedEngine["engine"]; port?: number | null; profile?: Profile | null };
      const def = PREVIEW_PORT[req.engine] ?? 8080;
      const port = req.port ?? req.profile?.port ?? def;
      const key = req.profile?.name ?? `${req.engine}-quick`;
      const live = started.find((x) => x.profile === key);
      if (live) {
        const note = `${key} is already running on :${previewPort(live.base_url)} (started by Anvil); nothing new was started.`;
        return { action: "reuse", base_url: live.base_url, owner: key, note, examined_port: port, default_port: def, key, message: note };
      }
      return { action: "start", port, note: null, examined_port: port, default_port: def, key, message: null };
    }
    case "engines_snapshot": return {
      detected: handleAll("engines_detect", undefined),
      presence: handleAll("engines_presence", undefined),
      started,
      runs: handleAll("engine_runs", undefined),
    };
    case "engine_logs": return ["$ strata serve --profile C:/S/install/strata-qwen36.json", "loading weights (22.1 GB)", "CUDA graphs captured", "server ready on 127.0.0.1:8080"];
    case "strata_models": return f.strataModels;
    case "suggested_models": return f.suggested;
    case "library_scan": return f.library;
    case "model_maintenance": return f.maintenance(typeof args?.root === "string" ? args.root : null);
    case "library_duplicates": return [
      { file_name: "Qwen3.6-UD-Q4_K_XL.gguf", size: 22_100_000_000, paths: ["C:/Users/you/.lmstudio/models/u/Q/Qwen3.6-UD-Q4_K_XL.gguf", "C:/ai/models/u/Q/Qwen3.6-UD-Q4_K_XL.gguf"], wasted_bytes: 22_100_000_000 },
    ];
    case "library_dedupe": return "hardlink";
    case "library_link_all": return [];
    case "gguf_info": return { version: 3, tensor_count: 579, architecture: "qwen3moe", name: "Qwen3.6 35B A3B", file_type: 15, block_count: 48, context_length: 262144, embedding_length: 2048, head_count: 32, head_count_kv: 4, key_length: 128, value_length: 128, expert_count: 128, metadata: {} };
    case "fit_estimate": {
      const ctx = Number(args?.context ?? 32768);
      const quant = args?.cacheType && args.cacheType !== "f16" ? 0.53 : 1;
      return previewFit(String(args?.path), Math.round(ctx * 24_576 * quant));
    }
    case "model_expose": return "hardlink";
    case "hf_model_info": return { id: String(args?.repo ?? ""), license: "apache-2.0", downloads: 120345, likes: 321, pipeline_tag: "text-generation", base_model: "Qwen/Qwen3.6-35B-A3B", gated: String(args?.repo).startsWith("google/"), last_modified: "2026-11-01T00:00:00Z", tags: ["gguf"] };
    case "hf_token": return previewHfToken;
    case "hf_token_set": return (previewHfToken = { endpoint: "https://huggingface.co", backend: "keychain", hint: `...${String(args?.token).trim().slice(-4)}` });
    case "hf_token_clear": return (previewHfToken = null);
    case "hf_search": return [
      { id: "google/gemma-4-12b-it-qat-q4_0-gguf", downloads: 91244, likes: 402, last_modified: "2026-11-12T10:00:00Z" },
      ...f.hfModels,
      { id: "bartowski/Qwen3.6-35B-A3B-GGUF", downloads: 48210, likes: 97, last_modified: "2026-10-28T10:00:00Z" },
      { id: "lmstudio-community/Qwen3.6-35B-A3B-GGUF", downloads: 31877, likes: 64, last_modified: "2026-10-30T10:00:00Z" },
    ];
    case "hf_files": return f.hfFiles;
    case "job_cancel": return true;
    case "profiles_list": return profiles;
    case "profile_save": {
      const p = args?.profile as Profile;
      profiles = [...profiles.filter((x) => x.name !== p.name), p];
      return null;
    }
    case "profile_delete": profiles = profiles.filter((x) => x.name !== args?.name); return null;
    case "profile_validate": return [];
    case "suites": return PREVIEW_SUITES;
    case "bench_active": return null;
    case "bench_run": {
      const job = nextJob++;
      simulateBench(job);
      return job;
    }
    case "change_check": throw new Error("Check a change with complete local measurements in the desktop app.");
    case "trial_study": throw new Error("Use complete saved results in the desktop app to compare trials.");
    case "performance_targets": throw new Error("Use a complete saved benchmark in the desktop app to check targets.");
    case "verification_review": throw new Error("Use the desktop app to verify four real local runs.");
    case "agent_capacity": throw new Error("Use the desktop app with complete saved agent turns to check capacity.");
    case "check_study": {
      const result = PREVIEW_RESULTS().find(r => r.id === args?.id);
      const kind = result?.run_type?.replace("-check", "");
      const example = studySamples.find(s => s.kind === kind);
      if (!example) throw new Error("Choose a quality, code or tool check.");
      return { ...example, preview: true };
    }
    case "workload_plan": return previewWorkload(args?.req as SimWorkload);
    case "results_list": return PREVIEW_RESULTS();
    case "bench_repeat_preview":
    case "bench_repeat_start": {
      const r = PREVIEW_RESULTS().find((item) => item.id === args?.id);
      if (!r) throw new Error("Select a saved result to preview.");
      if (r.suite !== "quick" || r.validity !== "valid" || !r.scenarios.length) {
        throw new Error("In the browser preview, choose a valid Quick test to simulate a repeat.");
      }
      const target: RepeatTarget = {
        ...f.repeatPreview.targets[0], base_url: "http://127.0.0.1:" + r.endpoint.split(":")[1],
        engine: r.engine, endpoint: r.endpoint, model: r.model, version: r.engine === "llamacpp" ? "b11600" : "0.3.31",
      };
      if (cmd === "bench_repeat_preview") return { ...f.repeatPreview, targets: [target] };
      const job = nextJob++;
      const chat = r.scenarios[0];
      simulateBench(job, {
        ...r, id: `preview-repeat-${job}`, repeat_of: r.id, created_at: new Date().toISOString(), shared: null,
        engine_version: target.version, engine_state: { source: "preview", parallel: target.slots, context: target.context, quant: target.quant },
        scenarios: [{ ...chat, ttft_s: { ...chat.ttft_s, median: chat.ttft_s.median * 1.5 }, decode_tps: { ...chat.decode_tps, median: chat.decode_tps.median * 1.121 } }],
      });
      return job;
    }
    case "bench_preflight": return f.preflight;
    case "bench_run_types": return f.runTypes;
    case "bench_run_typed": {
      const job = nextJob++;
      simulateBench(job);
      return job;
    }
    case "capability_probe": {
      const job = nextJob++;
      simulateBench(job);
      return job;
    }
    case "capabilities_list": return f.capabilities;
    case "result_compare": {
      const a = String(args?.a ?? "");
      const b = String(args?.b ?? "");
      const all = PREVIEW_RESULTS();
      const ra = all.find((r) => r.id === a);
      const rb = all.find((r) => r.id === b);
      if (!ra || !rb) throw new Error("Select two saved results to compare.");
      if (ra.code_check && rb.code_check) {
        const side = (r: BenchResult) => {
          const c = r.code_check!;
          return {
            hosted: r.engine === "openai", solved: c.solved, tasks: c.tasks, passes: c.passes, total_s: c.total_s, median_seconds: c.median_seconds,
            input_tokens: c.usage?.input_tokens ?? null, output_tokens: c.usage?.output_tokens ?? null, cost_usd: c.cost_usd ?? null,
            gpu_wh: c.gpu_wh_per_solved != null ? c.gpu_wh_per_solved * c.solved : null,
          };
        };
        return { ...f.comparisonOk, a, b, warnings: [], rows: [], code: { a: side(ra), b: side(rb) } };
      }
      const refused = compareGuard(ra, rb);
      if (refused.length) return { ...f.comparisonRefused, a, b, refused };
      if (rb.repeat_of === a) {
        const wait = (r: BenchResult) => Math.round(r.scenarios[0].ttft_s.median * 1000) + " ms";
        const speed = (r: BenchResult) => r.scenarios[0].decode_tps.median.toFixed(1) + " tok/s";
        const measures = [wait, speed].map((format, i) => ({ ...f.repeatReview.measures[i], before: format(ra), after: format(rb) }));
        return { ...f.comparisonOk, a, b, warnings: [], rows: [], repeat: { measures, notes: [] } };
      }
      return { ...f.comparisonOk, a, b };
    }
    case "result_import_llmbench": return f.importedResult;
    case "result_export_llmbench": return '{"schema":"llmbench-result/2"}';
    case "result_delete": return null;
    case "result_markdown": {
      const r = PREVIEW_RESULTS().find((item) => item.id === args?.id) ?? PREVIEW_RACE[0];
      if (args?.compareTo) {
        const comparison = handle("result_compare", { a: r.id, b: args.compareTo }) as Comparison;
        if (comparison.repeat) {
          const lines = comparison.repeat.measures.map((m) => [m.metric, m.before, m.after, m.delta, m.trend].join(" | "));
          return ["# Repeat this test", "", "Measure | Baseline | Repeat | Change | Result", "---|---|---|---|---", ...lines].join("\n");
        }
      }
      return ["# Anvil benchmark · " + r.model, "", [r.engine, r.engine_version, "thinking " + r.thinking, r.suite].filter(Boolean).join(" · "),
        "", "Scenario | TTFT (s) | Decode (tok/s)", "---|---|---",
        ...r.scenarios.map((sc) => [sc.id, sc.ttft_s.median.toFixed(2), sc.decode_tps.median.toFixed(1)].join(" | "))].join("\n");
    }
    case "settings_get": return settings;
    case "settings_save": settings = { ...(args?.settings as Settings) }; return null;
    case "share_info": return { available: true, enabled: true, community_url: settings.community_url };
    case "result_share": return { status: "stored", id: "k9" };
    case "result_share_preview": return { ...f.sharePreview, result_id: String(args?.id ?? f.sharePreview.result_id) };
    case "result_withdraw": return "withdrawn";
    case "card_links": return cardLinks;
    case "card_link_make": {
      const link = { id: "AbCdEfGh23", url: "https://anvil-results.convex.site/c/AbCdEfGh23", server: settings.community_url, card: String(args?.card), title: String(args?.title), made_at: new Date().toISOString() };
      cardLinks = [link, ...cardLinks.filter((l) => l.url !== link.url)];
      return link;
    }
    case "card_link_delete": cardLinks = cardLinks.filter((l) => l.url !== args?.url); return null;
    case "community_results": return f.community;
    case "engine_health": return health;
    case "check_for_updates": return null;
    case "install_update": return null;
    case "jobs_active": return 0;
    case "llamacpp_builds": return f.llamacppBuilds;
    case "llamacpp_set_active": return { ...f.llamacppBuilds.find((b) => b.id === args?.id), active: true };
    case "llamacpp_remove_build": return null;
    case "engine_updates": return [
      ...f.updates.map((u) => (u.kind === "strata" ? { ...u, installed: "0.2.35", latest: "v0.2.39", state: "update_available" } : u)),
      { kind: "koboldcpp", name: "KoboldCpp", installed: "1.125.1", latest: "v1.125.1", state: "up_to_date", source: "github.com/LostRuins/koboldcpp releases", release_url: "https://github.com/LostRuins/koboldcpp/releases" },
      { kind: "basalt", name: "Basalt", installed: "0.9.0", latest: "v0.10.0", state: "update_available", source: "github.com/jesdga95/basalt releases", release_url: "https://github.com/jesdga95/basalt/releases", running: true },
    ];
    case "engine_versions": return { ...f.engineVersions, kind: args?.kind, can_download: args?.kind !== "strata", can_add_folder: args?.kind !== "llamacpp", versions: args?.kind === "strata" ? f.strataVersions : f.engineVersions.versions };
    case "engine_releases": return f.engineReleases;
    case "engine_versions_download": {
      const job = nextJob++;
      later(900, () => void emit("job://progress", { job, kind: "install", data: "Downloading llama-b11400-bin-win-cuda-13-x64.zip: 40% of 212 MB" }));
      later(6000, () => void emit("job://done", { job, kind: "install", ok: true, message: "done", value: null }));
      return job;
    }
    case "engine_version_use": return null;
    case "engine_versions_remove": return null;
    case "engine_versions_add_folder": return 2;
    // The fixture runs plus every start made in the preview, running with its model, so a start
    // is ready on the next poll instead of reading as "not running".
    case "engine_runs": return [
      ...f.engineRuns.filter((r) => !started.some((s) => s.profile === r.key)),
      ...started.map((s) => ({
        key: s.profile, engine: s.engine, base_url: s.base_url, state: "running" as const, pid: s.pid ?? null, exit_code: null,
        started_at: new Date().toISOString(), command: s.command, last_lines: ["server is listening"], loaded_models: [s.profile],
        version: null, can_restart: true, note: null,
      })),
    ];
    case "engine_effective": return (args?.req as { key?: string | null } | undefined)?.key ? f.appliedLlama : f.appliedExternal;
    case "lmstudio_loaded": {
      // The preview's LM Studio holds the model with a 32K context.
      const p = args?.profile as Profile | undefined;
      const total = p ? totalContext(p) : null;
      return p?.model ? { base_url: "http://127.0.0.1:1235", differs: total != null && total !== 32768 ? [`Context: asked for ${total}; LM Studio reports 32768`] : [] } : null;
    }
    case "lmstudio_reload": return f.lmstudioReloaded;
    case "engine_restart": return { profile: String(args?.key ?? ""), engine: "llamacpp", base_url: "http://127.0.0.1:8082", pid: 5000, command: ["llama-server"], reused: false, note: null };
    case "downloads_list": return queue;
    case "download_enqueue": {
      const req = args?.req as { repo: string; path: string; sha256: string | null; size: number | null };
      const item: DownloadItem = { ...f.downloadItems[0], id: `dl-${nextJob++}`, repo: req.repo, path: req.path, sha256: req.sha256, total: req.size ?? 0, downloaded: 0, state: "running", error: null };
      queue = [item, ...queue];
      simulateQueue(item.id);
      void emit("downloads://update", queue);
      return item;
    }
    case "download_pause": setState(String(args?.id), "paused"); return null;
    case "download_resume": setState(String(args?.id), "running"); return null;
    case "download_cancel": setState(String(args?.id), "cancelled"); return null;
    case "download_remove": queue = queue.filter((i) => i.id !== args?.id); return null;
    case "downloads_clear_finished": queue = queue.filter((i) => !["done", "failed", "cancelled"].includes(i.state)); return null;
    case "library_adopt_plan": return f.adoptPlan;
    case "library_adopt": return { source: String(args?.path ?? ""), target: "C:/Users/you/Anvil/models/linked.gguf", mode: args?.mode, verified: true };
    case "library_move_plan": {
      const path = String(args?.path ?? "");
      const dest = String(args?.dest ?? "");
      return { items: [{ from: path, to: `${dest}/${path.split(/[\\/]/).pop()}`, size: 22_000_000_000, action: "move" }], total_bytes: 22_000_000_000, freed_bytes: 22_000_000_000, dest_root: dest, same_drive: false, adds_folder: true, linked_elsewhere: [], leaves_engine_folder: null };
    }
    case "library_move": return 901;
    case "library_remove_plan": {
      const path = String(args?.path ?? "");
      return { items: [{ path, size: 22_000_000_000, link: false, projector: false }], freed_bytes: 22_000_000_000, kept_projectors: [], engines: [], unseen_links: false, profiles: [] };
    }
    case "library_remove": return { removed: [String(args?.path ?? "")], failed: [], freed_bytes: 22_000_000_000 };
    case "notify_user": return false;
    case "llamacpp_move_build": return 902;
    case "library_hash": return "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    case "hub_models": return previewHub(f.hubView, args?.filter as HubFilter | undefined);
    case "hub_refresh": return { version: "2026.12.01", updated: "2026-12-01", models: 36 };
    case "integrations_list": return f.tools;
    case "integration_target": return previewIntegrationTarget(args?.endpoint as IntegrationEndpoint);
    case "integration_render":
    case "integration_environment":
    case "integration_review": {
      const tool = args?.tool as ToolId;
      const endpoint = args?.endpoint as IntegrationEndpoint;
      if (!endpoint) throw new Error("Choose an endpoint.");
      const title = (f.tools.find(t => t.id === tool)?.name ?? tool) + " on " + ENGINE_NAMES[endpoint.engine];
      const client = previewClient(tool, endpoint, title);
      if (cmd === "integration_environment") return previewEnvironment(client, String(args?.text ?? ""));
      if (cmd === "integration_review") return previewConfig(String(args?.path ?? ""), client.files[Number(args?.file ?? 0)]);
      return client;
    }
    case "integration_write": return { path: String(args?.path ?? ""), backup: null, unchanged: false, merged: false };
    case "integration_strata": return null;
    case "integration_tolerant_template": return "{%- set sysns = namespace(text='') %}";
    case "presets_list": return f.presetsView;
    case "preset_apply": {
      const p: Profile = { name: String(args?.id ?? "preset"), engine: "lmstudio", model: String(args?.model ?? ""), context: 65536, parallel: 1, gpu_layers: "max", kv_cache: null, flash_attention: null, thinking: "off", port: null, temperature: null };
      profiles = [...profiles.filter((x) => x.name !== p.name), p];
      return p;
    }
    case "strata_presets": return f.strataPresetsList;
    case "build_budget": throw new Error("Use the desktop app to compare the local model catalog with a custom memory budget.");
    case "build_view": return f.buildView;
    case "storage_overview": return f.storageView;
    case "storage_speed_test": return new Promise((resolve) => later(900, () => resolve(f.storageView)));
    case "storage_hint": return null;
    case "specialized_models": return specializedPreview(args?.filter as SpecializedFilter | undefined);
    case "specialized_refresh": return { version: specializedData.version, updated: specializedData.updated, models: specializedData.models.length };
    // Newcomer and power-user layer
    case "profile_command_preview": return previewCommand(args?.profile as Profile, (args?.argsText as string | null) ?? null);
    case "profiles_from_text":
      // The preview has no Rust to read the text: any command or configuration gives the same example.
      if (/^models:/m.test(String(args?.text ?? ""))) return f.swapImport;
      if (!String(args?.text ?? "").includes("llama-server")) throw new Error("paste a llama-server command, for example: llama-server -m model.gguf -c 32768");
      return { config: false, found: [f.commandImport], notes: [] };
    case "bundle_export": {
      const fmt = String(args?.format ?? "json");
      const text = fmt === "toml" ? `schema = "anvil-bundle/1"

[[profiles]]
name = "${profiles[0]?.name ?? "x"}"
` : JSON.stringify({ schema: "anvil-bundle/1", profiles }, null, 2);
      return { path: `C:/Users/you/Anvil/exports/anvil-export-20261130-100000.${fmt}`, text, profiles: profiles.length };
    }
    case "bundle_preview": return f.importPlan;
    case "bundle_import": return { added: ["coder-llamacpp"], replaced: [], skipped: ["qwen36-lmstudio", "broken"], settings_applied: false };
    case "footprint": return { ...f.footprint, home: "C:/Users/you/Anvil" };
    case "optimize_setup": return optimizePreview(args?.req as OptimizeRequest);
    // The tuner starts real engines: the browser preview has none, so it says so.
    case "tune_run": throw new Error("Tuning needs the desktop app: it starts llama.cpp on this PC.");
    case "tune_list": return [];
    case "prompts_get": return promptLib;
    case "prompt_evaluate": return previewReport(args?.req as ResponseRequest);
    case "prompt_recipe_parse": return previewRecipe(String(args?.text ?? ""));
    case "prompt_cases_parse": return previewCases(String(args?.text ?? ""));
    case "prompt_option_add": {
      const c = String(args?.category ?? "");
      const v = String(args?.value ?? "").trim();
      const list = promptLib.options[c] ?? [];
      if (v && !list.some((o) => o.toLowerCase() === v.toLowerCase())) promptLib = { ...promptLib, options: { ...promptLib.options, [c]: [...list, v] } };
      return promptLib;
    }
    case "prompt_option_remove": {
      const c = String(args?.category ?? "");
      promptLib = { ...promptLib, options: { ...promptLib.options, [c]: (promptLib.options[c] ?? []).filter((o) => o !== args?.value) } };
      return promptLib;
    }
    case "prompt_save": {
      const saved: SavedPrompt = { id: `p-${nextJob++}`, name: String(args?.name || args?.template), template: String(args?.template), created_at: new Date().toISOString(), markdown: String(args?.markdown ?? "") };
      promptLib = { ...promptLib, saved: [saved, ...promptLib.saved] };
      return saved;
    }
    case "prompt_delete": promptLib = { ...promptLib, saved: promptLib.saved.filter((p) => p.id !== args?.id) }; return promptLib;
    // Chat page: saved chats, folders, memories (kept in memory for the preview)
    case "chats_list": {
      const q = String(args?.query ?? "").trim().toLowerCase();
      const hit = (c: SavedChat) => !q || c.title.toLowerCase().includes(q) || c.messages.some((m) => m.content.toLowerCase().includes(q));
      return previewChats.filter(hit).map(f.chatSummary).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at.localeCompare(a.updated_at));
    }
    case "source_pick": return "C:/Users/you/projects/tea-shop";
    case "source_open": return { path: String(args?.path), name: String(args?.path).split("/").pop(), files: 128, pending: [], unreadable: 0, private: 1, limited: false };
    case "source_document": return new ArrayBuffer(0);
    case "source_document_text": return null;
    case "source_search": return {
      text: "Parts of files from the folder \"tea-shop\" on the user's computer, picked for this message.\n\n--- src/payments.ts, lines 12-40 ---\nexport function charge(card: Card, amount: number) {\n  return bank.charge(card, amount);\n}\n\n--- docs/refunds.pdf, page 3 ---\nRefunds are paid within ten days.\n\n--- README.md, lines 1-18 ---\n# Tea shop",
      sources: [{ path: "src/payments.ts", places: ["lines 12-40"] }, { path: "docs/refunds.pdf", places: ["page 3"] }, { path: "README.md", places: ["lines 1-18"] }],
      files: 128, matched: true,
    };
    case "chat_get": return structuredClone(previewChats.find((c) => c.id === args?.id));
    case "chat_save": {
      const c = { ...(args?.chat as SavedChat) };
      const now = new Date().toISOString();
      c.created_at = c.created_at || now;
      c.updated_at = now;
      previewChats = [c, ...previewChats.filter((x) => x.id !== c.id)];
      return c;
    }
    case "chat_delete": previewChats = previewChats.filter((c) => c.id !== args?.id); return true;
    case "chat_library": return previewLibrary;
    case "chat_folder_save": {
      const folder = { ...(args?.folder as ChatFolder) };
      folder.id = folder.id || `f-${nextJob++}`;
      previewLibrary = { ...previewLibrary, folders: [...previewLibrary.folders.filter((x) => x.id !== folder.id), folder] };
      return previewLibrary;
    }
    case "chat_folder_delete": previewLibrary = { ...previewLibrary, folders: previewLibrary.folders.filter((x) => x.id !== args?.id) }; return previewLibrary;
    case "chat_memory_save": {
      const m = { ...(args?.memory as ChatMemory) };
      m.id = m.id || `m-${nextJob++}`;
      const i = previewLibrary.memories.findIndex((x) => x.id === m.id);
      previewLibrary = { ...previewLibrary, memories: i >= 0 ? previewLibrary.memories.map((x) => (x.id === m.id ? m : x)) : [...previewLibrary.memories, m] };
      return previewLibrary;
    }
    case "chat_avatars_save": previewLibrary = { ...previewLibrary, avatars: args?.avatars as ChatLibrary["avatars"] }; return previewLibrary;
    case "chat_title": return "KV cache quantization";
    case "chat_memory_delete": previewLibrary = { ...previewLibrary, memories: previewLibrary.memories.filter((x) => x.id !== args?.id) }; return previewLibrary;
    case "chats_export": return { path: `C:/Users/you/Anvil/exports/anvil-chats-20261130-120000.${args?.format === "json" ? "json" : "md"}`, text: "", chats: previewChats.length };
    case "chats_import": return { chats: 0, folders: 0, memories: 0, renamed: 0 };
    case "chat_vision_file": return null;
    case "chat_model_reload": return { profile: "llamacpp-quick", engine: "llamacpp", base_url: args?.baseUrl, pid: null, command: [], not_applied: [], reused: true, note: null };
    case "chat_model_caps": return { vision: /vl|vision/i.test(String(args?.model ?? "")) ? true : false, context_length: 131072, source: "engine" };
    case "chat_stream": {
      const job = nextJob++;
      simulateChatText(job, f.chatReplyMarkdown);
      return job;
    }
    // Chat presets and suggested replies (kept in memory for the preview)
    case "chat_presets": return previewPresetView();
    case "chat_preset_save": {
      const p = { ...(args?.preset as ChatPreset), builtin: false };
      p.id = p.id || `p-${nextJob++}`;
      previewPresets = { ...previewPresets, custom: [...previewPresets.custom.filter((x) => x.id !== p.id), p] };
      return previewPresetView();
    }
    case "chat_preset_delete": {
      const id = String(args?.id ?? "");
      if (f.chatPresetView.presets.some((p) => p.id === id)) previewPresets = { ...previewPresets, hidden: [...previewPresets.hidden.filter((h) => h !== id), id] };
      else previewPresets = { ...previewPresets, custom: previewPresets.custom.filter((p) => p.id !== id) };
      return previewPresetView();
    }
    case "chat_presets_restore": previewPresets = { ...previewPresets, hidden: [] }; return previewPresetView();
    case "chat_defaults_save": previewPresets = { ...previewPresets, defaults: args?.defaults as ChatDefaults }; return previewPresetView();
    case "chat_suggest": {
      const job = nextJob++;
      // Honors the chat's count and leaves out the ones already shown ("More").
      const req = (args?.req ?? {}) as { options?: { count?: number } | null; exclude?: string[] };
      const shown = new Set((req.exclude ?? []).map((x) => x.toLowerCase()));
      const pool = [...f.chatSuggestions, "Compare it with f16 at 32K", "Which one is faster on my GPU?", "Write the profile for me", "Is flash attention on?", "Skip to the summary"];
      const list = pool.filter((x) => !shown.has(x.toLowerCase())).slice(0, req.options?.count ?? 3);
      later(700, () => void emit("job://done", { job, kind: "suggest", ok: true, message: "done", value: JSON.stringify(list) }));
      return job;
    }
    // Built-in default profiles (Profiles page)
    case "defaults_list": return defaultsPreview();
    case "default_hide": {
      const id = String(args?.id ?? "");
      hiddenDefaults = hiddenDefaults.filter((h) => h !== id);
      if (args?.hidden) hiddenDefaults.push(id);
      return null;
    }
    case "defaults_restore": {
      const unhidden = hiddenDefaults;
      hiddenDefaults = [];
      const reset: string[] = [];
      for (const d of f.defaultsView.defaults) {
        const p = profiles.find((x) => x.name === d.id);
        if (p && !sameSettings(d.profile, p)) {
          profiles = [...profiles.filter((x) => x.name !== d.id), { ...d.profile, model: p.model }];
          reset.push(d.id);
        }
      }
      return { unhidden, reset };
    }
    case "default_apply": {
      const d = f.defaultsView.defaults.find((x) => x.id === args?.id);
      if (!d) throw new Error(`unknown default profile '${String(args?.id)}'`);
      const model = String(args?.model ?? "").trim();
      if (!model) throw new Error("invalid input: model is required");
      const p: Profile = { ...d.profile, name: (args?.name as string | null) || d.id, model };
      profiles = [...profiles.filter((x) => x.name !== p.name), p];
      return p;
    }
    case "profile_effect": return effectPreview(args?.profile as Profile, (args?.modelPath as string | null) ?? null);
    default:
      throw new Error(`${cmd} is not available in the browser preview`);
  }
}

// Specialized models: the whole bundled dataset, fitted for the fixture machine and filtered
// like anvil-core does, so the preview shows every category.
function specializedPreview(filter: SpecializedFilter | undefined) {
  const view = f.buildSpecializedView(specializedData as unknown as Parameters<typeof f.buildSpecializedView>[0], f.hardware.gpus[0].vram_total_mb * 1_048_576, f.hardware.ram_total_bytes, ["glm-ocr/Q8_0", "qwen3-embedding-0-6b/Q8_0"]);
  const q = filter?.query?.trim().toLowerCase();
  view.entries = view.entries.filter((e) => (!filter?.category || e.model.category === filter.category)
    && (!filter?.fits_only || e.fit !== "too_big")
    && (!filter?.commercial_only || e.model.license.commercial === "yes")
    && (!q || [e.model.name, e.model.publisher, e.model.id, ...e.model.tasks].some((h) => h.toLowerCase().includes(q))));
  return view;
}

export function installBrowserPreview() {
  window.__ANVIL_PREVIEW__ = true;
  // Experience levels (src/lib/experience.tsx): #level=new, #level=some or #level=expert; #level=ask
  // shows the one-time question an install from before levels gets. Expert turns advanced options
  // on, as choosing it in the app does.
  // #fresh: a first run (nothing installed, no library, results, profiles or chats; guide not done).
  if (window.location.hash.includes("fresh")) settings = { ...settings, onboarded: false, experience: null };
  const level = window.location.hash.match(/level=(new|some|expert|ask)/)?.[1];
  if (level) {
    settings = { ...settings, onboarded: true, experience: level === "ask" ? null : (level as Settings["experience"]) };
    if (level === "expert") settings = { ...settings, show_advanced: true };
  }
  mockIPC((cmd, args) => handleAll(cmd, args as Record<string, unknown> | undefined), { shouldMockEvents: true });
}

// Optimize page: the fixture recommendation reshaped for the chosen goal, engine and agent count,
// so the preview reacts to the form (the real numbers come from anvil-core).
let promptLib: PromptLibrary = { ...f.promptLibrary };

// Browser fixtures only. Mirror the budget and 80% offload allowance in library/fit.rs.
// Models, Profiles and Optimize must all use the selected machine, including ?mac.
export function previewFit(path: string, kv: number, hw: HardwareInfo = previewMac ? f.hardwareMac : f.hardware): FitEstimate {
  const { vramBytes, ramBytes } = budgetOf(hw);
  const file = f.library.find((m) => m.path === path || m.file_name === path) ?? f.library[0];
  const total = file.size + kv + 1024 ** 3;
  return {
    kv_cache_bytes: kv, total_bytes: total, vram_bytes: vramBytes,
    verdict: total <= vramBytes ? "fits_vram" : total <= vramBytes + 0.8 * ramBytes ? "partial_offload" : "does_not_fit",
    gpu_fraction: Math.min(1, vramBytes / total),
  };
}

function optimizePreview(req: OptimizeRequest): Recommendation {
  const base = f.recommendation;
  const many = req.goal === "subagents" || req.goal === "extraction";
  const wanted = many ? Math.min(16, Math.max(1, req.agents ?? 4)) : 1;
  const slots = req.engine === "strata" ? 1 : wanted;
  const ctx = req.context ?? ({ subagents: 32768, "coding-agent": 65536, extraction: 32768, "long-documents": 131072, chat: 32768 } as const)[req.goal];
  const kvPerSlot = (ctx / 32768) * 805_306_368;
  const levels = [...new Set([1, Math.max(1, Math.floor((req.engine === "strata" ? wanted : slots) / 2)), req.engine === "strata" ? wanted : slots])];
  const slug = { subagents: "subagents", "coding-agent": "coding", extraction: "extraction", "long-documents": "longdocs", chat: "chat" }[req.goal];
  return {
    ...base,
    goal: req.goal,
    engine: req.engine,
    slots,
    context_per_slot: ctx,
    total_context: ctx * slots,
    kv_per_slot_bytes: req.model_path ? kvPerSlot : null,
    fit: req.model_path ? previewFit(req.model_path, kvPerSlot * slots) : null,
    profile: { ...base.profile, name: `opt-${slug}-${req.engine}`, engine: req.engine, model: req.model || base.profile.model, context: ctx, parallel: slots },
    advice: base.advice.map((a) => (a.id === "slots" ? { ...a, value: String(slots) } : a.id === "context" ? { ...a, value: `${ctx / 1024}K (${(ctx * slots) / 1024}K total)` } : a)),
    warnings: req.engine === "strata" && wanted > 1 ? [`${wanted} agents on Strata will take turns: it serves one request at a time well. For concurrent agents use LM Studio or llama.cpp with ${wanted} slots.`] : [],
    launch: req.engine === "lmstudio" ? [`lms load ${req.model || base.profile.model} -c ${ctx * slots} --parallel ${slots} --gpu max --identifier opt-${slug}-lmstudio -y`] : base.launch,
    verify_levels: levels,
    clients: req.goal === "subagents" || req.goal === "coding-agent" ? base.clients : [],
  };
}

// Engine presence, API keys and model operations (engine_extras.rs) in the browser preview.
const NOT_HANDLED = Symbol("not handled");
const loadRequest = `POST /api/v1/models/load {"model":"${f.runPlan.model}"}`;
let previewHfToken: { endpoint: string; backend: "keychain" | "file"; hint: string } | null = null;
const previewKeys: { endpoint: string; backend: "keychain" | "file"; hint: string }[] = [];
const previewLms = f.lmsLocalModels.map((m) => ({ ...m }));

function handleEngineOps(cmd: string, args: Record<string, unknown> | undefined): unknown {
  switch (cmd) {
    case "engines_presence": return f.presence;
    case "endpoint_keys": return previewKeys;
    case "endpoint_key_set": {
      const endpoint = String(args?.endpoint ?? "").replace(/\/+$/, "").replace(/\/v1$/, "").replace("://localhost", "://127.0.0.1").toLowerCase();
      const key = String(args?.key ?? "");
      const entry = { endpoint, backend: "keychain" as const, hint: key.length >= 8 ? `...${key.slice(-4)}` : "set" };
      const i = previewKeys.findIndex((k) => k.endpoint === endpoint);
      if (i >= 0) previewKeys[i] = entry; else previewKeys.push(entry);
      return entry;
    }
    case "endpoint_key_clear": {
      const i = previewKeys.findIndex((k) => k.endpoint === String(args?.endpoint ?? "").toLowerCase());
      if (i >= 0) previewKeys.splice(i, 1);
      return null;
    }
    case "model_ops_support": return [];
    case "engine_local_models": return args?.kind === "ollama" ? f.ollamaLocalModels : args?.kind === "llamacpp" ? f.library.map((l) => ({ id: l.path, name: l.file_name, size_bytes: l.size, loaded: false, loaded_as: null, quantization: null, context_length: null, file_name: l.file_name, embedding: false })) : previewLms;
    case "model_pull_command": return args?.kind === "ollama" ? `POST http://127.0.0.1:11434/api/pull {"model":"${String(args?.model)}"}` : `lms get ${String(args?.model)} -y`;
    case "model_pull": {
      const job = nextJob++;
      const total = 2_500_000_000;
      let done = 0;
      const tick = () => {
        done = Math.min(total, done + total / 12);
        void emit("job://progress", { job, kind: "download", data: { type: "pull", engine: args?.kind, model: args?.model, status: "downloading", downloaded: done, total } });
        if (done < total) later(250, tick);
        else void emit("job://done", { job, kind: "download", ok: true, message: `${String(args?.model)} is ready`, value: String(args?.model) });
      };
      later(200, tick);
      return job;
    }
    case "model_load": {
      const m = previewLms.find((x) => x.id === args?.model);
      if (m?.loaded) {
        const note = `${String(args?.model)} is already loaded in LM Studio on :1234 (started outside Anvil); nothing new was started.`;
        return { engine: args?.kind, model: args?.model, base_url: "http://127.0.0.1:1234", message: note, command: "", reused: true, note, key: null };
      }
      if (m) { m.loaded = true; m.loaded_as = m.id; }
      return { engine: args?.kind, model: args?.model, base_url: "http://127.0.0.1:1234", message: `${String(args?.model)} is loaded in LM Studio on :1234`, command: `lms load ${String(args?.model)} -y`, reused: false, note: null, key: "lmstudio-quick" };
    }
    case "model_unload": {
      const m = previewLms.find((x) => x.id === args?.model || x.loaded_as === args?.model);
      if (m) { m.loaded = false; m.loaded_as = null; }
      return { engine: args?.kind, model: args?.model, base_url: null, message: `${String(args?.model)} is unloaded`, command: `lms unload ${String(args?.model)}` };
    }
    case "model_run_plan": return { ...f.runPlan, steps: [loadRequest] };
    case "model_run": return { engine: "lmstudio", model: f.runPlan.model, base_url: "http://127.0.0.1:1235", message: `${f.runPlan.model} is loaded in LM Studio`, command: loadRequest };
    default: return NOT_HANDLED;
  }
}

// macOS GPU limit, dismissed tips and load previews (appuxApi). The GPU limit card is a Mac
// feature: the preview shows it with `?mac` in the address (used by the screenshot script).
let previewTips: { id: string; title: string }[] = [];
const previewMac = typeof window !== "undefined" && /[?&]mac(?:[=&]|$)/.test(window.location.search);
function handleAppux(cmd: string, args: Record<string, unknown> | undefined): unknown {
  switch (cmd) {
    case "export_save": {
      // The preview runs in a real browser, which saves files itself.
      const url = URL.createObjectURL(new Blob([new Uint8Array(args?.bytes as number[])]));
      const a = document.createElement("a");
      a.href = url;
      a.download = String(args?.name);
      a.click();
      URL.revokeObjectURL(url);
      return `Downloads/${String(args?.name)}`;
    }
    case "gpu_memory_limit": return previewMac ? f.gpuLimitMac : null;
    case "tips_dismissed": return previewTips;
    case "tip_dismiss": {
      const id = String(args?.id ?? "");
      previewTips = [...previewTips.filter((t) => t.id !== id), { id, title: String(args?.title ?? "") }];
      return previewTips;
    }
    case "tips_restore": previewTips = args?.id == null ? [] : previewTips.filter((t) => t.id !== args.id); return previewTips;
    case "model_load_preview": {
      const ctx = args?.context as number | null | undefined;
      if (args?.kind === "lmstudio") return ["lms server start", `lms load ${String(args?.model)} -y${ctx ? ` -c ${ctx}` : ""}`];
      if (args?.kind === "ollama") return [`POST /api/generate {"keep_alive":"30m","model":"${String(args?.model)}"${ctx ? `,"options":{"num_ctx":${ctx}}` : ""}}`];
      return [`C:/Users/you/Anvil/engines/llamacpp/b11541/llama-server.exe -m "${String(args?.model)}" -c ${ctx ?? 8192} -np 1 -ngl all --host 127.0.0.1 --port ${Number(args?.port) || 9931} --jinja --reasoning-budget 0`];
    }
    default: return NOT_HANDLED;
  }
}

// An Apple Silicon Mac with MLX-LM installed with uv, a folder downloaded and its server on 8090
// (`?mac`, docs/MLX.md). Everything else answers as on the PC.
function handleMac(cmd: string, args: Record<string, unknown> | undefined): unknown {
  switch (cmd) {
    case "app_info": return { version: appVersion, home: "/Users/you/Anvil", os: "macos" };
    case "hardware": return f.hardwareMac;
    case "hub_models": {
      const { vramBytes, ramBytes } = budgetOf(f.hardwareMac);
      const filter = args?.filter as HubFilter | undefined;
      const entries = f.hubView.entries.map((entry) => {
        const memory = entry.quants.map((q) => hubMemoryBytes(entry, q));
        const quants = entry.quants.map((q, i) => ({ ...q, fit: fitLabel(memory[i], vramBytes, ramBytes) }));
        const best_fit = fitLabel(Math.min(...memory), vramBytes, ramBytes);
        return { ...entry, quants, best_fit };
      });
      return previewHub({ ...f.hubView, entries, vram_bytes: vramBytes, ram_bytes: ramBytes, unified: true, ram_available_bytes: f.hardwareMac.ram_available_bytes }, filter);
    }
    case "hardware_advice": return f.hardwareAdviceMac;
    case "engine_catalog": {
      const base = handle(cmd, args) as CatalogEntry[];
      return base.map((c) => (c.info.kind === "mlxlm" ? f.mlxCatalogMac : c));
    }
    case "engines_detect": return [f.mlxEngine, ...(handle(cmd, args) as unknown[])];
    case "engines_presence": return {
      engines: [
        { kind: "mlxlm", base_url: f.mlxEngine.base_url, app: "headless", server: "model_loaded", loaded: [{ id: f.MLX_FOLDER, context_length: null }], available: 0, version: null, label: "Model loaded", tone: "ok",
          detail: `MLX-LM runs as a background service with no window. MLX-LM is serving Qwen3-1.7B-4bit at ${f.mlxEngine.base_url}.` },
        ...f.presence.engines,
      ],
      summary: "MLX-LM: Qwen3-1.7B-4bit · llama.cpp: local-coder · 1 idle server",
    };
    case "engine_updates": return [...f.updates, { kind: "mlxlm", name: "MLX-LM", installed: "0.32.2", latest: "0.32.2", state: "up_to_date", source: "pypi.org/project/mlx-lm", release_url: "https://github.com/ml-explore/mlx-lm/releases" }];
    case "model_ops_support": return [{ kind: "mlxlm", can_pull: true, can_load: true, pull_hint: "A Hugging Face MLX repo, for example mlx-community/Qwen3-1.7B-4bit" }];
    default: return NOT_HANDLED;
  }
}

// MLX commands, on any preview (the Discover tab and the MLX Models drawer).
function handleMlx(cmd: string, args: Record<string, unknown> | undefined): unknown {
  const repo = String(args?.repo ?? args?.model ?? "");
  switch (cmd) {
    case "mlx_suggestions": return f.mlxSuggestions;
    case "mlx_download_plan": return { ...f.mlxDownloadPlan, repo, dest: `/Users/you/Anvil/models/mlx/${repo}` };
    case "mlx_download": return { ...f.mlxDownloadPlan, repo, dest: `/Users/you/Anvil/models/mlx/${repo}`, queued: ["m1", "m2", "m3"] };
    case "engine_local_models": return args?.kind === "mlxlm" ? f.mlxLocalModels : NOT_HANDLED;
    case "model_pull_command": return args?.kind === "mlxlm" ? `Download every file of huggingface.co/${repo} into models/mlx/${repo} (resumable, on the Downloads page)` : NOT_HANDLED;
    case "model_load": return args?.kind === "mlxlm"
      ? { engine: "mlxlm", model: args?.model, base_url: "http://127.0.0.1:8090", message: "MLX-LM is starting with Qwen3-1.7B-4bit; the first start reads the whole model into memory", command: `/Users/you/.local/bin/mlx_lm.server --model ${String(args?.model)} --host 127.0.0.1 --port 8090 --max-tokens 8192 --chat-template-args {"enable_thinking":false}` }
      : NOT_HANDLED;
    default: return NOT_HANDLED;
  }
}

// The llama.cpp router (0.6): the fixture, with load, unload, start and stop changing it.
let router = { ...f.routerStatus, models: f.routerStatus.models.map((m) => ({ ...m })) };

function handleRouter(cmd: string, args: Record<string, unknown> | undefined): unknown {
  const id = String(args?.id ?? "");
  switch (cmd) {
    case "router_status": return router;
    case "router_start":
      router = { ...router, running: true };
      return router.base_url;
    case "router_stop":
      router = { ...router, running: false, models: router.models.map((m) => (m.state === "loaded" ? { ...m, state: "unloaded" as const } : m)) };
      return { stopped: true, message: "Stopped the llama.cpp router on :9931." };
    case "router_load":
      router = { ...router, running: true, models: router.models.map((m) => (m.id === id ? { ...m, state: "loaded" as const, exit_code: null } : m)) };
      return `Loaded ${id} into the llama.cpp router.`;
    case "router_unload":
      router = { ...router, models: router.models.map((m) => (m.id === id ? { ...m, state: "unloaded" as const } : m)) };
      return `Unloaded ${id}.`;
    // Diagnostics and logging (Settings > About, the error boundaries).
    case "audit_data": throw new Error("Local data checks require the desktop app.");
    case "diagnostics_info": return { logs_dir: "C:\\Users\\you\\Anvil\\logs", log_file: "C:\\Users\\you\\Anvil\\logs\\anvil.log", recent_crashes: [], problems: [] };
    case "diagnostics_bundle": return { path: "C:\\Users\\you\\Anvil\\exports\\anvil-diagnostics-preview.md", text: "# Anvil diagnostics\n\n## App\n\nAnvil 0.9.0 (browser preview)\n" };
    case "log_frontend": return null;
    case "results_summaries": return handle("results_list", undefined);
    default: return NOT_HANDLED;
  }
}

/** Every command the preview answers, for tests (`devMock.test.ts`). */
export function previewAnswer(cmd: string, args: Record<string, unknown> | undefined): unknown {
  return handleAll(cmd, args);
}

const FRESH = typeof window !== "undefined" && window.location.hash.includes("fresh");
// What one-button setup has done on the `fresh` machine so far, so the preview can go through it.
const freshPc = { engine: false, loaded: false };
const freshModel = "Qwen3.5-9B-Q4_K_M.gguf";
const freshServer = { ...f.engines[0], kind: "llamacpp" as const, running: true, base_url: "http://127.0.0.1:9931", version: "b13525", models: [{ ...f.engines[0].models[0], id: freshModel, loaded: true }] };
function handleAll(cmd: string, args: Record<string, unknown> | undefined): unknown {
  if (FRESH) {
    const notInstalled = (i: any) => ({ ...i, installation: { ...i.installation, installed: false, path: null } });
    const done = queue.find((i) => i.state === "done");
    switch (cmd) {
      case "engine_install": {
        const job = nextJob++;
        [10, 40, 80].forEach((pct, i) => later(600 * (i + 1), () => void emit("job://progress", { job, kind: "install", data: `Downloading llama-b13525-bin-win-cuda-13-x64.zip: ${pct}% of 212 MB` })));
        later(3000, () => { freshPc.engine = true; void emit("job://done", { job, kind: "install", ok: true, message: "llama.cpp b13525 installed", value: null }); });
        return job;
      }
      case "model_run_plan": return { ...f.runPlan, engine: "llamacpp", model: freshModel };
      case "model_run":
        return new Promise((ok) => later(3000, () => {
          freshPc.loaded = true;
          ok({ engine: "llamacpp", model: freshModel, base_url: freshServer.base_url, message: `${freshModel} is loaded in llama.cpp`, command: "llama-server" });
        }));
      case "engines_detect": return freshPc.loaded ? [freshServer] : [];
      case "engines_installed": return f.installed.map((i) => (freshPc.engine && i.installation.kind === "llamacpp" ? { ...i, installation: { ...i.installation, installed: true, path: "C:/ai/llama-server.exe" } } : notInstalled(i)));
      case "engine_catalog": return (handleAll0(cmd, args) as any[]).map(notInstalled);
      case "engines_presence": return { engines: [], summary: "" };
      case "results_list": return [];
      case "library_scan": return done ? [{ ...f.library[0], path: done.dest, file_name: freshModel }] : [];
      case "profiles_list": return profiles.filter(() => false);
      case "engine_health": return [];
      case "engines_started": return [];
      case "chats_list": return [];
      case "engine_local_models": return [];
      case "suggested_models": return f.suggested.map((e) => ({ ...e, downloaded: false }));
      case "llamacpp_builds": return [];
      case "engine_runs": return [];
      case "engine_check_update": return [];
    }
  }
  return handleAll0(cmd, args);
}
function handleAll0(cmd: string, args: Record<string, unknown> | undefined) {
  const rt = handleRouter(cmd, args);
  if (rt !== NOT_HANDLED) return rt;
  if (previewMac) {
    const m = handleMac(cmd, args);
    if (m !== NOT_HANDLED) return m;
  }
  const x = handleMlx(cmd, args);
  if (x !== NOT_HANDLED) return x;
  const a = handleAppux(cmd, args);
  if (a !== NOT_HANDLED) return a;
  const t = handleTools(cmd, args);
  if (t !== NOT_HANDLED) return t;
  const r = handleEngineOps(cmd, args);
  return r === NOT_HANDLED ? handle(cmd, args) : r;
}

// Chat page preview state: sample chats, folders and memories, and a Markdown reply streamed
// word by word like a real engine.
let previewChats: SavedChat[] = structuredClone(f.savedChats);
let previewLibrary: ChatLibrary = structuredClone(f.chatLibrary);

let previewPresets: { custom: ChatPreset[]; hidden: string[]; defaults: ChatDefaults } = { custom: [], hidden: [], defaults: structuredClone(f.chatPresetView.defaults) };

function previewPresetView(): ChatPresetView {
  const all = f.chatPresetView.presets;
  return {
    presets: [...all.filter((p) => !previewPresets.hidden.includes(p.id)), ...previewPresets.custom],
    hidden: all.filter((p) => previewPresets.hidden.includes(p.id)),
    defaults: previewPresets.defaults,
  };
}

function simulateChatText(job: number, text: string) {
  const words = text.split(/(?<=[ \n])/);
  let i = 0;
  const tick = () => {
    if (i < words.length) {
      void emit("chat://delta", { job, content: words.slice(i, i + 3).join(""), reasoning: "" });
      i += 3;
      later(24, tick);
    } else {
      void emit("job://done", { job, kind: "chat", ok: true, message: "done", value: JSON.stringify({ ttft_s: 0.09, seconds: 2.1, completion_tokens: 182, tokens_per_s: 211.7, finish_reason: "stop" }) });
    }
  };
  later(250, tick);
}

// Built-in default profiles: the real table from anvil-core (defaults-fixture.json), with the
// preview's own hidden list and profiles, and a rough effect for the "What it changes" panel.
let hiddenDefaults: string[] = [];

function sameSettings(t: Profile, p: Profile): boolean {
  const norm = (x: Profile) => JSON.stringify([
    x.engine, x.context, x.parallel, x.gpu_layers, x.kv_cache ?? null, x.flash_attention ?? null, x.thinking, x.port ?? null, x.temperature ?? null,
    Object.entries(x.extra ?? {}).sort(), x.args ?? [], Object.entries(x.env ?? {}).sort(),
  ]);
  return norm(t) === norm(p);
}

function defaultsPreview() {
  const v = f.defaultsView;
  return {
    families: v.families,
    defaults: v.defaults,
    status: v.defaults.map((d) => {
      const copy = profiles.find((p) => p.name === d.id);
      return { id: d.id, hidden: hiddenDefaults.includes(d.id), copy: copy?.name ?? null, changed: !!copy && !sameSettings(d.profile, copy) };
    }),
  };
}

function effectPreview(profile: Profile, modelPath: string | null) {
  // Like Start, a projector beside the model file goes on the line when the profile leaves it Auto.
  const modelFile = modelPath ?? (/\.gguf$/i.test(profile.model) ? profile.model : null);
  const folder = (p: string) => p.replace(/[\\/][^\\/]*$/, "");
  const autoProjector = profile.mmproj == null || profile.mmproj.trim() === "" || profile.mmproj.trim().toLowerCase() === "auto";
  const projector = profile.engine === "llamacpp" && autoProjector && modelFile ? f.library.find((l) => l.mmproj && folder(l.path) === folder(modelFile)) : undefined;
  const command = { ...previewCommand(projector ? { ...profile, mmproj: projector.path } : profile, null).command, vision: projector?.file_name ?? null };
  const request: Record<string, unknown> = profile.thinking === "off"
    ? { reasoning_effort: "none", chat_template_kwargs: { enable_thinking: false } }
    : profile.thinking === "on" ? { chat_template_kwargs: { enable_thinking: true } } : {};
  if (profile.temperature != null) request.temperature = profile.temperature;
  const file = modelPath ?? (/\.gguf$/i.test(profile.model) ? profile.model : null);
  const quant = profile.kv_cache && profile.kv_cache !== "f16" ? 0.53 : 1;
  const total_ctx = totalContext(profile);
  const kv = total_ctx == null ? 0 : Math.round((total_ctx / 32768) * 805_306_368 * quant);
  const fit = file && total_ctx != null ? previewFit(file, kv) : null;
  const fit_note = file && total_ctx == null
    ? "Context is Auto: llama.cpp's --fit sizes it when the server starts: the model's own context, cut to what fits in free memory (not below 4096 tokens), so there is no total to estimate here. Once it runs, the engine panel shows the context it chose and the memory it took."
    : null;
  const slots = autoValue(profile.parallel) ?? 1;
  const d = f.defaultsView.defaults.find((x) => x.id === profile.name);
  const tradeoff = d && sameSettings(d.profile, profile) ? d.tradeoff
    : slots > 1 ? `${slots} slots: more output in total, but each turn is slower and the context is split ${slots} ways.`
    : profile.thinking === "on" ? "Thinking on: better on hard questions, but much slower (thinking off ran a 20-page extraction job 4.2 times faster; measured on the author's RTX 5090 PC, 2026-11-28, n=1 job each way)."
    : "One request at a time with thinking off: quick answers, nothing traded for throughput.";
  return { command, request, fit, fit_note, model_file: file ? file.split(/[\\/]/).pop() : null, tradeoff };
}

// Tools page and tool calls: the bundled catalog, three servers enabled, and a tool run that
// calls a local tool on its own and waits for Allow on a web fetch.
let previewTools = structuredClone(f.toolsView);
let previewSkills = structuredClone(f.skillsView);
const pendingTool = new Map<number, { id: string; decide: (allow: boolean) => void } | null>();

// The preview only knows two readouts. Never simulate an unselected server or
// bypass an approval the user asked to see.
function simulateToolRun(job: number, request: AgentRequest) {
  pendingTool.set(job, null);
  const selected = f.toolLoopEvents.filter(e => e.type === "call" && request.servers.includes(e.call.server));
  const finish = (answer: string) => {
    if (!pendingTool.delete(job)) return;
    void emit("tools://done", { job, ok: true, message: "done", outcome: { messages: [], answer, steps: 1, reason: "answered" } });
  };
  const send = (event: unknown) => void emit("tools://event", { job, event, status: null });
  const next = (index: number) => {
    if (!pendingTool.has(job)) return;
    const e = selected[index];
    if (!e || e.type !== "call") return finish(index ? "Browser example complete." : "The browser example can demonstrate Time and Fetch only.");
    const ask = !!request.confirm_all || !!request.remote_model || e.call.needs_approval;
    const id = e.call.id;
    const decide = (allow: boolean) => {
      pendingTool.set(job, null);
      send({ type: "decision", id, approved: allow, automatic: !ask });
      send({ type: "result", id, ok: allow, text: allow ? "Example time in Tokyo · 04:12 JST" : "Denied", seconds: 0.1 });
      later(300, () => next(index + 1));
    };
    if (ask) pendingTool.set(job, { id, decide });
    send({ ...e, call: { ...e.call, needs_approval: ask } });
    if (!ask) decide(true);
  };
  later(400, () => next(0));
}

function handleTools(cmd: string, args: Record<string, unknown> | undefined): unknown {
  switch (cmd) {
    case "tools_view": return previewTools;
    case "tools_setting_review": return previewDraft(previewTools, args?.setting as (typeof previewTools.config.servers)[number]);
    case "tools_setting_save":
    case "tools_setting_remove":
    case "tools_restrict": {
      if (args?.revision !== previewTools.revision) throw new Error("Reload settings before changing this example.");
      let list = previewTools.config.servers;
      if (cmd === "tools_setting_save") {
        const setting = args.setting as (typeof list)[number];
        list = [...list.filter(s => s.id !== setting.id), setting];
      } else if (cmd === "tools_setting_remove") {
        list = list.filter(s => s.id !== args.id);
      } else if (args.action === "clear_exceptions") {
        list = list.map(s => ({ ...s, auto_approve: [] }));
      } else if (args.action === "pause_network") {
        list = list.map(s => previewTools.network[s.id] === "local" ? s : { ...s, enabled: false });
      }
      previewTools = previewSetup(previewTools, list);
      return previewTools;
    }
    case "tools_prereqs": return f.toolPrereqs;
    case "tools_install_plan": {
      const e = previewTools.catalog.servers.find((s) => s.id === args?.id);
      const pkg = e?.args.find((a) => !a.startsWith("-") && !a.startsWith("{")) ?? String(args?.id);
      const command = e?.install ?? (e?.runtime === "npx" ? ["npm", "cache", "add", pkg] : e?.runtime === "uvx" ? ["uv", "tool", "install", pkg] : e?.runtime === "docker" ? ["docker", "pull", e.args[e.args.length - 1] ?? ""] : null);
      return { id: args?.id, command, line: command?.join(" ") ?? null, missing: [], note: "Installs for your user only, with no administrator rights." };
    }
    case "tools_install": return { ok: true, line: "uv tool install mcp-server-time", output: ["Resolved 9 packages in 412ms", "Installed 1 executable: mcp-server-time"] };
    case "tools_launch_preview": {
      const setting = previewTools.config.servers.find(s => s.id === args?.id)
        ?? { id: String(args?.id), enabled: false, env: {}, dirs: [], file: null, custom: null, extra_args: [], auto_approve: [] };
      const draft = previewDraft(previewTools, setting);
      if (!draft.line) throw new Error(draft.problems.join(" "));
      return { ...draft, revision: previewTools.revision, exceptions: setting.auto_approve };
    }
    case "tools_test": {
      if (args?.revision !== previewTools.revision) throw new Error("The settings changed. Preview the command again.");
      // SearXNG's two tools, as its README lists them; anything else shows the measured time server.
      const searx = args?.id === "searxng";
      if (!searx && args?.id !== "time") throw new Error("This browser example can list tools for Time and SearXNG only.");
      const report = searx
        ? { ...f.toolTestReport, id: "searxng", approval: ["ask", "ask"], command: "npx -y mcp-searxng", server: { protocol: "2025-11-25", name: "mcp-searxng", version: null, instructions: null }, seconds: 3.2, tools: [
            { name: "searxng_web_search", title: null, description: "Performs a web search using the SearXNG API", input_schema: { type: "object" }, hints: { read_only: true, destructive: null, idempotent: null, open_world: true } },
            { name: "web_url_read", title: null, description: "Read the content from an URL", input_schema: { type: "object" }, hints: { read_only: true, destructive: null, idempotent: null, open_world: true } },
          ] }
        : { ...f.toolTestReport, id: args?.id };
      return new Promise((resolve) => later(900, () => resolve(report)));
    }
    case "tools_clients": return [
      { id: "lm-studio", name: "LM Studio", docs: [] },
      { id: "claude-code", name: "Claude Code", docs: [] },
      { id: "opencode", name: "OpenCode", docs: [] },
      { id: "continue", name: "Continue", docs: [] },
      { id: "cline", name: "Cline", docs: [] },
      { id: "zed", name: "Zed", docs: [] },
    ];
    case "tools_client_render": return { ...f.lmStudioMcp, client: args?.client, notes: ["Browser example only. This sample uses the initial LM Studio settings."] };
    case "tools_client_review": return previewConfig(String(args?.path ?? ""), f.lmStudioMcp.files[Number(args?.file ?? 0)]);
    case "tools_client_write": return { path: "C:/Users/you/.lmstudio/mcp.json", backup: null, unchanged: false, merged: true };
    case "skills_list": return previewSkills;
    case "skill_save": {
      const skill = { ...(args?.skill as (typeof previewSkills.skills)[number]) };
      if (!skill.id) skill.id = skill.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      previewSkills = { ...previewSkills, skills: [...previewSkills.skills.filter((s) => s.id !== skill.id), skill] };
      return skill;
    }
    case "skill_delete": previewSkills = { ...previewSkills, skills: previewSkills.skills.filter((s) => s.id !== args?.id) }; return null;
    case "tools_model_support": return { supported: true, note: "The engine reports that this model calls tools." };
    case "agent_run": {
      const job = 1_000_000 + nextJob++;
      const request = args?.req as AgentRequest;
      if (request?.tools_revision && request.tools_revision !== previewTools.revision) throw new Error("Reload settings.");
      if (request?.servers) simulateToolRun(job, request);
      return job;
    }
    case "agent_approve": {
      const waiting = pendingTool.get(Number(args?.job));
      if (!waiting || waiting.id !== args?.callId) return false;
      waiting.decide(!!args.allow);
      return true;
    }
    case "agent_cancel": {
      const job = Number(args?.job);
      if (!pendingTool.delete(job)) return false;
      void emit("tools://done", { job, ok: false, message: "Stopped", outcome: null });
      return true;
    }
    default: return NOT_HANDLED;
  }
}

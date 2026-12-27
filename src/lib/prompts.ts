// The prompt builder ("Ask a bigger model"): templates whose fields are filled from live data
// (engines, models, profiles, saved results, hardware, storage) plus the user's own options, and
// one function that renders a clean Markdown prompt. Everything here is pure; the page wires it.
//
// Privacy: `sanitizePrompt` runs on every rendered prompt. It turns user folders into `~`, removes
// the install id and anything that looks like an API key or bearer token. Endpoints and full model
// paths are never put in to begin with (results carry only the endpoint class; paths become file names).

import { num } from "./format";
import {
  ENGINE_NAMES,
  autoValue,
  totalContext,
  type BenchResult,
  type BuildView,
  type BenchResultExtras,
  type EngineKind,
  type EngineStatus,
  type HardwareInfo,
  type LibraryFile,
  type Profile,
  type StorageView,
} from "./api";

export type FieldId =
  | "engine"
  | "model"
  | "settings"
  | "hardware"
  | "storage"
  | "goal"
  | "tools"
  | "constraints"
  | "symptom"
  | "budget"
  | "results"
  | "task"
  | "config"
  | "notes";

export interface FieldDef {
  id: FieldId;
  label: string;
  kind: "select" | "text" | "textarea";
  /** The user can add their own options, kept in prompts.json under this id. */
  custom?: boolean;
  hint?: string;
  placeholder?: string;
}

export const FIELDS: Record<FieldId, FieldDef> = {
  engine: { id: "engine", label: "Engine", kind: "select", hint: "Detected engines first" },
  model: { id: "model", label: "Model", kind: "select", hint: "Engine models and library files" },
  settings: { id: "settings", label: "Settings", kind: "select", hint: "A saved profile" },
  hardware: { id: "hardware", label: "Hardware", kind: "select" },
  storage: { id: "storage", label: "Storage", kind: "select", hint: "Where the models load from" },
  goal: { id: "goal", label: "Goal", kind: "select", custom: true },
  tools: { id: "tools", label: "Tools", kind: "select", custom: true, hint: "The app that talks to the model" },
  constraints: { id: "constraints", label: "Constraint", kind: "select", custom: true },
  symptom: { id: "symptom", label: "What I see", kind: "select", custom: true },
  budget: { id: "budget", label: "Budget", kind: "select", custom: true },
  results: { id: "results", label: "Benchmark result", kind: "select", hint: "A saved run; numbers only" },
  task: { id: "task", label: "Task", kind: "textarea", placeholder: "What the model should do, in a sentence or two" },
  config: { id: "config", label: "Configuration", kind: "textarea", hint: "Filled from the chosen profile; edit freely", placeholder: "Paste a config to review" },
  notes: { id: "notes", label: "Anything else", kind: "textarea", placeholder: "Free text added at the end" },
};

export interface PromptTemplate {
  id: string;
  title: string;
  summary: string;
  fields: FieldId[];
  /** The request at the end of the prompt. */
  ask: string;
  /** Add Anvil's measured reference findings by default. */
  findings: boolean;
}

export const TEMPLATES: PromptTemplate[] = [
  {
    id: "troubleshoot-speed",
    title: "Troubleshoot slow speed",
    summary: "Find out why the model is slower than expected and how to confirm it.",
    fields: ["engine", "model", "settings", "hardware", "storage", "symptom", "results", "notes"],
    ask: "My setup is slower than I expect. List the likely causes in order of likelihood. For each, tell me how to confirm it (a setting to check, a command, or a benchmark to run) and what to change.",
    findings: true,
  },
  {
    id: "choose-model",
    title: "Choose a model for a task",
    summary: "Two or three open-weight models that fit this machine and this job.",
    fields: ["hardware", "engine", "goal", "task", "tools", "constraints", "results", "notes"],
    ask: "Recommend two or three open-weight models (with the quantization) that fit this hardware for this goal. For each: why it fits, the context and settings to start with, and what I give up compared with the others.",
    findings: false,
  },
  {
    id: "multi-agent",
    title: "Tune settings for multiple agents",
    summary: "Slots, context per slot and cache settings for several agents on one model.",
    fields: ["engine", "model", "settings", "hardware", "tools", "goal", "results", "constraints", "notes"],
    ask: "I want to run several agents at once against this one model. Recommend the number of agents, parallel slots, context per slot, KV cache type and any engine flags. Explain the trade-off between total throughput and per-turn latency, and tell me what to watch in a multi-agent benchmark.",
    findings: true,
  },
  {
    id: "explain-result",
    title: "Explain a benchmark result",
    summary: "What the numbers say, what is unusual, and what to measure next.",
    fields: ["results", "engine", "model", "settings", "hardware", "notes"],
    ask: "Explain what these numbers say about my setup: what is good, what is unusual, and which follow-up measurement would tell me the most. Keep what the numbers show apart from what you are guessing.",
    findings: false,
  },
  {
    id: "plan-upgrade",
    title: "Plan an upgrade",
    summary: "What limits this machine and what to buy for the goal.",
    fields: ["hardware", "storage", "goal", "budget", "results", "constraints", "notes"],
    ask: "Plan an upgrade for this goal. Tell me which part limits me now (VRAM, memory bandwidth, RAM, storage), what to buy within the budget, and what model sizes and speeds I can expect afterwards. Mark which figures are estimates.",
    findings: true,
  },
  {
    id: "system-prompt",
    title: "Write a system prompt for this model",
    summary: "A short, explicit system prompt a smaller local model can follow.",
    fields: ["model", "engine", "settings", "goal", "task", "tools", "constraints", "notes"],
    ask: "Write a system prompt for this local model and task. It is a much smaller model than you: keep instructions short and explicit, state the output format, and include one short example. Then list a few inputs I should test it on.",
    findings: false,
  },
  {
    id: "review-config",
    title: "Review a config",
    summary: "Spot settings that are wrong, risky or wasteful for the goal.",
    fields: ["engine", "model", "settings", "config", "hardware", "goal", "notes"],
    ask: "Review this configuration for my goal. Point out settings that are wrong, risky or wasteful, and give me a corrected version with a one-line reason per change.",
    findings: false,
  },
];

export interface FieldOption {
  /** Value stored in the form. */
  id: string;
  /** Shown in the dropdown. */
  label: string;
  /** Put into the prompt. */
  text: string;
  /** "detected", "library", "custom" or "built-in". */
  group: string;
  /** A short form for the opening sentence. */
  short?: string;
  limitedText?: string;
}

/** Built-in options for the fields the user can extend. */
export const BUILT_IN: Partial<Record<FieldId, string[]>> = {
  goal: [
    "run several subagents on one model",
    "use it as a coding agent with Claude Code or OpenCode",
    "batch extraction of JSON from documents",
    "read and summarize long documents",
    "plain chat for one person",
    "fastest possible answers for one user",
  ],
  tools: ["Claude Code", "OpenCode", "Cline", "Aider", "Continue", "Open WebUI", "my own Python scripts"],
  constraints: [
    "everything must stay on this machine",
    "keep the desktop usable while it runs",
    "answers must be valid JSON",
    "quality matters more than speed",
    "speed matters more than quality",
  ],
  symptom: [
    "writing speed is far below what others report for this GPU",
    "the first token takes a long time",
    "it gets slower as the conversation grows",
    "parallel requests do not raise total throughput",
    "it runs out of memory or spills to the CPU",
    "the model thinks for a long time before answering",
  ],
  budget: ["under 500 USD", "under 1,500 USD", "under 3,000 USD", "no fixed budget"],
};

export interface LiveData {
  engines?: EngineStatus[];
  library?: LibraryFile[];
  profiles?: Profile[];
  results?: (BenchResult & BenchResultExtras)[];
  hardware?: HardwareInfo | null;
  storage?: StorageView | null;
  /** This machine's build tier from the Your build planner. */
  build?: BuildView | null;
  /** The user's own options per field, from prompts.json. */
  custom?: Record<string, string[]>;
}

const GB = 1e9;

/** A path becomes its file name; ids stay as they are. */
export function baseName(s: string): string {
  if (!/[\\/]/.test(s)) return s;
  return s.split(/[\\/]/).filter(Boolean).pop() ?? s;
}

export function ctxText(n: number): string {
  return n % 1024 === 0 ? `${n / 1024}K` : String(n);
}

export function hardwareText(hw: HardwareInfo): string {
  const ram = Math.round(hw.ram_total_bytes / 2 ** 30);
  const gpus = hw.gpus.length
    ? hw.gpus
        .map((g) => `${g.name} (${Math.round(g.vram_total_mb / 1024)} GB ${g.vendor === "apple" ? "unified memory for the GPU" : "VRAM"}${g.driver ? `, driver ${g.driver}` : ""})`)
        .join(" + ")
    : "no GPU";
  return `${hw.cpu_brand.trim()} (${hw.cpu_cores} cores, ${hw.cpu_threads} threads), ${ram} GB RAM, ${gpus}, ${hw.os}${hw.os_version ? ` ${hw.os_version}` : ""}`;
}

export function hardwareShort(hw: HardwareInfo): string {
  const ram = Math.round(hw.ram_total_bytes / 2 ** 30);
  const g = [...hw.gpus].sort((a, b) => b.vram_total_mb - a.vram_total_mb)[0];
  return g ? `an ${g.name} with ${Math.round(g.vram_total_mb / 1024)} GB of VRAM and ${ram} GB of RAM` : `a CPU-only machine with ${ram} GB of RAM`;
}

function slotsText(p: Profile): string {
  const n = autoValue(p.parallel);
  return n == null ? "Auto slots" : `${n} slot${n === 1 ? "" : "s"}`;
}

export function profileShort(p: Profile): string {
  const c = autoValue(p.context);
  return `${c == null ? "Auto" : ctxText(c)} context x ${slotsText(p)}, thinking ${p.thinking}`;
}

// Free-form flags can contain prompts, paths, server settings or credentials.
// The prompt only needs numeric or boolean tuning options from this allowlist.
function publicFlags(p: Profile) {
  return Object.entries(p.extra ?? {}).filter(([k, v]) =>
    /^(?:--?)?(?:threads(?:-batch)?|batch-size|ubatch-size|n-cpu-moe|draft-max|draft-min|mlock|no-mmap|seed|n-gpu-layers)$/.test(k) &&
    (typeof v === "boolean" || typeof v === "number" || (typeof v === "string" && /^(?:true|false|[0-9]+)$/.test(v))));
}

export function profileText(p: Profile): string {
  const parts = [
    `${ENGINE_NAMES[p.engine]}, model ${baseName(p.model)}`,
    (() => {
      const c = autoValue(p.context);
      const total = totalContext(p);
      return c == null || total == null ? `context Auto (the engine sizes it), ${slotsText(p)}` : `context ${ctxText(c)} per slot x ${slotsText(p)} (${ctxText(total)} total)`;
    })(),
    `GPU layers ${p.gpu_layers}`,
    `KV cache ${p.kv_cache ?? "engine default"}`,
    `flash attention ${p.flash_attention == null ? "engine default" : p.flash_attention ? "on" : "off"}`,
    `thinking ${p.thinking}`,
  ];
  if (p.temperature != null) parts.push(`temperature ${p.temperature}`);
  const extra = publicFlags(p);
  if (extra.length) parts.push(`extra flags ${extra.map(([k, v]) => `${k.startsWith("-") ? k : `--${k}`} ${typeof v === "string" ? baseName(v) : String(v)}`).join(" ")}`);
  return parts.join("; ");
}

/** A profile as TOML (the file format Anvil keeps), with paths shortened to file names. */
export function profileToml(p: Profile): string {
  const q = (s: string) => JSON.stringify(s);
  const lines = [`name = ${q(p.name)}`, `engine = ${q(p.engine)}`, `model = ${q(baseName(p.model))}`, `context = ${p.context}`, `parallel = ${p.parallel}`];
  lines.push(`gpu_layers = ${typeof p.gpu_layers === "number" ? p.gpu_layers : q(p.gpu_layers)}`);
  if (p.kv_cache) lines.push(`kv_cache = ${q(p.kv_cache)}`);
  if (p.flash_attention != null) lines.push(`flash_attention = ${p.flash_attention}`);
  lines.push(`thinking = ${q(p.thinking)}`);
  if (p.port != null) lines.push(`port = ${p.port}`);
  if (p.temperature != null) lines.push(`temperature = ${p.temperature}`);
  const extra = publicFlags(p);
  if (extra.length) {
    lines.push("", "[extra]");
    for (const [k, v] of extra) lines.push(`${q(k)} = ${typeof v === "string" ? q(baseName(v)) : String(v)}`);
  }
  return lines.join("\n");
}

function n1(v: number): string {
  return Number.isFinite(v) ? (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)) : "n/a";
}

/** A prompt-ready summary. Never pass labels, raw warnings, tasks, answers,
 * arguments or identifying setup strings through from result payloads. */
export function resultText(r: BenchResult & BenchResultExtras, limitSetup = false): string {
  const requested = r.thinking_requested || r.thinking;
  const thinking = ["off", "on", "default"].includes(requested) ? requested : "unknown";
  const observed = r.thinking_observed?.state;
  const seen = observed && ["off", "on", "mixed"].includes(observed) ? observed : "not recorded";
  const state = r.engine_state;
  const direct = state?.parallel && (state.provenance ? state.provenance.slots === "engine" : !["profile", "none"].includes(state.source));
  const assumed = state?.assumed?.parallel || (r.profile && autoValue(r.profile.parallel));
  const slots = state?.parallel || assumed;
  const kind = r.source === "llmbench" || r.run_type === "imported" ? "imported benchmark" :
    ["quality", "multi-agent", "code-check", "tool-check", "thinking-pair", "parallel-sweep"].includes(r.run_type ?? "") ? r.run_type :
      ["quick", "standard", "deep"].includes(r.suite) ? r.suite + " suite" : "speed suite";
  const valid = ["valid", "noisy", "invalid"].includes(r.validity) ? r.validity : "unknown";
  const out = [
    `Run: ${kind}${limitSetup ? "" : ", " + (ENGINE_NAMES[r.engine] ?? "unknown engine")}, thinking ${thinking} requested, ${seen === "not recorded" ? "observation not recorded" : seen + " observed"}, parallel slots ${slots ? slots + (direct ? " (engine)" : " (assumed)") : "unknown"}, validity ${valid}.`,
  ];
  if (valid !== "valid") out.push("Use this for diagnosis only. The run is unreliable for ranking.");
  if (r.settings_not_verified || r.settings_mismatch?.length) out.push("The engine contradicted the requested profile. Settings are unverified.");
  if (r.thinking_forced || (thinking === "off" && (seen === "on" || seen === "mixed"))) out.push("The engine showed thinking despite an off request.");
  if (r.validity_notes.length) out.push(`${r.validity_notes.length} local validity notes omitted for privacy.`);
  if (r.agents?.levels.length) {
    out.push("", `${r.agents.config?.turns ?? "Unknown"} turns per agent. Errors include timeouts. Check failed levels before interpreting throughput.`,
      "| agents | total tok/s | turn p50 | turn p95 | fairness | errors | cache reuse |",
      "|---:|---:|---:|---:|---:|---:|---:|",
      ...r.agents.levels.map(
        (l) => `| ${l.agents} | ${n1(l.aggregate_tps)} | ${l.latency_p50_s.toFixed(2)} s | ${l.latency_p95_s.toFixed(2)} s | ${l.fairness.toFixed(2)} | ${l.errors + l.timeouts} | ${l.cache_reuse_pct == null ? "not reported" : `${n1(l.cache_reuse_pct)}%`} |`,
      ),
    );
  } else if (r.scenarios.length) {
    const name = (id: string, i: number) => /^(?:chat|long-output|prefill-\d+k|parallel-\d+)$/.test(id) ? id : `scenario ${i + 1}`;
    out.push(
      "",
      "| scenario | requests at once | target prompt tokens | first token (median) | reading tok/s | writing tok/s | total tok/s | errors |",
      "|---|---:|---:|---:|---:|---:|---:|---:|",
      ...r.scenarios.map((s, i) => {
        const time = s.ttft_s.n ? s.ttft_s.median.toFixed(2) + " s" : "n/a";
        const prefill = s.prefill_tps.n ? n1(s.prefill_tps.median) : "n/a";
        const decode = s.decode_tps.n ? n1(s.decode_tps.median) : "n/a";
        const aggregate = s.aggregate_tps > 0 && (s.round_tps?.n || s.decode_tps.n) ? n1(s.aggregate_tps) : "n/a";
        return `| ${name(s.id, i)} | ${s.concurrency} | ${s.prompt_tokens_target} | ${time} | ${prefill} | ${decode} | ${aggregate} | ${s.errors.length} |`;
      }),
      "",
      "Decode evidence by scenario. CV is the coefficient of variation.",
      ...r.scenarios.map((s, i) => {
        const cv = s.decode_tps.n >= 2 ? n1(s.decode_tps.cv * 100) + "%" : "n/a";
        const early = s.ended_early ?? (s.requests.some(q => q.ended_early != null) ? s.requests.filter(q => q.ended_early).length : "unknown");
        return `- ${name(s.id, i)} · ${s.decode_tps.n} samples · CV ${cv} · output cap ${s.max_tokens} · early endings ${early}`;
      }),
    );
  }
  if (r.quality) {
    const q = r.quality;
    out.push("", `Quality check: ${q.passed} of ${q.questions} passed (${Math.round(q.accuracy * 100)}%), ${q.errors} request errors, ${n1(q.output_tps)} tok/s.`);
    if (q.accuracy_low != null && q.accuracy_high != null) {
      out.push(`95% accuracy interval: ${n1(100 * q.accuracy_low)}% to ${n1(100 * q.accuracy_high)}%.`);
    }
  }
  if (r.tool_check) {
    out.push("", `Tool check · ${r.tool_check.errors} request errors.`);
    for (const mode of r.tool_check.modes) {
      const name = mode.mode === "all" ? "All tools" : mode.mode === "loadout" ? "Loadout" : "Other mode";
      out.push(`- ${name} · ${mode.passed} of ${mode.total} passed · ${mode.invalid_calls} invalid calls · ${mode.text_tool_calls} calls written as text`);
    }
  }
  if (r.code_check) {
    const c = r.code_check;
    out.push("", `Code check · ${c.solved} of ${c.tasks} solved across ${c.passes} passes · ${c.sometimes} inconsistent · ${c.failed_calls} failed calls · ${c.errors} request errors.`);
  }
  if (!limitSetup && r.gpu && r.gpu.vram_total_mb > 0) {
    out.push("", `GPU: peak VRAM ${Math.round(r.gpu.vram_peak_mb / 1024)} of ${Math.round(r.gpu.vram_total_mb / 1024)} GB${r.gpu.spill_risk ? " (near full)" : ""}.`);
  }
  return out.join("\n");
}

const BUS: Record<string, string> = { nvme: "NVMe", sata: "SATA", usb: "USB", sas: "SAS", raid: "RAID", virtual: "virtual", other: "other" };

export function storageOptions(view: StorageView): FieldOption[] {
  const libMount = view.library_mount?.toUpperCase() ?? null;
  return view.drives.map((d) => {
    const mounts = d.volumes.map((v) => v.mount).join(", ");
    const link = d.link?.current_gen ? `, PCIe ${d.link.current_gen} x${d.link.current_width ?? "?"}` : "";
    const lanes = d.attachment === "unknown" ? "" : `, likely ${d.attachment} lanes`;
    const reads = view.speeds.filter((s) => s.drive_id === d.id && s.kind === "read").map((s) => s.mb_per_s);
    const speed = reads.length ? `, measured read ${num(Math.round(Math.max(...reads)))} MB/s` : "";
    const holds = libMount && d.volumes.some((v) => v.mount.toUpperCase() === libMount) ? " (the model library is here)" : "";
    const media = d.media === "unknown" ? "drive" : d.media.toUpperCase();
    const text = `${d.model}: ${BUS[d.bus] ?? d.bus} ${media}${link}${lanes}${speed}${holds}`;
    return { id: `drive:${d.id}`, label: `${d.model} (${mounts})${holds ? ", library" : ""}`, text, group: "detected" };
  });
}

/** The dropdown options for every select field. */
export function fieldOptions(data: LiveData): Record<FieldId, FieldOption[]> {
  const opts: Record<FieldId, FieldOption[]> = {
    engine: [], model: [], settings: [], hardware: [], storage: [], goal: [], tools: [], constraints: [], symptom: [], budget: [], results: [], task: [], config: [], notes: [],
  };
  const seenEngine = new Set<EngineKind>();
  for (const e of data.engines ?? []) {
    const name = `${ENGINE_NAMES[e.kind]}${e.version ? ` ${e.version}` : ""}`;
    opts.engine.push({ id: `engine:${e.kind}:${e.base_url}`, label: `${name}${e.running ? "" : " (not running)"}`, text: name, group: "detected" });
    seenEngine.add(e.kind);
  }
  for (const k of Object.keys(ENGINE_NAMES) as EngineKind[]) {
    if (!seenEngine.has(k)) opts.engine.push({ id: `engine:${k}`, label: ENGINE_NAMES[k], text: ENGINE_NAMES[k], group: "built-in" });
  }
  const seenModel = new Set<string>();
  for (const e of data.engines ?? []) {
    for (const m of e.models.filter((m) => !m.embedding)) {
      if (seenModel.has(m.id)) continue;
      seenModel.add(m.id);
      const details = [ENGINE_NAMES[e.kind], m.quantization, m.loaded && m.context_length ? `loaded with ${ctxText(m.context_length)} context` : null].filter(Boolean).join(", ");
      opts.model.push({ id: `model:${m.id}`, label: `${m.id} (${ENGINE_NAMES[e.kind]})`, text: `${baseName(m.id)} (${details})`, group: "detected", short: baseName(m.id) });
    }
  }
  for (const f of data.library ?? []) {
    if (f.mmproj || f.extra_shard || seenModel.has(f.file_name)) continue;
    seenModel.add(f.file_name);
    opts.model.push({ id: `file:${f.file_name}`, label: f.file_name, text: `${f.file_name} (${(f.size / GB).toFixed(1)} GB GGUF${f.repo ? ` from ${f.repo}` : ""})`, group: "library", short: f.file_name });
  }
  for (const p of data.profiles ?? []) {
    opts.settings.push({ id: `profile:${p.name}`, label: p.name, text: profileText(p), group: "detected", short: profileShort(p) });
  }
  if (data.hardware) {
    opts.hardware.push({ id: "hardware:this", label: "This machine", text: hardwareText(data.hardware), group: "detected", short: hardwareShort(data.hardware) });
    if (data.build) {
      const b = data.build;
      const next = b.upgrade ? `; the next tier up is ${b.upgrade.tier.name}` : "";
      opts.hardware.push({
        id: "hardware:tier",
        label: `This machine (${b.tier.name} tier)`,
        text: `${hardwareText(data.hardware)}. Anvil's build tier: ${b.tier.name} (${b.tier.summary.replace(/\.$/, "")})${next}`,
        group: "detected",
        short: hardwareShort(data.hardware),
      });
    }
  }
  if (data.storage) opts.storage = storageOptions(data.storage);
  for (const r of data.results ?? []) {
    const label = `${r.created_at.slice(0, 10)} ${r.label ?? r.run_type ?? r.suite}, ${baseName(r.model)} on ${ENGINE_NAMES[r.engine]}`;
    opts.results.push({ id: `result:${r.id}`, label, text: resultText(r), limitedText: resultText(r, true), group: "detected" });
  }
  for (const f of ["goal", "tools", "constraints", "symptom", "budget"] as FieldId[]) {
    for (const v of data.custom?.[f] ?? []) opts[f].push({ id: `custom:${v}`, label: v, text: v, group: "custom" });
    for (const v of BUILT_IN[f] ?? []) {
      if (!opts[f].some((o) => o.text.toLowerCase() === v.toLowerCase())) opts[f].push({ id: `builtin:${v}`, label: v, text: v, group: "built-in" });
    }
  }
  return opts;
}

/** Field values: an option id for selects, text for the rest. */
export type FieldValues = Partial<Record<FieldId, string>>;

/** Findings measured on the Anvil author's RTX 5090 PC (local-llm-benchmarks results of
 * 2026-11-28, docs/RESULTS-exia.md of 2026-11-30), each with its date and run count. Not the
 * user's runs: those are the "Benchmark numbers (measured with Anvil)" section. */
export const FINDINGS = [
  "Thinking off made a 20-page JSON extraction job 4.2 times faster at similar accuracy (Qwen3.6 35B A3B in LM Studio, RTX 5090; 2026-11-28, n=1 job each way).",
  "LM Studio wrote 1.7 times more in total with 4 parallel slots at 4 requests, and enforced JSON schemas (3 of 3) (2026-11-28, n=2 rounds of 4 requests, n=3 schema runs).",
  "Strata 0.2.21 gained nothing from parallel slots (4 slots was slower) and did not enforce schemas (0 of 3) (2026-11-28, n=2 rounds of 4 requests, n=3 schema runs).",
  "The drive only changed load time (14.0 s against 11.8 s); writing speed was identical once loaded (2026-11-28, n=2 or more loads per drive).",
  "llama-server with 4 slots served four agents at 74.8 tok/s in total against 50.4 for one (a 27B fully on the GPU); eight agents on four slots queued (llama.cpp b11541, 2026-11-30, n=8 turns per agent).",
  "With a MoE model's experts in RAM, -b 4096 -ub 4096 read prompts 5.5 times faster than the default batch, and four agents shared about the throughput of one (llama.cpp b11541, 2026-11-30, n=2 runs of a 16K prompt each way, 8 turns per agent).",
];

function pick(opts: FieldOption[], value: string | undefined): FieldOption | null {
  if (!value) return null;
  return opts.find((o) => o.id === value) ?? null;
}

export interface RenderOptions {
  findings?: boolean;
  limitSetup?: boolean;
  /** Removed from the output (the install id). */
  secrets?: string[];
}

/** The finished prompt, sanitized. */
export function renderPrompt(t: PromptTemplate, values: FieldValues, options: Record<FieldId, FieldOption[]>, ro: RenderOptions = {}): string {
  const include = (f: FieldId) => t.fields.includes(f) && !(ro.limitSetup && ["engine", "model", "settings", "hardware", "storage", "config"].includes(f));
  const opt = (f: FieldId): FieldOption | null => (include(f) && FIELDS[f].kind === "select" ? pick(options[f], values[f]) : null);
  const get = (f: FieldId): string | null => {
    if (!include(f)) return null;
    if (ro.limitSetup && f === "results") return opt(f)?.limitedText ?? null;
    const v = FIELDS[f].kind === "select" ? opt(f)?.text : values[f];
    return v && v.trim() ? v.trim() : null;
  };
  const short = (f: FieldId): string | null => {
    const o = opt(f);
    return o ? (o.short ?? o.text) : null;
  };
  const engine = get("engine");
  const model = get("model");
  const settings = get("settings");
  const hardware = get("hardware");
  const goal = get("goal");

  const intro: string[] = [];
  const s = { model: short("model"), settings: short("settings"), hardware: short("hardware") };
  if (model || engine) {
    intro.push(
      `I'm running ${s.model ? `**${s.model}**` : "a local model"}${engine ? ` in **${engine}**` : ""}${s.settings ? ` with ${s.settings}` : ""}${s.hardware ? ` on ${s.hardware}` : ""}.`,
    );
  } else if (s.hardware) {
    intro.push(`My machine is ${s.hardware}.`);
  }
  if (goal) intro.push(`My goal is: ${goal}.`);
  intro.push(`I'd like your help to ${t.title.charAt(0).toLowerCase()}${t.title.slice(1)}.`);

  const out: string[] = [`# ${t.title}`, "", intro.join(" ")];

  const setup: [string, string | null][] = [
    ["Engine", engine],
    ["Model", model],
    ["Settings", settings],
    ["Hardware", hardware],
    ["Storage", get("storage")],
    ["Tools", get("tools")],
  ];
  const rows = setup.filter(([, v]) => v);
  if (rows.length) out.push("", "## My setup", "", ...rows.map(([k, v]) => `- **${k}:** ${v}`));

  const section = (title: string, body: string | null) => {
    if (body) out.push("", `## ${title}`, "", body);
  };
  section("Goal", goal);
  section("What I see", get("symptom"));
  section("Task", get("task"));
  section("Budget", get("budget"));
  const result = get("results");
  section("Benchmark evidence", result);
  const config = get("config");
  if (config) out.push("", "## Configuration", "", "```toml", config, "```");
  section("Constraints", get("constraints") ? `- ${get("constraints")}` : null);
  if (ro.findings ?? t.findings) {
    out.push("", "## What was measured on the Anvil author's PC (RTX 5090)", "", ...FINDINGS.map((f) => `- ${f}`));
  }
  section("Notes", get("notes"));
  out.push("", "## What I need", "", t.ask, "", "In your answer, keep measured facts apart from rules of thumb, give concrete values I can set, and ask me for anything that is missing.");
  return sanitizePrompt(out.join("\n"), ro.secrets ?? []);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const KEEP_DIRS = new Set(["public", "shared", "default", "all users"]);

/** User folders become `~`, secrets `[redacted]`, API keys and bearer tokens are removed. */
export function sanitizePrompt(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets.map((x) => x.trim()).filter((x) => x.length >= 6)) {
    out = out.replace(new RegExp(escapeRe(s), "gi"), "[redacted]");
  }
  out = out.replace(/\b[A-Za-z]:[\\/]+Users[\\/]+([^\\/\s"'`]+)/gi, (m, name: string) => (KEEP_DIRS.has(name.toLowerCase()) ? m : "~"));
  out = out.replace(/(^|[^\w~:])\/(?:Users|home)\/([^/\s"'`]+)/gi, (m, pre: string, name: string) => (KEEP_DIRS.has(name.toLowerCase()) ? m : `${pre}~`));
  // Free-form configuration, logs and old saved prompts may carry credentials
  // despite the generated fields being limited to public setup information.
  out = out.replace(/\b(?:https?|wss?):(?:\\?\/){2}[^\s"'`<>]+/gi, "[redacted address]");
  out = out.replace(/(?:\[[0-9a-f:]+\]|\b(?:localhost|(?:[0-9]{1,3}\.){3}[0-9]{1,3}|[\w.-]+\.local)):\d{1,5}(?:\/[^\s"'`<>]*)?/gi, "[redacted address]");
  out = out.replace(/\b(?:sk-|hf_|ghp_|gho_|github_pat_|xoxb-|xoxp-|AKIA)[A-Za-z0-9_\-.]{16,}/g, "[redacted key]");
  out = out.replace(/(\bBearer[ \t]+)(?!\[redacted token\])[A-Za-z0-9_+./=-]+/gi, "$1[redacted token]");
  // Provider-prefixed environment variables and quoted values can contain
  // arbitrary text, including escaped delimiters. Redact the whole value.
  out = out.replace(/((?<![\w-])[\w-]*Authorization["']?[ \t]*[=:][ \t]*)([^\r\n]+)/gi,
    (_, key: string, value: string) => key + (/^Bearer[ \t]+\[redacted token\]/i.test(value) ? value : "[redacted key]"));
  out = out.replace(/((?<![\w-])[\w-]*(?:api[-_]?key|access[-_]?token|auth[-_]?token|client[-_]?secret|secret[-_]?key|password|passwd|token)["']?[ \t]*[=:][ \t]*|--[\w-]*(?:api[-_]?key|password|token)[ \t]+)("(?:\\.|[^"\\\r\n])*"?|'(?:\\.|[^'\\\r\n])*'?|\[redacted(?: \w+)?\]|[^\s,;]+)/gi,
    (_, key: string) => key + "[redacted key]");
  return out;
}

/** Sensible starting values: the first detected option of each select field. */
export function defaultValues(t: PromptTemplate, options: Record<FieldId, FieldOption[]>): FieldValues {
  const v: FieldValues = {};
  for (const f of t.fields) {
    const def = FIELDS[f];
    if (def.kind !== "select") continue;
    const first = options[f].find((o) => o.group === "detected") ?? (["goal", "tools", "symptom"].includes(f) ? options[f][0] : undefined);
    if (first && !["constraints", "budget", "results"].includes(f)) v[f] = first.id;
  }
  if (t.fields.includes("results")) {
    const r = options.results[0];
    if (r && ["explain-result", "troubleshoot-speed", "multi-agent"].includes(t.id)) v.results = r.id;
  }
  return v;
}

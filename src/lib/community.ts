// The Community page's rows: three sources put side by side without mixing them up.
//
// - "community": results people shared from Anvil (the Convex endpoint, docs/COMMUNITY.md).
// - "reported": speeds people published elsewhere, collected in data/builds.json with a link to
//   each source. Anvil did not measure them.
// - "reference": the owner's own runs on the reference PC (data/builds.json rows with origin
//   "reference_pc", written up in docs/RESULTS-exia.md).
//
// Everything here is pure so it can be tested without the page.
import type { BuildTier, CommunityResult } from "./api";
import { ENGINE_NAMES } from "./api";
import { msg, t } from "./i18n";

export type Source = "community" | "reported" | "reference";
export const SOURCES: Source[] = ["community", "reported", "reference"];
export const SOURCE_NAMES: Record<Source, string> = { community: msg("Community"), reported: msg("Reported"), reference: msg("Reference") };
export const SOURCE_HINTS: Record<Source, string> = {
  community: msg("Shared from Anvil by the people who ran them. Not verified."),
  reported: msg("Published elsewhere and collected with a link to each source. Not measured by Anvil."),
  reference: msg("Measured by Anvil on the owner's PC (RTX 5090 32 GB, Ryzen 9 9950X3D, 128 GB)."),
};

export type Verdict = "valid" | "noisy" | "measured" | "verified" | "snippet";
export const VERDICT_NAMES: Record<Verdict, string> = {
  valid: "valid",
  noisy: "noisy",
  measured: "measured",
  verified: msg("source read"),
  snippet: msg("snippet only"),
};

export interface CommunityRow {
  key: string;
  source: Source;
  /** As the submitter or reporter named it. */
  model: string;
  /** Normalized for grouping: the model and its quant ("qwen3.8 27b ud-q4_k_xl"), so a Q4 and a Q8
   *  run never share a group; the model alone when the quant is unknown. */
  modelKey: string;
  /** The model without its quant ("qwen3.8 27b"). */
  baseModel: string;
  /** Quant label (as the engine reported it, from the file name, or from the report), or null. */
  quant: string | null;
  /** Context and slots as shared (community rows only; null when not sent). */
  context: number | null;
  parallel: number | null;
  /** An engine kind ("llamacpp", "lmstudio", ...) or "other". */
  engine: string;
  engineLabel: string;
  /** "RTX 5090", "Apple GPU", "CPU only". */
  gpu: string;
  /** "32 GB GPU", "Apple Silicon, 64 GB", "CPU only, 128 GB RAM". */
  hardwareClass: string;
  hardwareDetail: string;
  /** Suite id, run type id, or "report" for reported rows. */
  run: string;
  runLabel: string;
  /** Requested thinking; "n/a" when unknown (reports). */
  thinking: string;
  /** Observed thinking (off, on, mixed), or null when not recorded. */
  thinkingObserved: string | null;
  decodeTps: number | null;
  prefillTps: number | null;
  /** The shared run's longest prompt supplies the displayed prefill rate. */
  prefillScenario?: string;
  /** Quality check accuracy, 0..1. */
  accuracy: number | null;
  /** Best multi-agent total tok/s and the agent count it came at. */
  agentTps: number | null;
  agentAt: number | null;
  verdict: Verdict;
  /** ISO date or time, or a year or year-month for reports that give no day. */
  date: string;
  sourceUrl: string | null;
  note: string;
  /** The engine contradicted the profile the run was started with: shown, never ranked. */
  unverified?: boolean;
  /** KV cache type as the engine reported it (community rows), or null. */
  kvType?: string | null;
  /** The server found numbers that do not add up (see convex/validate.ts plausibilityFlags). */
  flags?: string[];
  quality?: CommunityResult["quality"];
  agents?: CommunityResult["agents"];
  scenarios?: CommunityResult["scenarios"];
}

const strip = (s: string) => s.replace(/^NVIDIA\s+/i, "").replace(/^GeForce\s+/i, "").replace(/^AMD\s+/i, "").trim();

const QUANT_SUFFIX = /[-_. ](ud[-_])?(i?q\d(_[a-z0-9]+)*|q\d_k(_[a-z]+)?|f16|bf16|fp16|fp8|mxfp4|int4|int8|awq|gptq)$/;

function cleanName(name: string): string {
  let s = name.trim().toLowerCase();
  s = s.slice(s.lastIndexOf("/") + 1);
  return s.replace(/\.gguf$/, "").replace(/-gguf$/, "").replace(/-\d{5}-of-\d{5}$/, "");
}

/** "Qwen3.8-27B-UD-Q4_K_XL.gguf" and "Qwen3.8 27B" both become "qwen3.8 27b". */
export function baseModelKey(name: string): string {
  let s = cleanName(name);
  for (let i = 0; i < 3 && QUANT_SUFFIX.test(s); i++) s = s.replace(QUANT_SUFFIX, "");
  return s.replace(/[-_ ]+/g, " ").trim();
}

/** The quant at the end of a model name ("UD-Q4_K_XL", "MXFP4"), or null. */
export function quantFromName(name: string): string | null {
  const m = QUANT_SUFFIX.exec(cleanName(name));
  return m ? m[0].slice(1).toUpperCase() : null;
}

/** A quant label as an engine or a report wrote it: "MXFP4 (ggml-org GGUF)" becomes "MXFP4". */
export function normalQuant(q: string | null | undefined): string | null {
  const item = (q ?? "").trim().split(/\s+/)[0];
  return item ? item.toUpperCase() : null;
}

/** The key the page groups a model by: the model and its quant. "Qwen3.8-27B-UD-Q4_K_XL.gguf" and
 *  ("Qwen3.8 27B", "UD-Q4_K_XL") both become "qwen3.8 27b ud-q4_k_xl"; the model alone when no
 *  quant is known. */
export function modelKey(name: string, quant?: string | null): string {
  const q = normalQuant(quant) ?? quantFromName(name);
  const base = baseModelKey(name);
  return q ? `${base} ${q.toLowerCase()}` : base;
}

const GPU_PATTERN =
  /(RTX\s?(PRO\s)?\d{4}(\s?(Ti|SUPER))*|GTX\s?\d{3,4}(\sTi)?|RX\s?\d{4}(\s?(XTX|XT|GRE))?|Radeon\s\d{4}S|Arc\s[AB]\d{3}|M\d(\s(Pro|Max|Ultra))?(?=[\s,]|$)|Ryzen AI Max\+?\s?\d{3}|A100|H100|H200|L40S?|P40|MI\d{3}X?)/i;

/** A short GPU name for a community submission. */
export function gpuOf(gpus: string[] | undefined, vramGb: number | undefined): string {
  const g = (gpus ?? []).filter(Boolean);
  if (g.length === 0 || vramGb === 0) return t("CPU only");
  if (/apple/i.test(g[0])) return "Apple GPU";
  const names = g.map(strip);
  const same = names.every((n) => n === names[0]);
  return same && names.length > 1 ? `${names.length}x ${names[0]}` : names[0];
}

const GPU_BUCKETS = [4, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64, 80, 96, 128, 192];

/** The memory class of a GPU budget, matching the build tiers ("32 GB GPU"). */
export function gpuClass(vramGb: number): string {
  const fit = GPU_BUCKETS.filter((b) => b <= vramGb * 1.05);
  return `${fit.length ? fit[fit.length - 1] : Math.round(vramGb)} GB GPU`;
}

function hardwareClassOf(r: CommunityResult): string {
  const h = r.hardware;
  if (!h) return "unknown";
  const gpus = h.gpus ?? [];
  if (gpus.length === 0 || h.vram_gb === 0) return t("CPU only, {ram_gb} GB RAM", { ram_gb: h.ram_gb });
  if (gpus.some((g) => /apple/i.test(g))) return t("Apple Silicon, {ram_gb} GB", { ram_gb: h.ram_gb });
  return gpuClass(h.vram_gb);
}

/** Map an engine as reporters wrote it ("llama.cpp llama-bench (Vulkan)") to an engine kind. */
export function engineKindOf(text: string): string {
  const item = text.toLowerCase();
  if (item.includes("lm studio")) return "lmstudio";
  if (item.startsWith("ollama")) return "ollama";
  if (item.includes("llama.cpp")) return "llamacpp";
  if (item.includes("strata")) return "strata";
  return "other";
}

export const engineName = (kind: string): string => ENGINE_NAMES[kind as keyof typeof ENGINE_NAMES] ?? kind;

const RUN_NAMES: Record<string, string> = {
  quick: msg("Quick suite"),
  standard: msg("Standard suite"),
  deep: msg("Deep suite"),
  "parallel-sweep": msg("Parallel sweep"),
  quality: msg("Quality check"),
  "multi-agent": "Multi-agent",
  report: msg("Reported test"),
};

export function runLabel(run: string): string {
  return t(RUN_NAMES[run] ?? run);
}

/** Keep the server's code alongside its meaning so a contributor can trace the check. */
function flagNote(flag: string): string {
  const [check, id] = flag.split(":");
  if (!id) return flag;
  switch (check) {
    case "few_runs":
      return t("Fewer than 3 successful requests in {id} ({flag})", { id, flag });
    case "ttft_implausible":
      return t("The first token in {id} arrived sooner than the reported prompt speed suggests ({flag})", { id, flag });
    case "aggregate_implausible":
      return t("Total throughput in {id} exceeds what the individual request speeds suggest ({flag})", { id, flag });
    default:
      return flag;
  }
}

/** One shared result as a row. v1 rows have no run type, observed thinking or summaries. */
export function fromCommunity(r: CommunityResult): CommunityRow {
  const runType = r.runType ?? "suite";
  const run = runType === "quality" ? "quality" : runType === "multi-agent" ? "multi-agent" : r.suite;
  const best = r.agents?.levels?.length ? r.agents.levels.reduce((a, b) => (b.aggregate_tps > a.aggregate_tps ? b : a)) : null;
  const chat = r.scenarios?.find((s) => s.id === "chat");
  const prefill = r.scenarios?.filter((s) => s.prompt_tokens >= 1024).sort((a, b) => b.prompt_tokens - a.prompt_tokens)[0];
  const h = r.hardware;
  const quant = normalQuant(r.quant) ?? quantFromName(r.model);
  return {
    key: `c:${r._id}`,
    source: "community",
    model: r.model,
    modelKey: modelKey(r.model, quant),
    baseModel: baseModelKey(r.model),
    quant,
    context: r.context ?? null,
    parallel: r.parallel ?? null,
    engine: r.engine,
    engineLabel: `${engineName(r.engine)}${r.engineVersion ? ` ${r.engineVersion}` : ""}`,
    gpu: gpuOf(h?.gpus, h?.vram_gb),
    hardwareClass: hardwareClassOf(r),
    hardwareDetail: h ? [h.cpu, `${h.ram_gb} GB RAM`, h.vram_gb ? `${h.vram_gb} GB VRAM` : null].filter(Boolean).join(" · ") : "",
    run,
    runLabel: runLabel(run),
    thinking: r.thinking,
    thinkingObserved: r.thinkingObserved ?? null,
    decodeTps: r.chatDecodeTps ?? chat?.decode_tps ?? null,
    prefillTps: prefill ? prefill.prefill_tps : null,
    prefillScenario: prefill?.id,
    accuracy: r.quality ? r.quality.accuracy : null,
    agentTps: best ? best.aggregate_tps : null,
    agentAt: best ? best.agents : null,
    verdict: r.validity === "valid" ? "valid" : "noisy",
    date: r.createdAt,
    sourceUrl: null,
    note: [
      r.quality ? t("{passed} of {questions} right", { passed: r.quality.passed, questions: r.quality.questions }) : "",
      r.settingsNotVerified ? r.settingsMismatch?.length ? t("Settings not verified ({settingsMismatch} differed): not ranked", { settingsMismatch: r.settingsMismatch.join(", ") }) : t("Settings not verified: not ranked") : "",
      ...(r.flags ?? []).map(flagNote),
    ].filter(Boolean).join(". "),
    unverified: r.settingsNotVerified === true,
    kvType: r.kvType ?? null,
    flags: r.flags ?? [],
    quality: r.quality,
    agents: r.agents,
    scenarios: r.scenarios,
  };
}

function reportGpu(setup: string, tier: BuildTier): string {
  if (tier.kind === "cpu") return t("CPU only");
  const m = setup.match(GPU_PATTERN);
  if (!m) return tier.name;
  const name = m[0].replace(/\s+/g, " ").trim();
  const multi = setup.match(/(\d)x\s/);
  return tier.kind === "multi_gpu" && multi ? `${multi[1]}x ${name}` : name;
}

/** Reported and reference rows from data/builds.json (every tier). */
export function fromBuilds(tiers: BuildTier[]): CommunityRow[] {
  const rows: CommunityRow[] = [];
  for (const item of tiers) {
    item.reports.forEach((r, i) => {
      const reference = r.origin === "reference_pc";
      const thinking = /thinking (off|on)/i.exec(r.test)?.[1]?.toLowerCase() ?? "n/a";
      // A named setting alone says nothing about how the model responded.
      const observed = /observed (off|on|mixed)\b/i.exec(r.test)?.[1]?.toLowerCase();
      const kind = engineKindOf(r.engine);
      const quant = normalQuant(r.quant);
      rows.push({
        key: `b:${item.id}:${i}`,
        source: reference ? "reference" : "reported",
        model: r.quant ? `${r.model} ${r.quant.split(" ")[0]}` : r.model,
        modelKey: modelKey(r.hub_id ?? r.model, quant),
        baseModel: baseModelKey(r.hub_id ?? r.model),
        quant,
        context: r.context ?? null,
        parallel: null,
        engine: kind,
        engineLabel: r.engine,
        gpu: reportGpu(r.setup, item),
        hardwareClass: item.kind === "gpu" ? gpuClass(item.memory_gb) : item.name,
        hardwareDetail: r.setup,
        run: reference && /standard suite/i.test(r.test) ? "standard" : reference && /quality/i.test(r.test) ? "quality" : "report",
        runLabel: r.test,
        thinking,
        thinkingObserved: reference ? observed ?? null : null,
        decodeTps: r.decode_tps,
        prefillTps: r.prefill_tps,
        accuracy: null,
        agentTps: null,
        agentAt: null,
        verdict: reference ? "measured" : r.verified ? "verified" : "snippet",
        date: r.date,
        sourceUrl: r.source_url,
        note: [r.flags ? `flags ${r.flags}` : "", r.note].filter(Boolean).join(". "),
      });
    });
  }
  return rows;
}

export function sourceSite(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// ---- Filtering, grouping, sorting ----

export interface Filters {
  sources: Source[];
  /** Part of the model name, any case. */
  model: string;
  engine: string;
  /** "gpu:<name>" or "class:<name>" or "". */
  hardware: string;
  /** Suite, run type, or "report". */
  run: string;
  /** "off", "on", "mixed", "unknown" or "". */
  thinking: string;
  /** Days back, 0 for any time. */
  days: number;
  verdict: string;
}

export const NO_FILTERS: Filters = { sources: [...SOURCES], model: "", engine: "", hardware: "", run: "", thinking: "", days: 0, verdict: "" };

/** Keep requests and observations distinct in group headers and row details. */
export function thinkingSummary(r: CommunityRow): string {
  if (r.thinking === "n/a") return r.thinkingObserved ? t("request unknown, seen {thinkingObserved}", { thinkingObserved: t(r.thinkingObserved) }) : t("not reported");
  const observation = r.thinkingObserved ? `seen ${r.thinkingObserved}` : t("observation unavailable");
  return `requested ${r.thinking}, ${observation}`;
}

/** Reports may give only a year or a month: count them from the end of that period. */
export function dateValue(d: string): number {
  if (/^\d{4}$/.test(d)) return Date.parse(`${d}-12-31`);
  if (/^\d{4}-\d{2}$/.test(d)) return Date.parse(`${d}-28`);
  return Date.parse(d);
}

export function applyFilters(rows: CommunityRow[], f: Filters, now: number): CommunityRow[] {
  const model = f.model.trim().toLowerCase();
  return rows.filter((r) => {
    if (!f.sources.includes(r.source)) return false;
    if (model && !r.model.toLowerCase().includes(model) && !r.modelKey.includes(model)) return false;
    if (f.engine && r.engine !== f.engine) return false;
    if (f.hardware.startsWith("gpu:") && r.gpu !== f.hardware.slice(4)) return false;
    if (f.hardware.startsWith("class:") && r.hardwareClass !== f.hardware.slice(6)) return false;
    if (f.run && r.run !== f.run) return false;
    // The server also returns requests when observation is missing. This filter is observation only.
    if (f.thinking && (r.thinkingObserved ?? "unknown") !== f.thinking) return false;
    if (f.days > 0) {
      const item = dateValue(r.date);
      if (!Number.isFinite(item) || item < now - f.days * 86400000) return false;
    }
    if (f.verdict && r.verdict !== f.verdict) return false;
    return true;
  });
}

/** Query parameters for a server that filters (convex/filters.ts); older servers ignore them. */
export function serverFilters(f: Filters, now: number): Record<string, string> {
  const q: Record<string, string> = {};
  if (f.engine && f.engine !== "other") q.engine = f.engine;
  if (f.run === "quality" || f.run === "multi-agent") q.run_type = f.run;
  else if (["quick", "standard", "deep", "parallel-sweep"].includes(f.run)) q.suite = f.run;
  if (["off", "on", "mixed"].includes(f.thinking)) q.thinking = f.thinking;
  if (f.verdict === "valid" || f.verdict === "noisy") q.validity = f.verdict;
  if (f.hardware.startsWith("gpu:") && ![t("CPU only"), "Apple GPU"].includes(f.hardware.slice(4))) q.gpu = f.hardware.slice(4).replace(/^\dx /, "");
  if (f.days > 0) q.since = new Date(now - f.days * 86400000).toISOString().slice(0, 10);
  return q;
}

export type SortKey = "decode" | "prefill" | "accuracy" | "agents" | "date" | "model";
export const SORT_NAMES: Record<SortKey, string> = {
  decode: msg("Decode tok/s"),
  prefill: msg("Prefill tok/s"),
  accuracy: msg("Quality accuracy"),
  agents: msg("Multi-agent tok/s"),
  date: msg("Newest"),
  model: msg("Model name"),
};

/** The reported number, including values kept for inspection after a server warning. */
export function metric(r: CommunityRow, key: SortKey): number | null {
  switch (key) {
    case "decode":
      return r.decodeTps;
    case "prefill":
      return r.prefillTps;
    case "accuracy":
      return r.accuracy != null ? r.accuracy * 100 : null;
    case "agents":
      return r.agentTps;
    case "date": {
      const item = dateValue(r.date);
      return Number.isFinite(item) ? item : null;
    }
    default:
      return null;
  }
}

/** A server flag names a scenario. Keep unrelated scenarios eligible for ranks and charts. */
export function rankableMetric(r: CommunityRow, key: SortKey): number | null {
  const scenario = key === "decode" ? "chat" : key === "prefill" ? r.prefillScenario : undefined;
  if (scenario && r.flags?.some((flag) => flag.endsWith(`:${scenario}`))) return null;
  if (key === "accuracy" && r.quality?.errors) return null;
  if (key === "agents" && r.agents?.levels.some(l => l.agents === r.agentAt && (l.errors || l.timeouts))) return null;
  if (scenario && r.scenarios?.some(s => s.id === scenario && (!s.n || s.errors || s.ended_early))) return null;
  return metric(r, key);
}

/** Highest first, then missing or flagged measurements. Model names sort A to Z. */
export function sortRows(rows: CommunityRow[], key: SortKey): CommunityRow[] {
  const out = [...rows];
  if (key === "model") return out.sort((a, b) => a.modelKey.localeCompare(b.modelKey) || a.model.localeCompare(b.model));
  return out.sort((a, b) => {
    const x = rankableMetric(a, key);
    const y = rankableMetric(b, key);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return y - x;
  });
}

export type GroupKey = "like" | "none" | "model" | "gpu" | "class" | "engine";
export const GROUP_NAMES: Record<GroupKey, string> = {
  like: msg("Like for like"),
  none: msg("No grouping (by source)"),
  model: msg("Model and quant"),
  gpu: msg("GPU model"),
  class: msg("Memory class"),
  engine: msg("Engine"),
};

export interface Group {
  key: string;
  label: string;
  /** A line under the label: engine, run and thinking of a like-for-like group. */
  detail?: string;
  /** Rows can be ranked against each other: same model, quant, engine, run and thinking. */
  ranked?: boolean;
  rows: CommunityRow[];
}

/** Compare both the request and the response. Legacy requests can only match other requests
 *  without observations. Mixed runs omit how often the model thought, so never rank them. */
export function likeKey(r: CommunityRow): string {
  const explicit = r.thinking === "off" || r.thinking === "on";
  const observed = r.thinkingObserved === "off" || r.thinkingObserved === "on";
  const comparable = observed ? explicit || r.thinking === "default" : explicit && r.thinkingObserved == null;
  if (r.run === "report" || r.unverified || !comparable) return `alone:${r.key}`;
  const script = r.quality ? [r.quality.version, r.quality.questions]
    : r.agents ? [r.agents.turns, r.agents.system_tokens, r.agents.levels.map(l => l.agents), r.agentAt]
    : r.scenarios?.map(s => [s.id, s.concurrency, s.prompt_tokens, s.max_tokens]);
  return JSON.stringify([r.modelKey, r.engine, r.run, r.thinking, r.thinkingObserved, (r.kvType ?? "").toLowerCase(), r.parallel, r.context, script]);
}

/** Rows whose value is more than 3 times the group's median: marked "outlier" and left out of
 *  the chart's scale, so one forged or broken row cannot squash every honest bar. */
export function outliers(values: (number | null)[]): boolean[] {
  const v = values.filter((x): x is number => x != null && x > 0).sort((a, b) => a - b);
  if (v.length < 3) return values.map(() => false);
  const mid = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return values.map((x) => x != null && mid > 0 && x > 3 * mid);
}

const runText = (r: CommunityRow) => (r.source === "community" ? runLabel(r.run) : r.runLabel);

export const UNMATCHED_LABEL = msg("Nothing to compare with");
export const UNMATCHED_HINT =
  msg("These rows have no eligible match. Published tests, settings mismatches and mixed thinking stay unranked.");

function orderGroups(groups: Group[], sort: SortKey): Group[] {
  if (sort === "model") return groups.sort((a, b) => a.label.localeCompare(b.label));
  return groups.sort((a, b) => {
    const x = rankableMetric(a.rows[0], sort);
    const y = rankableMetric(b.rows[0], sort);
    if (x == null && y == null) return b.rows.length - a.rows.length;
    if (x == null) return 1;
    if (y == null) return -1;
    return y - x;
  });
}

/** Groups in order of their best row under the current sort (largest groups first for names).
 *  "like" makes one ranked group per comparable set and puts every row that has no match in a
 *  last, unranked group sorted by name. */
export function groupRows(rows: CommunityRow[], by: GroupKey, sort: SortKey): Group[] {
  const sorted = sortRows(rows, sort);
  if (by === "none") return [{ key: "all", label: t("All results"), rows: sorted }];
  const map = new Map<string, Group>();
  for (const r of sorted) {
    if (by === "like") {
      const k = likeKey(r);
      const g = map.get(k) ?? {
        key: k,
        label: `${r.baseModel} ${r.quant ?? "(quant unknown)"}`,
        detail: t("{engine}, {r}, thinking {r2}", { engine: engineName(r.engine), r: runText(r), r2: thinkingSummary(r) }),
        ranked: true,
        rows: [],
      };
      g.rows.push(r);
      map.set(k, g);
      continue;
    }
    const k = by === "model" ? r.modelKey : by === "gpu" ? r.gpu : by === "class" ? r.hardwareClass : r.engine;
    const label = by === "engine" ? (k === "other" ? t("Other engines") : engineName(k)) : by === "model" ? `${r.baseModel} ${r.quant ?? "(quant unknown)"}` : k;
    const g = map.get(k) ?? { key: k, label, rows: [] };
    g.rows.push(r);
    map.set(k, g);
  }
  const groups = [...map.values()];
  if (by !== "like") return orderGroups(groups, sort);
  // Keep the metric order within each set. An unranked speed should never head the group.
  const order = (r: CommunityRow) => {
    if (sort !== "model" && rankableMetric(r, sort) == null) return 2;
    return r.verdict === "noisy" ? 1 : 0;
  };
  for (const g of groups) g.rows.sort((a, b) => order(a) - order(b));
  const ranked = orderGroups(groups.filter((g) => g.rows.length > 1), sort);
  const alone = groups.filter((g) => g.rows.length === 1).flatMap((g) => g.rows);
  if (alone.length === 0) return ranked;
  return [...ranked, { key: "unmatched", label: t(UNMATCHED_LABEL), detail: t(UNMATCHED_HINT), ranked: false, rows: sortRows(alone, sort === "date" ? "date" : "model") }];
}

/** A rank needs at least two eligible measurements of the selected metric. */
export function ranks(group: Group, sort: SortKey): (number | null)[] {
  if (!group.ranked || sort === "date" || sort === "model") return group.rows.map(() => null);
  let n = 0;
  const places = group.rows.map((r) => (rankableMetric(r, sort) == null ? null : ++n));
  return n >= 2 ? places : group.rows.map(() => null);
}

/** Options for a filter select: distinct values with counts, most common first. */
export function optionsOf(rows: CommunityRow[], pick: (r: CommunityRow) => string, selected = ""): { value: string; count: number }[] {
  const m = new Map<string, number>();
  if (selected) m.set(selected, 0);
  for (const r of rows) m.set(pick(r), (m.get(pick(r)) ?? 0) + 1);
  return [...m.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

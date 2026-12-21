// Validation of a shared benchmark result ("anvil-share/1" or "anvil-share/2"). Pure: no Convex
// imports, so it runs in vitest and in the Convex runtime alike. Every rule here is a guard
// against garbage or abuse, since anyone can call the public endpoint.
//
// Version 1 carries speed scenarios only. Version 2 adds the run type, the observed thinking
// state, a quality check summary and multi-agent levels; version 1 bodies are still accepted
// unchanged, so older apps keep working.

/** Every engine kind the app knows (anvil-core `EngineKind::ALL`, serde names). A Rust test
 *  (share.rs `convex_accepts_every_engine_kind`) fails when the app gains a kind missing here. */
export const ENGINES = [
  "lmstudio", "llamacpp", "ollama", "strata", "koboldcpp", "llamafile", "llamaswap", "mlxlm", "vllm", "sglang",
  "tabbyapi", "textgen", "jan", "localai", "lemonade", "gpt4all", "msty", "basalt", "mistralrs", "dmr", "magnitude", "openai",
] as const;
export const SUITES = ["quick", "standard", "deep"] as const;
export const THINKING = ["off", "on", "default"] as const;
export const VALIDITY = ["valid", "noisy"] as const;
export const SCHEMAS = ["anvil-share/1", "anvil-share/2"] as const;
/** v2 also accepts the suite ids of the other run types (quality: "anvil-quality/<n>"). */
export const SUITES_V2 = [...SUITES, "parallel-sweep", "multi-agent"] as const;
export const QUALITY_SUITE = /^anvil-quality\/\d{1,3}$/;
export const RUN_TYPES = ["suite", "thinking-pair", "parallel-sweep", "quality", "multi-agent"] as const;
export const THINKING_OBSERVED = ["off", "on", "mixed"] as const;

export interface SharedQuality {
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
}

export interface SharedAgentLevel {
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
}

export interface SharedAgents {
  turns: number;
  system_tokens: number;
  levels: SharedAgentLevel[];
}

export interface SharedScenario {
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
  /** Extra (0.6.2): median output tokens per request; absent when not sent. */
  output_tokens?: number;
  /** Extra (0.6.2): requests that stopped under 80% of a fixed output target. */
  ended_early?: number;
}

export interface SharedHardware {
  os: string;
  cpu: string;
  ram_gb: number;
  gpus: string[];
  vram_gb: number;
}

export interface Submission {
  schema: (typeof SCHEMAS)[number];
  install_id: string;
  result_id: string;
  created_at: string;
  anvil_version: string;
  engine: (typeof ENGINES)[number];
  engine_version: string | null;
  model: string;
  /** quick, standard or deep in v1; v2 adds parallel-sweep, multi-agent and anvil-quality/<n>. */
  suite: string;
  thinking: (typeof THINKING)[number];
  context: number | null;
  parallel: number | null;
  hardware: SharedHardware;
  validity: (typeof VALIDITY)[number];
  scenarios: SharedScenario[];
  /** v1 bodies are stored as "suite". */
  run_type: (typeof RUN_TYPES)[number];
  thinking_observed: (typeof THINKING_OBSERVED)[number] | null;
  quality: SharedQuality | null;
  agents: SharedAgents | null;
  /** v2, optional: quantization label (Q4_K_M, UD-Q4_K_XL); null when unknown. */
  quant: string | null;
  /** v2, optional: KV cache type (f16, q8_0); null when unknown. */
  kv_type: string | null;
  /** Extra (0.6.2): the engine contradicted the profile the run was started with. Such rows
   *  are never ranked against others. */
  settings_not_verified: boolean;
  /** Extra (0.6.2): which settings differed ("slots", "context", ...). */
  settings_mismatch: string[];
  /** Server-computed plausibility flags (see plausibilityFlags). */
  flags: string[];
}

export type Validation = { ok: true; value: Submission } | { ok: false; errors: string[] };

/**
 * Validate an untrusted parsed JSON body. `now` is milliseconds since the epoch.
 *
 * Collect every problem (do not stop at the first) as "<path>: <problem>" strings, e.g.
 * "model: must be a string of 1 to 200 characters", "scenarios[0].decode_tps: must be a number
 * between 0 and 5000". On success return the value with only the known fields (drop extras).
 *
 * Rules:
 * - body must be a plain object, else errors = ["body: must be a JSON object"].
 * - schema === "anvil-share/1".
 * - install_id: UUID text, 36 chars, hex and dashes in 8-4-4-4-12 form (case-insensitive).
 * - result_id: 1..80 chars of [A-Za-z0-9._-].
 * - created_at: string that Date.parse accepts, not more than 10 minutes after `now`, and not
 *   more than 365 days before it.
 * - anvil_version: 1..20 chars of [0-9A-Za-z.+-].
 * - engine in ENGINES; suite in SUITES; thinking in THINKING.
 * - validity in VALIDITY (an "invalid" result gets "validity: only valid or noisy results can be shared").
 * - engine_version: null or a string of 1..80 chars.
 * - model: string of 1..200 chars, and must not look like a file path: reject if it contains
 *   a backslash, starts with "/" or "~", or matches /^[A-Za-z]:/ ("model: must be a model name, not a path").
 * - context: null or an integer 1..4194304; parallel: null or an integer 1..64.
 * - hardware: object; os and cpu strings of 1..120 chars; ram_gb number 0..8192; vram_gb number
 *   0..4096; gpus array of 0..8 strings each 1..120 chars.
 * - scenarios: array of 1..12 objects; each: id 1..40 chars of [a-z0-9-]; concurrency integer
 *   1..64; prompt_tokens integer 1..1048576; max_tokens integer 1..65536; n integer 1..1000;
 *   ttft_s number 0..600; prefill_tps number 0..1000000; decode_tps number 0..5000;
 *   decode_cv number 0..10; aggregate_tps number 0..20000; errors integer 0..1000.
 *   Scenario ids must be unique ("scenarios: duplicate id '<id>'").
 *
 * Version 2 ("anvil-share/2") differs as follows:
 * - suite may also be parallel-sweep, multi-agent or anvil-quality/<n>.
 * - scenarios may be empty (0..12) when quality or agents carry the result.
 * - run_type in RUN_TYPES; thinking_observed null or in THINKING_OBSERVED.
 * - quality: null or { version "anvil-quality/<n>", questions integer 1..1000, passed integer
 *   0..questions, accuracy 0..1 and equal to passed / questions (within 0.001), by_category of
 *   at most 20 keys [a-z0-9-] each { passed <= total, integers }, total_s 0..86400,
 *   mean_latency_s 0..3600, output_tokens integer 0..100000000, output_tps 0..5000, errors
 *   integer 0..questions }.
 * - agents: null or { turns integer 1..100, system_tokens integer 0..1048576, levels: 1..8
 *   objects with unique agents (integer 1..64), wall_s 0..86400, output_tokens integer
 *   0..100000000, aggregate_tps 0..20000, latency_p50_s / latency_p95_s / ttft_p50_s 0..3600,
 *   fairness 0..1000, errors and timeouts integers 0..100000, cache_reuse_pct null or 0..100 }.
 * - consistency: run_type quality needs quality (and no agents); multi-agent needs agents (and
 *   no quality); the other run types need at least one scenario and neither summary.
 * - "number" means a finite JS number (not NaN/Infinity, not a string). "integer" additionally
 *   Number.isInteger.
 */
export function validateSubmission(body: unknown, now: number): Validation {
  const errors: string[] = [];

  // Helper to push error and return undefined/null appropriately
  const err = (path: string, msg: string) => {
    errors.push(`${path}: ${msg}`);
    return undefined;
  };

  // Helper for strings
  const str = (path: string, value: unknown, min?: number, max?: number, pattern?: RegExp): string | undefined => {
    if (typeof value !== "string") {
      err(path, "must be a string");
      return undefined;
    }
    if (HIDDEN_CHARS.test(value)) {
      err(path, "must not contain control or text-direction characters");
      return undefined;
    }
    if (min !== undefined && value.length < min) {
      err(path, `must be a string of ${min} to ${max ?? Infinity} characters`);
      return undefined;
    }
    if (max !== undefined && value.length > max) {
      err(path, `must be a string of ${min ?? 0} to ${max} characters`);
      return undefined;
    }
    if (pattern && !pattern.test(value)) {
      err(path, "invalid format");
      return undefined;
    }
    return value;
  };

  // Helper for numbers
  const num = (path: string, value: unknown, min?: number, max?: number, integer?: boolean): number | undefined => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      err(path, "must be a number");
      return undefined;
    }
    if (integer && !Number.isInteger(value)) {
      err(path, "must be an integer");
      return undefined;
    }
    if (min !== undefined && value < min) {
      err(path, `must be between ${min} and ${max}`);
      return undefined;
    }
    if (max !== undefined && value > max) {
      err(path, `must be between ${min} and ${max}`);
      return undefined;
    }
    return value;
  };

  // Helper for nullable strings
  const nstr = (path: string, value: unknown, min?: number, max?: number, pattern?: RegExp): string | null => {
    if (value === null) return null;
    const s = str(path, value, min, max, pattern);
    return s ?? null;
  };

  // Helper for nullable numbers
  const nnum = (path: string, value: unknown, min?: number, max?: number, integer?: boolean): number | null => {
    if (value === null) return null;
    const n = num(path, value, min, max, integer);
    return n ?? null;
  };

  // 1. Body must be a plain object
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    errors.push("body: must be a JSON object");
    return { ok: false, errors };
  }

  const obj = body as Record<string, unknown>;

  // 2. schema
  const schema = typeof obj.schema === "string" ? obj.schema : undefined;
  if (!SCHEMAS.includes(schema as any)) {
    err("schema", 'must be "anvil-share/1" or "anvil-share/2"');
  }
  const v2 = schema === "anvil-share/2";

  // 3. install_id: UUID text, 36 chars, hex and dashes in 8-4-4-4-12 form
  const uuidPattern = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  const install_id = str("install_id", obj.install_id, 36, 36, uuidPattern);

  // 4. result_id: 1..80 chars of [A-Za-z0-9._-]
  const resultIdPattern = /^[A-Za-z0-9._-]+$/;
  const result_id = str("result_id", obj.result_id, 1, 80, resultIdPattern);

  // 5. created_at: string that Date.parse accepts, not more than 10 minutes after `now`, and not more than 365 days before it.
  let created_at: string | undefined;
  if (typeof obj.created_at === "string") {
    const parsed = Date.parse(obj.created_at);
    if (!Number.isFinite(parsed)) {
      err("created_at", "must be a valid date string");
    } else {
      const diffMs = parsed - now;
      const tenMinutes = 10 * 60 * 1000;
      const oneYear = 365 * 24 * 60 * 60 * 1000;
      if (diffMs > tenMinutes) {
        err("created_at", "must not be more than 10 minutes in the future");
      } else if (diffMs < -oneYear) {
        err("created_at", "must not be more than 365 days in the past");
      } else {
        created_at = obj.created_at;
      }
    }
  } else {
    err("created_at", "must be a string");
  }

  // 6. anvil_version: 1..20 chars of [0-9A-Za-z.+-]
  const anvilVersionPattern = /^[0-9A-Za-z.+-]+$/;
  const anvil_version = str("anvil_version", obj.anvil_version, 1, 20, anvilVersionPattern);

  // 7. engine in ENGINES
  let engine: (typeof ENGINES)[number] | undefined;
  if (ENGINES.includes(obj.engine as any)) {
    engine = obj.engine as (typeof ENGINES)[number];
  } else {
    err("engine", `must be one of ${ENGINES.join(", ")}`);
  }

  // 8. suite in SUITES
  let suite: string | undefined;
  if (SUITES.includes(obj.suite as any)) {
    suite = obj.suite as string;
  } else if (v2 && typeof obj.suite === "string" && (SUITES_V2.includes(obj.suite as any) || QUALITY_SUITE.test(obj.suite))) {
    suite = obj.suite;
  } else {
    err("suite", `must be one of ${(v2 ? [...SUITES_V2, "anvil-quality/<n>"] : SUITES).join(", ")}`);
  }

  // 9. thinking in THINKING
  let thinking: (typeof THINKING)[number] | undefined;
  if (THINKING.includes(obj.thinking as any)) {
    thinking = obj.thinking as (typeof THINKING)[number];
  } else {
    err("thinking", `must be one of ${THINKING.join(", ")}`);
  }

  // 10. validity in VALIDITY
  let validity: (typeof VALIDITY)[number] | undefined;
  if (VALIDITY.includes(obj.validity as any)) {
    validity = obj.validity as (typeof VALIDITY)[number];
  } else {
    err("validity", `must be one of ${VALIDITY.join(", ")}`);
  }

  if (obj.validity === "invalid") {
    errors.push("validity: only valid or noisy results can be shared");
  }

  // 11. engine_version: null or a string of 1..80 chars
  const engine_version = nstr("engine_version", obj.engine_version, 1, 80);

  // 12. model: string of 1..200 chars, and must not look like a file path
  let model: string | undefined;
  if (typeof obj.model === "string") {
    const lenOk = obj.model.length >= 1 && obj.model.length <= 200;
    const isPath = obj.model.includes("\\") || 
                   obj.model.startsWith("/") || 
                   obj.model.startsWith("~") || 
                   /^[A-Za-z]:/.test(obj.model);
    
    if (!lenOk) {
      err("model", "must be a string of 1 to 200 characters");
    } else if (isPath) {
      err("model", "must be a model name, not a path");
    } else if (HIDDEN_CHARS.test(obj.model)) {
      err("model", "must not contain control or text-direction characters");
    } else if (obj.model.includes("://")) {
      err("model", "must be a model name, not a link");
    } else {
      model = obj.model;
    }
  } else {
    err("model", "must be a string");
  }

  // 13. context: null or an integer 1..4194304
  const context = nnum("context", obj.context, 1, 4194304, true);

  // 14. parallel: null or an integer 1..64
  const parallel = nnum("parallel", obj.parallel, 1, 64, true);

  // 15. hardware: object
  let hardware: SharedHardware | undefined;
  if (obj.hardware && typeof obj.hardware === "object" && !Array.isArray(obj.hardware)) {
    const hw = obj.hardware as Record<string, unknown>;
    
    const os = str("hardware.os", hw.os, 1, 120);
    const cpu = str("hardware.cpu", hw.cpu, 1, 120);
    const ram_gb = num("hardware.ram_gb", hw.ram_gb, 0, 8192);
    const vram_gb = num("hardware.vram_gb", hw.vram_gb, 0, 4096);

    let gpus: string[] | undefined;
    if (Array.isArray(hw.gpus)) {
      const validGpus: string[] = [];
      let gpuOk = true;
      for (let i = 0; i < hw.gpus.length; i++) {
        const g = str(`hardware.gpus[${i}]`, hw.gpus[i], 1, 120);
        if (g !== undefined && g.includes("://")) err(`hardware.gpus[${i}]`, "must be a GPU name, not a link");
        if (g === undefined) {
          gpuOk = false;
        } else {
          validGpus.push(g);
        }
      }
      if (gpuOk && hw.gpus.length >= 0 && hw.gpus.length <= 8) {
        gpus = validGpus;
      } else if (!gpuOk) {
        // Errors already pushed for individual GPUs
      } else {
        err("hardware.gpus", "must be an array of 0 to 8 strings");
      }
    } else {
      err("hardware.gpus", "must be an array");
    }

    if (os !== undefined && cpu !== undefined && ram_gb !== undefined && vram_gb !== undefined && gpus !== undefined) {
      hardware = { os, cpu, ram_gb, gpus, vram_gb };
    }
  } else {
    err("hardware", "must be a JSON object");
  }

  // 16. scenarios: array of 1..12 objects
  let scenarios: SharedScenario[] | undefined;
  if (Array.isArray(obj.scenarios)) {
    const validScenarios: SharedScenario[] = [];
    const seenIds = new Set<string>();
    let scenarioOk = true;

    for (let i = 0; i < obj.scenarios.length; i++) {
      const sc = obj.scenarios[i];
      if (!sc || typeof sc !== "object" || Array.isArray(sc)) {
        err(`scenarios[${i}]`, "must be a JSON object");
        scenarioOk = false;
        continue;
      }

      const s = sc as Record<string, unknown>;
      
      // id: 1..40 chars of [a-z0-9-]
      const idPattern = /^[a-z0-9-]+$/;
      const id = str(`scenarios[${i}].id`, s.id, 1, 40, idPattern);
      
      // Check for duplicate BEFORE adding to seenIds
      if (id !== undefined && seenIds.has(id)) {
        err("scenarios", `duplicate id '${id}'`);
        scenarioOk = false;
      }

      const concurrency = num(`scenarios[${i}].concurrency`, s.concurrency, 1, 64, true);
      const prompt_tokens = num(`scenarios[${i}].prompt_tokens`, s.prompt_tokens, 1, 1048576, true);
      const max_tokens = num(`scenarios[${i}].max_tokens`, s.max_tokens, 1, 65536, true);
      const n = num(`scenarios[${i}].n`, s.n, 1, 1000, true);
      const ttft_s = num(`scenarios[${i}].ttft_s`, s.ttft_s, 0, 600);
      const prefill_tps = num(`scenarios[${i}].prefill_tps`, s.prefill_tps, 0, 1000000);
      const decode_tps = num(`scenarios[${i}].decode_tps`, s.decode_tps, 0, 5000);
      const decode_cv = num(`scenarios[${i}].decode_cv`, s.decode_cv, 0, 10);
      const aggregate_tps = num(`scenarios[${i}].aggregate_tps`, s.aggregate_tps, 0, 20000);
      const errors_count = num(`scenarios[${i}].errors`, s.errors, 0, 1000, true);
      const output_tokens = s.output_tokens === undefined ? undefined : num(`scenarios[${i}].output_tokens`, s.output_tokens, 0, 65536);
      const ended_early = s.ended_early === undefined ? undefined : num(`scenarios[${i}].ended_early`, s.ended_early, 0, 1000, true);

      if (id !== undefined && concurrency !== undefined && prompt_tokens !== undefined && 
          max_tokens !== undefined && n !== undefined && ttft_s !== undefined && 
          prefill_tps !== undefined && decode_tps !== undefined && decode_cv !== undefined && 
          aggregate_tps !== undefined && errors_count !== undefined) {
        
        // Only add if not a duplicate (duplicates already marked scenarioOk = false but we still want to track them)
        validScenarios.push({
          id,
          concurrency,
          prompt_tokens,
          max_tokens,
          n,
          ttft_s,
          prefill_tps,
          decode_tps,
          decode_cv,
          aggregate_tps,
          errors: errors_count,
          ...(output_tokens !== undefined ? { output_tokens } : {}),
          ...(ended_early !== undefined ? { ended_early } : {}),
        });
        
        // Add to seenIds AFTER processing this scenario
        if (!seenIds.has(id)) {
          seenIds.add(id);
        }
      } else {
        scenarioOk = false;
      }
    }

    if (scenarioOk && obj.scenarios.length >= (v2 ? 0 : 1) && obj.scenarios.length <= 12) {
      scenarios = validScenarios;
    } else if (!scenarioOk) {
       // Errors already pushed for individual fields and duplicates
    } else {
       err("scenarios", v2 ? "must be an array of 0 to 12 objects" : "must be an array of 1 to 12 objects");
    }
  } else {
    err("scenarios", "must be an array");
  }

  // 17. Version 2 fields
  let run_type: (typeof RUN_TYPES)[number] = "suite";
  let thinking_observed: (typeof THINKING_OBSERVED)[number] | null = null;
  let quality: SharedQuality | null = null;
  let agents: SharedAgents | null = null;
  let quant: string | null = null;
  let kv_type: string | null = null;
  if (v2) {
    quant = obj.quant === undefined ? null : nstr("quant", obj.quant, 1, 24, /^[A-Za-z0-9_.-]+$/);
    kv_type = obj.kv_type === undefined ? null : nstr("kv_type", obj.kv_type, 1, 12, /^[A-Za-z0-9_]+$/);
    if (RUN_TYPES.includes(obj.run_type as any)) run_type = obj.run_type as (typeof RUN_TYPES)[number];
    else err("run_type", `must be one of ${RUN_TYPES.join(", ")}`);

    if (obj.thinking_observed === null || obj.thinking_observed === undefined) thinking_observed = null;
    else if (THINKING_OBSERVED.includes(obj.thinking_observed as any)) thinking_observed = obj.thinking_observed as (typeof THINKING_OBSERVED)[number];
    else err("thinking_observed", `must be null or one of ${THINKING_OBSERVED.join(", ")}`);

    if (obj.quality !== null && obj.quality !== undefined) quality = validateQuality(obj.quality, err, str, num);
    if (obj.agents !== null && obj.agents !== undefined) agents = validateAgents(obj.agents, err, num);

    const hasQuality = obj.quality !== null && obj.quality !== undefined;
    const hasAgents = obj.agents !== null && obj.agents !== undefined;
    if (run_type === "quality") {
      if (!hasQuality) err("quality", "a quality result needs its quality summary");
      if (hasAgents) err("agents", "a quality result carries no agent levels");
    } else if (run_type === "multi-agent") {
      if (!hasAgents) err("agents", "a multi-agent result needs its agent levels");
      if (hasQuality) err("quality", "a multi-agent result carries no quality summary");
    } else {
      if (hasQuality || hasAgents) err("run_type", `a ${run_type} result carries scenarios only`);
      if (Array.isArray(obj.scenarios) && obj.scenarios.length === 0) err("scenarios", `a ${run_type} result needs at least one scenario`);
    }
  }

  // Extras (0.6.2, any version): whether the engine's settings matched the profile.
  let settings_not_verified = false;
  if (obj.settings_not_verified !== undefined) {
    if (typeof obj.settings_not_verified === "boolean") settings_not_verified = obj.settings_not_verified;
    else err("settings_not_verified", "must be a boolean");
  }
  const settings_mismatch: string[] = [];
  if (obj.settings_mismatch !== undefined) {
    if (!Array.isArray(obj.settings_mismatch) || obj.settings_mismatch.length > 10) err("settings_mismatch", "must be an array of at most 10 setting names");
    else obj.settings_mismatch.forEach((m, i) => {
      const name = str(`settings_mismatch[${i}]`, m, 1, 24, /^[a-z0-9_ -]+$/);
      if (name !== undefined) settings_mismatch.push(name);
    });
  }
  if (settings_mismatch.length > 0) settings_not_verified = true;

  const flags = scenarios ? plausibilityFlags(scenarios, validity === "valid") : [];

  // If there are errors, return them
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  // Build the result object with only known fields
  const value: Submission = {
    schema: v2 ? "anvil-share/2" : "anvil-share/1",
    install_id: install_id!,
    result_id: result_id!,
    created_at: created_at!,
    anvil_version: anvil_version!,
    engine: engine!,
    engine_version: engine_version,
    model: model!,
    suite: suite!,
    thinking: thinking!,
    context,
    parallel,
    hardware: hardware!,
    validity: validity!,
    scenarios: scenarios!,
    run_type,
    thinking_observed,
    quality,
    agents,
    quant,
    kv_type,
    settings_not_verified,
    settings_mismatch,
    flags,
  };

  return { ok: true, value };
}

/** Control characters, and format characters such as right-to-left overrides. */
const HIDDEN_CHARS = /[\p{Cc}\p{Cf}]/u;

/**
 * Numbers that are allowed but do not add up, stored as flags (never refused, so a borderline
 * honest row still arrives): a total throughput above what its requests could produce, a time to
 * first token shorter than reading the prompt at the stated prefill speed allows, and a "valid"
 * scenario with fewer than 3 runs.
 */
export function plausibilityFlags(scenarios: SharedScenario[], valid: boolean): string[] {
  const out: string[] = [];
  for (const s of scenarios) {
    if (s.decode_tps > 0 && s.aggregate_tps > s.concurrency * s.decode_tps * 1.2) out.push(`aggregate_implausible:${s.id}`);
    if (s.prompt_tokens > 0 && s.prefill_tps > 0 && s.ttft_s > 0 && s.ttft_s < (s.prompt_tokens / s.prefill_tps) * 0.5) out.push(`ttft_implausible:${s.id}`);
    if (valid && s.n < 3) out.push(`few_runs:${s.id}`);
  }
  return out.slice(0, 20);
}

type Err = (path: string, msg: string) => undefined;
type Str = (path: string, value: unknown, min?: number, max?: number, pattern?: RegExp) => string | undefined;
type Num = (path: string, value: unknown, min?: number, max?: number, integer?: boolean) => number | undefined;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function validateQuality(raw: unknown, err: Err, str: Str, num: Num): SharedQuality | null {
  if (!isObject(raw)) {
    err("quality", "must be null or a JSON object");
    return null;
  }
  const version = str("quality.version", raw.version, 1, 30, QUALITY_SUITE);
  const questions = num("quality.questions", raw.questions, 1, 1000, true);
  const passed = num("quality.passed", raw.passed, 0, 1000, true);
  const accuracy = num("quality.accuracy", raw.accuracy, 0, 1);
  const total_s = num("quality.total_s", raw.total_s, 0, 86400);
  const mean_latency_s = num("quality.mean_latency_s", raw.mean_latency_s, 0, 3600);
  const output_tokens = num("quality.output_tokens", raw.output_tokens, 0, 100_000_000, true);
  const output_tps = num("quality.output_tps", raw.output_tps, 0, 5000);
  const errors = num("quality.errors", raw.errors, 0, 1000, true);
  if (questions !== undefined && passed !== undefined && passed > questions) err("quality.passed", "must not exceed questions");
  if (questions !== undefined && errors !== undefined && errors > questions) err("quality.errors", "must not exceed questions");
  if (questions !== undefined && passed !== undefined && accuracy !== undefined && Math.abs(accuracy - passed / questions) > 0.001) {
    err("quality.accuracy", "must equal passed / questions");
  }
  const by_category: Record<string, { passed: number; total: number }> = {};
  let catOk = true;
  if (!isObject(raw.by_category)) {
    err("quality.by_category", "must be a JSON object");
    catOk = false;
  } else {
    const keys = Object.keys(raw.by_category);
    if (keys.length > 20) {
      err("quality.by_category", "must have at most 20 categories");
      catOk = false;
    }
    for (const k of keys.slice(0, 20)) {
      if (!/^[a-z0-9-]{1,30}$/.test(k)) {
        err(`quality.by_category`, `bad category name '${k.slice(0, 30)}'`);
        catOk = false;
        continue;
      }
      const c = raw.by_category[k];
      if (!isObject(c)) {
        err(`quality.by_category.${k}`, "must be a JSON object");
        catOk = false;
        continue;
      }
      const p = num(`quality.by_category.${k}.passed`, c.passed, 0, 1000, true);
      const t = num(`quality.by_category.${k}.total`, c.total, 1, 1000, true);
      if (p === undefined || t === undefined) {
        catOk = false;
        continue;
      }
      if (p > t) {
        err(`quality.by_category.${k}.passed`, "must not exceed total");
        catOk = false;
        continue;
      }
      by_category[k] = { passed: p, total: t };
    }
  }
  if (
    version === undefined || questions === undefined || passed === undefined || accuracy === undefined || total_s === undefined ||
    mean_latency_s === undefined || output_tokens === undefined || output_tps === undefined || errors === undefined || !catOk
  ) {
    return null;
  }
  return { version, questions, passed, accuracy, by_category, total_s, mean_latency_s, output_tokens, output_tps, errors };
}

function validateAgents(raw: unknown, err: Err, num: Num): SharedAgents | null {
  if (!isObject(raw)) {
    err("agents", "must be null or a JSON object");
    return null;
  }
  const turns = num("agents.turns", raw.turns, 1, 100, true);
  const system_tokens = num("agents.system_tokens", raw.system_tokens, 0, 1048576, true);
  if (!Array.isArray(raw.levels) || raw.levels.length < 1 || raw.levels.length > 8) {
    err("agents.levels", "must be an array of 1 to 8 objects");
    return null;
  }
  const levels: SharedAgentLevel[] = [];
  const seen = new Set<number>();
  let ok = true;
  raw.levels.forEach((l: unknown, i: number) => {
    const at = `agents.levels[${i}]`;
    if (!isObject(l)) {
      err(at, "must be a JSON object");
      ok = false;
      return;
    }
    const agents = num(`${at}.agents`, l.agents, 1, 64, true);
    if (agents !== undefined && seen.has(agents)) {
      err("agents.levels", `duplicate agent count ${agents}`);
      ok = false;
    }
    if (agents !== undefined) seen.add(agents);
    const lvl = {
      agents,
      wall_s: num(`${at}.wall_s`, l.wall_s, 0, 86400),
      output_tokens: num(`${at}.output_tokens`, l.output_tokens, 0, 100_000_000, true),
      aggregate_tps: num(`${at}.aggregate_tps`, l.aggregate_tps, 0, 20000),
      latency_p50_s: num(`${at}.latency_p50_s`, l.latency_p50_s, 0, 3600),
      latency_p95_s: num(`${at}.latency_p95_s`, l.latency_p95_s, 0, 3600),
      ttft_p50_s: num(`${at}.ttft_p50_s`, l.ttft_p50_s, 0, 3600),
      fairness: num(`${at}.fairness`, l.fairness, 0, 1000),
      errors: num(`${at}.errors`, l.errors, 0, 100000, true),
      timeouts: num(`${at}.timeouts`, l.timeouts, 0, 100000, true),
      cache_reuse_pct: l.cache_reuse_pct === null || l.cache_reuse_pct === undefined ? null : num(`${at}.cache_reuse_pct`, l.cache_reuse_pct, 0, 100),
    };
    if (Object.values(lvl).some((v) => v === undefined)) {
      ok = false;
      return;
    }
    levels.push(lvl as SharedAgentLevel);
  });
  if (turns === undefined || system_tokens === undefined || !ok) return null;
  return { turns, system_tokens, levels };
}

// Validation of a shared benchmark result ("anvil-share/1"). Pure: no Convex imports, so it
// runs in vitest and in the Convex runtime alike. Every rule here is a guard against garbage
// or abuse, since anyone can call the public endpoint.

export const ENGINES = ["strata", "lmstudio", "llamacpp", "ollama", "openai"] as const;
export const SUITES = ["quick", "standard", "deep"] as const;
export const THINKING = ["off", "on", "default"] as const;
export const VALIDITY = ["valid", "noisy"] as const;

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
}

export interface SharedHardware {
  os: string;
  cpu: string;
  ram_gb: number;
  gpus: string[];
  vram_gb: number;
}

export interface Submission {
  schema: "anvil-share/1";
  install_id: string;
  result_id: string;
  created_at: string;
  anvil_version: string;
  engine: (typeof ENGINES)[number];
  engine_version: string | null;
  model: string;
  suite: (typeof SUITES)[number];
  thinking: (typeof THINKING)[number];
  context: number | null;
  parallel: number | null;
  hardware: SharedHardware;
  validity: (typeof VALIDITY)[number];
  scenarios: SharedScenario[];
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
  const schema = str("schema", obj.schema);
  if (schema !== "anvil-share/1") {
    err("schema", 'must be "anvil-share/1"');
  }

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
  let suite: (typeof SUITES)[number] | undefined;
  if (SUITES.includes(obj.suite as any)) {
    suite = obj.suite as (typeof SUITES)[number];
  } else {
    err("suite", `must be one of ${SUITES.join(", ")}`);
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
          errors: errors_count
        });
        
        // Add to seenIds AFTER processing this scenario
        if (!seenIds.has(id)) {
          seenIds.add(id);
        }
      } else {
        scenarioOk = false;
      }
    }

    if (scenarioOk && obj.scenarios.length >= 1 && obj.scenarios.length <= 12) {
      scenarios = validScenarios;
    } else if (!scenarioOk) {
       // Errors already pushed for individual fields and duplicates
    } else {
       err("scenarios", "must be an array of 1 to 12 objects");
    }
  } else {
    err("scenarios", "must be an array");
  }

  // If there are errors, return them
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  // Build the result object with only known fields
  const value: Submission = {
    schema: "anvil-share/1",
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
    scenarios: scenarios!
  };

  return { ok: true, value };
}

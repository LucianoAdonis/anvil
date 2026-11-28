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
  throw new Error("delegated: see validate.test.ts");
}

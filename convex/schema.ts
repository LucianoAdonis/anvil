import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const scenario = v.object({
  id: v.string(),
  concurrency: v.number(),
  prompt_tokens: v.number(),
  max_tokens: v.number(),
  n: v.number(),
  ttft_s: v.number(),
  prefill_tps: v.number(),
  decode_tps: v.number(),
  decode_cv: v.number(),
  aggregate_tps: v.number(),
  errors: v.number(),
  output_tokens: v.optional(v.number()),
  ended_early: v.optional(v.number()),
});

// anvil-share/2 summaries. Optional on the table so rows stored from v1 still validate.
const quality = v.object({
  version: v.string(),
  questions: v.number(),
  passed: v.number(),
  accuracy: v.number(),
  by_category: v.record(v.string(), v.object({ passed: v.number(), total: v.number() })),
  total_s: v.number(),
  mean_latency_s: v.number(),
  output_tokens: v.number(),
  output_tps: v.number(),
  errors: v.number(),
});

const agents = v.object({
  turns: v.number(),
  system_tokens: v.number(),
  levels: v.array(
    v.object({
      agents: v.number(),
      wall_s: v.number(),
      output_tokens: v.number(),
      aggregate_tps: v.number(),
      latency_p50_s: v.number(),
      latency_p95_s: v.number(),
      ttft_p50_s: v.number(),
      fairness: v.number(),
      errors: v.number(),
      timeouts: v.number(),
      cache_reuse_pct: v.union(v.number(), v.null()),
    }),
  ),
});

export default defineSchema({
  // Shared benchmark results. Written only by the Community HTTP endpoint in http.ts.
  results: defineTable({
    installHash: v.string(), // SHA-256 of the install id: never the id itself
    resultId: v.string(),
    receivedAt: v.number(),
    createdAt: v.string(),
    anvilVersion: v.string(),
    engine: v.string(),
    engineVersion: v.union(v.string(), v.null()),
    model: v.string(),
    modelKey: v.string(), // lower-cased model, for grouping
    suite: v.string(),
    thinking: v.string(),
    context: v.union(v.number(), v.null()),
    parallel: v.union(v.number(), v.null()),
    hardware: v.object({
      os: v.string(),
      cpu: v.string(),
      ram_gb: v.number(),
      gpus: v.array(v.string()),
      vram_gb: v.number(),
    }),
    validity: v.string(),
    scenarios: v.array(scenario),
    chatDecodeTps: v.union(v.number(), v.null()), // denormalized for sorting
    // "pending": stored past the global breaker, shown once released; "withdrawn": by its submitter.
    status: v.union(v.literal("visible"), v.literal("hidden"), v.literal("pending"), v.literal("withdrawn")),
    // anvil-share/2 (absent on rows stored from v1: read them as schemaVersion 1, runType "suite")
    schemaVersion: v.optional(v.number()),
    runType: v.optional(v.string()),
    thinkingObserved: v.optional(v.union(v.string(), v.null())),
    quality: v.optional(v.union(quality, v.null())),
    agents: v.optional(v.union(agents, v.null())),
    qualityAccuracy: v.optional(v.union(v.number(), v.null())), // denormalized for sorting
    peakAgentTps: v.optional(v.union(v.number(), v.null())), // best multi-agent total tok/s
    quant: v.optional(v.union(v.string(), v.null())), // as the engine reported it at run start
    kvType: v.optional(v.union(v.string(), v.null())),
    // 0.6.2: the engine contradicted the run's profile; never ranked against other rows.
    settingsNotVerified: v.optional(v.boolean()),
    settingsMismatch: v.optional(v.array(v.string())),
    // Numbers that do not add up (validate.ts plausibilityFlags); shown, never refused.
    flags: v.optional(v.array(v.string())),
  })
    .index("by_received", ["receivedAt"])
    .index("by_status_received", ["status", "receivedAt"])
    .index("by_model", ["modelKey", "receivedAt"])
    .index("by_install_result", ["installHash", "resultId"]),

  // Installs a moderator blocked (results.hideByInstall): their submissions are refused.
  blockedInstalls: defineTable({
    installHash: v.string(),
    reason: v.union(v.string(), v.null()),
    at: v.number(),
  }).index("by_install", ["installHash"]),

  // Cards behind short links (cards.ts). `card` is the text of the link, src/lib/card.ts.
  cards: defineTable({
    slug: v.string(),
    installHash: v.string(),
    card: v.string(),
    createdAt: v.number(),
    status: v.union(v.literal("visible"), v.literal("hidden")),
    picture: v.optional(v.id("_storage")),
  })
    .index("by_slug", ["slug"])
    .index("by_install_card", ["installHash", "card"]),

  writeTickets: defineTable({
    ticketHash: v.string(),
    digest: v.string(),
    expires: v.number(),
  }).index("by_ticket", ["ticketHash"]).index("by_expiry", ["expires"]),

  // Fixed-window submission counters: `key` is "ip:<hash>", "install:<hash>" or "global", and the same with "card-" in front.
  rateLimits: defineTable({
    key: v.string(),
    windowStart: v.number(),
    count: v.number(),
  }).index("by_key", ["key"]),
});

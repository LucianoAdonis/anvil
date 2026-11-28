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
});

export default defineSchema({
  // Shared benchmark results. Written only by the signed HTTP endpoint in http.ts.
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
    status: v.union(v.literal("visible"), v.literal("hidden")),
  })
    .index("by_received", ["receivedAt"])
    .index("by_model", ["modelKey", "receivedAt"])
    .index("by_install_result", ["installHash", "resultId"]),

  // Fixed-window submission counters: `key` is "install:<hash>" or "global".
  rateLimits: defineTable({
    key: v.string(),
    windowStart: v.number(),
    count: v.number(),
  }).index("by_key", ["key"]),
});

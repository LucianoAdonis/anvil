import { internalMutation, query } from "./_generated/server";
import { v } from "convex/values";
import { hasFilters, matchesFilters, type ResultFilters } from "./filters";

export const LIMITS = {
  windowMs: 60 * 60 * 1000,
  perInstall: 20, // results per install per hour
  global: 2000, // results per hour across everyone (circuit breaker)
};

async function bump(ctx: any, key: string, max: number, now: number): Promise<boolean> {
  const row = await ctx.db
    .query("rateLimits")
    .withIndex("by_key", (q: any) => q.eq("key", key))
    .unique();
  if (!row || now - row.windowStart >= LIMITS.windowMs) {
    if (row) await ctx.db.patch(row._id, { windowStart: now, count: 1 });
    else await ctx.db.insert("rateLimits", { key, windowStart: now, count: 1 });
    return true;
  }
  if (row.count >= max) return false;
  await ctx.db.patch(row._id, { count: row.count + 1 });
  return true;
}

/** Called only by the HTTP endpoint after signature and validation checks. */
export const insert = internalMutation({
  args: { installHash: v.string(), submission: v.any() },
  handler: async (ctx, { installHash, submission: s }) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("results")
      .withIndex("by_install_result", (q) => q.eq("installHash", installHash).eq("resultId", s.result_id))
      .unique();
    if (existing) return { status: "duplicate" as const, id: existing._id };
    if (!(await bump(ctx, "global", LIMITS.global, now))) return { status: "rate_limited" as const };
    if (!(await bump(ctx, `install:${installHash}`, LIMITS.perInstall, now))) return { status: "rate_limited" as const };
    const chat = (s.scenarios as { id: string; decode_tps: number }[]).find((x) => x.id === "chat");
    const id = await ctx.db.insert("results", {
      installHash,
      resultId: s.result_id,
      receivedAt: now,
      createdAt: s.created_at,
      anvilVersion: s.anvil_version,
      engine: s.engine,
      engineVersion: s.engine_version,
      model: s.model,
      modelKey: String(s.model).toLowerCase(),
      suite: s.suite,
      thinking: s.thinking,
      context: s.context,
      parallel: s.parallel,
      hardware: s.hardware,
      validity: s.validity,
      scenarios: s.scenarios,
      chatDecodeTps: chat ? chat.decode_tps : null,
      status: "visible",
      schemaVersion: s.schema === "anvil-share/2" ? 2 : 1,
      runType: s.run_type ?? "suite",
      thinkingObserved: s.thinking_observed ?? null,
      quality: s.quality ?? null,
      agents: s.agents ?? null,
      qualityAccuracy: s.quality ? s.quality.accuracy : null,
      peakAgentTps: s.agents ? Math.max(...(s.agents.levels as { aggregate_tps: number }[]).map((l) => l.aggregate_tps)) : null,
      quant: s.quant ?? null,
      kvType: s.kv_type ?? null,
      settingsNotVerified: s.settings_not_verified,
      settingsMismatch: s.settings_mismatch,
    });
    return { status: "stored" as const, id };
  },
});

function publicView(r: any) {
  // Never expose installHash: it would let anyone link one person's submissions.
  const { installHash: _h, _creationTime: _c, ...rest } = r;
  return rest;
}

/** Most recent visible results, optionally for one model and narrowed by the filters in filters.ts. */
export const recent = query({
  args: {
    model: v.optional(v.string()),
    limit: v.optional(v.number()),
    engine: v.optional(v.string()),
    suite: v.optional(v.string()),
    runType: v.optional(v.string()),
    thinking: v.optional(v.string()),
    validity: v.optional(v.string()),
    gpu: v.optional(v.string()),
    since: v.optional(v.number()),
  },
  handler: async (ctx, { model, limit, ...filters }) => {
    const n = Math.min(Math.max(limit ?? 50, 1), 200);
    const f: ResultFilters = filters;
    // With filters, read further back so a narrow filter still finds older matches.
    const scan = hasFilters(f) ? Math.min(n * 10, 2000) : n * 2;
    const rows = model
      ? await ctx.db
          .query("results")
          .withIndex("by_model", (q) => q.eq("modelKey", model.toLowerCase()))
          .order("desc")
          .take(scan)
      : await ctx.db.query("results").withIndex("by_received").order("desc").take(scan);
    return rows
      .filter((r) => r.status === "visible" && matchesFilters(r, f))
      .slice(0, n)
      .map(publicView);
  },
});

/** Moderation: hide or restore a result. Internal only (run from the Convex dashboard or CLI). */
export const setStatus = internalMutation({
  args: { id: v.id("results"), status: v.union(v.literal("visible"), v.literal("hidden")) },
  handler: async (ctx, { id, status }) => {
    await ctx.db.patch(id, { status });
  },
});

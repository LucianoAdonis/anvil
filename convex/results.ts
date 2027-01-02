import { internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";
import { hasFilters, matchesFilters, type ResultFilters } from "./filters";
import { LIMITS, step } from "./limits";

export { LIMITS };

export async function bump(ctx: any, key: string, max: number, now: number): Promise<boolean> {
  const row = await ctx.db
    .query("rateLimits")
    .withIndex("by_key", (q: any) => q.eq("key", key))
    .unique();
  const r = step(row, max, now);
  if (!r.ok) return false;
  if (row) await ctx.db.patch(row._id, r.next);
  else await ctx.db.insert("rateLimits", { key, ...r.next });
  return true;
}

/** Called only by the HTTP endpoint after ticket or legacy signature checks and validation. */
export const insert = internalMutation({
  args: { installHash: v.string(), ipHash: v.optional(v.string()), submission: v.any() },
  handler: async (ctx, { installHash, ipHash, submission: s }) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("results")
      .withIndex("by_install_result", (q) => q.eq("installHash", installHash).eq("resultId", s.result_id))
      .unique();
    if (existing) return { status: "duplicate" as const, id: existing._id };
    const blocked = await ctx.db.query("blockedInstalls").withIndex("by_install", (q) => q.eq("installHash", installHash)).first();
    if (blocked) return { status: "rate_limited" as const };
    // Per address first: rotating install ids does not get around it (see limits.ts).
    if (ipHash && !(await bump(ctx, `ip:${ipHash}`, LIMITS.perIp, now))) return { status: "rate_limited" as const };
    if (!(await bump(ctx, `install:${installHash}`, LIMITS.perInstall, now))) return { status: "rate_limited" as const };
    // The global breaker is soft: past it, rows wait as "pending" instead of refusing everyone.
    const overGlobal = !(await bump(ctx, "global", LIMITS.global, now));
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
      status: overGlobal ? "pending" : "visible",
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
      flags: s.flags?.length ? s.flags : undefined,
    });
    return { status: overGlobal ? ("queued" as const) : ("stored" as const), id };
  },
});

/** The submitter withdraws one of their own results (DELETE in http.ts). */
export const withdraw = internalMutation({
  args: { installHash: v.string(), resultId: v.string() },
  handler: async (ctx, { installHash, resultId }) => {
    const row = await ctx.db
      .query("results")
      .withIndex("by_install_result", (q) => q.eq("installHash", installHash).eq("resultId", resultId))
      .unique();
    if (!row) return { status: "not_found" as const };
    if (row.status !== "withdrawn") await ctx.db.patch(row._id, { status: "withdrawn" });
    return { status: "withdrawn" as const };
  },
});

function publicView(r: any) {
  // Never expose installHash: it would let anyone link one person's submissions.
  const { installHash: _h, _creationTime: _c, ...rest } = r;
  return rest;
}

/** Most recent visible results, optionally for one model and narrowed by the filters in filters.ts.
 *  Internal: only the HTTP GET (http.ts) calls it, so it cannot be queried directly. */
export const recent = internalQuery({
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
      : // Visible rows only, newest first: hidden, pending and withdrawn rows never use up the scan.
        await ctx.db.query("results").withIndex("by_status_received", (q) => q.eq("status", "visible")).order("desc").take(scan);
    return rows
      .filter((r) => r.status === "visible" && matchesFilters(r, f))
      .slice(0, n)
      .map(publicView);
  },
});

/** Moderation: hide or restore a result. Internal only (run from the Convex dashboard or CLI). */
export const setStatus = internalMutation({
  args: { id: v.id("results"), status: v.union(v.literal("visible"), v.literal("hidden"), v.literal("pending")) },
  handler: async (ctx, { id, status }) => {
    await ctx.db.patch(id, { status });
  },
});

/** Moderation: hide every result and card of one install and refuse its future submissions. */
export const hideByInstall = internalMutation({
  args: { installHash: v.string(), reason: v.optional(v.string()) },
  handler: async (ctx, { installHash, reason }) => {
    const rows = await ctx.db.query("results").withIndex("by_install_result", (q) => q.eq("installHash", installHash)).collect();
    for (const r of rows) if (r.status === "visible" || r.status === "pending") await ctx.db.patch(r._id, { status: "hidden" });
    const blocked = await ctx.db.query("blockedInstalls").withIndex("by_install", (q) => q.eq("installHash", installHash)).first();
    if (!blocked) await ctx.db.insert("blockedInstalls", { installHash, reason: reason ?? null, at: Date.now() });
    const cards = await ctx.db.query("cards").withIndex("by_install_card", (q) => q.eq("installHash", installHash)).collect();
    for (const c of cards) await ctx.db.patch(c._id, { status: "hidden" });
    return { hidden: rows.length + cards.length };
  },
});

/** Moderation: show the rows the global breaker held back. */
export const releasePending = internalMutation({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const rows = await ctx.db.query("results").withIndex("by_received").order("desc").filter((q) => q.eq(q.field("status"), "pending")).take(Math.min(limit ?? 500, 2000));
    for (const r of rows) await ctx.db.patch(r._id, { status: "visible" });
    return { released: rows.length };
  },
});

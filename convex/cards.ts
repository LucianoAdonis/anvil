// Cards behind short links. A row is a card its maker chose to put online: written only by the
// signed POST in http.ts, read by anyone with the link, deleted for good by its maker.
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { LIMITS } from "./limits";
import { bump } from "./results";

const bySlug = (ctx: any, slug: string) => ctx.db.query("cards").withIndex("by_slug", (q: any) => q.eq("slug", slug)).unique();

export const insert = internalMutation({
  args: { slug: v.string(), installHash: v.string(), ipHash: v.optional(v.string()), card: v.string() },
  handler: async (ctx, { slug, installHash, ipHash, card }) => {
    const now = Date.now();
    const blocked = await ctx.db.query("blockedInstalls").withIndex("by_install", (q) => q.eq("installHash", installHash)).first();
    if (blocked) return { status: "rate_limited" as const };
    // The same card again gets the link it already has.
    const same = await ctx.db.query("cards").withIndex("by_install_card", (q) => q.eq("installHash", installHash).eq("card", card)).first();
    if (same) return same.status === "visible" ? { status: "duplicate" as const, slug: same.slug, drawn: !!same.picture } : { status: "rate_limited" as const };
    const kept = await ctx.db.query("cards").withIndex("by_install_card", (q) => q.eq("installHash", installHash)).take(LIMITS.cardsKept);
    if (kept.length >= LIMITS.cardsKept) return { status: "full" as const };
    if (ipHash && !(await bump(ctx, `card-ip:${ipHash}`, LIMITS.perIp, now))) return { status: "rate_limited" as const };
    if (!(await bump(ctx, `card-install:${installHash}`, LIMITS.perInstall, now))) return { status: "rate_limited" as const };
    if (!(await bump(ctx, "card-global", LIMITS.cardsGlobal, now))) return { status: "rate_limited" as const };
    await ctx.db.insert("cards", { slug, installHash, card, createdAt: now, status: "visible" });
    return { status: "stored" as const, slug, drawn: false };
  },
});

export const setPicture = internalMutation({
  args: { slug: v.string(), picture: v.id("_storage") },
  handler: async (ctx, { slug, picture }) => {
    const row = await bySlug(ctx, slug);
    // Deleted while it was being drawn, or drawn twice: keep no picture without a card.
    if (!row || row.picture) await ctx.storage.delete(picture);
    else await ctx.db.patch(row._id, { picture });
  },
});

export const get = internalQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const row = await bySlug(ctx, slug);
    return row?.status === "visible" ? { card: row.card as string, picture: row.picture ?? null } : null;
  },
});

/** Its maker deletes a card: the row and the picture are gone, not only hidden. */
export const remove = internalMutation({
  args: { slug: v.string(), installHash: v.string() },
  handler: async (ctx, { slug, installHash }) => {
    const row = await bySlug(ctx, slug);
    if (!row || row.installHash !== installHash) return { status: "not_found" as const };
    if (row.picture) await ctx.storage.delete(row.picture);
    await ctx.db.delete(row._id);
    return { status: "deleted" as const };
  },
});

/** Moderation: hide or restore one card (run from the Convex dashboard). */
export const setStatus = internalMutation({
  args: { slug: v.string(), status: v.union(v.literal("visible"), v.literal("hidden")) },
  handler: async (ctx, { slug, status }) => {
    const row = await bySlug(ctx, slug);
    if (row) await ctx.db.patch(row._id, { status });
    return { found: !!row };
  },
});

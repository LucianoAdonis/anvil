// Opaque single-use credentials. Only hashes enter mutations, storage or function logs.
// Convex serializes competing redemptions of the same row.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { bump } from "./results";

export const issue = internalMutation({
  args: { ticketHash: v.string(), digest: v.string(), ipHash: v.optional(v.string()) },
  handler: async (ctx, { ticketHash, digest, ipHash }) => {
    const now = Date.now();
    if (ipHash && !(await bump(ctx, "ticket-ip:" + ipHash, 240, now))) return false;
    if (!(await bump(ctx, "tickets", 6000, now))) return false;
    // Bound both storage and cleanup work. Expiry is checked on redemption too.
    const expired = await ctx.db.query("writeTickets")
      .withIndex("by_expiry", q => q.lte("expires", now)).take(8);
    for (const row of expired) await ctx.db.delete(row._id);
    await ctx.db.insert("writeTickets", { ticketHash, digest, expires: now + 120_000 });
    return true;
  },
});

export const redeem = internalMutation({
  args: { ticketHash: v.string(), digest: v.string() },
  handler: async (ctx, { ticketHash, digest }) => {
    const row = await ctx.db.query("writeTickets")
      .withIndex("by_ticket", q => q.eq("ticketHash", ticketHash)).unique();
    if (!row) return false;
    await ctx.db.delete(row._id);
    return row.expires > Date.now() && row.digest === digest;
  },
});

// Rate limits for submissions. Pure: no Convex imports, so the rules are tested in vitest.
//
// Order matters. The per-IP and per-install buckets are checked first and refuse (429): a
// script that rotates install ids still shares one address. The global bucket is a soft
// breaker: past it, results are stored as "pending" (not shown until a moderator looks)
// instead of refusing everyone, so one flood cannot lock honest users out for the hour.

export const LIMITS = {
  windowMs: 60 * 60 * 1000,
  perInstall: 20, // results per install per hour
  perIp: 60, // results per client address per hour (several installs can share a NAT)
  global: 2000, // results per hour across everyone before new rows wait as "pending"
  cardsKept: 200, // card links one install can have at a time
  cardsGlobal: 300, // new card links per hour across everyone: each one draws and stores a picture
};

/** The client's address from the proxy headers, first hop only; null when none is present. */
export function clientIp(get: (name: string) => string | null): string | null {
  const forwarded = get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = get("cf-connecting-ip")?.trim() || forwarded || get("x-real-ip")?.trim() || "";
  // Only something that looks like an IPv4 or IPv6 address, so a forged header cannot carry
  // arbitrary text into a counter key.
  return /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip.toLowerCase() : null;
}

export interface Window {
  windowStart: number;
  count: number;
}

/** One fixed-window counter: whether another submission fits, and the counter after it. */
export function step(row: Window | null, max: number, now: number): { ok: boolean; next: Window } {
  if (!row || now - row.windowStart >= LIMITS.windowMs) return { ok: true, next: { windowStart: now, count: 1 } };
  if (row.count >= max) return { ok: false, next: row };
  return { ok: true, next: { windowStart: row.windowStart, count: row.count + 1 } };
}

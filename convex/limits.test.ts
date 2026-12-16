import { describe, it, expect } from "vitest";
import { clientIp, LIMITS, step } from "./limits";

const headers = (h: Record<string, string>) => (n: string) => h[n] ?? null;

describe("limits", () => {
  it("reads the first forwarded address and refuses anything that is not one", () => {
    expect(clientIp(headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
    expect(clientIp(headers({ "cf-connecting-ip": "2001:DB8::1", "x-forwarded-for": "1.1.1.1" }))).toBe("2001:db8::1");
    expect(clientIp(headers({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientIp(headers({ "x-forwarded-for": "global; DROP" }))).toBeNull();
    expect(clientIp(headers({}))).toBeNull();
  });

  it("counts in fixed windows and stops at the limit", () => {
    let row = step(null, 2, 1000).next;
    expect(row.count).toBe(1);
    const second = step(row, 2, 2000);
    expect(second.ok).toBe(true);
    row = second.next;
    expect(step(row, 2, 3000).ok).toBe(false);
    // A new window starts over.
    expect(step(row, 2, 1000 + LIMITS.windowMs)).toEqual({ ok: true, next: { windowStart: 1000 + LIMITS.windowMs, count: 1 } });
  });

  it("lets one address submit more than one install but far less than the breaker", () => {
    expect(LIMITS.perIp).toBeGreaterThan(LIMITS.perInstall);
    expect(LIMITS.perIp * 10).toBeLessThan(LIMITS.global);
  });
});

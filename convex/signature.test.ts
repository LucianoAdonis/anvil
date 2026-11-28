import { describe, it, expect } from "vitest";
import { sign, verify, freshTimestamp } from "./signature";

describe("signature", () => {
  it("matches a known HMAC-SHA256 vector shared with the Rust client", async () => {
    // Same vector as crates/anvil-core/src/share.rs tests.
    expect(await sign("test-key", "1764360000", '{"a":1}')).toBe(
      "c0d691c2bc2a45feec1f030e4469f91afe99ddfc05ae931c29c84dd9d7d10e99",
    );
  });

  it("verifies against any rotated key and rejects tampering", async () => {
    const s = await sign("new", "1764360000", "body");
    expect(await verify("old, new", "1764360000", "body", s)).toBe(true);
    expect(await verify("old", "1764360000", "body", s)).toBe(false);
    expect(await verify("new", "1764360000", "body2", s)).toBe(false);
    expect(await verify("new", "1764360001", "body", s)).toBe(false);
    expect(await verify("", "1764360000", "body", s)).toBe(false);
  });

  it("accepts only fresh unix-second timestamps", () => {
    const now = 1764360000 * 1000;
    expect(freshTimestamp("1764360000", now)).toBe(true);
    expect(freshTimestamp("1764360299", now)).toBe(true);
    expect(freshTimestamp("1764360400", now)).toBe(false);
    expect(freshTimestamp("abc", now)).toBe(false);
    expect(freshTimestamp("1764360000000", now)).toBe(false);
  });
});

// Legacy request verification for installations through v0.14.0.
// Retiring an entry in ANVIL_SUBMIT_KEYS disables writes from its older clients.

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sign(secret: string, timestamp: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}.${body}`)));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when `signature` matches any of the comma-separated `secrets` (key rotation). */
export async function verify(secrets: string, timestamp: string, body: string, signature: string): Promise<boolean> {
  const sig = signature.trim().toLowerCase();
  for (const s of secrets.split(",").map((x) => x.trim()).filter(Boolean)) {
    if (constantTimeEqual(await sign(s, timestamp, body), sig)) return true;
  }
  return false;
}

/** Timestamps are Unix seconds; accept five minutes of clock skew either way. */
export function freshTimestamp(timestamp: string, nowMs: number): boolean {
  if (!/^\d{9,11}$/.test(timestamp)) return false;
  return Math.abs(nowMs / 1000 - Number(timestamp)) <= 300;
}

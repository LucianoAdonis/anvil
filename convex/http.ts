// Public HTTP API.
//   POST /v1/results   submit a result (signed, validated, rate limited)
//   GET  /v1/results   recent visible results (?model=<id>&limit=<n>, plus the optional filters
//                      engine, suite, run_type, thinking, validity, gpu, since: see filters.ts)
//   GET  /v1/health    liveness
import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { validateSubmission } from "./validate";
import { freshTimestamp, verify } from "./signature";
import { parseFilters } from "./filters";

const MAX_BODY = 64 * 1024;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

const http = httpRouter();

http.route({
  path: "/v1/health",
  method: "GET",
  handler: httpAction(async () => json(200, { ok: true, service: "anvil-results" })),
});

http.route({
  path: "/v1/results",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const secrets = process.env.ANVIL_SUBMIT_KEYS ?? "";
    if (!secrets) return json(503, { error: "submissions are not enabled on this deployment" });

    const body = await req.text();
    if (body.length > MAX_BODY) return json(413, { error: "body too large" });
    const ts = req.headers.get("X-Anvil-Timestamp") ?? "";
    const sig = req.headers.get("X-Anvil-Signature") ?? "";
    if (!freshTimestamp(ts, Date.now())) return json(401, { error: "missing or stale timestamp" });
    if (!(await verify(secrets, ts, body, sig))) return json(401, { error: "bad signature" });

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return json(400, { error: "body is not JSON" });
    }
    const v = validateSubmission(parsed, Date.now());
    if (!v.ok) return json(422, { error: "invalid result", details: v.errors.slice(0, 20) });

    const installHash = await sha256Hex(v.value.install_id.toLowerCase());
    const r = await ctx.runMutation(internal.results.insert, { installHash, submission: v.value });
    if (r.status === "rate_limited") return json(429, { error: "too many submissions, try again later" });
    return json(r.status === "stored" ? 201 : 200, { status: r.status, id: r.id });
  }),
});

http.route({
  path: "/v1/results",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const url = new URL(req.url);
    const model = url.searchParams.get("model") ?? undefined;
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const filters = parseFilters((n) => url.searchParams.get(n));
    const rows = await ctx.runQuery(api.results.recent, { model, limit: Number.isFinite(limit) ? limit : 50, ...filters });
    return json(200, { results: rows });
  }),
});

export default http;

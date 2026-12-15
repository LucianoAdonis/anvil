// Public HTTP API.
//   POST /v1/results   submit a result (signed, validated, rate limited)
//   GET  /v1/results   recent visible results (?model=<id>&limit=<n>, plus the optional filters
//                      engine, suite, run_type, thinking, validity, gpu, since: see filters.ts)
//   DELETE /v1/results/<result_id>  withdraw one of your own results (signed like POST; the
//                      body names the install id, whose hash must match the row's)
//   GET  /v1/health    liveness
import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { validateSubmission } from "./validate";
import { freshTimestamp, verify } from "./signature";
import { parseFilters } from "./filters";
import { clientIp } from "./limits";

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
    const checked = await signedBody(req);
    if (checked instanceof Response) return checked;
    const body = checked;

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return json(400, { error: "body is not JSON" });
    }
    const v = validateSubmission(parsed, Date.now());
    if (!v.ok) return json(422, { error: "invalid result", details: v.errors.slice(0, 20) });

    const installHash = await sha256Hex(v.value.install_id.toLowerCase());
    const ip = clientIp((n) => req.headers.get(n));
    const ipHash = ip ? await sha256Hex(`ip:${ip}`) : undefined;
    const r = await ctx.runMutation(internal.results.insert, { installHash, ipHash, submission: v.value });
    if (r.status === "rate_limited") return json(429, { error: "too many submissions, try again later" });
    // "queued": stored past the global breaker; it shows once a moderator releases it.
    return json(r.status === "stored" ? 201 : r.status === "queued" ? 202 : 200, { status: r.status, id: r.id });
  }),
});

http.route({
  pathPrefix: "/v1/results/",
  method: "DELETE",
  handler: httpAction(async (ctx, req) => {
    const checked = await signedBody(req);
    if (checked instanceof Response) return checked;
    let parsed: { install_id?: unknown; result_id?: unknown };
    try {
      parsed = JSON.parse(checked);
    } catch {
      return json(400, { error: "body is not JSON" });
    }
    const resultId = decodeURIComponent(new URL(req.url).pathname.slice("/v1/results/".length));
    const installId = typeof parsed.install_id === "string" ? parsed.install_id : "";
    if (!/^[0-9a-fA-F-]{36}$/.test(installId)) return json(422, { error: "install_id: must be a UUID" });
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(resultId) || parsed.result_id !== resultId) return json(422, { error: "result_id: must match the path" });
    const installHash = await sha256Hex(installId.toLowerCase());
    const r = await ctx.runMutation(internal.results.withdraw, { installHash, resultId });
    return json(r.status === "withdrawn" ? 200 : 404, { status: r.status });
  }),
});

/** The body of a signed request, or the error response. The size is checked from the header
 *  before the body is read, then in bytes. */
async function signedBody(req: Request): Promise<string | Response> {
  const secrets = process.env.ANVIL_SUBMIT_KEYS ?? "";
  if (!secrets) return json(503, { error: "submissions are not enabled on this deployment" });
  const declared = Number(req.headers.get("Content-Length") ?? "0");
  if (declared > MAX_BODY) return json(413, { error: "body too large" });
  const body = await req.text();
  if (new TextEncoder().encode(body).length > MAX_BODY) return json(413, { error: "body too large" });
  const ts = req.headers.get("X-Anvil-Timestamp") ?? "";
  const sig = req.headers.get("X-Anvil-Signature") ?? "";
  if (!freshTimestamp(ts, Date.now())) return json(401, { error: "missing or stale timestamp" });
  if (!(await verify(secrets, ts, body, sig))) return json(401, { error: "bad signature" });
  return body;
}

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

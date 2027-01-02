// Public HTTP API. Writes require a one-use ticket or a legacy signature.
//   POST /v1/write-ticket   request a two-minute ticket for one method, path and body
//   POST /v1/results   submit a result (checked, validated, rate limited)
//   GET  /v1/results   recent visible results (?model=<id>&limit=<n>, plus the optional filters
//                      engine, suite, run_type, thinking, validity, gpu, since: see filters.ts)
//   DELETE /v1/results/<result_id>  withdraw one of your own results (checked like POST; the
//                      body names the install id, whose hash must match the row's)
//   POST /v1/cards     put a card online behind a short link
//   DELETE /v1/cards/<slug>  delete one of your own cards
//   GET  /c/<slug>     a short link; /c/<slug>.png its picture, /c/<slug>/embed for a frame
//   GET  /v1/health    liveness
import { httpRouter } from "convex/server";
import { httpAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { validateSubmission } from "./validate";
import { freshTimestamp, verify } from "./signature";
import { parseFilters } from "./filters";
import { clientIp } from "./limits";
import { cardRoute, cardTarget, GENERAL_PICTURE, GONE_PAGE, linkPage, newSlug, readCard } from "./cardPage";
import { decodeCard } from "../src/lib/card";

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
    const checked = await checkedBody(ctx, req);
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

    // Pass only the owner hash into the mutation, including in its arguments.
    const { install_id, ...submission } = v.value;
    const installHash = await sha256Hex(install_id.toLowerCase());
    const ip = clientIp((n) => req.headers.get(n));
    const ipHash = ip ? await sha256Hex(`ip:${ip}`) : undefined;
    const r = await ctx.runMutation(internal.results.insert, { installHash, ipHash, submission });
    if (r.status === "rate_limited") return json(429, { error: "too many submissions, try again later" });
    // "queued": stored past the global breaker; it shows once a moderator releases it.
    return json(r.status === "stored" ? 201 : r.status === "queued" ? 202 : 200, { status: r.status, id: r.id });
  }),
});

http.route({
  pathPrefix: "/v1/results/",
  method: "DELETE",
  handler: httpAction(async (ctx, req) => {
    const checked = await checkedBody(ctx, req);
    if (checked instanceof Response) return checked;
    let parsed: { install_id?: unknown; result_id?: unknown };
    try {
      parsed = JSON.parse(checked) ?? {};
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

const INSTALL_ID = /^[0-9a-fA-F-]{36}$/;
/** The deployment's public address, which short links start with. */
const site = (req: Request) => process.env.CONVEX_SITE_URL ?? new URL(req.url).origin;

http.route({
  path: "/v1/cards",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const checked = await checkedBody(ctx, req);
    if (checked instanceof Response) return checked;
    let parsed: { install_id?: unknown; card?: unknown };
    try {
      parsed = JSON.parse(checked) ?? {};
    } catch {
      return json(400, { error: "body is not JSON" });
    }
    const installId = typeof parsed.install_id === "string" ? parsed.install_id : "";
    if (!INSTALL_ID.test(installId)) return json(422, { error: "install_id: must be a UUID" });
    const read = readCard(parsed.card);
    if (!read.ok) return json(422, { error: read.error });

    const installHash = await sha256Hex(installId.toLowerCase());
    const ip = clientIp((n) => req.headers.get(n));
    const ipHash = ip ? await sha256Hex(`ip:${ip}`) : undefined;
    const r = await ctx.runMutation(internal.cards.insert, { slug: newSlug(), installHash, ipHash, card: read.text });
    if (r.status === "rate_limited") return json(429, { error: "too many cards, try again later" });
    if (r.status === "full") return json(409, { error: "this install has as many card links as it can keep; delete one first" });
    if (!r.drawn) {
      // Drawn before the answer, so the first chat the link is pasted in already previews it.
      // A card without a picture (letters the outlines lack) still has its page.
      try {
        await ctx.runAction(internal.cardPicture.draw, { slug: r.slug, card: read.text });
      } catch (e) {
        console.warn(`card ${r.slug} has no picture: ${e}`);
      }
    }
    return json(r.status === "stored" ? 201 : 200, { status: r.status, id: r.slug, url: `${site(req)}/c/${r.slug}` });
  }),
});

http.route({
  pathPrefix: "/v1/cards/",
  method: "DELETE",
  handler: httpAction(async (ctx, req) => {
    const checked = await checkedBody(ctx, req);
    if (checked instanceof Response) return checked;
    let parsed: { install_id?: unknown; card_id?: unknown };
    try {
      parsed = JSON.parse(checked) ?? {};
    } catch {
      return json(400, { error: "body is not JSON" });
    }
    const slug = new URL(req.url).pathname.slice("/v1/cards/".length);
    const installId = typeof parsed.install_id === "string" ? parsed.install_id : "";
    if (!INSTALL_ID.test(installId)) return json(422, { error: "install_id: must be a UUID" });
    // The body names the card, so a signature cannot be reused for another one.
    if (parsed.card_id !== slug) return json(422, { error: "card_id: must match the path" });
    const r = await ctx.runMutation(internal.cards.remove, { slug, installHash: await sha256Hex(installId.toLowerCase()) });
    return json(r.status === "deleted" ? 200 : 404, { status: r.status });
  }),
});

http.route({
  pathPrefix: "/c/",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const html = (status: number, body: string) =>
      new Response(body, {
        status,
        // Short, so a deleted card is soon gone from caches too.
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": `public, max-age=${status === 200 ? 300 : 0}`, "X-Content-Type-Options": "nosniff" },
      });
    const route = cardRoute(new URL(req.url).pathname);
    const row = route && (await ctx.runQuery(internal.cards.get, { slug: route.slug }));
    const card = row && decodeCard(row.card);
    if (!route || !row || !card) return html(404, GONE_PAGE);
    const short = `${site(req)}/c/${route.slug}`;
    if (route.kind === "page") return html(200, linkPage(card, short, !!row.picture));
    if (route.kind === "embed") return new Response(null, { status: 302, headers: { Location: cardTarget(card, short, true), "Cache-Control": "public, max-age=300" } });
    const picture = row.picture && (await ctx.storage.get(row.picture));
    if (!picture) return new Response(null, { status: 302, headers: { Location: GENERAL_PICTURE } });
    return new Response(picture, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" } });
  }),
});

// Check the declared length and the actual bytes, including for chunked requests.
async function readBody(req: Request, limit: number): Promise<string | Response> {
  if (Number(req.headers.get("Content-Length")) > limit) return json(413, { error: "body too large" });
  const reader = req.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return json(413, { error: "body too large" });
    }
    text += decoder.decode(value, { stream: true });
  }
}

const enabled = () => process.env.ANVIL_WRITE_TICKETS === "1";
const disabled = () => json(503, { error: "this submission method is disabled" });
http.route({
  path: "/v1/write-ticket",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    if (!enabled()) return disabled();
    if (req.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
      return json(415, { error: "expected JSON" });
    }
    const text = await readBody(req, 256);
    if (text instanceof Response) return text;
    let digest: unknown;
    try { digest = JSON.parse(text)?.digest; }
    catch { return json(400, { error: "invalid JSON" }); }
    if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return json(422, { error: "invalid digest" });
    const ip = clientIp((n) => req.headers.get(n));
    const ticket = crypto.randomUUID();
    const ok = await ctx.runMutation(internal.tickets.issue, {
      ticketHash: await sha256Hex(ticket), digest, ipHash: ip ? await sha256Hex(`ip:${ip}`) : undefined,
    });
    if (!ok) return json(429, { error: "too many requests, try again later" });
    return Response.json({ ticket }, { headers: { "Cache-Control": "no-store" } });
  }),
});

async function checkedBody(ctx: ActionCtx, req: Request): Promise<string | Response> {
  const body = await readBody(req, MAX_BODY);
  if (body instanceof Response) return body;
  if (req.headers.has("Authorization")) {
    if (!enabled()) return disabled();
    const match = /^Bearer ([a-f0-9-]{36})$/.exec(req.headers.get("Authorization") ?? "");
    if (!match || req.headers.has("X-Anvil-Signature") || req.headers.has("X-Anvil-Timestamp")) {
      return json(401, { error: "expected only a write ticket" });
    }
    const digest = await sha256Hex(`${req.method}\n${new URL(req.url).pathname}\n${body}`);
    const ok = await ctx.runMutation(internal.tickets.redeem, { ticketHash: await sha256Hex(match[1]), digest });
    return ok ? body : json(401, { error: "invalid or expired write ticket" });
  }
  const secrets = process.env.ANVIL_SUBMIT_KEYS ?? "";
  if (!secrets) return disabled();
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
    const rows = await ctx.runQuery(internal.results.recent, { model, limit: Number.isFinite(limit) ? limit : 50, ...filters });
    return json(200, { results: rows });
  }),
});

export default http;

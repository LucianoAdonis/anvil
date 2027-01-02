// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { readFileSync } from "node:fs";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeCard, encodeCard } from "../src/lib/card";
import { linkPage, newSlug, pictureSvg, readCard } from "./cardPage";
import { LIMITS } from "./limits";
import schema from "./schema";
import { sign } from "./signature";

// Convex compiles imported .wasm files itself; here the same file is compiled by hand.
vi.mock("../node_modules/@resvg/resvg-wasm/index_bg.wasm", () => ({ default: new WebAssembly.Module(readFileSync("node_modules/@resvg/resvg-wasm/index_bg.wasm")) }));

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./**/*.d.ts", "./_generated/*.js"]);
const KEY = "test-key";
const ME = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const CARD = "m=Qwen3.8-27B&t=216&e=Basalt+0.9.0&s=standard&th=off&d=2026-12-22&g=RTX+5090&v=32&r=128&n=Ana";
const SITE = "https://quiet-owl-1.convex.site";

beforeEach(() => {
  vi.stubEnv("ANVIL_SUBMIT_KEYS", KEY);
  vi.stubEnv("CONVEX_SITE_URL", SITE);
});

type T = ReturnType<typeof convexTest>;
async function send(t: T, method: string, path: string, body: unknown, key = KEY) {
  const text = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  return t.fetch(path, { method, body: text, headers: { "X-Anvil-Timestamp": ts, "X-Anvil-Signature": await sign(key, ts, text) } });
}
const make = (t: T, card = CARD, install_id = ME) => send(t, "POST", "/v1/cards", { install_id, card });

describe("card links", () => {
  it("make a page with the card's own preview, its picture and a frame", async () => {
    const t = convexTest(schema, modules);
    const res = await make(t);
    expect(res.status).toBe(201);
    const { id, url } = await res.json();
    expect(url).toBe(`${SITE}/c/${id}`);

    const page = await t.fetch(`/c/${id}`);
    const html = await page.text();
    expect(page.headers.get("Content-Type")).toContain("text/html");
    expect(html).toContain('property="og:title" content="Qwen3.8-27B: 216 tokens per second on RTX 5090"');
    expect(html).toContain(`property="og:image" content="${url}.png"`);
    expect(html).toContain("location.replace(\"https://anvil.neorgon.org/card/#m=Qwen3.8-27B");

    const picture = await t.fetch(`/c/${id}.png`);
    expect(picture.headers.get("Content-Type")).toBe("image/png");
    const bytes = new DataView(await picture.arrayBuffer());
    expect([bytes.getUint32(16), bytes.getUint32(20)]).toEqual([1200, 630]);

    const frame = await t.fetch(`/c/${id}/embed`, { redirect: "manual" });
    expect(frame.status).toBe(302);
    const to = new URL(frame.headers.get("Location")!);
    expect(to.origin + to.pathname).toBe("https://anvil.neorgon.org/card/embed/");
    expect(decodeCard(to.hash)).toEqual(decodeCard(CARD));
    expect(new URLSearchParams(to.hash.slice(1)).get("at")).toBe(url);
  });

  it("give the same card the same link", async () => {
    const t = convexTest(schema, modules);
    const first = await (await make(t)).json();
    const again = await make(t);
    expect(again.status).toBe(200);
    expect((await again.json()).id).toBe(first.id);
    expect((await (await make(t, CARD, OTHER)).json()).id).not.toBe(first.id);
  });

  it("are deleted for good, and only by their maker", async () => {
    const t = convexTest(schema, modules);
    const { id } = await (await make(t)).json();
    const del = (install_id: string, card_id = id, key = KEY) => send(t, "DELETE", `/v1/cards/${id}`, { install_id, card_id }, key);
    expect((await del(OTHER)).status).toBe(404);
    expect((await del(ME, "AbCdEfGh23")).status).toBe(422);
    expect((await del(ME, id, "wrong")).status).toBe(401);
    expect((await t.fetch(`/c/${id}`)).status).toBe(200);
    expect((await del(ME)).status).toBe(200);
    for (const path of [`/c/${id}`, `/c/${id}.png`, `/c/${id}/embed`]) expect((await t.fetch(path)).status).toBe(404);
    const left = await t.run(async (ctx) => [await ctx.db.query("cards").collect(), await ctx.db.system.query("_storage").collect()]);
    expect(left).toEqual([[], []]);
  });

  it("need a signature, a real card and a sane rate", async () => {
    const t = convexTest(schema, modules);
    expect((await send(t, "POST", "/v1/cards", { install_id: ME, card: CARD }, "wrong")).status).toBe(401);
    expect((await make(t, "m=Qwen")).status).toBe(422);
    expect((await send(t, "POST", "/v1/cards", null)).status).toBe(422);
    const hour = await sha(ME);
    await t.run((ctx) => ctx.db.insert("rateLimits", { key: `card-install:${hour}`, windowStart: Date.now(), count: LIMITS.perInstall }));
    expect((await make(t)).status).toBe(429);
  });

  it("still open when the picture cannot be drawn", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const t = convexTest(schema, modules);
    const { id } = await (await make(t, CARD.replace("m=Qwen3.8-27B", `m=${encodeURIComponent("日本語モデル")}`))).json();
    expect(quiet).toHaveBeenCalled();
    expect(await (await t.fetch(`/c/${id}`)).text()).toContain('og:image" content="https://anvil.neorgon.org/screenshots/site-card-og.png"');
    expect((await t.fetch(`/c/${id}.png`, { redirect: "manual" })).headers.get("Location")).toContain("site-card-og.png");
  });
});

async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("card text", () => {
  it("is refused with links or paths on it, and stored in one form", () => {
    expect(readCard(CARD.replace("n=Ana", "n=see+https://bad.example"))).toMatchObject({ ok: false });
    expect(readCard(CARD.replace("n=Ana", "n=www.bad.example"))).toMatchObject({ ok: false });
    expect(readCard(CARD.replace("m=Qwen3.8-27B", "m=C:/models/q.gguf"))).toMatchObject({ ok: false });
    const read = readCard(`${CARD}&evil=1&at=https://bad.example`);
    expect(read).toMatchObject({ ok: true, text: encodeCard(decodeCard(CARD)!) });
  });

  it("cannot break out of the page or the picture", () => {
    const nasty = decodeCard(CARD.replace("m=Qwen3.8-27B", `m=${encodeURIComponent('"><script>x</script>')}`))!;
    const html = linkPage(nasty, `${SITE}/c/AbCdEfGh23`, true);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).not.toContain('content=""><');
    expect(pictureSvg(nasty)).not.toContain("<script");
  });

  it("gets addresses without look-alike letters", () => {
    for (let i = 0; i < 50; i++) expect(newSlug()).toMatch(/^[A-HJ-NP-Za-km-z2-9]{10}$/);
  });
});

async function digest(method: string, path: string, text: string) {
  const bytes = new TextEncoder().encode(`${method}\n${path}\n${text}`);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

function issue(t: T, digest: string) {
  return t.fetch("/v1/write-ticket", {
    method: "POST", body: JSON.stringify({ digest }), headers: { "Content-Type": "application/json" },
  });
}

async function prepare(t: T, method: string, path: string, data: unknown) {
  const body = JSON.stringify(data);
  const res = await issue(t, await digest(method, path, body));
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return { method, body, headers: { Authorization: "Bearer " + (await res.json()).ticket } };
}

describe("single-use community writes", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  beforeEach(() => { vi.stubEnv("ANVIL_WRITE_TICKETS", "1"); });
  const card = { install_id: ME, card: CARD };

  it("agrees with the Rust client and keeps the legacy route working", async () => {
    const t = convexTest(schema, modules);
    expect(await digest("POST", "/v1/cards", "prueba ñ")).toBe("2c2ecf32a0b43bf7c58c3c217469356f8e138fc4d1acd3d04e26f6bf32006d7b");
    expect((await issue(t, "bad")).status).toBe(422);
    expect((await issue(t, "a".repeat(300))).status).toBe(413);
    vi.stubEnv("ANVIL_WRITE_TICKETS", "");
    expect((await issue(t, "a".repeat(64))).status).toBe(503);
    expect((await make(t)).status).toBe(201);
  });

  it("allows one use, enforces ownership and needs no legacy key", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ANVIL_SUBMIT_KEYS", "");
    const first = await prepare(t, "POST", "/v1/cards", card);
    const response = await t.fetch("/v1/cards", first);
    expect(response.status).toBe(201);
    expect((await t.fetch("/v1/cards", first)).status).toBe(401);
    const { id } = await response.json();
    const path = "/v1/cards/" + id;
    for (const owner of [OTHER, ME]) {
      const req = await prepare(t, "DELETE", path, { install_id: owner, card_id: id });
      expect((await t.fetch(path, req)).status).toBe(owner === ME ? 200 : 404);
    }
  });

  it("rejects a mismatched body, method, path, mixed credentials and expired tickets", async () => {
    const t = convexTest(schema, modules);
    const path = "/v1/cards";
    const request = () => prepare(t, "POST", path, card);
    expect((await t.fetch(path, { ...await request(), body: "{}" })).status).toBe(401);
    expect((await t.fetch("/v1/results", await request())).status).toBe(401);
    expect((await t.fetch(path, { ...await prepare(t, "DELETE", path, card), method: "POST" })).status).toBe(401);
    const mixed = await request();
    expect((await t.fetch(path, { ...mixed, headers: { ...mixed.headers, "X-Anvil-Signature": "x" } })).status).toBe(401);
    const expired = await request();
    await t.run(async ctx => {
      for (const row of await ctx.db.query("writeTickets").collect()) {
        expect(JSON.stringify(row)).not.toContain(expired.headers.Authorization.slice(7));
        await ctx.db.patch(row._id, { expires: 0 });
      }
    });
    expect((await t.fetch(path, expired)).status).toBe(401);
  });

  it("refuses excess tickets before storing them and clears expired entries", async () => {
    const t = convexTest(schema, modules);
    const hash = "a".repeat(64);
    await t.run(async ctx => {
      await ctx.db.insert("writeTickets", { ticketHash: "old", digest: hash, expires: 0 });
      await ctx.db.insert("rateLimits", { key: "tickets", windowStart: Date.now(), count: 5999 });
    });
    expect((await issue(t, hash)).status).toBe(200);
    expect((await issue(t, hash)).status).toBe(429);
    const tickets = await t.run(ctx => ctx.db.query("writeTickets").collect());
    expect(tickets).toHaveLength(1);
    expect(tickets[0].ticketHash).not.toBe("old");
  });

  it("shares a result, keeps its owner private and withdraws across client versions", async () => {
    const t = convexTest(schema, modules);
    const [sample] = JSON.parse(readFileSync("crates/anvil-core/tests/fixtures/share/submissions.json", "utf8"));
    const data = { ...sample, created_at: new Date().toISOString(), install_id: ME };
    const path = "/v1/results";
    expect((await t.fetch(path, await prepare(t, "POST", path, data))).status).toBe(201);
    expect(JSON.stringify(await (await t.fetch(path)).json())).not.toContain(ME);
    const del = path + "/" + data.result_id;
    const body = { result_id: data.result_id, install_id: ME };
    expect((await t.fetch(del, await prepare(t, "DELETE", del, { ...body, install_id: OTHER }))).status).toBe(404);
    expect((await send(t, "DELETE", del, body)).status).toBe(200);
    data.result_id = "old-result";
    expect((await send(t, "POST", path, data)).status).toBe(201);
    const old = path + "/" + data.result_id;
    expect((await t.fetch(old, await prepare(t, "DELETE", old, { ...body, result_id: data.result_id }))).status).toBe(200);
  });
});

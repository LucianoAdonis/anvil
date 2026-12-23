// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { readFileSync } from "node:fs";
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
    expect(html).toContain("location.replace(\"https://anvil.neorgon.com/card/#m=Qwen3.8-27B");

    const picture = await t.fetch(`/c/${id}.png`);
    expect(picture.headers.get("Content-Type")).toBe("image/png");
    const bytes = new DataView(await picture.arrayBuffer());
    expect([bytes.getUint32(16), bytes.getUint32(20)]).toEqual([1200, 630]);

    const frame = await t.fetch(`/c/${id}/embed`, { redirect: "manual" });
    expect(frame.status).toBe(302);
    const to = new URL(frame.headers.get("Location")!);
    expect(to.origin + to.pathname).toBe("https://anvil.neorgon.com/card/embed/");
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
    expect(await (await t.fetch(`/c/${id}`)).text()).toContain('og:image" content="https://anvil.neorgon.com/screenshots/site-card-og.png"');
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

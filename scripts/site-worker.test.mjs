import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import site from "./site-worker.mjs";

const home = "https://anvil.neorgon.org";
const pages = "https://anvil.neorgon.com";
const visit = (path, init) => site.fetch(new Request(home + path, init));

test("app feed is direct and revalidates its ETag without exposing client data", async t => {
  const tag = '"fixture"';
  const data = JSON.stringify({ schema: 1, revision: 7, items: [] });
  t.mock.method(globalThis, "fetch", async (url, { method, headers, redirect }) => {
    assert.equal(url, pages + "/feed/v1.json");
    assert.equal(method, "GET");
    assert.equal(redirect, "manual");
    assert.equal(headers.has("Cookie"), false);
    assert.equal(headers.has("Authorization"), false);
    const cached = headers.get("If-None-Match") === tag;
    return new Response(cached ? null : data, {
      status: cached ? 304 : 200,
      headers: { ETag: tag, "Content-Type": "application/json", "Set-Cookie": "example=1" },
    });
  });
  const first = await visit("/feed/v1.json?ignored=1", { headers: { Cookie: "a=1", Authorization: "example" } });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("Content-Type"), "application/json");
  assert.equal(first.headers.get("ETag"), tag);
  assert.equal(first.headers.has("Set-Cookie"), false);
  assert.equal(await first.text(), data);
  const again = await visit("/feed/v1.json", { headers: { "If-None-Match": tag } });
  assert.equal(again.status, 304);
  assert.equal(again.body, null);
});

test("directory normalization stays on .org and preserves queries", async t => {
  t.mock.method(globalThis, "fetch", async url => Response.redirect(url + "/", 301));
  const res = await visit("/es/blog?from=feed");
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("Location"), home + "/es/blog/?from=feed");
});

test("unexpected redirects and non-read methods cannot reach other origins", async t => {
  const mock = t.mock.method(globalThis, "fetch", async url => {
    assert.equal(new URL(url).origin, pages);
    return Response.redirect("https://other.example/");
  });
  assert.equal((await visit("/", { method: "POST" })).status, 405);
  assert.equal((await visit("//other.example/")).status, 502);
  assert.equal(mock.mock.callCount(), 1);
});

test("range requests, HEAD and 404 responses retain their HTTP semantics", async t => {
  t.mock.method(globalThis, "fetch", async (url, { headers, method }) => {
    if (method === "HEAD") return new Response(null, { headers: { "Content-Type": "text/html" } });
    if (!headers.has("Range")) return new Response("Not found", { status: 404 });
    return new Response("part", { status: 206, headers: { "Content-Range": "bytes 0-3/8" } });
  });
  assert.equal((await visit("/card/", { method: "HEAD" })).body, null);
  assert.equal((await visit("/missing")).status, 404);
  const part = await visit("/sample", { headers: { Range: "bytes=0-3" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("Content-Range"), "bytes 0-3/8");
});

test("old browser links keep the full path, query and fragment, without moving frames", () => {
  const code = readFileSync(new URL("../site/domain.js", import.meta.url), "utf8");
  const path = "/card/?q=one%20two#local%2Bpayload";
  function navigate(origin, framed = false) {
    const calls = [];
    const location = new URL(origin + path);
    location.replace = url => calls.push(url);
    const self = {};
    const window = { self, top: framed ? {} : self };
    runInNewContext(code, { location, window });
    return calls;
  }
  assert.deepEqual(navigate(pages), [home + path]);
  assert.deepEqual(navigate(pages, true), []);
  assert.deepEqual(navigate(home), []);
  assert.deepEqual(navigate("http://localhost:8000"), []);
});

test("a redirect can stop parsing before the deferred menu script runs", () => {
  const script = readFileSync(new URL("../site/family/frame.js", import.meta.url), "utf8");
  const document = { querySelector: () => null };
  assert.doesNotThrow(() => runInNewContext(script, { document }));
});

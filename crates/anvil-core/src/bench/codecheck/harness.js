// The test harness of the Code check sandbox. It runs inside QuickJS with no host functions at
// all: `__files` (path -> source) and `__tests` (paths to run) are the only things it is given.
(function (files, tests) {
  "use strict";
  const stringify = JSON.stringify, freeze = Object.freeze, is = Object.is;
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const state = { registered: 0, passed: 0, failures: [], running: null, done: false, log: "" };
  Object.defineProperty(globalThis, "__report", { value: () => stringify(state), writable: false, configurable: false });

  const show = (v, depth = 0) => {
    if (typeof v === "string") return stringify(v);
    if (v instanceof Error) return `${v.name}: ${v.message}`;
    if (typeof v === "bigint") return `${v}n`;
    if (v instanceof Map) return `Map ${show([...v])}`;
    if (v instanceof Set) return `Set ${show([...v])}`;
    if (typeof v === "function" || typeof v === "symbol" || v === undefined || typeof v === "number") return String(v);
    if (v === null || typeof v === "boolean") return String(v);
    // Not JSON.stringify: it prints undefined in an array as null and leaves it out of objects.
    try {
      if (v instanceof Date) return stringify(v);
      if (depth > 5) return "...";
      if (Array.isArray(v)) return `[${Array.from(v, (x) => show(x, depth + 1)).join(",")}]`;
      return `{${Object.keys(v).map((k) => `${stringify(k)}:${show(v[k], depth + 1)}`).join(",")}}`;
    } catch { return Object.prototype.toString.call(v); }
  };
  const short = (s) => (s.length > 300 ? s.slice(0, 300) + "..." : s);
  const log = (...a) => { if (state.log.length < 2000) state.log += a.map((v) => (typeof v === "string" ? v : show(v))).join(" ") + "\n"; };
  const console = freeze({ log, info: log, warn: log, error: log, debug: log });
  globalThis.console = console;

  const same = (a, b) => {
    if (is(a, b)) return true;
    if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
    if (a instanceof Map && b instanceof Map) return same([...a], [...b]);
    if (a instanceof Set && b instanceof Set) return same([...a], [...b]);
    if (Array.isArray(a) && a.length !== b.length) return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => own(b, k) && same(a[k], b[k]));
  };
  const fail = (m) => { throw new Error(m); };
  const matches = (e, want) => {
    const m = e && e.message !== undefined ? String(e.message) : String(e);
    if (want instanceof RegExp && !want.test(m)) fail(`the error message was ${show(m)}, expected it to match ${want}`);
  };
  const assert = (v, m) => { if (!v) fail(m || `expected a truthy value, got ${show(v)}`); };
  assert.ok = assert;
  assert.equal = assert.strictEqual = (a, b, m) => { if (!is(a, b)) fail(`${m ? m + ": " : ""}expected ${short(show(b))}, got ${short(show(a))}`); };
  assert.notEqual = assert.notStrictEqual = (a, b, m) => { if (is(a, b)) fail(m || `did not expect ${short(show(a))}`); };
  assert.deepEqual = assert.deepStrictEqual = (a, b, m) => { if (!same(a, b)) fail(`${m ? m + ": " : ""}expected ${short(show(b))}, got ${short(show(a))}`); };
  assert.throws = (f, want) => {
    let threw = false, err;
    try { f(); } catch (e) { threw = true; err = e; }
    if (!threw) fail("expected an error to be thrown");
    matches(err, want);
  };
  assert.rejects = async (p, want) => {
    let threw = false, err;
    try { await (typeof p === "function" ? p() : p); } catch (e) { threw = true; err = e; }
    if (!threw) fail("expected the promise to be rejected");
    matches(err, want);
  };

  const cases = [];
  const test = (name, fn) => { state.registered++; cases.push({ name: String(name), fn }); };
  globalThis.test = globalThis.it = test;
  globalThis.describe = (_n, fn) => fn();
  globalThis.assert = assert;

  const cache = Object.create(null);
  const join = (from, p) => {
    const out = from.split("/").slice(0, -1);
    for (const part of p.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") out.pop(); else out.push(part);
    }
    return out.join("/");
  };
  const find = (p) => [p, p + ".js", p + ".json", p + "/index.js"].find((c) => own(files, c));
  const load = (path) => {
    if (cache[path]) return cache[path].exports;
    const module = (cache[path] = { exports: {} });
    if (path.endsWith(".json")) return (module.exports = JSON.parse(files[path]));
    let fn;
    try {
      fn = new Function("module", "exports", "require", files[path]);
    } catch (e) {
      delete cache[path];
      throw new Error(`${path}: ${e.name}: ${e.message}`);
    }
    fn(module, module.exports, (p) => {
      if (p === "assert" || p === "node:assert" || p === "node:assert/strict") return assert;
      if (p === "test" || p === "node:test") return Object.assign(test, { test, it: test, describe: globalThis.describe });
      if (typeof p === "string" && p.startsWith(".")) {
        const hit = find(join(path, p));
        if (hit) return load(hit);
      }
      throw new Error(`Cannot find module '${p}' (from ${path}); this project has no packages`);
    });
    return module.exports;
  };
  // With no memory left even for an error object, QuickJS throws null.
  const record = (name, e) => { if (e === null) e = new Error("out of memory (or the code threw null)"); state.failures.push({ name, error: short(e instanceof Error ? `${e.name === "Error" ? "" : e.name + ": "}${e.message}` : show(e)) }); };

  (async () => {
    for (const t of tests) {
      state.running = t;
      try { load(t); } catch (e) { record(`loading ${t}`, e); }
    }
    for (const c of cases) {
      state.running = c.name;
      try { await c.fn(); state.passed++; } catch (e) { record(c.name, e); }
    }
    state.running = null;
    state.done = true;
  })();
})(JSON.parse(__files), JSON.parse(__tests));

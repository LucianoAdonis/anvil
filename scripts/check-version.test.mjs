// Run with: node --test scripts/check-version.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { problems, versions } from "./check-version.mjs";

const files = (v, w = v, x = v) => ({ "src-tauri/tauri.conf.json": v, "package.json": w, "Cargo.toml": x });

test("the repo's three version files agree", () => {
  const v = versions(new URL("..", import.meta.url).pathname);
  assert.deepEqual(problems(v), [], JSON.stringify(v));
});

test("a final tag must match exactly and be in the notes", () => {
  assert.deepEqual(problems(files("0.6.2"), "v0.6.2", "0.6.2 is a small update"), []);
  assert.match(problems(files("0.6.1"), "v0.6.2", "0.6.2")[0], /does not match/);
  assert.match(problems(files("0.6.2"), "v0.6.2", "0.6.1 notes")[0], /release-notes/);
  assert.match(problems(files("0.6.2", "0.6.1"))[0], /differ/);
});

test("a prerelease tag may carry the plain version", () => {
  assert.deepEqual(problems(files("0.7.0"), "v0.7.0-rc.1"), []);
  assert.deepEqual(problems(files("0.7.0-rc.1"), "v0.7.0-rc.1"), []);
  assert.equal(problems(files("0.6.9"), "v0.7.0-rc.1").length, 1);
});

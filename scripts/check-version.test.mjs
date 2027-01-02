// Run with: node --test scripts/check-version.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { citationVersion, problems, versions } from "./check-version.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const files = (v, w = v, x = v) => ({ "src-tauri/tauri.conf.json": v, "package.json": w, "Cargo.toml": x });

test("the repo's four version files agree", () => {
  const v = versions(root);
  assert.ok(v["CITATION.cff"]);
  assert.deepEqual(problems(v), [], JSON.stringify(v));
});

test("a missing, duplicated, nested or stale citation version cannot pass", () => {
  assert.equal(citationVersion('  version: "1.0.0"'), null);
  assert.equal(citationVersion('version: "1"\nversion: "1"'), null);
  assert.equal(citationVersion('version: "1.0.0"\r\n  version: "2"'), "1.0.0");
  for (const stale of [null, "0.6.1"]) {
    assert.match(problems({ ...files("0.6.2"), "CITATION.cff": stale })[0], /CITATION.cff/);
  }
});

test("Zenodo metadata identifies the software and its author", () => {
  const cff = readFileSync(new URL("../CITATION.cff", import.meta.url), "utf8");
  assert.match(cff, /^type: software$/m);
  assert.match(cff, /^license: MIT$/m);
  assert.match(cff, /^    orcid: "https:\/\/orcid\.org\/0009-0008-8239-8011"$/m);
});

test("a final tag must match exactly and be in the notes", () => {
  assert.deepEqual(problems(files("0.6.2"), "v0.6.2", "0.6.2 is a small update"), []);
  assert.match(problems(files("0.6.1"), "v0.6.2", "0.6.2")[0], /does not match/);
  assert.match(problems(files("0.6.2"), "v0.6.2", "0.6.1 notes")[0], /release-notes/);
  assert.match(problems(files("0.6.2", "0.6.1"))[0], /differ/);
});

test("release notes link the signing and privacy policies and citation for this build", () => {
  const notes = readFileSync(new URL("../.github/release-notes.md", import.meta.url), "utf8");
  const prefix = "https://github.com/LucianoAdonis/anvil/blob/v" + versions(root)["package.json"] + "/";
  for (const [label, path] of [
    ["Code signing policy", "CODE_SIGNING_POLICY.md"],
    ["Privacy and safety", "docs/PRIVACY-AND-SAFETY.md"],
  ]) assert.ok(notes.includes(`[${label}](${prefix}${path})`), "Missing versioned " + label);
  assert.ok(notes.includes("(" + prefix + "CITATION.cff)"));
});

test("a prerelease tag may carry the plain version", () => {
  assert.deepEqual(problems(files("0.7.0"), "v0.7.0-rc.1"), []);
  assert.deepEqual(problems(files("0.7.0-rc.1"), "v0.7.0-rc.1"), []);
  assert.equal(problems(files("0.6.9"), "v0.7.0-rc.1").length, 1);
});

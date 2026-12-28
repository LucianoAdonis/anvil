import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { windowsSigner } from "./windows-signing.mjs";

const ready = {
  HAS_SIGNPATH_TOKEN: "true",
  SIGNPATH_ORGANIZATION_ID: "org",
  SIGNPATH_PROJECT_SLUG: "anvil",
  SIGNPATH_SIGNING_POLICY_SLUG: "release-signing",
};

test("auto chooses SignPath only for a complete configuration and never selects Azure", () => {
  assert.equal(windowsSigner({ HAS_SIGNPATH_TOKEN: "false", HAS_AZURE: "true" }), "none");
  assert.equal(windowsSigner({ ...ready, HAS_AZURE: "true" }), "signpath");
  assert.equal(windowsSigner({ ...ready, WINDOWS_SIGNING: "signpath", REQUIRE_WINDOWS_SIGNED: "true" }), "signpath");
  for (const key of Object.keys(ready)) {
    assert.throws(() => windowsSigner({ ...ready, [key]: " " }), /Missing SIGNPATH_/);
    assert.throws(() => windowsSigner({ [key]: ready[key] }), /Missing SIGNPATH_/);
  }
});

test("explicit choices and required signing cannot silently fall back", () => {
  assert.equal(windowsSigner({ ...ready, WINDOWS_SIGNING: "none" }), "none");
  assert.equal(windowsSigner({ WINDOWS_SIGNING: "azure", HAS_AZURE: "true" }), "azure");
  assert.throws(() => windowsSigner({ WINDOWS_SIGNING: "azure" }), /Azure/);
  assert.throws(() => windowsSigner({ WINDOWS_SIGNING: "signpath" }), /SIGNPATH_API_TOKEN/);
  assert.throws(() => windowsSigner({ WINDOWS_SIGNING: "typo" }), /WINDOWS_SIGNING/);
  assert.throws(() => windowsSigner({ REQUIRE_WINDOWS_SIGNED: "yes" }), /true or false/);
  assert.throws(() => windowsSigner({ REQUIRE_WINDOWS_SIGNED: "true" }), /forbids/);
  assert.throws(() => windowsSigner({ ...ready, REQUIRE_WINDOWS_SIGNED: "TRUE", WINDOWS_SIGNING: "none" }), /forbids/);
});

test("the workflow command exports a mode only after validation", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "anvil-signing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, "github-env");
  const run = (settings) => spawnSync(process.execPath, [fileURLToPath(new URL("./windows-signing.mjs", import.meta.url))], {
    env: { ...settings, GITHUB_ENV: output },
    encoding: "utf8",
  });
  assert.equal(run(ready).status, 0);
  const partial = run({ ...ready, HAS_SIGNPATH_TOKEN: "false" });
  assert.notEqual(partial.status, 0);
  assert.match(partial.stderr, /SIGNPATH_API_TOKEN/);
  assert.equal(readFileSync(output, "utf8"), "WIN_SIGNER=signpath\n");
});

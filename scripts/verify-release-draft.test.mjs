import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { buildManifest } from "./updater-manifest.mjs";
import { verifyDraft } from "./verify-release-draft.mjs";

function fixture(tag = "v1.0.0-check.1", signed = "1.0.0") {
  const repo = "test/anvil";
  // Only minisign metadata is used by the manifest checks. No real key or signing.
  const wrap = (line) => Buffer.from("untrusted comment: fixture\n" + line + "\ntrusted comment: version:" + signed + "\n").toString("base64");
  const config = { version: "1.0.0", plugins: { updater: { pubkey: wrap(Buffer.alloc(42).toString("base64")) } } };
  const sigs = ["Anvil-windows-x64-setup.exe", "Anvil-windows-x64.msi", "updater-macos-universal.app.tar.gz"]
    .map((name) => ({ name, signature: wrap(Buffer.alloc(74).toString("base64")) }));
  const files = new Map([
    ...sigs.flatMap(({ name, signature }) => [[name, "binary"], [name + ".sig", signature]]),
    ...["Anvil-macos-universal.dmg", "anvil-cli-macos-universal.dmg", "anvil-cli-macos-universal.zip",
      "anvil-cli-macos-arm64.zip", "anvil-cli-windows-x64.exe", "Anvil-windows-source.zip",
      "THIRD-PARTY-NOTICES.txt"].map((name) => [name, "file"]),
    ["latest.json", JSON.stringify(buildManifest({ version: tag, repo, tag, sigs }))],
  ]);
  const release = { tag_name: tag, draft: true, prerelease: tag.includes("-") };
  function snapshot() {
    release.assets = [...files].map(([name, data]) => ({
      name, state: "uploaded", size: data.length, digest: "sha256:" + createHash("sha256").update(data).digest("hex"),
    }));
  }
  snapshot();
  return { release, tag, repo, config, read: (name) => files.get(name), files, snapshot };
}

test("complete official and rehearsal drafts use the app's signed version", () => {
  verifyDraft(fixture("v1.0.0"));
  verifyDraft(fixture());
  assert.throws(() => verifyDraft(fixture("v1.0.0-check.1", "0.9.0")), /do not bind/);
});

test("refuses the wrong draft or incomplete uploads", () => {
  const f = fixture();
  for (const edit of [{ tag_name: "v2" }, { draft: false }, { prerelease: false }]) {
    assert.throws(() => verifyDraft({ ...f, release: { ...f.release, ...edit } }));
  }
  f.release.assets[0].size = 0;
  assert.throws(() => verifyDraft(f), /incomplete/);
  f.snapshot();
  f.release.assets.pop();
  assert.throws(() => verifyDraft(f), /incomplete/);
});

test("detects altered signature files, manifest digests and misdirected updater links", () => {
  const f = fixture();
  f.files.set("Anvil-windows-x64.msi.sig", "unexpected");
  assert.throws(() => verifyDraft(f), /Digest mismatch/);
  const g = fixture();
  g.files.set("latest.json", g.read("latest.json").replace("github.com", "example.invalid"));
  assert.throws(() => verifyDraft(g), /Digest mismatch/);
  g.snapshot();
  assert.throws(() => verifyDraft(g), /Unexpected updater URLs/);
});

test("manual validation cannot create releases and rehearsal tags cannot publish", () => {
  const yaml = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.match(yaml, /create-release:\s+if: github.event_name == 'push' && github.ref_type == 'tag' && !github.event.deleted\s+needs: \[verify, preflight\]/);
  assert.match(yaml, /build:\s+needs: create-release/);
  assert.match(yaml, /publish:\s+needs: \[create-release, build\]/);
  assert.match(yaml, /Publish the release\s+if: github.event_name == 'push' && github.ref_type == 'tag' && !github.event.deleted && !contains\(github.ref_name, '-check\.'\)\n/);
  assert.equal(yaml.match(/environment: release$/gm)?.length, 1);
  assert.doesNotMatch(yaml, /APPLE_(CERTIFICATE|CERTIFICATE_PASSWORD|PASSWORD)<</);
});

test("Tauri sees Apple ID fields only when that notarization method was selected", () => {
  const yaml = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.doesNotMatch(yaml, /^ +APPLE_(?:ID|TEAM_ID):/m);
  const builds = yaml.split("      - uses: tauri-apps/tauri-action@").slice(1).map((step) => step.split("        env:")[0]);
  assert.equal(builds.length, 2);
  assert.ok(builds[0].includes("if: (runner.os == 'Windows' && env.WIN_SIGNER != 'signpath') || (runner.os == 'macOS' && env.HAS_APPLE_CERT != 'true')"));
  assert.ok(builds[1].includes("if: runner.os == 'macOS' && env.HAS_APPLE_CERT == 'true'"));
  const apple = yaml.slice(yaml.indexOf("      - name: macOS signing"), yaml.indexOf("      - uses: tauri-apps/"));
  const fallback = apple.indexOf('elif [ -n "$ID" ]');
  assert.ok(fallback > 0);
  assert.ok(apple.indexOf('echo "APPLE_ID=$ID"') > fallback);
  assert.ok(apple.indexOf('echo "APPLE_TEAM_ID=$TEAM_ID"') > fallback);
});

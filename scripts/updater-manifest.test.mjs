// Run with: node --test scripts/updater-manifest.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildManifest, checkSignatures, checkVersions, classify, keyId, signedVersion } from "./updater-manifest.mjs";
import { readFileSync } from "node:fs";

const base = { version: "v0.4.0", repo: "LucianoAdonis/anvil", tag: "v0.4.0", pubDate: "2026-12-01T00:00:00.000Z" };

test("classifies the bundles tauri-action uploads", () => {
  assert.deepEqual(classify("Anvil_0.4.0_x64-setup.exe").keys, ["windows-x86_64"]);
  assert.deepEqual(classify("Anvil_0.4.0_x64_en-US.msi").keys, ["windows-x86_64"]);
  assert.deepEqual(classify("Anvil_0.4.0_universal.app.tar.gz").keys, ["darwin-aarch64", "darwin-x86_64"]);
  assert.deepEqual(classify("Anvil_0.4.0_aarch64.app.tar.gz").keys, ["darwin-aarch64"]);
  assert.deepEqual(classify("Anvil_0.4.0_x64.app.tar.gz").keys, ["darwin-x86_64"]);
  assert.equal(classify("Anvil_0.4.0_universal.dmg"), null);
  assert.equal(classify("anvil-cli-windows-x64.exe"), null);
});

test("classifies the fixed names the release workflow renames the bundles to", () => {
  assert.deepEqual(classify("Anvil-windows-x64-setup.exe").keys, ["windows-x86_64"]);
  assert.equal(classify("Anvil-windows-x64-setup.exe").rank, 2);
  assert.deepEqual(classify("Anvil-windows-x64.msi").keys, ["windows-x86_64"]);
  assert.equal(classify("Anvil-windows-x64.msi").rank, 1);
  assert.deepEqual(classify("updater-macos-universal.app.tar.gz").keys, ["darwin-aarch64", "darwin-x86_64"]);
  assert.equal(classify("Anvil-macos-universal.dmg"), null);
  assert.equal(classify("anvil-cli-macos-arm64.zip"), null);
  assert.equal(classify("anvil-cli-macos-universal.zip"), null);
  assert.equal(classify("anvil-cli-macos-universal.dmg"), null);
  assert.equal(classify("anvil-cli-windows-x64.exe"), null);
});

test("prefers NSIS over MSI and serves both Mac archs from a universal build", () => {
  const m = buildManifest({
    ...base,
    sigs: [
      { name: "Anvil_0.4.0_x64_en-US.msi", signature: "MSI\n" },
      { name: "Anvil_0.4.0_x64-setup.exe", signature: "NSIS\n" },
      { name: "Anvil_0.4.0_universal.app.tar.gz", signature: "MAC" },
    ],
  });
  assert.equal(m.version, "0.4.0");
  assert.equal(m.platforms["windows-x86_64"].signature, "NSIS");
  assert.equal(
    m.platforms["windows-x86_64"].url,
    "https://github.com/LucianoAdonis/anvil/releases/download/v0.4.0/Anvil_0.4.0_x64-setup.exe",
  );
  assert.equal(m.platforms["darwin-aarch64"].signature, "MAC");
  assert.equal(m.platforms["darwin-x86_64"].url, m.platforms["darwin-aarch64"].url);
});

test("falls back to MSI and lets an arch build beat universal", () => {
  const m = buildManifest({
    ...base,
    sigs: [
      { name: "Anvil_0.4.0_aarch64.app.tar.gz", signature: "ARM" },
      { name: "Anvil_0.4.0_universal.app.tar.gz", signature: "UNI" },
      { name: "Anvil_0.4.0_x64_en-US.msi", signature: "MSI" },
    ],
  });
  assert.equal(m.platforms["windows-x86_64"].signature, "MSI");
  assert.equal(m.platforms["darwin-aarch64"].signature, "ARM");
  assert.equal(m.platforms["darwin-x86_64"].signature, "UNI");
});

test("refuses an empty manifest", () => {
  assert.throws(() => buildManifest({ ...base, sigs: [{ name: "x.txt", signature: "" }] }), /no updater bundles/);
});

// Minisign text, base64-wrapped the way Tauri stores keys and .sig files.
const wrap = (comment, raw) => Buffer.from(`untrusted comment: ${comment}\n${raw.toString("base64")}\n`).toString("base64");
const blob = (idHex, rest) => Buffer.concat([Buffer.from("Ed"), Buffer.from(idHex, "hex").reverse(), Buffer.alloc(rest)]);

test("reads the key id of the app's real public key", () => {
  const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  assert.equal(keyId(conf.plugins.updater.pubkey).length, 16);
});

test("refuses signatures made by another key than the app trusts", () => {
  const pub = wrap("minisign public key: E084710D1A89AEF3", blob("E084710D1A89AEF3", 32));
  assert.equal(keyId(pub), "E084710D1A89AEF3");
  const good = { name: "updater-macos-universal.app.tar.gz", signature: wrap("signature from tauri secret key", blob("E084710D1A89AEF3", 64)) };
  const other = { name: "Anvil-windows-x64-setup.exe", signature: wrap("signature from tauri secret key", blob("344BAE49FE51FFB8", 64)) };
  assert.equal(checkSignatures([good], pub), "E084710D1A89AEF3");
  assert.throws(() => checkSignatures([good, other], pub), /344BAE49FE51FFB8/);
});

test("writes installer-specific keys so an MSI install updates through the MSI", () => {
  const m = buildManifest({
    ...base,
    sigs: [
      { name: "Anvil-windows-x64.msi", signature: "MSI" },
      { name: "Anvil-windows-x64-setup.exe", signature: "NSIS" },
      { name: "updater-macos-universal.app.tar.gz", signature: "MAC" },
    ],
  });
  assert.equal(m.platforms["windows-x86_64"].signature, "NSIS");
  assert.equal(m.platforms["windows-x86_64-nsis"].signature, "NSIS");
  assert.equal(m.platforms["windows-x86_64-msi"].signature, "MSI");
  assert.match(m.platforms["windows-x86_64-msi"].url, /Anvil-windows-x64\.msi$/);
  assert.equal(m.platforms["darwin-aarch64-app"].signature, "MAC");
  assert.equal(m.platforms["darwin-x86_64-app"].signature, "MAC");
});

// A .sig as `tauri build` writes it: minisign text with the version in the trusted comment.
const sig = (version) =>
  Buffer.from(`untrusted comment: signature from tauri secret key\nRUQ=\ntrusted comment: timestamp:1765000000\tfile:Anvil_${version}_x64-setup.exe${version ? `\tversion:${version}` : ""}\nAAAA\n`).toString("base64");

test("refuses signatures that bind another version than the tag", () => {
  assert.equal(signedVersion(sig("0.6.1")), "0.6.1");
  assert.equal(signedVersion(sig("")), null);
  checkVersions([{ name: "a", signature: sig("0.6.2") }], "v0.6.2");
  assert.throws(() => checkVersions([{ name: "a", signature: sig("0.6.1") }], "v0.6.2"), /0\.6\.1/);
  assert.throws(() => checkVersions([{ name: "a", signature: sig("") }], "v0.6.2"), /no version/);
});

// Run with: node --test scripts/updater-manifest.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildManifest, classify } from "./updater-manifest.mjs";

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

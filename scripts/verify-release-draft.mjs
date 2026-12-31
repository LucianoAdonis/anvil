#!/usr/bin/env node
// Fail before publishing an incomplete draft, including a signed rehearsal.
// GitHub supplies the inventory. Compare the uploaded manifest and signature digests
// with the files the publish job actually used. Installation tests still verify the binaries.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { buildManifest, checkSignatures, checkVersions } from "./updater-manifest.mjs";

const installers = ["Anvil-windows-x64-setup.exe", "Anvil-windows-x64.msi", "updater-macos-universal.app.tar.gz"];
const required = [
  ...installers.flatMap((name) => [name, name + ".sig"]),
  "Anvil-macos-universal.dmg", "anvil-cli-macos-universal.dmg",
  "anvil-cli-macos-universal.zip", "anvil-cli-macos-arm64.zip", "anvil-cli-windows-x64.exe",
  "Anvil-windows-source.zip", "THIRD-PARTY-NOTICES.txt", "latest.json",
];

export function verifyDraft({ release, repo, tag, config, read }) {
  assert.equal(release.draft, true, "Release must still be a draft");
  assert.equal(release.tag_name, tag, "Unexpected draft tag");
  assert.equal(release.prerelease, tag.includes("-"), "Unexpected prerelease flag");
  const assets = new Map(release.assets.map((file) => [file.name, file]));
  assert.equal(assets.size, release.assets.length, "Duplicate assets");
  for (const name of required) {
    const file = assets.get(name);
    assert.ok(file?.state === "uploaded" && file.size > 0, "Missing or incomplete asset " + name);
    assert.match(file.digest ?? "", /^sha256:[0-9a-f]{64}$/, "Missing digest for " + name);
  }
  function checkedRead(name) {
    const data = read(name);
    const digest = "sha256:" + createHash("sha256").update(data).digest("hex");
    assert.equal(digest, assets.get(name).digest, "Digest mismatch for " + name);
    return data.toString("utf8");
  }
  const sigs = installers.map((name) => ({ name, signature: checkedRead(name + ".sig") }));
  checkSignatures(sigs, config.plugins.updater.pubkey);
  checkVersions(sigs, config.version);
  const actual = JSON.parse(checkedRead("latest.json"));
  const expected = buildManifest({ version: tag, repo, tag, sigs });
  assert.equal(actual.version, expected.version, "Unexpected updater version");
  assert.deepEqual(actual.platforms, expected.platforms, "Unexpected updater URLs or signatures");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  verifyDraft({
    release: JSON.parse(readFileSync("release.json", "utf8")),
    config: JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")),
    repo: process.env.GITHUB_REPOSITORY,
    tag: process.env.GITHUB_REF_NAME,
    read: (name) => readFileSync(name === "latest.json" ? name : "sigs/" + name),
  });
  console.log("Draft inventory, updater metadata and uploaded signature files match.");
}

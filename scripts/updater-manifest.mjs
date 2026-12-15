#!/usr/bin/env node
// Build the Tauri updater manifest (latest.json) from the signatures of a GitHub release.
//
// The release workflow runs this once, after every platform job has uploaded its bundles and
// `.sig` files, so parallel jobs never race to edit one latest.json. Asset names are the ones
// tauri-action uploads, or the fixed names the release workflow renames them to first
// (Anvil-windows-x64-setup.exe, Anvil-windows-x64.msi, updater-macos-universal.app.tar.gz):
//   Anvil_<v>_x64-setup.exe(.sig)          windows-x86_64 (NSIS, preferred) and windows-x86_64-nsis
//   Anvil_<v>_x64_en-US.msi(.sig)          windows-x86_64-msi (and windows-x86_64 when there is no NSIS)
//   Anvil_<v>_universal.app.tar.gz(.sig)   darwin-aarch64 and darwin-x86_64 (and their -app keys)
//   Anvil_<v>_aarch64.app.tar.gz(.sig)     darwin-aarch64
//   Anvil_<v>_x64.app.tar.gz(.sig)         darwin-x86_64
//   Anvil_<v>_amd64.AppImage(.sig)         linux-x86_64
//
// Usage: node scripts/updater-manifest.mjs --dir <folder with .sig files> --repo owner/name
//          --tag v0.4.0 [--notes-file notes.md] [--out latest.json] [--pubkey src-tauri/tauri.conf.json]

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ARCH = { x64: "x86_64", amd64: "x86_64", x86_64: "x86_64", aarch64: "aarch64", arm64: "aarch64", x86: "i686", i686: "i686" };

/** Which updater platform keys a bundle serves, and how strongly (higher wins). `kind` is the
 *  installer type: the updater first looks for `<os>-<arch>-<kind>` (the type the running copy
 *  was installed with), then for the plain `<os>-<arch>` key. */
export function classify(name) {
  let m;
  if ((m = name.match(/[_-](x64|arm64|x86)-setup\.exe$/))) return { keys: [`windows-${ARCH[m[1]]}`], rank: 2, kind: "nsis" };
  if ((m = name.match(/[_-](x64|arm64|x86)(?:_[A-Za-z-]+)?\.msi$/))) return { keys: [`windows-${ARCH[m[1]]}`], rank: 1, kind: "msi" };
  if ((m = name.match(/[_-](universal|aarch64|x64)\.app\.tar\.gz$/))) {
    // An arch-specific build beats the universal one for its own arch.
    return m[1] === "universal" ? { keys: ["darwin-aarch64", "darwin-x86_64"], rank: 1, kind: "app" } : { keys: [`darwin-${ARCH[m[1]]}`], rank: 2, kind: "app" };
  }
  if ((m = name.match(/_(amd64|aarch64)\.AppImage$/))) return { keys: [`linux-${ARCH[m[1]]}`], rank: 2, kind: "appimage" };
  return null;
}

/** The `version:` a Tauri `.sig` binds in its trusted comment (`tauri build` and
 *  `tauri signer sign --app-version` write it), or null when it has none. */
export function signedVersion(tauriBase64) {
  const text = Buffer.from(tauriBase64.trim(), "base64").toString("utf8");
  const comment = text.split(/\r?\n/).find((l) => l.startsWith("trusted comment:"));
  const m = comment?.match(/(?:^|[\s\t])version:(\S+)/);
  return m ? m[1] : null;
}

/** Throw when a signature binds another version than the release (or none): with
 *  `requireSignedVersion` the app rejects those, and a feed whose version is not the signed one
 *  means the tag and the app version disagree. */
export function checkVersions(sigs, version) {
  const want = version.replace(/^v/, "");
  const wrong = sigs.map((s) => ({ name: s.name, got: signedVersion(s.signature) })).filter((s) => s.got !== want);
  if (wrong.length) throw new Error(`signatures do not bind version ${want}: ${wrong.map((s) => `${s.name} (${s.got ?? "no version"})`).join(", ")}. Bump tauri.conf.json, Cargo.toml and package.json to the tag's version.`);
}

/** `sigs`: [{ name: bundle file name (without .sig), signature: .sig file content }]. */
export function buildManifest({ version, repo, tag, notes = "", pubDate = new Date().toISOString(), sigs }) {
  const platforms = {};
  const rank = {};
  for (const { name, signature } of sigs) {
    const c = classify(name);
    if (!c) continue;
    // Installer-specific keys, so an MSI install updates through the MSI (not into a second,
    // per-user NSIS copy) and vice versa.
    for (const key of c.keys) {
      const specific = `${key}-${c.kind}`;
      if ((rank[specific] ?? 0) < c.rank) {
        rank[specific] = c.rank;
        platforms[specific] = { signature: signature.trim(), url: `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}` };
      }
    }
    for (const key of c.keys) {
      if ((rank[key] ?? 0) >= c.rank) continue;
      rank[key] = c.rank;
      platforms[key] = {
        signature: signature.trim(),
        url: `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`,
      };
    }
  }
  if (Object.keys(platforms).length === 0) throw new Error("no updater bundles with signatures found");
  return { version: version.replace(/^v/, ""), notes, pub_date: pubDate, platforms };
}

/** The minisign key id (8 bytes, hex as minisign prints it) of a Tauri public key or `.sig`
 *  file. Both are base64 of minisign's text form; the second line is base64 of
 *  `alg(2) + keyid(8, little-endian) + ...`. */
export function keyId(tauriBase64) {
  const text = Buffer.from(tauriBase64.trim(), "base64").toString("utf8");
  const line = text.split(/\r?\n/)[1];
  if (!line) throw new Error("not a minisign key or signature");
  const raw = Buffer.from(line.trim(), "base64");
  if (raw.length < 10) throw new Error("minisign data too short");
  return Buffer.from(raw.subarray(2, 10)).reverse().toString("hex").toUpperCase();
}

/** Throw when any signature was made by another key than `pubkey` (the app's trusted key).
 *  Signing never checks this, so a wrong TAURI_SIGNING_PRIVATE_KEY (another app's key, or a
 *  regenerated one) would publish updates that every installed copy rejects. */
export function checkSignatures(sigs, pubkey) {
  const want = keyId(pubkey);
  const wrong = sigs.filter((s) => keyId(s.signature) !== want).map((s) => `${s.name} (key ${keyId(s.signature)})`);
  if (wrong.length) throw new Error(`signed with a key the app does not trust (it trusts ${want}): ${wrong.join(", ")}. Set TAURI_SIGNING_PRIVATE_KEY to the key for ${want}, or put the new public key in src-tauri/tauri.conf.json.`);
  return want;
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) out[argv[i].replace(/^--/, "")] = argv[i + 1];
  return out;
}

function main() {
  const a = args(process.argv.slice(2));
  for (const k of ["dir", "repo", "tag"]) if (!a[k]) throw new Error(`missing --${k}`);
  const sigs = readdirSync(a.dir)
    .filter((f) => f.endsWith(".sig"))
    .map((f) => ({ name: f.slice(0, -4), signature: readFileSync(join(a.dir, f), "utf8") }));
  if (a.pubkey) {
    const conf = JSON.parse(readFileSync(a.pubkey, "utf8"));
    const id = checkSignatures(sigs, conf.plugins.updater.pubkey);
    console.log(`signatures match the app's updater key ${id}`);
  }
  // Prerelease tags (v0.7.0-rc.1) may carry the plain version in the app (WiX takes no text
  // prerelease), and the updater never offers them, so only final tags must match exactly.
  if (!(a.version ?? a.tag).includes("-")) checkVersions(sigs, a.version ?? a.tag);
  const manifest = buildManifest({
    version: a.version ?? a.tag,
    repo: a.repo,
    tag: a.tag,
    notes: a["notes-file"] ? readFileSync(a["notes-file"], "utf8") : "",
    sigs,
  });
  writeFileSync(a.out ?? "latest.json", JSON.stringify(manifest, null, 2) + "\n");
  console.log(`latest.json: ${manifest.version} for ${Object.keys(manifest.platforms).sort().join(", ")}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();

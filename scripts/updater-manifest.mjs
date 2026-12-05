#!/usr/bin/env node
// Build the Tauri updater manifest (latest.json) from the signatures of a GitHub release.
//
// The release workflow runs this once, after every platform job has uploaded its bundles and
// `.sig` files, so parallel jobs never race to edit one latest.json. Asset names are the ones
// tauri-action uploads, or the fixed names the release workflow renames them to first
// (Anvil-windows-x64-setup.exe, Anvil-windows-x64.msi, updater-macos-universal.app.tar.gz):
//   Anvil_<v>_x64-setup.exe(.sig)          windows-x86_64 (NSIS, preferred)
//   Anvil_<v>_x64_en-US.msi(.sig)          windows-x86_64 fallback when there is no NSIS
//   Anvil_<v>_universal.app.tar.gz(.sig)   darwin-aarch64 and darwin-x86_64
//   Anvil_<v>_aarch64.app.tar.gz(.sig)     darwin-aarch64
//   Anvil_<v>_x64.app.tar.gz(.sig)         darwin-x86_64
//   Anvil_<v>_amd64.AppImage(.sig)         linux-x86_64
//
// Usage: node scripts/updater-manifest.mjs --dir <folder with .sig files> --repo owner/name
//          --tag v0.4.0 [--notes-file notes.md] [--out latest.json]

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ARCH = { x64: "x86_64", amd64: "x86_64", x86_64: "x86_64", aarch64: "aarch64", arm64: "aarch64", x86: "i686", i686: "i686" };

/** Which updater platform keys a bundle serves, and how strongly (higher wins). */
export function classify(name) {
  let m;
  if ((m = name.match(/[_-](x64|arm64|x86)-setup\.exe$/))) return { keys: [`windows-${ARCH[m[1]]}`], rank: 2 };
  if ((m = name.match(/[_-](x64|arm64|x86)(?:_[A-Za-z-]+)?\.msi$/))) return { keys: [`windows-${ARCH[m[1]]}`], rank: 1 };
  if ((m = name.match(/[_-](universal|aarch64|x64)\.app\.tar\.gz$/))) {
    // An arch-specific build beats the universal one for its own arch.
    return m[1] === "universal" ? { keys: ["darwin-aarch64", "darwin-x86_64"], rank: 1 } : { keys: [`darwin-${ARCH[m[1]]}`], rank: 2 };
  }
  if ((m = name.match(/_(amd64|aarch64)\.AppImage$/))) return { keys: [`linux-${ARCH[m[1]]}`], rank: 2 };
  return null;
}

/** `sigs`: [{ name: bundle file name (without .sig), signature: .sig file content }]. */
export function buildManifest({ version, repo, tag, notes = "", pubDate = new Date().toISOString(), sigs }) {
  const platforms = {};
  const rank = {};
  for (const { name, signature } of sigs) {
    const c = classify(name);
    if (!c) continue;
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

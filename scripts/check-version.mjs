#!/usr/bin/env node
// One version everywhere: src-tauri/tauri.conf.json (the installers and the updater's signed
// version), package.json, the workspace Cargo.toml (the binaries' ProductVersion) and CITATION.cff.
//
//   node scripts/check-version.mjs                 the four files agree (CI)
//   node scripts/check-version.mjs --tag v0.6.2    ...and agree with the tag (release.yml)
//
// A final tag (v0.6.2) must equal the files' version exactly, and .github/release-notes.md must
// mention it: latest.json takes its version from the tag, so a forgotten bump would make every
// installed copy update to the same version again and again. A prerelease tag (v0.7.0-rc.1) may
// carry its full version in the files or only the plain one (WiX takes no text prerelease).
// To bump: change the four files (and run `cargo check` so Cargo.lock follows), then tag.

import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Keep a single quoted top-level version in this repository's CFF template.
// A nested reference's version cannot identify this software release.
export function citationVersion(cff) {
  const rows = cff.split(/\r?\n/).filter((line) => /^version:/.test(line));
  return rows.length === 1 ? rows[0].match(/^version:\s*"([^"]+)"\s*$/)?.[1] ?? null : null;
}

export function versions(root = ".") {
  const read = (p) => readFileSync(new URL(p, pathToFileURL(root.endsWith("/") ? root : root + "/")), "utf8");
  const cargo = read("Cargo.toml").match(/^\[workspace\.package\][^[]*?^version\s*=\s*"([^"]+)"/m);
  return {
    "src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
    "package.json": JSON.parse(read("package.json")).version,
    "Cargo.toml": cargo ? cargo[1] : null,
    "CITATION.cff": citationVersion(read("CITATION.cff")),
  };
}

/** Problems with `files` (path -> version) against `tag` (optional) and the release notes. */
export function problems(files, tag, notes = "") {
  const out = [];
  const values = [...new Set(Object.values(files))];
  if (values.length !== 1 || !values[0]) {
    out.push(`the versions differ: ${Object.entries(files).map(([f, v]) => `${f} ${v}`).join(", ")}`);
    return out;
  }
  if (!tag) return out;
  const version = values[0];
  const want = tag.replace(/^v/, "");
  const prerelease = want.includes("-");
  const ok = prerelease ? version === want || version === want.split("-")[0] : version === want;
  if (!ok) out.push(`tag ${tag} does not match version ${version} in ${Object.keys(files).join(", ")}`);
  if (!prerelease && !notes.includes(want)) out.push(`.github/release-notes.md does not mention ${want}`);
  return out;
}

function main() {
  const i = process.argv.indexOf("--tag");
  const tag = i > 0 ? process.argv[i + 1] : undefined;
  const files = versions();
  const notes = tag ? readFileSync(".github/release-notes.md", "utf8") : "";
  const found = problems(files, tag, notes);
  if (existsSync(".zenodo.json")) found.push(".zenodo.json overrides CITATION.cff on Zenodo. Review both metadata sources.");
  for (const p of found) console.log(`::error::${p}`);
  if (found.length) process.exit(1);
  console.log(`version ${Object.values(files)[0]}${tag ? ` matches ${tag}` : ""}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();

// Keeps the SignPath artifact configurations in step with what the build actually produces.
// SignPath rejects a signing request whose zip does not match the configuration exactly
// (every path must match one file unless it says otherwise), and that failure only shows up
// in a tagged release run, after someone has approved it. These checks catch the drift here.
//
// Run: node --test scripts/signpath-config.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { classify } from "./updater-manifest.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
const workflow = read(".github/workflows/release.yml");
const configDir = ".signpath/artifact-configurations/";
const configs = Object.fromEntries(
  readdirSync(new URL(configDir, root))
    .filter((f) => f.endsWith(".xml"))
    .map((f) => [f.slice(0, -4), read(configDir + f)]),
);

/** Attributes of every <tag ...> element in a (comment-stripped) XML string. */
function elements(xml, tag) {
  // Keep a separator so removing a comment cannot join fragments into a new tag.
  // Release preflight runs before any npm dependencies are installed.
  const body = xml.replace(/<!--[\s\S]*?-->/g, " ");
  return [...body.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, "g"))].map((m) =>
    Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])),
  );
}

test("commented signing rules cannot be read as active XML", () => {
  assert.deepEqual(elements('<!-- <pe-file name="ignore"/> --><pe-file name="keep"/>', "pe-file"), [{ name: "keep" }]);
  assert.deepEqual(elements('<pe-<!-- ignored -->file name="joined"/>', "pe-file"), []);
});

const withVersion = (s) => s.replaceAll("${version}", conf.version);

test("there are exactly the two configurations the workflow submits", () => {
  assert.deepEqual(Object.keys(configs).sort(), ["binaries", "installers"]);
  const slugs = [...workflow.matchAll(/artifact-configuration-slug:\s*(\S+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(slugs, ["binaries", "installers"]);
});

for (const [slug, xml] of Object.entries(configs)) {
  test(`${slug}: v1 schema, a zip root, a required version parameter`, () => {
    assert.match(xml, /<artifact-configuration xmlns="http:\/\/signpath\.io\/artifact-configuration\/v1">/);
    assert.equal(elements(xml, "zip-file").length, 1, "actions/upload-artifact hands SignPath a zip");
    assert.deepEqual(elements(xml, "parameter"), [{ name: "version", required: "true" }]);
  });

  test(`${slug}: every PE file is restricted to the product name and version`, () => {
    const pes = elements(xml, "pe-file");
    assert.ok(pes.length > 0);
    for (const pe of pes) {
      assert.equal(pe["product-name"], conf.productName, pe.path);
      assert.equal(pe["product-version"], "${version}", pe.path);
    }
  });

  test(`${slug}: every file is signed, none only listed`, () => {
    const files = [...elements(xml, "pe-file"), ...elements(xml, "msi-file")];
    const signs = elements(xml, "authenticode-sign");
    assert.equal(signs.length, files.length);
  });
}

test("binaries: the paths are the exe names cargo builds", () => {
  const app = read("src-tauri/Cargo.toml").match(/^name = "([^"]+)"/m)[1];
  const cli = read("crates/anvil-cli/Cargo.toml").match(/\[\[bin\]\]\s*name = "([^"]+)"/)[1];
  const paths = elements(configs.binaries, "pe-file").map((p) => p.path).sort();
  assert.deepEqual(paths, [`${app}.exe`, `${cli}.exe`].sort());
  // The workflow copies exactly these two files into the zip.
  assert.ok(workflow.includes(`cp target/release/${app}.exe target/release/${cli}.exe signpath/unsigned-binaries/`));
});

test("installers: the paths are Tauri's bundle names, and the updater manifest accepts them", () => {
  const nsis = withVersion(elements(configs.installers, "pe-file")[0].path);
  const msi = withVersion(elements(configs.installers, "msi-file")[0].path);
  assert.equal(nsis, `${conf.productName}_${conf.version}_x64-setup.exe`);
  assert.equal(msi, `${conf.productName}_${conf.version}_x64_en-US.msi`);
  assert.deepEqual(classify(nsis), { keys: ["windows-x86_64"], rank: 2, kind: "nsis" });
  assert.deepEqual(classify(msi), { keys: ["windows-x86_64"], rank: 1, kind: "msi" });
  assert.equal(elements(configs.installers, "msi-file")[0].subject, conf.productName);
});

test("the workflow pins the SignPath action to a commit", () => {
  const uses = [...workflow.matchAll(/uses:\s*signpath\/github-action-submit-signing-request@(\S+)/g)].map((m) => m[1]);
  assert.equal(uses.length, 2);
  for (const ref of uses) assert.match(ref, /^[0-9a-f]{40}$/);
});

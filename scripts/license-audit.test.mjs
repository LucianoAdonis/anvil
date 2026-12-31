import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkInputs, checkMark, checkNpm, checkModules, licenseChoice, licenseFiles, record, requireText } from "./license-audit.mjs";

const fixture = t => {
  const dir = mkdtempSync(join(tmpdir(), "anvil-license-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("npm review is exact and fails closed on missing, custom and mixed terms", () => {
  checkNpm("lib", "1", "MIT OR Apache-2.0", true);
  for (const license of [undefined, "", "UNLICENSED", "MIT AND LicenseRef-Custom", "MIT OR unknown", "MIT-NC"]) {
    assert.throws(() => checkNpm("lib", "1", license, true), /Review npm/);
  }
});

test("the server renderer exception is specific to its version and scope", () => {
  const name = "@resvg/resvg-wasm";
  checkNpm(name, "2.6.2", "MPL-2.0", false);
  for (const args of [[name, "2.6.2", true], [name, "2.6.3", false], ["other", "2.6.2", false]]) {
    assert.throws(() => checkNpm(args[0], args[1], "MPL-2.0", args[2]), /Review npm/);
  }
});

test("distribution choices keep cumulative terms and reject unfamiliar expressions", () => {
  assert.equal(licenseChoice("MIT/Apache-2.0"), "MIT");
  assert.equal(licenseChoice("BSD-3-Clause/MIT"), "BSD-3-Clause");
  assert.equal(licenseChoice("CC0-1.0 OR MIT-0 OR Apache-2.0"), "Apache-2.0");
  assert.equal(licenseChoice("Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT"), "MIT");
  assert.equal(licenseChoice("(MIT OR Apache-2.0) AND Unicode-3.0"), "MIT AND Unicode-3.0");
  assert.equal(licenseChoice("Apache-2.0 AND ISC"), "Apache-2.0 AND ISC");
  for (const expr of ["", "MIT OR LicenseRef-Custom", "MIT OR ISC AND unknown", "MIT AND Zlib"])
    assert.throws(() => licenseChoice(expr), /Review license/);
});

test("pnpm paths, scoped packages and an unreported version", () => {
  const path = "C:\\app\\node_modules\\.pnpm\\pkg@1\\node_modules\\@scope\\pkg\\dist\\index.js";
  const manifest = dir => {
    assert.equal(dir, "C:/app/node_modules/.pnpm/pkg@1/node_modules/@scope/pkg");
    return { name: "@scope/pkg", version: "1" };
  };
  checkModules([path, "/app/src/main.ts"], new Set(["@scope/pkg@1"]), manifest);
  assert.throws(() => checkModules([path], new Set(["@scope/pkg@2"]), manifest), /@scope\/pkg@1/);
});

test("nested notices are preserved but other package copies are excluded", t => {
  const dir = fixture(t);
  mkdirSync(join(dir, "third_party"));
  mkdirSync(join(dir, "node_modules"));
  writeFileSync(join(dir, "node_modules", "LICENSE"), "unrelated");
  writeFileSync(join(dir, "third_party", "NOTICE.txt"), "copyright\r\nowner");
  writeFileSync(join(dir, "LICENSE.spdx"), "metadata".repeat(100));
  const texts = licenseFiles(dir, "cargo:example@1");
  assert.deepEqual(texts.map(t => t.name), ["LICENSE.spdx", "third_party/NOTICE.txt"]);
  assert.equal(texts[1].text, "copyright\nowner");
  assert.throws(() => requireText("example", texts), /Missing usable/);
  writeFileSync(join(dir, "LICENSE"), readFileSync(new URL("../LICENSE", import.meta.url)));
  requireText("example", licenseFiles(dir, "cargo:example@1"));
});

test("unreviewed native files and bundled example binaries require review", t => {
  const dir = fixture(t);
  writeFileSync(join(dir, "helper.DLL"), "fixture");
  assert.throws(() => licenseFiles(dir, "cargo:example@1"), /Review prebuilt file/);
  const other = fixture(t);
  const name = "examples/jsm/libs/draco/draco_decoder.wasm";
  mkdirSync(join(other, "examples/jsm/libs/draco"), { recursive: true });
  writeFileSync(join(other, name), "fixture");
  assert.deepEqual(licenseFiles(other, "npm:three@0.188.0"), []);
  assert.throws(() => licenseFiles(other, "npm:three@0.189.0"), /Review prebuilt file/);
  assert.throws(() => checkModules(["/node_modules/three/" + name + "?url"], new Set()), /bundled binary/);
});

test("pdf.js files that are not shipped need no notice, and a new version needs a review", t => {
  const dir = fixture(t);
  for (const folder of ["wasm", "standard_fonts"]) mkdirSync(join(dir, folder));
  for (const name of ["LICENSE", "wasm/LICENSE_QCMS", "wasm/LICENSE_QUICKJS", "standard_fonts/LICENSE_FOXIT", "wasm/qcms_bg.wasm"]) writeFileSync(join(dir, name), "fixture");
  assert.deepEqual(licenseFiles(dir, "npm:pdfjs-dist@6.5.438").map(t => t.name), ["LICENSE", "wasm/LICENSE_QCMS", "upstream/pdfjs.txt"]);
  assert.throws(() => licenseFiles(dir, "npm:pdfjs-dist@6.5.439"), /Review prebuilt file/);
});

test("refreshing snapshots cannot silently bless changed native code, terms or fonts", () => {
  const pin = { "loader.lib": { sha256: "a".repeat(64), review: "fixture" } };
  const good = ["loader.lib", "a".repeat(64)];
  checkInputs(new Map([good]), pin);
  for (const entries of [[], [["loader.lib", "b".repeat(64)]], [good, ["extra.woff2", "a".repeat(64)]]])
    assert.throws(() => checkInputs(new Map(entries), pin), /Review native/);
});

test("a new or edited logo needs a permission review even in update mode", () => {
  assert.throws(() => checkMark("src/assets/engines/msty.svg", "unknown"), /permission/);
  assert.throws(() => checkMark("src/assets/tools/git.svg", "changed"), /permission/);
});

test("check mode reports changed evidence without approving it", t => {
  const file = join(fixture(t), "report.csv");
  record(file, "original\n", true);
  record(file, "original\n", false);
  assert.throws(() => record(file, "changed\n", false), /Review/);
  assert.equal(readFileSync(file, "utf8"), "original\n");
});

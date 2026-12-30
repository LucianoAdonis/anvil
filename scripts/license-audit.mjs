// Inventory the Windows and universal macOS binaries. See docs/licensing/README.md.
// cargo-deny checks SPDX expressions for Rust. Keep the npm policy deliberately
// small and exact: a new compound expression always needs human review.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const evidence = join(root, "docs/licensing");
const out = join(root, "target/license-audit");
const read = path => readFileSync(path, "utf8").replaceAll("\r\n", "\n").replace(/[ \t]+$/gm, "").trimEnd();
const hash = data => createHash("sha256").update(data).digest("hex");
const run = (bin, args) => execFileSync(bin, args, { cwd: root, encoding: "utf8", maxBuffer: 32 << 20 });
const key = p => p.name + "@" + p.version;
const sortBy = fn => (a, b) => fn(a) < fn(b) ? -1 : fn(a) > fn(b) ? 1 : 0;
const csv = rows => rows.map(row => row.map(value => {
  const s = String(value);
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}).join(",")).join("\n") + "\n";

export function checkNpm(name, version, license, desktop) {
  const ordinary = ["MIT", "Apache-2.0", "ISC", "BSD-3-Clause", "Apache-2.0 OR MIT", "MIT OR Apache-2.0"];
  // Convex's server-side card renderer. A desktop import requires a new review.
  if (!desktop && name === "@resvg/resvg-wasm" && version === "2.6.2" && license === "MPL-2.0") return;
  if (!ordinary.includes(license)) throw new Error(`Review npm license for ${name}@${version}: ${license}`);
}

// Each text comes from the matching upstream version. See the provenance table.
// The Rust and JS sides of each Tauri plugin share their upstream license.
const supplements = new Map([
  ["cargo:alloc-stdlib@0.3.0", "alloc-stdlib"],
  ["cargo:rquickjs-core@0.15.0", "rquickjs"],
  ["cargo:rquickjs-sys@0.15.0", "rquickjs"],
  ["cargo:webview2-com@0.39.1", "webview2-rs"],
  ["cargo:webview2-com-sys@0.39.1", "webview2-rs"],
  ["cargo:mac-notification-sys@0.6.16", "mac-notification-sys"],
  ...["block2@0.6.2", "dispatch2@0.3.1", "objc2@0.6.5", "objc2-encode@4.1.0",
    "objc2-exception-helper@0.1.1", "objc2-app-kit@0.3.2", "objc2-core-foundation@0.3.2",
    "objc2-foundation@0.3.2", "objc2-io-kit@0.3.2", "objc2-osa-kit@0.3.2",
    "objc2-quartz-core@0.3.2", "objc2-uniform-type-identifiers@0.3.2", "objc2-web-kit@0.3.2"].map(pkg => ["cargo:" + pkg, "objc2"]),
  ["npm:@react-three/fiber@9.8.2", "fiber"],
  ["npm:qrcode-generator@2.0.4", "qrcode"],
  // Its legacy build carries core-js and a Brotli decoder without their notices.
  ["npm:pdfjs-dist@6.5.438", "pdfjs"],
]);

const nativeInputs = new Map([
  ["cargo:webview2-com-sys@0.39.1", "x64/WebView2LoaderStatic.lib"],
  ["cargo:windows_x86_64_msvc@0.53.1", "lib/windows.0.53.0.lib"],
]);
const binary = /\.(?:a|lib|obj|dll|exe|sys|node|wasm)$/i;

// Account for prebuilt files even when their package declares a permissive
// license. These exceptions are for files outside the Windows MSVC build.
function checkBinary(id, name) {
  if (nativeInputs.get(id) === name) return;
  if (id === "cargo:webview2-com-sys@0.39.1" &&
      /^(x86|x64|arm64)\/WebView2Loader(Static\.lib|\.dll(\.lib)?)$/.test(name)) return;
  if (id === "cargo:rquickjs-sys@0.15.0" && name === "vendor/wasi-libc/lib/libc.a") return;
  if (id === "cargo:wry@0.58.2" && name === "examples/custom_protocol/wasm.wasm") return;
  if (id === "npm:three@0.188.0" &&
      /^examples\/jsm\/libs\/(draco\/(gltf\/)?draco_decoder|basis\/basis_transcoder)\.wasm$/.test(name)) return;
  // Anvil only takes text out of PDFs: useWasm is off and nothing in wasm/ is bundled.
  if (id === "npm:pdfjs-dist@6.5.438" && /^wasm\/(jbig2|openjpeg|qcms_bg|quickjs-eval)\.wasm$/.test(name)) return;
  throw new Error("Review prebuilt file " + id + "/" + name);
}

export function licenseFiles(dir, id) {
  const texts = [];
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile() && (binary.test(f.name) || /^(?:licen[cs]e|copying|copyright|notice|unlicense)(?:$|[._-])/i.test(f.name)))
    .map(f => relative(dir, join(f.parentPath, f.name)).replaceAll("\\", "/")).sort();
  for (const name of files) {
    if (name.startsWith("node_modules/")) continue;
    if (binary.test(name)) {
      checkBinary(id, name);
      continue;
    }
    // Do not walk another dependency's copy or the WASM-only C library.
    if (name.startsWith("vendor/wasi-libc/")) continue;
    // Terms for pdf.js files Anvil does not ship: font, character map and color data, and QuickJS.
    // The other texts in wasm/ also cover code inside its worker.
    if (id.startsWith("npm:pdfjs-dist@") && /^(?:cmaps|iccs|standard_fonts|image_decoders)\/|QUICKJS/.test(name)) continue;
    const text = read(join(dir, name));
    if (text) texts.push({ name, text });
  }
  const extras = supplements.has(id) ? [supplements.get(id)] : [];
  if (id === "cargo:webview2-com-sys@0.39.1") extras.push("webview2-license", "webview2-notice");
  for (const extra of extras) {
    const name = "upstream/" + extra + ".txt";
    texts.push({ name, text: read(join(evidence, name)) });
    // Upstream links to MIT. Include the permission text offline as well.
    if (extra === "objc2") texts.push({
      name: "MIT terms",
      text: "objc2 contributors (https://github.com/madsmtm/objc2)\n\n" +
        read(join(root, "LICENSE")).split("\n").slice(4).join("\n"),
    });
  }
  return texts;
}

export function requireText(id, texts) {
  if (!texts.some(({ name, text }) => !/\.spdx$/i.test(name) && /(?:licen[cs]e|copying|upstream)/i.test(name) && text.length >= 400 &&
      !text.includes("\u0000") && !text.includes("\uFFFD"))) {
    throw new Error("Missing usable license text for " + id);
  }
}

function cratesFor(target) {
  const metadata = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1", "--filter-platform", target]));
  const packages = new Map();
  for (const p of metadata.packages) {
    if (packages.has(key(p))) throw new Error("Ambiguous Cargo source for " + key(p));
    packages.set(key(p), p);
  }
  const rows = new Map();
  for (const [scope, pkg] of [["desktop", "anvil-app"], ["cli", "anvil-cli"]]) {
    const tree = run("cargo", ["tree", "--locked", "--target", target, "-p", pkg,
      ...(scope === "desktop" ? ["--features", "tauri/custom-protocol"] : []),
      "--edges", "normal,no-proc-macro", "--prefix", "none", "--format", "{p}"]);
    for (const line of tree.trim().split(/\r?\n/)) {
      const match = /^(\S+) v(\S+)/.exec(line);
      const p = match && packages.get(match[1] + "@" + match[2]);
      if (!p || !p.license) throw new Error("Unresolved Cargo package or license: " + line);
      if (metadata.workspace_members.includes(p.id)) continue;
      if (p.license.includes("MPL-2.0") && key(p) !== "option-ext@0.2.0")
        throw new Error("Review MPL source availability for " + key(p));
      const dir = dirname(p.manifest_path);
      if (!p.source && !dir.startsWith(join(root, "vendor/"))) throw new Error("Review local crate " + p.id);
      const id = "cargo:" + key(p);
      if (!rows.has(id)) rows.set(id, {
        id, license: p.license, scopes: new Set(), dir,
        source: p.source ? `https://crates.io/crates/${p.name}/${p.version}` : "vendor/" + p.name,
        texts: licenseFiles(dir, id),
      });
      rows.get(id).scopes.add(scope);
    }
  }
  return rows;
}

// Record choices for the expressions actually reviewed here. cargo-deny
// validates the Rust SPDX policy independently. Never simplify a new AND.
export function licenseChoice(expression) {
  if (expression === "Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT") return "MIT";
  if (expression === "(MIT OR Apache-2.0) AND Unicode-3.0") return "MIT AND Unicode-3.0";
  if (["Apache-2.0 AND ISC", "Apache-2.0 AND MIT", "BSD-3-Clause AND MIT"].includes(expression)) return expression;
  // Historical Cargo slash syntax indicates alternatives. This crate ships BSD text.
  if (expression === "BSD-3-Clause/MIT") return "BSD-3-Clause";
  const terms = expression.split(/\s*\/\s*| OR /);
  const approved = ["MIT", "Apache-2.0", "BSD-3-Clause", "Zlib", "ISC", "MPL-2.0", "Unicode-3.0"];
  const choice = approved.find(term => terms.includes(term));
  if (!choice || !terms.every(t => [...approved, "MIT-0", "0BSD", "Unlicense", "CC0-1.0", "BSL-1.0"].includes(t)))
    throw new Error("Review license choices for " + expression);
  return choice;
}

export function checkModules(modules, included, manifest = dir => JSON.parse(read(join(dir, "package.json")))) {
  const seen = new Set();
  for (const id of modules) {
    const normalized = id.replaceAll("\\", "/").replace(/^\0/, "");
    if (binary.test(normalized.split("?")[0])) throw new Error("Review bundled binary module " + id);
    if (!normalized.includes("/node_modules/")) continue;
    const prefix = normalized.slice(0, normalized.lastIndexOf("/node_modules/") + "/node_modules/".length);
    const path = normalized.slice(prefix.length);
    const name = path.split("/").slice(0, path.startsWith("@") ? 2 : 1).join("/");
    const dir = prefix + name;
    if (seen.has(dir)) continue;
    const pkg = key(manifest(dir));
    if (!included.has(pkg)) throw new Error("Missing from Vite license output: " + pkg);
    seen.add(dir);
  }
}

async function desktopJs(rows) {
  const { build } = await import("vite");
  const result = await build({ logLevel: "error", build: { write: false, license: { fileName: "licenses.json" } } });
  const chunks = [result].flat().flatMap(build => build.output);
  for (const file of chunks) {
    if (binary.test(file.fileName)) throw new Error("Review emitted binary " + file.fileName);
  }
  const packages = JSON.parse(chunks.find(file => file.fileName === "licenses.json").source);
  if (!packages.length) throw new Error("Empty desktop dependency list");
  const modules = chunks.filter(c => c.type === "chunk").flatMap(c => Object.keys(c.modules));
  const included = new Map(packages.map(p => [key(p), p.identifier]));
  checkModules(modules, included);
  const args = ["licenses", "list", "--prod", "--json"];
  const pnpm = process.env.npm_execpath || "pnpm";
  const prod = JSON.parse(/\.[cm]?js$/i.test(pnpm)
    ? run(process.execPath, [pnpm, ...args]) : run(pnpm, args));
  const all = new Map();
  for (const list of Object.values(prod)) {
    for (const entry of list) {
      for (const path of entry.paths) {
        const p = JSON.parse(read(join(path, "package.json")));
        const pkg = key(p);
        const desktop = included.has(pkg);
        checkNpm(p.name, p.version, p.license, desktop);
        all.set(pkg, [pkg, p.license, desktop ? "desktop" : "outside desktop bundle"]);
        if (!desktop) continue;
        if (p.license !== included.get(pkg)) throw new Error("Vite and npm license mismatch for " + pkg);
        const id = "npm:" + pkg;
        const texts = licenseFiles(path, id);
        if (["@tauri-apps/plugin-process", "@tauri-apps/plugin-opener"].includes(p.name)) {
          const rust = rows.get("cargo:" + pkg.replace("@tauri-apps/", "tauri-"));
          if (!rust) throw new Error("Review plugin version " + pkg);
          texts.push(...rust.texts.filter(t => t.name.startsWith("LICENSE_")));
        }
        rows.set(id, { id, license: p.license, scopes: ["desktop"], source: "https://www.npmjs.com/package/" +
          p.name + "/v/" + p.version, texts });
      }
    }
  }
  for (const pkg of included.keys()) {
    if (!all.has(pkg)) throw new Error("Untracked production dependency: " + pkg);
  }
  writeFileSync(join(out, "npm-production.csv"), csv([["package", "declaration", "scope"],
    ...[...all.values()].sort(sortBy(r => r[0]))]));
  console.log(`${included.size} of ${all.size} production npm package versions in the Vite license report.`);
  return modules;
}

// The virtual module loader and preload helpers have no package row in Vite's
// output. Include the core licenses, separately from the production graph.
function runtimeNotices() {
  const vite = createRequire(import.meta.url).resolve("vite/package.json");
  const rolldown = createRequire(vite).resolve("rolldown/package.json");
  return [[vite, "LICENSE.md"], [rolldown, "LICENSE"]].map(([path, file]) => {
    const p = JSON.parse(read(path));
    if (p.license !== "MIT") throw new Error("Review bundler runtime " + key(p));
    const text = read(join(dirname(path), file)).split("# Licenses of bundled dependencies")[0].trimEnd();
    requireText(key(p), [{ name: file, text }]);
    return key(p) + " (desktop runtime helpers)\n" + text;
  });
}

function installerNotices() {
  const cli = JSON.parse(read("node_modules/@tauri-apps/cli/package.json"));
  if (cli.version !== "2.13.1") throw new Error("Recheck installer inputs for " + key(cli));
  return [
    "Windows installer components (desktop only)",
    "NSIS 3.13 including LZMA\nhttps://sourceforge.net/projects/nsis/files/NSIS%203/3.13/\n" + read(join(evidence, "upstream/nsis.txt")),
    read(join(evidence, "upstream/nsis-dl.txt")),
    read(join(evidence, "upstream/nsis-modern-ui.txt")),
    "nsis_tauri_utils 0.6.1\nhttps://github.com/tauri-apps/nsis-tauri-utils/tree/nsis_tauri_utils-v0.6.1\n" +
      read(join(evidence, "upstream/nsis-tauri-utils.txt")),
    "WiX 3.14.1 UI and custom action source\nhttps://github.com/wixtoolset/wix3/archive/b40e9a32c24033e11b77baf2c91a704382f898ed.zip\n" +
      read(join(evidence, "upstream/wix.txt")),
  ];
}

// Reviewed artwork only. Adding a source citation alone cannot authorize a mark.
const marks = new Map([
  ["src/assets/engines/llamacpp.svg", "ce48c0f8e98aa4099b6f04a65b76bc32bc00c8fa39d58f15da9b73905f1918f1"],
  ["src/assets/integrations/curl.svg", "e1686432a1d35991f4a48b8a4ccaaa9d5a009c9ad116b2accd4e0e5b0389d417"],
  ["src/assets/tools/git.svg", "1080a5430edb6278dc03e4b04efc16c8bed5b943408d648ad721a28836814220"],
  ["src/assets/tools/github.svg", "bce494189797623c34e39a41c2c38a132bdca23ce4e6ac06b70116ed7e91ce26"],
  ["src/assets/previews/kdiskmark.webp", "42248b88b113b9e740917211a9c2bdf1811fedc2de0032ee7ca9bd391159a71c"],
  ["src/assets/previews/macmon.webp", "80a03c9be05230ef67162dccf90af4cf11307240b70a224370ebb6318926e921"],
  ["src/assets/previews/memtest86plus.webp", "5a3a5fef0a96d1088e1b24728146a490bbfa9431bced51f40a93faea72ed6e6f"],
]);

export function checkMark(name, digest) {
  if (!marks.has(name) || marks.get(name) !== digest) throw new Error("Review artwork permission for " + name);
}

function assets(modules, rows) {
  const files = [["file", "sha256", "review"]];
  for (const folder of ["src/assets", "public", "src-tauri/icons"]) {
    for (const name of readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter(f => f.isFile()).map(f => join(f.parentPath, f.name).replaceAll("\\", "/")).sort()) {
      const group = name.split("/")[2];
      const digest = hash(readFileSync(name));
      let review;
      if (folder === "src/assets") {
        checkMark(name, digest);
        if (!modules.some(m => m.replaceAll("\\", "/").split("?")[0].endsWith("/" + name)))
          throw new Error("Review unreferenced asset " + name);
        const preview = group === "previews";
        review = preview ? "OTHER-BENCHMARKS" : ({ engines: "ENGINE-LOGOS", integrations: "INTEGRATION-LOGOS", tools: "TOOL-LOGOS" })[group];
        if (!review || !read("docs/" + review + ".md").includes("`" + name.split("/").pop() + "`"))
          throw new Error("No provenance entry for " + name);
        review = (preview ? "screenshot" : "mark") + ": review docs/" + review + ".md";
      } else if (name.startsWith("public/fonts/d-din/")) {
        review = "D-DIN: OFL-1.1 and COPYING.txt";
      } else if (folder === "src-tauri/icons" || /^public\/favicon(-32\.png|\.svg)$/.test(name)) {
        review = "Anvil artwork";
      } else throw new Error("Review new public asset " + name);
      files.push([name, digest, review]);
    }
  }
  for (const [id, file] of nativeInputs) {
    const p = rows.get(id);
    if (!p) throw new Error("Review new native library inputs for " + id);
    files.push([id + "/" + file, hash(readFileSync(join(p.dir, file))), "native input: see README.md"]);
  }
  return csv(files);
}

export function record(filename, data, update) {
  if (update) writeFileSync(filename, data);
  else if (read(filename) !== data.trimEnd()) throw new Error(`${filename} changed. Review, then run pnpm licenses:update`);
}

async function main() {
  process.chdir(root);
  const update = process.argv.includes("--update");
  mkdirSync(out, { recursive: true });
  const rows = cratesFor("x86_64-pc-windows-msvc");
  const apple = cratesFor("aarch64-apple-darwin");
  const intel = cratesFor("x86_64-apple-darwin");
  for (const key of new Set([...apple.keys(), ...intel.keys()])) {
    if (!apple.has(key) || !intel.has(key) || [...apple.get(key).scopes].join() !== [...intel.get(key).scopes].join())
      throw new Error("Review architecture-specific Mac dependency " + key);
  }
  const modules = await desktopJs(rows);
  for (const [id, p] of rows) if (id.startsWith("npm:")) apple.set(id, p);
  const header = ["package", "scope", "declared license", "selected license", "source", "license and notice files", "text sha256"];
  const inventory = packages => csv([header, ...[...packages.values()].sort(sortBy(p => p.id)).map(p =>
    [p.id, [...p.scopes].join("+"), p.license, licenseChoice(p.license), p.source,
      p.texts.map(t => t.name).join(" | "), hash(p.texts.map(t => t.text).join("\n"))])]);
  const union = new Map([...rows, ...apple]);
  const groups = new Map();
  for (const p of [...union.values()].sort(sortBy(p => p.id))) {
    requireText(p.id, p.texts);
    for (const t of p.texts) {
      if (!groups.has(t.text)) groups.set(t.text, []);
      groups.get(t.text).push(p.id + " / " + t.name);
    }
  }
  const notice = [
    "Anvil | Windows and macOS desktop and CLI third-party notices",
    "See docs/licensing/windows.csv and macos.csv in the matching source tag for package scope, sources and license choices. Alternative licenses are reproduced as supplied.",
    "Anvil distributes corresponding source and notices at https://anvil.neorgon.com/licenses/windows/\nSee the Windows source archive on the matching GitHub release for new builds.",
    "MPL-2.0 source for option-ext 0.2.0 (unmodified)\nhttps://crates.io/api/v1/crates/option-ext/0.2.0/download",
    read("LICENSE"), "D-DIN (desktop)\n" + read("public/fonts/d-din/COPYING.txt"),
    ...runtimeNotices(),
    "Marks identify compatible software only. No affiliation or endorsement is implied.\n" +
      "llama.cpp mark by ggml-org, unchanged, used under the identification and software distribution grant\n" +
      "https://github.com/ggml-org/llama-brand/blob/9e91eb167731ae69a3f2108b3b577b6baf32dede/BRAND-USAGE.md\n" +
      "https://creativecommons.org/licenses/by-nc/4.0/\n" +
      "curl symbol by the curl project, unchanged, used to identify curl\nhttps://curl.se/logo/",
    "GitHub Invertocat from Primer Octicons, unchanged\nhttps://github.com/primer/octicons/tree/3373ca66d742139a82ba6cac8e25bde287b79c15\n" +
      read(join(evidence, "upstream/octicons.txt")),
    "Git Logo by Jason Long (CC BY 3.0, unchanged)\nhttps://git-scm.com/community/logos\nhttps://creativecommons.org/licenses/by/3.0/",
    "macmon screenshot by vladkens, cropped and resized (MIT)\nhttps://github.com/vladkens/macmon\n" + read(join(evidence, "upstream/macmon.txt")),
    ...installerNotices(),
    ...[...groups].map(([text, ids]) => ids.join("\n") + "\n\n" + text),
  ].join("\n\n" + "=".repeat(70) + "\n\n") + "\n";
  const assetList = assets(modules, rows);
  record(join(evidence, "THIRD-PARTY-NOTICES.txt"), notice, update);
  record(join(evidence, "windows.csv"), inventory(rows), update);
  record(join(evidence, "macos.csv"), inventory(apple), update);
  record(join(evidence, "assets.csv"), assetList, update);
  console.log(`${rows.size} Windows, ${apple.size} macOS, ${union.size} distinct third-party versions. Inventories ${update ? "updated" : "match"}. See docs/licensing/README.md.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}

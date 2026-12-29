# Windows dependency and installer review

**29 December 2026 · [v0.11.3](https://github.com/LucianoAdonis/anvil/tree/a47e282eb1926abeab5941481684f82eb910a2e5) · x86_64-pc-windows-msvc**

The package checks passed. All 355 Windows package versions have a recorded license choice and usable text on file. The installer and artwork review remains open. Anvil's [MIT license](../../LICENSE) covers original work. It cannot by itself establish compliance for everything shipped in a signed file. See the [Foundation conditions](https://signpath.org/terms) and the [signing checklist](../SIGNING.md#owner-checklist).

| Evidence | Coverage at this baseline |
| --- | --- |
| [Windows packages](windows.csv) | 169 Rust versions shared by CLI and desktop, 96 more for desktop and 90 JavaScript versions in the desktop build. Each row includes declared and selected terms, source, text filenames and SHA-256. |
| [Assets](assets.csv) | 27 third-party marks, 8 public files including the D-DIN font family, 17 icon inputs and 2 native libraries. Some icon sizes are for other platforms. |
| [Released files](v0.11.3-installers.csv) | Three published downloads, both copies of the desktop executable and 14 extracted installer components. This historical sample stays fixed when the dependency snapshots change. |
| [Third-party notices](THIRD-PARTY-NOTICES.txt) | Generated text for distribution review. Includes nested notices, installer terms, font license and source links. This review did not change the published downloads. |

## Before the next Windows release

The release owner should record each decision in the new version's verification document. Keep unresolved items visible to the reviewer.

- [ ] **Deliver the notices and corresponding source.** Make a versioned copy available with both installers and the standalone CLI. Check access from a fresh install and an in-app upgrade. Preserve the original terms, credits and disclaimers. Verify that recipients can obtain the exact source for the covered components below. Keep a release copy of the corresponding source and include it wherever the applicable terms require delivery. A link in the development branch alone does not complete this step.
- [ ] **Resolve the marks.** Check each use against the [engine](../ENGINE-LOGOS.md), [integration](../INTEGRATION-LOGOS.md) and [tool](../TOOL-LOGOS.md) records. For example, Msty has no clear logo grant on file. Use a letter tile if permission cannot be documented. For llama.cpp, document reliance on the separate identification grant alongside the CC BY-NC terms. Confirm the LM Studio presentation still meets its brand conditions. Keep the Git logo credit. Record any other required attribution. Provenance and permission are distinct.
- [ ] **Check the final payload.** Repeat the installer inspection below on the release candidate. Review the generated NSIS stub and uninstaller, native inputs, generated code, runtime linkage, nested notices and any new packaged resources. Confirm how the Foundation treats upstream binaries, artwork and system libraries in this build. Do not request separate signatures on upstream binaries.
- [ ] **Archive evidence.** Save the tag, lockfiles, workflow URL, installer and executable digests, license checks, notices, source locations and open questions. For v0.11.3, assess supplemental notices and source distribution separately without replacing the published binaries.

### Source and notice decisions

- **Rust and JavaScript.** Prefer MIT for genuine alternatives where supplied, then Apache-2.0. The historical Cargo slash syntax indicates alternatives. Use the supplied BSD-3-Clause text for `brotli-decompressor`. Retain both terms for `brotli`, `dpi`, `ring` and `unicode-normalization`, including Unicode data terms. A package's primary expression may miss embedded material. For example, the notices include QuickJS inside `rquickjs-sys` and additional notices from `ring`. See the [OSI list](https://opensource.org/licenses) and [Unicode-3.0](https://opensource.org/license/Unicode-3.0).
- **MPL-2.0.** Both Windows programs depend on unmodified [option-ext 0.2.0 source](https://crates.io/api/v1/crates/option-ext/0.2.0/download), SHA-256 `04744f49eae99ab78e0d5c0b603ab218f515ea8cfe5a456d7629ad883a3b6e7d`. Under [MPL section 3.2](https://www.mozilla.org/en-US/MPL/2.0/), inform recipients how to obtain the covered source. The source URL is in the notices. Recheck any patch or version change. The separate `@resvg/resvg-wasm` 2.6.2 dependency is used by the [server card renderer](../../convex/cardPicture.ts) and absent from the desktop report.
- **Native libraries.** The MIT Rust WebView2 wrapper has separate Microsoft SDK materials. The crate's x64 static loader matched `build/native/x64/WebView2LoaderStatic.lib` in [Microsoft.Web.WebView2 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47) byte for byte. Preserve the SDK license and notice and review the loader separately from the OS WebView2 runtime. The Windows target import library is also fingerprinted. A matching digest establishes identity, not source availability.
- **Installers.** Preserve the [NSIS license and LZMA exception](https://nsis.sourceforge.io/License), plugin credits and [WiX MS-RL](https://opensource.org/license/ms-rl). For WiX, review section 3(A) and provide the relevant [WiX 3.14.1 source](https://github.com/wixtoolset/wix3/tree/b40e9a32c24033e11b77baf2c91a704382f898ed) and license for the included files. For the NSIS LZMA module, review the CPL source conditions and the separate linking exception with the [3.13 sources](https://sourceforge.net/projects/nsis/files/NSIS%203/3.13/). Keep a record of any modifications.

## Reproduce the checks

Use a clean checkout with Rust stable, Node 22 or newer, the pinned pnpm and cargo-deny 0.22.3. Populate dependency caches from the lockfiles. No engine, model or Windows runtime is needed.

```sh
pnpm install --frozen-lockfile
cargo deny --locked check licenses sources
pnpm licenses:check
node --test scripts/license-audit.test.mjs
```

[CI](../../.github/workflows/ci.yml) checks snapshots on Linux, runs the script tests and checks the Rust policy. The [scheduled audit](../../.github/workflows/audit.yml) repeats the Rust checks. The release workflow calls CI. On a dependency change, inspect the upstream terms first. Run `pnpm licenses:update` on a review branch, inspect the three generated diffs and `target/license-audit/npm-production.csv`, then run the checks again. Never approve new terms just to clear CI.

1. [cargo-deny](../../deny.toml) checks workspace license expressions and sources, including build dependencies beyond the Windows runtime. Only `target-lexicon` 0.13.5 has the LLVM exception and only `webpki-root-certs` 1.0.12 has the CDLA-Permissive-2.0 exception. Neither appears in the Windows runtime table. Investigate any scope change.
2. The [inventory script](../../scripts/license-audit.mjs) joins locked Cargo metadata to separate [cargo tree](https://doc.rust-lang.org/cargo/commands/cargo-tree.html) runs for `anvil-app` with `tauri/custom-protocol` and `anvil-cli`, using `normal,no-proc-macro` edges. It excludes workspace members and includes the [three local plugin patches](../../vendor/README.md). This models possible inputs. Link-time removal, build-script output and native libraries require separate inspection.
3. An in-memory production Vite build checks module names and versions against its license report and pnpm production packages. Of 133 installed production versions, 43 did not appear in that build. The script checks those declarations too. Vite and Rolldown helper notices are separate. Website bundles, backend distributions, build infrastructure and macOS require their own distribution reviews. Engines and weights downloaded separately are outside these installers.
4. Matching license, copyright, copying and notice files are collected recursively. Text hashes use UTF-8, LF, no line-end whitespace, and one LF between files in listed order. Asset hashes use the original bytes. Identical texts share one notice block. Checks for missing or short text are heuristics. Read new files, attribution clauses and any additional terms in source headers manually.
5. New prebuilt files with common Windows, static library or WebAssembly extensions in these packages require review. The WebView2 alternate architectures and dynamic loaders, WASI libc and example WebAssembly files in Wry and Three.js are excluded for this target. The desktop build rejects binary modules and emitted assets with those extensions. Check linker choices, inlined bytes and generated files manually.

## Inspect the released Windows files

Compare the three files against the [published checksums](../releases/0.11.3-verification.md). Inspect as archives without launching them. With 7-Zip 26.06 use `7zz l` and `7zz x` on the EXE and MSI separately. Use `7zz l -tCompound` and `7zz x -tCompound` for MSI streams. Use separate output directories. Compare extracted bytes with the [recorded digests](v0.11.3-installers.csv).

- Both desktop executables are 22,099,456 bytes. Only offsets 20,825,289 and 20,825,291 differ, in Tauri's `__TAURI_BUNDLE_TYPE_VAR_NSS` versus `__TAURI_BUNDLE_TYPE_VAR_MSI` marker. Neither listing showed a bundled inference engine or model.
- The [Tauri CLI 2.13.1 NSIS configuration](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.13.1/crates/tauri-bundler/src/bundle/windows/nsis/mod.rs) identifies [NSIS 3.13](https://github.com/tauri-apps/binary-releases/releases/tag/nsis-3.13). The ZIP matched Tauri's pin and had SHA-256 `ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8`. System, nsDialogs, StartMenu, NSISdl and the wizard bitmap matched the ZIP. The fifth DLL matched Tauri's x86-unicode SHA-256 for [nsis_tauri_utils 0.6.1](https://github.com/tauri-apps/nsis-tauri-utils/tree/0e7fc3e4bb8abef88a58c2f8a0644c75bf4334ab).
- The [MSI configuration](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.13.1/crates/tauri-bundler/src/bundle/windows/msi/mod.rs) pins [WiX 3.14.1](https://github.com/wixtoolset/wix3/releases/tag/wix3141rtm). The ZIP SHA-256 matched `6ac824e1642d6f7277d0ed7ea09411a508f6116ba6fae0aa5f2c7daa2ff43d31`. Extract the 82,254-byte `MSCF` cabinet at offset 9,952 in `WixUIExtension.dll`. Members 0 through 6 matched the six UI images and `WixUIWixca`. The product icon matched `src-tauri/icons/icon.ico`.

## Supplemental texts

[Local copies](upstream/) preserve upstream wording with whitespace and encoding normalized. Recheck the revision whenever a version changes.

| File stem | Upstream |
| --- | --- |
| `alloc-stdlib` | [alloc-stdlib 0.3.0](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE) |
| `rquickjs` | [rquickjs-core and rquickjs-sys 0.15.0](https://github.com/DelSkayn/rquickjs/blob/65683b3eb73a1818287357ddf2c3fddd23d281d4/LICENSE) |
| `webview2-rs` | [webview2-com and webview2-com-sys 0.39.1](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE) |
| `webview2-license`, `webview2-notice` | SDK `LICENSE.txt` and `NOTICE.txt` from the NuGet version above |
| `fiber` | [@react-three/fiber 9.8.2](https://github.com/pmndrs/react-three-fiber/blob/d74622ea8ed717f7212d7e19d65ff3e325508389/LICENSE) |
| `qrcode` | [qrcode-generator 2.0.4](https://github.com/kazuhikoarase/qrcode-generator/blob/83b7e8fe3fddd3b0368dbafd6ce56995bd25e3c8/LICENSE) |
| `nsis`, `nsis-dl`, `nsis-modern-ui` | NSIS ZIP `COPYING` and the license files under `Docs/NSISdl` and `Docs/Modern UI 2` |
| `nsis-tauri-utils` | [MIT text from the plugin release](https://github.com/tauri-apps/nsis-tauri-utils/blob/0e7fc3e4bb8abef88a58c2f8a0644c75bf4334ab/LICENSE_MIT) |
| `wix` | `LICENSE.TXT` in the WiX ZIP above |

The JavaScript packages for Tauri opener 2.7.3 and process 2.4.0 use the license texts distributed with the same-version Rust plugins. A mismatch stops the check.

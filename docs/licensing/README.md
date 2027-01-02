# Windows and Mac dependency and installer review

**31 December 2026 · v0.13.0 candidate · Windows x64, macOS arm64 and x86_64**

The package checks passed. All 403 distinct Windows and Mac package versions have a recorded license choice and usable text on file. The current branch restricts third-party artwork, bundles notices and checks both installer formats. External signing eligibility and future release checks remain separate. Anvil's [MIT license](../../LICENSE) covers original work. It cannot by itself establish compliance for everything shipped in a signed file. See the [Foundation conditions](https://signpath.org/terms) and the [signing checklist](../SIGNING.md#owner-checklist).

| Evidence | Coverage at this baseline |
| --- | --- |
| [Windows packages](windows.csv) | 181 Rust versions shared by CLI and desktop, 94 more for desktop and 91 JavaScript versions in the desktop build. Each row includes declared and selected terms, source, text filenames and SHA-256. |
| [Mac packages](macos.csv) | 164 Rust versions shared by CLI and desktop, 99 more for desktop and 91 desktop JavaScript versions. The architecture-specific trees must agree on version and scope. |
| [Assets](assets.csv) | No third-party compatibility logos, three [benchmark tool screenshots](../OTHER-BENCHMARKS.md#pictures) added after v0.11.4, 8 public files including the D-DIN font family, 17 icon inputs and 2 native libraries. The [v0.11.3 inventory](v0.11.3-assets.csv) preserves all 27 original marks. Some icon sizes are for other platforms. |
| [Released files](v0.11.3-installers.csv) | Three published downloads, both copies of the desktop executable and 14 extracted installer components. This historical sample stays fixed when the dependency snapshots change. |
| [Third-party notices](THIRD-PARTY-NOTICES.txt) | Generated text for distribution. Includes nested notices, installer terms, font license and source links. This review did not change the published downloads. |

## Before the next Windows release

### Implemented controls

- [x] **Distribute notices and source.** [Windows downloads and source](https://anvil.neorgon.org/licenses/windows/) supplements the existing v0.11.3 downloads. The [packager](../../scripts/windows_distribution.py) verifies all three [archive digests](windows-sources.json) before publishing. The ZIP includes unmodified source archives for option-ext, NSIS and WiX with their license texts. The release workflow also attaches the ZIP and notices to each new draft before publication.
- [x] **Provide offline notices.** New Windows bundles install `THIRD-PARTY-NOTICES.txt` next to the executable through [Tauri resources](../../src-tauri/tauri.windows.conf.json). The [Mac bundle](../../src-tauri/tauri.macos.conf.json) installs the same file in `Anvil.app/Contents/Resources`. The standalone CLI on both platforms embeds the same bytes for `anvil licenses`. For older installations use the website. The release workflow leaves published binaries untouched.
- [x] **Restrict artwork.** The desktop app uses its own monograms for llama.cpp, curl, Git and GitHub. The [model family review](model-icons.md) covers 18 original, offline Anvil symbols. Publisher names remain plain text. The three documented benchmark screenshots are pinned. The website separately uses the [llama.cpp identification grant](../ENGINE-LOGOS.md#artwork-shipped-after-v0113). Historical screenshots and older downloads still show earlier artwork.
- [x] **Keep the v0.11.3 supplement separate.** [Pages](../../.github/workflows/pages.yml) rebuilds it from the [original review](https://github.com/LucianoAdonis/anvil/tree/8eeee1f27fa5545b74133df0f745bb8994068814/docs/licensing) and checks its notice and ZIP digests. See the historical inventory for artwork in the actual v0.11.3 packages. Later releases supply version-specific files on GitHub.
- [x] **Review native code, terms and fonts independently.** The [input pins](reviewed-inputs.json) are maintained separately from generated inventories. New, missing or changed files fail even with `--update`. Record the source and review before changing a pin. The Windows source ZIP includes the pins and the interactive [setup notice](INSTALLATION.txt).
- [x] **Check the payload.** Windows CI builds both installer formats and checks the CLI output. On release the same inspection reads the final packages. It compares both copies of the app, notices, installer DLLs, WiX UI resources and icon. An unexpected component or changed support file requires review. The NSIS stub and generated uninstall instructions are part of the installer toolchain, not separate signing requests. The approved NSIS version and source are recorded below. The archive check does not independently reconstruct generated code or prove the provenance of every linked byte.

### Release owner

- [ ] For each new tag record the package check, source archive and artifact digests in the verification document. Run the [stable installer checks](../../.github/workflows/verify-stable.yml) from a fresh install and from an upgrade. After v0.11.3 they compare the installed text with the release asset.
- [ ] Recheck the pinned sources and license conditions when a component changes. Preserve the v0.11.3 supplement when revising the site for a different dependency set. Review generated code, stub, uninstaller and SDK linkage when tooling changes. Ask the Foundation to confirm its treatment of the upstream loader, artwork and system libraries. Its eligibility assessment is independent of redistribution permissions.

### Source and notice decisions

- **Mac.** The release uses one combined notice file. The Windows installer section applies only to Windows. Both Mac architectures are inventoried using the same Cargo edge rules as Windows. A mismatch requires an explicit review. The [objc2 upstream license statement](upstream/objc2.txt) includes the authors’ qualification about SDK-derived bindings. We reproduce it along with the MIT permission text. System frameworks remain part of macOS.

- **Rust and JavaScript.** Prefer MIT for genuine alternatives where supplied, then Apache-2.0. The historical Cargo slash syntax indicates alternatives. Use the supplied BSD-3-Clause text for `brotli-decompressor`. Retain both terms for `brotli`, `dpi`, `ring` and `unicode-normalization`, including Unicode data terms. A package's primary expression may miss embedded material. For example, the notices include QuickJS inside `rquickjs-sys` and additional notices from `ring`. See the [OSI list](https://opensource.org/licenses) and [Unicode-3.0](https://opensource.org/license/Unicode-3.0).
- **MPL-2.0.** Both Windows programs depend on unmodified [option-ext 0.2.0 source](https://crates.io/api/v1/crates/option-ext/0.2.0/download), SHA-256 `04744f49eae99ab78e0d5c0b603ab218f515ea8cfe5a456d7629ad883a3b6e7d`. Under [MPL section 3.2](https://www.mozilla.org/en-US/MPL/2.0/), inform recipients how to obtain the covered source. The source URL is in the notices. Recheck any patch or version change. The separate `@resvg/resvg-wasm` 2.6.2 dependency is used by the [server card renderer](../../convex/cardPicture.ts) and absent from the desktop report.
- **Font.** The [four D-DIN web fonts](../../public/fonts/d-din/README.md), their README and [license](../../public/fonts/d-din/COPYING.txt) are pinned. Keep the [OFL 1.1](https://opensource.org/license/ofl-1-1) notice and respect its reserved names. The packaged font files are unchanged.
- **Previews.** The [provenance table](../OTHER-BENCHMARKS.md#pictures) distinguishes two screenshots taken by the project from the cropped macmon preview. The macmon MIT terms are in the notices. The pictured programs are not bundled.
- **WebView2.** The desktop app uses the MIT Rust bindings. On MSVC `webview2-com-sys 0.39.1` links the x64 static loader, so treat its code as part of the app. The CLI does not depend on it. The separately installed Microsoft WebView2 Runtime is a different component. The static library matches `build/native/x64/WebView2LoaderStatic.lib` in [Microsoft.Web.WebView2 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47) byte for byte. The NuGet package SHA-256 is `56c9f26bdd07916a2d1949fb58a5c7e434dfa1173577dca879206050c4e718db`. Its manifest points to Microsoft's [three-clause redistribution terms](upstream/webview2-license.txt). Preserve them and the separate [notice](upstream/webview2-notice.txt). Both match the SDK texts ignoring whitespace.
- **Windows APIs.** The desktop and CLI both use the [windows-rs 0.53.1 MSVC import library](https://github.com/microsoft/windows-rs/tree/d468916ac27a36fb8a12bafc1bf5c0ec2fe92238/crates/targets/x86_64_msvc). The package offers MIT or Apache-2.0. We selected MIT. The operating system supplies the underlying APIs.
- **Still open for signing.** A matching library hash identifies the build input. It cannot establish availability of corresponding loader source, which routines the linker kept or whether SignPath will accept the loader under its system-library exception. Do not claim Foundation clearance. If it declines the component, reassess the Windows packaging before enabling signing.
- **Installers.** Preserve the [NSIS license and LZMA exception](https://nsis.sourceforge.io/License), plugin credits and [WiX MS-RL](https://opensource.org/license/ms-rl). For WiX, review section 3(A) and provide the relevant [WiX 3.14.1 source](https://github.com/wixtoolset/wix3/tree/b40e9a32c24033e11b77baf2c91a704382f898ed) and license for the included files. For the NSIS LZMA module, review the CPL source conditions and the separate linking exception with the [3.13 sources](https://sourceforge.net/projects/nsis/files/NSIS%203/3.13/). Keep a record of any modifications.

## Reproduce the checks

Use a clean checkout with Rust stable, Node 22 or newer, the pinned pnpm and cargo-deny 0.22.3. Populate dependency caches from the lockfiles. No engine, model or Windows runtime is needed.

```sh
pnpm install --frozen-lockfile
cargo deny --locked check licenses sources
pnpm licenses:check
node --test scripts/license-audit.test.mjs
```

[CI](../../.github/workflows/ci.yml) checks snapshots on Linux, runs the script tests and checks the Rust policy. The [scheduled audit](../../.github/workflows/audit.yml) repeats the Rust checks. The release workflow calls CI. On a dependency change, inspect the upstream terms first. Run `pnpm licenses:update` on a review branch, inspect the generated diffs and `target/license-audit/npm-production.csv`, then run the checks again. Never approve new terms just to clear CI.

1. [cargo-deny](../../deny.toml) checks workspace license expressions and sources, including build dependencies beyond the Windows runtime. Only `target-lexicon` 0.13.5 has the LLVM exception and only `webpki-root-certs` 1.0.12 has the CDLA-Permissive-2.0 exception. Neither appears in the Windows runtime table. Investigate any scope change.
2. The [inventory script](../../scripts/license-audit.mjs) joins locked Cargo metadata to separate [cargo tree](https://doc.rust-lang.org/cargo/commands/cargo-tree.html) runs for `anvil-app` with `tauri/custom-protocol` and `anvil-cli`, using `normal,no-proc-macro` edges. It excludes workspace members and includes the [three local plugin patches](../../vendor/README.md). This models possible inputs. Link-time removal, build-script output and native libraries require separate inspection.
3. An in-memory production Vite build checks module names and versions against its license report and pnpm production packages. Of 134 installed production versions, 43 did not appear in that build. The script checks those declarations too. Vite and Rolldown helper notices are separate. Website bundles, backend distributions and build infrastructure require their own distribution reviews. Engines and weights downloaded separately are outside these installers.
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
| `objc2` | Identical license statement at the crate revisions for [block2](https://github.com/madsmtm/objc2/blob/b4167b582b2f75f9a1be75495c41b765344fd03c/LICENSE.md), [dispatch2](https://github.com/madsmtm/objc2/blob/8852b424193ca41602281b3d7540d7c8ed51e49a/LICENSE.md), [objc2](https://github.com/madsmtm/objc2/blob/d7d2fa23ceaa5e6096c923b081040e5d81b3b9df/LICENSE.md), [encode and exception helper](https://github.com/madsmtm/objc2/blob/8d214f5477365ffcbcbb7de058c86ed9a518efb7/LICENSE.md) and [framework bindings](https://github.com/madsmtm/objc2/blob/7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md) |
| `mac-notification-sys` | [MIT text for 0.6.16](https://github.com/h4llow3En/mac-notification-sys/blob/84e2028314b03e481a7f6890973a992b0c733301/LICENSE-MIT) |
| `alloc-stdlib` | [alloc-stdlib 0.3.0](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE) |
| `rquickjs` | [rquickjs-core and rquickjs-sys 0.15.0](https://github.com/DelSkayn/rquickjs/blob/65683b3eb73a1818287357ddf2c3fddd23d281d4/LICENSE) |
| `webview2-rs` | [webview2-com and webview2-com-sys 0.39.1](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE) |
| `webview2-license`, `webview2-notice` | SDK `LICENSE.txt` and `NOTICE.txt` from the NuGet version above |
| `fiber` | [@react-three/fiber 9.8.2](https://github.com/pmndrs/react-three-fiber/blob/d74622ea8ed717f7212d7e19d65ff3e325508389/LICENSE) |
| `qrcode` | [qrcode-generator 2.0.4](https://github.com/kazuhikoarase/qrcode-generator/blob/83b7e8fe3fddd3b0368dbafd6ce56995bd25e3c8/LICENSE) |
| `pdfjs` | Notices for [core-js 3.51.0](https://github.com/zloirock/core-js/blob/v3.51.0/LICENSE) and the [Brotli decoder](https://github.com/google/brotli/blob/v1.1.0/LICENSE) inside the legacy build of pdfjs-dist 6.5.438, whose package leaves them out. Its WebAssembly, fonts and character maps are not bundled |
| `nsis`, `nsis-dl`, `nsis-modern-ui` | NSIS ZIP `COPYING` and the license files under `Docs/NSISdl` and `Docs/Modern UI 2` |
| `nsis-tauri-utils` | [MIT text from the plugin release](https://github.com/tauri-apps/nsis-tauri-utils/blob/0e7fc3e4bb8abef88a58c2f8a0644c75bf4334ab/LICENSE_MIT) |
| `wix` | `LICENSE.TXT` in the WiX ZIP above |

The JavaScript packages for Tauri opener 2.7.3 and process 2.4.0 use the license texts distributed with the same-version Rust plugins. A mismatch stops the check.

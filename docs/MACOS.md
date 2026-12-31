# Anvil on macOS: build, sign, notarize, verify

Official releases require a Developer ID Application certificate and notarization credentials. The [release workflow](../.github/workflows/release.yml) stops if either is missing. Unconfigured forks can still build unsigned packages. Set `REQUIRE_MAC_NOTARIZED=true` in a fork to require signing there too.

## 1. Build and run it on your Mac

Prerequisites (once):

```bash
xcode-select --install                                     # Command Line Tools: clang, codesign, notarytool
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh   # Rust (stable)
brew install node@22 && corepack enable                    # Node 22 and the pnpm pinned in package.json
git clone https://github.com/LucianoAdonis/anvil && cd anvil
pnpm install
```

Develop and test:

```bash
pnpm tauri dev                          # the app with hot reload (Vite on :1420)
cargo test -p anvil-core -p anvil-cli   # core tests (also run by CI on macOS)
pnpm test                               # UI tests
```

Build what a release ships:

```bash
pnpm tauri build                        # host arch: target/release/bundle/macos/Anvil.app and bundle/dmg/*.dmg
rustup target add aarch64-apple-darwin x86_64-apple-darwin
pnpm tauri build --target universal-apple-darwin   # what CI builds: target/universal-apple-darwin/release/bundle/
```

A build made on your own Mac is not quarantined, so it opens without Gatekeeper prompts even unsigned. To see what users see, test the DMG downloaded from a GitHub release with a browser.

Anvil keeps everything in `~/Anvil` (`ANVIL_HOME` moves it). Logs: `~/Anvil/logs/anvil.log`; crash notes: `~/Anvil/logs/crash-*.txt`.

## 2. Get a Developer ID certificate (once)

Needs a paid Apple Developer Program membership, and only the **Account Holder** can create this certificate type.

1. Keychain Access > Certificate Assistant > Request a Certificate From a Certificate Authority: your email, "Saved to disk". This makes a CSR and keeps the private key in your login keychain.
2. [developer.apple.com/account/resources/certificates](https://developer.apple.com/account/resources/certificates/list) > + > **Developer ID Application** > upload the CSR > download the `.cer` and double-click it.
3. Check it: `security find-identity -v -p codesigning` lists `Developer ID Application: <Your Name> (<TEAMID>)`. That whole string is the signing identity.
4. Export for CI: Keychain Access > login > My Certificates > expand the certificate > right-click the key > Export > `.p12` with a strong password. Then `openssl base64 -A -in Anvil.p12 -out Anvil.p12.base64`.

Notarization credentials, pick one:

- **App Store Connect API key (recommended):** [App Store Connect > Users and Access > Integrations > Team Keys](https://appstoreconnect.apple.com/access/integrations/api) > + with the Developer role. Note the **Issuer ID** (above the table) and the **Key ID**, and download `AuthKey_<KeyID>.p8` (only once).
- **Apple ID:** an app-specific password from [account.apple.com](https://account.apple.com) > Sign-In and Security > App-Specific Passwords, plus your **Team ID** (Membership details).

## 3. Turn it on in CI

Confirm the [release environment protections](SIGNING.md#repository-settings-the-workflows-rely-on) first. Supply values at the prompts or from protected files outside the checkout. Choose one notarization method and skip the other block.

```bash
repo=LucianoAdonis/anvil
gh secret set APPLE_CERTIFICATE --repo "$repo" --env release < Anvil.p12.base64
gh secret set APPLE_CERTIFICATE_PASSWORD --repo "$repo" --env release
gh secret set APPLE_SIGNING_IDENTITY --repo "$repo" --env release  # optional full Developer ID identity
# notarization with the API key:
gh secret set APPLE_API_ISSUER --repo "$repo" --env release
gh secret set APPLE_API_KEY --repo "$repo" --env release
gh secret set APPLE_API_PRIVATE_KEY --repo "$repo" --env release < AuthKey_REPLACE_WITH_KEY_ID.p8
# or with an Apple ID instead:
gh secret set APPLE_ID --repo "$repo" --env release
gh secret set APPLE_PASSWORD --repo "$repo" --env release
gh secret set APPLE_TEAM_ID --repo "$repo" --env release
```

Keep encrypted offline backups of the certificate, private keys and passwords. Restrict the working directory to its owner and remove loose copies after verifying recovery. The workflow creates a temporary API key file with owner-only permissions and cleans it up after signing. Tauri imports the certificate into a temporary keychain, notarizes the app and staples the ticket.

To sign and notarize a local build instead:

```bash
export APPLE_SIGNING_IDENTITY='Developer ID Application: <Your Name> (<TEAMID>)'
export APPLE_API_ISSUER='<issuer id>' APPLE_API_KEY='<key id>' APPLE_API_KEY_PATH=~/private_keys/AuthKey_<KeyID>.p8
pnpm tauri build --target universal-apple-darwin
```

## 4. Verify a signed build

```bash
app=target/universal-apple-darwin/release/bundle/macos/Anvil.app    # or /Applications/Anvil.app
codesign --verify --deep --strict --verbose=2 "$app"                 # "valid on disk", "satisfies its Designated Requirement"
codesign -dv --verbose=4 "$app" 2>&1 | grep -E 'Authority|TeamIdentifier|flags'   # Developer ID Application, flags=0x10000(runtime)
spctl --assess --type execute --verbose=4 "$app"                     # "accepted  source=Notarized Developer ID"
xcrun stapler validate "$app"                                        # "The validate action worked!"
dmg=$(ls target/universal-apple-darwin/release/bundle/dmg/*.dmg)
bash scripts/check-macos-dmg.sh "$dmg"                                 # from 0.11.1
lipo -archs "$app"/Contents/MacOS/*                                   # x86_64 arm64
```

The 0.11.0 desktop app passed Gatekeeper and ticket validation. Its outer disk image was signed but lacked a stapled ticket and failed the separate Gatekeeper open assessment. From 0.11.1 the workflow [checks both disk images](../scripts/check-macos-dmg.sh) and submits each to Apple if it lacks a valid ticket. Only an accepted result can proceed to stapling. A failed image check keeps the release in draft.

The [v0.11.1 Safari test](releases/0.11.1-verification.md#safari-quarantine) passed for both the desktop and CLI disk images on Apple Silicon.

To repeat the desktop test, download the desktop DMG from GitHub in Safari, drag Anvil to Applications and launch it. If Gatekeeper blocks the app, record the exact dialog, macOS version and release tag. Leave quarantine intact.

Installed copies fetch `latest.json` from the newest stable GitHub release and replace the app from `updater-macos-universal.app.tar.gz`. To test, install version N, publish N+1, start N and wait for the update prompt.

To verify a published upgrade on an isolated Intel Mac, run [Verify stable installers and updater](../.github/workflows/verify-stable.yml) from the default branch. Set `tag` to the starting release, `latest` to the current stable release and `platform` to `macos`. Both tags include the leading `v`. The production updater always targets the latest stable version. For a fresh install, use that version for both inputs.

For upgrades, the [UI test](../scripts/macos-upgrade/UpgradeTests.swift) approves installation in the running app and waits for Anvil to restart itself. The [verification script](../scripts/macos-upgrade/verify.sh) checks the new process, version, signing, installed notices and bundle against the target release. Inspect the `intel-upgrade-window` artifact within seven days and record the visual result separately. See the [v0.11.4 Intel run](releases/0.11.4-verification.md#intel-mac-upgrade).

### Checking the first window

Repeat these checks for a fresh copy and after **Install and restart** on a previous release. Use separate app copies and Anvil data folders. The [v0.11.2 investigation](releases/0.11.2-verification.md#mac-startup-investigation) explains how a background restart could leave the window blank. The [v0.11.3 results](releases/0.11.3-verification.md#mac-startup-after-updating) show the recovery on a fresh launch and an upgrade.

1. Before clicking, pressing Tab or bringing the window forward, check that Home or the welcome dialog is visible. Record the first window image. A running process, accessible controls and a successful update check can all coincide with a blank window.
2. If the window is blank, record whether selecting Anvil in the Dock or pressing Tab reveals the interface. Check `logs/anvil.log` for `requesting activation before the first visible frame` in builds with the startup fix.
3. Check that Settings opens and returns to Home. Switch away and confirm Anvil stays in the background. On upgrade, confirm a new process is running the expected version after 30 seconds and compare its app bundle with the fresh copy.

### Command-line tool

From 0.11.1, open `anvil-cli-macos-universal.dmg`. Leave the image mounted while you run this command in Terminal.

```bash
"/Volumes/Anvil CLI/anvil" --version
```

For a permanent user install, follow the instructions in the image. Existing automation can keep using `anvil-cli-macos-universal.zip` or its byte-identical `anvil-cli-macos-arm64.zip` alias. A first launch from a ZIP may require an internet connection.

The [0.11.0 CLI](releases/0.11.0-verification.md#signing-and-downloads) passed signature and notarization checks. Running `spctl --assess --type execute` on the standalone command reported that the code was valid but did not appear to be an app. That result alone does not establish what a browser download does on first launch.

Following [Apple’s packaging guidance](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution), [the packaging script](../scripts/package-macos-cli.sh) signs the hardened universal executable, signs a read-only disk image, submits the image for notarization and staples the ticket to the image. A raw command and a ZIP cannot hold a stapled ticket.

**Release checks**

1. Run `bash scripts/test-macos-cli.sh` on macOS for the offline fixture. It also checks rejection of unsigned images, changed ZIPs and wrong versions, and simulates accepted and rejected Apple submissions.
2. The signing job runs `bash scripts/verify-macos-cli.sh cli-assets 0.11.1` before upload. It checks the image signature, stapled ticket and Gatekeeper open assessment, mounts the image read-only, verifies both slices and the tool’s Developer ID and notarization, compares both ZIPs and runs `--version`. The stable installer workflow repeats this on an Intel Mac after checking the public downloads against their GitHub digests.
3. On a clean Mac, download the CLI image in Safari. Open it, run the command above, copy the tool as described in `README.txt`, eject the image and run `"$HOME/.local/bin/anvil" --version` and `"$HOME/.local/bin/anvil" --help`. Record the results separately from CI. Do not clear quarantine or override a block.

## 5. First-run checklist on a real Mac (issue #7)

Run the app built in section 1 (or the release DMG) and tick each line. Paths are the ones Anvil looks in; if a check fails, note the real path and open an issue with `~/Anvil/logs/anvil.log` attached.

**Hardware and the unified-memory caveat**

- [ ] Hardware page shows "Apple GPU (unified memory)". Its VRAM is a budget, not a separate pool: the GPU memory limit read from Metal (`recommendedMaxWorkingSetSize`), or from `iogpu.wired_limit_mb` when you raised it. Compare with `sysctl hw.memsize` and `sysctl iogpu.wired_limit_mb` (0 means the default). The GPU memory limit card on the same page should say "read from Metal"; "estimated from RAM" means the Metal call failed, which is worth an issue.
- [ ] The card's "Raise for large models" sheet shows a `sudo sysctl iogpu.wired_limit_mb=<MB>` command. Paste it into Terminal, then press Refresh: the limit and the badge ("Raised until restart") follow. Run the reset command and check it goes back.
- [ ] Models > fit estimate for a model larger than the budget says partial offload, and its offload room is the rest of RAM, not all of it (a 64 GB Mac: 48 GB GPU + 16 GB offload). On unified memory "offload" only means fewer layers on the GPU; it is the same RAM.

**PATH**

- [ ] Launched from Finder or the Dock (not from a terminal), Engines still finds tools installed with Homebrew. Anvil adds `/opt/homebrew/bin`, `/usr/local/bin`, `~/.lmstudio/bin`, `~/.strata/bin`, `~/.local/bin` (uv and pipx tools) and `~/Library/Python/3.11` to `3.14/bin` (pip `--user` scripts) to its PATH at startup, because GUI apps get only `/usr/bin:/bin:/usr/sbin:/sbin`.

**LM Studio**

- [ ] Install from Engines runs `brew install --cask lm-studio` (needs Homebrew; otherwise use the download page).
- [ ] Open LM Studio once so it creates `~/.lmstudio/bin/lms`; Engines then shows LM Studio installed at that path.
- [ ] Start its server (Developer tab, or `~/.lmstudio/bin/lms server start`); Dashboard detects it on port 1234 and lists its models.
- [ ] Models > "Link library into LM Studio" creates links (hard links on the same volume) under `~/.lmstudio/models/<publisher>/<repo>/` and LM Studio lists them. If you moved LM Studio's models folder in its settings, Anvil still writes to `~/.lmstudio/models` (note it in the issue).

**Ollama**

- [ ] Install runs `brew install --cask ollama`. Detected path is `/Applications/Ollama.app/Contents/Resources/ollama`, or `/opt/homebrew/bin/ollama` (Apple Silicon) / `/usr/local/bin/ollama` (Intel) for the `brew install ollama` formula.
- [ ] With Ollama running, Dashboard detects it on port 11434 with its version and models.

**llama.cpp (Metal build)**

- [ ] Install picks `llama-b<N>-bin-macos-arm64.tar.gz` on Apple Silicon (`macos-x64` on Intel). Since 2026 llama.cpp ships macOS builds as `.tar.gz` inside a `llama-b<N>/` folder, and its GitHub "latest" release is not a build, so Anvil picks the newest `b<N>` release and installs the folder holding `llama-server` as `~/Anvil/engines/llamacpp/current/`.
- [ ] `ls -l ~/Anvil/engines/llamacpp/current/` shows `llama-server` executable and the `libllama*.dylib` / `libggml*.dylib` files, symlinks intact.
- [ ] `~/Anvil/engines/llamacpp/current/llama-server --version` runs without a Gatekeeper prompt. If macOS blocks it, stop and record the exact warning and engine version in the issue.
- [ ] Launching a llama.cpp profile from Engines starts the server; its console shows Metal in use (`ggml_metal_init` lines) and Chat answers.

**Strata**

- [ ] Install downloads `install.sh` from Strata's latest release, checks it against `SHA256SUMS.txt` and runs it with `bash`.
- [ ] Engines then finds `strata` on PATH, in `~/.strata/bin/`, or in `~/Library/Application Support/Strata/terminal/current/bin/`. Note which one the script actually used.
- [ ] Engines > Strata lists its installed models, and launching one works.

**MLX-LM** (full steps and what to report: [MLX.md](MLX.md#mac-test-plan-for-tonight))

- [ ] The MLX-LM card lists the Python, uv, pipx and Homebrew it found, and Install runs the per-user command it shows (`uv tool install --python 3.12 mlx-lm` when uv is there).
- [ ] Engine versions shows the installed mlx-lm version and the latest on PyPI.
- [ ] Discover > MLX (Mac) downloads `mlx-community/Qwen3-1.7B-4bit` into `~/Anvil/models/mlx/`, Start serves it on port 8090, Chat answers and a Quick benchmark with thinking off finishes without "thinking forced by engine".

**Lifecycle**

- [ ] Quitting Anvil stops every engine it started (`ps aux | grep -E 'llama-server|strata|mlx_lm'` is empty afterwards).
- [ ] `~/Anvil/logs/anvil.log` has a "starting on macos aarch64" line.

## 6. The GPU memory limit

macOS lets the GPU of an Apple Silicon Mac wire only part of the unified memory. That limit decides which models run fully on the GPU, so Anvil reads it instead of assuming one (`crates/anvil-core/src/gpu_limit.rs`):

1. `MTLDevice.recommendedMaxWorkingSetSize`, called through `dlopen` at run time (no extra crate, nothing linked). It already reflects a raised limit.
2. `sysctl -n iogpu.wired_limit_mb`, when it is not 0.
3. An estimate: two thirds of RAM up to 16 GB, three quarters above. Anvil 0.4 and earlier used two thirds up to 36 GB, which undercounted 24 to 36 GB Macs (a 24 GB M4 reports about 74%).

The Hardware page shows the limit and, on macOS 14 and later, a sheet with the command to raise it until the next restart:

```bash
sysctl iogpu.wired_limit_mb                 # 0 means the macOS default
sudo sysctl iogpu.wired_limit_mb=52224      # example: 51 GB on a 64 GB Mac
sudo sysctl iogpu.wired_limit_mb=0          # back to the default
```

Anvil never runs `sudo`; it only shows and copies the command. The suggested value leaves a quarter of RAM for macOS below 32 GB, otherwise the larger of 8 GB and a fifth of RAM, rounded down to a whole GB. It is not offered on 8 GB Macs, or when it would not add at least 1 GB. The sheet warns that a limit too close to total RAM can freeze the Mac or force a restart, that the setting resets at restart, that engines must reload the model to see it, and that the key is undocumented (it needs macOS 14 or later; macOS 13 used `debug.iogpu.wired_limit` in bytes, which Anvil does not offer). Sources: the research notes behind this feature (llama.cpp issue 19825, osxdaily, llmconfigurator and others), summarised in the warnings.

## References

- [Tauri: macOS code signing](https://v2.tauri.app/distribute/sign/macos/) · [Tauri: updater](https://v2.tauri.app/plugin/updater/) · [tauri-action](https://github.com/tauri-apps/tauri-action)
- [Apple: Developer ID](https://developer.apple.com/developer-id/) · [Notarizing macOS software](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) · [App Store Connect API keys](https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api)

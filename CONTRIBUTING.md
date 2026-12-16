# Contributing to Anvil

Thanks for helping. Anvil is young, so issues that describe a real setup (your engines, GPU and OS) are as valuable as code.

## Set up

Every OS needs Rust (stable; the workspace uses edition 2024, and releases build with 1.97.0),
Node 22 or later, and pnpm (the version pinned in `package.json`; `corepack enable` picks it up).

**Windows.** The WebView2 runtime (already on Windows 11) and a Rust toolchain:

- MSVC, which CI and releases use: Visual Studio Build Tools with "Desktop development with C++",
  then `rustup default stable-x86_64-pc-windows-msvc`.
- Or GNU (`x86_64-pc-windows-gnu`), which needs MinGW's `dlltool`. One way to get it, per user:

  ```powershell
  winget install --id BrechtSanders.WinLibs.POSIX.MSVCRT -e --scope user
  # then put its bin folder first on PATH for the shell you build in (or in your user PATH once):
  $env:PATH = "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\BrechtSanders.WinLibs.POSIX.MSVCRT_Microsoft.Winget.Source_8wekyb3d8bbwe\mingw64\bin;$env:PATH"
  ```

**macOS.** Command Line Tools, rustup, Node 22 and the universal build: section 1 of
[docs/MACOS.md](docs/MACOS.md).

**Linux** (compiles in CI on Ubuntu 22.04; not released or tested). WebKitGTK and friends:

```sh
sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

Then, on any OS:

```sh
pnpm install
pnpm tauri dev                          # the app
pnpm tauri build                        # installers: target/release/bundle/ (nsis/ and msi/ on Windows)
cargo run -p anvil-cli --release -- engines   # the CLI; `anvil` with no arguments lists every command
```

### The checks CI runs

```sh
cargo test -p anvil-core -p anvil-cli --locked   # core job, on Windows, macOS and Linux
node scripts/check-version.mjs                   # ui job: one version in the three version files
pnpm typecheck                                   # src, tests and convex/
pnpm lint
pnpm test                                        # vitest
node --test scripts/updater-manifest.test.mjs scripts/signpath-config.test.mjs scripts/check-version.test.mjs
pnpm build && cargo test -p anvil-app --locked   # app job (`cargo build` on Windows)
cargo clippy --workspace --all-targets --locked  # lint job, needs dist/ (pnpm build, or an empty folder)
```

CI also runs `cargo-deny` (crate sources must be crates.io; advisories warn on pull requests and
fail the weekly `audit.yml` run). Tests never start engines or download anything; they use
fixtures. A real end-to-end check is `anvil bench --suite quick` against a running engine, and the
engine harness in [docs/E2E-ENGINES.md](docs/E2E-ENGINES.md)
(`cargo run -p anvil-core --example engine_e2e -- <step>`).

### Preview the UI in a browser

`pnpm dev` and open http://localhost:1420. Outside Tauri there is no Rust side, so the UI switches
to browser preview mode (`src/lib/devMock.ts`): every command answers with the sample data in
`src/test/fixtures.ts`, and chat, downloads and benchmarks are simulated. The status bar shows a
Browser preview badge. `#page=<id>&theme=light|dark` in the URL opens a page directly. The desktop
app never loads this module.

### Screenshots

`docs/screenshots/` comes from the browser preview: run `pnpm build`, then
`python scripts/screenshots.py` (it needs the Python Playwright package; it uses Microsoft Edge on
Windows and Playwright's Chromium elsewhere). It writes `<page>-<theme>.png` for every page in
light and dark; the header of the script lists its options (`--only`, `--width`, `--suffix`,
`--themes`, `--query`).

### Brand and icons

Sources: `assets/anvil-mark.svg` (the glyph), `assets/favicon.svg` (the mark on its tile),
`assets/anvil-icon.svg` (the app icon) and `assets/anvil-wordmark.svg` (mark plus "Anvil", for docs).
`python scripts/brand.py` renders the PNG, ICO and manifest files for the website and `public/`,
then `pnpm tauri icon assets/anvil-icon-1024.png` regenerates the app icon set (delete the
`android/` and `ios/` folders it adds).

## How the code is organised

- `crates/anvil-core`: all logic, with unit tests next to it. Parsing and calculation are pure functions; network and process code is a thin layer on top.
- `crates/anvil-cli`: the `anvil` command.
- `src-tauri`: Tauri commands and job events over `anvil-core`.
- `src/`: the React UI. `src/lib/api.ts` is the only bridge to Rust, and page tests mock it.
- `src/lib/engineStatus.ts`: the one engine state every view reads, filled by one detection sweep ([docs/ENGINES.md](docs/ENGINES.md#how-anvil-finds-engines)).
- `convex/`: the community results endpoint ([docs/COMMUNITY.md](docs/COMMUNITY.md)).
- `site/`: the landing page, published to GitHub Pages by `.github/workflows/pages.yml`; it never touches the app.

## Rules

- Tests never start engines, load models or download files. Use fixtures.
- Benchmarks and profiles record the thinking state and parallel slots; thinking is off by default.
- Results never contain full model paths or server addresses.
- Engines and models are downloaded only from their official sources, and a command is shown before it runs.
- Keep pull requests small and focused; the PR template has the checklist.

Agent-written code is welcome under the same rules; see [AGENTS.md](AGENTS.md) for how this repo uses a local model.

## Cutting a release (owner)

1. Bump the version in `src-tauri/tauri.conf.json`, `package.json` and the `[workspace.package]` of `Cargo.toml` to the same `x.y.z`, run `cargo check` so `Cargo.lock` follows, and mention `x.y.z` in `.github/release-notes.md`. `node scripts/check-version.mjs` checks the three files (CI runs it on every pull request).
2. Merge, wait for CI on `main`, then push the tag `vx.y.z`. A tag with a hyphen (`v0.7.0-rc.1`) is a prerelease; its files may carry `0.7.0-rc.1` or the plain `0.7.0`.
3. `release.yml` runs CI again on the tagged commit and refuses a tag that does not match the version (`check-version.mjs --tag`), before it builds anything. If a later step fails, "Re-run all jobs" picks up the draft release it already made (not on the SignPath path: push a new tag there, see [docs/SIGNING.md](docs/SIGNING.md)).
4. Signing in that run: with `WINDOWS_SIGNING` unset and SignPath not configured, the Windows files are unsigned and the run says so in a warning. It fails instead when `WINDOWS_SIGNING` is `signpath` or `azure` and a setting is missing, and when a final (non-prerelease) tag has no updater key, unless the `ALLOW_NO_UPDATER` variable is `true`. The header of `release.yml` lists every secret and variable.
5. The updater key: its public half is in `src-tauri/tauri.conf.json` (key id 81EA82381CD76F13). Losing the private half means installed copies can no longer update, so keep an offline backup ([docs/SIGNING.md](docs/SIGNING.md)). The key was replaced before 0.5.0 because the original was lost; 0.4.x copies trust the old key and need one manual install.

## Benchmark results

Measurements and engine write-ups go to [local-llm-benchmarks](https://github.com/LucianoAdonis/local-llm-benchmarks), not here.

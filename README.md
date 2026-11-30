# Anvil

[![ci](https://github.com/LucianoAdonis/anvil/actions/workflows/ci.yml/badge.svg)](https://github.com/LucianoAdonis/anvil/actions/workflows/ci.yml) ![License: MIT](https://img.shields.io/badge/license-MIT-blue)

A desktop app (and CLI) to manage local LLM engines and models, and benchmark them with standard, repeatable tests.

![Anvil home page, light theme](docs/screenshots/home-light.png)

- **Engines**: finds LM Studio, llama.cpp (including llama-swap), Ollama, Strata and any OpenAI-compatible server on local ports; shows versions and loaded models; installs llama.cpp itself (the right official build for your GPU) and the others through their official installers; starts and stops engines from profiles.
- **Models**: one library under `~/Anvil/models`, plus the folders engines already use; reads GGUF headers; estimates whether a model fits in VRAM at a given context and KV cache type; exposes a file to LM Studio with a hard link (no second copy); searches and downloads GGUF files from Hugging Face with resume and SHA-256 checks.
- **Profiles**: one TOML file per engine configuration (context, parallel slots, GPU layers, KV cache, flash attention, thinking on/off, port), turned into `llama-server` / `lms load` arguments and request settings.
- **Benchmarks**: three standard suites (quick, standard, deep) with deterministic prompts, plus one-click run types: a thinking off/on pair, a parallel sweep (1, 2, 4, 8), a 41-question quality check scored automatically, and a multi-agent test ([docs/MULTI-AGENT.md](docs/MULTI-AGENT.md)). Thinking is detected from the responses, not trusted from the request, and comparisons refuse pairs whose requested or observed thinking differs. Runs sample the GPU once a second and flag VRAM near full. A measured engine capability table (JSON schema held, parallel gain, thinking switch honoured) and llmbench import/export. Details: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).
- **Optimize**: settings for a goal (several subagents on one model, a coding agent, extraction, long documents, chat) on this machine, each labelled measured, estimate or rule of thumb, with one-click profile, a multi-agent check and subagent configs for Claude Code and OpenCode; plus a prompt builder that writes a sanitized prompt about your setup for a stronger model ([docs/OPTIMIZE.md](docs/OPTIMIZE.md)).

The benchmark method and the engine findings behind its defaults (thinking off, explicit parallel slots) come from [local-llm-benchmarks](https://github.com/LucianoAdonis/local-llm-benchmarks), which stays the place for measurements and write-ups. The full product plan is `docs/PLAN.md` in that repository.

## Screenshots

| | |
|---|---|
| ![Engines, package cards](docs/screenshots/engines-light.png) | ![Discover, the model hub](docs/screenshots/discover-dark.png) |
| ![Models library with the VRAM fit panel](docs/screenshots/models-detail-light.png) | ![Chat](docs/screenshots/chat-conversation-dark.png) |
| ![Benchmarks](docs/screenshots/benchmarks-light.png) | ![Dashboard](docs/screenshots/dashboard-dark.png) |

Every page in light and dark is in [docs/screenshots](docs/screenshots). They are taken in browser preview mode with the sample data from `src/test/fixtures.ts`.

## Stack

Tauri 2 (Rust) with a React + TypeScript UI. The Rust side is a Cargo workspace:

| Crate | What |
|---|---|
| `crates/anvil-core` | Everything testable: engine probes and installs, GGUF reader, fit estimate, Hugging Face client, profiles, benchmark runner and reports, hardware detection, storage |
| `crates/anvil-cli` | The `anvil` command |
| `src-tauri` | The desktop shell: Tauri commands and job events over `anvil-core` |
| `src/` | React UI (`src/lib/api.ts` is the only place that talks to Rust) |

## Run it on Windows

Prerequisites: Rust (stable), Node 22+, pnpm, and the WebView2 runtime (already on Windows 11).

The Rust toolchain on this PC is `x86_64-pc-windows-gnu`, which needs MinGW's `dlltool`. It was installed with:

```powershell
winget install --id BrechtSanders.WinLibs.POSIX.MSVCRT -e --scope user
```

Put its `bin` folder first on `PATH` for the shell you build in (or add it to your user `PATH` once):

```powershell
$env:PATH = "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\BrechtSanders.WinLibs.POSIX.MSVCRT_Microsoft.Winget.Source_8wekyb3d8bbwe\mingw64\bin;$env:PATH"
```

(The alternative is the MSVC toolchain: Visual Studio Build Tools with "Desktop development with C++", then `rustup default stable-x86_64-pc-windows-msvc`. GitHub's Windows runners use MSVC.)

Then:

```powershell
pnpm install
```

```powershell
pnpm tauri dev
```

Build an installer (`target\release\bundle\nsis\` and `msi\`):

```powershell
pnpm tauri build
```

The CLI:

```powershell
cargo run -p anvil-cli --release -- engines
```

```powershell
cargo run -p anvil-cli --release -- bench --suite quick
```

`anvil` with no arguments prints every command (`hw`, `engines`, `installed`, `models`, `info`, `suites`, `bench`, `results`, `report`, `profiles`).

### Preview the UI in a browser

`pnpm dev` and open http://localhost:1420. Outside Tauri there is no Rust side, so the UI switches to browser preview mode (`src/lib/devMock.ts`): every command answers with the sample data in `src/test/fixtures.ts`, and chat, downloads and benchmarks are simulated. The status bar shows a Browser preview badge. The desktop app never loads this module.

## Test

```powershell
cargo test -p anvil-core
```

```powershell
pnpm test
```

```powershell
pnpm typecheck
```

Tests never start engines or download models; they use fixtures. A real end-to-end check is `anvil bench --suite quick` against a running engine.

## Files

Everything Anvil writes lives in `~/Anvil` (set `ANVIL_HOME` to move it): `settings.json`, `profiles/*.toml`, `results/*.json` (schema `anvil-result/1`), `models/`, `engines/`, and `logs/` (`anvil.log`, rotated at 5 MB, plus a `crash-*.txt` note for every crash).

## Community results

Sharing is opt-in (Settings). What is sent, how the Convex endpoint protects itself, and what "only from the app" can and cannot guarantee: [docs/COMMUNITY.md](docs/COMMUNITY.md). Plans: [ROADMAP.md](ROADMAP.md).

## Releases and signing

Pushing a `v*` tag runs `.github/workflows/release.yml`: Windows NSIS + MSI, a universal macOS DMG, the CLI, and a signed `latest.json` that installed apps poll for updates (at startup and every 6 hours). Each signature switches on when its secrets exist and is skipped with a warning when they do not.

- Windows signing with Azure Artifact Signing: [docs/WINDOWS-SIGNING.md](docs/WINDOWS-SIGNING.md).
- macOS signing, notarization, and building and testing on a Mac: [docs/MACOS.md](docs/MACOS.md).
- Updater key: `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secrets; the public half is in `src-tauri/tauri.conf.json`. Losing the private key means installed copies can no longer update, so keep an offline backup.
- App icon source: `assets/anvil-icon.svg`; regenerate the set with `pnpm tauri icon assets/anvil-icon-1024.png`.

## Building with a local model

Most of `anvil-core`'s parsers and the UI pages were written by a local model (Qwen3.6-35B-A3B in LM Studio) through `scripts/local-dev.py`: a loop that gives the model a spec and the current file, writes what it returns, runs the test command, and feeds failures back. Tests are written first and protected. See [AGENTS.md](AGENTS.md).

## License

MIT

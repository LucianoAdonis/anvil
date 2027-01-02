# Anvil

**Is your local AI faster now?** Anvil is a free, open-source desktop app and CLI for Windows and macOS. Test the model you already run, change one setting and see what improved. Starting from scratch? Find a model that fits and chat on your own machine. No account or telemetry.

**Website and downloads: https://anvil.neorgon.org/** · [Code signing policy](CODE_SIGNING_POLICY.md)

Direct downloads of the newest release: [Windows installer](https://anvil.neorgon.org/download/windows/) · [macOS disk image](https://anvil.neorgon.org/download/macos/) · [all files](https://github.com/LucianoAdonis/anvil/releases/latest)

[![Latest release](https://img.shields.io/github/v/release/LucianoAdonis/anvil?label=latest&sort=semver)](https://github.com/LucianoAdonis/anvil/releases/latest) [![ci](https://github.com/LucianoAdonis/anvil/actions/workflows/ci.yml/badge.svg)](https://github.com/LucianoAdonis/anvil/actions/workflows/ci.yml) ![License: MIT](https://img.shields.io/badge/license-MIT-blue)

[What’s new in v0.15.1](https://anvil.neorgon.org/blog/anvil-0-15-1/) · [Novedades en español](https://anvil.neorgon.org/es/blog/anvil-0-15-1/)

## Check one change

1. With a model already running, open **Benchmarks → Speed suite → Quick**. Confirm the model, engine, parallel slots and thinking setting. Run the suite and save the result as your baseline.
2. Change one thing, such as the engine build. Load the same model file and open the original result. Choose [**Repeat this test**](docs/BENCHMARKS.md#repeat-this-test).
3. Check the build, context, parallel slots and thinking setting. Choose **Run repeat**. Anvil saves a new result and opens **What changed**. Check the wait for the first token separately from writing speed. If a change falls within noise, repeat before deciding.

**Testing two llama.cpp builds?** [Verify a build change](docs/GUIDED-VERIFICATION.md) runs Quick in both orders and lets you review a redacted report before sharing it.

Updating llama.cpp? [Try a before-and-after check and share what you found](docs/REPEAT-FIELD-GUIDE.md) · [Guía en español](docs/REPEAT-FIELD-GUIDE.md#en-español). Regressions and unchanged results are welcome. Sharing is optional.

On [one reference PC](docs/RESULTS-exia.md#a-qwen38-27b-fully-on-the-gpu), a short chat and a 4K prompt both generated about 72 tokens per second. The wait for the first token went from 0.25 to 1.16 seconds. [How Anvil measures a run](docs/BENCHMARKS.md).

In [Anvil 0.11.0](docs/releases/0.11.0.md), open **Home → Latest results → [Change plans](docs/CHANGE-PLANS.md)** before step 2 to set a deadline and record what you plan to change. [Choose a check](docs/CHOOSING-A-CHECK.md) for noisy results, repeated failures or hardware estimates.

## Your first local chat

With a model running on this computer and online tools off, Anvil sends the conversation to the local engine. Chat history is saved locally. Remote engines and online tools can send data elsewhere. Downloads, repository lookups and update checks also use the network. See [privacy and safety](docs/PRIVACY-AND-SAFETY.md).

| Platform | Getting started |
| --- | --- |
| Windows 10 or 11, x64 | Use the per-user installer. In Engines, check for an existing installation or review the recommended llama.cpp build for your hardware. |
| macOS | Open the disk image and drag Anvil to Applications. On Apple Silicon, the GPU shares memory with the system. Try GGUF with llama.cpp or LM Studio, or see the [MLX guide](docs/MLX.md). Intel Macs use the GGUF route. |
| Linux | Source builds only. The project has no tested Linux release. |

**Quick demo**

1. **Choose** a file in Models. For a new download, open Discover and leave **Fits my PC** on. Look at the size and estimate on the specific row. The filter can include a model with only one suitable variant. Start smaller if memory is tight.
2. **Run** the selected model. Check the engine and any commands, then confirm. If there is no compatible engine, use **Open Engines** and return to Models after setup.
3. **Chat with it** when ready. Try “What can I cook with rice, eggs and carrots?” Follow up with “Make it a 15-minute recipe.” The example prompts fill the message box so you can edit before sending.

For more control, try a task preset in **Profiles**, or choose **Plain chat** in **Optimize** to see a recommendation and its trade-offs. Newcomers can find these pages under **More**.

## News and new engine listings

Choose **Refresh feed** on Home or Engines to get news, blog articles and independent engine listings from the [Anvil website](https://anvil.neorgon.org/#updates). The last successful refresh stays available offline. Engine listings link to projects on GitHub and are separate from the install catalog. [How to publish an entry](docs/FEED.md).

## Share your computer’s performance

Open **Benchmarks → Make a card** after a local speed test. Choose up to five compatible results and preview both sides. Share a PNG or a link that includes the figures you selected. On a supported NVIDIA GPU, you can include average power draw and see estimated energy for the sampled time. [See how Anvil measures and shares results](docs/BENCHMARKS.md#share-a-result-as-a-card).

## Inside Anvil

![Anvil home page, light theme](docs/screenshots/home-light.png)

- **llama.cpp router (0.6)**: llama.cpp profile starts and quick launches load into one `llama-server` in router mode on port 9931 (the next free port when taken), so every tool uses one URL (`http://127.0.0.1:9931/v1`) and picks a model by its profile name; Anvil writes the preset file from your profiles, loads and unloads models on demand, and Stop unloads a model while the router keeps running. A profile can opt into a server of its own, Settings can turn the router off, and benchmarks always get their own server for clean numbers. A setting keeps engines running after Anvil closes, so your tools stay connected (off by default). In the router, a profile whose context is Auto runs at 32K when that fits (else the model's maximum up to 32K, else 8192), so one model cannot take all GPU memory. Details: [docs/LLAMACPP-ROUTER.md](docs/LLAMACPP-ROUTER.md).
- **Engines**: finds LM Studio, llama.cpp (including llama-swap), Ollama, Strata, MLX-LM, Basalt and Magnitude (both detect and connect) and any OpenAI-compatible server on local ports; shows versions and loaded models; installs llama.cpp itself (the right official build for your GPU) and the others through their official installers; starts and stops engines from profiles. A llama.cpp quick launch starts with 32K context when the model allows more and 32K fits in GPU memory, and otherwise leaves the size to llama.cpp (`--fit`); a saved profile set to Auto leaves it to llama.cpp when it runs on a server of its own (in the router it gets a fixed context, see above). Every view (Dashboard, Engines, the status bar, Home, Chat and Benchmarks) reads one shared engine state (`src/lib/engineStatus.ts`), filled by one detection sweep every 10 seconds while the app is in front, at once when the window gets focus, and every 1.5 seconds while an engine is starting. Every start (Launch, a profile's Start, Run, Load, Chat and Benchmarks) checks first: a server that already serves the model is used and Anvil says nothing was started; when another program holds the default port, a quick launch takes the next free one; a start that would clash is refused with the reason, a free port to use and, for a server Anvil started, Replace. A start shows Starting, with the time so far, until Anvil's own run serves the model, and a crash before that says why. The Engines page lists what runs first (port, PID, model, context, slots, uptime); a running engine has no Launch, and one Anvil started offers Restart, Stop and Logs.
- **Engine versions**: marks installed engines that are behind their latest release, and keeps several versions of llama.cpp, KoboldCpp, llamafile, llama-swap and Strata side by side, so an older one is one click away ([docs/ENGINE-VERSIONS.md](docs/ENGINE-VERSIONS.md)).
- **Models**: one library under `~/Anvil/models`, plus the folders engines already use; reads GGUF headers; estimates whether a model fits in VRAM at a given context and KV cache type; exposes a file to LM Studio with a hard link (no second copy); searches and downloads GGUF files from Hugging Face with resume and SHA-256 checks, gated models included once you sign in with an access token.
- **Profiles**: one TOML file per engine configuration (context, parallel slots, GPU layers, KV cache, flash attention, thinking on/off, port), turned into `llama-server` / `lms load` arguments and request settings. Advanced options add raw arguments, extra flags and environment variables, with a live preview of the exact command line. **From a command** turns a pasted `llama-server` command into an unsaved profile, or a llama-swap `config.yaml` into one profile per model, and says what works differently in Anvil. Profiles and settings export to and import from one JSON or TOML file.
- **Benchmarks**: three standard suites (quick, standard, deep) with deterministic prompts, plus one-click run types: a thinking off/on pair, a parallel sweep (1, 2, 4, 8), a 41-question quality check scored automatically, and a multi-agent test ([docs/MULTI-AGENT.md](docs/MULTI-AGENT.md)). Thinking is detected from the responses, not trusted from the request, and comparisons refuse pairs whose requested or observed thinking differs. Runs sample the GPU once a second and flag VRAM near full. A measured engine capability table (JSON schema held, parallel gain, thinking switch honoured) and llmbench import/export. Each suite shows the prompt, output and context size of every test and warns when the loaded context is too small; **Make a card** turns one result, or up to five side by side, into a card that flips (speed on the front, your setup and a QR code on the back) to send as a link or a picture; with no model ready, the page loads one into LM Studio, Ollama or llama.cpp (command shown first) and waits for it. Details: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).
- **English and Spanish**: every page is in both, and the app starts in your computer's language ([docs/LANGUAGES.md](docs/LANGUAGES.md)).
- **Chat**: a local chat app for the running engine: Markdown replies with highlighted code, many chats with search, pins, folders (each with its own default prompt, model and settings) and memories, per-chat context budget with a token estimate, PDF, Word, PowerPoint, Excel and text attachments, questions about a folder of code or documents with the files each answer used, images for vision models, export and import as Markdown or JSON. Saved in the Anvil home; requests go only to your engine ([docs/CHAT.md](docs/CHAT.md)).
- **Tools**: a sourced catalog of 22 MCP servers (web search and fetch, browser automation, files, git and GitHub, memory, databases, docs lookup, code sandboxes) with privacy and license for each; install and test them with the command shown first, keep one `tools.json`, write their config into LM Studio, Claude Code, OpenCode, Continue, Cline and Zed, pick reusable skills, and let Chat call them with Allow and Deny per call ([docs/TOOLS.md](docs/TOOLS.md)).
- **Optimize**: settings for a goal (several subagents on one model, a coding agent, extraction, long documents, chat) on this machine, each labelled measured, estimate or rule of thumb, with one-click profile, a multi-agent check and subagent configs for Claude Code and OpenCode; plus a prompt builder that writes a sanitized prompt about your setup for a stronger model ([docs/OPTIMIZE.md](docs/OPTIMIZE.md)).
- **Speed simulator**: expected decode and prefill speed for 14 model presets (size classes plus named models such as Inkling 2 Mini, Qwen4-35B-A3B, Gemma 4 26B A4B and Qwen3.8 Flash Next) on Macs from M1 to M5, common PC builds by GPU, CPU-only and shared-memory PCs, engine by engine (llama.cpp, LM Studio, Ollama, MLX, vLLM), with measured cells linked to their source, estimates shown as ranges, a This PC row with your own benchmarks, a quantization quality ladder and a "what does tok/s feel like" guide ([docs/SIMULATOR.md](docs/SIMULATOR.md)).
- **Other benchmarks**: links to tests made by other people for the GPU, memory, CPU, disk, stability and local AI, filtered to your system ([docs/OTHER-BENCHMARKS.md](docs/OTHER-BENCHMARKS.md)).
- **Help for newcomers**: a first-run guide (skippable, reopened from Settings) that reads your hardware, explains what Anvil will and will not do, and suggests an engine and a first model that fits; a glossary of the words local LLM tools use (engine, GGUF, quantization, context, KV cache, VRAM vs RAM, offload, MoE, thinking...); a ? next to settings that explains them in plain words. Tips and advice banners can be dismissed; the lightbulb in the status bar lists them and brings them back.
- **MLX on Apple Silicon**: installs MLX-LM per user (uv, pipx, Homebrew or pip `--user`, the command shown first), downloads mlx-community models as whole folders into `~/Anvil/models/mlx/`, starts `mlx_lm.server` on port 8090 with the thinking switch and answer length set, and chats with and benchmarks it like any engine ([docs/MLX.md](docs/MLX.md)).
- **macOS**: the Hardware page reads the GPU memory limit from Metal and shows the `sudo sysctl iogpu.wired_limit_mb` command to raise it until the next restart, with the warnings and the reset command; Anvil never runs it ([docs/MACOS.md](docs/MACOS.md)).
- **Keyboard**. Use `Ctrl+K` or `Cmd+K` to [find a saved run, preview a repeat or pin a favorite](docs/COMMAND-PALETTE.md). Press `?` to list shortcuts.

The benchmark method and the engine findings behind its defaults (thinking off, explicit parallel slots) come from [local-llm-benchmarks](https://github.com/LucianoAdonis/local-llm-benchmarks), which stays the place for measurements and write-ups. The full product plan is `docs/PLAN.md` in that repository.

## Install and update

1. **Install**: download the [Windows installer](https://anvil.neorgon.org/download/windows/) or the [macOS disk image](https://anvil.neorgon.org/download/macos/) from the official release. The Windows installer is currently unsigned. [Check your download](CODE_SIGNING_POLICY.md#verify-a-windows-download) before opening it.
2. **Update (0.5.0 and newer)**: click the version number at the bottom of the sidebar. Anvil checks for a new release, shows what's new and installs it with one click, then restarts. It also checks on its own at start and every 6 hours (Settings can turn that off), and an "Update ready" button appears in the sidebar when one is waiting. An update waits for running downloads, benchmarks and installs to finish.
3. **Update from 0.4.x**: those versions cannot update themselves (the update key changed in 0.5.0). Download the installer again and run it over the old copy. Your settings, profiles and models stay.

To see which version you have, look at the bottom of the sidebar or at Settings, About.

## Screenshots

| | |
|---|---|
| ![Engines, package cards](docs/screenshots/engines-light.png) | ![Discover, the model hub](docs/screenshots/discover-dark.png) |
| ![Models library with the VRAM fit panel](docs/screenshots/models-detail-light.png) | ![Chat with a Markdown reply](docs/screenshots/chat-conversation-dark.png) |
| ![Chat folders and memories](docs/screenshots/chat-library-light.png) | ![Chat list and settings](docs/screenshots/chat-dark.png) |
| ![Benchmarks](docs/screenshots/benchmarks-light.png) | ![Dashboard](docs/screenshots/dashboard-dark.png) |
| ![First-run guide](docs/screenshots/onboarding-light.png) | ![Profile advanced options with the command preview](docs/screenshots/profiles-advanced-dark.png) |
| ![Glossary](docs/screenshots/glossary-light.png) | ![Command palette, Ctrl+K](docs/screenshots/palette-dark.png) |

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

`anvil` with no arguments (or `anvil --help`) prints every command with its options.

### Linux (builds in CI, not released or tested yet)

The desktop app compiles on Ubuntu 22.04 and later in CI. Besides Rust, Node and pnpm it needs WebKitGTK and friends:

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf
pnpm install && pnpm tauri dev
```

## CLI

[Repeat saved tests, inspect a series and use regression checks from a script](docs/REPEAT-CLI.md).

Find the standalone command in the [release files](https://github.com/LucianoAdonis/anvil/releases/latest). On Windows, rename `anvil-cli-windows-x64.exe` to `anvil.exe`. On Apple Silicon or Intel, open `anvil-cli-macos-universal.dmg` (from 0.11.1) and try the command in Terminal.

```bash
"/Volumes/Anvil CLI/anvil" --version
```

To keep the tool after ejecting the image, follow `README.txt` inside. Existing scripts can still unzip `anvil-cli-macos-universal.zip` and run `./anvil --version`. See the [Mac signing and verification guide](docs/MACOS.md#command-line-tool).

`anvil` with no arguments lists every command: hardware and storage (`hw`, `storage`), engines (`engines`, `installed`, `preflight`), models (`models`, `info`), benchmarks (`suites`, `bench`, `run`, `results`, `report`), `profiles`, community results (`share`, `community`), `build` and `--version`. From source: `cargo run -p anvil-cli --release -- <command>`.

### Let an LLM app use Anvil

`anvil mcp` serves Anvil over MCP, so Claude Code, LM Studio or another MCP client can see your engines, models and results and run a benchmark for you. The desktop program does the same with `mcp` as its first argument, without the separate download. Setup, tools and limits: [docs/MCP-SERVER.md](docs/MCP-SERVER.md).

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

[Check local records before a backup](docs/DATA-CHECK.md) in Settings or use `anvil audit --json --gate` in a script.

Everything Anvil writes lives in `~/Anvil`: `settings.json`, `profiles/*.toml`, `results/*.json` (schema `anvil-result/1`), `models/`, `engines/`, `exports/`, and `logs/` (`anvil.log`, rotated at 5 MB, plus a `crash-*.txt` note for every crash). Set `ANVIL_HOME` to move it, or put an empty `portable.flag` file next to the Anvil program to keep everything in an `AnvilData` folder beside it (portable mode).

Anvil has no telemetry or Anvil account. Automatic GitHub checks start after the welcome guide and can download updates in the background. Turn them off there or in Settings → Privacy and updates. Community waits for a request by default. Configured servers receive probes, and remote engines and tools can receive content. See [Privacy and safety](docs/PRIVACY-AND-SAFETY.md) for controls, service policies and removal instructions.

## Community results

Sharing is opt-in (Settings). What is sent, how the Convex endpoint protects itself, and what "only from the app" can and cannot guarantee: [docs/COMMUNITY.md](docs/COMMUNITY.md). Plans: [ROADMAP.md](ROADMAP.md).

## Cite Anvil

For **v0.15.1**, cite [Luciano Adonis Villarroel](https://orcid.org/0009-0008-8239-8011) (2027). *Anvil: A desktop app and CLI for running and benchmarking local language models* (v0.15.1). Zenodo. [https://doi.org/10.5281/zenodo.25901989](https://doi.org/10.5281/zenodo.25901989). [Release verification](docs/releases/0.15.1-verification.md) includes the installer and updater checks, download hashes and archive details.

For v0.15.0, use its [version DOI](https://doi.org/10.5281/zenodo.25888338) and [verification report](docs/releases/0.15.0-verification.md). See the [eight llama.cpp runs](https://anvil.neorgon.org/blog/anvil-0-15-0/) and [repeat the comparison](docs/GUIDED-VERIFICATION.md).

For v0.14.0, use its [version DOI](https://doi.org/10.5281/zenodo.25865040) and [verification report](docs/releases/0.14.0-verification.md).

For v0.13.1, use its [version DOI](https://doi.org/10.5281/zenodo.25843091) and [verification report](docs/releases/0.13.1-verification.md).

For v0.13.0, use its [version DOI](https://doi.org/10.5281/zenodo.25834240) and [verification report](docs/releases/0.13.0-verification.md).

Copy the citation for the build you used from **Settings → About → Cite this version of Anvil**. Use that version’s DOI when available or link its exact [GitHub release](https://github.com/LucianoAdonis/anvil/releases). Use the [all-versions DOI](https://doi.org/10.5281/zenodo.25834237) for the project as a whole. See the [citation metadata](CITATION.cff).

A useful benchmark explains what changed. Include your Anvil version, both engine builds, the public model and quantization, context, thinking state, slots, repeats, first-token delay and generation speed. [Try the comparison guide](docs/REPEAT-FIELD-GUIDE.md) and share a public link if you choose. Regressions and unchanged results are welcome.

## Releases and signing

Pushing a `v*` tag runs [the release workflow](.github/workflows/release.yml). It builds both Windows installers, the universal Mac app and the standalone tools. When enabled, the in-app updater reads `latest.json` at startup and every six hours and verifies the signature on the downloaded update. Official Mac releases require Developer ID signing and notarization.

- Windows installers and CLI are unsigned. SmartScreen may warn about an unknown publisher. Check the release digest before opening a file. See the [Code signing policy](CODE_SIGNING_POLICY.md) and [owner checklist](docs/SIGNING.md).
- macOS signing, notarization, and building and testing on a Mac: [docs/MACOS.md](docs/MACOS.md).
- Updater key: `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secrets; the public half is in `src-tauri/tauri.conf.json`. Losing the private key means installed copies can no longer update, so keep an offline backup. The key was replaced on 2026-12-05 (new key id 81EA82381CD76F13) because the original was lost; 0.4.x copies trust the old key and need one manual install of 0.5.0.
- Edit the [glyph](assets/anvil-mark.svg), [favicon](assets/favicon.svg) or [app icon](assets/anvil-icon.svg) in `assets/`. Run `python scripts/brand.py` to render the website and desktop assets. To regenerate the app icon set, run `pnpm tauri icon assets/anvil-icon-1024.png` and remove the generated `android/` and `ios/` folders. Tauri overwrites both native icons. Finish with `python scripts/brand.py --windows-only` for the Windows app and setup programs, then [`bash scripts/macos-icon.sh`](scripts/macos-icon.sh) on macOS for the white Dock tile. To rebuild just one platform’s icon, run its final command alone.

## Building with a local model

Most of `anvil-core`'s parsers and the UI pages were written by a local model (Qwen3.6-35B-A3B in LM Studio) through `scripts/local-dev.py`: a loop that gives the model a spec and the current file, writes what it returns, runs the test command, and feeds failures back. Tests are written first and protected. See [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE). The license covers only original repository content. Model weights and third-party software that Anvil downloads remain under their own licenses and terms.

See the [Windows and Mac dependency review](docs/licensing/README.md) and [third-party notices](docs/licensing/THIRD-PARTY-NOTICES.txt) for bundled components. [Download the Windows source archive and notices](https://anvil.neorgon.org/licenses/windows/). From v0.11.4, use `anvil licenses` for an offline copy. In the desktop app, find `THIRD-PARTY-NOTICES.txt` next to the Windows executable or in `Anvil.app/Contents/Resources` on Mac.

## Screenshots and website

Screenshots in `docs/screenshots/` come from the browser preview with sample data: run `pnpm build`, then `python scripts/screenshots.py`. The share images (`site-home-og.png` for the landing page, `repo-social-preview.png` for the repo's Settings > Social preview) come from `python scripts/og-image.py`; rerun it after the home screenshot changes. The landing page lives in `site/` and is published to GitHub Pages by `.github/workflows/pages.yml`; it never touches the app.

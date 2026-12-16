<p align="center"><img src="assets/anvil-wordmark.svg" alt="Anvil" width="264"></p>

# Anvil

[![Latest release](https://img.shields.io/github/v/release/LucianoAdonis/anvil?style=flat-square)](https://github.com/LucianoAdonis/anvil/releases/latest)
[![ci](https://img.shields.io/github/actions/workflow/status/LucianoAdonis/anvil/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/LucianoAdonis/anvil/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Last commit](https://img.shields.io/github/last-commit/LucianoAdonis/anvil?style=flat-square)](https://github.com/LucianoAdonis/anvil/commits/main)

**Anvil installs local LLM engines, shows which models fit your PC, starts them from saved profiles, chats with tools, and measures them with standard, repeatable benchmarks.** One desktop app and a CLI, for Windows 10 and 11 (64-bit) and macOS 11 or later. No account and no telemetry; what it reaches on the network, and when, is under [Privacy and safety](#privacy-and-safety).

**[Windows installer](https://anvil.neorgon.com/download/windows/)** · **[macOS disk image](https://anvil.neorgon.com/download/macos/)** · [all files of the latest release](https://github.com/LucianoAdonis/anvil/releases/latest) · [Code signing policy](CODE_SIGNING_POLICY.md)

The Windows installer installs for your user, with no admin rights. It is **not code-signed yet**, so SmartScreen warns the first time: choose "More info", then "Run anyway". The macOS disk image is universal (Apple Silicon and Intel; MLX needs Apple Silicon) and is signed and notarized by Apple. Linux compiles in CI but is not released. Installed copies download signed updates in the background and install them when you click.

The second way in is the `anvil` command-line tool, shipped next to the app in every release:

```bash
unzip anvil-cli-macos-*.zip && ./anvil engines   # on Windows: anvil-cli-windows-x64.exe, renamed to anvil.exe
./anvil bench --suite quick --thinking off       # measures the first running engine it finds
```

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/home-dark.png">
  <img src="docs/screenshots/home-light.png" alt="Anvil's Home page: GPU memory, RAM and GPU load across the top, a Running table with three engines (LM Studio, llama.cpp, KoboldCpp) and their model, context and last decode speed, and a Latest results table with model, suite, engine, thinking state, decode speed and verdict" width="880">
</picture></p>

<p align="center"><sub>Home in browser preview mode, with the sample data from <code>src/test/fixtures.ts</code>, not a real run. Captured 2026-12-12 with the 0.5.2 interface.</sub></p>

> **Anvil measures; it does not publish an engine ranking.** Every result records the thinking state, parallel slots, context and quant, with where each value came from, and Anvil refuses to compare two runs whose requested or observed thinking differs, or whose run types differ: "Thinking changes how long a job takes more than the engine does" (`crates/anvil-core/src/bench/report.rs`). The engine-by-engine run on Windows in this repository was CPU-bound, so its tok/s figures show that the path works and are not an engine comparison.

**Website:** [anvil.neorgon.com](https://anvil.neorgon.com/) ([en español](https://anvil.neorgon.com/es/)) · the [speed simulator on the web](https://anvil.neorgon.com/simulator/), built from the app's own estimator and data.

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/engines-models-dark.png"><img src="docs/screenshots/engines-models-light.png" alt="Engines page with engine cards for llama.cpp, LM Studio, Strata and KoboldCpp, and an open drawer listing the models LM Studio has on disk, each with a Load button"></picture></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/discover-dark.png"><img src="docs/screenshots/discover-light.png" alt="Discover page: a Fits my PC filter, a chart of intelligence index scores for local and frontier models, and a model card with two quants, their sizes, fit verdicts and Download buttons"></picture></td>
  </tr>
  <tr>
    <td align="center"><b>Engines</b>: what is installed and running, and each engine's models</td>
    <td align="center"><b>Discover</b>: open models with ready downloads and whether each quant fits</td>
  </tr>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/benchmarks-dark.png"><img src="docs/screenshots/benchmarks-light.png" alt="Benchmarks page: a Before you run list of programs that would skew the result, the New run form with run type, engine, model, suite and thinking, and the quick suite's tests with prompt, output and context sizes"></picture></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/chat-tools-dark.png"><img src="docs/screenshots/chat-tools-light.png" alt="Chat page: a reply that called a time tool automatically, then a fetch tool call waiting for Allow or Deny, with the chat's tools, context budget and thinking setting on the right"></picture></td>
  </tr>
  <tr>
    <td align="center"><b>Benchmarks</b>: checks before a run, the run form, each test's sizes</td>
    <td align="center"><b>Chat</b>: tool calls that write, run code or go online wait for Allow</td>
  </tr>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/tools-dark.png"><img src="docs/screenshots/tools-light.png" alt="Tools page: prerequisites (Node.js, uv, Docker, Python, Deno) and the MCP server catalog, each server with its privacy tags, runner, license, and Configure, Install, Test and Source actions"></picture></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/community-dark.png"><img src="docs/screenshots/community-light.png" alt="Community page: filters for model, engine, hardware, run, observed thinking, date and verdict, and results grouped like for like, each marked Community, Reported or Reference"></picture></td>
  </tr>
  <tr>
    <td align="center"><b>Tools</b>: an MCP server catalog with privacy and license per server</td>
    <td align="center"><b>Community</b>: shared and published results, ranked only like for like</td>
  </tr>
</table>

Every page in light and dark is in [docs/screenshots](docs/screenshots). They are taken in browser preview mode with sample data: `pnpm build`, then `python scripts/screenshots.py` (needs Python Playwright; see [CONTRIBUTING.md](CONTRIBUTING.md#screenshots)). The current set shows the sidebar of 0.5.2 and 0.6.1 ("Your build", Optimize under System); `main` renames that page "What runs on my PC" and moves Optimize under Run.

## What Anvil does

| Job | What it does | Guide |
|---|---|---|
| **Run engines** | Finds engines on local ports, installs the ones it can from their official sources, and starts and stops them from profiles. 20 named engines (18 in 0.6.1) plus any OpenAI-compatible server; see [Engines](#engines). | [ENGINES](docs/ENGINES.md) |
| **One URL for llama.cpp** | llama.cpp profiles load into one `llama-server` in router mode at `http://127.0.0.1:9931/v1` (or the next free port); tools pick a model by its profile name. A profile can keep a server of its own, and benchmarks always get one. | [LLAMACPP-ROUTER](docs/LLAMACPP-ROUTER.md) |
| **Keep one model library** | `~/Anvil/models` plus the folders engines already use. Reads GGUF headers, links a file into LM Studio with a hard link instead of a copy, and downloads from Hugging Face with resume and SHA-256 checks. | none |
| **Know what fits** | Estimates weights, KV cache, recurrent state and overhead at a given context and KV type, aware of hybrid and sliding-window attention, counting the GPU memory limit macOS reports on Apple Silicon (by default about two thirds of unified memory up to 16 GB, three quarters above). Discover lists open models with ready downloads and, where Artificial Analysis publishes one, their Intelligence Index score. | [MODEL-HUB](docs/MODEL-HUB.md), [SPECIALIZED](docs/SPECIALIZED.md) |
| **Save settings as profiles** | One TOML file per configuration (context, parallel slots, GPU layers, KV cache, flash attention, thinking, port), with raw arguments and environment variables under Advanced and a live preview of the exact command line. Profiles and settings export to and import from one JSON or TOML file. | none |
| **Benchmark** | Three suites with deterministic prompts, five run types, a queue, a capability probe and live GPU sampling (NVIDIA); see [Benchmarks](#benchmarks). Imports and exports llmbench files. | [BENCHMARKS](docs/BENCHMARKS.md), [MULTI-AGENT](docs/MULTI-AGENT.md) |
| **Chat** | Markdown replies, many chats with search, pins, folders and memories, a per-chat context budget, image and text attachments, export as Markdown or JSON. Requests go only to the engine you pick. | [CHAT](docs/CHAT.md) |
| **Give models tools** | A catalog of 22 MCP servers, each checked against its source. Writes their config into LM Studio, Claude Code, OpenCode, Continue, Cline and Zed; Chat asks Allow or Deny before a call that writes, runs code or leaves the PC. | [TOOLS](docs/TOOLS.md) |
| **Connect coding tools** | Connection configs for Claude Code, OpenCode, Continue, Aider, Cline, Roo Code, Zed and Open WebUI, plus curl, Python and TypeScript snippets. A file it overwrites is kept as `.anvil-backup`. | none |
| **Tune for a goal** | Settings for several subagents on one model, a coding agent, extraction, long documents or chat, each value labelled measured, estimate or rule of thumb; subagent configs for Claude Code and OpenCode; a prompt builder. | [OPTIMIZE](docs/OPTIMIZE.md) |
| **Estimate before you buy** | The speed simulator covers 74 machines (M1 to M5 Macs, PC builds by GPU, CPU-only, shared-memory PCs), 14 model presets and 5 engines. Measured cells link their source; estimates are ranges. | [SIMULATOR](docs/SIMULATOR.md) |
| **See what this PC runs** | The PC's tier, community-reported speeds and the largest models it runs; also `anvil build`. Called "Your build" in 0.6.1. | [BUILDS](docs/BUILDS.md) |
| **Check the hardware** | An upgrade advisor with evidence for each suggestion, a 3D view of the PC, and drive speed tests. | [HARDWARE](docs/HARDWARE.md) |
| **MLX on Apple Silicon** | Installs MLX-LM per user (uv, pipx, Homebrew or pip `--user`, the command shown first), downloads mlx-community models into `~/Anvil/models/mlx/`, and serves `mlx_lm.server` on port 8090. None of it has run on a Mac yet. | [MLX](docs/MLX.md) |
| **macOS GPU memory** | Reads the GPU memory limit from Metal and shows the `sudo sysctl iogpu.wired_limit_mb` command to raise it until the next restart, with the reset command. Anvil never runs it. | [MACOS](docs/MACOS.md#6-the-gpu-memory-limit) |
| **Share results** | Opt-in, one result at a time, to a public endpoint; the Community page and `anvil community` read what others shared. | [COMMUNITY](docs/COMMUNITY.md) |
| **Help for newcomers** | A skippable first-run guide (run it again from Settings, Help) that reads your hardware, says what Anvil will and will not do, and suggests an engine and a first model that fits. A glossary (F1), `?` tips next to settings, dismissible tips that the status-bar lightbulb brings back, and an experience level that hides explainers. | none |
| **Keyboard** | `Mod+K` command palette, `?` lists every shortcut, `F1` glossary, `Mod+Shift+L` theme, `Mod+1` to `Mod+9` pages. Mod is Cmd on macOS and Ctrl elsewhere. | none |

What it never does: download an engine or model from anywhere but the official source, run an install command it has not shown you first, or ask for administrator rights on its own ([PRODUCT.md](PRODUCT.md)).

## Engines

| What Anvil does | Engines |
|---|---|
| Installs, starts and stops | llama.cpp (the official build for your GPU), LM Studio, Ollama, Strata, KoboldCpp, llamafile, llama-swap, MLX-LM (macOS only) |
| Installs (Windows and macOS); not started by Anvil | Jan, Lemonade Server (runs as a service), GPT4All, LocalAI (macOS through Homebrew; on Windows and Linux `main` shows its official script for you to run, 0.6.1 runs it after showing it) |
| Detect and connect (you start it) | vLLM, SGLang, TabbyAPI, text-generation-webui, Msty Studio, any OpenAI-compatible server added by URL |
| Detect and connect, untested | Basalt (in 0.6.1); mistral.rs and Docker Model Runner (on `main` only) |

Per-engine OS, install method, ports, how detection and starts work, and what was checked on real hardware: [docs/ENGINES.md](docs/ENGINES.md).

## Benchmarks

Every run goes through the engine's HTTP API, and the suites' prompts are generated deterministically, so the same engine and model get byte-identical input on every machine (on llama.cpp and llamafile the prompt length follows the model's tokenizer). Suites, from `crates/anvil-core/src/bench/suite.rs` (prompt / maximum output tokens, requests at once x runs):

| Suite | Tests | Time (the suite's own description) | Context per request |
|---|---|---|---|
| quick (the default) | chat 64 / 256, 1 x 5; prefill-4k 4,096 / 128, 1 x 5 | about a minute on a mid-range GPU | 4.5K |
| standard | chat 1 x 5; long-output 64 / 1,024, 1 x 5; prefill-4k 1 x 5; prefill-16k 16,384 / 128, 1 x 3; parallel-4 64 / 256, 4 x 5 | several minutes | 17.7K |
| deep | chat 1 x 8; long-output 64 / 2,048, 1 x 5; prefill-4k 1 x 5; prefill-16k 1 x 3; prefill-32k 32,768 / 128, 1 x 3; parallel-4 4 x 5; parallel-8 8 x 5 | ten minutes or more | 35.3K |

| Run type | What it answers |
|---|---|
| Speed suite (`suite`) | One suite, with the chosen thinking state. |
| Thinking off and on (`thinking-pair`) | The same suite twice, shown as a pair; never an engine race. |
| Parallel sweep (`parallel-sweep`) | How total throughput grows at 1, 2, 4 and 8 requests at once (levels 1 to 64). |
| Quality check (`quality`) | 41 exact-answer questions (13 arithmetic, 10 code, 10 format, 8 JSON), scored automatically. Not a substitute for published indices. |
| Multi-agent (`multi-agent`) | 1, 2, 4 and 8 simulated coding agents with growing histories: throughput, latency and fairness ([docs/MULTI-AGENT.md](docs/MULTI-AGENT.md)). |

How the numbers are kept honest ([docs/BENCHMARKS.md](docs/BENCHMARKS.md)):

- **Thinking is off by default**, and Anvil checks what the engine did: reasoning text, a `<think>` block, `reasoning_tokens`, or far more completion tokens than visible text. Asking for off and seeing thinking marks the run "thinking forced by engine" and noisy.
- **Settings come with a source.** Model, quant, context, slots, KV cache type, flash attention and thinking are recorded as the engine reported them, as the profile assumed them, or as unknown. When the engine disagrees with the profile, the result says "settings not verified".
- **Noise is flagged.** Every scenario runs at least 3 times and shows the median ± standard deviation; more than 10% spread is noisy, and output under 80% of the target is "ended early".
- **GPU sampling** reads `nvidia-smi` once a second, so only NVIDIA runs carry it; a run is flagged when VRAM reaches 95%.
- **Results name the model and the server without paths or addresses**: a public model id and an endpoint class.

### Worked example: the context a suite needs

A request needs room for its prompt and its output, plus 10% for tokenizers that count differently (`context_needed` in `suite.rs`). Deep's largest request is prefill-32k:

```text
prompt                    32,768 tokens
maximum output          +    128
one request               32,896
with 10% headroom       x 11 / 10
context needed            36,185 tokens = 35.3K (K = 1,024)
```

So a model loaded with a 32,768-token context, which is what a llama.cpp quick launch gets when 32K fits, has no room for Deep's 32K test, and the Benchmarks page warns that the loaded context is too small. The same sum gives 4,646 tokens (4.5K) for Quick and 18,163 (17.7K) for Standard. On llama.cpp and llamafile the prompt is sized with the server's own tokenizer; elsewhere it is estimated at about 4 characters per token, and the result says which.

### The honest read

- **Anvil ships no measured engine ranking.** The Windows end-to-end run was CPU-bound; the speed simulator compares engines with ranges (measured cells link their source); and the bundled community and reference speeds are reports, ranked only like for like.
- **Some engines have never run in Anvil**: Basalt, mistral.rs and Docker Model Runner were written from their sources. MLX-LM was built and tested with fixtures only; it has not run on a Mac.
- **Runs on AMD, Intel and Apple GPUs carry no live GPU samples**, because sampling uses `nvidia-smi`.
- **Sharing "only from the app" is a speed bump, not a guarantee**: the submit key is in official builds, so the server also validates, rate-limits and moderates ([docs/COMMUNITY.md](docs/COMMUNITY.md)).
- **Not built yet**: task benchmarks with your own prompts and a noise-aware before/after view ([ROADMAP.md](ROADMAP.md)).

## Where things stand

| Area | Status | Notes |
|---|---|---|
| Windows app (NSIS and MSI) and CLI | Released, 0.6.1 (2026-12-14) | Not code-signed yet |
| macOS app (universal DMG) and CLI | Released, 0.6.1 | Signed and notarized; the 0.6.1 CLI is Apple Silicon only, and `main` builds a universal one |
| Linux | Compiles in CI | Not released or tested; AppImage and deb are under Later in the roadmap |
| llama.cpp router | Released, 0.6.0 | Chat through the router is fixed on `main` (0.6.1 read its placeholder context as 0) |
| MLX-LM, Basalt | Released, untested | MLX-LM has not run on a Mac, and Basalt's detection has not run against a real server |
| mistral.rs, Docker Model Runner | On `main` | Detect and connect, untested |
| CLI: strict flags, `--json` on most commands, `profiles show`, `run --profile`, `--flag=value` | On `main` | 0.6.1 ignores unknown flags |
| Task benchmarks, noise-aware before/after view | Open in v0.6 | Not built |
| Upgrade advisor and 3D PC view | First version in 0.5.0 | More planned for v0.7 |
| Translations of the app | Later | The website has a Spanish page |

Full plan: [ROADMAP.md](ROADMAP.md). The benchmark method and the engine findings behind Anvil's defaults (thinking off, explicit parallel slots) come from [local-llm-benchmarks](https://github.com/LucianoAdonis/local-llm-benchmarks), which stays the place for measurements and write-ups; its [docs/PLAN.md](https://github.com/LucianoAdonis/local-llm-benchmarks/blob/main/docs/PLAN.md) is the full product plan.

## CLI

- **Windows:** `anvil-cli-windows-x64.exe` from the release; rename it to `anvil.exe`.
- **macOS:** `anvil-cli-macos-arm64.zip` in 0.6.1 (Apple Silicon); later releases add `anvil-cli-macos-universal.zip`. Unzip it and run `./anvil` in Terminal.
- **From source:** `cargo run -p anvil-cli --release -- <command>`.

| Commands | What they do |
|---|---|
| `hw`, `storage` | CPU, memory, GPUs and disks; drives and where to keep models (`--write` writes and deletes a 1 GiB test file) |
| `engines`, `installed`, `preflight` | Running engines; installed engines and how to install the rest; programs that would skew a benchmark |
| `models`, `info <file.gguf>` | GGUF files in the library and engine folders; a header and a fit estimate (defaults: 32,768 tokens, f16 KV cache) |
| `suites`, `bench`, `run <type>` | The suites; run one (suite and thinking default to the app's Settings); run any run type (thinking off unless asked, or as the profile sets it with `--profile` on `main`) |
| `results`, `report <id> [--vs <id>]` | Saved results; one result or a comparison as Markdown |
| `profiles`, `profiles show <name>` | Profiles; one profile with its router id and command line (`show` is on `main`) |
| `share <id>`, `community` | Share a result (official builds only); list what others shared |
| `build` | This PC's tier, community-reported speeds and the biggest models it runs, as JSON |

`anvil` with no arguments (or `--help`) prints every command with its options, and `anvil --version` prints the version. Files live in `~/Anvil`; `ANVIL_HOME` moves them, and an empty `portable.flag` next to the program turns on portable mode.

## Privacy and safety

| Promise | Where it is enforced |
|---|---|
| No telemetry, no analytics, no account | There is no tracking code. The web view may connect only to Tauri's IPC (`connect-src` in `src-tauri/tauri.conf.json`), so every network call is Rust code listed in [docs/PRIVACY-AND-SAFETY.md](docs/PRIVACY-AND-SAFETY.md). |
| Results store the model as a public id and the server as an endpoint class, never its path or address | `public_model_id` and `endpoint_class` in `crates/anvil-core/src/bench/runner.rs`. A profile's draft model, vision projector and raw arguments are kept as written in local results; shared results leave the profile out |
| Sharing is off until you turn it on, then one result at a time | Settings, then Share in the app, or `anvil share <id> --yes` for one result. Requests are signed (HMAC-SHA256); the server in `convex/` validates, rate-limits and lets you withdraw. Prompts, outputs, paths, addresses and usernames are never sent. |
| An install command is shown before it runs | Install plans carry the exact command (`crates/anvil-core/src/engines/install.rs`); profiles and Start a model show the engine command line. |
| Official sources only | Engines from their own GitHub releases, official install scripts, winget, Homebrew or PyPI (MLX-LM); models from Hugging Face, checked against the SHA-256 it publishes for each large file. Anvil never bundles or mirrors them. |
| No silent elevation | The Windows installer is per user (`installMode: currentUser`); MLX-LM installs per user; the macOS GPU limit command is shown, never run. |
| Updates are signed and wait for you | The updater checks the signature against the public key built into the app, installs only when you click and no install, download, benchmark or chat is running, and never offers a prerelease. |

On by default, without a click: the update check (at start-up and every 6 hours; Settings can turn it off) and, when a newer release exists, the download of its signed package; and, when the Engines or Dashboard page checks versions, public release lists from GitHub and the mlx-lm page on PyPI (asked on every OS, installed or not). Everything else (Hugging Face, installers, the community endpoint, MCP servers) happens when you ask. Files: everything lives in `~/Anvil` ([the full list](docs/PRIVACY-AND-SAFETY.md#files-anvil-writes), also in the app under Settings, About).

## Releases and signing

A `v*` tag runs `.github/workflows/release.yml`: CI again on the tagged commit, a check that the tag matches the version files, then Windows NSIS and MSI installers, a universal macOS DMG, the CLI, and a signed `latest.json` for the in-app updater.

- **Windows:** meant to be signed through the SignPath Foundation program (free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org)). That is not active yet, so today's Windows builds are unsigned. [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md), setup in [docs/SIGNING.md](docs/SIGNING.md); Azure Artifact Signing stays wired as an alternative that is off by default ([docs/WINDOWS-SIGNING.md](docs/WINDOWS-SIGNING.md)).
- **macOS:** the 0.6.1 app and CLI carry a Developer ID signature and are notarized. Building, signing and testing on a Mac: [docs/MACOS.md](docs/MACOS.md).
- **Updates:** copies of 0.4.x cannot update themselves (the update key changed before 0.5.0), so install once from the download links.

Cutting a release, what makes the workflow fail, and the updater key: [CONTRIBUTING.md](CONTRIBUTING.md#cutting-a-release-owner).

## How it is built

```mermaid
flowchart LR
  accTitle: How Anvil is put together
  accDescr: The React UI runs in the system web view and talks to Rust only through src/lib/api.ts, which calls the Tauri commands in src-tauri. In browser preview, src/lib/devMock.ts answers instead, with sample data. The Tauri commands and the anvil CLI both call anvil-core, which holds the logic. anvil-core talks to engines on 127.0.0.1, downloads from Hugging Face and official releases, asks GitHub and PyPI for engine versions, runs official installers, keeps its files in the Anvil home, and sends a result to the community endpoint on Convex only when you press Share. The desktop shell checks GitHub releases for signed updates. The speed simulator code and data feed both the app and the website in site/, published to GitHub Pages.
  UI["React UI<br/>src/"] --> API["src/lib/api.ts<br/>the only bridge"]
  API --> CMD["Tauri commands<br/>src-tauri"]
  API -.->|browser preview| MOCK["src/lib/devMock.ts<br/>sample data"]
  CMD --> CORE["anvil-core<br/>crates/anvil-core"]
  CLI["anvil CLI<br/>crates/anvil-cli"] --> CORE
  CORE --> ENG["Engines on 127.0.0.1<br/>llama.cpp router, LM Studio, Ollama, ..."]
  CORE --> NET["Hugging Face, GitHub releases, PyPI,<br/>install scripts, winget, Homebrew"]
  CORE --> HOME["Anvil home, ~/Anvil<br/>settings, profiles, results, models, logs"]
  CORE -.->|Share, opt-in| CVX["Community endpoint<br/>convex/ on Convex"]
  CMD -->|update check| NET
  SIM["src/lib/simulator.ts<br/>data/simulator.json"] --> UI
  SIM --> SITE["site/ on GitHub Pages<br/>anvil.neorgon.com"]
```

Tauri 2 with React 19 and TypeScript in the system web view (WebView2 on Windows, WKWebView on macOS). The Rust side is one Cargo workspace (edition 2024): `crates/anvil-core` holds the logic with unit tests next to it (parsing and calculation are pure functions; network and process code is a thin layer on top), and `src-tauri` and `crates/anvil-cli` are shells over it, so the app and the CLI share one implementation. CI runs the core tests on Windows, macOS and Linux, compiles the desktop app on all three, and runs the UI's type check, lint and tests, the release-script tests and a version check that keeps `tauri.conf.json`, `package.json` and `Cargo.toml` on one version.

| Decision | Why |
|---|---|
| **One llama.cpp router by default** | Every tool uses one URL; benchmarks keep their own server "so other loaded models do not change the numbers" ([docs/LLAMACPP-ROUTER.md](docs/LLAMACPP-ROUTER.md)). |
| **One model library, hard links into LM Studio** | Engines share files instead of keeping a second copy on disk. |
| **Thinking state and slots on every result** | Thinking changes how long a job takes more than the engine does, so runs with different thinking are never ranked against each other. |
| **The UI reaches Rust only through `src/lib/api.ts`** | Page tests mock one module and the browser preview answers from fixtures. The web view's CSP allows connections only to Tauri's IPC, so every network call is Rust code. |
| **Tests never start engines or download** | Fixtures only (`crates/anvil-core/tests/fixtures`, `src/test/fixtures.ts`), so they run on CI's hosted runners with no engine installed; the real-engine checks are a separate harness. |
| **SignPath Foundation for Windows signing** | Azure Artifact Signing is not offered to individuals in every country ([docs/SIGNING.md](docs/SIGNING.md)). |
| **The macOS CLI ships as a notarized zip** | A bare binary downloaded in a browser loses its execute bit; the zip keeps it. A command-line binary cannot be stapled, so Gatekeeper checks its notarization online on first run. |

Run it locally (Rust stable, Node 22 or later, pnpm; per-OS prerequisites in [CONTRIBUTING.md](CONTRIBUTING.md#set-up)):

```bash
pnpm install
pnpm tauri dev                                   # the app
pnpm dev                                         # the UI alone at http://localhost:1420, with sample data

# the gates CI runs (clippy, the app build and cargo-deny: CONTRIBUTING.md)
cargo test -p anvil-core -p anvil-cli --locked
node scripts/check-version.mjs
pnpm typecheck && pnpm lint && pnpm test
node --test scripts/updater-manifest.test.mjs scripts/signpath-config.test.mjs scripts/check-version.test.mjs
```

## Building with a local model

`scripts/local-dev.py` hands one test-checked task to a local model and loops until the check passes. The model never runs commands: the script gives it the spec and the current files, writes the files it returns (only the ones the task allows), runs the check and sends the failure back, up to 5 rounds. Rust test blocks are restored after every write and protected files are never written, so the model cannot weaken the tests, and the check's exit code is the verdict. How this repo uses it, with the task file format: [AGENTS.md](AGENTS.md).

## Docs

| Guide | What you will learn |
|---|---|
| [PRIVACY-AND-SAFETY](docs/PRIVACY-AND-SAFETY.md) | Every folder Anvil writes, every network call, and how to remove it completely |
| [ENGINES](docs/ENGINES.md) | What Anvil can do with each engine, and how it finds and starts them |
| [LLAMACPP-ROUTER](docs/LLAMACPP-ROUTER.md) | The llama.cpp router: preset file, own servers, settings, the Mac checks |
| [BENCHMARKS](docs/BENCHMARKS.md), [MULTI-AGENT](docs/MULTI-AGENT.md) | Run types, the queue, suites, reading the numbers, observed thinking |
| [E2E-ENGINES](docs/E2E-ENGINES.md), [E2E-ENGINES-MAC](docs/E2E-ENGINES-MAC.md) | What was run against real engines on Windows and on a Mac, and what it found |
| [CHAT](docs/CHAT.md), [TOOLS](docs/TOOLS.md) | Chat, MCP servers and the tool loop's safety rules |
| [MODEL-HUB](docs/MODEL-HUB.md), [SPECIALIZED](docs/SPECIALIZED.md), [BUILDS](docs/BUILDS.md) | Discover, specialized models, and what this PC runs |
| [SIMULATOR](docs/SIMULATOR.md), [OPTIMIZE](docs/OPTIMIZE.md), [HARDWARE](docs/HARDWARE.md) | The speed simulator's method, the Optimizer, the upgrade advisor |
| [MLX](docs/MLX.md), [MACOS](docs/MACOS.md) | MLX-LM on Apple Silicon; building, signing and checking on a Mac |
| [COMMUNITY](docs/COMMUNITY.md) | What sharing sends and how the endpoint protects itself |
| [SIGNING](docs/SIGNING.md), [WINDOWS-SIGNING](docs/WINDOWS-SIGNING.md) | Windows signing with SignPath, and the Azure alternative |
| [ENGINE-LOGOS](docs/ENGINE-LOGOS.md), [INTEGRATION-LOGOS](docs/INTEGRATION-LOGOS.md), [TOOL-LOGOS](docs/TOOL-LOGOS.md) | Where every logo comes from |

Project files: [CONTRIBUTING.md](CONTRIBUTING.md) (set up, checks, releases), [AGENTS.md](AGENTS.md) (rules for coding agents), [PRODUCT.md](PRODUCT.md), [DESIGN.md](DESIGN.md), [ROADMAP.md](ROADMAP.md), [SECURITY.md](SECURITY.md).

## Related projects

Stars read on GitHub on 2026-12-16. The middle column is each project's own description, paraphrased; the last says how Anvil's code uses it.

| Project | Stars | What it says it does | In Anvil |
|---|---|---|---|
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | 139.4k | LLM inference in C/C++ with minimal setup, on a wide range of hardware | Installs the official build for your GPU; runs `llama-server` as the router or per profile |
| [Ollama](https://github.com/ollama/ollama) | 190.4k | Runs open models locally or in the cloud, and connects them to coding agents and apps | Installs it, starts `ollama serve` on the profile's port; a benchmark queue moves between its models |
| [LM Studio](https://lmstudio.ai) | app not open source; [lms](https://github.com/lmstudio-ai/lms) CLI 5.5k | Runs LLMs locally with a model browser, a chat and OpenAI-style endpoints | Installs it, starts and stops it, links models in with hard links, writes MCP config into it |
| [Strata](https://github.com/Niko1221/Strata) | 64.7k | A desktop app, terminal app and inference engine for large local models | Installs and starts it; benchmarks it as its run config sets it up |
| [KoboldCpp](https://github.com/LostRuins/koboldcpp) | 12.6k | Runs GGUF models from one executable, built on llama.cpp | Installs and starts it; passed the Windows end-to-end run after fixes |
| [MLX LM](https://github.com/ml-explore/mlx-lm) | 8.0k | Generates text and fine-tunes LLMs on Apple silicon with MLX | Installs it per user and starts `mlx_lm.server` on port 8090 (untested on a Mac) |
| [llama-swap](https://github.com/mostlygeek/llama-swap) | 6.5k | Hot-swaps between models on demand in front of OpenAI- or Anthropic-compatible servers | Installs it (checksum checked) and starts it with your YAML config |
| [Jan](https://github.com/janhq/jan) | 46.7k | An offline ChatGPT alternative with an OpenAI-compatible API and MCP | Installs it; connects once you start its Local API Server |
| [LocalAI](https://github.com/mudler/LocalAI) | 50.9k | Open models for chat, images, speech and video behind OpenAI- and Anthropic-format APIs | Installs it (or shows the script); connects on port 8080 once you start it |
| [Basalt](https://github.com/jesdga95/basalt) | 7.6k | A local engine for NVIDIA Blackwell GPUs that keeps mixture-of-experts weights that do not fit in VRAM in system RAM | Detects a running server; untested |
| [llama-bench](https://github.com/ggml-org/llama.cpp/tree/master/tools/llama-bench) | part of llama.cpp | llama.cpp's performance tool: prompt processing and generation speed from a model file | Overlaps with Anvil's suites; Anvil measures any engine through `/v1/chat/completions` instead |

## FAQ

<details>
<summary>Does Anvil send anything anywhere?</summary>

Only for the reasons below. There is no telemetry and no account. Two things happen on their own: the update check and, when there is a newer release, its download (start-up and every 6 hours, off in Settings, Privacy and updates); and, when the Engines or Dashboard page checks versions, public release lists from GitHub (and PyPI for MLX-LM). Hugging Face, installers, MCP servers and the community endpoint are reached only when you search, download, install, use a tool or press Share. Benchmark results stay on your PC unless you turn sharing on and press Share, or run `anvil share <id> --yes`. The full table: [docs/PRIVACY-AND-SAFETY.md](docs/PRIVACY-AND-SAFETY.md).
</details>

<details>
<summary>Does it replace LM Studio or Ollama?</summary>

No. They stay the engines; Anvil is the workbench across them. It installs them from their official sources, starts and stops them from profiles, shares one model library with LM Studio through hard links, and benchmarks every engine with the same suites. Bundling engines or models is under "Not planned" in [ROADMAP.md](ROADMAP.md).
</details>

<details>
<summary>Which GPUs does it support?</summary>

For llama.cpp, Anvil installs the official build for your machine: on NVIDIA (Windows and Linux) the newest CUDA build the GPU and driver allow, else Vulkan; on AMD and Intel, Vulkan (ROCm stays a manual choice); with no GPU, the CPU build; on Apple Silicon, the macOS arm64 build. llama.cpp publishes no Intel Mac build, so on an Intel Mac install it with Homebrew and Anvil finds it. Live GPU sampling during benchmarks is NVIDIA only. On Apple Silicon the fit estimate counts the GPU memory limit read from Metal (by default about two thirds of unified memory up to 16 GB, three quarters above), and the Hardware page shows how to raise it.
</details>

<details>
<summary>Is it signed?</summary>

The macOS app and CLI are signed with a Developer ID and notarized by Apple. The Windows installers and CLI are not code-signed yet (the SignPath Foundation application is pending), so SmartScreen warns once. Updates are signed separately, and the app checks that signature before installing ([CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md)).
</details>

<details>
<summary>Where are my files, and how do I remove Anvil?</summary>

Anvil's own files live in `~/Anvil`: settings, profiles, results, chats, models Anvil downloaded, engines it installed itself (such as llama.cpp builds), and logs (`anvil.log`, rotated at 5 MB, plus a `crash-*.txt` note for every crash). Set `ANVIL_HOME` to move it, or put an empty `portable.flag` next to the program to keep everything in an `AnvilData` folder beside it. Engine API keys go to Windows Credential Manager or the macOS Keychain. Removing Anvil completely, step by step: [docs/PRIVACY-AND-SAFETY.md](docs/PRIVACY-AND-SAFETY.md#remove-anvil-completely).
</details>

## Contributing, security and license

Issues that describe a real setup (your engines, GPU and OS) are as useful as code: [CONTRIBUTING.md](CONTRIBUTING.md). Report a vulnerability privately as described in [SECURITY.md](SECURITY.md); logs and crash notes in `~/Anvil/logs` help with any bug report.

[MIT](LICENSE). The license covers this repository's own content; model weights and third-party software keep their own licenses and terms.

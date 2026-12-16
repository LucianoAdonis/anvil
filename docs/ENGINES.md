# Engines in Anvil

Which engines Anvil knows, what it can do with each one, and how it finds and starts them. The
source of truth is `crates/anvil-core/src/engines/catalog.rs` (the `can_install`, `can_launch` and
`untested` flags) and `crates/anvil-core/src/engines/install.rs` (the install plans). This page was
checked against `main` on 2026-12-16; release 0.6.1 has every row except mistral.rs and Docker
Model Runner.

## What Anvil can do with each engine

"Installs" means Anvil runs the official installer or downloads the official release file, after
showing the command or file. "Starts" means Anvil starts and stops the server from a profile or a
quick launch. Engines with neither are detect and connect: you start them, Anvil finds them on
their port and talks to them.

| Engine | OS | Installs | Starts and stops | Notes |
|---|---|---|---|---|
| LM Studio | Windows, macOS, Linux | yes: winget or a Homebrew cask (none on Linux) | yes | |
| llama.cpp | Windows, macOS, Linux | yes: the official release build for your GPU, into `~/Anvil/engines` | yes, in the router or on a server of its own | [LLAMACPP-ROUTER.md](LLAMACPP-ROUTER.md) |
| Ollama | Windows, macOS, Linux | yes: winget or a Homebrew cask (none on Linux) | yes | |
| Strata | Windows, macOS, Linux | yes: its official install script, checked against the release's SHA-256 sums | yes | Benchmarked as its run config sets it up ([BENCHMARKS.md](BENCHMARKS.md#strata)) |
| KoboldCpp | Windows, macOS, Linux | yes: the release file | yes | |
| llamafile | Windows, macOS, Linux | yes: the release file | yes | |
| llama-swap | Windows, macOS, Linux | yes: the release file, checked against its SHA-256 sums | yes | Started with your YAML config |
| MLX-LM | macOS only | yes, per user (uv, pipx, Homebrew or pip `--user`) | yes: `mlx_lm.server` on port 8090 | Not yet run on a Mac ([MLX.md](MLX.md)) |
| Jan | Windows, macOS, Linux | Windows (winget) and macOS (Homebrew cask) | no: start its Local API Server in Jan | Port 1337 |
| LocalAI | Windows, macOS, Linux | macOS: Homebrew. Windows and Linux: Anvil shows the official script for you to run (0.6.1 ran it after showing it) | no | Port 8080 |
| Lemonade Server | Windows, macOS, Linux | Windows (winget) and macOS (Homebrew cask); on Linux Anvil shows the snap command | no: it runs as a service | Port 13305 |
| GPT4All | Windows, macOS, Linux | Windows (winget) and macOS (Homebrew cask) | no: switch on its Local API Server | Port 4891 |
| vLLM | Linux | no | no | Port 8000 |
| SGLang | Linux | no | no | Port 30000 |
| TabbyAPI | Windows, Linux | no | no | Port 5000 |
| text-generation-webui | Windows, macOS, Linux | no | no: start it with `--api` | Port 5000 |
| Msty Studio | Windows, macOS | no | no | Port 11964 |
| Basalt | Windows, Linux | no | no | Untested: never run against a real server |
| mistral.rs | Windows, macOS, Linux | no | no | Untested; on `main`, not in 0.6.1 |
| Docker Model Runner | Windows, macOS, Linux | no | no | Untested; on `main`, not in 0.6.1 |
| Any OpenAI-compatible server | any | no | no | Added by URL in Settings |

Benchmarking does not depend on install or start support: every run goes through the engine's HTTP
API. LM Studio and Ollama load a listed model on request; llama.cpp and Strata must be started first
([BENCHMARKS.md](BENCHMARKS.md)).

## How Anvil finds engines

Every view (Dashboard, Engines, the status bar, Home, Chat and Benchmarks) reads one shared engine
state, `src/lib/engineStatus.ts`. One detection sweep fills it every 10 seconds while the app is in
front, at once when the window gets focus (when the last answer is more than 2 seconds old), and
every 1.5 seconds while an engine is starting. The sweep probes the ports in Settings and any extra
servers listed there.

## How a start works

- Every start (Launch, a profile's Start, Run, Load, Chat and Benchmarks) checks first. A server that
  already serves the model is used, and Anvil says that nothing was started.
- When another program holds the default port, a quick launch takes the next free one. A start that
  would clash is refused with the reason, a free port to use and, for a server Anvil started,
  Replace.
- A start shows Starting, with the time so far, until Anvil's own run serves the model. A crash
  before that says why. After 3 minutes without an answer (1 minute for a start from Chat), Anvil says the engine is not answering yet; it may still be loading.
- The Engines page lists what runs first (port, PID, model, context, slots, uptime). A running engine
  has no Launch; one Anvil started offers Restart, Stop and Logs.

### llama.cpp context sizes

- A quick launch starts with a 32K context when the model allows more and 32K fits in GPU memory.
  Otherwise it leaves the size to llama.cpp (`--fit`).
- A saved profile set to Auto leaves the size to llama.cpp when it runs on a server of its own.
- In the router, a profile set to Auto gets a fixed context instead, so one model cannot take all GPU
  memory: see [LLAMACPP-ROUTER.md](LLAMACPP-ROUTER.md).

## Checked on real hardware

- Windows, 2026-11-30 ([E2E-ENGINES.md](E2E-ENGINES.md)): KoboldCpp, llamafile, llama-swap and
  Ollama passed install, launch, benchmark, chat and stop (some after fixes); LocalAI installed and
  benchmarked after being started by hand; Jan installed, its server not tested. The run was
  CPU-bound, so its tok/s figures show that the path works; they are not an engine comparison.
- Mac, 2026-12-06: the start paths for llama.cpp and LM Studio ([E2E-ENGINES-MAC.md](E2E-ENGINES-MAC.md)).
- Mac, 2026-12-10 and 2026-12-12: the llama.cpp router ([LLAMACPP-ROUTER.md](LLAMACPP-ROUTER.md)).

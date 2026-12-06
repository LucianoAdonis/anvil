Anvil manages local LLM engines (LM Studio, llama.cpp, Ollama, Strata, and MLX-LM on Apple Silicon), organises GGUF models and runs standard benchmarks.

## Which file do I need?

- **Windows:** [`Anvil-windows-x64-setup.exe`](https://anvil.neorgon.com/download/windows/). Double-click it; it installs for your user, no admin needed.
- **Mac:** [`Anvil-macos-universal.dmg`](https://anvil.neorgon.com/download/macos/). Open it and drag Anvil to Applications. Works on Apple Silicon and Intel, macOS 11 or later.

That is all most people need. The other files:

| File | What it is |
|---|---|
| `Anvil-windows-x64.msi` | The same Windows app as an MSI package, for IT-managed installs |
| `anvil-cli-windows-x64.exe` | The `anvil` command-line tool for Windows (no window; run it from a terminal) |
| `anvil-cli-macos-arm64.zip` | The `anvil` command-line tool for Apple Silicon Macs. Unzip it, then run `./anvil` in Terminal. It is not the app |
| `updater-*`, `*.sig`, `latest.json` | Used by the in-app updater; no need to download them |

## New in this release

0.5.1 reworks how Anvil starts and configures engines, after a review from the point of view of people who run local inference every day, and gives the app a new look.

- **Check before every start**: Launch, profile Start, Run, Chat and Benchmarks all check the port first. Anvil reuses a server that already serves the model, loads into a running one, picks the next free port, or says plainly why it will not start, with "Use port N" and "Replace". It never starts a second copy by accident. Ready means the server reports the model you asked for, and Stop says what still answers afterwards.
- **Engines page**: what is running comes first (build, port, PID, model, context, slots, uptime) with Stop, Restart and Logs. A running engine shows no Launch button, and the Launch dialog shows the exact command it will run.
- **Auto sizing with read-back**: quick launches let llama.cpp's `--fit` pick slots and GPU layers and start at 32K context when the model allows more and it fits in GPU memory (a 9B model on a 24 GB Mac now takes 6.7 GiB instead of 16.8); saved profiles keep Auto. Anvil shows what the engine actually applied (GPU layers, flash attention, KV cache type, memory and what `--fit` changed on llama.cpp, plus Ollama and LM Studio, including the parallel slots LM Studio chose), with mismatches marked. Profiles gain typed fields for MoE experts on CPU, batch sizes, threads, tensor split, draft models, vision projectors and sampling, and raw flags are checked against your installed `llama-server`. LM Studio loads go through its REST API. llama.cpp now defaults to port 9931.
- **Honest benchmarks**: every recorded setting says whether the engine reported it or it was assumed, each scenario runs at least 5 times with median and spread, long-output runs ask for a fixed length and flag early stops, and Community ranks only like for like. Every measured claim in the app says whose PC, when and how many runs.
- **Experience level**: the first-run guide asks once whether you are new, use LM Studio or Ollama, or run llama.cpp yourself. Experts get no explainers and see the commands and evidence by default.
- **New design**: ruled rows instead of card grids, a dark mode designed on its own, DIN labels and figures (D-DIN bundled), and timing colours that only mark like-for-like results: purple for the fastest run, green for an engine's own best, yellow for slower than its best. Home shows your rig, what is running with its last speed, and the latest results.
- **Smaller fixes**: one unit (GiB) for files, VRAM and RAM; a warning before downloading a model that spills to RAM or does not fit; a llama.cpp build folders setting; ports typed with spaces; settings and profiles saved with a BOM now load; `anvil <command> --help` prints help instead of running the command.

0.5.0 brought MLX-LM on Apple Silicon, the Benchmarks queue, the upgrade advisor and direct download links: see the [0.5.0 notes](https://github.com/LucianoAdonis/anvil/releases/tag/v0.5.0). Copies of 0.4.x cannot update by themselves (the update key changed), so install once from the download links.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build needs right-click > Open the first time (or `xattr -dr com.apple.quarantine /Applications/Anvil.app`). Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

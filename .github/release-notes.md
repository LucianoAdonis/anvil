Anvil manages local LLM engines (llama.cpp, LM Studio, Ollama, KoboldCpp, MLX-LM on Apple Silicon, Strata, Magnitude and others), organises GGUF models and runs standard benchmarks.

## Which file do I need?

- **Windows:** [`Anvil-windows-x64-setup.exe`](https://anvil.neorgon.com/download/windows/). Double-click it; it installs for your user, no admin needed.
- **Mac:** [`Anvil-macos-universal.dmg`](https://anvil.neorgon.com/download/macos/). Open it and drag Anvil to Applications. Works on Apple Silicon and Intel, macOS 11 or later.

That is all most people need. The other files:

| File | What it is |
|---|---|
| `Anvil-windows-x64.msi` | The same Windows app as an MSI package, for IT-managed installs |
| `anvil-cli-windows-x64.exe` | The `anvil` command-line tool for Windows (no window; run it from a terminal) |
| `anvil-cli-macos-universal.zip` | The `anvil` command-line tool for Macs (Apple Silicon and Intel; the same file is also named `anvil-cli-macos-arm64.zip` for older links). Unzip it, then run `./anvil` in Terminal. It is not the app |
| `updater-*`, `*.sig`, `latest.json` | Used by the in-app updater; no need to download them |

## New in this release

Anvil 0.8.0 makes it easier to run a local model, see what fits and share how your computer performs.

- **Choose, run and chat.** Select an installed model to see Run immediately. Anvil explains the engine check, loading and recovery steps. When the model is ready, open Chat with it selected. Technical details are still available.
- **Discover** starts with Fits my PC and Best fit. Each download has its own estimate. One variant can qualify a model, including with slower CPU offload. What runs on my PC is now in the beginner sidebar.
- **Profiles and Optimize.** Start a profile with an installed model and a task preset, or use the advanced controls. Optimize starts with one chat slot and clears old estimates when you change the setup.
- **Performance cards.** Open Benchmarks and choose Make a card. Show up to five compatible local runs, flip the card to check the hardware and slots, then copy a link or save a PNG. Anyone with the link can read and edit its figures.
- **GPU power and energy.** Supported NVIDIA GPUs show average and peak watts, sampled time and estimated watt-hours. This covers one GPU across all workloads. You can leave the readings off your card.
- **Managing models and engines.** Check disk use and how much space deletion would free. See outdated engines, keep multiple versions, and connect to Magnitude. Click the version in the sidebar to read the changes and check for updates.

Older notes: [0.7.0](https://github.com/LucianoAdonis/anvil/releases/tag/v0.7.0), [0.6.2](https://github.com/LucianoAdonis/anvil/releases/tag/v0.6.2), [0.6.0](https://github.com/LucianoAdonis/anvil/releases/tag/v0.6.0). Copies of 0.4.x cannot update by themselves (the update key changed), so install once from the download links.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build has to be allowed once: on macOS 15 or later, open it, then System Settings > Privacy & Security > Open Anyway (on macOS 14 and earlier, right-click > Open), or run `xattr -dr com.apple.quarantine /Applications/Anvil.app`. Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

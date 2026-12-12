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

0.5.2 fixes what a first run on a Mac turned up before the launch post.

- **Benchmarks no longer lose requests**: in the app, a quick suite against a current llama.cpp could lose 1 to 4 of its 10 requests ("error sending request") and miss the engine's settings, so results came out noisy with every setting "unknown". Each request now opens its own connection, one that never reached the server is sent once more, and a failure says why.
- **Older NVIDIA cards get a llama.cpp that uses them**: GTX 900 and 10 series cards, other pre-Turing cards and drivers older than 580 now get the CUDA 12 build (or Vulkan) instead of a CUDA 13 build they cannot run.
- **Sharing**: "Open Settings" under your results goes straight to the sharing switch.
- **Command line**: `anvil --version`, an error for an unknown command, a message when there are no results or profiles yet, and `anvil info` names a missing file.

0.5.1 reworked how Anvil starts and configures engines and gave the app a new look: see the [0.5.1 notes](https://github.com/LucianoAdonis/anvil/releases/tag/v0.5.1). 0.5.0 brought MLX-LM on Apple Silicon, the Benchmarks queue, the upgrade advisor and direct download links: see the [0.5.0 notes](https://github.com/LucianoAdonis/anvil/releases/tag/v0.5.0). Copies of 0.4.x cannot update by themselves (the update key changed), so install once from the download links.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build needs right-click > Open the first time (or `xattr -dr com.apple.quarantine /Applications/Anvil.app`). Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

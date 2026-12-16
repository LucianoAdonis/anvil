Anvil manages local LLM engines (llama.cpp, LM Studio, Ollama, KoboldCpp, MLX-LM on Apple Silicon, Strata and a dozen more), organises GGUF models and runs standard benchmarks.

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

0.6.2 is a fix release: a 20-angle review of 0.6.1 and everything it found, except new features.

- **Chat on the llama.cpp router works**: Chat read the router's context as 0 and refused every message. It now reads each model's own context and tool support, and loads router models on demand. Replies also send the endpoint's API key.
- **Sharing**: every engine Anvil supports can share results (the server refused 15 of them), you see exactly what will be sent before it goes, and a shared result can be withdrawn. Ollama cloud models are never benchmarked or shared as local.
- **Safer installs and downloads**: llama.cpp builds are checked against their size and SHA-256, model downloads are pinned to a commit and checked, and resumed downloads are safe. arm64 and Linux CUDA llama.cpp builds, and a Stable or Nightly channel.
- **Profiles**: an imported profile can no longer load other code or open the server to the network. Your own profiles can opt in to PATH and library variables. Duplicate, Rename and Save as copy.
- **Benchmarks**: warm-ups, no replayed prompts across levels, comparisons on the main number, and a queue that keeps going after a reload.
- **Models**: one row per split model, the vision projector downloads with its model, and memory fit counts sliding-window layers, several GPUs and VRAM already in use.
- **Getting started**: a Get started list on Home installs an engine, downloads a first model, runs it and opens Chat in place. New users see six pages; the rest sit under More.
- **Robustness**: a broken settings file is recovered instead of lost, a crash in one page no longer takes the app down, logs go to `~/Anvil/logs`, and Settings > About can create a diagnostics file.
- **Thinking off** now uses llama.cpp's `--reasoning off` on builds that have it.
- **Accessibility and look**: reduced motion, focus rings, a skip link, local date and number formats, and the 3D PC in the app's colours.

Tested against a real llama.cpp router on a Mac (build b12359). Not yet tried on Windows with real engines, so please report what you see.

0.6.0 brought one llama.cpp router for every profile: see the [0.6.0 notes](https://github.com/LucianoAdonis/anvil/releases/tag/v0.6.0). Older notes: [0.6.1](https://github.com/LucianoAdonis/anvil/releases/tag/v0.6.1), [0.5.2](https://github.com/LucianoAdonis/anvil/releases/tag/v0.5.2). Copies of 0.4.x cannot update by themselves (the update key changed), so install once from the download links.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build has to be allowed once: on macOS 15 or later, open it, then System Settings > Privacy & Security > Open Anyway (on macOS 14 and earlier, right-click > Open), or run `xattr -dr com.apple.quarantine /Applications/Anvil.app`. Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

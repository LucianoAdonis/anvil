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

0.6.1 is a small update on top of 0.6.0.

- **Basalt, detect and connect**: Anvil now recognises a running [Basalt](https://github.com/jesdga95/basalt) server (a Strata fork for NVIDIA Blackwell GPUs only) and lists it under Detect and connect with an Untested badge. Anvil never recommends it and does not install or launch it yet. Before this, a Basalt server was reported as KoboldCpp.

Detection was written from Basalt's source and has not been tried against a real server yet, so please report what you see if you run one.

0.6.0 brought one llama.cpp router for every profile: see the [0.6.0 notes](https://github.com/LucianoAdonis/anvil/releases/tag/v0.6.0). Older notes: [0.5.2](https://github.com/LucianoAdonis/anvil/releases/tag/v0.5.2), [0.5.1](https://github.com/LucianoAdonis/anvil/releases/tag/v0.5.1). Copies of 0.4.x cannot update by themselves (the update key changed), so install once from the download links.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build has to be allowed once: on macOS 15 or later, open it, then System Settings > Privacy & Security > Open Anyway (on macOS 14 and earlier, right-click > Open), or run `xattr -dr com.apple.quarantine /Applications/Anvil.app`. Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

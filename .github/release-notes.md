Anvil manages local LLM engines (LM Studio, llama.cpp, Ollama, Strata, and MLX-LM on Apple Silicon), organises GGUF models and runs standard benchmarks.

## Downloads

| File | For |
|---|---|
| `Anvil_*_x64-setup.exe` | Windows installer (per user, no admin) |
| `Anvil_*_x64_en-US.msi` | Windows MSI |
| `Anvil_*_universal.dmg` | macOS 11 or later, Apple Silicon and Intel |
| `anvil-cli-windows-x64.exe`, `anvil-cli-macos-arm64` | The `anvil` command-line tool |
| `latest.json`, `*.sig`, `*.app.tar.gz` | Used by the in-app updater; no need to download them |

## New in this release

- **MLX-LM on Apple Silicon Macs**: install it per user (uv, pipx, Homebrew or pip, the command shown first), update it, download MLX models into the shared models folder, Start and Stop it, chat with it and benchmark it like the other engines (docs/MLX.md).
- **Speed simulator**: now covers 14 models (Inkling 2 Mini among the seven new ones), and the same estimator powers a web version on the landing page.
- **Specialized picks for December 2026**: Kandinsky ImageSR 2.0 and Video SR 2.0, PixelMatte, BEN3, Ming-Image 0.2 Design and OmniEVIE-4B; Hy-MT3 replaces HY-MT1.5 for translation.
- **Integrations**: official logos for OpenCode, Continue, Aider, Roo Code, Zed, curl and Python.
- **Upgrade advisor and 3D PC view** on the Hardware page: rules over your GPU, memory modules (speed against the XMP/EXPO rating, channels, free slots), power plan and driver, each with its evidence and confidence, checked against your largest model; plus a 3D model of the PC built from the detected parts (docs/HARDWARE.md).
- **Mac fixes**: model files linked into LM Studio's folder show their real size, LM Studio shows its own install folder, and the APFS data volume no longer appears as a second disk.
- **Updates**: this release publishes the update feed, so copies of 0.4.0 and 0.4.1 can update from the sidebar from now on.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build needs right-click > Open the first time (or `xattr -dr com.apple.quarantine /Applications/Anvil.app`). Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

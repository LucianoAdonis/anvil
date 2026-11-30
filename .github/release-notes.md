Anvil manages local LLM engines (LM Studio, llama.cpp, Ollama, Strata), organises GGUF models and runs standard benchmarks.

## Downloads

| File | For |
|---|---|
| `Anvil_*_x64-setup.exe` | Windows installer (per user, no admin) |
| `Anvil_*_x64_en-US.msi` | Windows MSI |
| `Anvil_*_universal.dmg` | macOS 11 or later, Apple Silicon and Intel |
| `anvil-cli-windows-x64.exe`, `anvil-cli-macos-arm64` | The `anvil` command-line tool |
| `latest.json`, `*.sig`, `*.app.tar.gz` | Used by the in-app updater; no need to download them |

## New in this release

- **Engines as package cards**: icon, description, website, install state, and a "Recommended" badge picked from your hardware.
- **One-click install** for LM Studio, llama.cpp, Ollama and Strata (Strata via its official installer script, checked against the release's SHA-256 sums).
- **Launch from the app** with a live console, Strata included (pick one of its installed models); Stop ends the whole process tree.
- **Chat**: one built-in chat page for any running engine, with thinking on/off and a speed readout.
- **Suggested models** with exact sizes and a "fits your GPU" label, one click to download.
- **Shared storage**: finds models stored more than once ("Save X GB"), replaces verified copies with hard links, and links the Anvil library into LM Studio.
- **Model metadata** from Hugging Face (license, downloads, base model) for files in your library.
- Dashboard and engine health checks.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build needs right-click > Open the first time (or `xattr -dr com.apple.quarantine /Applications/Anvil.app`). Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

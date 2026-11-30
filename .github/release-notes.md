Anvil manages local LLM engines (LM Studio, llama.cpp, Ollama, Strata), organises GGUF models and runs standard benchmarks.

## Downloads

| File | For |
|---|---|
| `Anvil_*_x64-setup.exe` | Windows installer (per user, no admin) |
| `Anvil_*_x64_en-US.msi` | Windows MSI |
| `Anvil_*_aarch64.dmg` | macOS on Apple Silicon (not yet tested on a real Mac) |
| `anvil-cli-windows-x64.exe`, `anvil-cli-macos-arm64` | The `anvil` command-line tool |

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

These builds are **not code-signed yet**. Windows SmartScreen will warn: choose "More info", then "Run anyway". On macOS, right-click the app and choose Open the first time (or run `xattr -dr com.apple.quarantine /Applications/Anvil.app`). Signing is planned (docs/WINDOWS-SIGNING.md, milestone v0.3).

The full plan: ROADMAP.md.

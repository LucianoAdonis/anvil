Anvil manages local LLM engines (LM Studio, llama.cpp, Ollama, Strata), organises GGUF models and runs standard benchmarks.

## Downloads

| File | For |
|---|---|
| `Anvil_*_x64-setup.exe` | Windows installer (per user, no admin) |
| `Anvil_*_x64_en-US.msi` | Windows MSI |
| `Anvil_*_aarch64.dmg` | macOS on Apple Silicon (not yet tested on a real Mac) |
| `anvil-cli-windows-x64.exe`, `anvil-cli-macos-arm64` | The `anvil` command-line tool |

## New in this release

- Opt-in sharing of benchmark results to the community server, and a Community page to compare them (see docs/COMMUNITY.md).
- Defaults in Settings: suite, thinking state, sharing.
- One-click starter profiles from loaded models; a decode-speed chart on Benchmarks.
- `anvil share` and `anvil community` in the CLI.

## Before you install

These builds are **not code-signed yet**. Windows SmartScreen will warn: choose "More info", then "Run anyway". On macOS, right-click the app and choose Open the first time (or run `xattr -dr com.apple.quarantine /Applications/Anvil.app`). Signing is planned (docs/WINDOWS-SIGNING.md, milestone v0.3).

The full plan: ROADMAP.md.

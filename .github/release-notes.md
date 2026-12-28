Anvil manages local AI engines, helps you choose models that fit your computer and measures how fast they run.

## Which file do I need?

- **Windows** · Download [Anvil-windows-x64-setup.exe](https://anvil.neorgon.com/download/windows/). Double-click it to install for your user account.
- **Mac** · Download [Anvil-macos-universal.dmg](https://anvil.neorgon.com/download/macos/). Open it and drag Anvil to Applications. The app runs on Apple Silicon and Intel Macs with macOS 11 or later.

| Other files | Purpose |
|---|---|
| `Anvil-windows-x64.msi` | Windows package for IT-managed installs |
| `anvil-cli-windows-x64.exe` | Command-line tool for Windows |
| `anvil-cli-macos-universal.dmg` | Mac command-line tool for Apple Silicon and Intel. Open the image and follow `README.txt`. |
| `anvil-cli-macos-universal.zip` | Same tool for scripts. The older `anvil-cli-macos-arm64.zip` link still works. |
| `updater-*`, `*.sig`, `latest.json` | Files used by the in-app updater |

## New in this release

- In Anvil 0.11.2, the **Mac Dock icon** has a larger Anvil mark on a white tile so it’s easier to spot alongside other apps.
- **Linux source builds** now use zbus 6.9.0 to resolve [RUSTSEC-2026-0724](https://github.com/RustSec/advisory-db/blob/main/crates/zbus/RUSTSEC-2026-0724.md). See the [dependency changes](https://github.com/LucianoAdonis/anvil/blob/v0.11.2/vendor/README.md) if you build from source. This release ships installers for Mac and Windows.
- The **Benchmarks** page now gives priority to an engine with a local chat model already in memory. This helps avoid loading a second model when you start a test.
- Connect a compatible client to **Anvil’s MCP server** to inspect local models, compare saved results and run benchmarks. Use `anvil mcp --read-only` to keep the client from starting or stopping benchmarks. [Setup and privacy details](https://github.com/LucianoAdonis/anvil/blob/v0.11.2/docs/MCP-SERVER.md).

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Anvil only checks the [news and engine feed](https://anvil.neorgon.com/#updates) when you choose **Refresh feed**. The app filters entries on your device. The feed is independent of software updates.

Both Mac disk images are signed and notarized. [Windows signing is pending](https://github.com/LucianoAdonis/anvil/blob/v0.11.2/CODE_SIGNING_POLICY.md), so Windows may show an unknown publisher warning. The in-app updater verifies update signatures on both platforms.

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.11.1) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/main/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

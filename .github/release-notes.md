Anvil manages local AI engines, helps you choose models that fit your computer and measures how fast they run.

## Which file do I need?

- **Windows** · Download [Anvil-windows-x64-setup.exe](https://anvil.neorgon.com/download/windows/). Double-click it to install for your user account.
- **Mac** · Download [Anvil-macos-universal.dmg](https://anvil.neorgon.com/download/macos/). Open it and drag Anvil to Applications. The app runs on Apple Silicon and Intel Macs with macOS 11 or later.

| Other files | Purpose |
|---|---|
| `Anvil-windows-x64.msi` | Windows package for IT-managed installs |
| `anvil-cli-windows-x64.exe` | Command-line tool for Windows |
| `THIRD-PARTY-NOTICES.txt`, `Anvil-windows-source.zip` | [Windows notices and corresponding source](https://anvil.neorgon.com/licenses/windows/). The CLI also supports `anvil licenses`. |
| `anvil-cli-macos-universal.dmg` | Mac command-line tool for Apple Silicon and Intel. Open the image and follow `README.txt`. |
| `anvil-cli-macos-universal.zip` | Same tool for scripts. The older `anvil-cli-macos-arm64.zip` link still works. |
| `updater-*`, `*.sig`, `latest.json` | Files used by the in-app updater |

## New in this release

- Anvil 0.11.3 fixes a **blank Mac window after an update**. If macOS opens Anvil in the background and the first screen stalls, Anvil asks macOS to bring the window forward once. Once Anvil has appeared, switching to another app leaves it in the background.
- If the interface fails to load, the startup screen now offers **Reload** so you can try again without quitting Anvil.
- **Speed simulator** brings model choice, quantization and filters together. It hides machines that lack memory and groups Mac configurations with similar estimates.
- **Benchmarks** suggests the model Anvil started most recently when an engine has several models in memory.
- **Optimize** keeps the verification button disabled while checking the selected model, even if you click as soon as a recommendation appears.
- In **Profiles**, choose **From a command** to turn a `llama-server` command into a draft. Review the imported options and any differences before saving.
- In **Settings → Downloads**, sign in with a **Hugging Face** read token to download gated models you already have access to. [How Anvil handles the token](https://github.com/LucianoAdonis/anvil/blob/v0.11.3/docs/PRIVACY-AND-SAFETY.md).

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Anvil only checks the [news and engine feed](https://anvil.neorgon.com/#updates) when you choose **Refresh feed**. The app filters entries on your device. The feed is independent of software updates.

Both Mac disk images are signed and notarized. [Windows signing is pending](https://github.com/LucianoAdonis/anvil/blob/v0.11.3/CODE_SIGNING_POLICY.md), so Windows may show an unknown publisher warning. The in-app updater verifies update signatures on both platforms.

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.11.2) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/main/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

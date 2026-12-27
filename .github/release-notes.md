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

Anvil 0.11.1 gives the **Mac command-line tool** its own signed disk image with an Apple notarization ticket attached. Open `anvil-cli-macos-universal.dmg` and run the following in Terminal.

```sh
"/Volumes/Anvil CLI/anvil" --version
```

Both ZIP downloads still contain the same universal command. The desktop disk image now carries its own notarization ticket too. If you only use the desktop app, keep using `Anvil-macos-universal.dmg` or the in-app updater.

The Windows release workflow now stops when SignPath is only partly configured. [Windows signing is pending](https://github.com/LucianoAdonis/anvil/blob/v0.11.1/CODE_SIGNING_POLICY.md). The in-app updater continues to verify its own signatures.

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Anvil only checks the [news and engine feed](https://anvil.neorgon.com/#updates) when you choose **Refresh feed**. The app filters entries on your device. The feed is independent of software updates.

See the [code signing policy](https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md) for information about installer signatures. On Windows you can check **Properties → Digital Signatures**. If the build is unsigned, Windows may show a SmartScreen warning.

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.11.0) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/main/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

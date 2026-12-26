Anvil manages local AI engines, helps you choose models that fit your computer and measures how fast they run.

## Which file do I need?

- **Windows** · Download [Anvil-windows-x64-setup.exe](https://anvil.neorgon.com/download/windows/). Double-click it to install for your user account.
- **Mac** · Download [Anvil-macos-universal.dmg](https://anvil.neorgon.com/download/macos/). Open it and drag Anvil to Applications. The app runs on Apple Silicon and Intel Macs with macOS 11 or later.

| Other files | Purpose |
|---|---|
| `Anvil-windows-x64.msi` | Windows package for IT-managed installs |
| `anvil-cli-windows-x64.exe` | Command-line tool for Windows |
| `anvil-cli-macos-universal.zip` | Command-line tool for Mac. Unzip it and run `./anvil` in Terminal. The same file is available as `anvil-cli-macos-arm64.zip` for older links. |
| `updater-*`, `*.sig`, `latest.json` | Files used by the in-app updater |

## New in this release

Anvil 0.9.0 brings news and new engine listings to the app between releases.

- **From Anvil.** On Home, choose **Refresh feed** to see news and blog articles in English or Spanish. Hide or restore entries at any time. The last successful refresh stays available offline.
- **Engine listings.** On Engines, browse projects for your system or choose **All platforms**. Listings open on GitHub. They cannot install software, launch engines or change your server settings.
- **Code check.** In Benchmarks, see how many of ten JavaScript projects a model can fix. Hidden tests grade the work. Results include time per task and, when available, GPU energy per solved task.
- **Performance cards.** On supported builds, choose **Get a short link** for a public preview or embed. You can delete the online card from the same dialog. **Copy link** still works without uploading the card.

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Anvil only checks the [news and engine feed](https://anvil.neorgon.com/#updates) when you choose **Refresh feed**. The app filters entries on your device. The feed is independent of software updates.

See the [code signing policy](https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md) for information about installer signatures. On Windows you can check **Properties → Digital Signatures**. If the build is unsigned, Windows may show a SmartScreen warning.

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.8.0) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/main/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

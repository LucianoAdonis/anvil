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

Anvil 0.11.0 adds **Change plans**. Decide what would make a change worth keeping before you try it.

1. Open **Home → Latest results → Change plans** and choose a saved speed test. Pick one change, such as moving from one parallel slot to two.
2. Set a target. For example, require 90% of replies in each scenario to start within one second.
3. Change the setting yourself and repeat the test. See which requests met the target, whether anything regressed and what else changed. Record **Keep change**, **Revert change** or **Test again**. Recording a decision leaves your server untouched.

If results vary, compare groups of trials or look for recurring misses across quality, tool and code checks. You can also review model files before a download, inspect tool permissions and run performance checks from the CLI.

[Choose a check](https://github.com/LucianoAdonis/anvil/blob/v0.11.0/docs/CHOOSING-A-CHECK.md) · [Explore all 200 changes](https://github.com/LucianoAdonis/anvil/blob/v0.11.0/docs/releases/0.11.0.md)

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Anvil only checks the [news and engine feed](https://anvil.neorgon.com/#updates) when you choose **Refresh feed**. The app filters entries on your device. The feed is independent of software updates.

See the [code signing policy](https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md) for information about installer signatures. On Windows you can check **Properties → Digital Signatures**. If the build is unsigned, Windows may show a SmartScreen warning.

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.10.1) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/main/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

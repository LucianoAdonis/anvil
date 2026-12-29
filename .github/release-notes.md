Anvil manages local AI engines, helps you choose models that fit your computer and measures how fast they run.

## Which file do I need?

- **Windows** · Download [Anvil-windows-x64-setup.exe](https://anvil.neorgon.com/download/windows/). Double-click it to install for your user account.
- **Mac** · Download [Anvil-macos-universal.dmg](https://anvil.neorgon.com/download/macos/). Open it and drag Anvil to Applications. The app runs on Apple Silicon and Intel Macs with macOS 11 or later.

| Other files | Purpose |
|---|---|
| `Anvil-windows-x64.msi` | Windows package for IT-managed installs |
| `anvil-cli-windows-x64.exe` | Command-line tool for Windows |
| [`THIRD-PARTY-NOTICES.txt`](https://github.com/LucianoAdonis/anvil/releases/download/v0.12.0/THIRD-PARTY-NOTICES.txt) | Windows and Mac desktop and CLI notices |
| [`Anvil-windows-source.zip`](https://github.com/LucianoAdonis/anvil/releases/download/v0.12.0/Anvil-windows-source.zip) | Windows component source and license texts |
| `anvil-cli-macos-universal.dmg` | Mac command-line tool for Apple Silicon and Intel. Open the image and follow `README.txt`. |
| `anvil-cli-macos-universal.zip` | Same tool for scripts. The older `anvil-cli-macos-arm64.zip` link still works. |
| `updater-*`, `*.sig`, `latest.json` | Files used by the in-app updater |

## New in this release

- **Set it up for me.** One button on Home and in the welcome guide installs the recommended engine, downloads a model that fits your computer, loads it and opens a chat. It says what it will download, and how big it is, before it starts.
- **Compare your local model with a paid one.** In Benchmarks, the code check can now also run on a hosted model with your own API key. Compare two results to see tasks solved, total time and cost side by side. Anvil asks before each paid run. Type the provider's prices to set a spending limit. It has only been tested with a simulated provider so far, so start with a small limit.
- **Other benchmarks** is a new page with links to CPU, GPU, memory and AI tests made by other people, with search and a small picture for each.
- **Bring your llama-swap setup.** Profiles → From a command now reads a llama-swap `config.yaml` and turns the models you pick into profiles.
- **Clearer profile starts.** When two profiles share a name, Anvil says so. A llama.cpp build in a folder you added in Settings is now found without picking it first.
- **Keep engines running after Anvil closes** is a new setting, off by default, for editors and agents that use your local model.
- **Text size** is in Settings → Appearance, from 90% to 175%. You can also hold Ctrl or Cmd and press +, - or 0.
- **A rounder app icon** that stays visible on dark docks and taskbars.

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Anvil only checks the [news and engine feed](https://anvil.neorgon.com/#updates) when you choose **Refresh feed**. The app filters entries on your device. The feed is independent of software updates.

Both Mac disk images are signed and notarized. [Windows signing is pending](https://github.com/LucianoAdonis/anvil/blob/v0.12.0/CODE_SIGNING_POLICY.md), so Windows may show an unknown publisher warning. The in-app updater verifies update signatures on both platforms.

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.11.4) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/main/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

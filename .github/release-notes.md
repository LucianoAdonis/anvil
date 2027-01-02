Anvil manages local AI engines, helps you choose models that fit your computer and measures how fast they run.

## Which file do I need?

- **Windows** · Download [Anvil-windows-x64-setup.exe](https://anvil.neorgon.org/download/windows/). Double-click it to install for your user account.
- **Mac** · Download [Anvil-macos-universal.dmg](https://anvil.neorgon.org/download/macos/). Open it and drag Anvil to Applications. The app runs on Apple Silicon and Intel Macs with macOS 11 or later.

| Other files | Purpose |
|---|---|
| `Anvil-windows-x64.msi` | Windows package for IT-managed installs |
| `anvil-cli-windows-x64.exe` | Command-line tool for Windows |
| [`THIRD-PARTY-NOTICES.txt`](https://github.com/LucianoAdonis/anvil/releases/download/v0.15.1/THIRD-PARTY-NOTICES.txt) | Windows and Mac desktop and CLI notices |
| [`Anvil-windows-source.zip`](https://github.com/LucianoAdonis/anvil/releases/download/v0.15.1/Anvil-windows-source.zip) | Windows component source and license texts |
| `anvil-cli-macos-universal.dmg` | Mac command-line tool for Apple Silicon and Intel. Open the image and follow `README.txt`. |
| `anvil-cli-macos-universal.zip` | Same tool for scripts. The older `anvil-cli-macos-arm64.zip` link still works. |
| `updater-*`, `*.sig`, `latest.json` | Files used by the in-app updater |

## New in this release

- **Find Anvil more easily on Windows.** The new white tile fills more of the icon at small sizes. Anvil includes 12 sizes for Windows display scaling and uses the same design in Setup.
- **Spot model families at a glance.** The library, Discover, model suggestions and Chat now show 18 [Anvil family symbols](https://github.com/LucianoAdonis/anvil/blob/v0.15.1/docs/licensing/model-icons.md). They adapt to light and dark themes and work offline. An unknown name gets a neutral icon. An icon is a visual hint and does not verify a model’s origin.

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Automatic checks contact GitHub at startup, every six hours and when viewing engine updates. Available app updates can download in the background. Choose on first run or in Settings → Privacy and updates. Installation requires confirmation. The [news feed](https://anvil.neorgon.org/#updates) refreshes on request. Benchmark sharing is off by default.

Both Mac disk images are signed and notarized. Windows installers and CLI are unsigned. Windows may show an unknown publisher warning. Review the [Code signing policy](https://github.com/LucianoAdonis/anvil/blob/v0.15.1/CODE_SIGNING_POLICY.md) and compare your download with its GitHub digest. Anvil verifies updater packages separately on both platforms.

[Cite Anvil v0.15.1](https://github.com/LucianoAdonis/anvil/blob/v0.15.1/CITATION.cff) · [Author ORCID](https://orcid.org/0009-0008-8239-8011)

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.15.0) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/v0.15.1/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

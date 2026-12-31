Anvil manages local AI engines, helps you choose models that fit your computer and measures how fast they run.

## Which file do I need?

- **Windows** · Download [Anvil-windows-x64-setup.exe](https://anvil.neorgon.com/download/windows/). Double-click it to install for your user account.
- **Mac** · Download [Anvil-macos-universal.dmg](https://anvil.neorgon.com/download/macos/). Open it and drag Anvil to Applications. The app runs on Apple Silicon and Intel Macs with macOS 11 or later.

| Other files | Purpose |
|---|---|
| `Anvil-windows-x64.msi` | Windows package for IT-managed installs |
| `anvil-cli-windows-x64.exe` | Command-line tool for Windows |
| [`THIRD-PARTY-NOTICES.txt`](https://github.com/LucianoAdonis/anvil/releases/download/v0.13.0/THIRD-PARTY-NOTICES.txt) | Windows and Mac desktop and CLI notices |
| [`Anvil-windows-source.zip`](https://github.com/LucianoAdonis/anvil/releases/download/v0.13.0/Anvil-windows-source.zip) | Windows component source and license texts |
| `anvil-cli-macos-universal.dmg` | Mac command-line tool for Apple Silicon and Intel. Open the image and follow `README.txt`. |
| `anvil-cli-macos-universal.zip` | Same tool for scripts. The older `anvil-cli-macos-arm64.zip` link still works. |
| `updater-*`, `*.sig`, `latest.json` | Files used by the in-app updater |

## New in this release

- **Ask about a document or folder.** Attach a PDF, Word, PowerPoint or OpenDocument file, or choose a folder. Anvil finds relevant text locally. The selected engine receives excerpts with your question, so choose a local engine for private documents.
- **Use Anvil in Spanish.** Choose English or Spanish in the welcome guide or Settings.
- **Choose when to connect.** Review automatic GitHub checks before they start on a fresh install. Community waits for you to fetch results by default. Saved preferences carry over.
- **Repeat a benchmark and cite it.** Use the same model, thinking state and slots before and after one engine change. Record both builds and copy a versioned citation in Settings → About. [Share a comparison](https://anvil.neorgon.com/blog/llama-cpp-update/) even if nothing improved.
- **Review what ships.** The app uses built-in icons for four more integrations. The license checks now flag changes to bundled fonts and Windows libraries. The Linux build includes a D-Bus dependency fix.

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Automatic checks contact GitHub at startup, every six hours and when viewing engine updates. Available app updates can download in the background. Choose on first run or in Settings → Privacy and updates. Installation requires confirmation. The [news feed](https://anvil.neorgon.com/#updates) refreshes on request. Benchmark sharing is off by default.

Both Mac disk images are signed and notarized. Windows installers and CLI are unsigned. Windows may show an unknown publisher warning. Review the [Code signing policy](https://github.com/LucianoAdonis/anvil/blob/v0.13.0/CODE_SIGNING_POLICY.md) and compare your download with its GitHub digest. Anvil verifies updater packages separately on both platforms.

[Cite Anvil v0.13.0](https://github.com/LucianoAdonis/anvil/blob/v0.13.0/CITATION.cff) · [Author ORCID](https://orcid.org/0009-0008-8239-8011)

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.12.0) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/v0.13.0/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

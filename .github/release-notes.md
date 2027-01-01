Anvil manages local AI engines, helps you choose models that fit your computer and measures how fast they run.

## Which file do I need?

- **Windows** · Download [Anvil-windows-x64-setup.exe](https://anvil.neorgon.org/download/windows/). Double-click it to install for your user account.
- **Mac** · Download [Anvil-macos-universal.dmg](https://anvil.neorgon.org/download/macos/). Open it and drag Anvil to Applications. The app runs on Apple Silicon and Intel Macs with macOS 11 or later.

| Other files | Purpose |
|---|---|
| `Anvil-windows-x64.msi` | Windows package for IT-managed installs |
| `anvil-cli-windows-x64.exe` | Command-line tool for Windows |
| [`THIRD-PARTY-NOTICES.txt`](https://github.com/LucianoAdonis/anvil/releases/download/v0.14.0/THIRD-PARTY-NOTICES.txt) | Windows and Mac desktop and CLI notices |
| [`Anvil-windows-source.zip`](https://github.com/LucianoAdonis/anvil/releases/download/v0.14.0/Anvil-windows-source.zip) | Windows component source and license texts |
| `anvil-cli-macos-universal.dmg` | Mac command-line tool for Apple Silicon and Intel. Open the image and follow `README.txt`. |
| `anvil-cli-macos-universal.zip` | Same tool for scripts. The older `anvil-cli-macos-arm64.zip` link still works. |
| `updater-*`, `*.sig`, `latest.json` | Files used by the in-app updater |

## New in this release

- **Chat works with a small context.** With a model loaded at 4,096 tokens, earlier versions refused every message. Chat now leaves room for your question and lets the reply use the rest. A max tokens value you set yourself is kept, up to three quarters of the context.
- **Compare answers from your models.** Choose **Ask another model** below the last reply to send the same message to a second model, then **Compare** to read the answers side by side. Regenerate keeps the earlier answer too. If you open such a chat in an older version and it saves the chat, only the chosen answer is kept.
- **Attach spreadsheets.** Chat and folder questions read `.xlsx`, `.xlsm` and `.ods` files. Models can get sums wrong, so check their calculations.
- **Read a long document in parts.** When a document does not fit, the model can take notes on every part and answer from them. This can take minutes on a slow computer, and a small model can miss details.
- **Read scanned PDFs.** Chat attaches up to 10 scanned pages as pictures for a model that reads images. If a llama.cpp model from Discover lacks its vision file, Chat offers to download it. Scans inside a folder are still not read.
- **Copy replies with their formatting.** Headings, lists and tables carry over when you paste into an email or document. **Copy Markdown** gives the original text, unless your level is set to New to local models.

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Automatic checks contact GitHub at startup, every six hours and when viewing engine updates. Available app updates can download in the background. Choose on first run or in Settings → Privacy and updates. Installation requires confirmation. The [news feed](https://anvil.neorgon.org/#updates) refreshes on request. Benchmark sharing is off by default.

Both Mac disk images are signed and notarized. Windows installers and CLI are unsigned. Windows may show an unknown publisher warning. Review the [Code signing policy](https://github.com/LucianoAdonis/anvil/blob/v0.14.0/CODE_SIGNING_POLICY.md) and compare your download with its GitHub digest. Anvil verifies updater packages separately on both platforms.

[Cite Anvil v0.14.0](https://github.com/LucianoAdonis/anvil/blob/v0.14.0/CITATION.cff) · [Author ORCID](https://orcid.org/0009-0008-8239-8011)

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.13.1) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/v0.14.0/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

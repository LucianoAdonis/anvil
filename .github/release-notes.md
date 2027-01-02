Anvil manages local AI engines, helps you choose models that fit your computer and measures how fast they run.

## Which file do I need?

- **Windows** · Download [Anvil-windows-x64-setup.exe](https://anvil.neorgon.org/download/windows/). Double-click it to install for your user account.
- **Mac** · Download [Anvil-macos-universal.dmg](https://anvil.neorgon.org/download/macos/). Open it and drag Anvil to Applications. The app runs on Apple Silicon and Intel Macs with macOS 11 or later.

| Other files | Purpose |
|---|---|
| `Anvil-windows-x64.msi` | Windows package for IT-managed installs |
| `anvil-cli-windows-x64.exe` | Command-line tool for Windows |
| [`THIRD-PARTY-NOTICES.txt`](https://github.com/LucianoAdonis/anvil/releases/download/v0.15.0/THIRD-PARTY-NOTICES.txt) | Windows and Mac desktop and CLI notices |
| [`Anvil-windows-source.zip`](https://github.com/LucianoAdonis/anvil/releases/download/v0.15.0/Anvil-windows-source.zip) | Windows component source and license texts |
| `anvil-cli-macos-universal.dmg` | Mac command-line tool for Apple Silicon and Intel. Open the image and follow `README.txt`. |
| `anvil-cli-macos-universal.zip` | Same tool for scripts. The older `anvil-cli-macos-arm64.zip` link still works. |
| `updater-*`, `*.sig`, `latest.json` | Files used by the in-app updater |

## New in this release

- **Verify a build change.** Choose a saved local Quick test in Benchmarks. Run the original and new builds in both orders, with a timed pause between runs. You load each build and confirm each step. Resume after a break without repeating completed steps.
- **Check the evidence.** See whether the 4K wait for the first token moved in the same direction both times. Check power, GPU load and optional background activity. Anvil flags mismatched settings, unreliable timings and mixed outcomes.
- **Share on your terms.** Preview and copy or save a Markdown report without model names or local addresses. Existing results have a guide to card links, local exports and Community. Failed Community submissions can be retried.

Read the [guided verification instructions](https://github.com/LucianoAdonis/anvil/blob/v0.15.0/docs/GUIDED-VERIFICATION.md).

Community sharing remains off by default. Anvil now requests a single-use ticket when you share or withdraw a result, create a short card link or delete one. [Self-hosted servers](https://github.com/LucianoAdonis/anvil/blob/v0.15.0/docs/COMMUNITY.md) need the updated backend with write tickets enabled. The default service continues to support earlier versions.

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Automatic checks contact GitHub at startup, every six hours and when viewing engine updates. Available app updates can download in the background. Choose on first run or in Settings → Privacy and updates. Installation requires confirmation. The [news feed](https://anvil.neorgon.org/#updates) refreshes on request. Benchmark sharing is off by default.

Both Mac disk images are signed and notarized. Windows installers and CLI are unsigned. Windows may show an unknown publisher warning. Review the [Code signing policy](https://github.com/LucianoAdonis/anvil/blob/v0.15.0/CODE_SIGNING_POLICY.md) and compare your download with its GitHub digest. Anvil verifies updater packages separately on both platforms.

[Cite Anvil v0.15.0](https://github.com/LucianoAdonis/anvil/blob/v0.15.0/CITATION.cff) · [Author ORCID](https://orcid.org/0009-0008-8239-8011)

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.14.0) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/v0.15.0/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

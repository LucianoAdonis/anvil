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

Anvil 0.10.1 fixes an **MCP tool approval** issue in Chat and Tools. If you use MCP tools with a remote model, update before your next session.

- Each MCP call now waits for your approval when Anvil detects a remote model. This includes read-only tools and tools you previously allowed to run automatically.
- The check covers off-device endpoints, cloud-tagged models and models an engine identifies as remote, even when the engine runs on your computer.
- Repeated tool call IDs get separate approval requests. Stopping a run cancels a pending request.

Your existing permissions still apply to local models. If a local proxy forwards requests without identifying the remote model, Anvil cannot detect that routing. Review any saved tool exceptions before using such a proxy.

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Anvil only checks the [news and engine feed](https://anvil.neorgon.com/#updates) when you choose **Refresh feed**. The app filters entries on your device. The feed is independent of software updates.

See the [code signing policy](https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md) for information about installer signatures. On Windows you can check **Properties → Digital Signatures**. If the build is unsigned, Windows may show a SmartScreen warning.

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.10.0) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/main/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

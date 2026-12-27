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

Anvil 0.10.0 introduces **Repeat this test**. After an engine update or a settings change, see what got faster, what got slower and where you need more evidence.

- Open a saved local result in **Benchmarks**, choose **Repeat this test** and review the loaded model alongside the original setup. Anvil highlights changes to the build, context, parallel slots and other reported settings.
- Choose **Run repeat** to reuse the saved workload and request settings. Anvil checks the loaded model again and saves a new result. You can reopen **Compare with baseline** from that result later.
- Read **What changed** to compare first-token wait, writing speed, throughput or task scores. The report flags noisy measurements and refuses comparisons across different thinking states.
- Try a speed suite, thinking pair, parallel sweep, multi-agent run, quality check, tool check or code check. The [benchmark guide](https://github.com/LucianoAdonis/anvil/blob/v0.10.0/docs/BENCHMARKS.md#repeat-this-test) explains which local results can be repeated.

## Before you install

If you already use Anvil, click the version in the sidebar to check for updates. Versions 0.4.x require a fresh installer because the updater key changed.

Anvil only checks the [news and engine feed](https://anvil.neorgon.com/#updates) when you choose **Refresh feed**. The app filters entries on your device. The feed is independent of software updates.

See the [code signing policy](https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md) for information about installer signatures. On Windows you can check **Properties → Digital Signatures**. If the build is unsigned, Windows may show a SmartScreen warning.

[Previous release](https://github.com/LucianoAdonis/anvil/releases/tag/v0.8.0) · [Privacy and safety](https://github.com/LucianoAdonis/anvil/blob/main/docs/PRIVACY-AND-SAFETY.md) · [Report a problem](https://github.com/LucianoAdonis/anvil/issues)

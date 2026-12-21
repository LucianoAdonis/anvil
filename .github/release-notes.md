Anvil manages local LLM engines (llama.cpp, LM Studio, Ollama, KoboldCpp, MLX-LM on Apple Silicon, Strata and a dozen more), organises GGUF models and runs standard benchmarks.

## Which file do I need?

- **Windows:** [`Anvil-windows-x64-setup.exe`](https://anvil.neorgon.com/download/windows/). Double-click it; it installs for your user, no admin needed.
- **Mac:** [`Anvil-macos-universal.dmg`](https://anvil.neorgon.com/download/macos/). Open it and drag Anvil to Applications. Works on Apple Silicon and Intel, macOS 11 or later.

That is all most people need. The other files:

| File | What it is |
|---|---|
| `Anvil-windows-x64.msi` | The same Windows app as an MSI package, for IT-managed installs |
| `anvil-cli-windows-x64.exe` | The `anvil` command-line tool for Windows (no window; run it from a terminal) |
| `anvil-cli-macos-universal.zip` | The `anvil` command-line tool for Macs (Apple Silicon and Intel; the same file is also named `anvil-cli-macos-arm64.zip` for older links). Unzip it, then run `./anvil` in Terminal. It is not the app |
| `updater-*`, `*.sig`, `latest.json` | Used by the in-app updater; no need to download them |

## New in this release

0.8.0 makes Anvil easier to keep up to date and nicer to live with day to day.

- **Updates in one place**: click the version number (sidebar or status bar) to check for an update, read what is new and install it from one dialog. It waits while a download or benchmark runs.
- **Delete a model**: Models > Library > Delete removes every part of a model and says exactly how much space comes back. It warns when an engine or profile uses the model, and lists every file before anything is deleted. Deleted files skip the Trash.
- **Disk use**: Models > Storage shows each disk (models, other files, free) and your largest models, ready to move or delete.
- **Downloads pause during benchmarks** so they don't skew the numbers, and pick up again 10 seconds after the run ends. You can turn this off in Settings > Downloads.
- **Notifications**: when a download, benchmark, engine install, move or tuning run ends or fails while Anvil is in the background, you get a system notification. Settings > Privacy and updates turns them off.
- **Report a problem**: one button (crash notice, error screens, Settings > About, the command palette) writes a diagnostics file with private details removed and opens a prefilled GitHub bug report. Nothing is sent by itself.
- **One Anvil at a time**: opening Anvil again brings the open window to the front instead of starting a second copy.
- **Window memory**: Anvil reopens at the size and place you left it.
- **Settings in the command palette**: Ctrl+K (Cmd+K on Mac) and type, say, "speed limit" to jump to that setting.

Checked in the app on a Mac: one instance, window memory, the update dialog and notifications.

Older notes: [0.7.0](https://github.com/LucianoAdonis/anvil/releases/tag/v0.7.0), [0.6.2](https://github.com/LucianoAdonis/anvil/releases/tag/v0.6.2). Copies of 0.4.x cannot update by themselves (the update key changed), so install once from the download links.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build has to be allowed once: on macOS 15 or later, open it, then System Settings > Privacy & Security > Open Anyway (on macOS 14 and earlier, right-click > Open), or run `xattr -dr com.apple.quarantine /Applications/Anvil.app`. Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

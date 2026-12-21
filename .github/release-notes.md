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

0.7.0 adds a tuner, steadier downloads, a way to move models between disks and leaner chats with tools.

- **Tuner**: Optimize can now check its suggested llama.cpp settings with real runs on your PC ("Check it with real runs", then "Start tuning"). It tries drafting, offload, batch sizes, KV cache type and threads one at a time, keeps a change only when it is clearly faster, and saves the winner as a profile. From a terminal: `anvil tune <model.gguf>`.
- **Steadier downloads**: Settings > Downloads has a speed limit, the number of connections and files at once, and a **Stable** preset (one file, one connection, 10 MB/s) for home routers that hang under load. A stuck connection now gives up after 60 seconds and the download picks up where it stopped, retrying for up to about 9 minutes.
- **Move to another disk**: free space on a full disk by moving a model (every part, plus its vision file) or a llama.cpp build to another disk instead of deleting it. Profiles follow the new path and Anvil keeps listing the model.
- **Leaner chats**: long chats keep the engine's prompt cache instead of making it re-read the whole history every turn, and a line under each reply shows how much of the prompt came from the cache. With many tools, Chat sends the few that match your message and loads the rest on request; skills load only when used.
- **Tool check**: a new benchmark that tells you whether a model can use tools reliably (seven tasks against 40 tools), with and without the tool loadout.
- **Optimizer and results**: split models get 1.5 GB more VRAM headroom and no drafting (it made them slower), llama.cpp results now record the KV cache type and flash attention, and split GGUFs are named without the shard number.
- **Router and Basalt fixes**: router benchmarks keep the model's quant and context, the router list shows the context a model really runs with, and Basalt (checked on a real 0.9.0 server) reports its quant and KV cache and is recognised while it loads.
- **Release notes in the app**: Settings > About shows what is new before you install an update, and Anvil shows this list once after it updates.

Not yet tried with real engines on every platform: the tuner has not had a GPU run, and moving models across real disks was checked by tests only, so please report what you see. A 1.9 GB download held its speed cap with no stalls on a Mac.

Older notes: [0.6.2](https://github.com/LucianoAdonis/anvil/releases/tag/v0.6.2), [0.6.0](https://github.com/LucianoAdonis/anvil/releases/tag/v0.6.0). Copies of 0.4.x cannot update by themselves (the update key changed), so install once from the download links.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build has to be allowed once: on macOS 15 or later, open it, then System Settings > Privacy & Security > Open Anyway (on macOS 14 and earlier, right-click > Open), or run `xattr -dr com.apple.quarantine /Applications/Anvil.app`. Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

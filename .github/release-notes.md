Anvil manages local LLM engines (LM Studio, llama.cpp, Ollama, Strata, and MLX-LM on Apple Silicon), organises GGUF models and runs standard benchmarks.

## Which file do I need?

- **Windows:** [`Anvil-windows-x64-setup.exe`](https://anvil.neorgon.com/download/windows/). Double-click it; it installs for your user, no admin needed.
- **Mac:** [`Anvil-macos-universal.dmg`](https://anvil.neorgon.com/download/macos/). Open it and drag Anvil to Applications. Works on Apple Silicon and Intel, macOS 11 or later.

That is all most people need. The other files:

| File | What it is |
|---|---|
| `Anvil-windows-x64.msi` | The same Windows app as an MSI package, for IT-managed installs |
| `anvil-cli-windows-x64.exe` | The `anvil` command-line tool for Windows (no window; run it from a terminal) |
| `anvil-cli-macos-arm64.zip` | The `anvil` command-line tool for Apple Silicon Macs. Unzip it, then run `./anvil` in Terminal. It is not the app |
| `updater-*`, `*.sig`, `latest.json` | Used by the in-app updater; no need to download them |

## New in this release

0.6 runs llama.cpp through one router: every tool talks to one URL, and Anvil loads and unloads models on demand.

- **One llama.cpp router**: profile starts and quick launches load into a single `llama-server` in router mode (`http://127.0.0.1:9931/v1`, or the next free port). Tools pick a profile by its name as the model, the router starts a model when a request names it, and idle models unload to make room. Stop unloads a profile and leaves the router running.
- **Router panel**: the Engines page shows the router's URL with a copy button, Start and Stop, and every model it knows (your profiles, quick launches and llama.cpp's own download cache) with Load and Unload. Running rows say whether they are the router or a model inside it, with that model's own context.
- **Contexts that leave room**: a profile with Auto context gets a fixed context in the router (32K when it fits in GPU memory), so a second model can load beside the first instead of failing for lack of memory. The saved profile keeps Auto.
- **When a profile gets its own server**: turn on Own server on the Profiles page, or turn the router off in Settings. Benchmarks always start their own server, so other loaded models never change the numbers. A profile the router cannot hold (process environment variables, a flag your build does not list) gets its own server, and the start says why.
- **Previews and read-back follow the router**: launch previews show the router's steps (its command, then the load request), and "What the engine applied" reads the model's own settings through the router without loading it.
- **Includes 0.5.2**: benchmarks that no longer lose requests, the CUDA 12 llama.cpp build for older NVIDIA cards, and the command-line fixes.

The router needs a llama.cpp build with router mode (its `--help` lists `--models-preset`); with an older build every profile runs on its own server as before. The router was checked in the app on a Mac (Apple Silicon, Homebrew llama.cpp); it has not been tried on Windows yet, so please report anything odd there. Details: docs/LLAMACPP-ROUTER.md.

0.5.2 and 0.5.1 notes: [0.5.2](https://github.com/LucianoAdonis/anvil/releases/tag/v0.5.2), [0.5.1](https://github.com/LucianoAdonis/anvil/releases/tag/v0.5.1). Copies of 0.4.x cannot update by themselves (the update key changed), so install once from the download links.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build needs right-click > Open the first time (or `xattr -dr com.apple.quarantine /Applications/Anvil.app`). Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

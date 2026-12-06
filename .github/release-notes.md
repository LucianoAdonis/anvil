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

- **MLX-LM on Apple Silicon Macs**: install it per user (uv, pipx, Homebrew or pip, the command shown first), update it, download MLX models into the shared models folder, Start and Stop it, chat with it and benchmark it like the other engines (docs/MLX.md).
- **Speed simulator**: now covers 14 models (Inkling 2 Mini among the seven new ones), and the same estimator powers a web version on the landing page.
- **Specialized picks for December 2026**: Kandinsky ImageSR 2.0 and Video SR 2.0, PixelMatte, BEN3, Ming-Image 0.2 Design and OmniEVIE-4B; Hy-MT3 replaces HY-MT1.5 for translation.
- **Logos**: official logos for OpenCode, Continue, Aider, Roo Code, Zed, curl and Python on Integrations, and every Tools catalog card now has a logo, glyph or monogram.
- **Benchmarks queue**: line up runs across engines and models, reorder them, run them one after another or at a set time; engines are checked again before each run, and a run whose engine or model is gone is skipped with the reason. "Before you run" scans once, folds to one line when nothing needs attention, and sharing tells you how to turn it on, with "Share N selected" for several results at once.
- **Upgrade advisor and 3D PC view** on the Hardware page: rules over your GPU, memory modules (speed against the XMP/EXPO rating, channels, free slots), power plan and driver, each with its evidence and confidence, checked against your largest model; plus a 3D model of the PC built from the detected parts (docs/HARDWARE.md).
- **Mac fixes**: model files linked into LM Studio's folder show their real size, LM Studio shows its own install folder, and the APFS data volume no longer appears as a second disk.
- **Theme and layout polish**: choosing "System" now stays System and follows the OS live, the sidebar and Settings share one theme choice, menus open upwards near the bottom of the window, and the sidebar, tiles and section headings fit short and narrow windows.
- **Downloads**: installers have plain names and direct links (anvil.neorgon.com/download/), and the macOS command-line tool ships as a signed, notarized zip.
- **Updates**: from 0.5.0 on, installed copies update themselves from the sidebar. Copies of 0.4.x cannot update to it automatically (the update key changed), so install 0.5.0 once from the download links; later releases arrive by themselves.

## Fixed before launch

- **llama.cpp on Windows with an NVIDIA GPU** installs the Windows CUDA build again (it picked the Ubuntu one and failed), and a failed install no longer leaves its download behind.
- **Chat** no longer hangs when an engine answers or errors at once, Stop works right away, and text in angle brackets such as `Vec<T>` shows instead of vanishing. A chat title in Chinese, Japanese or emoji no longer hides every saved chat.
- **Split models** (`-00001-of-00003.gguf`) are sized and fit-checked from all their parts, linked into LM Studio with every part, and count as downloaded only when every part is there.
- **Downloads** from Discover and Your build go through the download queue (free-space check, pause, resume), and a quant too big for this PC asks first.
- **Benchmarks**: repeat runs no longer read prefill from the engine's prompt cache, a run that looks cached is flagged, only one benchmark runs at a time and the page follows it again when you come back, and each result records the quant, loaded context, KV type and slots the engine reported.
- **Tools in chat** work with thinking off on LM Studio.
- **Profiles**: Start runs the form as typed, renaming no longer copies, saving over another profile asks first, Ollama gets the profile's context, slots, flash attention and KV type, and fields LM Studio or Ollama cannot take are listed.
- **Hardware**: AMD and Intel GPUs are detected (Vulkan llama.cpp, GPU fit numbers), and Intel Macs are no longer treated as Apple Silicon.
- **Engine updates** compare llama.cpp with its newest build, so old builds offer the update again.
- A malformed GGUF file can no longer crash the app.

## Before you install

Installed copies of Anvil update themselves: when a new release is out, an "Update ready" button appears in the sidebar (Settings > About also has "Check for updates"). It never installs while a download, install or benchmark is running.

Code signing policy: https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md. A signed Windows installer shows "SignPath Foundation" as the publisher (right-click > Properties > Digital Signatures). If this release was built without code signing (the release log says so), Windows SmartScreen warns: choose "More info", then "Run anyway". On macOS, an unnotarized build needs right-click > Open the first time (or `xattr -dr com.apple.quarantine /Applications/Anvil.app`). Signing setup: docs/SIGNING.md and docs/MACOS.md.

Logs and crash notes are in `~/Anvil/logs`; please attach them to bug reports.

The full plan: ROADMAP.md.

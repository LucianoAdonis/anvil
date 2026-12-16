# Roadmap

Status on 2026-12-15: v0.6.1 runs on Windows and macOS (installers, desktop app, CLI, auto-update); the desktop app compiles on Linux in CI but is not released there. Milestones marked shipped may still have open items; their GitHub milestones and each release's notes say what landed. Each milestone below has a GitHub milestone with the same name; issues carry area labels (`engine`, `models`, `benchmarks`, `profiles`, `ui`, `cli`, `hardware`, `packaging`) and `local-model` when the task suits the local-model loop in [AGENTS.md](AGENTS.md).

The design behind most of this is the full plan in [local-llm-benchmarks/docs/PLAN.md](https://github.com/LucianoAdonis/local-llm-benchmarks/blob/main/docs/PLAN.md).

## v0.2: Community results and better defaults (shipped)

- Opt-in result sharing to a public Convex endpoint: signed submissions, server-side validation, rate limits, moderation (see [docs/COMMUNITY.md](docs/COMMUNITY.md)).
- Community page: shared results, filter by model, sorted by decode speed, thinking state always shown.
- Settings: default suite, default thinking state, sharing opt-in, community server URL.
- Starter profiles: one click from a loaded model on the Engines page.
- Decode-speed chart on the Benchmarks page.
- CLI: `anvil share <id>` and default suite from settings.

## v0.3: macOS and releases (shipped)

- Build, sign and notarize the macOS app (Developer ID); the CI already compiles it.
- Unified-memory fit estimate on Apple Silicon (GPU can wire about 75% of RAM by default, not all of it).
- Engine paths on macOS checked on a real Mac: LM Studio, Ollama, llama.cpp (Metal build), Strata. Checked 2026-12-05 on a MacBook Air M4 (#7).
- `release.yml` with tauri-action: Windows NSIS/MSI signing through SignPath Foundation, wired and waiting for the application ([docs/SIGNING.md](docs/SIGNING.md); Azure Artifact Signing kept as an alternative, [docs/WINDOWS-SIGNING.md](docs/WINDOWS-SIGNING.md)), macOS DMG, draft GitHub Release, updater feed.
- Auto-update (Tauri updater plugin, signed `latest.json`).

## v0.4: Engines, managed end to end (shipped)

- Start, stop and restart from profiles for every engine, with logs in the app.
- LM Studio headless (`lms daemon`), llama.cpp side-by-side versions and rollback, Ollama Modelfile import.
- Strata: version pinning and side-by-side installs (some models only run on older releases).
- Engine capability table filled by measurement: schema enforcement, parallel gain, thinking switch honoured.
- Detect engines on other machines by URL, with API keys kept in the OS keychain.

## v0.5: Model library (shipped)

- One shared library with hard links into each engine; adopt existing engine folders without copying.
- Download queue with resume, parallel chunks for large files, and disk-space checks.
- Split GGUF downloads and mmproj files handled as one model.
- Hybrid-attention aware fit estimate (Qwen3.6-style models need far less KV than the current estimate says).
- Model cards: license, context, quant comparison, "will it fit" for every quant in a repo.

## v0.6: One llama.cpp router, then benchmarks that answer real questions

- Router-first llama.cpp (shipped in 0.6.0, [docs/LLAMACPP-ROUTER.md](docs/LLAMACPP-ROUTER.md)): one llama-server in router mode built from the llama.cpp profiles, one URL for every tool, models loaded and unloaded on demand from Anvil. Profiles can keep a server of their own; benchmarks always do.
- Still open: task benchmarks: the user's own prompts, timed end to end with an accuracy check against reviewed answers.
- Shipped: thinking on/off pair runs as one click; parallel-slot sweeps (1, 2, 4, 8).
- Still open: a noise-aware A/B view: before/after a settings or hardware change, with confidence ranges.
- Shipped: import results from `llmbench` (local-llm-benchmarks) and export to its format.
- Shipped: live GPU sampling during runs (VRAM, utilization, temperature, shared-memory spill).

## v0.7: Hardware view and upgrade advice

- Procedural 3D view of the PC (react-three-fiber) from detected parts. First version in 0.5.0 (docs/HARDWARE.md).
- Rule-based upgrade advisor with evidence for each suggestion (VRAM pressure, RAM speed, slot placement, power plan). First version in 0.5.0; slot placement for drives lives in the Storage section.
- Motherboard, M.2 slot and PCIe link detection on Windows; `system_profiler` on macOS.

## Later

- Community leaderboards per GPU and model on a small website reading the same Convex data.
- Linux packages (AppImage, deb) once someone tests them; the app already compiles on Linux in CI.
- Translations of the app (the website is in Spanish already); strings are kept in components today, so they need extracting.
- Accessibility pass (keyboard shortcuts and the command palette shipped).
- Chat: audio generation (text to speech, and speech in) with local models.
- Chat: a small desktop widget for quick questions to the running engine, outside the main window.

## Not planned

Fine-tuning, cloud model providers, and bundling engines or models (Anvil always downloads from the official source).

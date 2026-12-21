# Engines, end to end on Windows

The 0.5.1 start paths (start guard, Auto sizing, what the engine applied) were checked on a Mac
on 2026-12-06: see [E2E-ENGINES-MAC.md](E2E-ENGINES-MAC.md).

Date: 2026-11-30. Machine: Windows 11 Pro (26300), Ryzen 9 9950X3D, 128 GB RAM, RTX 5090.
Every engine below was installed through Anvil's own install path, started with the arguments
Anvil builds for a quick-launch profile, found by Anvil's detection, benchmarked with
`anvil bench --suite quick --thinking off`, sent a streamed chat through `anvil_core::chat`,
and stopped the way the app stops engines (process tree), then probed again.

The steps were driven by `crates/anvil-core/examples/engine_e2e.rs`, which makes the same
anvil-core calls the app makes (`plan`, `install`, `find`, `version`, `launch`, `probe`,
`dump`, `chat`, `stop`, `release`). Run it again with
`cargo run -p anvil-core --example engine_e2e -- <step> ...`.

**How to read the numbers.** Another job held the GPU during this run, so every engine ran
on the CPU with 0 GPU layers and the 4B model `Qwen3.5-4B-Q4_K_M.gguf`. The tok/s figures
show that the bench path works; they are not an engine comparison. Two exceptions are noted
in the matrix: Ollama's first run went to the GPU through Vulkan, and llama-swap's upstream
llama-server (a CUDA build) did its prompt processing on the GPU even at `-ngl 0`.

## Matrix

| Engine | Version tested | Install | Detect | Launch | Bench (quick) | Chat (stream) | Stop | Version check |
|---|---|---|---|---|---|---|---|---|
| KoboldCpp | 1.125.1 (`koboldcpp.exe`, CUDA build) | pass: release file, 659 MB, SHA-256 now checked | pass: cold none; loaded, 1.125.1, context 8192 (after fix) | pass | pass after fix: chat 16.6 tok/s, prefill 146 tok/s, thinking off, valid. Before the fix: thinking forced on 9 of 9 | pass | pass; the 1.1 GB `_MEI` temp copy is now removed (fix) | pass after fix (`1.125.1`) |
| llamafile | 0.10.6 (server reports `b1789468725-0177dcc73`) | pass: release file, 368 MB | pass: cold none; loading and loaded identified as llamafile, context 8192 | pass (`--server ... -ngl 0`) | pass: chat 15.0 tok/s, prefill 153 tok/s, valid | pass | pass | pass after fix (`0.10.6`) |
| llama-swap | v278 | pass: release zip, SHA-256 from its checksums file and GitHub's digest | pass: cold none; idle (model listed, not loaded); loaded (context 8192) | pass (`-config <yaml> -listen 127.0.0.1:8080`) | pass: chat 10.2 tok/s, prefill 647 tok/s (GPU-assisted prefill, see above), noisy | pass | pass: its llama-server child goes with it | pass after fix (`v278`) |
| Ollama | 0.40.19 | pass: `winget install --id Ollama.Ollama -e` (per user, 5 min) | pass: running with no models; with an imported model | fail before fix: the installer starts Ollama's tray app on 11434, so `ollama serve` exits with "Only one usage of each socket address". Pass after fix on port 11500 (`OLLAMA_HOST`) | pass: CPU run on 11500, chat 11.9 tok/s, noisy (first run used the GPU through Vulkan: 129 tok/s) | pass | pass | pass after fix (`client version is 0.40.19` when no server runs) |
| LocalAI | v5.1.1 | pass: official `install.ps1` (per user; the script checks its own download, Anvil cannot check the script, so Anvil now shows the command and the user runs it; adds itself to the user PATH) | pass: empty and with a model; it also answers Ollama's `/api/version` (`0.9.0`) and stays LocalAI | n/a: Anvil does not launch it (`local-ai run --address 127.0.0.1:8080` by hand) | pass, after an upstream workaround: chat 6.5 tok/s, prefill 320 tok/s, valid | pass | pass | pass after fix (`v5.1.1`) |
| Jan | 0.8.8 | pass: `winget ... Jan.Jan --scope user`; detection failed before fix (looked only for a Unix CLI) | cold: pass (nothing on 1337). Server: not tested, it starts only from Jan's Settings | n/a: Anvil does not launch it | not tested | not tested | n/a | n/a (no CLI on Windows) |
| GPT4All | 3.10.0 (not installed) | fail before fix: winget stopped at the publisher's agreement prompt (0x8a150042, Anvil runs it without a console). Fixed in the plan; not re-run, accepting the agreement is the owner's call | n/a | n/a | n/a | n/a | n/a | n/a |
| Lemonade | not tested | skipped: AMD-focused, installs a system service | | | | | | |
| vLLM, SGLang | not tested | skipped: Linux or WSL2 only; Anvil shows a manual command | | | | | | |
| MLX-LM | not tested | skipped: macOS only | | | | | | |
| TabbyAPI, text-generation-webui, Msty | not tested | not installable by Anvil on Windows (git checkout, portable build, website) | | | | | | |
| Basalt | 0.9.0 (2026-12-19, RTX 5090 on this PC, driver 621.01; Qwen4-35B-A3B NVFP4 pack, kv int8, 32K) | not installable by Anvil yet. By hand: release zip, `uv sync`, then `basalt doctor` failed on cublasLt64_13.dll (no CUDA 13 toolkit); `uv pip install nvidia-cublas` in a separate venv and its `nvidia\cu13\bin\x86_64` on PATH fixed it | pass: kind basalt, version 0.9.0, context 32768, not mistaken for KoboldCpp or llama.cpp; while loading `/health` is a 503 naming the service | not in Anvil (started by hand; loaded in 28.8 s, 19.1 GiB on the GPU and 5.4 GiB of experts in RAM) | pass: 0 errors, chat decode median 367 tok/s, prefill-4k 19,026 tok/s, thinking off respected, noisy (short answers). engine_state now reads quant and KV type (fix) | pass (one plain and one streamed completion) | n/a | n/a |
| Magnitude | 0.3.48 (2026-12-21, **Linux, 4-core CPU, no GPU**; Qwen3.5 0.8B Q4_K_M GGUF, 256K context) | not installed by Anvil. By hand: release archives, SHA-256 checked against its manifest, laid out as in its Docker image | pass: kind magnitude, 0.3.48, the model listed as not loaded; the bare port works as an address too | not in Anvil (`magnitude serve`) | pass after fix: 10 of 10 requests, 0 errors, chat decode 28 to 36 tok/s, thinking off respected. Before the fix every request got a 400: Anvil turns thinking off with two fields and Magnitude takes only one | pass by curl: plain, streamed, JSON schema and Anthropic Messages | n/a | n/a |
| llama.cpp, LM Studio, Strata | already installed before this run | not reinstalled; their servers belonged to another job and were left alone | | | | | | |

Uninstall notes are in the last section.

## Bugs found and fixed

1. **GitHub's API limit stopped every release install.** The first install attempt failed with
   `403 Forbidden`: the unauthenticated limit (60 requests an hour per address) was used up by
   other tools on the same network. Anvil now sends `GITHUB_TOKEN` or `GH_TOKEN` when set,
   says plainly that the limit is used up and when it resets, and falls back to github.com's
   release pages (`releases/latest` redirect and `expanded_assets/<tag>`). Tests:
   `release_page_fallback_lists_files_and_digests`, `rate_limit_refusals_say_so`.
2. **KoboldCpp and llamafile downloads had no integrity check** beyond their size. GitHub
   records a SHA-256 digest for every release file; Anvil now reads it (API `digest`, or the
   release page) and checks it. The installed files matched. Test:
   `release_files_carry_githubs_digest` (real KoboldCpp release JSON).
3. **"Thinking off" did nothing on KoboldCpp.** Without `--jinja` it formats chats with its
   own ChatML guess and ignores `chat_template_kwargs`; the quick suite came back "thinking
   forced by engine". Anvil now starts it with `--jinja` and `--jinjathink false|true` from the
   profile. Verified live: thinking observed off, verdict valid. Test:
   `koboldcpp_thinking_goes_through_its_jinja_switch`.
4. **Stopping KoboldCpp left 1.1 GB behind each time.** Its one-file build unpacks into
   `%TEMP%\_MEI<pid><n>` and only cleans up on a clean exit; Anvil kills the process tree.
   Anvil now removes that process's folder after a stop (and on exit). Verified live. Test:
   `koboldcpp_temp_folders_of_one_process_only`.
5. **KoboldCpp's context was not reported.** Its `/props` carries `n_ctx`; detection now uses
   it (8192 in the capture).
6. **Ollama ignored the profile's port.** `ollama serve` has no port flag, so Anvil always
   used 11434, which the Ollama tray app holds right after a winget install. Anvil now passes
   `OLLAMA_HOST=127.0.0.1:<port>` (a profile's own `OLLAMA_HOST` wins) and the command preview
   shows it. Verified live on port 11500. Test: `ollama_takes_its_port_from_ollama_host`.
7. **Version checks returned nothing for KoboldCpp, llamafile, llama-swap and LocalAI**, and
   nothing for Ollama when its server was not running (`Warning: client version is
   0.40.19`). The parsers now read the real outputs (tests:
   `parses_the_release_file_engines_as_captured`, `parses_version_outputs`).
   `versions::UPDATE_KINDS` lists the engines to check; `commands::engine_updates` still
   checks its own four (see follow-ups).
8. **Jan was installed but shown as missing.** Its Windows installer puts
   `%LOCALAPPDATA%\Programs\Jan\Jan-Desktop.exe` and no CLI. Test:
   `jan_is_found_where_its_windows_installer_puts_it`.
9. **winget installs could stop at a prompt nobody sees.** Every winget command now ends with
   `--accept-source-agreements --accept-package-agreements --disable-interactivity`, shown in
   the plan before Install is clicked. Test: `winget_commands_never_wait_for_a_prompt`.
10. **`anvil bench --url` named the engine "OpenAI-compatible server"** for a server on a port
    the settings do not probe (Ollama on 11500), and compared URLs as text (`localhost` versus
    `127.0.0.1`, a trailing `/`). It now matches with `same_endpoint` and probes the URL itself.
    Verified live: "Engine: Ollama 0.40.19" on 11500, "KoboldCpp 1.125.1" for
    `http://localhost:5001/`.
11. **LocalAI's advice bound it to every interface.** Plain `local-ai run` listens on `:8080`;
    the catalog and the install plan now say `local-ai run --address 127.0.0.1:8080`.

## Fixtures replaced with real captures

The earlier fixtures were written from each project's source. They are now the real answers,
sanitized (model folders shortened, user name removed, chat templates cut to 60 characters):

- Whole probes (every path in `PROBE_PATHS` plus `/v1/models`): `real_koboldcpp.json`,
  `real_llamafile.json`, `real_llamaswap_idle.json`, `real_llamaswap_loaded.json`,
  `real_ollama_empty.json`, `real_localai.json`, `real_localai_empty.json`, checked by
  `identify::tests::real_servers_captured_on_windows`.
- Single bodies: `koboldcpp_props.json`, `koboldcpp_v1_models.json`,
  `koboldcpp_api_extra_version.json`, `llamafile_props.json`, `llamaswap_api_version.json`
  (the version is `v278`, not `278`), `llamaswap_running.json`, `llamaswap_v1_models.json`,
  `localai_well_known.json`, `localai_v1_models.json`.
- GitHub: `github_release_koboldcpp.json` (API, trimmed) and
  `github_expanded_assets_llamaswap.html` (release page, trimmed).

The llamafile guess held: 0.10.6 numbers its builds by Unix time (`b1789468725`), so the
ten-digit rule tells it from llama-server.

## Upstream notes (not Anvil bugs)

- **LocalAI on Windows:** the gallery's `llama-cpp` and `windows-llama-cpp` backends
  installed an image with only Linux and macOS files ("has no Windows launcher (run.ps1)").
  `local-ai backends install localai@windows-llama-cpp-development` worked. A model's
  `parameters.model` must be relative to LocalAI's models folder; an absolute path is joined
  onto it.
- **Ollama:** the winget install starts the tray app at once and adds `Ollama.lnk` to the
  Startup folder. `CUDA_VISIBLE_DEVICES=-1` alone does not keep it off the GPU (it falls back
  to Vulkan); `OLLAMA_VULKAN=0` as well does.
- **Jan 0.8.8:** the Local API Server starts only from Settings; there is no CLI on Windows.
- **KoboldCpp:** `/api/version` answers `0.7.0` (its Ollama emulation); detection already
  checks KoboldCpp first.

## Follow-ups

- `src-tauri/src/commands.rs`, `engine_updates`: replace its four-engine list with
  `versions::UPDATE_KINDS` so the Engines page shows versions for KoboldCpp, llamafile,
  llama-swap and LocalAI. (Left out here: that file takes append-only edits in this round.)
- `commands::install_llamacpp` could check GitHub's digest for the llama.cpp zips too.
- `probe::parse_openai_models` marks every LocalAI model as loaded; LocalAI lists configured
  models, not loaded ones.
- GPT4All: re-run the install once the owner agrees to the publisher's agreement prompt.

## Installed during this run, and how to remove it

| Program | Where | Remove |
|---|---|---|
| KoboldCpp 1.125.1 | `%USERPROFILE%\Anvil\engines\koboldcpp` | `Remove-Item -Recurse -Force "$env:USERPROFILE\Anvil\engines\koboldcpp"` |
| llamafile 0.10.6 | `%USERPROFILE%\Anvil\engines\llamafile` | `Remove-Item -Recurse -Force "$env:USERPROFILE\Anvil\engines\llamafile"` |
| llama-swap v278 | `%USERPROFILE%\Anvil\engines\llama-swap` | `Remove-Item -Recurse -Force "$env:USERPROFILE\Anvil\engines\llama-swap"` |
| Ollama 0.40.19 | `%LOCALAPPDATA%\Programs\Ollama`, data in `%USERPROFILE%\.ollama`, Startup shortcut | `winget uninstall --id Ollama.Ollama -e`, then `Remove-Item -Recurse -Force "$env:USERPROFILE\.ollama"` |
| LocalAI v5.1.1 | `%LOCALAPPDATA%\LocalAI\bin` (on the user PATH), data and backend in `%LOCALAPPDATA%\LocalAI` | `$env:LOCALAI_UNINSTALL=1; irm https://localai.io/install.ps1 \| iex`, then `Remove-Item -Recurse -Force "$env:LOCALAPPDATA\LocalAI"` |
| Jan 0.8.8 | `%LOCALAPPDATA%\Programs\Jan`, data in `%APPDATA%\Jan` and `%APPDATA%\jan.ai.app` | `winget uninstall --id Jan.Jan -e`, then `Remove-Item -Recurse -Force "$env:APPDATA\Jan", "$env:APPDATA\jan.ai.app"` |

# MLX-LM in Anvil

Status: written 2026-12-01 against mlx-lm 0.32.2 (PyPI, 2026-10-16) and its `mlx_lm/server.py`. Built and tested on Windows with fixtures only; **nothing here has run on a Mac yet**. The test plan at the end is for that first session.

MLX-LM ([ml-explore/mlx-lm](https://github.com/ml-explore/mlx-lm), MIT) is Apple's engine for MLX models on Apple Silicon. Anvil installs it per user, starts `mlx_lm.server`, downloads MLX models into the shared models folder, chats with it and benchmarks it like the other engines.

![MLX builds on Discover, Mac preview](screenshots/discover-mlx-mac-light.png)

## Install

MLX-LM runs on Apple Silicon Macs (M1 or later) only. On an Intel Mac, Windows or Linux the Engines card says why and shows no Install button. (PyPI also ships Linux CUDA wheels now; Anvil does not use them.)

mlx-lm needs Python 3.11 or later. The Python in `/usr/bin/python3` (Command Line Tools) is 3.9, so Anvil never uses it, and never runs it (on a Mac without the tools that opens an install dialog). Before it offers a command, Anvil checks the Mac and lists what it found on the card (Python, uv, pipx, Homebrew). It picks the first that works, all per user and without `sudo`:

| Found | Command Install runs | `mlx_lm.server` lands in |
|---|---|---|
| uv | `uv tool install --python 3.12 mlx-lm` (uv fetches Python 3.12 when missing) | `~/.local/bin` |
| pipx and a Python 3.11+ | `pipx install --python <python> mlx-lm` | `~/.local/bin` |
| Homebrew | `brew install mlx-lm` (the formula brings its own Python) | `/opt/homebrew/bin` |
| a Python 3.11+ (python.org) | `<python> -m pip install --user mlx-lm` | `~/Library/Python/3.x/bin` |
| none | no command; the card shows `curl -LsSf https://astral.sh/uv/install.sh \| sh` to run in Terminal, then Refresh and Install | |

The command is shown on the card before you press Install, and the console shows the checks, the command and its output. Anvil adds `~/.local/bin` and `~/Library/Python/3.11` to `3.14/bin` to its PATH at startup, because an app opened from Finder gets only `/usr/bin:/bin:/usr/sbin:/sbin`.

**Version and updates.** `mlx_lm.server` has no `--version`. Anvil reads the first line of the script (`#!/Users/you/.local/share/uv/tools/mlx-lm/bin/python`), runs that Python with `import mlx_lm; print(mlx_lm.__version__)`, and compares with the latest version on PyPI (`https://pypi.org/pypi/mlx-lm/json`). The same path tells where it came from, so Update runs `uv tool upgrade mlx-lm`, `pipx upgrade mlx-lm`, `brew upgrade mlx-lm` or `pip install --user --upgrade mlx-lm`.

Code: `crates/anvil-core/src/engines/mlx.rs` (plans, origin, versions), `src-tauri/src/mlx_run.rs` (runs them).

## Launch

Anvil starts the server on **port 8090**. Its own default is 8080, which llamafile, llama-swap, Strata and LocalAI also use (and llama-server did until October 2026), so two engines would collide. 8090 is probed by default (saved port lists from earlier versions are upgraded), and a server you start by hand on 8080 is still found.

```bash
mlx_lm.server --model ~/Anvil/models/mlx/mlx-community/Qwen3-1.7B-4bit --host 127.0.0.1 --port 8090 \
  --max-tokens 8192 --chat-template-args '{"enable_thinking":false}'
```

How profile fields map (`crates/anvil-core/src/engines/launch.rs`):

| Profile | Flag | Note |
|---|---|---|
| model | `--model` | an MLX folder (absolute path) or a Hugging Face id |
| port | `--port` | 8090 unless set |
| context | `--max-tokens <context>` | MLX-LM has no context flag. Its `--max-tokens` (default 512) caps an answer when a request sends no `max_tokens`; 512 cut chat answers short |
| temperature | `--temp` | the server default is 0.0 |
| thinking off / on | `--chat-template-args '{"enable_thinking":false}'` (or `true`) | since mlx-lm 0.24.1; requests also send `chat_template_kwargs` |
| parallel | `--decode-concurrency` | |
| kv_cache q8_0 / q5 / q4 | `--kv-bits 8 / 5 / 4` | quantizing the cache turns batching off |
| gpu_layers, flash_attention | none | listed as "not applied" in the console |
| `[extra]` `trust-remote-code = true` | `--trust-remote-code` | off by default; Anvil never downloads `.py` files from a repo |

Before it starts the server, Anvil creates the Hugging Face cache folder (`~/.cache/huggingface/hub`, or what `HF_HUB_CACHE` / `HF_HOME` say) when it is missing: 0.32.2 answers `/v1/models` with an empty body without it.

Console lines go to the Engines console and to `~/Anvil/logs/<profile>.log` (a quick launch is `~/Anvil/logs/mlxlm-quick.log`; the exact name is in the console header). Stop kills the process.

## Detection

`mlx_lm.server` names itself nowhere, so Anvil reads its shape (`crates/anvil-core/src/engines/identify.rs`): `/health` is `{"status":"ok"}`, there is no `/props` (llama-server has one), and `/v1/models` entries have no `owned_by`. It is Python's `http.server`, so its `Server` header is `BaseHTTP/0.6 Python/3.x` and an unknown path gets the plain text `Not Found` (llama-server answers JSON). With either fingerprint the Running table says "MLX-LM (mlx_lm.server)"; with only the shape it says "probably". An empty or missing model list (0.32.2 without a cache folder) still identifies it when a fingerprint is there.

`/v1/models` lists the MLX repos in the Hugging Face cache plus the started folder as an absolute path. Anvil marks the folder as loaded and the cached repos as on disk (the server loads one when a request names it, dropping the previous one). Presence matches its Python process by the install's path (`uv/tools/mlx-lm`, `pipx/venvs/mlx-lm`, `Cellar/mlx-lm`).

The fixture `crates/anvil-core/tests/fixtures/engines/mlxlm_probe_from_source.json` is built from the server's source, not captured. Replace it with a real capture (`cargo run -p anvil-core --example engine_e2e -- dump http://127.0.0.1:8090`) after the first Mac run.

## Models

MLX models are whole Hugging Face repos: `config.json`, the tokenizer files and one or more `*.safetensors` shards. Anvil downloads the whole repo (every file except dotfiles, GGUF and Python files) into

```
~/Anvil/models/mlx/<owner>/<name>/
```

through the download queue (resume, pause and progress on Models > Downloads, SHA-256 checked for the weights), and starts the server with that folder. The GGUF scan never looks inside `mlx/`.

Where to get them:

- **Discover > MLX (Mac)**: the tab shows on a Mac. It lists mlx-community builds of the hub models (`mlx` in `data/models.json`, every repo and size checked against the Hugging Face API on 2026-12-01) plus `mlx-community/Qwen3-1.7B-4bit` (1 GB) as a first test. Each row shows the download size, bits per weight and fit; Download shows the file count, size, quantization and destination first.
- **Engines > MLX-LM > Models**: type any MLX repo id; Review pull shows what will be downloaded.
- **Models > Library**: downloaded MLX folders appear under "MLX models" with Run.

**Fit.** The size is the whole repo, checked against the GPU's share of unified memory with the same rule as GGUF files (weights plus 20% must fit). **Bits per weight** come from the repo's `config.json` `quantization` block: affine quantization stores an fp16 scale and bias per group, so 4-bit with group size 64 is 4.5 bits per weight and 8-bit is 8.5; MXFP4 (gpt-oss) stores one 8-bit scale per 32 weights, 4.25. Repos with per-layer overrides are labelled "mixed". Code: `crates/anvil-core/src/library/mlx.rs`.

**Load and Run.** Start in the Models drawer (or Run on Models, Start on Discover) launches `mlx_lm.server` with the folder; one MLX server at a time, so one Anvil started with another model is stopped first. Stop ends it.

## Thinking

mlx-lm passes `chat_template_kwargs` from the request body to the tokenizer's `apply_chat_template`, merged over `--chat-template-args`. Anvil sends `{"enable_thinking": false}` for thinking off (and sets it at launch), so Qwen3-style templates skip the think block. Models whose template has no such switch ignore it. Reasoning text comes back in `delta.reasoning` / `message.reasoning`, which the benchmark's thinking detection reads, so "thinking forced by engine" works as for other engines (`crates/anvil-core/src/bench/thinking.rs`, fixtures in `tests/fixtures/mlx/*.sse`). Streamed usage needs `stream_options: {"include_usage": true}`, which Anvil always sends.

Benchmarks record the engine as `mlxlm` and the model as the folder name (`Qwen3.5-9B-4bit`, never the path), and the Speed simulator puts those results in the MLX column of the "Your run" row.

## Known limits

- Nothing has run on a Mac yet. The flags, endpoints and shapes come from mlx-lm 0.32.2's source.
- Many mlx-community repos of newer models (Qwen3.5, Qwen3.6, Qwen3.8, Gemma 4, Devstral 2) were converted with mlx-vlm. mlx-lm 0.32.2 has model code for their types (`qwen3_5`, `qwen3_5_moe`, `gemma4`, `mistral3`), so they should load as text models, but that is unverified. `Qwen3-1.7B-4bit` and `gpt-oss-20b-MXFP4-Q8` are plain mlx-lm conversions.
- No context limit: MLX-LM uses the model's own. A long chat or a deep benchmark can use much more memory than the weights.
- The server keeps one model in memory; a request naming another cached repo swaps it.
- `mlx_lm.server` warns it is "not recommended for production"; Anvil binds it to 127.0.0.1 only.
- `--chat-template-args` needs mlx-lm 0.24.1 or later (May 2025); an older install fails to start with "unrecognized arguments". Update it from Engines.
- MLX-LM has no `/v1/messages`, so Claude Code cannot use it directly (Integrations says so).

## Mac test plan for tonight

On the Mac, from a fresh clone or the existing one:

1. Build and open the app:
   ```bash
   cd ~/Dev/anvil && git fetch && git checkout ws/mlx   # or main once merged
   pnpm install && pnpm tauri build
   open src-tauri/target/release/bundle/macos/Anvil.app
   ```
   Or install the release DMG once a version with MLX is tagged. Open the app from Finder, not from a terminal, so the PATH handling is tested too.
2. **Engines > MLX-LM card.** Check that the checklist names your Python, uv, pipx and Homebrew correctly and that the command is the one you expect. Press Install and watch the console until "MLX-LM 0.32.x is ready". Press Refresh: the card says Installed, and Engine versions shows MLX-LM with the PyPI version.
3. **Download a small model.** Discover > MLX (Mac) > `mlx-community/Qwen3-1.7B-4bit` > Download > Start download. Watch Models > Downloads until every file is done (about 1 GB).
4. **Launch.** Discover (or Engines > MLX-LM > Models) > Start. The console shows the command (port 8090, `--max-tokens`, `--chat-template-args`). Within a few seconds the card should say Model loaded and the Running table "MLX-LM (mlx_lm.server)" at `http://127.0.0.1:8090`.
5. **Chat.** Chat > pick MLX-LM and the Qwen3-1.7B folder > ask something that needs more than 512 tokens ("write 600 words about..."); the answer should not stop early. With thinking off there should be no reasoning block.
6. **Benchmark.** Benchmarks > MLX-LM, the same model > Quick suite, thinking off. It should finish without "thinking forced by engine". Then open Speed simulator: the This PC row has your number in the MLX column only if the model name maps to a preset (1.7B does not; try `mlx-community/Qwen3.5-9B-4bit` for the 8B row).
7. **Stop** from the card, and check `ps aux | grep mlx_lm` is empty. Quit Anvil with a server running and check it is gone.
8. **Share the result**: Benchmarks > the run > Share, or attach the exported JSON.

If something fails, send:

- `~/Anvil/logs/anvil.log` (app log) and `~/Anvil/logs/mlxlm-quick.log` or the `<profile>.log` named in the console (server output).
- The console text of the Install step (it lists what was checked and the installer's last 25 lines).
- `which mlx_lm.server`, `head -1 "$(which mlx_lm.server)"` and `"$(head -1 "$(which mlx_lm.server)" | cut -c3-)" -c "import mlx_lm; print(mlx_lm.__version__)"`.
- A probe capture for the identification fixture: `cargo run -p anvil-core --example engine_e2e -- dump http://127.0.0.1:8090` (or `curl -si http://127.0.0.1:8090/v1/models; curl -si http://127.0.0.1:8090/health; curl -si http://127.0.0.1:8090/props`).
- `ls -la ~/Anvil/models/mlx/*/*` if a model does not show up in the Models drawer.

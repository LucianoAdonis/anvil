# 0.5.1 start paths, end to end on a Mac

Date: 2026-12-06. Machine: MacBook Air M4, 24 GB of unified memory (macOS lets the GPU use
17.8 GiB of it by default), macOS 27.2.1. Engines already installed: llama.cpp b12359
(Homebrew, Metal), LM Studio (its server on, with a model loaded that the run left alone),
Strata 0.2.21.1 and MLX-LM. Models already on disk: Qwen2.5-1.5B-Instruct Q4_K_M ("A", its own
context is 32K) and Qwen3.5-9B Q4_K_M ("B", 262K). Nothing was downloaded.

The steps were driven by `crates/anvil-core/examples/engine_e2e.rs`, with `ANVIL_HOME` set to
a scratch folder: `guard` and `start` run the app's start guard and start, `applied` builds the
"What the engine applied" panel, and `stop-run` is the app's Stop. Run it again with
`cargo run -p anvil-core --example engine_e2e -- <step> ...` (`help` lists the steps and options).
The run was made twice: once on the 0.5.1 code as merged, and again on the fixes below.

## What passed

| Path | Result |
|---|---|
| Quick launch, port free | Starts on 9931, llama-server's own default |
| A second start of the model that runs | Uses the running server and says nothing was started |
| Another model, port taken | Refused, with a free port to use and, for a run Anvil started, Replace |
| Replace | Stops Anvil's run and starts the new one on the same port |
| Stop | Stops the process group (TERM, then KILL); the port is free again |
| LM Studio quick load | REST v1 (`POST /api/v1/models/load` with the load config echoed), 1.5 s |
| LM Studio profile that sets slots or GPU offload | Loads with `lms load`, which can set them |
| LM Studio afterwards | Server still on, the model loaded before still loaded; only Anvil's instance unloaded |
| `anvil --help`, `anvil bench --help`, `anvil help` | The usage text and exit 0, with nothing detected or run (after fix 3) |

Not covered: Strata and MLX-LM starts (no models for them on disk) and LM Studio with its
server off.

## Found and fixed

1. **Current llama.cpp prints what it applied only at log level 4.** At its default level, b12359
   keeps one line per load (`load_model: initializing, n_slots = 4, n_ctx_slot = 231168,
   kv_unified = 'true'`), so GPU layers, flash attention, the KV cache type, the buffer sizes and
   what `--fit` changed all read as Unknown. Builds whose `--help` lists `4: trace` now start with
   `-lv 4`, and the log parser reads that output, including `--fit`'s "context size reduced from
   262144 to 231168" and "no changes needed". The captures are the fixtures
   `llamacpp_load_log_b12359_lv4.txt` and `llamacpp_load_log_b12359_default.txt`.
2. **A quick launch took nearly all GPU memory.** B's quick launch got 231,168 tokens and
   16.8 of 17.8 GiB. L's decision: a llama.cpp quick launch starts at 32K when the model allows
   more and 32K fits in GPU memory, otherwise llama.cpp sizes it. Saved profiles keep Auto. On
   the re-check, the same quick launch took 6.7 GiB and left about 11 GiB free.
3. **`anvil bench --help` started a benchmark.** `--help`, `-h` and `help` print the help for any
   command now.
4. **LM Studio load rows.** The real echo names the slots LM Studio chose (`parallel: 4`), now a
   row; the KV cache on the GPU shows "Auto" as asked. The capture is the fixture
   `lmstudio_v1_load_response_mac.json`.
5. **The memory row called Anvil's own estimate a difference.** The re-check showed 2.9 GiB
   estimated against 2.0 GiB for A, and 13.5 GiB against 16.8 GiB for B at 231K, both marked
   "Differs" and listed in the summary as if a setting had not been applied. The row now never
   says "Differs"; the note names the gap when it is over 15%, and says when compute buffers
   explain it (the estimate allows a flat 1 GiB; llama.cpp took 0.2 GiB for A and 4.8 GiB for B
   at 231K). The comparison now counts the part of the model llama.cpp keeps in system memory.
6. **Copy.** The summary lowered "Anvil" at the start of a note, LM Studio's Parallel slots row
   had no note, and the Context row did not say that Anvil chose 32K. The stand-in run before
   the first Mac run found three more: "Stopping A quick launch of ..." mid-sentence, a KV cache
   row that said "f16, the default" next to another reported type, and memory in decimal GB.

## The re-check, in numbers

| Launch | Command (model file only) | Context | GPU layers | GPU memory (estimate) | Ready after |
|---|---|---|---|---|---|
| B, quick launch | `llama-server -m Qwen3.5-9B-Q4_K_M.gguf -c 32768 --host 127.0.0.1 --port 9931 -lv 4 --jinja` | 32768, 4 slots sharing one cache | 33 of 33 | 6.7 GiB (7.5) | 3.5 s |
| A, quick launch | `llama-server -m qwen2.5-1.5b-instruct-q4_k_m.gguf --host 127.0.0.1 --port 9931 -lv 4 --jinja` | 32768, its own maximum | 29 of 29 | 2.0 GiB (2.9) | 0.5 s |
| B, saved profile on Auto | `llama-server -m Qwen3.5-9B-Q4_K_M.gguf --host 127.0.0.1 --port 9931 -lv 4 --jinja --reasoning-budget 0` | 231168, cut by `--fit` from 262144 | 33 of 33 | 16.8 GiB (13.5) | 12.8 s |
| LM Studio quick load | `POST /api/v1/models/load {"echo_load_config":true,"model":"qwen3.5-9b"}` | 8192, 4 slots | | | 1.5 s |

Flash attention was on and the KV cache f16 in all three llama.cpp launches. B's quick launch
split its 6.7 GiB into model 4.7 GiB, KV cache and recurrent state 1.2 GiB, and compute 0.8 GiB,
with 0.5 GiB of the model in system memory.

## Follow-ups

- The fit estimate's flat 1 GiB for compute buffers is close at 32K but low at long contexts
  (4.8 GiB for B at 231K), so the Library's "fits" can be optimistic there. Modelling compute
  buffers by context needs measurements on more backends (CUDA, Vulkan) first.
- Strata and MLX-LM starts, and LM Studio with its server off, are still to check on this Mac.

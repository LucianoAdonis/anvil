# The tuner

The Optimizer ([OPTIMIZE.md](OPTIMIZE.md)) picks llama.cpp settings from rules and estimates. The tuner checks them on your PC: it starts llama-server with your model once per candidate, measures each for under a minute, and keeps a change only when it wins clearly. The winner is saved as an ordinary profile.

Run it from the Optimize page (llama.cpp, a model file picked: **Check it with real runs**, **Start tuning**) or from the command line:

```
anvil tune C:\models\Mistral-5-Nano-Q4_K_M-00001-of-00003.gguf --goal coding --save mistral-tuned
```

`--goal` is `chat` (default), `coding`, `subagents`, `extraction` or `longdocs`. `--profile NAME` starts from a profile instead of the Optimizer's pick, `--server PATH` uses another llama-server than the active build, `--minutes N` sets the search budget (20 by default; a model that fits the GPU usually finishes in a few minutes, a split one uses more), `--trials N` caps the trials (16), `--draft FILE` offers a draft model. Ctrl+C stops it. Every tune is saved in `~/Anvil/tuning/`.

## Why this order

On the author's RTX 5090 PC (2026-12-19, [the comparison report](https://claude.ai/artifact/1wWun2Jsf2AG8Vmb6emBuj)), the settings that moved speed most were not the GPU/RAM split:

| Setting | Model | Without | With |
|---|---|---|---|
| MTP drafting, model fits in VRAM | Qwen3.8-27B | 74.0 tok/s | 139.2 |
| MTP drafting, experts in RAM | Mistral 5 Nano 95B | 62.9 | 24.8 |
| `--n-cpu-moe` 19 (Anvil's pick) vs `--fit on` | Mistral 5 Nano 95B | 62.9 | 64.6 |
| `--n-cpu-moe` 19 vs 24 | Mistral 5 Nano 95B | 62.9 | 56.5 |
| `-b 4096 -ub 4096`, experts in RAM (2026-11-30) | Qwen MoE, prompt reading | 239 | 1,306 |

So the tuner tries, in this order, keeping the leader each time:

1. **The Optimizer's pick** (the baseline). If it does not run, the tune ends.
2. **Speculative decoding**: off, MTP (when the file has MTP layers and the build takes `--spec-type`), or the draft model. Skipped for the agent goals, where several requests keep the GPU busy anyway.
3. **Draft length** (`--spec-draft-n-max`), one up and one down from 3, then on in the winning direction.
4. **GPU / RAM split**: `--n-cpu-moe` two layers each way for a split MoE model (or `-ngl` for a dense model that does not fit), on in the winning direction until it stops winning or runs out of memory, then one layer each way.
5. **Batch sizes** (2048/512, 4096/1024, 4096/4096) when part of the model is in RAM or the goal reads long prompts.
6. **KV cache q8_0**, alone and with two more layers on the GPU, when the model is split.
7. **CPU threads** (half and three quarters of the physical cores) when the model is split.
8. **Confirm runs**: the baseline and the winner once more each, when something beat the baseline.

## What a trial measures

Each trial starts llama-server on a free local port, waits until `/health` answers (up to 15 minutes), runs the probe and stops the server:

- 3 short chat requests, up to 256 tokens (6 of up to 512 with drafting on, whose speed swings with how many drafts each reply accepts): decode speed, and the share of drafted tokens accepted (`timings.draft_n_accepted / draft_n`, now also kept per request in every benchmark result).
- 2 prompt-reading requests of 4K tokens (16K for long documents).
- 2 rounds of four requests at once, for the subagent and extraction goals.
- GPU memory peak (nvidia-smi), the server's memory after the probe, and load time.

A trial whose GPU memory peak comes within 0.7 GB of the card's total is shown as **VRAM nearly full** and cannot take the lead: on Windows the driver starts paging GPU memory to system RAM there (Mistral 5 Nano at `--n-cpu-moe` 19 and 20 peaked at 31.95 of 32.6 GB on exia and read prompts 1.4 to 2.7 times slower).

A server that dies is read from its last log lines: an out-of-memory message makes the trial **Does not fit**, anything else **Failed**.

## How a winner is decided

Trials are compared by one score, a weighted geometric mean of the goal's measures (rule of thumb):

| Goal | Decode | Prompt reading | 4 at once |
|---|---|---|---|
| Chat | 0.8 | 0.2 | |
| Coding agent | 0.5 | 0.5 | |
| Long documents | 0.4 | 0.6 | |
| Subagents | 0.15 | 0.15 | 0.7 |
| Extraction | | 0.5 | 0.5 |

A candidate takes the lead only when it beats the leader by more than 3%, or twice the larger noise of the two when that is more (at most 15%). Noise is the decode spread over the square root of the replies, so a setting that swings, like drafting, gets more replies rather than an unbeatable bar. At the end the baseline and the winner run again; the winner is kept only if its mean beats the baseline's mean by the same bar, now using how much each setting moved between its own runs. Otherwise the Optimizer's pick stays and the report says why. A tune stopped before the confirm runs keeps the starting settings.

A quantized KV cache can change answers. When the winner uses one, run a quality check on the saved profile.

## First run on exia (RTX 5090, llama.cpp b13525, 2026-12-20)

- Qwen3.8-27B Q4, chat: MTP drafting found on its own, 80.3 to 150 tok/s decode, about 55% of drafts accepted; 1.63x after the confirm runs (the same setting measured 149.0 and 150.0 tok/s with 6 replies per drafting trial). 3 tokens ahead stayed: 4 gained 1.3%, 2 was slower. 6 trials in 1.5 minutes.
- Mistral 5 Nano 95B, coding: the Optimizer's `--n-cpu-moe 21 -b 4096 -ub 4096` with q8_0 KV stayed. `-ub 4096` read prompts 3.1 times faster than the default batch (1,481 against 476 tok/s); 19 and 20 layers ran at the edge of VRAM (now marked); threads gained under 3%. 9 trials in 6.7 minutes.

## Not in the tuner yet

- Other engines (Basalt, LM Studio, Ollama) and picking the engine: next stage.
- Hot-expert placement: upstream llama.cpp keeps each layer's experts in one tensor, so `--n-cpu-moe` and `-ot` move whole layers, never single hot experts.
- Sharing tuned settings with the community.

Code: `crates/anvil-core/src/tune/` (planner, driver, process host), `anvil tune` in `crates/anvil-cli`, `tune_run` / `tune_list` in `src-tauri/src/commands.rs`, `src/components/optimize/TunePanel.tsx`.

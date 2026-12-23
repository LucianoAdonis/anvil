# Results on the reference PC (exia), 2026-11-30

What the highest-end models that fit this PC actually do, measured with Anvil's own suites. Two
cases: (a) the best model that fits entirely in 32 GB of VRAM, (b) the biggest model within the
PC's limits, with mixture-of-experts weights in system RAM.

**Machine**: AMD Ryzen 9 9950X3D (16 cores), NVIDIA GeForce RTX 5090 32 GB, 128 GB DDR5,
Windows 11 Pro. The GPU was idle before the runs (2.2 GB of VRAM in use by the desktop, no game
running). Engine: llama.cpp b11541 (commit f2918cabb), CUDA 13 build, started by hand with
`llama-server`. Anvil 0.3.0 CLI from this branch (`anvil bench` and the new `anvil run`).
Thinking off in every run, and observed off in every response.

How to read the numbers: decode is the median generation speed per request; prefill is measured
from the client (prompt tokens over time to first token, so it includes HTTP and queueing).
`docs/BENCHMARKS.md` and `docs/MULTI-AGENT.md` explain each figure.

## Which models, and why

The planner on the **Your build** page ranks by the Artificial Analysis Intelligence Index
(v5.0.2). On this PC it picks Nanbeige4.3 33B (20.4) fully on the GPU and Qwen3.8 Flash Next
(28.5) with RAM offload.

- (a) **Qwen3.8 27B UD-Q4_K_XL** (17.6 GB, dense, index 20.1). Nanbeige4.3 33B scores 0.3 higher
  but is not on disk; Qwen3.8 27B is, and is the closest scored model, so nothing was downloaded.
- (b) **Qwen3.8 Flash Next UD-IQ4_XS** (93.7 GB in 3 files, 180B total, 6B active per token,
  index 28.5: the highest-scoring model in the hub that this PC can hold). Already on disk.

## (a) Qwen3.8 27B, fully on the GPU

`llama-server -m Qwen3.8-27B-UD-Q4_K_XL.gguf -ngl 99 -fa on -c 65536 -np 4 --jinja`

- Load: about 8 s to healthy (the file was in the OS cache). VRAM in use 23.4 GB of 32 (72%),
  including about 2.2 GB for the desktop.

| Standard suite | Prompt tok | TTFT s | Prefill tok/s | Decode tok/s | Total tok/s |
|---|---:|---:|---:|---:|---:|
| chat | 64 | 0.25 | 307 | **72.5** | 59.6 |
| long-output | 64 | 0.20 | 377 | 72.5 | 63.7 |
| prefill-4k | 4096 | 1.16 | 3,156 | 72.0 | 44.2 |
| prefill-16k | 16384 | 4.34 | **3,363** | 67.9 | 20.6 |
| parallel-4 | 64 | 0.70 | 106 | 51.2 per request | 107.6 |

Quality check: **32 of 41** (78%) in 15 s; arithmetic 9/13, code 7/10, format 8/10, JSON 8/8.

Multi-agent (8 turns per agent, 4 server slots):

| Agents | Total tok/s | Turn p50 s | Turn p95 s | To finish s | Fairness | Cache reuse |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 50.4 | 0.6 | 4.7 | 11.5 | 1.00 | 83% |
| 2 | 68.9 | 1.1 | 7.5 | 18.3 | 1.13 | 90% |
| 4 | **74.8** | 2.4 | 12.4 | 33.5 | 1.11 | 88% |
| 8 | 59.4 | 8.1 | 29.6 | 92.6 | 1.37 | 69% |

Throughput peaks at four agents (the four slots); eight agents queue, evict each other's caches
and get slower in total. No errors or timeouts.

## (b) Qwen3.8 Flash Next 180B, experts in RAM

The model is about three times the VRAM. Attention, the shared weights and the experts of the last
layers stay on the GPU; the experts of the first N layers stay in RAM (`--n-cpu-moe N`).

### First try: default batch

`llama-server -m Qwen3.8-Flash-Next-UD-IQ4_XS-00001-of-00003.gguf -ngl 99 --n-cpu-moe 38 -fa on -c 65536 -np 4 --jinja`

- Load: about 17 s to healthy. VRAM 22.8 GB.
- Decode **30.1 tok/s** (chat), prefill only **239 tok/s** at 4K and 16K prompts: a 16K prompt
  waited 61 s for its first token.

### Tuned: more experts on the GPU, larger micro-batch

`... --n-cpu-moe 35 -b 4096 -ub 4096` (the rest unchanged)

- Load: about 11 s. VRAM 27.3 to 28.2 GB (86% peak). The server process held about 76 GB of RAM
  (peak working set 82 GB, mostly the memory-mapped expert weights); about 40 GB of RAM stayed free.

| Standard suite | Prompt tok | TTFT s | Prefill tok/s | Decode tok/s | Total tok/s |
|---|---:|---:|---:|---:|---:|
| chat | 64 | 1.36 | 55 | **32.1** | 19.8 |
| long-output | 64 | 1.10 | 67 | 33.9 | 21.9 |
| prefill-4k | 4096 | 3.02 | 1,211 | 34.2 | 17.6 |
| prefill-16k | 16384 | 11.16 | **1,306** | 33.3 | 8.6 |
| parallel-4 | 64 | 2.13 | 35 | 12.0 per request | 31.7 |

The larger micro-batch made prompt reading **5.5 times faster** (239 to 1,306 tok/s; the 16K
prompt went from 61 s to 11 s to first token). Three more expert layers on the GPU added about
2 tok/s of decode. Short prompts still take over a second to first token.

Quality check: **34 of 41** (83%) in 49 s; arithmetic 12/13, code 6/10, format 8/10, JSON 8/8.

Multi-agent:

| Agents | Total tok/s | Turn p50 s | Turn p95 s | To finish s | Fairness | Cache reuse |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 15.3 | 3.0 | 11.9 | 38.6 | 1.00 | 83% |
| 2 | 12.5 | 6.1 | 46.2 | 101.7 | 1.03 | 90% |
| 4 | **17.8** | 9.1 | 41.0 | 129.9 | 1.96 | 90% |
| 8 | 14.4 | 33.0 | 89.0 | 350.9 | 1.26 | 69% |

Parallel requests barely help: the CPU-side experts are the bottleneck, so four agents share about
the throughput of one. Four agents were unfair (the slowest took twice as long as the fastest).
No errors or timeouts.

## (c) DeepSeek V4.1 Flash 1214, added 2026-12-22

A 552B mixture-of-experts model at 1.75 bits per weight (ISTA-DASLab IQ1_M): 121 GB split between
VRAM and RAM, plus a 111 GB Engram lookup table read from the NVMe disk. llama.cpp b13525, Anvil CLI
0.6.2, one run of the standard suite, thinking off and observed off, no errors.

`llama-server -m <IQ1_M shard 1> --ple <Engram file> --fit on -fa on -c 32768 -np 1 -b 4096 -ub 4096 --jinja`

- Load: 50 s. VRAM 31.3 GB, so nothing else fits on the GPU. The server's working set reached
  116 GB, most of it the memory-mapped model file.

| Standard suite | Prompt tok | TTFT s | Prefill tok/s | Decode tok/s | Total tok/s |
|---|---:|---:|---:|---:|---:|
| chat | 64 | 3.10 | 27 | **18.9** | 9.3 |
| long-output | 64 | 2.02 | 43 | 20.0 | 19.2 |
| prefill-4k | 4096 | 5.54 | 745 | 18.7 | 9.6 |
| prefill-16k | 16384 | 16.71 | **985** | 18.7 | 5.4 |
| parallel-4 (1 slot, queued) | 64 | 9.89 | 8 | 21.1 per request | 13.4 |

- Anvil marks the run noisy: the first chat answers were slower (15.4 tok/s) than the later ones (19.7).
- Electricity: 45.7 Wh for the 9.5 minute suite (7,842 tokens written, 88,940 read): GPU 22.0 Wh
  (140 W mean, 23 W idle) and CPU package 23.7 Wh (151 W mean, 35 W idle). RAM, disk, fans and
  power supply losses are not measured, so the whole PC used more.
- This measures speed only; the quality check ran later, on Basalt (below).

### The same weights on Basalt, about 4 times faster

Basalt 0.10.0 with the same IQ1_M weights and Engram table, converted into a `.basalt` pack together
with Unsloth's Q8_0 DSpark drafter. Context 32768, thinking off and observed off, one run per
setting, no errors. Basalt kept 9.5 GiB of rarely used experts on the SSD.

| Standard suite | llama.cpp | Basalt, default drafting | Basalt, `spec 3` | Basalt, `spec 0` (no drafting) |
|---|---:|---:|---:|---:|
| chat, decode tok/s | 18.9 | **57.1** | 58.3 | 55.7 |
| long-output, decode tok/s | 20.0 | **80.1** | 75.4 | 69.0 |
| prefill-16k, prefill tok/s | 985 | 3,030 | 3,039 | 3,054 |
| prefill-16k, TTFT s | 16.7 | 4.6 | 4.6 | 4.6 |
| Suite time | 9.5 min | 2.8 min | 2.8 min | 2.9 min |
| GPU + CPU package energy | 45.7 Wh | 19.6 Wh | 19.6 Wh | 20.7 Wh |

- Keep Basalt's defaults: neither drafting setting beat them beyond the noise. Every run is marked
  noisy, because the speed climbs (66 to 83 tok/s on long output) as Basalt moves busy experts to the GPU.
- Quality check on Basalt with 4 slots: **34 of 41** (83%) in 48 s; arithmetic 11/13, code 6/10,
  format 9/10, JSON 8/8. Tool check: 7 of 7 with every tool and 7 of 7 with the loadout.
- Parallel sweep with 4 slots: 17.7, 26.5 and 32.6 tok/s in total for 1, 2 and 4 requests at once.

### Strata and Magnitude

Same suite, context 32768, thinking off and observed off, one run each, no errors, every run marked noisy.

| Standard suite | Basalt 0.10.0 | Strata 0.2.39 | llama.cpp b13525 | Magnitude 0.3.50 |
|---|---:|---:|---:|---:|
| chat, decode tok/s | **57.1** | 19.5 | 18.9 | 6.8 |
| long-output, decode tok/s | **80.1** | 41.5 | 20.0 | 12.7 |
| prefill-16k, TTFT s | **4.6** | 14.3 | 16.7 | 43.7 |
| Load to ready | 66 s | 32 s | 50 s | 257 s |
| Suite time | **2.8 min** | 6.6 min | 9.5 min | 14.9 min |
| GPU + CPU package energy | **19.6 Wh** | 35.2 Wh | 45.7 Wh | 50.5 Wh |

- Basalt, Strata and llama.cpp ran the same IQ1_M weights. Magnitude cannot read those files, so it ran its
  own IQ2_XXS (138 GB plus the Engram table, against 121 GB). By its own estimate 14 GB of that is
  read from the SSD while it runs, so this is not a pure engine race.
- Strata and Magnitude drafted with DSpark. Without drafting Strata wrote chat at 26.5 and long output at 42.1 tok/s, so
  drafting did not help it here.
- Strata took the weights as one joined GGUF. `llama-gguf-split --merge` pads every shape to four dimensions, which Strata
  refuses, so the original shapes were put back in the header.
- Measured with Anvil CLI 0.6.2, except Magnitude: it needs the thinking switch handling of 0.7.0.

### A setting that backfires: drafting on llama.cpp with the model split

Adding DeepSeek's own DSpark drafter to the llama.cpp command above (`-md <dspark MXFP4> -ngld 999
--spec-type draft-dspark`) made it **about 9 times slower**: about 2 tok/s instead of 20, and about 60 to 98 tok/s
reading a 16K prompt instead of 985. It was stopped after 35 minutes, before the suite ended. More than half
of the drafts were accepted, so the drafts were not the problem; the likely cause (not measured) is
the 8.5 GB drafter pushing the model out of memory that was already full. Mistral 5 Nano showed the same with MTP
(63 against 25 tok/s). Anvil's Optimizer keeps drafting off in this case, and a profile's command
preview warns about it.

## The honest picture

- **Fully on the GPU is the comfortable choice.** Qwen3.8 27B writes at 72 tok/s, reads a 16K
  prompt in 4 s and serves four agents at 75 tok/s in total.
- **The 180B model is usable for one person, not for a team of agents.** 32 to 34 tok/s is
  comfortable chat speed and it scored 2 more on Anvil's quick check (34 against 32; a 41-question
  check is not proof of a smarter model). But every turn starts a second or more late, the quality
  check took three times as long, and with agents it delivers 15 to 18 tok/s in total with p95
  turns of 40 to 90 s.
- **Tune the micro-batch.** With llama.cpp's default `-ub 512`, prompt reading of an offloaded MoE
  model is CPU-bound and five times slower. `-b 4096 -ub 4096` is the single most useful flag found
  here.
- **These figures sit inside the community reports for this tier**: gpt-oss-120b with experts in
  RAM on an RTX 5090 is reported at 30 to 36 tok/s, Qwen3-Coder-Next at 72 (see the 32 GB tier in
  `data/builds.json`). Flash Next reads more parameters per token (6B active against 5.1B and 3B).

## Shared with the community

Submitted with the v0.2.0 release CLI (`anvil-cli-windows-x64.exe share <id> --url
https://dashing-emu-340.convex.site --yes`; the CLI's default community URL in the local settings
answered 404):

| Result id | Stored |
|---|---|
| `20261130-152055-Qwen3.8-27B-UD-Q4-K-XL.gguf-6c99` (standard suite) | yes |
| `20261130-153331-Qwen3.8-Flash-Next-UD-IQ4-XS-fe7c` (standard suite, tuned) | yes |
| `20261130-152114-...-quality-ec49`, `20261130-153453-...-quality-249b` (quality) | no: the share format carries speed scenarios only ("the result has no successful requests") |
| `20261130-152357-...-multi-agent-cfd9`, `20261130-154515-...-multi-agent-73e8` (multi-agent) | no: the server accepts only the quick, standard and deep suites and rejects scenarios without prompt tokens (422) |

The first Flash Next run (default batch) was not shared: the submission does not carry the engine
flags, so it would read as a slower duplicate of the tuned run.

All servers were stopped after the runs; `lms unload --all` found nothing loaded, and VRAM was back
to 2.4 GB.

# Thinking off and on, and DeepSeek, 2026-11-30 (evening)

Same machine. When this round was due the GPU held 30 GB: LM Studio had a model loaded for
someone else (Qwen3.6 35B A3B). It was unloaded by its owner within about 10 minutes, and the runs
started once VRAM was back to 2.6 GB with no game running. KoboldCpp and Ollama were open but idle
with nothing on the GPU; an Ollama model was loaded only after the last run had finished. Engine:
llama.cpp b11541 (`C:\ai\llama.cpp\current\llama-server.exe`, started by hand). Client: the Anvil
0.3.0 CLI built from the `ws/community` branch (`anvil run suite|quality|multi-agent`).
Multi-agent: 8 turns per agent, levels 1, 2 and 4.

**LM Studio was not run.** Neither model is in LM Studio's library: it holds a different
Qwen3.8 27B (an uncensored fine-tune with an MTP head, so not the same weights) and no DeepSeek
model.

## What was downloaded

One file, into `~/Anvil/models/deepseek/` with the Hugging Face CLI (`hf download`):
**DeepSeek-R1-Distill-Qwen-32B-Q4_K_M.gguf** from `unsloth/DeepSeek-R1-Distill-Qwen-32B-GGUF`,
19.85 GB. Why this one: the current DeepSeek releases (V4 and V4.1 Flash) are far beyond 32 GB
even at 1-bit (the smallest V4.1 Flash quant on Hugging Face is 250 GB), and the other
DeepSeek-named models that fit are third-party distills or uncensored re-tunes. R1-Distill-Qwen-32B
is DeepSeek's own distill, dense 32B, the largest official DeepSeek release that fits the card at
Q4. It is a reasoning model with no thinking switch.

## Qwen3.8 27B UD-Q4_K_XL, thinking off and on

`llama-server -m Qwen3.8-27B-UD-Q4_K_XL.gguf -ngl 99 -fa on -c 65536 -np 4 --jinja`; healthy in
15 s, 23.8 GB of VRAM (73%) including the desktop. Observed thinking matched the request in every
run (off: no request thought; on: every request did).

| Standard suite | Off: TTFT s | Off: prefill tok/s | Off: decode tok/s | On: TTFT s | On: prefill tok/s | On: decode tok/s |
|---|---:|---:|---:|---:|---:|---:|
| chat | 0.16 | 474 | **72.3** | 3.86 | 30 | **72.0** |
| long-output | 0.13 | 562 | 72.2 | 2.00 | 57 | 72.7 |
| prefill-4k | 1.17 | 3,132 | 72.2 | 4.71 | 784 | 60.4 |
| prefill-16k | 4.26 | **3,424** | 69.0 | 5.03 | 2,905 | 58.3 |
| parallel-4 | 0.50 | 149 | 56.0 per request, 132.6 total | 1.42 | 80 | 45.2 per request, 143.4 total |

How to read the "on" columns: decode speed is unchanged (72 tok/s); what changes is the wait
before the first streamed token (2 to 4 s more), and the client-side prefill figure falls with it
because it is prompt tokens over that wait. Every chat request used its full 256 tokens with
thinking on (45 to 117 without).

| Quality check | Score | Time | Output tokens | By category |
|---|---:|---:|---:|---|
| Thinking off | 32 of 41 (78%) | 14.6 s | 491 | arithmetic 9/13, code 7/10, format 8/10, JSON 8/8 |
| Thinking on | **41 of 41 (100%)** | 77.6 s | 4,456 | all correct |

Thinking fixed every miss (four arithmetic, three "what does this program print", two word counts)
for 5.3 times the time and 9 times the tokens. The thinking-off score repeats this morning's
32 of 41 exactly.

| Multi-agent | Agents | Total tok/s | Turn p50 s | Turn p95 s | To finish s | Fairness | Cache reuse |
|---|---:|---:|---:|---:|---:|---:|---:|
| Thinking off | 1 | 43.6 | 0.8 | 5.2 | 13.2 | 1.00 | 83% |
| | 2 | 35.2 | 1.6 | 17.8 | 36.3 | 1.06 | 90% |
| | 4 | **65.9** | 2.1 | 14.3 | 38.6 | 1.21 | 88% |
| Thinking off, repeated | 1 | 43.2 | 0.8 | 5.1 | 13.3 | 1.00 | 83% |
| | 2 | 56.8 | 1.9 | 7.2 | 20.0 | 1.01 | 90% |
| | 4 | **69.4** | 2.4 | 13.9 | 36.4 | 1.07 | 88% |
| Thinking on | 1 | 58.4 | 1.7 | 5.4 | 19.1 | 1.00 | 83% |
| | 2 | 81.1 | 2.5 | 9.7 | 33.3 | 1.26 | 90% |
| | 4 | **109.8** | 4.5 | 12.6 | 51.7 | 1.14 | 88% |

The two-agent level is noisy: 35, 57 and (this morning) 69 tok/s in three runs of the same
script, so read it as a range; one and four agents and the cache reuse repeat closely. With thinking
on the total tok/s is higher because every turn writes more (5,671 tokens at four agents against
2,543), not because the work finishes sooner: the four agents took 52 s instead of 36 to 39 s.
No errors or timeouts in any Qwen run.

## DeepSeek R1 Distill Qwen 32B Q4_K_M

`llama-server -m DeepSeek-R1-Distill-Qwen-32B-Q4_K_M.gguf -ngl 99 -fa on -c 32768 -np 4 -kvu -ctk q8_0 -ctv q8_0 --jinja`;
healthy in 8 to 10 s, 26.2 to 26.7 GB of VRAM (82% peak). The KV cache is q8_0 and the context
32K so the 19.9 GB file leaves headroom; `-kvu` (one KV cache shared by the four slots) is what
lets one request use the whole 32K.

**Thinking cannot be turned off.** Asked for off, the model thought in every request (25 of 25 in
the suite, 41 of 41 in the quality check, 52 of 52 agent turns), so Anvil marks those runs
"thinking forced by engine" and noisy; they must not be compared with anyone's thinking-off runs.
The off and on runs are the same workload: the quality answers were identical (14,179 output
tokens both times).

A first set of DeepSeek runs used `-c 32768 -np 4` without `-kvu`, which gives each slot only 8K:
the 16K prompts and the longest agent histories were refused ("exceeds the available context
size"), and Anvil marked those standard suites invalid. They are kept as results but not used
below; the suite and multi-agent tables come from the rerun with `-kvu`. The quality check needs no
long context and comes from the first set.

| Standard suite (`-kvu`) | Off asked: TTFT s | prefill tok/s | decode tok/s | On: TTFT s | prefill tok/s | decode tok/s |
|---|---:|---:|---:|---:|---:|---:|
| chat | 0.10 | 695 | **65.7** | 0.09 | 744 | **66.6** |
| long-output | 0.10 | 622 | 65.2 | 0.09 | 678 | 66.0 |
| prefill-4k | 1.35 | 2,674 | 61.7 | 0.18 | (cached) | 60.6 |
| prefill-16k | 5.76 | **2,501** | 55.5 | 0.49 | (cached) | 50.9 |
| parallel-4 | 1.65 | 40 | 50.4 per request, 160.9 total | 1.20 | 56 | 51.1 per request, 169.2 total |

Unlike Qwen, the first streamed piece arrives at once even though the model is thinking (both
stream the reasoning as `reasoning_content`; why Qwen's first piece comes seconds later was not
investigated). The "on" prefill rows measured 19,535 and 30,857 tok/s: the same long prompts had
just been run with "off" on the same server and came from llama.cpp's prompt cache. Those are not
prefill speeds and are left out.

| Quality check | Score | Time | Output tokens | By category |
|---|---:|---:|---:|---|
| Off asked (thought anyway) | 33 of 41 (80%) | 220.7 s | 14,179 | arithmetic 12/13, code 6/10, format 7/10, JSON 8/8 |
| On | 33 of 41 (80%) | 217.5 s | 14,179 | the same answers |

Three of its eight misses are "what does this program print" questions answered with a
description instead of the output. Qwen3.8 27B with thinking on scored 41 in about a third of the
time.

| Multi-agent (`-kvu`) | Agents | Total tok/s | Turn p50 s | Turn p95 s | To finish s | Errors |
|---|---:|---:|---:|---:|---:|---:|
| Off asked | 1 | 51.6 | 1.9 | 8.9 | 31.0 | 0 |
| | 2 | **82.1** | 2.8 | 11.6 | 38.7 | 0 |
| | 4 | 67.0 | 6.6 | 17.1 | 64.1 | 4 of 32 turns |
| On | 1 | 52.5 | 1.9 | 8.9 | 30.5 | 0 |
| | 2 | **76.8** | 3.0 | 12.7 | 41.7 | 0 |
| | 4 | 66.7 | 8.2 | 16.6 | 65.3 | 4 of 32 turns |

At four agents the shared 32K context runs out ("Context size has been exceeded") on the last
turns: four growing agent histories with long reasoning need more than 32K. More context needs more
VRAM (64K of q8_0 cache would put the card near 30 GB of 32), so on this card the model serves two
agents comfortably.

## The honest picture, evening

- **Thinking costs time, not decode speed.** Decode is the same with thinking on (72 tok/s for
  Qwen3.8 27B, 66 for the DeepSeek distill); answers take many more tokens.
- **It bought accuracy where it was asked for.** Qwen3.8 27B went from 32 to 41 of 41 on Anvil's
  quick check. A 41-question check is not proof of general ability; it shows that the misses
  without thinking were the kind thinking fixes (arithmetic, tracing code, counting words).
- **DeepSeek R1 Distill 32B has no off switch** on llama.cpp: every request thinks, whatever is
  asked. It decodes at 66 tok/s, a little slower than Qwen3.8 27B, and scored 33 of 41 in three and
  a half minutes against Qwen's 41 in 78 s.
- **Configuration mistakes show up as invalid runs, not as wrong numbers.** With 8K per slot Anvil
  refused to call the first DeepSeek suites valid; the rerun with `-kvu` fixed it.

All servers were stopped after the runs (`taskkill` on llama-server); `lms unload --all` found
nothing loaded, and VRAM was back to 2.6 GB.

## Shared with the community (evening)

Submitted with the v0.2.0 release CLI (`anvil-cli-windows-x64.exe share <id> --yes --url
https://dashing-emu-340.convex.site`), which sends the `anvil-share/1` format:

| Result id | What | Stored |
|---|---|---|
| `20261130-225221-Qwen3.8-27B-UD-Q4-K-XL.gguf-2a97` | Qwen3.8 27B, standard suite, thinking off (observed off) | yes |
| `20261130-225608-Qwen3.8-27B-UD-Q4-K-XL.gguf-87b0` | Qwen3.8 27B, standard suite, thinking on (observed on) | yes |

Not shared, and why:

- DeepSeek, standard suite, off asked (`...-f5be`): thinking was forced on. Version 1 carries only
  the requested state, so the row would read "thinking off" and mislead anyone comparing.
- DeepSeek, standard suite, thinking on (`...-4e37`): its 4K and 16K prefill came from the prompt
  cache (19,535 and 30,857 tok/s), and version 1 would publish them as prefill speeds.
- The first DeepSeek suites (`...-c8ed`, `...-d9db`): invalid (8K per slot).
- Quality and multi-agent runs: the production server still speaks version 1 only. Once
  `anvil-share/2` is deployed (docs/COMMUNITY.md), they can be shared from a build of this branch.

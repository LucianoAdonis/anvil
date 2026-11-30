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

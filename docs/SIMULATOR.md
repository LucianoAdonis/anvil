# Speed simulator

The Speed simulator page (sidebar, Measure) answers "what speed should I expect from this model on that computer, with that engine?" as a product-comparison table: engines across the top, machines down the side, and a This PC row on top. Below the table are a quality ladder for quantization and a speed guide that turns tok/s into waits.

![Speed simulator, light theme](screenshots/simulator-light.png)

| | |
|---|---|
| ![Speed simulator, dark theme](screenshots/simulator-dark.png) | ![Quality by quantization](screenshots/simulator-quality-light.png) |
| ![What does tok/s feel like?](screenshots/simulator-feel-light.png) | ![Speed guide, dark](screenshots/simulator-feel-dark.png) |

Everything in the table is approximate. Real speed depends on engine build, context length, drivers and settings, and a benchmark on your own machine beats it.

## Files

- `data/simulator.json`: the dataset (inputs only: machines and anchors, model presets, engine factors, quant ladder, measured cells, speed guide bands). Generated; do not edit by hand.
- `scripts/simulator-data.py`: the source of the dataset. Edit the tables there, then run `python scripts/simulator-data.py` (or `--check` to see whether the JSON is stale).
- `src/lib/simulator.ts`: the estimate, cell rules, This PC matching and your own runs. Pure functions, tested in `src/lib/simulator.test.ts`.
- `src/pages/Simulator.tsx`, `src/components/simulator/`: the page, the quant ladder (`QuantLadder`), the speed guide (`SpeedFeel`) and the "What does this feel like?" link (`FeelLink`), used on benchmark results.

The estimate runs in TypeScript rather than in `anvil-core` because it needs no system access, recomputes on every filter change, and works in the browser preview used for screenshots. Hardware detection and benchmark results still come from Rust through `api.hardware()` and `api.resultsList()`.

## On the website

[anvil.neorgon.com/simulator/](https://anvil.neorgon.com/simulator/) is a web copy of this page for people who have not installed Anvil, and the landing page has a live teaser (`#simulator`). It runs this same code: `pnpm site:sim` (`vite.site.config.ts`) builds `src/lib/simulator.ts`, `src/lib/macGpu.ts` and `data/simulator.json` into one ES module, `site/simulator/sim.js` (git-ignored), and `.github/workflows/pages.yml` runs it on every deploy, which also triggers when any of those files change. `src/lib/simulator.site.test.ts` builds the bundle, checks every cell against the app at every quant, and checks that the site's scripts only import what it exports. The web page has no This PC row (a browser cannot read the hardware): visitors pick their machine instead, which pins and highlights its row, and every view links to the download. Choices live in the address bar, so a view can be shared.

![The web speed simulator](screenshots/site-simulator-light.png)

To work on it locally: `pnpm site:sim`, then serve `site/` with any static server (for example `python -m http.server -d site`) and open `/simulator/`.

## Model presets

Fourteen presets: size classes for the many models of one shape (4B, 8B, 12 to 14B, 27 to 32B and 70B dense) and named models whose shape is their own. File sizes are Unsloth's GGUF files from the Hugging Face API; GB read per token is active billions times GB per billion at that quant.

| Preset | Default quant | File | Active of total | `moe_k` | Basis |
|---|---|---|---|---|---|
| 4B dense | Q4_K_M | 2.7 GB | 4.2B | dense | Qwen3.5 4B |
| gpt-oss-20b, gpt-oss-120b | MXFP4 | 12.8, 63 GB | 3.6 of 21B, 5.1 of 117B | 0.7 | fitted on the llama.cpp gpt-oss guide |
| Gemma 4 26B A4B | Q4_K_M | 17.0 GB | 4 of 25.2B | 0.6 | median of ten community 4-bit runs on [llamaperf](https://llamaperf.com/model/gemma-4-26b-a4b) (0.55 to 0.74); no row names its engine, so none is a measured cell |
| Inkling 2 Mini | Q4_K_M | 16.6 GB | 3.4 of 26.4B | 0.28 | see below |
| Qwen3.6-35B-A3B | Q4_K_M | 21 GB | 3 of 35B | 0.4 | measured (research table) |
| Qwen4-35B-A3B | Q4_K_M | 35.2 GB | 3 of 56.4B | 0.4 | Qwen family value; released 2026-12-03, no llama.cpp measurement yet |
| Qwen3.5-122B-A10B | Q4_K_M | 76.5 GB | 10 of 122B | 0.4 | Qwen family value |
| Qwen3.8 Flash Next | IQ4_XS | 93.7 GB | 6 of 177B | 0.4 | Qwen family value; one measured cell (RTX 5090 with experts in RAM, 30 to 32 tok/s against an estimate of 22) |
| GLM-5.3 Flash | IQ4_XS | 156.8 GB | 18 of 321B | 0.5 | assumed, between the two measured values |

The named models were picked on 2026-12-05 from Hugging Face's trending list and 30-day downloads for GGUF models. Left out on purpose: Ternary Bonsai 2.5 27B (needs Prism's own llama.cpp build for its 2-bit formats), DeepSeek V4.1 Flash (250 GB at its smallest quant then; the 1214 release has builds that hold 104 to 139 GB in memory, see [MODEL-HUB.md](MODEL-HUB.md)) and Ling-3.2-air (not among the popular downloads).

- **Inkling 2 Mini** runs layers 6 to 17 three times per token (`loop_config` in its `config.json`), so it reads about 4.5B parameters per token (2.8 GB at Q4_K_M) although 3.4B are active per pass. `moe_k` 0.28 is fitted on llama.cpp and community runs: RTX 3060 with experts in system RAM 22.5 measured against 21.9 estimated, Strix Halo 23.9 vs 20, RTX 3090 54 vs 60, RX 7900 XTX 65 vs 71, RTX 5090 88 vs 111. Its llama.cpp prefill measures 3 to 10 times below the active-size estimate on every card, so the preset has `prefill_scale` 0.2 (the median). Faster forks and engines with drafting exist; the table is for upstream llama.cpp.
- **Qwen4-35B-A3B** keeps about 21B parameters of n-gram embedding tables (11.5 GB of the Q4 file, `lookup_gb`) that are looked up a few rows per token, not streamed. On a discrete GPU they can stay in system RAM at no decode cost, so the fit check leaves them out of VRAM when RAM holds them; on Macs and shared-memory PCs they count like any other weight.
- **Qwen3.8 Flash Next** and **GLM-5.3 Flash** default to IQ4_XS, the quant people run on 128 GB to 256 GB machines.

## What each cell shows

- Top line: decode (writing) tok/s, a range for estimates. The dot is the feel band: red under 10, amber 10 to 20, green above.
- Second line: prefill (reading the prompt) tok/s.
- A tag: **Measured** (a first-hand measurement or official scoreboard, linked to its source), **Reported** (one user's report with partial method), **Your run** (your own Anvil benchmark on this PC). A cell without a tag is an estimate: computed, and shown as a range.
- One row per machine. The memory sizes of one Mac share a row while every engine gives the same cell for each (`simRows`); a size that does not fit or has a measurement keeps its own row.
- Machines with no room for the model are hidden until **Only where it runs** is unticked, which also says how many there are. An engine with no speed for any visible machine drops its column.
- `†`: fits only after raising the macOS GPU memory limit. `*`: part of the model runs from system RAM (the share is in the tooltip). **Won't fit**: the model plus an 8K context cache does not fit; the tooltip gives the GB needed. **n/a**: the engine does not run there (MLX off Apple, vLLM off NVIDIA). **No data**: vLLM on mixture-of-experts models, unless a measured vLLM cell exists (Inkling 2 Mini on the RTX 5090).

Measured cells apply only at the model's default quant (where they were run). At other quants the cell is an estimate.

## Method

### Decode

Writing speed is limited by how many bytes of weights must be read per token:

```
decode = anchor_tg x (3.82 / effective_GB) ^ 0.9
effective_GB = GB read per token / moe_k ^ (1 / 0.9)
```

- `anchor_tg`: the machine's `tg128` on Llama 2 7B Q4_0 (a 3.82 GB file) from the llama.cpp scoreboards: [Apple Silicon #4167](https://github.com/ggml-org/llama.cpp/discussions/4167), [CUDA #15013](https://github.com/ggml-org/llama.cpp/discussions/15013) (flash attention on), [Vulkan #10879](https://github.com/ggml-org/llama.cpp/discussions/10879). Every machine's anchor basis is in the JSON (`anchor_basis`); six anchors (CPU only DDR4 and DDR5, RTX 4060, RTX 3070, RTX 4070 decode, 2x RTX 3090) are estimates from bandwidth because they are not on a scoreboard.
- GB read per token: the file size for dense models; the active part for mixture-of-experts models, divided by a measured efficiency (`moe_k`: 0.7 for gpt-oss, 0.4 for Qwen3.6-35B-A3B; see [Model presets](#model-presets) for the others).
- The exponent 0.9 captures a fixed per-token cost. It was fitted on 19 measured points (8B and 70B, Q4 and F16, eight machines).
- Apple M1 to M4 anchors come from a frozen November 2023 build, so they are multiplied by 1.10 for newer builds; M5 anchors were measured on a 2026 build and are not.
- Quants scale the file and the bytes per token by bits per weight relative to the preset's default quant (Q4_K_M at 4.83 bits per weight). Unsloth's dynamic quants do not follow bits per weight exactly, so sizes at other quants are approximate.

### Fit

- Discrete GPU: model file + context cache (about 8K tokens) must fit in VRAM minus 0.8 GB (lookup tables, where a model has them, can stay in system RAM). Otherwise the share that does not fit is read from system RAM at about 50 GB/s (dual-channel DDR5); when even RAM minus 8 GB is not enough, it won't fit.
- Mac: fits under the default GPU limit (two thirds of RAM up to 16 GB, three quarters above); with `†` when it only fits after raising the limit to what the Hardware page suggests: RAM minus a quarter below 32 GB, otherwise minus the larger of 8 GB and a fifth, in whole GB (never on 8 GB Macs; decode x0.95). The rule is shared with the Hardware page and `gpu_limit.rs` (`src/lib/macGpu.ts`). The research table assumed two thirds up to 36 GB, so 24 to 36 GB Macs fit a little more here than in that table.
- Shared-memory PCs (Strix Halo, DGX Spark): the GPU share only (96 GB and about 112 GB assumed); no separate offload pool.
- CPU only: RAM minus 8 GB.

### Prefill

Reading the prompt is compute-bound, so it follows the scoreboard's `pp512` instead of bandwidth:

```
prefill = anchor_pp x 6.7 / active billions of parameters x k x prefill_scale
```

`prefill_scale` is 1 except for Inkling 2 Mini (0.2, above).

`k` is 1 for dense models. For mixture-of-experts models it is 0.45 on discrete GPUs and 1.0 on Apple, fitted on gpt-oss-20b runs in the [llama.cpp gpt-oss guide](https://github.com/ggml-org/llama.cpp/discussions/15396) (`pp2048`; MoE prefill falls short of its active size on NVIDIA, and Apple's newer builds read much faster than the 2023 anchors). Dense models with layers in system RAM read slower (x(1 - half the offloaded share)). CPU-only prefill anchors (60 and 200 tok/s) are rough guesses with no scoreboard row.

### Engines

Engine columns are llama.cpp times a factor from same-machine comparisons. When llama.cpp has a measured cell, the other engines scale that measurement instead of the estimate.

| Engine | Dense | MoE | Runs on | Evidence |
|---|---|---|---|---|
| llama.cpp | 1.0 | 1.0 | all | baseline |
| LM Studio | 0.95 (0.7 to 1.0) | 0.95 (0.75 to 1.0) | all | same engine, bundled build can lag ([inventivehq](https://inventivehq.com/blog/ollama-vs-llama-cpp-vs-lm-studio-benchmark), [computingforgeeks](https://computingforgeeks.com/ollama-lm-studio-mlx-mac/)) |
| Ollama | 0.9 (0.8 to 1.0) | 0.6 (0.3 to 0.7) | all | [computingforgeeks NVIDIA](https://computingforgeeks.com/ollama-vs-vllm-vs-llama-cpp/), [antekapetanovic](https://antekapetanovic.com/blog/qwen3.5-apple-silicon-benchmark/), [deepu](https://dev.to/deepu105/how-fast-is-llamastash-overhead-throughput-and-a-fair-comparison-with-ollama-and-lm-studio-2e7c); GGUF runner, not its MLX runner with drafting |
| MLX | 1.2 (1.05 to 1.25) | 1.3 (0.8 to 1.8) | Apple | [computingforgeeks Mac](https://computingforgeeks.com/ollama-lm-studio-mlx-mac/), [antekapetanovic](https://antekapetanovic.com/blog/qwen3.5-apple-silicon-benchmark/), [sleepyquant](https://dev.to/sleepyquant/mlx-vs-llamacpp-on-m1-max-with-35b-q8-the-honest-benchmark-3496) (sources disagree on MoE) |
| vLLM | 1.1 (1.1 to 1.12) | no data | NVIDIA on Linux | one request; far ahead with many parallel requests |

Prefill has no same-machine engine data; non-llama.cpp engines get llama.cpp's prefill with a wider range (`prefill_range` per engine).

### Error bars

| Number | Shown as | How good |
|---|---|---|
| Decode estimate | point x 0.8 to x 1.2, times the engine range | median error about 10%; most points within ±30% |
| Prefill estimate | point x 0.65 to x 1.35, times the engine range | within about ±35% on the checks below; rougher than decode |
| Engine factors | the ranges above | two or three sources each: the weakest link |
| Measured | the source's number (or its range when two sources differ) | as good as the source; build and settings differ between sources |

Known misses, stated on the page too: M1 Max reads 30 to 45% below its estimate (its GPU does not reach the rated bandwidth); shared-memory PCs run MoE models 20 to 50% faster than the estimate; long context slows decode (an RTX 5090 went from 186 tok/s at 4K to 49 at 131K), and the table is for a short prompt and one request.

### This PC

`matchThisPc` maps detected hardware to the closest row: the Apple chip from the CPU name plus the memory size (the GPU core count is a guess when two variants share that memory), the largest discrete GPU by name (two RTX 3090s become the 2x row), Strix Halo from the CPU name, and CPU only otherwise. The copy keeps this PC's own VRAM and RAM, so fit uses the real numbers. Unknown GPUs get a row that says so instead of a guess.

The This PC overlay uses the newest valid local short-chat measurement per preset and engine with matching hardware and thinking requested off. The cell identifies the observation and parallel slots separately. Unknown legacy quants appear only on the preset's default row, marked unknown. An engine report, explicit model tag or profile assumption can narrow the overlay to a specific quant. Imported, remote, contradictory, noisy, failed or early-ended results stay out. A missing local prefill value stays blank.

### Planning response time in the app

Use **Plan response time** above the table to enter token counts for one or more sequential requests. Choose a visible machine and engine with both reading and writing rates. This PC uses its matching catalog row with local memory sizes. Personal results stay out of the calculation. **Find setups by target** filters the same machines by their first-reply time and the origin of their rates. **Explore other quants** holds the machine and engine fixed and shows the file size, 8K fit and projected first reply for each supported quant.

The desktop calls `anvil-core::workload::plan` with counts and rate pairs only. It adds input divided by prefill speed to hidden and visible output divided by decode speed. Each end of the range uses matching fast or slow rates. The first reply target includes reading, hidden thinking and writing. It is a completion time. Time to first token, loading, queues, network delays, tokenization, chat templates and slowdown at longer contexts are outside the calculation. Rates from other workloads can differ substantially. Single points reflect a single reference value, with no probability guarantee.

The visible token budget solves for the largest whole first reply that meets both the target and context limit. The speed targets change one stage at a time and hold the other at its lower reference rate. A stage cannot meet the target on its own if the other stage uses the entire time budget.

Independent requests repeat the shared prefix. Conversation turns also reread earlier inputs and visible answers, leaving previous hidden reasoning out. Full rereads pay that cost each time. Ideal reuse reads the shared prefix once and processes only the new input after the first request, assuming all unchanged tokens stay cached. Generation costs stay the same. Anvil withholds timing estimates when even one request would exceed 8,192 tokens including output. For an oversized conversation, the planner can shorten the session to just the turns that fit.

The browser development preview uses `previewWorkload.ts` with golden cases from the Rust tests. Refresh those cases with `ANVIL_WRITE_FIXTURES=1 cargo test -p anvil-core workload::` when the arithmetic changes.

## How the estimate was verified

- `src/lib/simulator.test.ts` reproduces 22 cells of the research script's published table exactly (rounded tok/s and fit status, including `†`, offload shares and won't fit), across Apple M1 to M5, RTX 3060 to 5090, 2x 3090, CPU only and Strix Halo.
- The decode estimate against independent measurements: RTX 5090 27B 78 vs 77 measured; RTX 4090 27B 49 vs 49.5; M3 Max 70B 8 vs 7.5; M4 Max A3B 69 vs 71; M5 Ultra A3B 134 vs 136 to 146. gpt-oss-20b from the llama.cpp guide (all added as measured cells): M4 Max 32-core 92 vs 92.4, M2 Ultra 124 vs 116, M1 Max 81 vs 75, RTX 5060 Ti 112 vs 111.5, RTX 4090 227 vs 222, RTX 5080 222 vs 205, RTX 5090 360 vs 282 to 368.
- Prefill: XD 8B on an M2 Ultra 1037 vs 1024, M3 Max 636 vs 678, RTX 3090 4657 vs 3865, RTX 4090 12370 vs 6899 (a miss: high-end NVIDIA cards read far below their `pp512` on 8B). gpt-oss-20b on discrete GPUs fitted `k` = 0.45 (median of seven cards; RTX 4090 is lowest at about 0.3). The tests check two prefill points fall within the stated range.
- Clear misses kept as measured cells so they override the estimate: the RTX 3060 with gpt-oss-20b in system RAM measured 30.6 tok/s against an estimate of 59 (a comment on the guide, graded Reported).

Measured cells (56): every one names its source in the JSON, with the test (`pp1024 / tg1024`, `pp2048 / tg128`) where the source gives it. Seven cells come from earlier project research (`local-llm-benchmarks: docs/community-baselines.md`) and show that note instead of a link.

## Quality by quantization

A ladder of typical values, never a score for the model you picked. Columns:

- **Bits per weight** and the file size for the picked model at that quant.
- **Drift (KLD)**: median KL divergence from full precision; **Top token changes**: how often the most likely next token differs. Both from [Artefact2's table](https://gist.github.com/Artefact2/b5f810600771265fc1e39442288e8ec9) (Mistral 7B, February 2024).
- **MMLU kept**: Gemma 3 27B MMLU 5-shot as a share of full precision (71.5), from [Unsloth](https://unsloth.ai/docs/basics/unsloth-dynamic-v3.0-gguf), a vendor testing its own dynamic quants (which is why its Q2_K scores above its IQ3_XXS). Capped at 100%: Q6_K and Q5_K_M score a hair above full precision, which is test noise.
- Labels: Q8_0 and Q6_K near lossless; Q5_K_M very close; Q4_K_M and IQ4_XS small loss; Q3_K_M and IQ3_XXS noticeable on hard tasks; Q2_K and IQ2_XXS a large drop; IQ1_S unreliable. [Kurtic et al.](https://arxiv.org/html/2411.02355v3) (8-bit keeps 99 to 100%, 4-bit keeps 98.7% on Llama 3.1 8B) agrees.

Left out on purpose: per-model leaderboard scores (they test full precision through hosted APIs, not the GGUF you download), perplexity (it does not predict task scores well), and vendors' claims about their own quantizers. gpt-oss ships only MXFP4, so its quant picker is locked and the ladder is shown for reading only.

## What does tok/s feel like?

The speed guide has two log-scale sliders (decode 1 to 400 tok/s, prefill 20 to 20,000 tok/s) and shows:

- the feel band: under 10 slow, 10 to 20 usable, 20 to 40 comfortable (normal chat feels instant), 40 to 80 quick, 80 and up very quick;
- how that compares with reading speed (200 to 350 words a minute, about 4 to 8 tokens a second at 0.75 words per token);
- how long a 300-token reply, a 1,000-token answer and a 4,000-token code file take;
- the wait before the first token for a 4K, 16K and 64K prompt at the prefill speed, and a combined example;
- a Play button that streams sample text at the chosen speed (about 4 characters per token).

It opens with a benchmark's numbers from the "What does this feel like?" link on each benchmark result (`feelIntent` in `src/lib/simulator.ts`), and the Glossary has the same guide in words (`speed-feel`). The waits ignore model loading and assume prefill speed holds at length; long prompts read slower in practice.

## Updating the data

1. Edit `scripts/simulator-data.py` (a new machine, a corrected anchor, a measured cell with its source).
2. `python scripts/simulator-data.py`, then `pnpm exec vitest run src/lib/simulator.test.ts`. The dataset test fails on duplicate ids, unknown references, sources without https, and em dashes.
3. If the formula or an anchor changed on purpose, update the reproduced cells in the test and the checks above.

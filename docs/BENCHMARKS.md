# Benchmarks in Anvil

Pick a run type on the Benchmarks page, then an engine, a model and the thinking state. Every run records the thinking it asked for and the thinking it actually saw, the parallel slots of its profile, and (on NVIDIA cards) a GPU timeline.

## Run types

| Run type | What it does | Read it as |
|---|---|---|
| Speed suite | One suite (quick, standard, deep): time to first token, prefill and decode speed, parallel throughput. | The engine's speed on this model. |
| Thinking off and on | The same suite twice, thinking off then on, saved as a pair. | What thinking costs here: seconds per request and tokens, side by side. Never an engine comparison. |
| Parallel sweep | Short requests 1, 2, 4 and 8 at a time (levels can be changed). | Total throughput against concurrency, and the gain over one request. |
| Quality check | Anvil's own 41 questions with exact answers, scored automatically. | Accuracy next to time. See below. |
| Multi-agent | 1, 2, 4 and 8 simulated coding agents at once. | Throughput, latency p50/p95, fairness and cache reuse. See [MULTI-AGENT.md](MULTI-AGENT.md). |

## Observed thinking

Anvil never trusts the requested thinking state alone. It reads four signals from every response: reasoning text (`reasoning_content` or `reasoning`), a `<think>` block in the visible content (or a lone `</think>` when the template opened the block in the prompt), `completion_tokens_details.reasoning_tokens`, and completion tokens far above the visible text (more than twice the estimate plus 64). The result stores `thinking_requested` and `thinking_observed` (off, on or mixed, with counts per signal). A run that asked for off and saw thinking is marked **thinking forced by engine**, flagged noisy, and shown with a warning.

Comparisons are refused when the requested or the observed thinking of the two results differ. Imported llmbench files follow the same rule (their `reasoning_seen`, `inline_think` and `hidden_tokens` fields; a few hidden tokens from Strata's drafting bookkeeping are not counted as thinking).

## Engine capabilities

"Probe the selected engine" runs three checks with thinking off and stores the latest result per engine and model:

- **JSON schema**: three requests with a strict `response_format` JSON schema whose text field is capped at 40 characters while the source text is long. "Enforced" means all three answers fit; otherwise callers must validate and retry.
- **Parallel gain**: total tok/s with four requests at once over one at a time. Near 1.0 means requests queue.
- **Thinking off honoured**: every probe request is checked with the observed-thinking detector.

## GPU sampling

`nvidia-smi` is read once a second during a run: VRAM used, utilization, temperature and power. The result keeps the timeline; the page shows it live while running. When VRAM reaches 95% of the card the run is flagged: past that point Windows can spill model data into shared system memory and decoding slows down sharply without any error. Other GPU vendors are not sampled yet.

## Quality check

41 short questions written for Anvil: 13 arithmetic word problems, 10 "what does this Python program print", 8 JSON extractions checked against a schema and expected values, and 10 format instructions (line counts, prefixes, word counts, case, forbidden letters). Thinking is stripped before scoring. `scripts/verify-quality.py` recomputes every arithmetic answer and runs every program to confirm the expected outputs.

To set a local model beside a hosted (frontier) one, choose the quality run type and fill in the hosted endpoint, its model id and its API key; the key is sent as a bearer token and never stored. Hosted APIs may reject the thinking switch fields (`reasoning_effort`, `chat_template_kwargs`); choose thinking "default" for them, and the observed thinking still records what happened.

This is Anvil's own quick check. It catches a broken quant, a wrong chat template or a model that ignores instructions, and shows what thinking buys in accuracy against what it costs in time. It is not a substitute for published benchmarks or indices.

## llmbench files

"Import llmbench result" reads an `llmbench-result/2` file from [local-llm-benchmarks](https://github.com/LucianoAdonis/local-llm-benchmarks) into the results list. Export sits next to Import: **Export all** (or **Export N selected** when results are ticked) saves them as JSON (`anvil-results/1`), Markdown (the same report as the detail view) or llmbench files (one per result), and the Export menu in a result's detail does the same for that result. The llmbench export writes any Anvil result in that format; `llmbench report` reads it. The export names the tool `anvil` with its own protocol and workload versions, so `llmbench compare` refuses to race it against llmbench's own prompts, which differ. The full Anvil result rides along under `anvil_result`, so importing an export back loses nothing.

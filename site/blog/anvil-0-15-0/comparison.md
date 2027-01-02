# Did this llama.cpp update change the 4K wait?

[Guided verification in Anvil v0.15.0](https://anvil.neorgon.org/blog/anvil-0-15-0/) · [Version DOI](https://doi.org/10.5281/zenodo.25888338)

Use the DOI for the version you measured. Keep this worksheet private until you review it. Omit personal names, paths, addresses, prompts, logs and credentials.

## Before running

- Anvil version and OS, CPU, GPU and memory
- Public model name if safe, file revision and quantization
- Original llama.cpp build A and new build B, including commit IDs if available
- Backend, GPU offload, context per slot, parallel slots, KV cache, flash attention, sampler and cache policy
- Thinking requested, power source, typical background load, minimum pause and restart policy
- What difference would matter to you?

## Four fresh Quick runs

Choose Benchmarks → Verify a build change. The saved result supplies settings only. Load the same file for each step. Record the 4K time to first token (TTFT) in milliseconds. Lower is faster. CV is the coefficient of variation. Enter ? for unknowns.

| Run | Build | Slots | Thinking requested / observed | Pause (s) | Validity | Samples | Median TTFT (ms) | CV (%) |
|---|---|---|---|---|---|---|---|---|
| A1 | | | | 0 | | | | |
| B1 | | | | | | | | |
| B2 | | | | | | | | |
| A2 | | | | | | | | |

## Decision

- B relative to A in the first pair and in the reverse pair
- Guided verdict and any warnings or setup changes
- What would you keep or investigate?

A different thinking state or slot count makes the comparison inconclusive. Save each report, including noisy attempts. Use a new sheet for a repeat. Review writing speed separately.

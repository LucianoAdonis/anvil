# Would I keep this llama.cpp update?

[Anvil v0.13.1](https://doi.org/10.5281/zenodo.25843091) · [How to run the test](https://anvil.neorgon.com/blog/anvil-0-13-1/)

Use this citation only if both runs used v0.13.1. Otherwise replace it with the release you used. Keep this file local or share a reviewed copy. Remove private names, paths, device identifiers, addresses, prompts, screenshots, logs and credentials.

## Before changing anything

- What matters most to me, and how large a change would I notice?
- OS, CPU, RAM, GPU and VRAM or unified memory
- Public model ID, source revision and quantization
- Backend, GPU offload, context per request, KV cache, flash attention, sampler and prompt cache policy
- Suite, timing source (client or engine) and any unusual load

## One change

| Setting | A · Before | B · After |
| --- | --- | --- |
| llama.cpp build | | |
| Parallel slots | | |
| Thinking requested (off by default) | | |
| Thinking observed | | |

Use the same machine, exact model file and settings. If slots or thinking differ, or a key setting is unknown, mark the comparison inconclusive. Write “unknown” or “not measured” where needed.

## Measurements

Use medians. TTFT is the wait for the first token. Keep the two scenarios separate.

| Scenario | Build | Samples | Input / output tokens | TTFT (ms) | Prefill (tokens/s) | Decode (tokens/s) | Spread |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Short chat | A | | | | | | |
| Short chat | B | | | | | | |
| 4K prompt | A | | | | | | |
| 4K prompt | B | | | | | | |

If a change looks large, repeat A with the original settings. Record the order of the runs and the pause between them. If A also changes substantially, keep the result inconclusive until you can explain why.

- Warnings, unknowns, wall time if measured and any extra attempts
- Steps another person could repeat
- Outcome (kept, reverted, no clear change or inconclusive) and why
- Relationship to the project, if any

Optional [public benchmark submission](https://github.com/LucianoAdonis/local-llm-benchmarks/issues/new?template=benchmark-submission.yml). Paste the table into Metrics and the method and decision into Evidence. Label TTFT explicitly. If you did not measure TTFC, say so.

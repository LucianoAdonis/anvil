# Which check should I use?

Start with the question that matters for your own workload. A faster token rate can coexist with a longer wait for the first word, an incomplete response or a failed task.

| Question | Where to start | What to look for |
| --- | --- | --- |
| Did an update help? | Open the original run in Benchmarks and choose [Repeat this test](BENCHMARKS.md#repeat-this-test). | Inspect each change, its samples and any review flags. |
| Will this setup meet my deadline? | Open a local speed run and expand [Check performance targets](BENCHMARKS.md#check-performance-targets). | Check the fraction of replies meeting all requirements together, separately for each scenario. |
| Should I keep a particular change? | Before changing anything, open [Change plans](CHANGE-PLANS.md) from Latest results on Home. | Verify the intended change, missing evidence, extra differences and relative regressions before recording your decision. |
| Could one noisy run explain the result? | Select two to eight saved speed runs per setup and [compare groups of trials](BENCHMARKS.md#compare-groups-of-trials). | Inspect the pairs that disagree. Mixed results call for more evidence. |
| Do the same tasks keep failing? | Open a saved quality, tool or code check and [study repeated checks](BENCHMARKS.md#study-repeated-checks). | Separate recurring misses, inconsistent grades, unfinished work and failed requests. |
| How many coding agents can run together? | Use [How many coding agents?](MULTI-AGENT.md) with saved agent runs. | Check turn deadlines, fairness and failed requests at the actual concurrency you need. |
| Can I trust an estimate before downloading? | Review the evidence in [What runs on my PC](BUILDS.md) and the files in [Discover](MODEL-HUB.md). | Check the exact model, quantization, context, hardware placement and source coverage before extrapolating. |

## An example from a real repeat

We tested the same Qwen2.5 1.5B Instruct Q4_K_M model with one and two parallel slots. Each slot had 8,192 tokens of context. Thinking was off and the responses agreed. The first two runs were noisy. We repeated both configurations with the prompt cache disabled.

In the second pair all five short-chat requests on each setup started within 500 ms. None of the five 4K requests on either setup did. Every request met a more generous 12-second first-token deadline. These targets answer different questions about the same recordings.

The 4K performance changes fell inside the noise range. Short-chat responses differed in length, so comparing their decode speeds required review. The results support a short-chat deadline on that machine for these samples. They do not establish a faster slot configuration.

## Before acting on a result

- Keep the same weights, workload, thinking setting and machine. Record the slot count and which settings the engine actually reported. A matching model name alone cannot establish that two files are identical.
- Check [Hardware](BENCHMARKS.md#gpu-sampling) and close competing workloads when practical. Keep comparable warm-up and cache conditions on both sides.
- Open the underlying trials when the evidence disagrees. **Review** means the measurement needs inspection. Avoid treating it as a successful check.
- Use [the CLI](REPEAT-CLI.md) to check a script and inspect the JSON as well as its exit status. A saved decision never changes a server.
- Review the exact fields before sharing. Numeric reports can still reveal characteristics of your setup. See [local data and external requests](PRIVACY-AND-SAFETY.md).

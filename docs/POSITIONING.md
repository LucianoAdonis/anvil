# Did that change help my local model?

**Focus for 0.10.0.** Help people who already run a model on Windows or macOS decide which settings to keep. One test shows where they wait. Repeating it after a change can show whether it helped.

## Three audiences to test

| Audience | Reason to return | Value on one machine | Existing alternative |
| --- | --- | --- | --- |
| Newcomers | A new model or computer | [Estimated fit and a first chat](../README.md#your-first-local-chat) | [LM Studio](https://lmstudio.ai/docs/app/basics) offers discovery, chat and [memory estimates](https://lmstudio.ai/docs/cli/local-models/load). |
| People tuning a running model | Slower replies or an engine update | A before-and-after check with warnings about misleading comparisons | [llmfit](https://github.com/AlexsJones/llmfit/blob/main/docs/tui.md) combines estimates, local tests and community results. [LocalLlama](https://github.com/Seneku/LocalLlama) tunes llama.cpp profiles. |
| Coding-agent users | More simultaneous tasks | How long slow turns take as agents compete | [llm-bench](https://github.com/FlavienKlr/llm-bench/blob/main/README.md) tracks build changes and agent latency. |

[LM Studio’s API](https://lmstudio.ai/docs/developer/rest/chat) already reports first-token time and tokens per second. [UL Procyon](https://support.benchmarks.ul.com/support/solutions/articles/44002570744-how-is-the-procyon-ai-text-generation-benchmark-score-calculated-) scores both. [MLPerf Client](https://mlcommons.org/benchmarks/client/) tests PCs on defined models and agent workloads.

Lead with tuning. People can test their current setup, catch a misleading comparison and save a profile without scripting. Keep the first-chat guide and demonstrate parallel agents as a specialist use case. The reports below illustrate individual problems. Demand remains unproven.

The [bundled dataset](../data/builds.json) dated 2026-11-30 contains 46 reports. Four come from one reference PC. The other 42 cite 21 distinct URLs, and 31 leave context size unspecified. That is useful for finding configurations to try. It cannot establish a general hardware ranking. These counts exclude live submissions.

## A useful first run

An [Ollama user](https://github.com/ollama/ollama/issues/17631) reported faster generation after an update but a longer wait before speech could start.

1. In [Benchmarks](BENCHMARKS.md), check the running model and select **Speed suite → Quick**. Compare time to first token (**TTFT**) and writing speed (**Decode**) for short chat and a prompt of about 4K tokens. In Standard, the [reference PC](RESULTS-exia.md#a-qwen38-27b-fully-on-the-gpu) wrote near 72 tokens/s in both scenarios while the wait rose from 0.25 to 1.16 seconds.
2. Change one thing, such as the [llama.cpp build](ENGINE-VERSIONS.md). Open the baseline and choose [**Repeat this test**](BENCHMARKS.md#repeat-this-test). Confirm the same model file, hardware, context, slots and thinking before running.
3. [Compare](../crates/anvil-core/src/bench/report.rs) refuses different run types and mismatched requested or effective thinking. Missing observations fall back to the request. Other differences may only warn. Check the settings and repeat noisy runs before saving a [profile](OPTIMIZE.md). Automatic [tuning](TUNER.md) covers llama.cpp.

## Why two agents looked right until the next test

An [OpenCode user](https://github.com/anomalyco/opencode/issues/64096) reported long waits when agents competed for one slot. How many agents should share a local model?

For illustration, choose the highest count with **turn p95 under 10 seconds on every run and no errors or timeouts**. Turn p95 is the 95th percentile of successful turn times.

| Simulated agents | First run, total tokens/s | First p95 | Second p95 | Third p95 |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 50.4 | 4.7 s | 5.2 s | 5.1 s |
| 2 | 68.9 | 7.5 s | 17.8 s | 7.2 s |
| 4 | 74.8 | 12.4 s | 14.3 s | 13.9 s |

Four agents produced the most tokens per second. Two met the limit on the first try. **Only the single-agent setup passed all three runs.** Raise the limit to 15 seconds and four qualify.

The maintainer’s [morning](RESULTS-exia.md#a-qwen38-27b-fully-on-the-gpu) and [evening](RESULTS-exia.md#qwen38-27b-ud-q4_k_xl-thinking-off-and-on) tests on 2026-11-30 used Anvil CLI 0.3.0, Windows 11, an RTX 5090, Qwen3.8 27B UD-Q4_K_XL and llama.cpp b11541 with 65,536 context tokens and four slots. Thinking was requested and observed off. No errors or timeouts occurred. Only counts tested three times appear here.

**Try it locally.** Pick a limit first. In **Benchmarks → Multi-agent**, set Agents to `1,2,4`, Turns per agent to `8` and thinking to off. Start a fresh series of three runs with the same Anvil version, engine build, model, context and slots. Check observed thinking, errors and timeouts. Read **Turn p95** for each count. If none meet the limit, report that. Eight turns give a rough estimate and the [script](MULTI-AGENT.md) shares a system prompt across agents. Confirm with real work.

## Why choose the original project?

A fork can copy every feature. Earn repeat visits with a public record of what held up, what failed and which release fixed it.

- Use the [English](../site/blog/posts/2026-12-26-how-many-coding-agents.en.html) and [Spanish](../site/blog/posts/2026-12-26-how-many-coding-agents.es.html) case study as the first test of the [bilingual feed](FEED.md). For one maintainer, aim for one dated case per major method change. Link corrections from the original article.
- Link each [release](https://github.com/LucianoAdonis/anvil/releases) to its tag, [build workflow](../.github/workflows/release.yml) and platform signing status. The [Tauri updater](https://v2.tauri.app/plugin/updater/#signing-updates) verifies update signatures. Installer signing is separate. The [0.9.0 policy](https://github.com/LucianoAdonis/anvil/blob/v0.9.0/CODE_SIGNING_POLICY.md) lists Windows signing as pending.
- Send [replication reports to local-llm-benchmarks](https://github.com/LucianoAdonis/local-llm-benchmarks/issues/new?template=benchmark-submission.yml). Include public model ID, quant, hardware, builds, context, slots and both thinking states. Label each timing as client-measured or engine-reported. Use [separate tables for different protocol or workload versions](https://github.com/LucianoAdonis/local-llm-benchmarks/blob/main/CONTRIBUTING.md). [Anvil exports](BENCHMARKS.md#llmbench-files) retain Anvil’s workload even in llmbench format.
- Keep [app bugs](https://github.com/LucianoAdonis/anvil/issues/new?template=bug_report.yml), [fixtures and fixes](../CONTRIBUTING.md) here. Omit prompts, secrets, paths and server addresses from public reports. Credit contributors and link regression tests.
- [Local tests](PRIVACY-AND-SAFETY.md) need no account or upload. Distinguish [estimates](SIMULATOR.md), maintainer measurements and [community reports](COMMUNITY.md). Anyone can edit figures in a [card link](BENCHMARKS.md#share-a-result-as-a-card).

## What would change the plan?

Use voluntary sessions and follow-ups. These thresholds are proposals.

1. If fewer than seven of ten local model users can distinguish first-token delay from writing speed unaided after Quick, simplify the result.
2. Watch whether people use **Repeat this test** to keep or reject a change within 14 days. If fewer than four of ten do, ask when they last had to make that decision and where the repeat flow got in the way.
3. Give six local coding-agent users the worked example. If at least four validate a concurrency choice against real work within 14 days, test a dedicated entry point. Otherwise keep the guide.
4. Ask five readers to check a claim against the official example. If fewer than four can find the engine build and the run that changed the answer, improve the source links before expanding rankings.

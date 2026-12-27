# The Optimize page

The **Optimizer** recommends engine settings for a goal on this machine. **Prompt builder** writes a prompt about your setup. **Response checks** evaluates replies you supply without contacting a model.

![Optimizer, light theme](screenshots/optimize-light.png)

## Optimizer

Optimize opens with Plain chat unless another page supplies a goal. You can also choose several subagents, a coding agent, batch JSON extraction or long documents. Pick an engine, a model and, for a memory estimate, its GGUF file. Changing an input hides the previous recommendation while the new one is calculated. Anvil reads the file's header, your GPU and RAM, and recommends:

- **Parallel slots** and **context per slot**. The engine divides its total context among the slots, so the total KV budget is split N ways. Anvil starts from the goal's context (32K per agent, 64K for a coding agent, 128K for long documents), caps it at the model's trained context, and shrinks it only to the goal's floor.
- **KV cache type**: f16 when it fits, q8_0 before giving up context. q4_0 is never suggested.
- **Flash attention**, **GPU layers** or, for a mixture-of-experts model on llama.cpp, **expert offload** (`--n-cpu-moe N`, with the equivalent `-ot` pattern). When a model is split between GPU and RAM, the plan leaves 1.5 GiB more VRAM free than usual, because the fit estimate ran about 1.6 GB short on a split 95B model.
- **Batch sizes** on llama.cpp, **speculative decoding** (a draft model, MTP layers found in the header, or Strata's MTP drafting; off on llama.cpp when part of the model sits in RAM, where MTP made a 95B MoE 2.5 times slower and a DSpark draft model made DeepSeek V4.1 Flash about 9 times slower; the profile preview gives the same warning when you set it up by hand), **thinking**, **structured output** and **temperature**.
- The **estimated total memory** for the model and context. The GPU budget and any spill to host RAM are separate.

Every setting carries its evidence:

| Label | Meaning |
|---|---|
| Measured | From the reference PC: `local-llm-benchmarks` results of 2026-11-28 and [RESULTS-exia.md](RESULTS-exia.md) (2026-11-30). |
| Estimate | Computed from the GGUF header and your hardware. |
| Rule of thumb | Common practice, not measured here. |
| Default | The engine's own default, kept on purpose. |

The measured facts used: thinking off made an extraction job 4.2 times faster; LM Studio wrote 1.7 times more in total with 4 slots and enforced JSON schemas; Strata 0.2.21 gained nothing from parallel slots and did not enforce schemas; llama-server with 4 slots served four agents at 74.8 tok/s against 50.4 for one; with a MoE model's experts in RAM, `-b 4096 -ub 4096` read prompts 5.5 times faster and four agents shared about the throughput of one; the drive changed load time only.

**Pin recommendation** holds a plan in memory. Change the inputs to compare goals, files, requested thinking, parallel slots, context, draft settings and memory estimates. Turn off **Show differences only** to inspect matching settings. Check the GGUF selection before using the estimate. Ambiguous file names need a manual choice.

**Create profile** saves the recommendation as an ordinary profile. Load the model with this profile before testing. Choose **Refresh loaded models** to detect the current setup. **Verify with the multi-agent benchmark** checks the running endpoint, engine version, model identity, quantization and advertised context once more before starting the run at the listed [agent levels](MULTI-AGENT.md). A missing, ambiguous, hosted or unloaded target blocks the run. A name match cannot prove that the engine applied the profile. Check the resulting benchmark for observed thinking and reported slots.

For the subagent and coding goals the page also generates client configs for the same endpoint, built on the Integrations generator: Claude Code (the env block plus one `.claude/agents/<role>.md` file per agent, `model: inherit`) and OpenCode (the provider plus one `"mode": "subagent"` entry per agent).

### Tune on this PC

For llama.cpp with a model file picked, **Check it with real runs** runs the tuner: it starts llama-server once per candidate (drafting, the GPU/RAM split, batch sizes, KV cache, threads), measures each, and keeps only clear wins, then saves the winner as a profile. See [TUNER.md](TUNER.md).

## Prompt builder

![Prompt builder, dark theme](screenshots/prompt-builder-dark.png)

Seven templates: troubleshoot slow speed, choose a model for a task, tune settings for multiple agents, explain a benchmark result, plan an upgrade, write a system prompt for this model, review a config. Their dropdowns are filled from this machine (engines, their models, library files, profiles, saved results, hardware with its build tier, drives with measured speeds). Goals, tools, constraints, symptoms and budgets also accept your own options ("Add your own..."), kept in `~/Anvil/prompts.json`.

The Markdown preview filters common credential patterns, URLs, local address forms, the install ID when available, and user home directories. Automatically included profile flags are restricted to numeric and Boolean tuning options. **Omit setup details** removes the generated machine and profile details, model selection, engine selection, drives and configuration from the prompt. It keeps user-written text and the selected benchmark summary, excluding its engine and GPU details. Review the preview before copying. Free text can still contain private information.

Benchmark summaries distinguish requested and observed thinking, reported and assumed slots, local and imported measurements, failed or incomplete requests and available variation estimates. Code, tool and quality checks include aggregate outcomes only. The prompt leaves out raw validity notes, answers, source code, tool arguments and request errors.

**Review and revise** opens a freshly filtered copy of a saved prompt. Inspect and edit it before copying, or save a revision as another prompt. The newest 100 saved prompts live in `prompts.json`. Saving a revision requires a free spot so it cannot displace an older entry. The desktop applies additional filtering when storing them.

Code: `crates/anvil-core/src/optimize.rs`, `crates/anvil-core/src/prompts.rs`, `src/lib/prompts.ts`, `src/pages/Optimize.tsx`, `src/pages/OptimizePrompts.tsx`.

## Response checks

Open **Optimize → Response checks** to evaluate replies locally. Supply a baseline and a candidate for the same task, or just one reply. Use the same generation settings apart from the change you want to test. The app cannot verify how the replies were produced.

Use **Add rule** to combine up to twelve checks. Every check must pass. Text comparisons use literal, case-sensitive strings, including spaces and line breaks. The character limit counts Unicode code points. **Exact expected answer** uses a separate reference answer in each case. JSON checks accept a single object with no duplicate keys. JSON Pointer selects a nested field, for example `/items/0/name`. Write `~1` for a slash in a key and `~0` for a tilde. A present null value passes the existence check but fails a string check.

**Import cases** accepts up to 40 lines like these, with a 4 MiB limit and up to 32,768 characters per field.

```jsonl
{"baseline":"blue","candidate":"green","expected":"green"}
{"candidate":"red","expected":"red"}
```

Use null or omit a missing reply. A supplied empty or whitespace-only reply fails all checks. Import validates the whole list before offering to replace current cases. The app stores cases in memory while Optimize is open. Leaving Optimize or choosing **Clear replies** removes them from the view.

**Check responses** shows passes per supplied reply and changes for complete pairs. A gain means the baseline failed and the candidate passed. A loss means the reverse. Inspect individual rules and filter failures or changes to review the original case. A small local sample does not predict general model performance.

**Export recipe** previews reusable, versioned JSON rules. Rule text and field names can contain private information. Review before saving locally or copying. **Import recipe** loads a checked definition without changing the answers. **Export counts** produces Markdown with fixed check names and counts only. Neither export includes case inputs, expected answers or responses. The desktop uses `anvil-core::prompt_eval`. Development preview fixtures can be refreshed with `ANVIL_WRITE_FIXTURES=1 cargo test -p anvil-core prompt_eval::`.

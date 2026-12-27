# Your build: what to expect

The **Your build** page (and `anvil build` on the command line) answers three questions for the
machine Anvil runs on:

1. Which hardware tier is this PC, and what do people with that hardware run, how fast?
2. What is the most capable model that runs **fully on the GPU**, and the most capable one that
   runs with **part of it in system RAM** ("push your limits")?
3. What would the next tier up unlock?

- Data: `data/builds.json` (bundled with `include_str!`)
- Code: `crates/anvil-core/src/library/builds.rs` (pure, unit-tested)
- Command: `build_view(tier)`; CLI: `anvil build [--tier ID]`
- Measured on the reference PC: [RESULTS-exia.md](RESULTS-exia.md)

## Every speed is a community report

Each figure in `data/builds.json` was read in the linked source and is what that person reported
for their own setup: their GPU, RAM, engine build, flags, quant and test. None of it was measured
by Anvil, and the page labels every range "community report". Reports differ in method
(`llama-bench` pp512/tg128, pp2048, a chat in `llama-server`, an "about" in a guide), so read them
as ranges. Reports read only in a search snippet carry `verified: false`, show a "Snippet only"
badge and are never used for the speed ranges on the recommendations.

Collected on 2026-11-30 from llama.cpp GitHub discussions and issues (#15396 gpt-oss guide,
#15013 CUDA scoreboard, #15021 ROCm, #4167 Apple Silicon, #19480, #19890, #20757, #17936),
Hugging Face and blog benchmarks (zenn.dev, jeanfbrito.github.io, computingforgeeks.com,
inventivehq.com, omlx.ai, MacStories), the Framework and Level1Techs forums, and community
benchmark repos for Strix Halo (kyuz0, visorcraft). Reddit threads could not be fetched; the two
figures that came from Reddit search snippets are marked unverified. Sites that publish estimated
or impossible numbers (for example a 70B Q4 model "in 23 GB on one 3090") were left out.

### Gaps, kept as gaps

- No measured CPU-only run of a 100B-class model on a 128 GB dual-channel desktop was found. The
  CPU tiers cite a DDR4 desktop, a DDR5 laptop and, labelled as an upper bound, a 12-channel server.
- Few reports exist for the newest hub models (Qwen3.8, Nanbeige, GLM-5.3); the planner then falls
  back to other models set up the same way on the tier and says so.
- 8 GB cards: one modern offload figure, quoted second-hand by a blog.

## Tiers

| Tier | Matched when | Typical plan budget |
|---|---|---|
| `gpu-8gb`, `gpu-12gb`, `gpu-16gb`, `gpu-24gb`, `gpu-32gb` | One discrete GPU (the largest counts) | its VRAM, 32 to 64 GB RAM |
| `dual-48gb` | Two or more GPUs of 4 GB+ adding up to 40 GB or more | 48 GB VRAM, 64 GB RAM |
| `cpu-64gb`, `cpu-128gb` | No GPU with 4 GB or more | RAM only |
| `apple-16gb`, `apple-36gb`, `apple-64gb`, `apple-128gb` | An Apple GPU | about two thirds of RAM (up to 16 GB) or three quarters as GPU memory (the real limit is read on a Mac) |
| `strix-halo-128gb` | A Ryzen AI Max CPU or a Radeon 8050S/8060S | 96 GB GPU share of 128 GB |

Matching picks the tier of the same kind with the largest memory not above the machine's (5%
slack: a "32 GB" RTX 5090 reports 31.8 GiB). A machine below the smallest tier of its kind gets the
smallest with a "below" note; two small GPUs fall back to the single-GPU tiers by the larger card.
Within 10% of the tier's memory counts as an exact match. Each tier names the tier an upgrade leads
to (`next`).

## The planner

For this PC (or the typical machine of a tier you pick in "Show"), over the Model Hub
(`data/models.json`), using the same fit label as Discover (`catalog::fit_label`: file plus 20% in
VRAM is Fits, file within VRAM is Tight, within VRAM plus 70% of RAM is Offload):

- **Runs fully on the GPU**: models with a Fits or Tight quant; per model the largest Fits quant,
  else the largest Tight one.
- **With RAM offload**: models with no Fits or Tight quant but an Offload one; per model the
  largest quant within VRAM plus 60% of RAM (leaving room for the system and the context), else
  the smallest Offload quant.
- **Most capable** means the highest Artificial Analysis Intelligence Index score; models without
  a score rank after all scored ones, by total parameters. The index is the only capability
  measure the hub holds.
- **Expected speed**: verified reports of the same model on this tier; else of the same model on
  any tier, placed the same way (expert offload for a mixture-of-experts pick, whole GPU for a full
  fit, unified memory on Macs and Strix Halo, CPU on CPU tiers); else other models placed the same
  way on this tier, labelled a rough guide. The range is the lowest to highest reported decode
  speed, plus prefill where reported, with links.
- **Offload notes**: a mixture-of-experts pick gets the `--n-cpu-moe` advice and the share of the
  file that fits in GPU memory; a dense pick gets a warning that offloaded dense models run at low
  single digits.
- **Upgrade**: the plan for the `next` tier's typical machine and what changes.

On the reference PC (RTX 5090 32 GB, 128 GB RAM) the planner picks Nanbeige4.3 33B Q4_K_M (index
20.4) fully on the GPU and Qwen3.8 Flash Next UD-Q4_K_XL (index 28.5, 111 GB) with offload.

## Schema (version 1)

```jsonc
{
  "schema": 1, "version": "2026.11.30", "updated": "2026-11-30",
  "label": "community report", "note": "...",
  "tiers": [{
    "id": "gpu-24gb", "name": "24 GB GPU",
    "kind": "gpu",                 // gpu | multi_gpu | cpu | apple | apu
    "memory_gb": 24,               // VRAM (gpu, multi_gpu) or total memory (cpu, apple, apu)
    "typical": { "vram_gb": 24, "ram_gb": 64 },   // used when browsing the tier and for upgrades
    "examples": ["RTX 3090", "RTX 4090"],
    "summary": "...", "next": "gpu-32gb",
    "reports": [{
      "model": "gpt-oss-120b", "hub_id": "gpt-oss-120b",   // hub_id null when the hub lacks it
      "quant": "MXFP4", "context": null,
      "engine": "llama.cpp llama-server", "flags": "--n-cpu-moe 28",
      "placement": "moe_offload",  // gpu | moe_offload | layer_offload | cpu | unified
      "setup": "RTX 4090, Core i5-13400F, RAM not stated",  // the reporter's own words
      "decode_tps": 21.96, "prefill_tps": null, "test": "chat generation",
      "source_url": "https://...", "date": "2025-10-04",
      "verified": true, "note": "..."
    }],
    "caveats": [{ "text": "...", "source_url": "https://..." }]
  }]
}
```

`cargo test -p anvil-core library::builds` checks the file: schema, unique ids, valid `next`
links, an https source, date and positive speed on every report, hub ids that exist, no em dashes.

## Updating

1. Add a report only with a figure you read in the source, the reporter's exact setup, the URL
   and the date. Set `verified: false` when you could only read a snippet.
2. Bump `version` and `updated`; run the tests above.
3. A new tier needs a `kind`, `memory_gb`, a `typical` budget, at least one report and one caveat.

## Compare memory budgets

Open **Compare memory budgets** under the tier summary to use that tier as the starting point. Set an alternative GPU budget and total RAM in GiB. Use **Shared memory** for a GPU that takes its share from that same RAM. Reserve some memory for other work if needed. For example, a 16 GiB GPU share of a 32 GiB system, with 2 GiB reserved on the GPU and 4 GiB in RAM, leaves 14 GiB for GPU weights and 12 GiB for offload before applying the fit rules.

**Check model sizes** reads only the cached or bundled catalog. Filter to **Changed fit** to find which quants move between fit classes. On-disk size includes any lookup tables that stay on disk. The weights column excludes them. Vision projectors are optional and included only when the catalog lists one.

To size several models together, select one quant per model, up to four different models. The combined estimate adds all selected weights with the same projector policy. Changing a selection clears that combined result. Changing a memory field clears all estimates until you recalculate.

The size screen considers the GPU roomy when it accommodates the weights with 20% extra. The offload screen allows up to 70% of the remaining RAM. Extra GPU and extra RAM amounts describe alternative ways of fitting the weights. On shared memory the GPU share and total RAM must still be feasible together. If the engine uses a different placement, keeps additional buffers or requires a large KV cache, actual usage can differ. No model is launched, downloaded or changed.

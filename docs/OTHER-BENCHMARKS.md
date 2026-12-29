# Other benchmarks

**Measure > Other benchmarks** lists tests made by other people, grouped by the part they measure: local AI, GPU, memory, CPU, disk, stability and monitoring. It opens on the tools for your system. Every entry is a link to the project's own website. Anvil does not install or run these tools and does not read their results.

The list lives in `src/lib/otherBenchmarks.ts`.

## Adding or updating an entry

- Link the project's own page or repository, never a download mirror.
- Check the systems, the cost and any limits on that page, then update `OTHER_BENCHMARKS_CHECKED` once every entry has been checked again.
- Say what the test tells someone who runs models, not only what it scores.
- Use `caution` for what a person should know first: heat, SSD wear, results that are published, paid business use.
- Keep each group short. Add a tool when it answers a question the others do not.
- No logos: most of these brands need permission (see [TOOL-LOGOS.md](TOOL-LOGOS.md)).

## Left out on purpose

- AIDA64: a paid suite. Memory Latency Checker answers the same bandwidth question for free.
- nvbandwidth: has to be compiled with the CUDA Toolkit. OpenCL-Benchmark measures the PCIe link without it.
- TestMem5: we could not confirm an official website to link.
- CoreCycler: for per-core overclocking, too narrow for this list.
- Phoronix Test Suite: a framework for running other tests, and it installs them.

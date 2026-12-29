# Other benchmarks

**Measure > Other benchmarks** lists tests made by other people, grouped by the part they measure: local AI, GPU, memory, CPU, disk, stability and monitoring. It opens on the tools for your system. Every entry is a link to the project's own website. Anvil does not install or run these tools and does not read their results.

The list lives in `src/lib/otherBenchmarks.ts`.

Search matches names, makers, descriptions and other words people use, such as RAM for memory. Every word has to match. When a tool for another system matches, the page says so. **Search and jump** (Ctrl+K or Cmd+K) also finds each tool by name.

## Pictures

Each entry has a small picture. Where a screenshot may be shipped, it is a real one and opens larger. Otherwise it is a card Anvil draws with the project's GitHub address, or its website when it has no repository. All of it ships with the app, so opening the page contacts no one.

| File (`src/assets/previews/`) | Source |
| --- | --- |
| `kdiskmark.webp` | Taken by us on 29 December 2026: KDiskMark 3.1.3 (GPL-3.0) from the Ubuntu 24.04 package. |
| `memtest86plus.webp` | Taken by us on 29 December 2026: Memtest86+ 7.00 (GPL-2.0) from the Ubuntu 24.04 package, in a virtual machine. |
| `macmon.webp` | `macmon-v0.9.png` from the `assets` branch of [vladkens/macmon](https://github.com/vladkens/macmon), MIT, cropped and resized. The licence text is in the third-party notices. |

To add one, take your own screenshot of an open source tool, or use one whose licence covers the picture. Screenshots of commercial tools (3DMark, Geekbench, Cinebench and similar) need the owner's permission. Then set `shot` on the entry, add a row here and pin the file in `scripts/license-audit.mjs`.

## Adding or updating an entry

- Link the project's own page or repository, never a download mirror.
- Check the systems, the cost and any limits on that page, then update `OTHER_BENCHMARKS_CHECKED` once every entry has been checked again.
- Say what the test tells someone who runs models, not only what it scores.
- Use `caution` for what a person should know first: heat, SSD wear, results that are published, paid business use.
- Keep each group short. Add a tool when it answers a question the others do not.
- Add `keywords` people would type that the text does not already contain.
- No logos: most of these brands need permission (see [TOOL-LOGOS.md](TOOL-LOGOS.md)).

## Left out on purpose

- AIDA64: a paid suite. Memory Latency Checker answers the same bandwidth question for free.
- nvbandwidth: has to be compiled with the CUDA Toolkit. OpenCL-Benchmark measures the PCIe link without it.
- TestMem5: we could not confirm an official website to link.
- CoreCycler: for per-core overclocking, too narrow for this list.
- Phoronix Test Suite: a framework for running other tests, and it installs them.

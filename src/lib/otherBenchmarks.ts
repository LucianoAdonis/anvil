// Benchmarks and test tools made by other people, listed on the Other benchmarks page as links.
// Anvil never installs or runs them. Rules for the list: docs/OTHER-BENCHMARKS.md.
import type { AppInfo } from "./api";
import { msg, t } from "./i18n";

export type TestOs = AppInfo["os"];

export interface OtherBenchmark {
  id: string;
  name: string;
  maker: string;
  /** What it measures, and what that says about running models. */
  summary: string;
  /** What to know before running it. */
  caution?: string;
  os: TestOs[];
  cost: string;
  /** The project's own page, never a download mirror. */
  url: string;
  /** owner/name on GitHub, when the project keeps its code or releases there. */
  repo?: string;
  /** What the bundled screenshot shows. The file is src/assets/previews/<id>.webp. */
  shot?: string;
  /** Other words people search for. */
  keywords: string;
}

export interface OtherBenchmarkGroup {
  id: string;
  title: string;
  /** Why this part matters for local models. */
  why: string;
  tools: OtherBenchmark[];
}

/** When every link and fact below was last checked against the project's own page. */
export const OTHER_BENCHMARKS_CHECKED = "2026-12-29";

export const TEST_OS_LABEL: Record<TestOs, string> = { windows: "Windows", macos: "macOS", linux: "Linux" };

const ALL: TestOs[] = ["windows", "macos", "linux"];

export const OTHER_BENCHMARKS: OtherBenchmarkGroup[] = [
  {
    id: "ai",
    title: msg("Local AI"),
    why: msg("Check Anvil's numbers with a second tool, or compare with results other people published."),
    tools: [
      {
        id: "llama-bench", name: "llama-bench", maker: "llama.cpp",
        summary: msg("Prompt and generation speed of one GGUF file, without a server. Most llama.cpp speed figures posted online come from it."),
        os: ALL, cost: msg("Open source"),
        url: "https://github.com/ggml-org/llama.cpp/blob/master/tools/llama-bench/README.md",
        repo: "ggml-org/llama.cpp",
        keywords: "tokens per second gguf speed prompt processing",
      },
      {
        id: "aa-agentperf-local", name: "AA-AgentPerf-Local", maker: "Artificial Analysis",
        summary: msg("Replays recorded coding agent sessions against your server and times them. Shows how an agent will feel, which a short prompt does not."),
        caution: msg("A full run needs a 65,536-token context."),
        os: ALL, cost: msg("Open source"),
        url: "https://github.com/ArtificialAnalysis/aa-agentperf-local",
        repo: "ArtificialAnalysis/aa-agentperf-local",
        keywords: "agents coding long context",
      },
      {
        id: "mlperf-client", name: "MLPerf Client", maker: "MLCommons",
        summary: msg("The industry group's test for personal computers: first token time and tokens per second on fixed models, plus image generation."),
        caution: msg("Needs at least 200 GB of free disk space. Linux support is experimental."),
        os: ALL, cost: msg("Free##price"),
        url: "https://mlcommons.org/benchmarks/client",
        repo: "mlcommons/mlperf_client",
        keywords: "npu standard llm image",
      },
      {
        id: "localscore", name: "LocalScore", maker: "Mozilla Builders",
        summary: msg("One score from prompt speed, generation speed and first token time, with a public table of other people's hardware."),
        caution: msg("Uses one GPU only."),
        os: ALL, cost: msg("Open source"),
        url: "https://www.localscore.ai/",
        repo: "cjpais/LocalScore",
        keywords: "llamafile leaderboard compare community",
      },
      {
        id: "llama-benchy", name: "llama-benchy", maker: "eugr",
        summary: msg("Tables in the style of llama-bench for any OpenAI-compatible server, at several context lengths."),
        os: ALL, cost: msg("Open source"),
        url: "https://github.com/eugr/llama-benchy",
        repo: "eugr/llama-benchy",
        keywords: "vllm sglang ollama server api tokens per second",
      },
      {
        id: "geekbench-ai", name: "Geekbench AI", maker: "Primate Labs",
        summary: msg("Ten small AI tasks on the CPU, GPU or NPU. Useful for NPUs. It does not predict chat speed."),
        os: ALL, cost: msg("Free, paid Pro"),
        url: "https://www.geekbench.com/ai/",
        keywords: "npu neural ml score",
      },
    ],
  },
  {
    id: "gpu",
    title: "GPU",
    why: msg("GPU compute sets how fast a prompt is read. Its memory bandwidth sets how fast the reply is written."),
    tools: [
      {
        id: "opencl-benchmark", name: "OpenCL-Benchmark", maker: "ProjectPhysX",
        summary: msg("Compute speed per number format, memory bandwidth and PCIe bandwidth. The closest of these to what a model uses. Also runs on CPUs."),
        os: ALL, cost: msg("Free##price"),
        url: "https://github.com/ProjectPhysX/OpenCL-Benchmark",
        repo: "ProjectPhysX/OpenCL-Benchmark",
        keywords: "vram graphics card flops tflops pci express",
      },
      {
        id: "3dmark", name: "3DMark", maker: "UL Solutions",
        summary: msg("Game graphics scores with a very large base to compare with. Tells you if a card performs like others of its kind."),
        os: ["windows", "macos", "linux"], cost: msg("Free, paid extras"),
        url: "https://www.3dmark.com/",
        keywords: "graphics card games fps time spy steel nomad",
      },
      {
        id: "blender-benchmark", name: "Blender Benchmark", maker: "Blender",
        summary: msg("3D rendering speed on the CPU or one GPU, with open results for hundreds of thousands of runs."),
        os: ALL, cost: msg("Free##price"),
        url: "https://opendata.blender.org/",
        keywords: "graphics card render cycles",
      },
    ],
  },
  {
    id: "memory",
    title: msg("Memory"),
    why: msg("When part of a model runs from system memory, bandwidth usually limits the reply speed."),
    tools: [
      {
        id: "intel-mlc", name: "Memory Latency Checker", maker: "Intel",
        summary: msg("Peak memory bandwidth and latency from the command line. A low figure can mean one memory channel is empty or XMP or EXPO is off."),
        os: ["windows", "linux"], cost: msg("Free##price"),
        url: "https://www.intel.com/content/www/us/en/developer/articles/tool/intelr-memory-latency-checker.html",
        keywords: "mlc ram ddr5 ddr4 dual channel amd ryzen",
      },
      {
        id: "stream", name: "STREAM", maker: "John McCalpin",
        summary: msg("The classic sustained memory bandwidth test, with decades of published results."),
        caution: msg("Distributed as source code to compile."),
        os: ["macos", "linux"], cost: msg("Free##price"),
        url: "https://www.cs.virginia.edu/stream/",
        keywords: "ram ddr5 unified memory triad",
      },
      {
        id: "amorphousmemorymark", name: "AmorphousMemoryMark", maker: "Katsura Shareware",
        summary: msg("Memory read and write speed in GB/s, in a small Mac app."),
        caution: msg("Last updated in 2022. It measures the CPU's share, which can be below what the GPU reaches."),
        os: ["macos"], cost: msg("Open source"),
        url: "https://katsurashareware.com/amorphousmemorymark/",
        repo: "hkatsura/AmorphousMemoryMark",
        keywords: "ram unified memory apple silicon",
      },
    ],
  },
  {
    id: "cpu",
    title: "CPU",
    why: msg("Matters most when a model, or part of it, runs without a GPU."),
    tools: [
      {
        id: "cinebench", name: "Cinebench 2026", maker: "Maxon",
        summary: msg("3D rendering on the CPU or the GPU. A quick check that cooling and power settings are right."),
        os: ["windows", "macos"], cost: msg("Free##price"),
        url: "https://www.maxon.net/en/cinebench",
        keywords: "processor cores render",
      },
      {
        id: "geekbench", name: "Geekbench 7", maker: "Primate Labs",
        summary: msg("Short everyday tasks on one core, on all cores and on the GPU. Easy to compare across computers and phones."),
        caution: msg("The free edition saves your result to the Geekbench website. Geekbench 6 scores do not compare."),
        os: ALL, cost: msg("Free, paid Pro"),
        url: "https://www.geekbench.com/",
        keywords: "processor single core multi core score opencl metal vulkan cuda",
      },
      {
        id: "y-cruncher", name: "y-cruncher", maker: "Alexander Yee",
        summary: msg("Computes Pi with every core. Limited by memory bandwidth on most desktops, as models on a CPU are."),
        os: ["windows", "linux"], cost: msg("Free##price"),
        url: "https://www.numberworld.org/y-cruncher/",
        repo: "Mysticial/y-cruncher",
        keywords: "processor pi ram stress",
      },
    ],
  },
  {
    id: "disk",
    title: msg("Disk"),
    why: msg("Read speed decides how long a model takes to load. It rarely changes the speed of a reply."),
    tools: [
      {
        id: "crystaldiskmark", name: "CrystalDiskMark", maker: "Crystal Dew World",
        summary: msg("Read and write speed of a drive. The sequential read figure is the one that matters for loading models."),
        caution: msg("Each run writes test data, which adds wear to an SSD."),
        os: ["windows"], cost: msg("Free##price"),
        url: "https://crystalmark.info/en/software/crystaldiskmark/",
        repo: "hiyohiyo/CrystalDiskMark",
        keywords: "ssd nvme hard drive storage load time",
      },
      {
        id: "amorphousdiskmark", name: "AmorphousDiskMark", maker: "Katsura Shareware",
        summary: msg("The same kind of drive test for Mac, including external drives."),
        caution: msg("Each run writes test data, which adds wear to an SSD."),
        os: ["macos"], cost: msg("Open source"),
        url: "https://katsurashareware.com/amorphousdiskmark/",
        repo: "hkatsura/AmorphousDiskMark",
        keywords: "ssd nvme hard drive storage load time",
      },
      {
        id: "kdiskmark", name: "KDiskMark", maker: "Jon Magon",
        summary: msg("The same kind of drive test for Linux, built on fio."),
        caution: msg("Each run writes test data, which adds wear to an SSD."),
        os: ["linux"], cost: msg("Open source"),
        url: "https://github.com/JonMagon/KDiskMark",
        repo: "JonMagon/KDiskMark",
        shot: msg("KDiskMark 3.1.3 on Linux, before a run."),
        keywords: "ssd nvme hard drive storage load time",
      },
    ],
  },
  {
    id: "stability",
    title: msg("Stability"),
    why: msg("Crashes or nonsense replies can come from unstable memory or an overclock. These look for errors, not speed."),
    tools: [
      {
        id: "memtest86plus", name: "Memtest86+", maker: "Memtest86+ team",
        summary: msg("Finds faulty system memory. Starts from a USB drive, outside the operating system."),
        caution: msg("Erases the USB drive it is written to. You may have to turn off Secure Boot."),
        os: ["windows", "linux"], cost: msg("Open source"),
        url: "https://memtest.org/",
        repo: "memtest86plus/memtest86plus",
        shot: msg("Memtest86+ 7.00 testing a virtual machine."),
        keywords: "ram ddr5 ddr4 errors faulty crash blue screen bsod",
      },
      {
        id: "memtest-vulkan", name: "memtest_vulkan", maker: "GpuZelenograd",
        summary: msg("Finds errors in GPU memory and shows its bandwidth. Let it run for at least 6 minutes."),
        os: ["windows", "linux"], cost: msg("Open source"),
        url: "https://github.com/GpuZelenograd/memtest_vulkan",
        repo: "GpuZelenograd/memtest_vulkan",
        keywords: "vram graphics card errors faulty crash artifacts overclock",
      },
      {
        id: "occt", name: "OCCT", maker: "OCBASE",
        summary: msg("Stability tests with temperatures and voltages in one app."),
        caution: msg("Makes the computer run hot. Business use needs a paid edition."),
        os: ["windows", "linux"], cost: msg("Free for personal use"),
        url: "https://www.ocbase.com/download-personal",
        keywords: "stress test burn in cpu gpu ram vram power supply psu crash overclock",
      },
      {
        id: "furmark", name: "FurMark 2", maker: "Geeks3D",
        summary: msg("Heavy, constant GPU load, to check cooling and power."),
        caution: msg("Makes the GPU run hot. Watch the temperature and stop if it keeps climbing."),
        os: ["windows", "linux"], cost: msg("Free##price"),
        url: "https://geeks3d.com/furmark/",
        keywords: "stress test burn in graphics card heat temperature throttling",
      },
      {
        id: "prime95", name: "Prime95", maker: "GIMPS",
        summary: msg("Heavy, constant CPU and memory load that checks its own answers. Choose Just Stress Testing when it starts."),
        caution: msg("Makes the CPU run hot."),
        os: ["windows", "linux"], cost: msg("Free##price"),
        url: "https://www.mersenne.org/download/",
        keywords: "stress test burn in processor torture heat crash overclock mprime",
      },
    ],
  },
  {
    id: "monitoring",
    title: msg("Watch while you test"),
    why: msg("Temperature, clock and power readings show whether a computer slows down during a long run."),
    tools: [
      {
        id: "hwinfo", name: "HWiNFO", maker: "REALiX",
        summary: msg("Every sensor in a PC, with logging to a file."),
        caution: msg("Business use needs a paid licence."),
        os: ["windows"], cost: msg("Free for personal use"),
        url: "https://www.hwinfo.com/",
        keywords: "temperature sensors watts fan clock throttling monitor",
      },
      {
        id: "nvtop", name: "nvtop", maker: "Maxime Schmitt",
        summary: msg("GPU load, memory, temperature and power in a terminal, for NVIDIA, AMD and Intel cards."),
        os: ["linux"], cost: msg("Open source"),
        url: "https://github.com/Syllo/nvtop",
        repo: "Syllo/nvtop",
        keywords: "vram usage monitor graphics card watts",
      },
      {
        id: "macmon", name: "macmon", maker: "vladkens",
        summary: msg("CPU, GPU and memory use, power and temperature of an Apple Silicon Mac in a terminal, without sudo."),
        os: ["macos"], cost: msg("Open source"),
        url: "https://github.com/vladkens/macmon",
        repo: "vladkens/macmon",
        shot: msg("macmon 0.9.0 on an Apple M2. Screenshot by vladkens, MIT licence."),
        keywords: "ram usage monitor watts throttling apple silicon",
      },
    ],
  },
];

/** 0 = no match. A name beats the maker or another search word, which beat the description. */
function score(tool: OtherBenchmark, group: OtherBenchmarkGroup, words: string[]): number {
  const name = tool.name.toLowerCase();
  const known = [tool.maker, tool.repo ?? "", tool.keywords, group.title, t(group.title)].join(" ").toLowerCase();
  const rest = [tool.summary, tool.caution ?? "", tool.cost.replace("##price", ""), t(tool.summary), t(tool.caution ?? ""), t(tool.cost), ...tool.os.map((o) => TEST_OS_LABEL[o])].join(" ").toLowerCase();
  let total = 0;
  for (const w of words) {
    // Short words match from the start of a word: "ram" must not find "program".
    const has = (text: string) => (w.length > 3 ? text.includes(w) : ` ${text.replace(/[^a-z0-9+]+/g, " ")}`.includes(` ${w}`));
    const s = name.startsWith(w) ? 8 : has(name) ? 6 : has(known) ? 3 : has(rest) ? 1 : 0;
    if (!s) return 0;
    total += s;
  }
  return total;
}

/**
 * The groups with only the tools that run on `os` and match every word of `query`. A group left
 * empty is dropped. With a query, the best match comes first, inside its group and between groups.
 */
export function benchmarksFor(os: TestOs | "all", query = ""): OtherBenchmarkGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (os === "all" && words.length === 0) return OTHER_BENCHMARKS;
  return OTHER_BENCHMARKS
    .map((g) => {
      const hits = g.tools
        .filter((item) => os === "all" || item.os.includes(os))
        .map((item) => ({ t: item, s: words.length ? score(item, g, words) : 1 }))
        .filter((h) => h.s > 0)
        .sort((a, b) => b.s - a.s);
      return { group: { ...g, tools: hits.map((h) => h.t) }, best: hits[0]?.s ?? 0 };
    })
    .filter((g) => g.best > 0)
    .sort((a, b) => b.best - a.best)
    .map((g) => g.group);
}

export const countTools = (groups: OtherBenchmarkGroup[]) => groups.reduce((n, g) => n + g.tools.length, 0);

/** Opens the page on one tool, whatever system it is for (from the command palette). */
export const toolIntent = (id: string) => `tool:${id}`;

export function toolFromIntent(intent: string | null): OtherBenchmark | null {
  const id = intent?.startsWith("tool:") ? intent.slice(5) : null;
  return OTHER_BENCHMARKS.flatMap((g) => g.tools).find((item) => item.id === id) ?? null;
}

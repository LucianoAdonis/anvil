// Benchmarks and test tools made by other people, listed on the Other benchmarks page as links.
// Anvil never installs or runs them. Rules for the list: docs/OTHER-BENCHMARKS.md.
import type { AppInfo } from "./api";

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
    title: "Local AI",
    why: "Check Anvil's numbers with a second tool, or compare with results other people published.",
    tools: [
      {
        id: "llama-bench", name: "llama-bench", maker: "llama.cpp",
        summary: "Prompt and generation speed of one GGUF file, without a server. Most llama.cpp speed figures posted online come from it.",
        os: ALL, cost: "Open source",
        url: "https://github.com/ggml-org/llama.cpp/blob/master/tools/llama-bench/README.md",
      },
      {
        id: "aa-agentperf-local", name: "AA-AgentPerf-Local", maker: "Artificial Analysis",
        summary: "Replays recorded coding agent sessions against your server and times them. Shows how an agent will feel, which a short prompt does not.",
        caution: "A full run needs a 65,536-token context.",
        os: ALL, cost: "Open source",
        url: "https://github.com/ArtificialAnalysis/aa-agentperf-local",
      },
      {
        id: "mlperf-client", name: "MLPerf Client", maker: "MLCommons",
        summary: "The industry group's test for personal computers: first token time and tokens per second on fixed models, plus image generation.",
        caution: "Needs at least 200 GB of free disk space. Linux support is experimental.",
        os: ALL, cost: "Free",
        url: "https://mlcommons.org/benchmarks/client",
      },
      {
        id: "localscore", name: "LocalScore", maker: "Mozilla Builders",
        summary: "One score from prompt speed, generation speed and first token time, with a public table of other people's hardware.",
        caution: "Uses one GPU only.",
        os: ALL, cost: "Open source",
        url: "https://www.localscore.ai/",
      },
      {
        id: "llama-benchy", name: "llama-benchy", maker: "eugr",
        summary: "Tables in the style of llama-bench for any OpenAI-compatible server, at several context lengths.",
        os: ALL, cost: "Open source",
        url: "https://github.com/eugr/llama-benchy",
      },
      {
        id: "geekbench-ai", name: "Geekbench AI", maker: "Primate Labs",
        summary: "Ten small AI tasks on the CPU, GPU or NPU. Useful for NPUs. It does not predict chat speed.",
        os: ALL, cost: "Free, paid Pro",
        url: "https://www.geekbench.com/ai/",
      },
    ],
  },
  {
    id: "gpu",
    title: "GPU",
    why: "GPU compute sets how fast a prompt is read. Its memory bandwidth sets how fast the reply is written.",
    tools: [
      {
        id: "opencl-benchmark", name: "OpenCL-Benchmark", maker: "ProjectPhysX",
        summary: "Compute speed per number format, memory bandwidth and PCIe bandwidth. The closest of these to what a model uses. Also runs on CPUs.",
        os: ALL, cost: "Free",
        url: "https://github.com/ProjectPhysX/OpenCL-Benchmark",
      },
      {
        id: "3dmark", name: "3DMark", maker: "UL Solutions",
        summary: "Game graphics scores with a very large base to compare with. Tells you if a card performs like others of its kind.",
        os: ["windows", "macos", "linux"], cost: "Free, paid extras",
        url: "https://www.3dmark.com/",
      },
      {
        id: "blender-benchmark", name: "Blender Benchmark", maker: "Blender",
        summary: "3D rendering speed on the CPU or one GPU, with open results for hundreds of thousands of runs.",
        os: ALL, cost: "Free",
        url: "https://opendata.blender.org/",
      },
    ],
  },
  {
    id: "memory",
    title: "Memory",
    why: "When part of a model runs from system memory, bandwidth usually limits the reply speed.",
    tools: [
      {
        id: "intel-mlc", name: "Memory Latency Checker", maker: "Intel",
        summary: "Peak memory bandwidth and latency from the command line. A low figure can mean one memory channel is empty or XMP or EXPO is off.",
        os: ["windows", "linux"], cost: "Free",
        url: "https://www.intel.com/content/www/us/en/developer/articles/tool/intelr-memory-latency-checker.html",
      },
      {
        id: "stream", name: "STREAM", maker: "John McCalpin",
        summary: "The classic sustained memory bandwidth test, with decades of published results.",
        caution: "Distributed as source code to compile.",
        os: ["macos", "linux"], cost: "Free",
        url: "https://www.cs.virginia.edu/stream/",
      },
      {
        id: "amorphousmemorymark", name: "AmorphousMemoryMark", maker: "Katsura Shareware",
        summary: "Memory read and write speed in GB/s, in a small Mac app.",
        caution: "Last updated in 2022. It measures the CPU's share, which can be below what the GPU reaches.",
        os: ["macos"], cost: "Open source",
        url: "https://katsurashareware.com/amorphousmemorymark/",
      },
    ],
  },
  {
    id: "cpu",
    title: "CPU",
    why: "Matters most when a model, or part of it, runs without a GPU.",
    tools: [
      {
        id: "cinebench", name: "Cinebench 2026", maker: "Maxon",
        summary: "3D rendering on the CPU or the GPU. A quick check that cooling and power settings are right.",
        os: ["windows", "macos"], cost: "Free",
        url: "https://www.maxon.net/en/cinebench",
      },
      {
        id: "geekbench", name: "Geekbench 7", maker: "Primate Labs",
        summary: "Short everyday tasks on one core, on all cores and on the GPU. Easy to compare across computers and phones.",
        caution: "The free edition saves your result to the Geekbench website. Geekbench 6 scores do not compare.",
        os: ALL, cost: "Free, paid Pro",
        url: "https://www.geekbench.com/",
      },
      {
        id: "y-cruncher", name: "y-cruncher", maker: "Alexander Yee",
        summary: "Computes Pi with every core. Limited by memory bandwidth on most desktops, as models on a CPU are.",
        os: ["windows", "linux"], cost: "Free",
        url: "https://www.numberworld.org/y-cruncher/",
      },
    ],
  },
  {
    id: "disk",
    title: "Disk",
    why: "Read speed decides how long a model takes to load. It rarely changes the speed of a reply.",
    tools: [
      {
        id: "crystaldiskmark", name: "CrystalDiskMark", maker: "Crystal Dew World",
        summary: "Read and write speed of a drive. The sequential read figure is the one that matters for loading models.",
        caution: "Each run writes test data, which adds wear to an SSD.",
        os: ["windows"], cost: "Free",
        url: "https://crystalmark.info/en/software/crystaldiskmark/",
      },
      {
        id: "amorphousdiskmark", name: "AmorphousDiskMark", maker: "Katsura Shareware",
        summary: "The same kind of drive test for Mac, including external drives.",
        caution: "Each run writes test data, which adds wear to an SSD.",
        os: ["macos"], cost: "Open source",
        url: "https://katsurashareware.com/amorphousdiskmark/",
      },
      {
        id: "kdiskmark", name: "KDiskMark", maker: "Jon Magon",
        summary: "The same kind of drive test for Linux, built on fio.",
        caution: "Each run writes test data, which adds wear to an SSD.",
        os: ["linux"], cost: "Open source",
        url: "https://github.com/JonMagon/KDiskMark",
      },
    ],
  },
  {
    id: "stability",
    title: "Stability",
    why: "Crashes or nonsense replies can come from unstable memory or an overclock. These look for errors, not speed.",
    tools: [
      {
        id: "memtest86plus", name: "Memtest86+", maker: "Memtest86+ team",
        summary: "Finds faulty system memory. Starts from a USB drive, outside the operating system.",
        caution: "Erases the USB drive it is written to. You may have to turn off Secure Boot.",
        os: ["windows", "linux"], cost: "Open source",
        url: "https://memtest.org/",
      },
      {
        id: "memtest-vulkan", name: "memtest_vulkan", maker: "GpuZelenograd",
        summary: "Finds errors in GPU memory and shows its bandwidth. Let it run for at least 6 minutes.",
        os: ["windows", "linux"], cost: "Open source",
        url: "https://github.com/GpuZelenograd/memtest_vulkan",
      },
      {
        id: "occt", name: "OCCT", maker: "OCBASE",
        summary: "Stability tests with temperatures and voltages in one app.",
        caution: "Makes the computer run hot. Business use needs a paid edition.",
        os: ["windows", "linux"], cost: "Free for personal use",
        url: "https://www.ocbase.com/download-personal",
      },
      {
        id: "furmark", name: "FurMark 2", maker: "Geeks3D",
        summary: "Heavy, constant GPU load, to check cooling and power.",
        caution: "Makes the GPU run hot. Watch the temperature and stop if it keeps climbing.",
        os: ["windows", "linux"], cost: "Free",
        url: "https://geeks3d.com/furmark/",
      },
      {
        id: "prime95", name: "Prime95", maker: "GIMPS",
        summary: "Heavy, constant CPU and memory load that checks its own answers. Choose Just Stress Testing when it starts.",
        caution: "Makes the CPU run hot.",
        os: ["windows", "linux"], cost: "Free",
        url: "https://www.mersenne.org/download/",
      },
    ],
  },
  {
    id: "monitoring",
    title: "Watch while you test",
    why: "Temperature, clock and power readings show whether a computer slows down during a long run.",
    tools: [
      {
        id: "hwinfo", name: "HWiNFO", maker: "REALiX",
        summary: "Every sensor in a PC, with logging to a file.",
        caution: "Business use needs a paid licence.",
        os: ["windows"], cost: "Free for personal use",
        url: "https://www.hwinfo.com/",
      },
      {
        id: "nvtop", name: "nvtop", maker: "Maxime Schmitt",
        summary: "GPU load, memory, temperature and power in a terminal, for NVIDIA, AMD and Intel cards.",
        os: ["linux"], cost: "Open source",
        url: "https://github.com/Syllo/nvtop",
      },
      {
        id: "macmon", name: "macmon", maker: "vladkens",
        summary: "CPU, GPU and memory use, power and temperature of an Apple Silicon Mac in a terminal, without sudo.",
        os: ["macos"], cost: "Open source",
        url: "https://github.com/vladkens/macmon",
      },
    ],
  },
];

/** The groups with only the tools that run on `os`. A group left empty is dropped. */
export function benchmarksFor(os: TestOs | "all"): OtherBenchmarkGroup[] {
  if (os === "all") return OTHER_BENCHMARKS;
  return OTHER_BENCHMARKS
    .map((g) => ({ ...g, tools: g.tools.filter((t) => t.os.includes(os)) }))
    .filter((g) => g.tools.length > 0);
}

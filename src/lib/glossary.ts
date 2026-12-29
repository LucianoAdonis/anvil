// Plain-language explanations for the words local LLM tools use. One entry per idea; `aka` lists
// the other names people use for it, so search finds "backend" as well as "engine". HelpTips
// next to settings show `short` and link to the full entry on the Glossary page.

import { glossaryWords, msg } from "./i18n";

export type GlossaryCategory = "basics" | "memory" | "speed" | "settings" | "anvil";

export const GLOSSARY_CATEGORIES: { id: GlossaryCategory; label: string }[] = [
  { id: "basics", label: msg("Basics") },
  { id: "memory", label: msg("Memory") },
  { id: "speed", label: msg("Speed") },
  { id: "settings", label: msg("Settings") },
  { id: "anvil", label: msg("In Anvil") },
];

export interface GlossaryEntry {
  id: string;
  term: string;
  aka?: string[];
  category: GlossaryCategory;
  /** One or two sentences, shown in HelpTips. */
  short: string;
  /** The longer explanation, one paragraph per item. */
  body: string[];
  /** A concrete example or rule of thumb. */
  example?: string;
  related?: string[];
}

export const GLOSSARY: GlossaryEntry[] = [
  {
    id: "engine",
    term: "Engine",
    aka: ["runtime", "backend", "inference server", "loader", "server"],
    category: "basics",
    short: "The program that loads a model file into memory and answers requests over HTTP. llama.cpp, LM Studio, Ollama and KoboldCpp are engines.",
    body: [
      "A model file on its own does nothing. An engine reads it into memory, runs it on your GPU or CPU, and serves an API that chat apps and tools talk to.",
      "Other apps call it a runtime (LM Studio), a backend (LocalAI), an inference server (vLLM, SGLang) or a loader (text-generation-webui); it is the same thing. Most engines speak the OpenAI API, so the same app can use any of them.",
      "Engines differ in speed, in which settings they expose, and in how they store models. Anvil installs and starts some engines itself (from their official source, with profiles), and connects to the others when they are running.",
    ],
    example: "llama.cpp is configured entirely with command-line flags. LM Studio adds a friendly app on top of the same core. Ollama is one command to pull and run.",
    related: ["model", "openai-api", "profile"],
  },
  {
    id: "model",
    term: "Model",
    aka: ["weights", "LLM", "checkpoint"],
    category: "basics",
    short: "The file with the trained network. Its size in parameters (for example 8B) decides how smart it can be and how much memory it needs.",
    body: [
      "A model is a large file of numbers (weights). The engine runs it; the model decides what it knows and how well it reasons.",
      "Names usually include the family, the size and the variant: Qwen3.6-35B-A3B-Instruct is the Qwen 3.6 family, 35 billion parameters, 3 billion active per token, tuned to follow instructions.",
    ],
    related: ["parameters", "gguf", "quantization", "moe"],
  },
  {
    id: "parameters",
    term: "Parameters (B)",
    aka: ["params", "model size", "7B", "70B"],
    category: "basics",
    short: "How many numbers the model has, in billions. More parameters usually means smarter, slower and more memory.",
    body: [
      "8B means 8 billion parameters. At full 16-bit precision each one takes 2 bytes, so an 8B model is about 16 GB. Quantized to about 4.5 bits it is about 5 GB.",
      "A quick estimate of the file size: parameters in billions times bits per weight, divided by 8, gives gigabytes.",
    ],
    example: "8B at Q4_K_M: 8 x 4.8 / 8 = about 4.8 GB.",
    related: ["quantization", "moe"],
  },
  {
    id: "gguf",
    term: "GGUF",
    aka: ["model file", ".gguf"],
    category: "basics",
    short: "The single-file model format llama.cpp, LM Studio and Ollama read. It holds the weights plus the settings the model needs.",
    body: [
      "A GGUF file carries the weights, the tokenizer, the chat template and facts like the trained context length. Anvil reads those headers to estimate memory before you load anything.",
      "Large models are sometimes split into parts (-00001-of-00003.gguf). Keep all parts in one folder. Vision models come with an extra mmproj file.",
    ],
    related: ["quantization", "mmproj", "chat-template"],
  },
  {
    id: "quantization",
    term: "Quantization",
    aka: ["quant", "Q4_K_M", "Q8_0", "bits per weight", "bpw", "IQ4_XS"],
    category: "memory",
    short: "Storing the weights with fewer bits so the model is smaller and faster. Q4_K_M is a common balance; Q8_0 is close to the original.",
    body: [
      "The number after Q is roughly the bits per weight. Lower means smaller and faster but a little less accurate. K and I quants (Q4_K_M, IQ4_XS) are smarter about which parts keep more precision.",
      "Rules of thumb: Q8_0 is nearly lossless; Q5 and Q4_K_M lose little for chat; below Q4 quality drops faster, more so for small models. A bigger model at Q4 often beats a smaller one at Q8.",
      "UD or dynamic quants (from Unsloth and others) keep sensitive layers at higher precision for the same size.",
    ],
    example: "A 35B model: about 70 GB at 16-bit, 37 GB at Q8_0, 21 GB at Q4_K_M.",
    related: ["parameters", "vram", "kv-cache-quant"],
  },
  {
    id: "context",
    term: "Context length",
    aka: ["context window", "ctx", "n_ctx", "-c", "num_ctx"],
    category: "memory",
    short: "How many tokens the model can see at once: your messages, its replies, files and tool output. Longer context needs more memory.",
    body: [
      "Everything in a conversation counts toward the context. When it is full, the engine drops or refuses the oldest part, and some engines do it silently.",
      "The model has a trained maximum (in its GGUF), but the engine only reserves what you ask for. Memory for the KV cache grows with the context you set, so asking for 128K on a small GPU can push the model out of VRAM.",
      "In Anvil the context is per slot. With 4 parallel slots and 32K each, the engine reserves 128K in total.",
    ],
    example: "Coding agents want 32K to 64K. Simple chat is fine at 8K.",
    related: ["kv-cache", "parallel", "tokens"],
  },
  {
    id: "kv-cache",
    term: "KV cache",
    aka: ["key-value cache", "attention cache"],
    category: "memory",
    short: "Memory the engine keeps for every token in the context so it does not recompute them. It grows with context length and slots.",
    body: [
      "For each token in the context the model stores keys and values for every layer. That store is the KV cache, and it lives next to the weights, usually in VRAM.",
      "Its size depends on the model's design: models with grouped-query or hybrid attention need far less per token. Anvil's fit estimate reads the numbers from the GGUF.",
    ],
    related: ["context", "kv-cache-quant", "vram"],
  },
  {
    id: "kv-cache-quant",
    term: "KV cache type",
    aka: ["cache type", "-ctk", "-ctv", "q8_0 cache", "KV quantization"],
    category: "settings",
    short: "Stores the KV cache at lower precision. q8_0 halves its memory with a loss that is hard to measure; q4_0 saves more but can hurt long-context answers.",
    body: [
      "f16 is the default. q8_0 is a safe saving for most models. q4_0 is a last resort when you need a long context on a small GPU.",
      "llama.cpp needs flash attention for a quantized V cache on most builds.",
    ],
    related: ["kv-cache", "flash-attention"],
  },
  {
    id: "vram",
    term: "VRAM and RAM",
    aka: ["GPU memory", "system memory", "video memory", "shared GPU memory"],
    category: "memory",
    short: "VRAM is the memory on the graphics card and is fast. RAM is the computer's main memory and is much slower for running a model.",
    body: [
      "A model runs fastest when the weights and the KV cache fit entirely in VRAM. If they do not, part of the model stays in RAM and the CPU or the PCIe bus slows everything down, often by 3 to 10 times.",
      "On Windows the GPU can quietly borrow RAM ('shared GPU memory'). Nothing errors, it just gets slow. Anvil flags VRAM near full during benchmarks for this reason.",
      "Leave 1 to 2 GB of VRAM free for the desktop and other apps.",
    ],
    related: ["offload", "unified-memory", "quantization"],
  },
  {
    id: "unified-memory",
    term: "Unified memory",
    aka: ["Apple Silicon memory", "shared memory"],
    category: "memory",
    short: "On Apple Silicon and some laptops the CPU and GPU share one pool. By default macOS lets the GPU use about 75% of it.",
    body: [
      "A Mac with 64 GB can usually give about 48 GB to the model. Anvil uses that share for its fit estimate.",
    ],
    related: ["vram"],
  },
  {
    id: "offload",
    term: "GPU offload",
    aka: ["GPU layers", "-ngl", "n_gpu_layers", "partial offload", "CPU offload"],
    category: "settings",
    short: "How many of the model's layers go to the GPU. max puts all of them there; a smaller number keeps the rest in RAM, which is slower.",
    body: [
      "Models are stacks of layers. With full offload every layer runs on the GPU. When the model is too big, you can offload some layers and run the rest on the CPU. It works, but speed drops with every layer left behind.",
      "For mixture-of-experts models a better trick is to keep the expert weights in RAM and everything else on the GPU (llama.cpp --n-cpu-moe or -ot). Add it as a raw argument in an Anvil profile.",
    ],
    example: "max: all layers on the GPU. off: CPU only. 30: the first 30 layers on the GPU.",
    related: ["vram", "moe"],
  },
  {
    id: "moe",
    term: "MoE and active parameters",
    aka: ["mixture of experts", "A3B", "experts", "active params"],
    category: "basics",
    short: "A mixture-of-experts model only uses a few of its parts per token. 35B-A3B has 35B parameters in total but runs about as fast as a 3B model.",
    body: [
      "Speed follows the active parameters (the A number). Memory follows the total: all experts must still be loaded somewhere.",
      "That makes MoE models good for machines with plenty of RAM and a modest GPU: put the experts in RAM and the rest on the GPU, and they stay usable.",
    ],
    example: "Qwen3.6-35B-A3B at Q4 needs about 21 GB, but decodes like a 3B model.",
    related: ["parameters", "offload"],
  },
  {
    id: "tokens",
    term: "Token",
    aka: ["tokens", "tokenizer"],
    category: "basics",
    short: "The unit models read and write: a word, part of a word or a symbol. English averages about 0.75 words per token.",
    body: ["Context length, speed and API limits are all counted in tokens. Code and non-English text usually take more tokens per word."],
    related: ["context", "tokens-per-second"],
  },
  {
    id: "tokens-per-second",
    term: "Tokens per second",
    aka: ["tok/s", "t/s", "throughput", "decode speed"],
    category: "speed",
    short: "How fast the model writes. About 10 tok/s reads comfortably; coding agents feel good above 40.",
    body: [
      "Anvil reports decode speed (writing) and prefill speed (reading) separately, because they depend on different things. Aggregate speed adds up all parallel requests.",
    ],
    related: ["prefill-decode", "ttft", "parallel", "speed-feel"],
  },
  {
    id: "gpu-power",
    term: "GPU power and energy",
    aka: ["power consumption", "W", "watts", "Wh", "watt-hours", "electricity"],
    category: "speed",
    short: "Watts (W) measure how much power the GPU draws. Watt-hours (Wh) estimate how much energy it used over the sampled time.",
    body: [
      "Anvil samples one supported NVIDIA GPU during the benchmark. Other programs on that GPU contribute to the readings. The CPU, display and other components are excluded.",
      "Average draw accounts for time between readings. Missing readings and long gaps are skipped. The sampled peak can miss brief spikes. Compare energy only for similar work over similar intervals.",
    ],
    example: "A GPU averaging 120 W for 30 seconds uses about 1 Wh.",
    related: ["benchmark", "tokens-per-second"],
  },
  {
    id: "prefill-decode",
    term: "Prefill and decode",
    aka: ["prompt processing", "pp", "tg", "token generation", "reading vs writing"],
    category: "speed",
    short: "Prefill is the model reading your prompt, many tokens at once. Decode is it writing the answer, one token at a time.",
    body: [
      "Prefill is limited by GPU compute and is fast (hundreds or thousands of tokens per second). Decode is limited by memory bandwidth and is much slower.",
      "Long prompts (big files, agent tool output) make prefill matter a lot. Short chat is all about decode.",
    ],
    related: ["tokens-per-second", "ttft"],
  },
  {
    id: "ttft",
    term: "Time to first token",
    aka: ["TTFT", "latency"],
    category: "speed",
    short: "How long you wait before the first word appears. Mostly prefill time, plus queueing.",
    body: ["A long prompt or a thinking model with a long hidden reasoning phase both raise it."],
    related: ["prefill-decode", "thinking"],
  },
  {
    id: "thinking",
    term: "Thinking",
    aka: ["reasoning", "chain of thought", "think tags", "reasoning effort", "enable_thinking"],
    category: "settings",
    short: "Some models write hidden reasoning before the answer. It can improve hard answers, but it costs time and tokens.",
    body: [
      "Thinking models (Qwen3, DeepSeek R1, gpt-oss and others) can spend hundreds or thousands of tokens reasoning before replying. For everyday tasks that is often wasted time.",
      "Anvil turns thinking off by default, records the thinking state with every benchmark, and checks the responses to see what the engine really did. Results with different thinking states are never compared as a speed race.",
    ],
    example: "On the Anvil author's RTX 5090 PC a real 20-page extraction job ran 4.2 times faster with thinking off at similar accuracy (2026-11-28, n=1 job each way).",
    related: ["ttft", "benchmark"],
  },
  {
    id: "parallel",
    term: "Parallel slots",
    aka: ["slots", "-np", "concurrency", "num_parallel", "batching"],
    category: "settings",
    short: "How many requests the engine serves at the same time. More slots help agents and several users, and split the context between them.",
    body: [
      "Each slot gets its own share of the context. Total throughput usually rises with more slots, while each single request gets a little slower.",
      "Anvil's parallel sweep (1, 2, 4, 8) measures the gain on your machine.",
    ],
    related: ["context", "tokens-per-second"],
  },
  {
    id: "speculative",
    term: "Speculative decoding and MTP",
    aka: ["draft model", "multi-token prediction", "MTP", "speculative"],
    category: "speed",
    short: "A trick to write faster: guess several tokens cheaply, then let the big model check them in one step. Same output, often 1.5 to 3 times faster.",
    body: [
      "Classic speculative decoding uses a small draft model of the same family. Multi-token prediction (MTP) uses extra heads built into the model itself, so no second model is needed.",
      "It helps most on predictable text like code. Add the engine's flags (llama.cpp --model-draft or its MTP options) as raw arguments in a profile.",
    ],
    related: ["tokens-per-second"],
  },
  {
    id: "flash-attention",
    term: "Flash attention",
    aka: ["-fa", "FA"],
    category: "settings",
    short: "A faster, leaner way to compute attention. Usually on by default now; needed for a quantized KV cache in llama.cpp.",
    body: ["Leave it on engine default unless a model misbehaves with it."],
    related: ["kv-cache-quant"],
  },
  {
    id: "temperature",
    term: "Temperature",
    aka: ["temp", "sampling"],
    category: "settings",
    short: "How random the answers are. 0 is the same answer every time; around 0.7 is varied. Model cards often recommend a value.",
    body: ["Benchmarks in Anvil use temperature 0 so runs are repeatable."],
    related: ["benchmark"],
  },
  {
    id: "embeddings",
    term: "Embeddings",
    aka: ["embedding model", "vectors", "RAG"],
    category: "basics",
    short: "A model that turns text into a list of numbers so similar texts end up close together. Used for search and RAG, not for chat.",
    body: ["Embedding models are small and fast. Discover lists them under Specialized models."],
    related: ["model"],
  },
  {
    id: "mmproj",
    term: "Vision projector (mmproj)",
    aka: ["mmproj", "vision", "multimodal"],
    category: "basics",
    short: "The extra file that lets a model see images. It sits next to the GGUF and must match the model.",
    body: ["Download the mmproj from the same repository as the model, and keep the two together."],
    related: ["gguf"],
  },
  {
    id: "chat-template",
    term: "Chat template",
    aka: ["jinja", "--jinja", "prompt format"],
    category: "settings",
    short: "How a conversation is turned into the exact text the model was trained on. Wrong templates give odd or broken answers.",
    body: ["Modern GGUF files carry their template. Anvil starts llama.cpp with --jinja so it uses it, which also makes tool calls work."],
    related: ["gguf"],
  },
  {
    id: "openai-api",
    term: "OpenAI-compatible API",
    aka: ["/v1", "base URL", "endpoint", "API"],
    category: "basics",
    short: "The common way apps talk to engines. Point an app at http://127.0.0.1:<port>/v1 and it works with any engine that speaks it.",
    body: ["Nothing leaves your PC: the address is your own machine. The Integrations page writes the settings for common tools."],
    related: ["engine", "port"],
  },
  {
    id: "port",
    term: "Port",
    aka: ["127.0.0.1", "localhost"],
    category: "settings",
    short: "The number in the engine's address. Two engines cannot share one. LM Studio uses 1234, Ollama 11434, llama-server 9931 by default (8080 in builds before October 2026).",
    body: ["Anvil probes the usual ports to find running engines, and you can add more in Settings."],
    related: ["openai-api"],
  },
  {
    id: "profile",
    term: "Profile",
    aka: ["preset", "launch config", "TOML profile"],
    category: "anvil",
    short: "One saved engine setup: model, context, slots, GPU layers, KV cache, thinking and any raw arguments. One TOML file each.",
    body: [
      "Profiles live in the profiles folder of the Anvil home as plain TOML. Edit them in the app or in a text editor; the profile editor shows the exact command line it runs.",
      "Benchmarks record the profile they ran with, so a result always says how it was measured.",
    ],
    related: ["engine", "raw-args"],
  },
  {
    id: "raw-args",
    term: "Raw arguments and environment",
    aka: ["flags", "command line", "extra args", "environment variables", "env"],
    category: "anvil",
    short: "Any engine flag Anvil has no field for, added last and passed as written. Environment variables go to the engine process.",
    body: [
      "Use raw arguments for llama.cpp flags the form has no field for, such as --alias or --override-kv. Quote values with spaces.",
      "Use environment variables for engines that read them, for example OLLAMA_NUM_PARALLEL or CUDA_VISIBLE_DEVICES to pick a GPU.",
      "The live preview shows the exact command. It warns when a raw argument repeats a flag Anvil already sets, and for llama.cpp when the installed build does not know a flag or renamed it.",
    ],
    related: ["profile"],
  },
  {
    id: "benchmark",
    term: "Benchmark suite",
    aka: ["quick", "standard", "deep", "bench"],
    category: "anvil",
    short: "A fixed set of prompts timed the same way every run, so results compare across engines, settings and machines.",
    body: [
      "Quick takes about a minute; standard and deep cover longer prompts and more parallel requests. Every result records the hardware summary, thinking state and a validity verdict.",
      "Close games and other GPU-heavy apps first: the pre-run check lists what might skew the numbers.",
    ],
    related: ["thinking", "tokens-per-second", "gpu-power"],
  },
  {
    id: "fit",
    term: "Fit estimate",
    aka: ["will it fit", "fits", "tight", "offload", "too big"],
    category: "anvil",
    short: "Discover estimates fit from each file size. A model appears under Fits my PC if one variant may fit, even with slower CPU offload.",
    body: ["The library can also use the downloaded file’s header to estimate memory at a specific context and cache size. Actual use depends on your engine, settings and other open apps."],
    related: ["vram", "context", "kv-cache"],
  },
  {
    id: "hard-link",
    term: "Hard link",
    aka: ["link", "expose", "no second copy"],
    category: "anvil",
    short: "A second name for the same file on the same drive. Anvil uses it to show a model to LM Studio without copying gigabytes.",
    body: ["Deleting one name leaves the other working. Hard links only work within one drive; across drives Anvil asks before copying."],
    related: ["gguf"],
  },
  {
    id: "portable",
    term: "Portable mode",
    aka: ["ANVIL_HOME", "portable.flag", "USB"],
    category: "anvil",
    short: "Keep all of Anvil's files in one folder you choose: set ANVIL_HOME, or put an empty portable.flag file next to the Anvil program.",
    body: [
      "With portable.flag next to the executable, Anvil keeps everything in an AnvilData folder beside it. ANVIL_HOME, when set, wins over both.",
      "The engines' own folders (LM Studio, Ollama) stay where those apps keep them.",
    ],
    related: ["profile"],
  },
  {
    id: "speed-feel",
    term: "What tok/s feels like",
    aka: ["speed guide", "how fast is fast enough", "reading speed", "wait time"],
    category: "speed",
    short: "Under 10 tok/s is slower than you read; above about 20, normal chat feels instant. Prefill speed sets the wait before the first word on long prompts.",
    body: [
      "A person reads about 200 to 350 words a minute, roughly 4 to 8 tokens a second. Below that, you wait for the model; from 10 to 20 it keeps pace; above 20 chat feels instant; above 40 code and long answers arrive in seconds, which coding agents need.",
      "Length matters as much as speed. At 20 tok/s a 300-token reply takes 15 seconds, a 1,000-token answer 50 seconds and a 4,000-token code file over 3 minutes. At 80 tok/s the same file takes under a minute.",
      "Prefill (reading the prompt) decides how long you wait before anything appears. At 500 tok/s a 4K prompt takes 8 seconds and a 64K prompt over 2 minutes; at 5,000 tok/s both are quick. Long prompts read slower than short ones, and decode slows as the context fills.",
      "The Speed simulator page has an interactive version with sliders, and every benchmark result links to it with its own numbers.",
    ],
    example: "Comfortable chat: 20 tok/s or more. A coding agent that reads whole files: 40 tok/s or more writing, and 1,000 tok/s or more reading.",
    related: ["tokens-per-second", "prefill-decode", "ttft"],
  },
];

const BY_ID = new Map(GLOSSARY.map((e) => [e.id, e]));

/** An entry in the app's language. Its English term stays among the other names, so search and
 *  people who read English docs find it. */
function local(e: GlossaryEntry): GlossaryEntry {
  const here = glossaryWords()[e.id];
  if (!here) return e;
  return { ...e, ...here, aka: [...(here.term === e.term ? [] : [e.term]), ...(e.aka ?? [])] };
}

/** Every entry, in the app's language. */
export const glossary = () => GLOSSARY.map(local);

export function glossaryEntry(id: string): GlossaryEntry | undefined {
  const e = BY_ID.get(id);
  return e && local(e);
}

/** Entries whose term, other names or text match every word of the query (case-insensitive). */
export function searchGlossary(query: string, entries: GlossaryEntry[] = glossary()): GlossaryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries;
  const scored = entries
    .map((e) => {
      const names = [e.term, ...(e.aka ?? [])].join(" ").toLowerCase();
      const text = `${names} ${e.short} ${e.body.join(" ")}`.toLowerCase();
      if (!words.every((w) => text.includes(w))) return null;
      const score = words.reduce((s, w) => s + (e.term.toLowerCase().startsWith(w) ? 4 : names.includes(w) ? 2 : 0), 0);
      return { e, score };
    })
    .filter((x): x is { e: GlossaryEntry; score: number } => x !== null);
  return scored.sort((a, b) => b.score - a.score).map((x) => x.e);
}

#!/usr/bin/env python3
"""Build data/simulator.json, the dataset behind the Speed simulator page.

Usage:
  python scripts/simulator-data.py            # writes data/simulator.json
  python scripts/simulator-data.py --check    # exit 1 when data/simulator.json is stale

The file holds inputs only: machines with their measured anchors, model presets, engine
factors, quantization types with typical quality figures, and measured cells with sources.
The estimates themselves are computed in the app (src/lib/simulator.ts), which has unit tests
that reproduce the research script's published table. Method, error bars and sources:
docs/SIMULATOR.md.

Anchors are the llama.cpp scoreboards (Llama 2 7B Q4_0, llama-bench pp512 and tg128), read on
2026-12-01. Edit the tables below, never the JSON.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "simulator.json"

S4167 = "https://github.com/ggml-org/llama.cpp/discussions/4167"
S15013 = "https://github.com/ggml-org/llama.cpp/discussions/15013"
S10879 = "https://github.com/ggml-org/llama.cpp/discussions/10879"
XD = "https://github.com/XiongjieDai/GPU-Benchmarks-on-LLM-Inference"
STRIX = "https://github.com/kyuz0/amd-strix-halo-toolboxes"
GEER = "https://github.com/geerlingguy/ai-benchmarks"

# Newer llama.cpp builds decode faster on Apple than the frozen November 2023 build the Apple
# scoreboard uses for M1 to M4; 1.10 matches independent M3 Max, M4 and M4 Max runs best.
APPLE_DRIFT = 1.10

machines: list[dict] = []


def mac(chip, cores, bw, pp, tg, build, mems, budget, note=""):
    for m in mems:
        drift = APPLE_DRIFT if build == "2023" else 1.0
        machines.append(dict(
            id=f"{chip.lower().replace(' ', '-')}-{cores}c-{m}gb",
            name=f"{chip} ({cores}-core GPU), {m} GB",
            chip=chip, gpu_cores=cores, kind="apple", platform="mac", vendor="apple", budget=budget,
            mem_gb=m, ram_gb=m, bw_gbs=bw,
            anchor_tg=round(tg * drift, 1), anchor_pp=pp,
            anchor_basis=("measured on the 2023 build, x1.10 for newer builds" if build == "2023" else "measured on a 2026 build"),
            anchor_src=S4167, note=note,
        ))


# chip, GPU cores, GB/s, pp512, tg128 (scoreboard #4167), build, memory options, budget tier
mac("M1", 8, 68, 117.96, 14.15, "2023", [8, 16], "entry")
mac("M1 Pro", 16, 200, 266.25, 36.41, "2023", [16, 32], "mid")
mac("M1 Max", 32, 400, 530.06, 61.19, "2023", [32, 64], "high",
    "M1 Max measures 30 to 45% below this estimate on dense models: its GPU does not reach the rated bandwidth.")
mac("M1 Ultra", 64, 800, 1030.04, 83.73, "2023", [64, 128], "workstation")
mac("M2", 10, 100, 179.57, 21.91, "2023", [8, 16, 24], "entry")
mac("M2 Pro", 19, 200, 341.19, 38.86, "2023", [16, 32], "mid")
mac("M2 Max", 38, 400, 671.31, 65.95, "2023", [32, 64, 96], "high")
mac("M2 Ultra", 76, 800, 1238.48, 94.27, "2023", [64, 128, 192], "workstation")
mac("M3", 10, 100, 186.75, 21.34, "2023", [8, 16, 24], "entry")
mac("M3 Pro", 18, 150, 341.67, 30.74, "2023", [18, 36], "mid")
mac("M3 Max", 30, 300, 567.59, 56.58, "2023", [36, 96], "high")
mac("M3 Max", 40, 400, 759.70, 66.31, "2023", [48, 64, 128], "high")
mac("M3 Ultra", 80, 800, 1471.24, 92.14, "2023", [96, 256, 512], "workstation")
mac("M4", 10, 120, 221.29, 24.11, "2023", [16, 24, 32], "entry")
mac("M4 Pro", 20, 273, 439.78, 50.74, "2023", [24, 48, 64], "mid")
mac("M4 Max", 32, 410, 713.93, 69.95, "2023", [36], "high")
mac("M4 Max", 40, 546, 885.68, 83.06, "2023", [48, 64, 128], "high")
mac("M5", 10, 154, 722.79, 31.88, "2026", [16, 24, 32], "entry")
mac("M5 Pro", 20, 307, 1620.64, 66.33, "2026", [24, 48, 64], "mid", "Memory options not checked against Apple's spec page.")
mac("M5 Max", 40, 614, 3219.99, 119.92, "2026", [48, 64, 128], "high", "Memory options not checked against Apple's spec page.")
mac("M5 Ultra", 80, 1228, 4944.66, 179.10, "2026", [256], "workstation", "Memory options not checked against Apple's spec page.")


def pc(id, name, kind, platform, vendor, budget, vram, ram, bw, pp, pp_basis, tg, tg_basis, src, note=""):
    machines.append(dict(
        id=id, name=name, kind=kind, platform=platform, vendor=vendor, budget=budget,
        mem_gb=vram, ram_gb=ram, bw_gbs=bw, anchor_tg=tg, anchor_pp=pp,
        anchor_basis=f"decode {tg_basis}; prefill {pp_basis}", anchor_src=src, note=note,
    ))


M = "measured (scoreboard)"
pc("cpu-ddr4", "CPU only, dual-channel DDR4-3200, 64 GB", "cpu", "cpu", "cpu", "entry", 0, 64, 51,
   60, "rough estimate for 8 cores, no scoreboard row", 7.3, "estimate: 51 GB/s x 0.55 / 3.82 GB", GEER)
pc("cpu-ddr5", "CPU only, dual-channel DDR5-6000, 64 GB (e.g. Ryzen 9 9950X)", "cpu", "cpu", "cpu", "entry", 0, 64, 96,
   200, "rough estimate for 16 cores, no scoreboard row", 13.0, "estimate from 11 tok/s on Llama 3.1 8B Q4_0 (9950X)", GEER)
pc("rtx-3060-12", "RTX 3060 12 GB", "gpu", "pc", "nvidia", "entry", 12, 32, 360, 2407.67, M, 76.9, M, S15013)
pc("rtx-4060-8", "RTX 4060 8 GB", "gpu", "pc", "nvidia", "entry", 8, 32, 272,
   2358, "estimate from the RTX 4060 Mobile Vulkan row (#10879)", 57, "estimate: 272 GB/s x 0.80 / 3.82", S10879)
pc("rtx-4060ti-8", "RTX 4060 Ti 8 GB", "gpu", "pc", "nvidia", "entry", 8, 32, 288, 3803.45, M, 64.0, M, S15013)
pc("rtx-5060ti-16", "RTX 5060 Ti 16 GB", "gpu", "pc", "nvidia", "mid", 16, 32, 448, 4195.53, M, 93.5, M, S15013)
pc("rtx-3070-8", "RTX 3070 8 GB", "gpu", "pc", "nvidia", "entry", 8, 32, 448,
   2113, "measured on Vulkan without flash attention (#10879)", 94, "estimate: 448 GB/s x 0.80 / 3.82", S10879)
pc("rtx-3080-10", "RTX 3080 10 GB", "gpu", "pc", "nvidia", "mid", 10, 32, 760, 5569.56, M, 140.0, M, S15013)
pc("rtx-4070-12", "RTX 4070 12 GB", "gpu", "pc", "nvidia", "mid", 12, 32, 504,
   4293.57, "measured on Vulkan (#10879)", 105, "estimate: 504 GB/s x 0.80 / 3.82", S10879)
pc("rtx-5070-12", "RTX 5070 12 GB", "gpu", "pc", "nvidia", "mid", 12, 32, 672, 5783.44, M, 128.2, M, S15013)
pc("rtx-4070tis-16", "RTX 4070 Ti Super 16 GB", "gpu", "pc", "nvidia", "high", 16, 64, 672, 7612.32, M, 132.9, M, S15013)
pc("rtx-5070ti-16", "RTX 5070 Ti 16 GB", "gpu", "pc", "nvidia", "high", 16, 64, 896, 8419.56, M, 182.4, M, S15013)
pc("rtx-4080-16", "RTX 4080 / 4080 Super 16 GB", "gpu", "pc", "nvidia", "high", 16, 64, 717, 9205.93, M, 143.5, M, S15013)
pc("rtx-5080-16", "RTX 5080 16 GB", "gpu", "pc", "nvidia", "high", 16, 64, 960, 9487.70, M, 184.7, M, S15013)
pc("rtx-3090-24", "RTX 3090 24 GB", "gpu", "pc", "nvidia", "high", 24, 64, 936, 5560.06, M, 161.9, M, S15013)
pc("rtx-4090-24", "RTX 4090 24 GB", "gpu", "pc", "nvidia", "high", 24, 64, 1008, 14770.63, M, 189.0, M, S15013)
pc("rtx-5090-32", "RTX 5090 32 GB", "gpu", "pc", "nvidia", "workstation", 32, 128, 1792, 14970.15, M, 300.4, M, S15013)
pc("2x-rtx-3090", "2x RTX 3090 (48 GB)", "multi_gpu", "pc", "nvidia", "workstation", 48, 128, 936,
   5560, "estimate: same as one card (XD: 4004 vs 3865 on 8B)", 152, "estimate: anchor x0.94 (XD: 108 vs 112 on 8B)", XD)
pc("rx-9070xt-16", "Radeon RX 9070 XT 16 GB", "gpu", "pc", "amd", "mid", 16, 64, 640, 5603.63, "measured (Vulkan)", 142, "measured (Vulkan)", S10879)
pc("rx-7900xtx-24", "Radeon RX 7900 XTX 24 GB", "gpu", "pc", "amd", "high", 24, 64, 960, 3889.54, "measured (Vulkan)", 191, "measured (Vulkan)", S10879)
pc("strix-halo-128", "Ryzen AI Max+ 395 (Strix Halo), 128 GB", "apu", "shared", "amd", "workstation", 96, 128, 256,
   1704.30, "measured (Vulkan, #10879)", 54, "measured (51 to 56, Vulkan and ROCm)", STRIX,
   "GPU share is set in the BIOS; 96 GB assumed. Runs mixture-of-experts models 20 to 50% faster than this estimate.")
pc("dgx-spark", "NVIDIA DGX Spark / GB10, 128 GB", "apu", "shared", "nvidia", "workstation", 112, 128, 273, 3661.37, M, 56.7, M, S15013,
   "Unified memory; about 112 GB usable assumed. Runs mixture-of-experts models faster than this estimate.")

# Model presets. gb: file size at the default quant; act: GB read per token; active_b: billions of
# parameters per token (prefill); moe_k: measured MoE decode efficiency; kv_gb: context cache at
# about 8K tokens. quant: the default quant; quants: what the picker offers (gpt-oss ships MXFP4 only).
# prefill_scale (optional): a model-specific prefill factor where measurements show llama.cpp reads
# its prompts far slower than its active size suggests.
#
# Named models added 2026-12-05 (popular on Hugging Face that week: trending and 30-day downloads).
# Sizes are Unsloth's GGUF files read from the Hugging Face API; act = active billions x GB per
# billion at that quant. moe_k for models without a llama.cpp measurement: 0.4 for the Qwen hybrid
# family (measured on Qwen3.6-35B-A3B), 0.5 otherwise (between the two measured values).
# - Inkling 2 Mini: layers 6 to 17 run three passes per token (loop_config in config.json), so it
#   reads about 4.5B parameters per token (2.8 GB at Q4_K_M) although 3.4B are active per pass.
#   moe_k 0.28 is fitted on llama.cpp and community runs (RTX 3060 with offload 22.5 vs 21.9,
#   Strix Halo, RTX 3090, RX 7900 XTX, RTX 5090). Its llama.cpp prefill measures 3 to 10x below
#   the active-size estimate on every card, hence prefill_scale 0.2.
# - Gemma 4 26B A4B: moe_k 0.6 is the median of ten community 4-bit runs on llamaperf.com
#   (0.55 to 0.74; engine not stated per row, so none is a measured cell).
# - Qwen4-35B-A3B: 56B parameters on disk (n-gram embedding tables of about 21B that are looked up,
#   not read in full, per token), so the file is 35 GB at Q4_K_M while decode reads like a 3B MoE.
#   lookup_gb 11.5 is the size of the file part that holds those tables (its second shard); on a
#   discrete GPU it can sit in system RAM without slowing decode.
# - Qwen3.8 Flash Next and GLM-5.3 Flash default to IQ4_XS: the quant people run on 128 GB to
#   256 GB machines.
LADDER = ["Q8_0", "Q6_K", "Q5_K_M", "Q4_K_M", "IQ4_XS", "Q3_K_M", "IQ3_XXS", "Q2_K", "IQ2_XXS", "IQ1_S"]
models = [
    dict(id="4b", name="4B dense", examples="Qwen3.5 4B, Phi-4 Mini", quant="Q4_K_M", quants=LADDER, gb=2.7, act=2.7, active_b=4.2, total_b=4.2, moe=False, moe_k=1.0, kv_gb=0.5),
    dict(id="8b", name="8B dense", examples="Qwen3.5 9B, Llama 3.1 8B", quant="Q4_K_M", quants=LADDER, gb=4.9, act=4.9, active_b=8.0, total_b=8.0, moe=False, moe_k=1.0, kv_gb=1.0),
    dict(id="14b", name="12 to 14B dense", examples="Gemma 4 12B, Phi-4 14B", quant="Q4_K_M", quants=LADDER, gb=9.0, act=9.0, active_b=14.0, total_b=14.0, moe=False, moe_k=1.0, kv_gb=1.5),
    dict(id="27b", name="27 to 32B dense", examples="Qwen3.8 27B, Gemma 4 31B", quant="Q4_K_M", quants=LADDER, gb=17.0, act=17.0, active_b=27.0, total_b=27.0, moe=False, moe_k=1.0, kv_gb=2.0),
    dict(id="gptoss20", name="gpt-oss-20b", examples="MoE, 3.6B active", quant="MXFP4", quants=["MXFP4"], gb=12.8, act=2.1, active_b=3.6, total_b=21.0, moe=True, moe_k=0.7, kv_gb=1.0),
    dict(id="gemma4a4b", name="Gemma 4 26B A4B", examples="MoE, 4B active", quant="Q4_K_M", quants=LADDER, gb=17.0, act=2.7, active_b=4.0, total_b=25.2, moe=True, moe_k=0.6, kv_gb=1.5),
    dict(id="inkling2mini", name="Inkling 2 Mini", examples="MoE, 3.4B active, looped", quant="Q4_K_M", quants=LADDER, gb=16.6, act=2.8, active_b=3.4, total_b=26.4, moe=True, moe_k=0.28, kv_gb=1.0, prefill_scale=0.2),
    dict(id="a3b", name="Qwen3.6-35B-A3B", examples="MoE, 3B active; also Qwen3 Coder 30B", quant="Q4_K_M", quants=LADDER, gb=21.0, act=1.9, active_b=3.0, total_b=35.0, moe=True, moe_k=0.4, kv_gb=1.5),
    dict(id="qwen4a3b", name="Qwen4-35B-A3B", examples="MoE, 3B active, 56B on disk", quant="Q4_K_M", quants=LADDER, gb=35.2, act=2.0, active_b=3.0, total_b=56.4, moe=True, moe_k=0.4, kv_gb=1.5, lookup_gb=11.5),
    dict(id="70b", name="70B dense", examples="Llama 3.3 70B", quant="Q4_K_M", quants=LADDER, gb=42.5, act=42.5, active_b=70.0, total_b=70.0, moe=False, moe_k=1.0, kv_gb=3.0),
    dict(id="a10b", name="Qwen3.5-122B-A10B", examples="MoE, 10B active", quant="Q4_K_M", quants=LADDER, gb=76.5, act=6.3, active_b=10.0, total_b=122.1, moe=True, moe_k=0.4, kv_gb=2.0),
    dict(id="gptoss120", name="gpt-oss-120b", examples="MoE, 5.1B active", quant="MXFP4", quants=["MXFP4"], gb=63.0, act=3.1, active_b=5.1, total_b=117.0, moe=True, moe_k=0.7, kv_gb=2.0),
    dict(id="flashnext", name="Qwen3.8 Flash Next", examples="MoE, 177B, 6B active", quant="IQ4_XS", quants=LADDER, gb=93.7, act=3.2, active_b=6.0, total_b=176.9, moe=True, moe_k=0.4, kv_gb=2.0),
    dict(id="glm53flash", name="GLM-5.3 Flash", examples="MoE, 321B, 18B active", quant="IQ4_XS", quants=LADDER, gb=156.8, act=8.8, active_b=18.0, total_b=320.8, moe=True, moe_k=0.5, kv_gb=3.0),
]

ARTEFACT = "https://gist.github.com/Artefact2/b5f810600771265fc1e39442288e8ec9"
UNSLOTH = "https://unsloth.ai/docs/basics/unsloth-dynamic-v3.0-gguf"
KURTIC = "https://arxiv.org/html/2411.02355v3"

# Quantization ladder. bpw: bits per weight (Artefact2's table; Q8_0 is the format's definition).
# kld: median KL divergence vs full precision, Mistral 7B. top_diff: % of tokens where the top
# choice differs. mmlu: Gemma 3 27B MMLU 5-shot with Unsloth's own quants (full precision 71.5).
# tone: ok, warn or bad, for the badge.
quants = [
    dict(id="Q8_0", bpw=8.5, label="Near lossless", tone="ok", kld=None, top_diff=None, mmlu=71.60,
         text="Indistinguishable from full precision in every source. Twice the size of Q4."),
    dict(id="Q6_K", bpw=6.57, label="Near lossless", tone="ok", kld=0.0032, top_diff=3.94, mmlu=71.87,
         text="Indistinguishable from full precision in practice."),
    dict(id="Q5_K_M", bpw=5.67, label="Very close", tone="ok", kld=0.0043, top_diff=4.44, mmlu=71.77,
         text="A safe choice when it fits. Hard to tell apart from Q6_K."),
    dict(id="Q4_K_M", bpw=4.83, label="Small loss, the usual sweet spot", tone="ok", kld=0.0075, top_diff=5.76, mmlu=71.23,
         text="About 1 to 2% lower on benchmarks; a little more on math and on models under 10B."),
    dict(id="IQ4_XS", bpw=4.32, label="Small loss", tone="ok", kld=0.0088, top_diff=6.06, mmlu=None,
         text="Close to Q4_K_M and about 10% smaller."),
    dict(id="Q3_K_M", bpw=3.89, label="Noticeable on hard tasks", tone="warn", kld=0.0171, top_diff=8.39, mmlu=70.70,
         text="A few points lower; math and code suffer first. Fine when it is the only way to fit a bigger model."),
    dict(id="IQ3_XXS", bpw=3.21, label="Noticeable on hard tasks", tone="warn", kld=0.0330, top_diff=11.37, mmlu=68.27,
         text="Clearly below Q4 on reasoning. Mostly worth it for large models."),
    dict(id="Q2_K", bpw=3.00, label="Large drop", tone="bad", kld=0.0588, top_diff=14.92, mmlu=68.50,
         text="Only for very big models that would not fit otherwise."),
    dict(id="IQ2_XXS", bpw=2.20, label="Large drop", tone="bad", kld=0.1751, top_diff=23.13, mmlu=59.20,
         text="Often loses the thread on long answers. Big models only."),
    dict(id="IQ1_S", bpw=1.78, label="Unreliable", tone="bad", kld=0.5495, top_diff=38.40, mmlu=41.87,
         text="Avoid for tool calling and agents."),
    dict(id="MXFP4", bpw=4.25, label="Native format", tone="ok", kld=None, top_diff=None, mmlu=None,
         text="gpt-oss is trained for this 4-bit format, so it is the model as released, not a reduced copy."),
]
QUALITY = dict(
    baseline_mmlu=71.5,
    note="Typical values from public tests of other models, not a measurement of the model you pick. Smaller models lose more at the same quant.",
    sources=[
        dict(id="kld", text="Median KL divergence and top-token changes: Mistral 7B, llama.cpp quants, Artefact2 (February 2024).", url=ARTEFACT),
        dict(id="mmlu", text="MMLU (5-shot) on Gemma 3 27B, full precision 71.5: Unsloth's own quants, a vendor source.", url=UNSLOTH),
        dict(id="kurtic", text="8-bit keeps 99 to 100% of full-precision scores; 4-bit keeps 98.7% on Llama 3.1 8B and 99.5 to 100% on 70B: Kurtic et al., ACL 2025.", url=KURTIC),
    ],
    rules=[
        "A bigger model at Q4 usually beats a smaller model at Q8 in the same memory.",
        "Quantizing the context cache (KV cache) is a separate choice; on some models it hurts long documents more than weight quantization does.",
        "Perplexity is left out on purpose: it does not predict task scores well.",
    ],
)

CFG_NV = "https://computingforgeeks.com/ollama-vs-vllm-vs-llama-cpp/"
CFG_MAC = "https://computingforgeeks.com/ollama-lm-studio-mlx-mac/"
ANTEK = "https://antekapetanovic.com/blog/qwen3.5-apple-silicon-benchmark/"
INVENTIVE = "https://inventivehq.com/blog/ollama-vs-llama-cpp-vs-lm-studio-benchmark"
DEEPU = "https://dev.to/deepu105/how-fast-is-llamastash-overhead-throughput-and-a-fair-comparison-with-ollama-and-lm-studio-2e7c"
SLEEPY = "https://dev.to/sleepyquant/mlx-vs-llamacpp-on-m1-max-with-35b-q8-the-honest-benchmark-3496"

# Engine factors relative to plain llama.cpp on the same machine, model and quant (decode).
# platforms: all, apple, nvidia. Prefill has no same-machine data, so prefill uses llama.cpp's
# estimate with a wider range (prefill_range).
engines = [
    dict(id="llamacpp", label="llama.cpp", platforms="all", dense=1.0, dense_range=[1.0, 1.0], moe=1.0, moe_range=[1.0, 1.0],
         prefill_range=[1.0, 1.0], basis="Baseline: every estimate is computed for llama.cpp.", sources=[]),
    dict(id="lmstudio", label="LM Studio", platforms="all", dense=0.95, dense_range=[0.7, 1.0], moe=0.95, moe_range=[0.75, 1.0],
         prefill_range=[0.8, 1.1], basis="Same llama.cpp engine; its bundled build can lag upstream. 0.71 on an M3 Max, 0.97 on an M4, 1.0 on a 5060 Ti.", sources=[INVENTIVE, CFG_MAC]),
    dict(id="ollama", label="Ollama", platforms="all", dense=0.9, dense_range=[0.8, 1.0], moe=0.6, moe_range=[0.3, 0.7],
         prefill_range=[0.7, 1.0], basis="Dense: 0.81 on a 4090, 0.99 on a 5090, 0.98 on an M4, 0.86 on an M3 Max. MoE: 0.61 on an M4 Max, 0.28 on Strix Halo. GGUF runner; Ollama's MLX runner with drafting is faster and not modelled.", sources=[CFG_NV, CFG_MAC, ANTEK, DEEPU]),
    dict(id="mlx", label="MLX", platforms="apple", dense=1.2, dense_range=[1.05, 1.25], moe=1.3, moe_range=[0.8, 1.8],
         prefill_range=[0.8, 1.3], basis="mlx-lm, or LM Studio's MLX engine (about 5% slower). Dense: 1.22 on an M4. MoE sources disagree: 1.83 on an M4 Max at 4-bit, 0.77 on an M1 Max at 8-bit.", sources=[CFG_MAC, ANTEK, SLEEPY]),
    dict(id="vllm", label="vLLM", platforms="nvidia", dense=1.1, dense_range=[1.1, 1.12], moe=None, moe_range=None,
         prefill_range=[1.0, 1.5], basis="Linux only. 1.10 to 1.12 for one request on three GPUs; far ahead with many parallel requests (2.5x llama.cpp at 32 on a 5090).", sources=[CFG_NV]),
]

R5090 = "https://huggingface.co/datasets/witcheer/rtx-5090-benchmarks"
GPTOSS = "https://github.com/ggml-org/llama.cpp/discussions/15396"
M5U = "https://huggingface.co/datasets/tristanbes/m5-ultra-llm-bench"
# Earlier project research (the local-llm-benchmarks repo); figures traced there to their sources.
CBNOTE = "local-llm-benchmarks: docs/community-baselines.md"
INK3060 = "https://github.com/jakejharris/jjh-inkling-2-mini-12gb"
PETRONELLA = "https://petronellatech.com/ai/llm-benchmarks/models/inkling-2-mini/"
EXIA = "https://github.com/LucianoAdonis/anvil/blob/main/docs/RESULTS-exia.md"

T_XD = "pp1024 / tg1024, llama.cpp 2024 build"
T_GO = "pp2048 / tg128, llama-bench"
# machine, model, engine, decode (value or [lo, hi]), prefill or None, grade, source, test, note
measured = [
    ("rtx-5090-32", "27b", "llamacpp", 77, None, "A", R5090, "", "Qwen3.6-27B Q4_K_M"),
    ("rtx-5090-32", "27b", "vllm", 85.7, None, "A", CFG_NV, "", "Qwen3.8-27B W4A16; llama.cpp 77.8 and Ollama 76.8 in the same test"),
    ("rtx-5090-32", "gptoss20", "llamacpp", [282, 368], 9848, "A", GPTOSS, T_GO, "282 in the llama.cpp guide, 368 in the witcheer dataset (different builds)"),
    ("rtx-5090-32", "a3b", "llamacpp", [183, 271], None, "A", CBNOTE, "", "two sources, different builds"),
    ("rtx-4090-24", "8b", "llamacpp", 127.7, 6899, "A", XD, T_XD, "Llama 3 8B Q4_K_M"),
    ("rtx-4090-24", "27b", "llamacpp", 49.5, None, "A", CFG_NV, "", "Qwen3.8-27B Q4_K_M; vLLM 54.3, Ollama 39.9 in the same test"),
    ("rtx-4090-24", "27b", "vllm", 54.3, None, "A", CFG_NV, "", "Qwen3.8-27B W4A16"),
    ("rtx-4090-24", "27b", "ollama", 39.9, None, "A", CFG_NV, "", "Qwen3.8-27B Q4_K_M"),
    ("rtx-4090-24", "gptoss20", "llamacpp", 222, 8022, "A", GPTOSS, T_GO, ""),
    ("rtx-4090-24", "14b", "ollama", 92.5, None, "A", GEER, "", "deepseek-r1:14b (Qwen 14B distill, Q4_K_M)"),
    ("rtx-3090-24", "8b", "llamacpp", 111.7, 3865, "A", XD, T_XD, "Llama 3 8B Q4_K_M"),
    ("rtx-3090-24", "27b", "llamacpp", [34, 42], None, "B", CBNOTE, "", ""),
    ("rtx-3090-24", "a3b", "llamacpp", [81, 149], None, "B", CBNOTE, "", "Q3 to Q4 files"),
    ("rtx-3090-24", "gptoss20", "llamacpp", 161.8, 5171, "A", GPTOSS, T_GO, ""),
    ("rtx-4080-16", "8b", "llamacpp", 106.2, 5065, "A", XD, T_XD, "RTX 4080"),
    ("rtx-4080-16", "gptoss20", "llamacpp", 186.5, 8171, "A", GPTOSS, T_GO, "RTX 4080 Super"),
    ("rtx-5080-16", "gptoss20", "llamacpp", 204.9, 7477, "A", GPTOSS, T_GO, ""),
    ("rtx-5070ti-16", "gptoss20", "llamacpp", 189.5, 6340, "A", GPTOSS, T_GO, ""),
    ("rtx-5060ti-16", "gptoss20", "llamacpp", 111.5, 3839, "A", GPTOSS, T_GO, ""),
    ("rtx-3080-10", "8b", "llamacpp", 106.4, 3557, "A", XD, T_XD, "Llama 3 8B Q4_K_M"),
    ("rtx-3070-8", "8b", "llamacpp", 70.9, 2284, "A", XD, T_XD, "Llama 3 8B Q4_K_M"),
    ("rtx-3060-12", "14b", "ollama", 29.8, None, "A", GEER, "", "deepseek-r1:14b"),
    ("rtx-3060-12", "gptoss20", "llamacpp", 30.6, 2230, "B", GPTOSS, T_GO, "A comment on the guide; experts kept in system RAM with -ot"),
    ("2x-rtx-3090", "8b", "llamacpp", 108.1, 4004, "A", XD, T_XD, "Llama 3 8B Q4_K_M"),
    ("2x-rtx-3090", "70b", "llamacpp", 16.3, 394, "A", XD, T_XD, "Llama 3 70B Q4_K_M"),
    ("m4-10c-24gb", "8b", "lmstudio", 17.5, None, "A", CFG_MAC, "", "Qwen3.5 9B Q4_K_M with LM Studio's llama.cpp engine"),
    ("m4-10c-24gb", "8b", "mlx", 21.3, None, "A", CFG_MAC, "", "mlx-lm 4-bit; LM Studio's MLX engine 20.1"),
    ("m4-10c-24gb", "8b", "ollama", 17.1, None, "A", CFG_MAC, "", "GGUF runner; 27.3 with its default MLX runner and drafting"),
    ("m4-max-40c-128gb", "a3b", "llamacpp", 71.0, None, "A", ANTEK, "", "Qwen3.5-35B-A3B"),
    ("m4-max-40c-128gb", "a3b", "mlx", 130.2, None, "A", ANTEK, "", "4-bit MLX; quants differ between engines"),
    ("m4-max-40c-128gb", "a3b", "ollama", 43.5, None, "A", ANTEK, "", "Qwen3.5-35B-A3B"),
    ("m4-max-32c-36gb", "gptoss20", "llamacpp", 92.4, 1277, "A", GPTOSS, T_GO, "M4 Max with 36 GB (32-core GPU)"),
    ("m3-max-40c-64gb", "8b", "llamacpp", 50.7, 678, "A", XD, T_XD, "Llama 3 8B Q4_K_M"),
    ("m3-max-40c-64gb", "70b", "llamacpp", 7.5, 62.9, "A", XD, T_XD, "Llama 3 70B Q4_K_M"),
    ("m2-ultra-76c-192gb", "8b", "llamacpp", 76.3, 1024, "A", XD, T_XD, "Llama 3 8B Q4_K_M"),
    ("m2-ultra-76c-192gb", "70b", "llamacpp", 12.1, 117.8, "A", XD, T_XD, "Llama 3 70B Q4_K_M"),
    ("m2-ultra-76c-192gb", "gptoss20", "llamacpp", 116.1, 2191, "A", GPTOSS, T_GO, ""),
    ("m2-ultra-76c-192gb", "gptoss120", "llamacpp", 79.7, 1245, "A", GPTOSS, T_GO, ""),
    ("m1-max-32c-64gb", "8b", "llamacpp", 34.5, 355, "A", XD, T_XD, "Llama 3 8B Q4_K_M"),
    ("m1-max-32c-64gb", "70b", "llamacpp", 4.1, 33.0, "A", XD, T_XD, "Llama 3 70B Q4_K_M"),
    ("m1-max-32c-64gb", "gptoss20", "llamacpp", 75.2, 995, "A", GPTOSS, T_GO, ""),
    ("m1-pro-16c-32gb", "gptoss20", "llamacpp", 45.7, 516, "A", GPTOSS, T_GO, ""),
    ("m3-ultra-80c-512gb", "14b", "ollama", 51.9, None, "A", GEER, "", "deepseek-r1:14b"),
    ("m3-ultra-80c-512gb", "70b", "ollama", 14.1, None, "A", GEER, "", "llama3.1:70b"),
    ("m3-ultra-80c-512gb", "gptoss20", "llamacpp", 115.5, 2816, "A", GPTOSS, T_GO, ""),
    ("m1-ultra-64c-128gb", "14b", "ollama", 41.5, None, "A", GEER, "", "deepseek-r1:14b"),
    ("m1-ultra-64c-128gb", "70b", "ollama", 9.8, None, "A", GEER, "", "llama3.1:70b"),
    ("m5-ultra-80c-256gb", "a3b", "llamacpp", [136, 146], None, "A", M5U, "", "Qwen3.6-35B-A3B 4-bit"),
    ("strix-halo-128", "gptoss20", "llamacpp", 80, None, "A", CBNOTE, "", ""),
    ("strix-halo-128", "a3b", "llamacpp", [60, 86], None, "A", CBNOTE, "", "30B to 35B A3B models, Q4"),
    ("dgx-spark", "gptoss20", "llamacpp", 83, None, "A", CBNOTE, "", ""),
    ("cpu-ddr5", "8b", "llamacpp", 11, None, "B", CBNOTE, "", "Llama 3.1 8B Q4_0, Ryzen 9 9950X"),
    # Added 2026-12-05 with the named models.
    ("rtx-3060-12", "inkling2mini", "llamacpp", 22.5, 306, "A", INK3060, "pp512 / tg128, llama-bench", "UD-Q4_K_XL with the experts of 12 of 24 layers in system RAM (-ot)"),
    ("strix-halo-128", "inkling2mini", "llamacpp", 23.9, 361, "A", PETRONELLA, "8K prompt, Vulkan (RADV), b12588", "UD-Q4_K_XL, no drafter; a ROCm build measured 28.5 elsewhere"),
    ("rtx-5090-32", "inkling2mini", "vllm", 158.2, None, "B", PETRONELLA, "", "Native NVFP4/MXFP8 checkpoint, no drafter, one run"),
    ("rtx-5090-32", "flashnext", "llamacpp", [30.1, 32.1], None, "A", EXIA, "Anvil standard suite, chat", "UD-IQ4_XS on the reference PC (128 GB DDR5), experts of the first 35 to 38 layers in system RAM (--n-cpu-moe)"),
]

FEEL = dict(
    bands=[
        dict(min=0, label="Slow", text="Slower than you read. Fine for a batch job you check later."),
        dict(min=10, label="Usable", text="About reading speed. Chat works; long answers make you wait."),
        dict(min=20, label="Comfortable", text="Faster than you read. Normal chat feels instant."),
        dict(min=40, label="Quick", text="Code and long answers arrive in seconds. Good for coding agents."),
        dict(min=80, label="Very quick", text="A whole file in under a minute. Agents with many steps stay snappy."),
    ],
    reading_tps=[4, 8],
    reading_note="A person reads about 200 to 350 words a minute, which is roughly 4 to 8 tokens a second (English averages about 0.75 words per token).",
    replies=[
        dict(tokens=300, label="A short chat reply"),
        dict(tokens=1000, label="A long answer"),
        dict(tokens=4000, label="A 300-line code file"),
    ],
    prompts=[
        dict(tokens=4096, label="4K prompt: a long message or a short file"),
        dict(tokens=16384, label="16K prompt: several files, or an agent's tool output"),
        dict(tokens=65536, label="64K prompt: a large document or a whole small repo"),
    ],
)


def build() -> dict:
    ids = {m["id"] for m in machines}
    assert len(ids) == len(machines), "duplicate machine id"
    mids = {m["id"] for m in models}
    eids = {e["id"] for e in engines}
    qids = {q["id"] for q in quants}
    for m in models:
        assert m["quant"] in qids and all(q in qids for q in m["quants"]), m["id"]
    cells = []
    seen = set()
    for (mach, mod, eng, dec, pre, grade, src, test, note) in measured:
        assert mach in ids, mach
        assert mod in mids, mod
        assert eng in eids, eng
        assert (mach, mod, eng) not in seen, (mach, mod, eng)
        seen.add((mach, mod, eng))
        lo, hi = (dec, dec) if not isinstance(dec, list) else dec
        cells.append(dict(machine=mach, model=mod, engine=eng, decode=[lo, hi], prefill=pre, grade=grade,
                          source=src, test=test, note=note))
    return dict(
        schema=1,
        updated="2026-12-05",
        label="Approximate. Real speed depends on engine build, context length, drivers and settings. Your own benchmark beats this table.",
        method=dict(
            anchor_file_gb=3.82,
            anchor_active_b=6.7,
            alpha=0.9,
            apple_drift=APPLE_DRIFT,
            cpu_offload_gbs=50.0,
            gpu_reserve_gb=0.8,
            estimate_range=[0.8, 1.2],
            prefill_range=[0.65, 1.35],
            moe_prefill_k=dict(apple=1.0, other=0.45),
            offload_decode_raised=0.95,
            summary="Decode scales with memory bandwidth: anchor x (3.82 / GB read per token)^0.9. Prefill scales with compute: pp512 anchor x 6.7 / active billions. Fit: model + context cache within the GPU's memory.",
        ),
        machines=machines,
        models=models,
        engines=engines,
        quants=quants,
        quality=QUALITY,
        measured=cells,
        feel=FEEL,
    )


def main() -> int:
    data = build()
    text = json.dumps(data, indent=1, ensure_ascii=False) + "\n"
    assert "\u2014" not in text, "no em dashes in data/simulator.json"
    if "--check" in sys.argv:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            print("data/simulator.json is stale: run python scripts/simulator-data.py")
            return 1
        print("data/simulator.json is up to date")
        return 0
    OUT.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(machines)} machines, {len(models)} models, {len(data['measured'])} measured cells")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

# Reddit and Show HN launch research for Anvil

The question: what should Anvil change, and how should the owner post it, so that a launch on r/LocalLLaMA and nearby communities is not removed and does not get dismissed as one more wrapper?

## Method and date

- Researched on 2026-11-30. "Accessed 2026-11-30" below means the page was read that day.
- Reddit could not be read directly. WebFetch refuses `reddit.com` and `old.reddit.com`, and a direct request with curl was denied by this environment. Two public Redlib mirrors returned 403 or 502. Rules come from three kinds of source, and each claim says which one:
  - **Primary**: a mod post read through a snapshot mirror, or Hacker News, GitHub, vendor docs and pages.
  - **Secondary**: rule aggregators (rankhog.com, captured 2026-11-19 to 2026-11-28), news coverage, and a third-party launch plan (lodesong issue #549).
  - **Unverified**: anything only seen in a search snippet.
- I used Hacker News (the Algolia API and thread pages) for user sentiment, because its threads were readable. Reddit sentiment in this report is second hand.
- I read Anvil's own README, `docs/COMMUNITY.md`, `docs/WINDOWS-SIGNING.md` and the git log, to judge findings against what Anvil actually is. Those are local files, not web sources.
- I did not post, sign in or vote anywhere.

## Findings per tool

### LM Studio

Praise:
- Models stay as plain folders and weights that other tools can load ([HN, embedding-shape, 2026-01-29](https://news.ycombinator.com/item?id=46799477)).
- Easy UX and MLX support on Macs are the main reasons people use it ([HN thread on LM Studio 0.4, 2026-01-28](https://news.ycombinator.com/item?id=46799477)).
- Even its critics praise its llama.cpp acknowledgements page ([sleepingrobots.com, 2026-04-15](https://sleepingrobots.com/dreams/stop-using-ollama/)).
- The privacy policy says the app "does not include telemetry". Update checks send the app version, the OS and an IP address. Model searches are sent anonymized ([lmstudio.ai/app-privacy, updated 2026-10-19, accessed 2026-11-30](https://lmstudio.ai/app-privacy)).

Hate:
- It is closed source, and its terms forbid reverse engineering ([LM Studio app terms, version 2026-08-23, accessed 2026-11-30](https://lmstudio.ai/app-terms); [HN, 2026-01-28](https://news.ycombinator.com/item?id=46799477)).
- Users say it "never properly supported" most sampling settings, has some overhead compared with raw llama.cpp or MLX, and its CLI lacks features the GUI has ([HN, 2026-01-28](https://news.ycombinator.com/item?id=46799477)).
- People distrust the move into cloud and agent products ("LM Studio Bionic"). One commenter expects that any VC-backed company "will eventually pivot" ([HN, 2026-07-16](https://news.ycombinator.com/item?id=48939662)).
- There is no real portable mode. Moving the data needs a home-pointer file, and one user asked for an environment variable instead ([lmstudio-bug-tracker #2015, accessed 2026-11-30](https://github.com/lmstudio-ai/lmstudio-bug-tracker/issues/2015)). A GGUF placed directly in the root models folder is not indexed ([lmstudio-js #387, accessed 2026-11-30](https://github.com/lmstudio-ai/lmstudio-js/issues/387)).

### Ollama

Praise:
- One-command setup, a curated registry and a simple CLI. A defender said it "solved the UX problem" ([HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)).

Hate (the most-discussed piece is [The local LLM ecosystem doesn't need Ollama, 2026-04-15](https://sleepingrobots.com/dreams/stop-using-ollama/), 648 points on [HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)):
- Attribution. The issue saying the binaries ship without llama.cpp's MIT notice was opened 2024-03-16 and is still open, with no substantive maintainer reply in the visible thread ([ollama #3185, accessed 2026-11-30](https://github.com/ollama/ollama/issues/3185)).
- Models are stored as hashed blobs that other tools cannot reuse. One commenter wants "control over the damn files" ([HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)).
- Short default context makes models look "dumb" ([HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)). The docs now say the default depends on VRAM: 4k under 24 GiB, 32k at 24 to 48 GiB, 256k at 48 GiB and above ([docs.ollama.com/context-length, accessed 2026-11-30](https://docs.ollama.com/context-length)). Input beyond the context is truncated without an error ([particula.tech, accessed 2026-11-30](https://particula.tech/blog/ollama-num-ctx-silent-prompt-truncation)).
- Misleading names: `ollama run deepseek-r1` pulls a small distilled model. The Modelfile duplicates GGUF metadata. The registry offers a narrow set of quants, with no Q5, Q6 or IQ ([sleepingrobots.com, 2026-04-15](https://sleepingrobots.com/dreams/stop-using-ollama/)).
- The cloud pivot ("Ollama Turbo", web search) worries people about where prompts go ([Ollama Turbo on HN, 2025-08-05](https://news.ycombinator.com/item?id=44802414); [sleepingrobots.com, 2026-04-15](https://sleepingrobots.com/dreams/stop-using-ollama/)).
- Forced auto-updates drove at least one user away ([HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)).

### Jan

- Praise: Apache 2.0, about 46k stars, "100% offline", bundled llama.cpp, and a local OpenAI-compatible API on port 1337 ([github.com/janhq/jan, accessed 2026-11-30](https://github.com/janhq/jan)). Actively released, with v0.8.8 on 2026-10-28 ([GitHub API, accessed 2026-11-30](https://api.github.com/repos/janhq/jan/releases?per_page=1)).
- Hate: Jan's own changelog admits cold starts used to wait on network probes and version checks. v0.8.2 deferred them and added a switch to turn off the update check ([Jan changelog, 2026-06-01](https://www.jan.ai/changelog/2026-06-01-jan-v0.8.2)). I found no strong complaint thread (unverified beyond that).

### Msty

- Praise: one user, while objecting to closed source, still thanked the company for explaining its decisions (search snippet, unverified).
- Hate: closed source. Free for personal use, but commercial work needs a paid license ([msty.app/license, accessed 2026-11-30](https://msty.app/license)). The old app is being replaced by Msty Studio, with a 2-device limit on desktop ([msty.ai blog, accessed 2026-11-30](https://msty.ai/blog/transitioning-to-msty-ai)).

### GPT4All

- Hate: stalled. The last release is v3.10.0, published 2025-02-25 ([GitHub API, accessed 2026-11-30](https://api.github.com/repos/nomic-ai/gpt4all/releases?per_page=2)). Some 2026 review blogs date that release to 2026, which is wrong (see "What the sources get wrong").
- Praise: I found none worth citing for 2026.

### Open WebUI

- Hate: it moved from BSD-3 to its own license with a branding clause at v0.6.6 (2025-04-19). Changing the branding for more than 50 users in 30 days needs an enterprise license ([docs.openwebui.com/license, accessed 2026-11-30](https://docs.openwebui.com/license/)). The HN thread on the change drew 59 comments ([HN, 2025-05-06](https://news.ycombinator.com/item?id=43901575)).
- Praise: I did not research this; Open WebUI is a chat front end, not an engine manager.

### Stability Matrix (the model Anvil names itself after)

- Praise, per its README: a portable data folder, embedded Git and Python, one shared model folder for every package, and a launch-arguments UI with custom environment variables ([github.com/LykosAI/StabilityMatrix, accessed 2026-11-30](https://github.com/LykosAI/StabilityMatrix)). Actively released, with v2.17.0 on 2026-11-24 ([GitHub API, accessed 2026-11-30](https://api.github.com/repos/LykosAI/StabilityMatrix/releases?per_page=1)).
- Hate: the source is AGPL-3.0, but the binaries come under a separate EULA ([README, accessed 2026-11-30](https://github.com/LykosAI/StabilityMatrix)). Moving a portable install broke updates with "python not found" ([issue #1205](https://github.com/LykosAI/StabilityMatrix/issues/1205)). A stray empty folder broke shared model loading ([issue #1603](https://github.com/LykosAI/StabilityMatrix/issues/1603)). An update made ComfyUI exit right after launch ([issue #1510](https://github.com/LykosAI/StabilityMatrix/issues/1510)). All accessed 2026-11-30.

### Pinokio

- Praise: one-click installs of local AI apps ([HowToGeek, accessed 2026-11-30](https://www.howtogeek.com/trying-ai-models-easier-with-app/)).
- Hate: scripts run with your full user permissions ([The Rundown, accessed 2026-11-30](https://www.therundown.ai/tools/pinokio)). One issue asks why a "verified" script pulled a pickle that Hugging Face flags as unsafe ([pinokio #880, accessed 2026-11-30](https://github.com/pinokiocomputer/pinokio/issues/880)). CVE-2025-44109 is an open redirect in v3.6.23 ([SentinelOne, accessed 2026-11-30](https://www.sentinelone.com/vulnerability-database/cve-2025-44109/)). Sandbox scans flagged installers, but those are not confirmed infections ([any.run report, accessed 2026-11-30](https://any.run/report/0baa2cc51f5d82cda7699c6f4404e7352a7837f5369db2217f5854f6cd655933/f6999a1c-345b-419d-a77b-2ba3c92b2de9)).

### koboldcpp

- Praise: a single self-contained file built on llama.cpp, with extra samplers, image generation and speech ([README, accessed 2026-11-30](https://github.com/lostruins/koboldcpp)). Frequent releases, with v1.125.1 on 2026-11-22 ([GitHub API, accessed 2026-11-30](https://api.github.com/repos/LostRuins/koboldcpp/releases?per_page=1)). It is AGPL and is recommended as an open alternative ([sleepingrobots.com, 2026-04-15](https://sleepingrobots.com/dreams/stop-using-ollama/)).
- Hate: I found no current complaint source (could not determine).

### Direct competitors to Anvil (found during the research, not in the brief)

- **catapult**: a Tauri v2 GUI and TUI llama.cpp launcher. It manages llama.cpp runtime versions, recommends a backend for your hardware, scans GGUF folders, downloads from Hugging Face and saves named presets. Apache-2.0, about 102 stars. Its author now calls it "mostly obsoleted" and points users to Lemonade ([github.com/pwilkin/catapult, accessed 2026-11-30](https://github.com/pwilkin/catapult)).
- **Lemonade**: a local server and model manager sponsored by AMD, with OpenAI, Anthropic and Ollama-compatible APIs. Apache-2.0, about 6.3k stars ([github.com/lemonade-sdk/lemonade, accessed 2026-11-30](https://github.com/lemonade-sdk/lemonade)).
- **llamactl**, **llama-panel** (Tauri, macOS), **llamaMan** and **Gerbil** (built on koboldcpp) are smaller tools in the same space ([dev.to llamactl, accessed 2026-11-30](https://dev.to/lordmathis/llama-server-is-all-you-need-plus-a-management-layer-27eb); [llama-panel README](https://raw.githubusercontent.com/AlexsJones/llama-panel/v0.12.0/README.md); [llamaMan](https://github.com/nullata/llamaMan); [Gerbil, 2025-12-11](https://discuss.huggingface.co/t/gerbil-an-open-source-desktop-app-for-running-llms-locally/171421)).
- **llama.cpp itself** now has a router mode that loads and unloads several models on demand. That covers part of what llama-swap does ([DeepWiki summary, accessed 2026-11-30](https://deepwiki.com/ggml-org/llama.cpp/6.3-router-mode-and-model-management); HN commenters say the same, [2026-04-16](https://news.ycombinator.com/item?id=47788385)). The server still labels router mode experimental (secondary, [glukhov.org, accessed 2026-11-30](https://glukhov.org/llm-hosting/llama-cpp/llama-server-router-mode/)).

## Newcomer confusions

- **Which quant to download.** Community guides say to start with Q4_K_M and go higher only if VRAM is left over after weights and context ([dev.to guide, accessed 2026-11-30](https://dev.to/pat9000/gguf-quantization-and-vram-how-to-pick-q4-q5-or-q8-for-your-gpu-2026-1d0)). Bits per weight: Q4_K 4.5, Q5_K 5.5, Q6_K 6.5625, IQ4_XS 4.25 ([Hugging Face GGUF docs, accessed 2026-11-30](https://huggingface.co/docs/hub/gguf)).
- **Context costs memory.** VRAM use is weights plus KV cache plus overhead, and the KV cache grows with context. One guide estimates about 1 GB extra at 8K and more than 4 GB at 32K for an 8B model ([dev.to, accessed 2026-11-30](https://dev.to/pat9000/gguf-quantization-and-vram-how-to-pick-q4-q5-or-q8-for-your-gpu-2026-1d0); secondary, not checked against llama.cpp).
- **Silent context limits.** Ollama truncates input past the context window without an error ([particula.tech, accessed 2026-11-30](https://particula.tech/blog/ollama-num-ctx-silent-prompt-truncation)). Its default depends on VRAM ([Ollama docs, accessed 2026-11-30](https://docs.ollama.com/context-length)).
- **VRAM vs RAM, and Windows shared memory.** When VRAM runs out, the NVIDIA driver on Windows can spill into system RAM ("Sysmem Fallback") with no error from the tool ([llmconfigurator guide, accessed 2026-11-30](https://llmconfigurator.com/en/guides/troubleshooting/windows-shared-gpu-memory-slow); [NVIDIA forum on WDDM, accessed 2026-11-30](https://forums.developer.nvidia.com/t/cudamalloc-with-sysmem-fallback/347791)). I did not find an official NVIDIA page measuring the slowdown.
- **GPU layers (`-ngl`).** A CPU-only build (for example from winget) ignores the flag silently. Partial offload leaves the rest of the layers on the CPU, which slows every token ([dev.to, accessed 2026-11-30](https://dev.to/pat9000/llamacpp-ngl-when-ngl-99-still-runs-on-your-cpu-46im)).
- **Auto-fit.** llama.cpp's `--fit` defaults to on. It adjusts only the arguments you did not set, and can lower the context to make a model fit ([llama-server man page, accessed 2026-11-30](https://manpages.debian.org/unstable/llama.cpp-tools/llama-server.1.en.html); [fit-params README](https://sources.debian.org/src/llama.cpp/8064%2Bdfsg-1/tools/fit-params/README.md)). Users may not know their context was lowered (that last point is my inference).
- **MoE and active parameters.** A "30B-A3B" model still needs memory for all 30B. Only speed tracks the active 3B. Experts can sit in RAM with `--cpu-moe`, `--n-cpu-moe N` or `-ot` ([Hugging Face MoE offload guide, 2026-01-30](https://huggingface.co/blog/Doctor-Shotgun/llamacpp-moe-offload-guide); [llmhardware.io, accessed 2026-11-30](https://llmhardware.io/guides/moe-hybrid-gpu-cpu-offloading-guide)).
- **Thinking models.** Raw `<think>` tags leak into replies, budgets behave differently per model, and `--reasoning-budget 0` does not stop every model from reasoning ([LM Studio feature request #1569](https://github.com/lmstudio-ai/lmstudio-bug-tracker/issues/1569); [ramalama #2137](https://github.com/containers/ramalama/issues/2137); [forge #54](https://github.com/antoinezambelli/forge/issues/54); all accessed 2026-11-30).
- **Which engine and backend.** Newcomers find Hugging Face overwhelming, and model choice is the real hurdle ([HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)). Names mislead too: Ollama's `deepseek-r1` is a distilled model ([sleepingrobots.com, 2026-04-15](https://sleepingrobots.com/dreams/stop-using-ollama/)).
- **Tokens per second.** Benchmarks disagree a lot. The cited llama.cpp vs Ollama gap was 161 vs 89 tok/s in one test ([sleepingrobots.com, 2026-04-15](https://sleepingrobots.com/dreams/stop-using-ollama/)). Newcomers rarely separate prefill speed from decode speed (my inference; no source found).

## Power-user demands

- **Own the files.** Plain GGUF files, a model folder you choose, and no blob store ([HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385); [HN, 2026-01-29](https://news.ycombinator.com/item?id=46799477)).
- **Per-model llama.cpp settings and hot swapping**, which is why people run llama-swap and now router mode ([HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)).
- **Every sampler and flag**, not a subset ([HN, Der_Einzige, 2026-01-28](https://news.ycombinator.com/item?id=46799477)). catapult claims "full" llama-server coverage ([catapult README, accessed 2026-11-30](https://github.com/pwilkin/catapult)).
- **Open source with a real OSI license**, and no split such as an AGPL source with an EULA binary ([HN, 2026-07-16](https://news.ycombinator.com/item?id=48939662); [Stability Matrix README](https://github.com/LykosAI/StabilityMatrix)).
- **No forced updates** ([HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)), and a switch to turn off update checks, which Jan added ([Jan changelog, 2026-06-01](https://www.jan.ai/changelog/2026-06-01-jan-v0.8.2)).
- **No telemetry, no account, offline.** LM Studio and Jan advertise all three ([LM Studio privacy](https://lmstudio.ai/app-privacy); [Jan README](https://github.com/janhq/jan); accessed 2026-11-30).
- **A headless mode and a CLI as capable as the GUI** ([HN, 2026-01-28](https://news.ycombinator.com/item?id=46799477)).
- **Portable data**: Stability Matrix's movable Data folder is its headline feature ([README](https://github.com/LykosAI/StabilityMatrix)). LM Studio users ask for an environment variable ([#2015](https://github.com/lmstudio-ai/lmstudio-bug-tracker/issues/2015)).
- **Credit upstream** (llama.cpp) clearly ([ollama #3185](https://github.com/ollama/ollama/issues/3185); [HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)).
- **Export and import of settings**: I found no source for this demand (unverified). It is plausible, but I could not cite it.

## Subreddits and rules

| Venue | Fit for Anvil | Self-promotion rule | Other rules that bite | Source and date | Confidence |
|---|---|---|---|---|---|
| r/LocalLLaMA | Best fit (llama.cpp users, benchmarks) | 1/10 guideline. Affiliation must be disclosed. Engagement farming banned. | Rule 3: "primarily LLM generated copy, code" not allowed. LLM-written posts banned unless disclosed as translation. Karma minimums added around late April 2026 (threshold unknown). Own projects take the "Resources" flair, not "News". | [rankhog, captured 2026-11-19](https://rankhog.com/subreddits/localllama); [ai-radar, 2026-05-02](https://ai-radar.it/article/qualita-e-controllo-le-nuove-regole-di-r-localllama-migliorano-il-dibattito); flair from [agentagency.si, accessed 2026-11-30](https://agentagency.si/subreddits/r/localllama) | Secondary. The flair rule is unverified. |
| r/LocalLLM | Good fit | 1/10 guideline | Must be about local LLM use. Do not repost to get around a removal under review. | [rankhog, captured 2026-11-20](https://rankhog.com/subreddits/localllm) | Secondary |
| r/ollama | Medium (Anvil detects Ollama) | 9 non-promotional posts or comments for each promotional one | Be respectful | [rankhog, captured 2026-11-19](https://rankhog.com/subreddits/ollama) | Secondary |
| r/LMStudio | Medium (Anvil hard-links models to LM Studio) | Could not determine | Could not determine | rankhog returned 404, Reddit blocked | None |
| r/selfhosted | Weak (a desktop app, not a server) | Do not over-promote. Promoted apps must be production ready, with docs. | Projects under 3 months old go only in the weekly New Project Megathread (new thread each Friday). Mods remove new posts until the OP replies to a bot saying how AI was involved, even "none". | [rankhog, captured 2026-11-19](https://rankhog.com/subreddits/selfhosted); mod post "Quarter 2 Update" via [snapshot, 2026-04-08](https://reddit.sentinel-team.org/posts/1sey9ch/snapshots/2026-04-08T19%3A00%3A01.573617Z) | Primary (snapshot) plus secondary |
| r/opensource | Do not post | Under 10% promotion. Flair "Promotional" required. | Since about October 2026: no AI-made, AI-assisted or AI-focused projects. Needs about 3 or more contributors, a year of maintenance and an account over a year old. | [rankhog, captured 2026-11-28](https://rankhog.com/subreddits/opensource); [WinBuzzer, 2026-10-27](https://winbuzzer.com/2026/10/27/reddits-open-source-forum-bans-ai-assisted-projects-xcxwbn/) | Secondary, two sources agree |
| Show HN | Possible, later | Must be something people can try, with no signup. Not a "quickly-generated one-off". You must be around to discuss it. | "Don't post generated text or AI-edited text." No asking for upvotes. Show HN is currently "temporarily" restricted after a large influx. | [showhn.html](https://news.ycombinator.com/showhn.html), [newsguidelines.html](https://news.ycombinator.com/newsguidelines.html), [showlim](https://news.ycombinator.com/showlim), all accessed 2026-11-30 | Primary |

## What launch posts need

What I could check (HN threads, because Reddit threads were not readable):
- **Say how it differs from LM Studio and Ollama.** That was the first question on a local AI app launch ("how do you distinguish yourself") ([HN, 2024-02-28](https://news.ycombinator.com/item?id=39532367)). The same question opened the LocalGPT launch ("what does this offer") ([HN, 2026-02-08](https://news.ycombinator.com/item?id=46930391)).
- **Prove privacy rather than claim it.** A commenter asked how to "guarantee this app is private" ([HN, 2024-02-28](https://news.ycombinator.com/item?id=39532367)). The working form is a list of every network call, as LM Studio's privacy page does ([lmstudio.ai/app-privacy](https://lmstudio.ai/app-privacy)).
- **Be accurate about "local".** LocalGPT was attacked because "it relies on external LLM providers" ([HN, 2026-02-08](https://news.ycombinator.com/item?id=46930391)).
- **Do not let an LLM write the post.** LocalGPT got "written by an LLM" in its comments ([HN, 2026-02-08](https://news.ycombinator.com/item?id=46930391)). HN bans generated text ([guidelines](https://news.ycombinator.com/newsguidelines.html)), and r/LocalLLaMA bans primarily generated copy ([rankhog](https://rankhog.com/subreddits/localllama)).
- **Make it build and run on first try.** Build failures on Linux took over part of the LocalGPT thread ([HN, 2026-02-08](https://news.ycombinator.com/item?id=46930391)).
- **The author replies.** The recurse.chat author replied to many comments and promised fixes ([HN, 2024-02-28](https://news.ycombinator.com/item?id=39532367)). The LocalGPT thread shows no author replies ([HN, 2026-02-08](https://news.ycombinator.com/item?id=46930391)). The ranking effect is my inference, not measured.
- **State the license and credit llama.cpp.** Attribution is the most heated topic in this space ([ollama #3185](https://github.com/ollama/ollama/issues/3185); [HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)).
- **Expect malware worries for a binary.** "LM Studio may possibly be infected" reached HN from r/LocalLLaMA ([HN, 2026-03-24](https://news.ycombinator.com/item?id=47504406); I could not read the Reddit thread or learn whether it was a false positive). Unsigned Windows installers trigger SmartScreen (Anvil's own [WINDOWS-SIGNING.md](WINDOWS-SIGNING.md)).

What I could not check: screenshot counts, comparison tables and the effect of posting time on Reddit. I could not read a single successful r/LocalLLaMA launch thread.

## Prioritized list of what Anvil should do

Judged against Anvil as it is on 2026-11-30: MIT license, first commit 2026-11-28, README says most `anvil-core` parsers and UI pages "were written by a local model", screenshots come from browser preview with fixture data, update polling at startup and every 6 hours, opt-in result sharing to Convex. These are local files read for this report; the judgments are mine.

1. **P0: Decide how to present the AI-written code before posting.** r/LocalLLaMA bans primarily LLM-generated code (secondary source). r/selfhosted requires an AI involvement statement. r/opensource bans AI-assisted projects. Show HN warns against quick one-offs. One approach: lead with it honestly ("built with a local model, tests first, here is the loop"), since that is on-topic for r/LocalLLaMA. Whether mods accept that is unknown.
2. **P0: Replace the fixture screenshots with real ones** from the desktop app on real hardware, and say which GPU. Posting mock data as product shots invites the "is this real" question.
3. **P0: Add a "Network and privacy" section to the README** listing every outbound call: the update check (when, and what it sends), Hugging Face search and downloads, GitHub for engine installs, and Convex only when sharing is on. Also say there is no telemetry and no account, and it works offline. Model it on [LM Studio's policy](https://lmstudio.ai/app-privacy).
4. **P0: Add a setting to turn off the automatic update check**, or confirm one exists. I found only a manual "Check for updates" button in `src/pages/Settings.tsx` (grep only, not tested). Forced updates drive users away ([HN](https://news.ycombinator.com/item?id=47788385)), and Jan added this switch ([changelog](https://www.jan.ai/changelog/2026-06-01-jan-v0.8.2)).
5. **P0: Ship signed installers, or warn people in the post.** The Azure Artifact Signing setup is wired but turns on only once the secrets exist (`docs/WINDOWS-SIGNING.md`).
6. **P0: Put a "What it changes on disk" section near the top of the README.** Say it writes only under `~/Anvil` (`ANVIL_HOME`), exposes models to LM Studio by hard link, and leaves other engines' folders alone. List the installers it may run. Answer the Pinokio-style "runs arbitrary scripts" worry: say exactly which official installers it calls and how they are verified.
7. **P0: Credit llama.cpp, llama-swap and every engine by name and license** in the README and the app.
8. **P1: A comparison table** against LM Studio, Ollama, Jan, catapult and Lemonade covering license, telemetry, model storage, flag coverage, benchmarks and portability. Be honest where they win: Lemonade has AMD backing and multi-engine APIs, LM Studio has MLX.
9. **P1: Say exactly how far flag coverage goes, and offer a raw extra-arguments field.** Power users ask for every flag; catapult claims full coverage.
10. **P1: Make newcomer help part of the fit panel.** Show weights, KV cache and overhead separately. Warn about Windows shared-memory spill. Show MoE total vs active parameters, and suggest `--n-cpu-moe` when experts do not fit. Show when `--fit` lowered the context. Label thinking on or off.
11. **P1: Move the developer build steps (MinGW, "this PC") out of the README's top half.** A launch reader needs a download link and a two-line quick start.
12. **P1: Add a "Limitations" section**: platforms actually tested, engines only detected vs managed, no MLX (if true), project age.
13. **P2: Export and import of profiles and settings** (TOML already makes this nearly free). The demand is unverified, so this stays low priority.
14. **P2: Support llama.cpp router mode as a profile target** alongside llama-swap.
15. **P2: A short demo GIF or video** of install, download, fit check and benchmark.

## Launch checklist

- [ ] Real screenshots from the desktop app, GPU named, no fixture data
- [ ] README top: one line on what it is, download links, a two-line quick start
- [ ] "Network and privacy" section listing every outbound call; no telemetry, no account, works offline
- [ ] Setting to turn off update checks (or documented if it already exists)
- [ ] "What it changes on disk" section (`~/Anvil`, `ANVIL_HOME`, hard links, installers it runs)
- [ ] Signed Windows installer, or a SmartScreen note plus SHA-256 hashes in the release
- [ ] llama.cpp and other upstreams credited with their licenses
- [ ] Comparison table, including catapult and Lemonade
- [ ] Limitations section, including that the project is new (first commit 2026-11-28)
- [ ] AI involvement statement written in your own words
- [ ] Post text and comments typed by hand, not generated (HN rule; r/LocalLLaMA rule 3)
- [ ] Before posting, open each subreddit's sidebar yourself to confirm the rules and flair, since this report could not read them directly
- [ ] Check your own account against the 1/10 or 9:1 ratios and r/LocalLLaMA's karma minimum
- [ ] r/LocalLLaMA first, with "Resources" flair if it exists, disclosing "I built this"
- [ ] r/selfhosted only as a top-level comment in the current New Project Megathread, then reply to the AI-involvement bot
- [ ] Skip r/opensource
- [ ] Show HN later, once it is easy to try with no signup and Show HN is no longer restricted ([showlim](https://news.ycombinator.com/showlim))
- [ ] Block out the first few hours after posting to reply to comments
- [ ] Do not cross-post the same text everywhere on the same day (r/LocalLLM forbids reposting to get around a removal)

## What the sources get wrong

- GPT4All's last release date: some 2026 reviews put v3.10.0 in February 2026. The GitHub API says 2025-02-25 ([API, accessed 2026-11-30](https://api.github.com/repos/nomic-ai/gpt4all/releases?per_page=2)). One review also says the team "ships new versions regularly", which the release list contradicts ([search summary of markaicode.com, unverified](https://markaicode.com/vs/gpt4all-vs-ollama/)).
- Ollama's default context: its Modelfile reference has said 2048, its FAQ 4096, and its context page now gives VRAM tiers ([SSD Nodes on the conflict, accessed 2026-11-30](https://www.ssdnodes.com/learn/ollama-context-length-num-ctx); [Ollama docs](https://docs.ollama.com/context-length)).
- Hugging Face's GGUF docs call Q8_0 "legacy" and "not used widely" ([HF docs, accessed 2026-11-30](https://huggingface.co/docs/hub/gguf)), while community guides recommend Q8 when VRAM allows ([dev.to](https://dev.to/pat9000/gguf-quantization-and-vram-how-to-pick-q4-q5-or-q8-for-your-gpu-2026-1d0)).
- Stability Matrix advertises open source (AGPL-3.0) but ships its binaries under a separate EULA ([README](https://github.com/LykosAI/StabilityMatrix)).
- LM Studio says it has no telemetry, but its update check sends the version, OS and IP, and model searches are sent anonymized ([privacy policy](https://lmstudio.ai/app-privacy)). That is not a contradiction, but "no telemetry" alone is not "no network".
- An HN commenter says Ollama was not obliged to credit llama.cpp ([HN, 2026-04-16](https://news.ycombinator.com/item?id=47788385)). The MIT license requires the notice in binary distributions, which is what issue #3185 is about ([ollama #3185](https://github.com/ollama/ollama/issues/3185)).
- Pinokio "malware" reports: sandbox verdicts are automated, show low detection counts, and describe install-script behaviour. They are not confirmed infections ([Hybrid Analysis](https://hybrid-analysis.com/sample/f8b4937bec1803707aa38429879ab73d6928b888fc534b080d9811d3940230f3/65a2e640cc4f9115320f841e)).

## Could not determine

- The exact current text of any subreddit rule, read from Reddit itself. Every Reddit rule above is from a mirror snapshot or an aggregator.
- r/LocalLLaMA's karma threshold, its flair list, and whether a project built mostly through an LLM coding loop counts as "primarily LLM generated code" there.
- r/LMStudio's rules, in full.
- Whether r/selfhosted's 3-month threshold is in the rule text. The April 2026 mod post does not state it; aggregators do.
- What successful r/LocalLLaMA launch posts contained (screenshot count, tables, post length). No thread was readable.
- Whether the March 2026 LM Studio malware report was a false positive.
- Current complaints about koboldcpp and Jan. I found no strong threads.
- Whether Anvil's update check can already be disabled. A grep found no toggle; I did not run the app.
- Export and import of settings as a user demand: no source found.

## Addressed on the ws/ux branch (2026-11-30)

- P0 3 and 6: [PRIVACY-AND-SAFETY.md](PRIVACY-AND-SAFETY.md) lists every folder, every network call and the uninstall steps; Settings, About shows the same with folder sizes. The README links it.
- P0 4: Settings, Privacy and updates turns automatic update checks off (`update_checks`); the manual check still works.
- P1 9: profiles take raw arguments (split like a shell, appended last), `[extra]` flags and environment variables, with a live preview of the exact command and warnings when a raw flag repeats one Anvil already sets.
- P1 10 (part): a glossary (32 entries, including MoE total vs active parameters, VRAM vs RAM with the Windows shared-memory spill, offload with `--n-cpu-moe`, thinking) and a ? next to the settings that use those words. The first-run guide explains the machine in plain words and suggests an engine and a first model that fits.
- P2 13: export and import of profiles and settings as JSON or TOML, with a preview before anything changes. Sharing, the community server and the install id never travel.
- Portable mode (`portable.flag` next to the program, or `ANVIL_HOME`), a `Ctrl+K` command palette and a shortcut sheet.

Still open: P0 1 (how to present the AI-written code), 2 (real screenshots from the desktop app on real hardware; the ones in docs/screenshots come from the browser preview), 5 (signing), 7 (credits), and P1 8, 11, 12.

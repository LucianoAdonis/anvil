# Benchmarks in Anvil

Pick a run type on the Benchmarks page, then an engine, a model and the thinking state. Every run records the thinking it asked for and the thinking it actually saw, the parallel slots of its profile, and (on NVIDIA cards) a GPU timeline.

Use [Verify a build change](GUIDED-VERIFICATION.md) for a four-run llama.cpp comparison in both orders. [Choose what to share](GUIDED-VERIFICATION.md#choose-what-to-share) explains local exports, cards, verification reports and Community submissions.

## Run types

| Run type | What it does | Read it as |
|---|---|---|
| Speed suite | One suite (quick, standard, deep): time to first token, prefill and decode speed, parallel throughput. | The engine's speed on this model. |
| Thinking off and on | The same suite twice, thinking off then on, saved as a pair. | What thinking costs here: seconds per request and tokens, side by side. Never an engine comparison. |
| Parallel sweep | Short requests 1, 2, 4 and 8 at a time (levels can be changed). | Total throughput against concurrency, and the gain over one request. |
| Quality check | Anvil's own 41 questions with exact answers, scored automatically. | Accuracy next to time. See below. |
| Multi-agent | 1, 2, 4 and 8 simulated coding agents at once. | Throughput, latency p50/p95, fairness and cache reuse. See [MULTI-AGENT.md](MULTI-AGENT.md). |
| Tool check | Seven tool tasks against 40 fake local tools, through Chat's tool loop, with every tool in full and with the loadout. | Whether the model really calls tools here, and whether sending only the needed tools helps. See below. |
| Code check | Ten small JavaScript projects the model edits with tools, graded by hidden tests. | Whether this model can fix real code here, with time and energy per solved task. See below. |

## Repeat this test

Use a saved local run as a baseline when you change an engine build, context size, slot count or cache setting. Change one thing at a time and keep the same model file and machine.

1. Open the result in **Benchmarks** and choose **Repeat this test**. You can also choose **Repeat a test** at the top of the page and select a saved baseline.
2. Review the workload and compare the baseline with the loaded setup. Anvil looks for a loaded local chat model with the same public model ID and engine type. Choose the instance if several match. If none match, load the model yourself and choose **Refresh setup**. A file name alone cannot confirm that the weights are identical.
3. Check the reported build, context, parallel slots, quantization, KV cache and flash attention. **Assumed** values come from the saved profile. An unknown value means the server did not confirm it. Anvil leaves the running server alone and uses the saved thinking and sampler settings even if you have edited the profile since then.
4. Choose **Run repeat**. Anvil rechecks the target and stops if the reviewed setup has changed or the reported context is too small for the suite. A successful run saves a separate result and opens a comparison with the baseline on the left. To return later, open the new result and choose **Compare with baseline**. Deleting the original leaves the repeat intact and removes that comparison.

Speed suites reuse the recorded scenarios. A thinking pair runs both halves and links the matching half. A parallel sweep retains its concurrency levels. Multi-agent runs retain their levels and turn count. Code checks keep the number of passes. Quality, tool and code checks require the same workload version. Imported, hosted and remote tests and unsupported or incomplete workloads need a new local baseline.

To check one intended setup change against fixed deadlines, start in **Home → Latest results → Change plans**. The [walkthrough](CHANGE-PLANS.md) covers direct repeats, local decisions and the command-line check.

### Read the change

**Improved** means a shorter time, a higher rate or a better score. For example, a drop from 200 to 150 ms for the first token is a 25% improvement. If writing also drops from 100 to 90 tokens per second, that is a 10% regression. Check the measure that matters for your workload.

- **Within noise** means the change in a sampled median is smaller than twice the larger coefficient of variation of the two samples, or the two quality accuracy intervals overlap. A repeat can help confirm the direction.
- **Review** means a warning, missing observation or insufficient evidence makes the direction unreliable. Sampled rates and wait times require at least three measurements on each side. Check the original notes. A change in parallel slots can affect several measures at once.
- **Unchanged** means the measurements agree at the displayed precision. Accuracy changes are shown in percentage points (pp), and solved tasks use the difference in counts.
- Anvil refuses a comparison if the requested or effective thinking state differs. Check for a model that ignored the request before rerunning.

The comparison is local. Opening a review does not start an engine, load a model, run inference or publish a result.

## Before you run

The card at the top lists running programs that would skew a test: games, other model servers, browsers with many tabs, capture tools. Anvil only reports them and never closes anything. The scan runs when the page opens and on **Check again**, not when the engine changes: the servers of the engines about to be tested (the selected one and every engine with a queued run) are set aside on the page instead, so switching engines or queueing runs on several engines needs no new scan. The list folds to one line unless something would likely change the results.

## Queue

**Add to queue** saves the run as the form describes it (run type, engine, model, suite, thinking or profile, levels, label). Add as many as you like, on any mix of engines, reorder them, then press **Run N queued**, or set **Start at** to begin at a time of day. Runs go strictly one at a time. Before each one Anvil detects the engines again; a run whose engine is not answering, or whose model the engine no longer lists, is skipped with the reason and the queue goes on. **Pause between runs** (30 seconds by default) lets GPU clocks and temperature settle. The queue keeps going when you open another page and is saved between launches (a queue that was running comes back stopped). Hosted runs are not queued, because their API key is never stored.

LM Studio and Ollama load a listed model when a request names it, so a queue can move between their models on its own. llama.cpp and Strata serve the model they were started with, so start those before the queue reaches them.

## Strata

Anvil benchmarks Strata as it is running: its run config decides MTP drafting, the context and the slots, and Anvil records what it measured. There is nothing to switch on in Anvil to get drafting. To compare contexts, start Strata with a run config made for each one. With one slot (its default) Strata serves one request at a time, so parallel tests and multi-agent levels show requests queueing; that is expected, not a fault (see [OPTIMIZE.md](OPTIMIZE.md) for the measured numbers). Strata's own `strata bench run` protocol is separate and is not run by Anvil.

## Suites and the context they need

Every test sends a prompt of a set size and asks for at most a set number of tokens back. On llama.cpp and llamafile the prompt is sized with the server's own tokenizer (`POST /tokenize`); elsewhere it is estimated at about 4 characters per token, and the result says which. A request needs that much context loaded, plus 10% headroom for tokenizers that count differently. The page shows the need per suite (in the suite list and above the test table) and per test:

| Suite | Tests: prompt / max output (runs) | Context needed per request |
|---|---|---|
| Quick | chat 64 / 256 (5), prefill-4k 4096 / 128 (5) | 4.5K |
| Standard | chat 64 / 256 (5), long-output 64 / 1024 (5), prefill-4k 4096 / 128 (5), prefill-16k 16384 / 128 (3), parallel-4 64 / 256 (4 at once, 5 rounds) | 17.7K |
| Deep | chat (8), long-output 64 / 2048 (5), prefill-4k (5), prefill-16k (3), prefill-32k 32768 / 128 (3), parallel-4 and parallel-8 (5 rounds each) | 35.3K |

Quick stays about a minute on a mid-range GPU by dropping its parallel test (parallel requests are in Standard and the parallel sweep) rather than cutting runs.

## Reading the numbers honestly

- **Runs and spread.** Every suite scenario runs at least 5 times (the 16K and 32K prompts 3 times, each after one unmeasured request of the same size; the parallel sweep 3 rounds per level; the capability probe 2). Each rate is shown as the median ± the standard deviation across runs, with the mean and range on hover. Every scenario gets the noise check on the number it is read for (decode speed for short prompts, prefill speed for long ones, total throughput per round for parallel requests): more than 10% spread makes the run noisy, and a scenario with fewer than 3 runs says it is too few to check.
- **Output length.** Every rate sits next to the output tokens it was measured over ("256 of 256"). Long output asks for a fixed length: `ignore_eos` is sent to engines that honour it (llama.cpp, llamafile, llama-swap, vLLM, SGLang, TabbyAPI, LocalAI). LM Studio and Ollama cannot fix the length, so a long answer may stop early; a request under 80% of its target is flagged **ended early**, and such a scenario is never compared as a full-length run.
- **Where each setting came from.** The result records the model, quant, context, slots, KV cache type, flash attention and thinking with a source: the engine's own report (LM Studio's model list, Ollama's `/api/ps`, llama.cpp's `/props`, plus the KV cache type and flash attention from the command line of a llama-server on this machine), the profile (assumed, not verified), or unknown. When the engine reports something other than what the profile says, the result is marked **settings not verified** and names the settings that differed. Shares send context and slots only when the engine reported them.
- **Prompt cache and cut prompts.** Client prefill speed counts only the prompt tokens the server did not take from its cache (`cached_tokens` or llama.cpp `cache_n`). A single-request scenario whose prompt mostly came from the cache, or a long prompt the server counted as much shorter than asked (Ollama cuts a prompt to its context without an error), is marked noisy.
- **GPU readings.** GPU sampling (NVIDIA only, through `nvidia-smi`) adds notes on temperature, but never changes validity and does not read clocks or throttle reasons.
- **Slots.** A scenario that sends more requests at once than the engine has slots is noted as queued ("parallel-4 ran on 1 slot: requests queued"): it measures requests waiting their turn, not running together.

When the selected model reports a loaded context smaller than that (LM Studio, Ollama, llama.cpp and llama-swap report it), the tests that do not fit are marked, a warning explains how to fix it, and Run asks before it starts. A model that is listed but not loaded loads with the engine's own default, which may be smaller (Ollama's default is often 4K). llama.cpp and the servers built on it split the loaded context between parallel slots, so the parallel tests need the context times the slot count there. The rule is `bench::suite::context_needed` in anvil-core and `src/components/bench/context.ts` in the app.

## Start a model from Benchmarks

When no running engine lists a chat model, the page shows **Start a model** (and **Load a model** opens it at any time). Pick an installed engine (LM Studio, Ollama or llama.cpp), a model it has on disk and a context (the selected suite's need rounded up to 4K, at least 8K). Anvil shows the exact commands before it runs them:

- LM Studio: `lms server start`, then `lms load <key> -y -c <context>`.
- Ollama: `POST /api/generate` with `keep_alive: 30m` and `options.num_ctx` set to the context.
- llama.cpp: `llama-server -m <file> -c <context> --host 127.0.0.1 --port 9931 -lv 4 --jinja` (a quick launch Anvil can stop on the Engines page). Slots and GPU layers are llama.cpp's own: 4 slots sharing one cache, and every layer that fits on the GPU. `-lv 4` is there when the build has that log level, so the Engines page can read back what llama.cpp applied. Thinking is left to the model. With the context field empty, the start is sized like any quick launch: 32K when the model allows more and 32K fits in GPU memory, otherwise no `-c` and llama.cpp sizes it (`--fit`). The card shows the exact line before it runs, built by the same code that starts the server. The port is llama-server's own default, 9931, or the next free one when another program holds it. When a server already serves the model, Anvil selects it instead of starting a second one, and says that nothing was started. When another model holds the port, the card says so instead of a command and offers **Use port N** and, for a server Anvil started, **Replace**; either shows its command first, and Load runs it.

While it loads, a progress bar shows the elapsed time and the engine list refreshes every 2 seconds until the engine reports the model as loaded; then it is selected as the benchmark target. For a llama-server Anvil started, its own run is checked first: one that exits before it is ready is reported with why (a known cause or its last log line), and it counts as ready only when it serves the chosen file, never because another server answers on that port. After 15 minutes Anvil stops waiting and says so. **Go to Engines** opens the Engines page for anything else. With nothing ready, the page also looks for engines every 10 seconds on its own.

## Observed thinking

On Home and Benchmarks, the fastest-run colors group results by both the requested thinking setting and what Anvil observed. Older runs with no observation can only earn a color alongside other runs with no observation. Mixed runs stay visible without a color because the model may have used thinking on different requests.

Anvil never trusts the requested thinking state alone. It reads four signals from every response: reasoning text (`reasoning_content` or `reasoning`), a `<think>` block in the visible content (or a lone `</think>` when the template opened the block in the prompt), `completion_tokens_details.reasoning_tokens`, and completion tokens far above the visible text (more than twice the estimate plus 64). The result stores `thinking_requested` and `thinking_observed` (off, on or mixed, with counts per signal). A run that asked for off and saw thinking is marked **thinking forced by engine**, flagged noisy, and shown with a warning.

Comparisons are refused when the requested or the observed thinking of the two results differ. Imported llmbench files follow the same rule (their `reasoning_seen`, `inline_think` and `hidden_tokens` fields; a few hidden tokens from Strata's drafting bookkeeping are not counted as thinking).

## Engine capabilities

"Probe the selected engine" runs three checks with thinking off and stores the latest result per engine and model:

- **JSON schema**: three requests with a strict `response_format` JSON schema whose text field is capped at 40 characters while the source text is long. "Enforced" means all three answers fit; otherwise callers must validate and retry.
- **Parallel gain**: total tok/s with four requests at once over one at a time. Near 1.0 means requests queue.
- **Thinking off honoured**: every probe request is checked with the observed-thinking detector.

## GPU sampling

`nvidia-smi` is read once a second during a run: VRAM used, utilization, temperature and power. The result keeps the timeline; the page shows it live while running. When VRAM reaches 95% of the card the run is flagged: past that point Windows can spill model data into shared system memory and decoding slows down sharply without any error. Other GPU vendors are not sampled yet.

**Power and energy** cover one local NVIDIA GPU with the most VRAM, including all workloads on that device. The CPU, other GPUs and the rest of the computer are excluded. Apple Silicon runs have no power readings from this sampler.

- Watts (W) show draw. The sampled peak can miss short spikes. The average weights each interval by its actual length.
- Watt-hours (Wh) estimate energy. Anvil averages the two readings at each interval’s ends, multiplies by elapsed seconds, adds those contributions and divides by 3,600. For example, 120 W over 30 seconds is 1 Wh.
- Missing or invalid readings and gaps longer than two sampling periods are skipped. A single reading gives a peak only. Older results with samples are summarized when opened, leaving the saved file untouched.
- Read the duration beside Wh. The power window can cover several tests, while the speed on a card describes one scenario. Dividing those two numbers would give a misleading efficiency figure.

## Study repeated checks

Open a saved Quality, Tool or Code check in **Benchmarks** and choose **Study repeated checks**.
Anvil reads up to 3, 5, 10 or 20 local trials ending at the selected result. Reload after changing saved history.
The study never contacts an engine or reruns a task.

**Which trials qualified?** lists the trial dates and exclusions. Matching requires the same versions,
local engine, model identifier, endpoint class and port, recorded hardware, profile, engine snapshot,
code pass count and requested and observed thinking. Anvil checks the item observations and totals
against the built-in task bank. It skips ambiguous IDs, unfamiliar tasks and conflicting settings.
Records alone cannot establish the actual weights or unreported settings.

The study keeps failed requests, missing attempts, blank quality replies and ungraded code attempts
separate from wrong answers. Original scores remain unchanged. Diagnostic trials include noisy, invalid
or incomplete runs and runs with request or grading failures. **Hide diagnostic trials** excludes them
and looks farther back for eligible trials. Other attempts can still appear in the breakdown.

**Task history** identifies recurring misses and changes by item. A pattern needs at least three valid,
complete trials in which that item received a grade. A blank reply provides no grade for that item.
A recurring miss means the item had a wrong attempt in at least two such trials. A code task can split
between passing and failing within one trial. Passes do not increase the number of trials.
The tool view pairs each task across both menus within each eligible trial. The code view counts
attempts by pass position. Use failure flags to decide where to inspect further.

These are repeated observations of specific public checks. They cannot establish general model quality,
causality or statistically independent evidence. **Review and export counts** previews the exact Markdown
before local save or copy. The summary includes all groups and shown trials even when the task table
is filtered. It omits dates, item IDs, model and machine details, prompts, answers, edits and tool calls.

## Quality check

41 short questions written for Anvil: 13 arithmetic word problems, 10 "what does this Python program print", 8 JSON extractions checked against a schema and expected values, and 10 format instructions (line counts, prefixes, word counts, case, forbidden letters). Thinking is stripped before scoring. `scripts/verify-quality.py` recomputes every arithmetic answer and runs every program to confirm the expected outputs.

To set a local model beside a hosted (frontier) one, choose the quality run type and fill in the hosted endpoint, its model id and its API key; the key is sent as a bearer token and never stored. Hosted APIs may reject the thinking switch fields (`reasoning_effort`, `chat_template_kwargs`); choose thinking "default" for them, and the observed thinking still records what happened.

This is Anvil's own quick check. It catches a broken quant, a wrong chat template or a model that ignores instructions, and shows what thinking buys in accuracy against what it costs in time. It is not a substitute for published benchmarks or indices.

## Tool check

Whether a model works with tools depends on the model, its chat template and the engine's tool-call parser, and the template's "supports tools" flag does not tell you. The tool check runs seven short tasks through Anvil's own tool loop (the code Chat uses) against 40 fake tools that answer at once and never leave the PC:

| Task | Passes when |
|---|---|
| single-call | it calls `get_weather` for Lima and gives the temperature |
| pick-tool | it finds `convert_currency` among 40 tools and gives 95,000 CLP |
| two-calls | it gets the weather for Lima and Oslo and gives both |
| chain | it searches for the invoice file, reads it and gives the total |
| recover | a date in the wrong format gets an error; it fixes the call and the event is created |
| no-tool | it answers 12 x 12 without calling anything |
| number-arg | it calls `set_timer` with 90 as a number, not text |

Each task runs twice: with all 40 tool descriptions in full, and with the **loadout** (the five tools that match the message plus `anvil__find_tools`, see [TOOLS.md](TOOLS.md#token-efficiency-tool-loadout-and-skills-on-demand)). Answers are greedy (temperature 0) and thinking is recorded like any run. The result shows, per way of sending tools: tasks passed, tool description tokens per step, bad calls (unknown tools, arguments that are not JSON), calls written as text instead of made, and seconds per task; and a verdict: **Works with tools** (at least 80% with every tool), **Works with tools when only the needed ones are sent** (80% only with the loadout), or **Not reliable with tools**. Tool checks are not shared to Community yet. In the tool check the loadout pass always uses the loadout, whatever the size of the list, so the two passes can be compared. First real runs (L's Mac, 2026-12-16, llama.cpp b12359, thinking off): Qwen3.5-9B Q4_K_M passed 7 of 7 with all tools and 6 of 7 with the loadout; Qwen3.8-27B UD-Q3_K_XL passed 7 of 7 both ways; neither made a bad call or wrote a call as text.

Code: `crates/anvil-core/src/bench/toolcheck.rs`.

## Code check

Can this model, on this engine, fix real code? The code check gives it ten small JavaScript projects, one at a time. It gets the task and five tools (list, read, write and edit files, run the visible tests) through the same tool loop as Chat. When it stops, hidden tests it never saw decide whether the task is solved; what the model says about its work does not count.

| Task | What it takes |
|---|---|
| pages | an off-by-one in a pager, with its edge cases |
| duration | a parser for `1h30m` that also refuses wrong input |
| rename | a function whose behaviour changes, used in four files in different ways |
| cache | a least recently used cache with expiry and three separate bugs |
| csv | quotes, line breaks inside quotes and Windows line ends |
| invoice | only the symptom is given; the causes are in other files |
| limiter | async jobs with a limit, in order, that survive failures |
| graph | build steps in dependency order, with exact errors for cycles |
| formula | a calculator with precedence, functions and errors |
| history | undo and redo with nested groups that can fail |

**What the numbers mean.** The score is tasks solved. Time per task is the middle value. Energy per solved task is what the GPU used in the whole run divided by the solved attempts: the GPU only, not the whole PC, and only where Anvil can read GPU power (NVIDIA). With three runs per task it is per solved attempt. An unsolved task shows the first hidden test that failed and keeps what the model wrote.

**Once or three times.** Once runs greedy (temperature 0). Three times runs at temperature 0.6 with a different seed each time, and a task counts only when every run solved it, so it also shows how steady the model is. Compare results only when they ran the same number of times. On the command line: `anvil run code-check --url URL --model ID --passes 3` (1 to 5).

**Against a paid model.** To see how far your local model is from a hosted one, run the check on both. For the hosted run, choose the code check, fill in the hosted endpoint, its model id and your API key, and type the prices per million tokens from the provider's price page. Then tick both results and compare them: tasks solved, total time and cost, next to the GPU energy of the local run.

- Any API that takes OpenAI-style chat requests with tools should work, at an `https://` address. Anvil asks before it starts, because the provider charges your account.
- **Stop at** is a spending limit ($2 unless you change it). It needs the prices. Anvil checks it before every request, so the last reply can go a little over. A run stopped by it keeps the finished tasks and is marked invalid.
- The cost is an estimate from the tokens the provider reports, not its bill. Without a price for cached input, that input is counted at the full price.
- The provider receives the ten test projects and what the model does with them, never your files. The key is not stored in the result.
- The provider decides how much its model thinks, so Anvil sends no thinking setting and records what the replies showed. That is why this pair is compared for the outcome, never as an engine race.
- The time includes the network and any wait while the provider limits requests; the result says how long that wait was.

**Limits.** The model may add tests of its own, but not change the ones it was given. Each task gets 30 steps and 10 minutes; running out counts as not solved unless the work left behind passes. Load the model with at least 16K of context per request; with less, the result is marked noisy. Replies are capped at 4,096 tokens a step with thinking off and 16,384 otherwise, and at a third of the context.

**Is it safe to run?** Yes. The projects exist only in memory, and their code runs in a small JavaScript engine built into Anvil (QuickJS) that has no files, processes, network or timers, with limits on time and memory. Nothing the model writes ever runs outside it, and no Docker is needed. The result file keeps the text of unsolved tasks, so you can read what went wrong.

It is Anvil's own check, ten tasks in one language, not a published benchmark: a difference of one task between two models means little. The tasks are public in this repository, so later models may have seen them. Code checks are not shared to Community yet.

First real runs (RTX 5090, 2026-12-24, llama.cpp b13525, 32K of context, thinking off, once): Qwen3.5-9B Q4_K_M solved 2 of 10 (19 s per task, 21 Wh of GPU energy per solved task) and Qwen3.8-27B UD-Q4_K_XL solved 6 of 10 (16 s, 16 Wh). They ran before the model could add its own tests, so later scores can differ a little.

Code: `crates/anvil-core/src/bench/codecheck/`. Each task is a text file in `tasks/` that also holds a right solution and a plausible wrong fix; a unit test checks that the hidden tests tell them apart.

## Share a result as a card

Choose **Make a card** on Benchmarks or on a saved result. Flip the preview to check the hardware and settings. Copy a link or save both sides as a PNG. The QR code opens the same card. Very long labels may leave no room for a QR code.

- Start with a valid or noisy local Anvil result with hardware and a single-request speed. The front shows median chat decode speed, falling back to the first single-request test. A noisy run is marked. Context appears only when reported by the engine.
- Select up to five results from the same machine with matching requested and effective thinking states. Choose bars or a list. Slots are shown per result when known. Check that models, suites and settings match before drawing conclusions about engines.
- **Include GPU power** adds average draw on eligible single-GPU runs. A single result also shows estimated energy and sampling time. Uncheck the option to omit these readings from the image and link.
- Customize the title, labels, colours and optional name. Anvil remembers the style and name locally. Hidden details stay out of the link.
- Making a card and using **Copy link** upload nothing. Anyone with the link can read or edit its figures. Sharing to [Community](COMMUNITY.md) is separate. Previews of that link use a common picture because the browser leaves the card data after the # out of the page request.
- **Get a short link** puts the card online instead. Chats preview its own speeds, its QR code is easier to scan, and the dialog copies code to embed it in a page or a README. It is public until you delete it from the same dialog. Official builds only. Details: [COMMUNITY.md](COMMUNITY.md#card-links).

The app and site share the same renderer and link format. Run `pnpm site:card` before serving `site/card/` locally.

## llmbench files

"Import llmbench result" reads an `llmbench-result/2` file from [local-llm-benchmarks](https://github.com/LucianoAdonis/local-llm-benchmarks) into the results list. Export sits next to Import: **Export all** (or **Export N selected** when results are ticked) saves them as JSON (`anvil-results/1`), Markdown (the same report as the detail view) or llmbench files (one per result), and the Export menu in a result's detail does the same for that result. The llmbench export writes any Anvil result in that format; `llmbench report` reads it. The export names the tool `anvil` with its own protocol and workload versions, so `llmbench compare` refuses to race it against llmbench's own prompts, which differ. The full Anvil result rides along under `anvil_result`, so importing an export back loses nothing.

## Check performance targets

Open a saved local speed result in Benchmarks and expand **Check performance targets**. Set a first-token deadline, a full-reply deadline, a minimum writing speed, or a combination. Clear any limit you do not need. Set the percentage of requests that should meet every enabled limit together. You can isolate a scenario such as short chat. **Save limits** stores just those numbers on the device for the next result. The scenario selection resets each time.

For example, require the first token within 500 milliseconds and at least 20 tokens per second on four out of five short chats. One late reply and a different slow reply leave only three of five that meet both limits.

```sh
anvil targets RUN_ID --scenario chat --first-ms 500 --min-tps 20 --meet 80 --json --gate
```

By default all scenarios are checked separately and every request must qualify. Fractions round up to a whole request. Check the details for the positions of misses among the saved successful replies. Failed requests are counted separately. Observed p95 timings use the nearest rank with at least 20 complete timed requests in that scenario. A small sample cannot establish future reliability.

**Review** means the measurement could not establish the outcome. Noisy or incomplete trials, unconfirmed thinking, unreported parallel slots, errors and early endings can block a pass. A writing-speed target needs measured token counts and a streamed reply. The CLI flag `--gate` makes a missed target or a review return a failing exit status. The check applies to one saved suite, parallel sweep or single side of a thinking pair. It never starts a server.

## Compare groups of trials

Select four to sixteen distinct saved local speed results. In **Compare groups of trials**, assign two to eight results to each side. Review the initial chronological split before comparing. For example, put three runs on the original build in A and three runs after the upgrade in B.

Keep the same model, engine family, recorded machine, Anvil version, workload and confirmed thinking state across both groups. Use a single recorded configuration in each group. A change in more than one setting measures the combined change. The study relies on saved model identifiers and machine summaries. It cannot prove that two files with identical names have identical weights or that machines are physically the same.

Each row checks every A run against every B run with the repeat comparison rules. Three trials on each side produce nine pairs from six trials. These pairs share measurements and are not independent samples. **All improved** or **All regressed** requires unanimity. **No clear direction** means the readings stayed unchanged or within noise. **Mixed** covers inconsistent outcomes, including a combination of improvements and readings within noise. **Review** means a comparison was unreliable. Expand a row to open an individual pair.

```sh
anvil study A1 A2 A3 vs B1 B2 B3 --pairs
anvil study A1 A2 A3 vs B1 B2 B3 --json --gate
```

Replace A1 through B3 with the saved result IDs. The optional gate accepts only unanimous improvements and measurements with no clear direction. It gives no guarantee of equal performance. A refusal, regression, mixed evidence or review returns a nonzero exit code. The JSON includes measurement values, thinking, slots, context and categories of changes. It excludes identifiers and free text. Comparing groups leaves the original repeat links unchanged.

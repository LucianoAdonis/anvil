# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Anvil is a Tauri 2 desktop app: the UI is React in the system webview (WebView2 on Windows, WKWebView on macOS). Windows and macOS are both first-class; Linux compiles in CI but is untested and not released.

## Users

Facts marked [inferred] come from the README, the docs and L's request of 2026-12-05, and wait for L's confirmation.

- Primary [inferred]: people who run language models on their own hardware and already use at least one engine (llama.cpp, LM Studio, Ollama, KoboldCpp, MLX-LM, Strata). They tune context, quantization, KV cache and parallel slots, compare engines and models, and care about measured tokens per second, VRAM headroom and whether a model fits. The local-model community (r/LocalLLaMA and similar) is the audience L wants Anvil to win over.
- Secondary: newcomers with a capable PC or Mac who want a first model running. The first-run guide, the glossary and the help tips serve them; an experience-level setting that hides explainers for experts is being added in a parallel thread.
- Situation [inferred]: a desktop window kept open beside a terminal, an editor or a game, often for long sessions while models load, downloads run and benchmarks sample the GPU. Many users keep their desktop in dark mode.

## Product Purpose

Anvil manages local LLM engines and models in one place and measures them with standard, repeatable tests. It finds and installs engines from their official sources, starts and stops them from profiles, keeps one model library shared across engines, estimates whether a model fits in memory, chats with the running engine, and benchmarks speed, parallel throughput and quality with deterministic prompts.

Success: a user sees at a glance what is running, what fits and how fast it is, and trusts the numbers enough to act on them and share them.

## Positioning

Engines ship their own interfaces; Anvil is the workbench across them. It drives llama.cpp, LM Studio, Ollama, MLX-LM and others side by side, shares one model library between them with hard links instead of copies, and benchmarks every engine with the same deterministic suites, recording thinking state and parallel slots so results compare honestly.

## Operating Context

- Runs locally. No account, no telemetry; the network is used only on the user's action (downloads from official sources, opt-in community sharing, update checks that can be turned off).
- Long-running jobs are normal: engine starts take seconds to minutes, downloads are gigabytes, benchmarks run from a minute to an hour with live GPU sampling.
- A status bar shows engines, VRAM, RAM and jobs. Ctrl+K opens a command palette; Ctrl+1 to Ctrl+9 jump to pages; `?` lists shortcuts.
- Browser preview mode (`pnpm dev`) answers every command from `src/test/fixtures.ts`; it is used for screenshots and design checks, and `#page=<id>&theme=light|dark` opens a page directly.

## Capabilities and Constraints

- Pages: Home, Dashboard, Chat, Engines, Models, Discover, Your build, Profiles, Benchmarks, Community, Speed simulator, Other benchmarks, Integrations, Tools, Hardware, Glossary, Settings, Optimize.
- Engines: llama.cpp (with its router and llama-swap), LM Studio, Ollama, KoboldCpp, llamafile, Strata, MLX-LM, vLLM, SGLang, TabbyAPI, text-generation-webui, LocalAI, Lemonade, Jan, GPT4All, Msty Studio, Basalt and Magnitude (these two detect and connect only), and any OpenAI-compatible server.
- The UI talks to Rust only through `src/lib/api.ts`; page tests mock that module.
- Results never store full model paths or server addresses (`public_model_id`, `endpoint_class`).
- Benchmarks always record the thinking state and parallel slots; thinking is off by default; results with different thinking states are never compared as a race.
- Engines and models come only from official sources; a command is shown before it runs; nothing elevates silently.
- Theme choice is System, Light or Dark; System follows the OS live.
- The app must work offline, so any typeface it uses ships inside the app. [inferred]
- Copy: no em dashes in prose (AGENTS.md).

## Brand Commitments

- Name: Anvil. The in-app subtitle is "Local LLM workbench".
- The anvil glyph (`assets/anvil-mark.svg`) and the app icon (`assets/anvil-icon.svg`); `src/components/ui/BrandMark.tsx` draws the same shapes.
- Engine logos are each project's official mark, shown as given (`docs/ENGINE-LOGOS.md`). Tool brands whose terms restrict logos get monograms (L's choice in PR 26).
- [inferred] No other visual commitment is binding: the current palette, typography and the spark motif may be replaced.

## Evidence on Hand

- Sample data for every page: `src/test/fixtures.ts` and `src/lib/devMock.ts`.
- Screenshots of every page in both themes: `docs/screenshots/`.
- Measurements and the benchmark method: the local-llm-benchmarks repository and `docs/RESULTS-exia.md`.
- No testimonials, user counts or press exist; none may be invented.

## Product Principles

1. Numbers first: measured speed, memory and fit are the product. Show them plainly, with the conditions that produced them (thinking, slots, context, quant).
2. Honest by construction: label measured, estimate and rule of thumb; never rank unlike runs.
3. Show the command: every action that touches the system says what it runs before it runs.
4. Expert by default, safe for newcomers [inferred]: help is present but quiet, and experts can turn it off.
5. Local and private: nothing leaves the machine unless the user sends it.

## Accessibility & Inclusion

- Every action is reachable from the keyboard (command palette, shortcuts, visible focus).
- WCAG AA contrast in both themes; reduced motion is honoured.
- Translations are planned (Spanish first, ROADMAP.md), so layouts must tolerate longer strings.

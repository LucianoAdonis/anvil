# Contributing to Anvil

Thanks for helping. Anvil is young, so issues that describe a real setup (your engines, GPU and OS) are as valuable as code.

## Set up

See the README for prerequisites. Then:

```sh
pnpm install
pnpm tauri dev        # the app
cargo test -p anvil-core
pnpm test
pnpm typecheck
```

## How the code is organised

- `crates/anvil-core`: all logic, with unit tests next to it. Parsing and calculation are pure functions; network and process code is a thin layer on top.
- `crates/anvil-cli`: the `anvil` command.
- `src-tauri`: Tauri commands and job events over `anvil-core`.
- `src/`: the React UI. `src/lib/api.ts` is the only bridge to Rust, and page tests mock it.

## Rules

- Tests never start engines, load models or download files. Use fixtures.
- Benchmarks and profiles record the thinking state and parallel slots; thinking is off by default.
- Results never contain full model paths or server addresses.
- Engines and models are downloaded only from their official sources, and a command is shown before it runs.
- Keep pull requests small and focused; the PR template has the checklist.

Agent-written code is welcome under the same rules; see [AGENTS.md](AGENTS.md) for how this repo uses a local model.

## Benchmark results

Measurements and engine write-ups go to [local-llm-benchmarks](https://github.com/LucianoAdonis/local-llm-benchmarks), not here.

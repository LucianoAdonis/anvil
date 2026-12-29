# AGENTS.md

Rules for coding agents (Claude, or a local model through `scripts/local-dev.py`) working in this repo.

## Commands

- Rust tests: `cargo test -p anvil-core` (one module: `cargo test -p anvil-core library::gguf`)
- UI tests: `pnpm test` (one page: `pnpm exec vitest run src/pages/Models.test.tsx`)
- Types: `pnpm typecheck`
- App: `pnpm tauri dev`; CLI: `cargo run -p anvil-cli -- <command>`
- On this Windows PC the GNU toolchain needs MinGW on `PATH` (see README).

## Rules

- Never start engines, load models or download files in tests. Use fixtures (`crates/anvil-core/tests/fixtures`, `src/test/fixtures.ts`).
- Pure logic goes in `anvil-core` with unit tests next to it; network and process code stays thin on top.
- The UI talks to Rust only through `src/lib/api.ts`. Page tests mock that module (`src/test/mockApi.ts`).
- Benchmarks and profiles always record the thinking state and parallel slots; thinking is off by default. Never compare results with different thinking states as an engine race.
- Never store full model paths or server addresses in results (`public_model_id`, `endpoint_class`).
- Download engines and models only from official sources; show a command before running it; never elevate silently.
- The app speaks English and Spanish. In a translated part, wrap texts in `t()` and add the Spanish to `src/lib/es.ts` (`docs/LANGUAGES.md`).
- No em dashes in prose.

## Delegating to the local model

1. Write the interface, doc comments and tests first (`todo!()` bodies for Rust).
2. Write a task file (`goal`, `edit`, `context`, `protect`, `check`, `notes`); see the header of `scripts/local-dev.py`.
3. `python scripts/local-dev.py task.json` (defaults: LM Studio at `http://127.0.0.1:1235/v1`, model id `local-coder-mtp`; override with `--base-url` / `--model`). It runs up to 5 rounds, switches thinking on from round 3, restores the files when it fails, and never lets the model edit Rust test blocks or protected files.
4. Review the diff yourself. The check's exit code decides, not the model's summary.
5. Run two tasks at once at most (LM Studio loaded with `--parallel 2`), each in its own git worktree, sharing one `CARGO_TARGET_DIR`.

# Contributing to Anvil

Thanks for helping. Anvil is young, so issues that describe a real setup (your engines, GPU and OS) are as valuable as code.

## Start with one change

Before your next engine update, try the [field guide](docs/REPEAT-FIELD-GUIDE.md) or [guía en español](docs/REPEAT-FIELD-GUIDE.md#en-español). If Anvil gets in the way, [report the first blocked step](https://github.com/LucianoAdonis/anvil/issues/new?template=bug_report.yml) with the version and what you expected. Omit private paths, addresses, prompts and credentials. A correction to the guide or a small regression test is a good first pull request. [See suggested tasks and checks](docs/GROWTH.md#make-a-first-contribution-small).

## Set up

See the README for prerequisites. Then:

```sh
pnpm install
pnpm tauri dev        # the app
cargo test -p anvil-core
pnpm test
pnpm typecheck
```

To try the real app on Linux after a change to a page, a command or something kept on disk, run
`scripts/app-check.mjs`. It takes under a minute and needs `webkit2gtk-driver` and `xvfb`; the
commands are at the top of the file. It opens every page, sends a PDF and a folder from Chat, and
checks what a restart keeps, with a small stand-in for llama.cpp and a temporary data folder.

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
- For dependency, icon or packaging changes, run `pnpm licenses:check`. Follow the [license review](docs/licensing/README.md#reproduce-the-checks) before refreshing notices or changing exceptions.

Agent-written code is welcome under the same rules; see [AGENTS.md](AGENTS.md) for how this repo uses a local model.

## Adding or changing a text

The app speaks English and Spanish. Details in [docs/LANGUAGES.md](docs/LANGUAGES.md). For any text a person reads, write `t("Your text")` and add its Spanish to `src/lib/es.ts`. `pnpm test` names every text that is missing one.

## Publishing news and engine listings

Edit [data/feed.json](data/feed.json) and run `python3 -B scripts/test_site_feed.py`. GitHub Pages publishes the feed on merge to main. See [the publishing guide](docs/FEED.md) for examples, expiry and corrections.

## Cutting a release (owner)

Complete the [Windows distribution checklist](docs/licensing/README.md#before-the-next-windows-release) and record the evidence with the release verification.

1. Bump the version in `src-tauri/tauri.conf.json`, `package.json` and the `[workspace.package]` of `Cargo.toml` to the same `x.y.z`, run `cargo check` so `Cargo.lock` follows, and mention `x.y.z` in `.github/release-notes.md`. `node scripts/check-version.mjs` checks the three files (CI runs it on every pull request).
2. Merge, wait for CI on `main`, then push the tag `vx.y.z`. A tag with a hyphen (`v0.7.0-rc.1`) is a prerelease; its files may carry `0.7.0-rc.1` or the plain `0.7.0`.
3. `release.yml` runs CI again on the tagged commit and refuses a tag that does not match the version (`check-version.mjs --tag`), before it builds anything. If a later step fails, "Re-run all jobs" picks up the draft release it already made (not on the SignPath path: push a new tag there, see [docs/SIGNING.md](docs/SIGNING.md)).

## Benchmark results

Use the [benchmark form](https://github.com/LucianoAdonis/local-llm-benchmarks/issues/new?template=benchmark-submission.yml) for measurements or link your original write-up. Include both builds, slots, requested and observed thinking, repeated measurements and warnings. The [companion repository's contribution guide](https://github.com/LucianoAdonis/local-llm-benchmarks/blob/main/CONTRIBUTING.md) describes the separate protocol for dataset pull requests.

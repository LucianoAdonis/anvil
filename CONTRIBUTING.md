# Contributing to Anvil

Thanks for helping. Anvil is young, so issues that describe a real setup (your engines, GPU and OS) are as valuable as code.

## Start with one change

Before your next engine update, try the [field guide](docs/REPEAT-FIELD-GUIDE.md) or [guía en español](docs/REPEAT-FIELD-GUIDE.md#en-español). If Anvil gets in the way, [report the first blocked step](https://github.com/LucianoAdonis/anvil/issues/new?template=bug_report.yml) with the version and what you expected. Omit private paths, addresses, prompts and credentials. A correction to the guide or a small regression test is a good first pull request. [See suggested tasks and checks](docs/GROWTH.md#make-a-first-contribution-small).

### First contribution without an installation

Compare the [English worksheet](https://anvil.neorgon.org/blog/anvil-0-14-0/comparison.md) or [plantilla en español](https://anvil.neorgon.org/es/blog/anvil-0-14-0/comparison.md) with the [field guide](docs/REPEAT-FIELD-GUIDE.md). Could another person tell which build ran first, what stayed fixed and when the result was inconclusive? Pick one missing instruction or unclear label. [Edit the guide on GitHub](https://github.com/LucianoAdonis/anvil/edit/main/docs/REPEAT-FIELD-GUIDE.md) and explain the confusion in your pull request. One language is enough.

También puedes contribuir en español sin instalar Anvil. Compara la plantilla con la [guía](docs/REPEAT-FIELD-GUIDE.md#en-español). Si falta un paso o una frase se presta a confusión, [propón el cambio](https://github.com/LucianoAdonis/anvil/edit/main/docs/REPEAT-FIELD-GUIDE.md) y explica por qué ayuda a repetir la prueba.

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
commands are at the top of the file. It opens every page, sends a PDF, a scan and a folder from Chat, and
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

1. Bump the version in `src-tauri/tauri.conf.json`, `package.json`, the top-level `version` in `CITATION.cff` and the `[workspace.package]` of `Cargo.toml` to the same `x.y.z`, run `cargo check` so `Cargo.lock` follows, and mention `x.y.z` in `.github/release-notes.md`. `node scripts/check-version.mjs` checks all four files (CI runs it on every pull request).
2. Merge through a pull request and wait for all nine checks on `main`. Run `gh workflow run release.yml --ref main` for a read-only check of the release version, notes, scripts and cross-platform CI. It creates no tag or draft.
3. Only the owner can push a `v*` tag. Tag the reviewed commit on `main` once. Release tags cannot be moved or deleted. Use `vx.y.z` for stable releases. An ordinary prerelease such as `v0.7.0-rc.1` is public. Reserve `-check.N` for [draft-only signing rehearsals](docs/SIGNING.md#5-verify-the-release-workflow).
4. After CI and the tag check, inspect the commit, workflow and signing scripts before approving the `release` deployment in Actions. The official workflow requires the updater key and password, the Community submit key, and Mac signing and notarization credentials. It checks the draft inventory and updater metadata before publication. If a runner fails, rerun the failed jobs against the same draft. For SignPath, check the [signing policy](docs/SIGNING.md) before retrying.
5. Check the [Zenodo archive and author ORCID](docs/releases/0.13.0-preflight.md#after-publication) before announcing a DOI. Adapt the checks to the new tag.

## Benchmark results

Use the [benchmark form](https://github.com/LucianoAdonis/local-llm-benchmarks/issues/new?template=benchmark-submission.yml) for measurements or link your original write-up. Include both builds, slots, requested and observed thinking, repeated measurements and warnings. The [companion repository's contribution guide](https://github.com/LucianoAdonis/local-llm-benchmarks/blob/main/CONTRIBUTING.md) describes the separate protocol for dataset pull requests.

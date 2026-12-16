# Signing Anvil's Windows releases with SignPath Foundation

Status: wired in `.github/workflows/release.yml`, not active. It turns on by itself once the four SignPath settings below exist; until then Windows builds are unsigned and the run log says so. Checked 2026-11-30 against SignPath's docs and terms of that date.

Why SignPath: Azure Artifact Signing ([WINDOWS-SIGNING.md](WINDOWS-SIGNING.md)) is only offered to individuals in some countries, and not in Chile. [SignPath Foundation](https://signpath.org) signs open-source projects for free with its own certificate, after checking that each file was built by this repository's GitHub workflow. The publisher users see is **SignPath Foundation**, not Anvil's author; projects cannot get a certificate in their own name ([terms](https://signpath.org/terms)).

The public side is [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md), linked as "Code signing policy" from the README, the landing page and every release's notes, as the terms require.

## How a signed release is built

A Tauri release carries two separate signatures:

| Signature | Purpose | Key lives in |
|---|---|---|
| Authenticode (this guide) | Windows trusts the `.exe` / `.msi` | SignPath's HSM, used only through approved signing requests |
| Tauri updater signature (`.sig`) | The app trusts its own update bundles | `TAURI_SIGNING_PRIVATE_KEY` secret; back it up offline |

SignPath signs files after the build, not during it, and it cannot sign inside an NSIS installer (it can sign inside an MSI, but the NSIS installer is what the updater downloads). So the Windows leg of the release job runs like this:

1. `pnpm tauri build --no-bundle` builds `anvil-app.exe`; `cargo build -p anvil-cli --release` builds `anvil.exe`.
2. Both go up as a GitHub Actions artifact and SignPath signs them: **signing request 1**, configuration [`binaries.xml`](../.signpath/artifact-configurations/binaries.xml).
3. `scripts/assert-authenticode.ps1` checks the signatures, and the signed exe is copied back over the unsigned one.
4. `pnpm tauri bundle --bundles nsis,msi --no-binary-patching --no-sign` packs the signed exe into both installers. `--no-binary-patching` matters: by default Tauri writes the bundle type into the exe at this point, which would break its signature. (Checked locally on 2026-11-30: with the flag, the exe inside both the NSIS and the MSI installer is byte-identical to the one handed in.)
5. The installers go up as a second artifact: **signing request 2**, configuration [`installers.xml`](../.signpath/artifact-configurations/installers.xml).
6. After checking those signatures, `pnpm tauri signer sign --app-version <version>` computes each installer's updater `.sig` on the **signed** bytes (a `.sig` made before Authenticode signing would not match the file users download), and the installers, their `.sig` files and the signed CLI are uploaded to the draft release.
7. The `publish` job then writes `latest.json` from the `.sig` files and publishes the release, as before. A failed or timed-out signing request fails the build job, so the release stays a draft and nothing unsigned is published by accident.

Each signing request waits for a person to approve it in SignPath: **two approvals per release**. The job waits up to an hour for each (`SIGNPATH_WAIT_SECONDS` changes that).

Known limits:

- The NSIS uninstaller (`uninstall.exe`, generated inside the installer) and NSIS's own plugin DLLs stay unsigned. SignPath's terms allow unsigned components inside a signed package.
- SignPath can refuse to sign builds from a re-run ([build policies](https://docs.signpath.io/trusted-build-systems/github)). If a release run fails after round 1, delete the draft and push a new tag instead of pressing "Re-run".
- The app and CLI versions must match: `tauri.conf.json`'s `version` and `Cargo.toml`'s workspace version. The artifact configurations only accept binaries whose ProductVersion equals that version, and the workflow stops early with a clear error when they differ.

## Which Windows signer runs

The variable `WINDOWS_SIGNING` picks one; unset means `auto`.

| Value | Result |
|---|---|
| `auto` (default) | SignPath when its four settings exist, otherwise unsigned with a warning |
| `signpath` | SignPath; the run **fails** if a setting is missing, so a misconfiguration cannot ship unsigned |
| `azure` | Azure Artifact Signing ([WINDOWS-SIGNING.md](WINDOWS-SIGNING.md)); fails if one of its six settings is missing |
| `none` | Unsigned |

Azure is no longer chosen automatically: a fork that has Azure configured must set `WINDOWS_SIGNING=azure`. macOS signing is unchanged ([MACOS.md](MACOS.md)).

## Owner checklist

### 1. Get the repository ready (before applying)

SignPath Foundation reviews the project against its [terms](https://signpath.org/terms). What it asks for, and where Anvil stands:

- [x] OSI-approved license, no proprietary code, no commercial dual license: MIT, everything in the repo.
- [x] Already released in the form to be signed, and the download page describes what it does: [releases](https://github.com/LucianoAdonis/anvil/releases), [landing page](https://anvil.neorgon.com/).
- [x] A code signing policy page with the attribution line, the team roles and a privacy statement: [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md), linked as "Code signing policy" from the README, the landing page and the release notes. Merge it to `main` before applying, so the link SignPath opens works.
- [x] Binaries built from source by an automated build on GitHub-hosted runners: `release.yml` uses only `ubuntu-latest`, `windows-latest` and `macos-latest`.
- [x] Product name and version on every signed file (the "metadata restrictions"): the app exe gets them from Tauri, the CLI from `crates/anvil-cli/build.rs`, the installers from Tauri's templates; both artifact configurations enforce `Anvil` and the release version.
- [ ] **MFA on your GitHub account.** <https://github.com/settings/security>: two-factor authentication must be on. Also turn it on for your SignPath account when you first sign in there. The terms require it for every team member, on both.
- [ ] **No self-hosted runners.** <https://github.com/LucianoAdonis/anvil/settings/actions/runners> should list none.
- [ ] **Protect `main` and the release tags** with rulesets. The release workflow, its scripts and `.signpath/` decide what gets signed, so the terms ask for changes to them to be reviewed and history to stay intact. A minimal set that keeps pushing to `main` yourself working (no pull request required, but no force-push and no deleting):

  ```powershell
  $repo = "LucianoAdonis/anvil"
  '{"name":"main","target":"branch","enforcement":"active","conditions":{"ref_name":{"include":["~DEFAULT_BRANCH"],"exclude":[]}},"rules":[{"type":"deletion"},{"type":"non_fast_forward"}]}' |
    gh api -X POST "repos/$repo/rulesets" --input -
  '{"name":"release tags","target":"tag","enforcement":"active","conditions":{"ref_name":{"include":["refs/tags/v*"],"exclude":[]}},"rules":[{"type":"deletion"},{"type":"non_fast_forward"},{"type":"update"}]}' |
    gh api -X POST "repos/$repo/rulesets" --input -
  ```

  Stricter, and what SignPath's optional `ruleset_constraints` policy can check: add `{"type":"pull_request","parameters":{"required_approving_review_count":0,"dismiss_stale_reviews_on_push":false,"require_code_owner_review":false,"require_last_push_approval":false,"required_review_thread_resolution":false}}` to the `main` rules, so every change, yours included, lands through a pull request. Check the result at <https://github.com/LucianoAdonis/anvil/settings/rules>.
- [ ] **Actions settings.** <https://github.com/LucianoAdonis/anvil/settings/actions>: pick the strictest approval option for workflows from fork pull requests, so nobody else's pull request runs workflows unseen. Then <https://github.com/LucianoAdonis/anvil/settings/environments>, `release`: limit deployments to selected tags, pattern `v*`, so only release tags can read the signing token.
- [ ] **Optional, worth considering: say during first run that update checks are automatic.** The terms ask software that sends data to other systems to describe it in a privacy policy, show it during installation and let users turn it off. Anvil's network calls go to named, public services, are listed in [PRIVACY-AND-SAFETY.md](PRIVACY-AND-SAFETY.md), and the automatic update check can be turned off; the first-run guide links to that list but does not name the update check itself. One more line there would close the gap if SignPath asks.

### 2. Apply

- [ ] Open <https://signpath.org/apply> and fill in the form. The form loads in the browser, so this guide cannot list its fields; have these ready:
  - Project: **Anvil**, <https://github.com/LucianoAdonis/anvil>, license **MIT**.
  - One line on what it does: "A desktop app and CLI that installs local LLM engines, manages GGUF models and benchmarks them."
  - Download page: <https://github.com/LucianoAdonis/anvil/releases> (and <https://anvil.neorgon.com/>).
  - Code signing policy: <https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md>.
  - Build system: GitHub Actions on GitHub-hosted runners, workflow `.github/workflows/release.yml`.
  - What is signed: the Windows NSIS and MSI installers, the app exe inside them and the CLI exe (all built from this repository; no third-party binaries are signed).
  - Team: you (`LucianoAdonis`) as author, reviewer and approver.
- [ ] Wait for SignPath's answer; they may ask for changes or reject at their discretion.

### 3. Set up the SignPath project (after acceptance)

SignPath sets up an organization and a project for Anvil in <https://app.signpath.io>. In it:

- [ ] **Note the organization ID** (organization settings) and the **project slug** (on the project page; for example `anvil`).
- [ ] **Note the signing policy slug** that signs with SignPath Foundation's release certificate. OSS projects usually get a `test-signing` and a `release-signing` policy; use the release one, and make sure you are its approver.
- [ ] **Trusted build system**: link the project to GitHub.com (the "GitHub.com" trusted build system) so the connector accepts this repository's runs. If SignPath offers its GitHub App for audit-log checks, install it on `LucianoAdonis/anvil` only.
- [ ] **Two artifact configurations**, with exactly these slugs, each pasted from the repo file: `binaries` from [`.signpath/artifact-configurations/binaries.xml`](../.signpath/artifact-configurations/binaries.xml), `installers` from [`.signpath/artifact-configurations/installers.xml`](../.signpath/artifact-configurations/installers.xml). The repo copies are the reviewed source; when you change one, paste it again.
- [ ] **A CI user with an API token**: create a CI user, give it the **submitter** role on the signing policy (and nothing more), and create its API token ([SignPath: API tokens](https://about.signpath.io/redirects/connectors/api-token)). Keep the token only in GitHub (next step).

### 4. Store the settings in GitHub

The token is a secret and goes into the `release` environment, so only release runs can read it; the IDs and slugs are not secret, so they are variables:

```powershell
$repo = "LucianoAdonis/anvil"
gh secret set SIGNPATH_API_TOKEN --repo $repo --env release        # paste the token when asked
gh variable set SIGNPATH_ORGANIZATION_ID --repo $repo --body "<organization id>"
gh variable set SIGNPATH_PROJECT_SLUG --repo $repo --body "anvil"
gh variable set SIGNPATH_SIGNING_POLICY_SLUG --repo $repo --body "release-signing"
gh variable set WINDOWS_SIGNING --repo $repo --body "signpath"     # optional: fail instead of shipping unsigned
gh variable set SIGNPATH_WAIT_SECONDS --repo $repo --body "3600"   # optional: approval wait per request

gh secret list --repo $repo --env release
gh variable list --repo $repo
```

`gh secret set` without `--body` reads the value from a prompt, so it stays out of your shell history. The updater key (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) is unchanged.

### 5. Cut a test prerelease

A tag with a hyphen becomes a prerelease, which the in-app updater never offers, so this is safe to do on `main`:

```powershell
git switch main; git pull
git tag v0.3.0-sign.1        # the installers are named after tauri.conf.json's version, not the tag
git push origin v0.3.0-sign.1
gh run watch --repo LucianoAdonis/anvil (gh run list --repo LucianoAdonis/anvil --workflow release --limit 1 --json databaseId --jq '.[0].databaseId')
```

1. When the Windows job reaches "SignPath: sign the binaries (round 1)", approve the request in SignPath (you get an email; the run summary links the request too). Then approve round 2 ("installers") the same way.
2. When the run is green, download the installers and the CLI from the prerelease and check them:

   ```powershell
   gh release download v0.3.0-sign.1 --repo LucianoAdonis/anvil --pattern '*.exe' --pattern '*.msi' --pattern '*.sig' --pattern latest.json --dir sign-test
   Get-ChildItem sign-test\*.exe, sign-test\*.msi | ForEach-Object { Get-AuthenticodeSignature $_ } | Format-Table Path, Status, @{n='Signer';e={$_.SignerCertificate.Subject}}
   ```

   Every `Status` must be `Valid` and the signer `SignPath Foundation`. Install the NSIS one and check the installed `anvil-app.exe` the same way (per-user install, by default under `%LOCALAPPDATA%\Anvil`). `latest.json` must list `windows-x86_64` with the setup exe.
3. Delete the test prerelease when you are done, if you like: `gh release delete v0.3.0-sign.1 --repo LucianoAdonis/anvil --cleanup-tag`.

### 6. After the first signed release

- [ ] Remove the "Status: not active yet" note from [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md).
- [ ] In `site/index.html`, change `data-windows-signing="off"` to `data-windows-signing="signpath"` on the `<html>` tag: the download note and the SmartScreen answer switch to the signed wording.
- [ ] In the README, change the four places that say Windows builds are unsigned: the paragraph under the download links, the Windows row of "Where things stand", "Releases and signing" (drop "That is not active yet, so today's Windows builds are unsigned") and the FAQ answer "Is it signed?".

## Repository settings the workflows rely on

No file can enforce these; set them once in GitHub (Settings) and keep them:

- [ ] Every signing secret (`TAURI_SIGNING_PRIVATE_KEY` and its password, `APPLE_*`, `SIGNPATH_API_TOKEN`, `AZURE_*`, `ANVIL_SUBMIT_KEY`) lives only in the `release` environment, not at repository level.
- [ ] The `release` environment allows deployments only from tags matching `v*`, with the owner as required reviewer.
- [ ] A tag ruleset lets only the owner create, move or delete `v*` tags.
- [ ] Branch protection on `main` requires CI and "Require review from Code Owners" (`.github/CODEOWNERS` lists `.github/`, the release and signing scripts and `src-tauri/tauri*.json`).
- [ ] The Claude GitHub App (used by `claude-fix.yml`) has no `workflows` permission, so it cannot change `.github/workflows/`.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Run log: "Windows code signing is not configured" | One of `SIGNPATH_API_TOKEN` (in the `release` environment or the repo), `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG` is missing or misspelled. |
| The signing step times out | Nobody approved within `SIGNPATH_WAIT_SECONDS` (default 3600). Delete the draft release and push a new tag. |
| `create-release` fails: "tag ... does not match version" | The version files were not bumped to the tag (see "Cutting a release" in CONTRIBUTING.md). Delete the tag, bump, tag again. |
| SignPath rejects the request: origin verification failed | The run is a re-run, a job ran on a self-hosted runner, the token's user is not allowed to submit to that policy, or the project is not linked to GitHub.com. |
| SignPath rejects the request: the artifact does not match the configuration | The configuration in SignPath differs from the repo copy, or the build produced other file names. `node --test scripts/signpath-config.test.mjs` checks the repo copies against the build. |
| ProductVersion / product name restriction fails | `tauri.conf.json` and `Cargo.toml` versions differ, or the CLI lost its `build.rs`. |
| "is not validly signed" from `assert-authenticode.ps1` | SignPath returned a file without a valid signature; do not ship it. Check the signing request in SignPath. |
| Installed apps do not see the release | `TAURI_SIGNING_PRIVATE_KEY` is missing, so no `.sig` and no `latest.json`. |

## References

- [SignPath Foundation terms](https://signpath.org/terms) (eligibility, code signing policy, roles, MFA, what may be signed, metadata restrictions) · [Apply](https://signpath.org/apply)
- [SignPath: GitHub trusted build system](https://docs.signpath.io/trusted-build-systems/github) (artifact upload, origin verification, build and SCM policies)
- [signpath/github-action-submit-signing-request, action.yml](https://github.com/SignPath/github-action-submit-signing-request/blob/main/action.yml) (inputs; pinned to v3.2, commit `a2c5b60`)
- [SignPath: artifact configuration syntax](https://docs.signpath.io/artifact-configuration/syntax) and [reference](https://docs.signpath.io/artifact-configuration/reference) · [SignPath demo repository](https://github.com/SignPath/github-actions-demo) (the `.signpath/artifact-configurations/` layout)
- [Tauri CLI reference](https://v2.tauri.app/reference/cli/) (`build --no-bundle`, `bundle --no-binary-patching`, `signer sign --app-version`) · [Tauri updater](https://v2.tauri.app/plugin/updater/)
- [GitHub: rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) · [GitHub CLI: gh secret set](https://cli.github.com/manual/gh_secret_set)

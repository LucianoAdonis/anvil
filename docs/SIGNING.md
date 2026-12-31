# Signing Anvil's Windows releases with SignPath Foundation

**Recommendation for Chile, reviewed 2026-12-27.** Follow up on the existing [SignPath Foundation](https://signpath.org/) application. The [public policy](../CODE_SIGNING_POLICY.md) records that Anvil applied. The repository has no active Windows signer. Windows builds remain unsigned. The separate updater signature is already in use.

| Option | Fit for Anvil |
|---|---|
| [SignPath Foundation](https://signpath.org/terms) | Free for accepted open-source projects. The published criteria focus on project trust and build provenance and list no exclusion for Chile. Acceptance is discretionary. Windows shows **SignPath Foundation** as publisher. The GitHub workflow and both signing configurations are already in the repository. |
| [Certum Open Source Code Signing](https://shop.certum.eu/open-source-code-signing-on-simplysign.html) | Paid fallback for a personal identity. The shop lists €49 and an “Open Source Developer” prefix. Its SimplySign desktop and mobile apps would require a different release procedure. Confirm [ID verification](https://support.certum.eu/en/code-signing-required-documents/) for a Chilean resident, the term, total price and supported automation before buying. |
| [SSL.com individual validation](https://www.ssl.com/products/software-integrity/code-signing/iv/) | Consider this if displaying a personal name and using [cloud signing](https://www.ssl.com/products/software-integrity/signing-service/) justify a paid certificate and service. Confirm Chilean ID support and CI pricing first. |
| [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) | Public Trust for individuals is limited to the US and Canada. Chile is also absent from the organization list. Private Trust does not give public Windows users a trusted publisher. Keep the [Azure integration](WINDOWS-SIGNING.md) available to eligible forks. |

**Before enabling the token** check MFA on GitHub and SignPath, protect `main` and `v*` tags, restrict the `release` environment to those tags and require approval for outside contributors’ workflows. Include the [release history](https://github.com/LucianoAdonis/anvil/releases), [v0.11.4 installer and updater results](releases/0.11.4-verification.md#installer-and-updater-results), public signing policy and two XML configurations in the follow-up. Ask SignPath to confirm the one-maintainer approval arrangement. Only advertise signing after a verified stable release. SmartScreen can still warn.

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
- SignPath can refuse to sign builds from a re-run ([build policies](https://docs.signpath.io/trusted-build-systems/github)). Check the project’s build policy before retrying a failed run. Preserve published tags and signing records.
- The app and CLI versions must match: `tauri.conf.json`'s `version` and `Cargo.toml`'s workspace version. SignPath checks ProductVersion on each PE file. The MSI rule checks the summary subject, so also verify the ProductVersion property in the MSI database.

## Which Windows signer runs

[The release selector](../scripts/windows-signing.mjs) reads `WINDOWS_SIGNING`. Set `REQUIRE_WINDOWS_SIGNED=true` after approval to stop unsigned builds before packaging. The stable installer check also enforces that variable.

| Value | Result |
|---|---|
| `auto` (default) | SignPath with all four settings. No settings gives a warning and an unsigned build. Partial configuration stops the release. |
| `signpath` | Requires all four SignPath settings |
| `azure` | Requires all six [Azure settings](WINDOWS-SIGNING.md) |
| `none` | Unsigned unless signing is required |

[Mac signing](MACOS.md) runs independently.

## Owner checklist

### 1. Check repository settings

Review the [Foundation conditions](https://signpath.org/terms) and the [GitHub pipeline policy](https://docs.signpath.io/trusted-build-systems/github). This checklist includes Anvil’s own release safeguards. Only the Foundation can decide eligibility.

- [x] Original Anvil code is [MIT licensed](../LICENSE).
- [x] Verified the [v0.11.4 Windows payloads, notices and source archives](releases/0.11.4-verification.md#licensing-and-package-integrity). Repeat the [distribution checks](licensing/README.md) on each release.
- [ ] Confirm how the Foundation treats the linked WebView2 loader, system libraries, bundled font and remaining artwork. Check each component against its open-source and commercial dual-licensing conditions.
- [x] Already released in the form to be signed, and the download page describes what it does: [releases](https://github.com/LucianoAdonis/anvil/releases), [landing page](https://anvil.neorgon.com/).
- [x] The [Code signing policy](../CODE_SIGNING_POLICY.md) identifies the team, planned attribution and privacy practices. The README and home page link to it.
- [ ] Use **Code signing policy** as the link text on download and release pages. The v0.11.4 notes link to the policy under “Windows signing is pending”. Keep the pending status visible until signing is verified.
- [x] The [release workflow](../.github/workflows/release.yml) builds from source on GitHub-hosted runners.
- [x] The [v0.11.4 files](releases/0.11.4-verification.md#signing) carry the expected product name and version. The [artifact configurations](../.signpath/artifact-configurations/) restrict the name and version for PE files. The MSI rule checks its summary subject. Verify the MSI product version separately.
- [ ] **MFA on your GitHub account.** <https://github.com/settings/security>: two-factor authentication must be on. Also turn it on for your SignPath account when you first sign in there. The terms require it for every team member, on both.
- [x] No [self-hosted runners](https://github.com/LucianoAdonis/anvil/settings/actions/runners) registered.
- [x] [Repository rules](#repository-settings-the-workflows-rely-on) protect `main`, release tags and the signing environment. Recheck the settings before enabling a Windows signer.
- [ ] **Optional, worth considering: say during first run that update checks are automatic.** The terms ask software that sends data to other systems to describe it in a privacy policy, show it during installation and let users turn it off. Anvil's network calls go to named, public services, are listed in [PRIVACY-AND-SAFETY.md](PRIVACY-AND-SAFETY.md), and the automatic update check can be turned off; the first-run guide links to that list but does not name the update check itself. One more line there would close the gap if SignPath asks.

### 2. Follow up on the existing application

- [ ] Gather links to [independent use and contributions](GROWTH.md#when-to-revisit-signing), versioned third-party notices and the [Windows payload review](licensing/README.md). Keep release automation and maintainer examples separate from independent evidence.

- [ ] Locate the original [application](https://signpath.org/apply) receipt, date or case ID before considering another submission. Keep account details private. Confirm the single-maintainer approval arrangement and include these project details if requested.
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
gh variable set WINDOWS_SIGNING --repo $repo --body "signpath"
gh variable set REQUIRE_WINDOWS_SIGNED --repo $repo --body "true"
gh variable set SIGNPATH_WAIT_SECONDS --repo $repo --body "3600"   # optional: approval wait per request

gh secret list --repo $repo --env release
gh variable list --repo $repo
```

`gh secret set` without `--body` reads the value from a prompt, so it stays out of your shell history. The updater key (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) is unchanged.

### 5. Verify the release workflow

Run `gh workflow run release.yml --ref main` first. This runs CI, version and release notes checks, and the release script tests. It has read-only repository access and skips the draft, deployment, signing and publication jobs.

For an end-to-end rehearsal, the owner can push a new tag such as `v1.2.3-check.1` for a reviewed `1.2.3` commit on `main`. Verify the tag with `node scripts/check-version.mjs --tag v1.2.3-check.1` first. **The tag is public and permanent.** The workflow leaves the signed files in an unpublished draft. Other prerelease tags such as `-rc.1` publish publicly.

1. In Actions, confirm the workflow, commit SHA and tag before approving the `release` deployment. Reject any unexpected request. The Windows and macOS builds wait for this review.
2. If using SignPath, approve both requests in SignPath, first for binaries and then installers. Keep the request IDs. The [draft check](../scripts/verify-release-draft.mjs) checks the asset inventory, updater key ID, signed version metadata, signature file digests and installer URLs. Still test the actual signatures and installations separately.
3. For a Windows signing rehearsal, use an authenticated maintainer account to download the draft assets. Substitute the rehearsal tag below.

   ```powershell
   gh release download v1.2.3-check.1 --repo LucianoAdonis/anvil --pattern '*.exe' --pattern '*.msi' --pattern '*.sig' --pattern latest.json --dir sign-test
   Get-ChildItem sign-test\*.exe, sign-test\*.msi | ForEach-Object { Get-AuthenticodeSignature $_ } | Format-Table Path, Status, @{n='Signer';e={$_.SignerCertificate.Subject}}
   ```

   With SignPath enabled, every status must be `Valid` with a SignPath Foundation signer. Verify the installed app after separate NSIS and MSI installations, the installed CLI version and the installer family selected by each updater. Save the digests and run link. Leave the rehearsal unpublished.

### 6. After the first signed release

- [ ] Update the status and attribution in [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md), this guide, the README and release notes to name the verified publisher.
- [ ] Set `data-windows-signing="signpath"` in `site/index.html`. Regenerate the Spanish page with `python3 -B scripts/site-es.py`.

## Repository settings the workflows rely on

Verified on 2026-12-31 in GitHub settings. Check for drift after any settings change.

- [Main](https://github.com/LucianoAdonis/anvil/rules/30835924) requires an up-to-date pull request, resolved conversations and all nine GitHub Actions checks. Force pushes and deletion are blocked. Anvil has one maintainer, so independent approval is not required. [CODEOWNERS](../.github/CODEOWNERS) routes reviews. Require a second reviewer when the team can support one.
- [Only the owner can create version tags](https://github.com/LucianoAdonis/anvil/rules/30835929). A [separate rule](https://github.com/LucianoAdonis/anvil/rules/30835926) prevents everyone, including the owner, from moving or deleting `v*` tags.
- The [release environment](https://github.com/LucianoAdonis/anvil/settings/environments) accepts only `v*` tags and requires owner approval. The sole maintainer may review their own deployment. Administrator bypass is off. [Fork workflows](https://github.com/LucianoAdonis/anvil/settings/actions) need approval for all external contributors.
- Keep the updater private key and password, `APPLE_*`, `ANVIL_SUBMIT_KEY` and any future SignPath or Azure signing credentials exclusively in that environment. Use `gh secret set NAME --env release` with a prompt or stdin. Compare `gh secret list --env release` with `gh secret list` to catch repository copies. Keep encrypted recovery copies offline. Replacing the updater key can strand installed versions.
- [ ] Confirm the Claude GitHub App has no workflow write permission before enabling automated fixes.

The [v0.12.0 run](https://github.com/LucianoAdonis/anvil/actions/runs/52624518221) exercised the protected tag and owner approval. The Mac build succeeded on retry after a runner capacity cancellation. Both platform builds and publication completed. The updater signatures on the published NSIS, MSI and universal Mac archive verified against the same trusted public key as v0.11.4. Windows Authenticode signing remains pending.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `Windows builds are unsigned` | All four SignPath settings are absent, or `WINDOWS_SIGNING=none` was selected. |
| `Missing SIGNPATH_…` | Restore the listed settings. Partial setup stops `auto` and `signpath` builds. Keep the API token in the `release` environment. |
| The signing step times out | Nobody approved within `SIGNPATH_WAIT_SECONDS` (default 3600). Inspect the request and build policy before retrying. |
| `create-release` fails: "tag ... does not match version" | The version files were not bumped to the tag (see "Cutting a release" in CONTRIBUTING.md). Fix the version files and use a new tag. |
| SignPath rejects the request: origin verification failed | The run is a re-run, a job ran on a self-hosted runner, the token's user is not allowed to submit to that policy, or the project is not linked to GitHub.com. |
| SignPath rejects the request: the artifact does not match the configuration | The configuration in SignPath differs from the repo copy, or the build produced other file names. `node --test scripts/signpath-config.test.mjs` checks the repo copies against the build. |
| ProductVersion / product name restriction fails | `tauri.conf.json` and `Cargo.toml` versions differ, or the CLI lost its `build.rs`. |
| "is not validly signed" from `assert-authenticode.ps1` | SignPath returned a file without a valid signature; do not ship it. Check the signing request in SignPath. |
| Installed apps do not see the release | `TAURI_SIGNING_PRIVATE_KEY` is missing, so no `.sig` and no `latest.json`. |

## References

- [SignPath Foundation terms](https://signpath.org/terms) (eligibility, code signing policy, roles, MFA, what may be signed, metadata restrictions) · [Apply](https://signpath.org/apply)
- [SignPath: GitHub trusted build system](https://docs.signpath.io/trusted-build-systems/github) (artifact upload, origin verification, build and SCM policies)
- [signpath/github-action-submit-signing-request, action.yml](https://github.com/SignPath/github-action-submit-signing-request/blob/main/action.yml) (inputs; pinned to v3.3, commit `f6fab66`)
- [SignPath: artifact configuration syntax](https://docs.signpath.io/artifact-configuration/syntax) and [reference](https://docs.signpath.io/artifact-configuration/reference) · [SignPath demo repository](https://github.com/SignPath/github-actions-demo) (the `.signpath/artifact-configurations/` layout)
- [Tauri CLI reference](https://v2.tauri.app/reference/cli/) (`build --no-bundle`, `bundle --no-binary-patching`, `signer sign --app-version`) · [Tauri updater](https://v2.tauri.app/plugin/updater/)
- [GitHub: rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) · [GitHub CLI: gh secret set](https://cli.github.com/manual/gh_secret_set)

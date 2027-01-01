# Windows code signing

**Status on 31 December 2026.** Windows builds remain unsigned. Defer another SignPath request while Anvil builds [independent evidence of use](GROWTH.md#when-to-revisit-signing). Keep the signer unconfigured and the [public policy](../CODE_SIGNING_POLICY.md) explicit. The setup steps below are conditional on acceptance.

Options reviewed for Chile on 27 December 2026. Recheck availability and pricing before purchase.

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
- [x] Removed the last four third-party compatibility marks from the desktop assets. The [reviewed inputs](licensing/reviewed-inputs.json) lock the font files, WebView2 terms and native libraries.
- [ ] Before a future application, request guidance about the prebuilt WebView2 loader, Windows import library, toolchain payloads, font and screenshots. A license file or matching hash alone cannot establish eligibility.
- [x] Already released in the form to be signed, and the download page describes what it does: [releases](https://github.com/LucianoAdonis/anvil/releases), [landing page](https://anvil.neorgon.org/).
- [x] The [Code signing policy](../CODE_SIGNING_POLICY.md) identifies the team and automatic traffic. The v0.13.0 candidate links it as **Code signing policy** on the English home page, all download routes, README and release notes.
- [x] The [release workflow](../.github/workflows/release.yml) builds from source on GitHub-hosted runners.
- [x] The [v0.11.4 files](releases/0.11.4-verification.md#signing) carry the expected product name and version. The [artifact configurations](../.signpath/artifact-configurations/) restrict the name and version for PE files. The MSI rule checks its summary subject. Verify the MSI product version separately.
- [x] GitHub MFA verified for the sole maintainer. Require MFA before granting any signing service role.
- [x] No [self-hosted runners](https://github.com/LucianoAdonis/anvil/settings/actions/runners) registered.
- [x] [Repository rules](#repository-settings-the-workflows-rely-on) protect `main`, release tags and the signing environment. Recheck the settings before enabling a Windows signer.
- [x] The candidate discloses automatic requests during interactive Windows setup and offers an opt-out in the welcome guide. Verify both installers and the guide before publication.

### 2. Revisit when there is new evidence

Project visibility remains a barrier. Keep the original correspondence private. A Zenodo archive, ORCID, badges, maintainer reports, downloads by CI and automated directory listings do not demonstrate independent use. Gather public links to outside comparisons, repeat use, issues and contributions. See the [pilot](GROWTH.md) for the evidence log. There is no promised threshold or acceptance date.

Before any new request recheck the [terms](https://signpath.org/terms), ask whether the solo approver arrangement and reviewed components qualify, and include versioned notices, source and installer verification. Use the existing case if possible. Do not activate a signing token until accepted.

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

- [ ] After verifying the publisher, include “Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org)”. Update the status and attribution in [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md), this guide, the README and release notes to name the verified publisher.
- [ ] Set `data-windows-signing="signpath"` in `site/index.html`. Regenerate the Spanish page with `python3 -B scripts/site-es.py`.

## Repository settings the workflows rely on

Verified on 2026-12-31 in GitHub settings. Check for drift after any settings change.

- [Main](https://github.com/LucianoAdonis/anvil/rules/30835924) requires an up-to-date pull request, resolved conversations and all nine GitHub Actions checks. Force pushes and deletion are blocked. Anvil has one maintainer, so independent approval is not required. [CODEOWNERS](../.github/CODEOWNERS) routes reviews. Require a second reviewer when the team can support one.
- [Only the owner can create version tags](https://github.com/LucianoAdonis/anvil/rules/30835929). A [separate rule](https://github.com/LucianoAdonis/anvil/rules/30835926) prevents everyone, including the owner, from moving or deleting `v*` tags.
- The [release environment](https://github.com/LucianoAdonis/anvil/settings/environments) accepts only `v*` tags and requires owner approval. The sole maintainer may review their own deployment. Administrator bypass is off. [Fork workflows](https://github.com/LucianoAdonis/anvil/settings/actions) need approval for all external contributors.
- Keep the updater private key and password, `APPLE_*`, `ANVIL_SUBMIT_KEY` and any future SignPath or Azure signing credentials exclusively in that environment. Use `gh secret set NAME --env release` with a prompt or stdin. Compare `gh secret list --env release` with `gh secret list` to catch repository copies. Keep encrypted recovery copies offline. Replacing the updater key can strand installed versions.
- [ ] Confirm the Claude GitHub App has no workflow write permission before enabling automated fixes.

The [v0.12.0 run](https://github.com/LucianoAdonis/anvil/actions/runs/52624518221) exercised the protected tag and owner approval. The Mac build succeeded on retry after a runner capacity cancellation. Both platform builds and publication completed. The updater signatures on the published NSIS, MSI and universal Mac archive verified against the same trusted public key as v0.11.4. The Windows files were unsigned.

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

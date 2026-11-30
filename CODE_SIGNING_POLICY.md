# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

Status: Anvil has applied to the SignPath Foundation program. Until it is accepted, Windows builds are unsigned and the release notes say so.

## What is signed

Only Anvil's own Windows binaries, built from this repository:

- the installer (`Anvil_*_x64-setup.exe`) and the MSI package (`Anvil_*_x64_en-US.msi`)
- the app executable inside them (`anvil.exe` / `Anvil.exe`)
- the command-line tool (`anvil-cli-windows-x64.exe`)

Anvil never signs, bundles or mirrors third-party software. Engines (LM Studio, llama.cpp, Ollama, Strata and others) and model files are downloaded from their own official sources, keep their own signatures and licenses, and Anvil shows the command before it runs an installer.

## How a release is built and signed

1. A maintainer pushes a `v*` tag on `main`.
2. `.github/workflows/release.yml` builds every artifact from that commit on GitHub-hosted runners. No local or self-hosted machine is involved.
3. The unsigned Windows files are submitted to SignPath, which checks that they come from that workflow run in this repository.
4. A maintainer approves each signing request by hand in SignPath.
5. The signed files are attached to the GitHub release, and the in-app updater files (`latest.json`, `*.sig`) are computed from the signed files.

Every signed file carries the product name `Anvil` and the release's version number.

## Team roles

Anvil is maintained by one person today. All roles are held by:

| Role | Who |
|---|---|
| Committers and reviewers | [Luciano Adonis (@LucianoAdonis)](https://github.com/LucianoAdonis) |
| Approvers | [Luciano Adonis (@LucianoAdonis)](https://github.com/LucianoAdonis) |

Changes from anyone outside this list arrive as pull requests and are reviewed by a committer before they are merged. This table will list new team members as they join.

All team members use multi-factor authentication on GitHub and on SignPath.

## Privacy policy

Anvil has no telemetry, no analytics and no account. It contacts other networked systems only for the reasons listed in [docs/PRIVACY-AND-SAFETY.md](docs/PRIVACY-AND-SAFETY.md) ("Network calls"):

- talking to engines on your own PC (`127.0.0.1`), and any extra servers you add
- Hugging Face, when you search for or download a model
- GitHub, when you install or update an engine, check engine versions, or refresh the model lists
- Anvil's update check against this repository's public releases, at start-up and every 6 hours. You can turn it off in Settings, Privacy and updates.
- the community results endpoint: it is read when you open the Community page, and written to only if you turn sharing on (off by default) and press Share on a result. Paths, prompts and addresses are never sent ([docs/COMMUNITY.md](docs/COMMUNITY.md)).

Third-party services used this way have their own privacy policies: [Hugging Face](https://huggingface.co/privacy), [GitHub](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement), [Convex](https://www.convex.dev/legal/privacy). Engines you install through Anvil are separate programs with their own policies.

## Checking a signature

```powershell
Get-AuthenticodeSignature .\Anvil_0.4.0_x64-setup.exe | Format-List Status, SignerCertificate
```

`Status` should be `Valid`, with the signer `SignPath Foundation`.

## Reporting a problem

To report a vulnerability or a file that should not have been signed, follow [SECURITY.md](SECURITY.md).

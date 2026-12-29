# Code signing policy

> **Windows signing is pending.** Anvil has applied to SignPath Foundation. Current Windows releases are unsigned and may trigger SmartScreen. Once enabled, the Digital Signatures tab on signed Windows downloads will identify **SignPath Foundation** as publisher.
>
> Planned attribution upon acceptance and activation
>
> Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Verify a Windows download

Before opening a file, compare its SHA-256 with the digest from the [official release](https://github.com/LucianoAdonis/anvil/releases/latest). Open PowerShell in the download folder. This example checks the current Windows installer and only reads the local file and GitHub release metadata.

```powershell
$file = 'Anvil-windows-x64-setup.exe'
$release = Invoke-RestMethod 'https://api.github.com/repos/LucianoAdonis/anvil/releases/latest'
$asset = @($release.assets | Where-Object { $_.name -eq $file })
if ($asset.Count -ne 1 -or !$asset[0].digest) { throw 'No matching release digest' }
$hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256 -ErrorAction Stop).Hash
if ("sha256:$hash" -ine $asset[0].digest) { throw 'The file differs from the release' }
"Matches $($release.tag_name) on GitHub"
```

Use `Anvil-windows-x64.msi` or `anvil-cli-windows-x64.exe` for those downloads. For an older release, replace `releases/latest` with its specific tag, for example `releases/tags/v0.11.0`. Stop if verification fails. A match establishes that the file matches the published bytes. It provides no independent proof of the publisher’s identity or the software’s safety.

## What is signed

Only Windows programs built from this repository, by the release workflow [`.github/workflows/release.yml`](.github/workflows/release.yml), on GitHub-hosted runners, from a version tag:

| File | What it is |
|---|---|
| `Anvil_<version>_x64-setup.exe`, published as `Anvil-windows-x64-setup.exe` | The Windows installer (NSIS) |
| `Anvil_<version>_x64_en-US.msi`, published as `Anvil-windows-x64.msi` | The Windows installer (MSI) |
| `anvil-app.exe`, inside both installers | The desktop app |
| `anvil-cli-windows-x64.exe` | The `anvil` command-line tool |

What may be signed, and with which product name and version, is fixed by the artifact configurations in [`.signpath/artifact-configurations/`](.signpath/artifact-configurations/). Engines and models that Anvil downloads for you (LM Studio, llama.cpp, Ollama, Strata, GGUF files) are other projects' software: Anvil never signs, bundles or mirrors them.

The [Windows dependency review](docs/licensing/README.md) lists application inputs, installer components, [notices](docs/licensing/THIRD-PARTY-NOTICES.txt) and remaining checks. Individual third-party installer plugins are outside Anvil's signing requests.

The macOS app and CLI are signed separately, with an Apple Developer ID ([docs/MACOS.md](docs/MACOS.md)). The in-app updater checks its own signature on every update, independent of code signing ([docs/SIGNING.md](docs/SIGNING.md)).

## Team roles

Anvil is maintained by one person, who holds every role:

| Role | Who | What it means |
|---|---|---|
| Authors (committers) | [Luciano Adonis V. (@LucianoAdonis)](https://github.com/LucianoAdonis) | Trusted to change the source code without further review. |
| Reviewers | [Luciano Adonis V. (@LucianoAdonis)](https://github.com/LucianoAdonis) | Reviews every change proposed by someone who is not a committer, such as a pull request, before it is merged. |
| Approvers | [Luciano Adonis V. (@LucianoAdonis)](https://github.com/LucianoAdonis) | Approves each signing request in SignPath by hand. Nothing is signed without that approval. |

Everyone in these roles must use multi-factor authentication for GitHub and for SignPath. The owner is the only person with write access to the repository; anyone else contributes through pull requests, which the reviewer reads before merging. If more people join a role, this page will name them.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it, with these exceptions, all to GitHub and all reads of public files: Anvil checks for a new version of itself at start-up and every 6 hours (on by default; turn it off in Settings, Privacy and updates), and the Engines and Dashboard pages read the engines' public release lists to show which versions exist. These requests send nothing about you or your PC beyond what any web request carries.

The [news and engine feed](docs/FEED.md) contacts `anvil.neorgon.com` only when you choose **Refresh feed**. The feed supplies reading material and project links. It cannot install software, change server settings or update Anvil.

Every network call Anvil can make, every folder it writes and how to remove it completely are listed in [docs/PRIVACY-AND-SAFETY.md](docs/PRIVACY-AND-SAFETY.md). Benchmark sharing is opt-in; what it sends is in [docs/COMMUNITY.md](docs/COMMUNITY.md). There is no telemetry and no account.

## Reporting a problem

If you believe a file signed for Anvil is malicious, was not built from this repository, or breaks this policy, report it as described in [SECURITY.md](SECURITY.md), or to SignPath Foundation directly through [signpath.org](https://signpath.org).

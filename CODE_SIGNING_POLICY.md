# Code signing policy

**Windows installers, the installed app and CLI are unsigned.** SmartScreen may warn about an unknown publisher. Anvil has no active SignPath signing service. There is no date for Windows signing.

The macOS app and CLI use Apple Developer ID signing and notarization. Anvil separately verifies update packages against its built-in public key before installation. That check does not establish the publisher of a Windows installer.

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

## Scope of a future Windows signing request

The [release workflow](.github/workflows/release.yml) builds from the tagged source on GitHub-hosted runners. If signing is approved and enabled, only these Windows files are in scope.

| File | What it is |
|---|---|
| `Anvil_<version>_x64-setup.exe`, published as `Anvil-windows-x64-setup.exe` | The Windows installer (NSIS) |
| `Anvil_<version>_x64_en-US.msi`, published as `Anvil-windows-x64.msi` | The Windows installer (MSI) |
| `anvil-app.exe`, inside both installers | The desktop app |
| `anvil-cli-windows-x64.exe` | The `anvil` command-line tool |

What may be signed, and with which product name and version, is fixed by the artifact configurations in [`.signpath/artifact-configurations/`](.signpath/artifact-configurations/). Engines and models that Anvil downloads for you (LM Studio, llama.cpp, Ollama, Strata, GGUF files) are other projects' software: Anvil never signs, bundles or mirrors them.

The [Windows dependency review](docs/licensing/README.md) lists application inputs, installer components, [notices](docs/licensing/THIRD-PARTY-NOTICES.txt) and remaining checks. Individual third-party installer plugins are outside Anvil's signing requests.

See [macOS signing](docs/MACOS.md) and [release controls](docs/SIGNING.md#repository-settings-the-workflows-rely-on). If SignPath accepts the project, the maintainer must verify a signed release before displaying their attribution as active.

## Team roles

Anvil has one maintainer, [Luciano Adonis Villarroel (@LucianoAdonis)](https://github.com/LucianoAdonis). He holds all three roles.

| Role | Responsibility |
|---|---|
| Author and committer | Maintains the code and proposes changes through pull requests. |
| Reviewer | Reviews outside contributions. Protected main requires passing checks and resolved conversations. It permits the owner to merge their own work. |
| Approver | Reviews the release commit and workflow, then approves the protected release deployment. If SignPath is enabled, the owner must also approve each signing request there. |

The owner can approve their own deployment. There is no independent second approver. Team members must use MFA on GitHub and on any signing service. Update this page before assigning roles to additional people.

## Privacy policy

See [Privacy and safety](docs/PRIVACY-AND-SAFETY.md#network-calls) for destinations, data, service policies and removal instructions. Anvil has no telemetry or Anvil account. Network services see connection information including your IP address.

- **Automatic traffic.** Anvil checks configured engine addresses for running models. Adding a remote address permits probes to that server. GitHub checks for Anvil and engine updates are on by default. You can turn them off in the welcome guide before the first check or later in Settings → Privacy and updates. They run at startup, every six hours and for engine versions on Engines and Dashboard. Updates can download in the background. Installation requires confirmation. A GitHub API token from the environment may be used.
- **Community and news.** By default Community waits for a request. You can choose automatic results or bundled reports on this device. [Publishing a benchmark](docs/COMMUNITY.md) requires enabling sharing and choosing Share. Creating a public short link is a separate action. The [editorial feed](docs/FEED.md) refreshes on request.
- **Optional services.** Online model searches, downloads, hosted tests, remote engines and tools contact their providers. The model you select receives chat content, which can include document excerpts and tool results. Use a local engine and keep online tools off for private work.

## Reporting a problem

If a download appears unsafe, inconsistent with the published source or in violation of this policy, follow [SECURITY.md](SECURITY.md). Include the tag, filename and digest. Keep keys, conversations and private paths out of reports.

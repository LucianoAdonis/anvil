# Signing Anvil's Windows releases with Azure Artifact Signing

> **Alternative, off by default.** Anvil's primary Windows signer is SignPath Foundation ([SIGNING.md](SIGNING.md)), because Artifact Signing's public identity validation is only offered in some countries (not in Chile, where the owner is). This guide stays for forks and maintainers in a region where Artifact Signing is available.

Status: wired in `.github/workflows/release.yml`, but only used when the repository variable `WINDOWS_SIGNING` is `azure` and the secrets and variables below exist (`gh variable set WINDOWS_SIGNING --repo LucianoAdonis/anvil --body azure`). With `WINDOWS_SIGNING=azure` and a setting missing, the run fails rather than shipping unsigned. Checked 2026-11-30 against Microsoft's and Tauri's docs of that date. Azure renamed **Trusted Signing** to **Artifact Signing**; older posts, the `trusted-signing-cli` crate (now `artifact-signing-cli`) and the old action name still use the old one.

Why: an unsigned installer triggers SmartScreen ("Windows protected your PC") and some antivirus tools. Artifact Signing gives an Authenticode signature from a Microsoft-managed certificate, with no certificate to buy and no hardware token. Expect roughly US$10 a month for the Basic tier (check the pricing page).

A Tauri release carries two separate signatures:

| Signature | Purpose | Key lives in |
|---|---|---|
| Authenticode (this guide) | Windows trusts the `.exe` / `.msi` | Azure Artifact Signing (never leaves Azure) |
| Tauri updater signature | The app trusts its own update bundles | `TAURI_SIGNING_PRIVATE_KEY` secret; back it up offline |

## How it works

| Piece | Role |
|---|---|
| `azure/login@v2` | Signs CI in to Azure with OIDC (a federated credential, so no client secret is stored). |
| `scripts/setup-artifact-signing.ps1` | Installs SignTool (`Microsoft.Windows.SDK.BuildTools`) and the dlib (`Microsoft.ArtifactSigning.Client`) from NuGet, writes `metadata.json`, exports their paths. |
| `src-tauri/tauri.windows-release.conf.json` | Config overlay that sets `bundle.windows.signCommand` to `scripts/sign-windows.ps1 %1`. Passed with `--config` only when signing is configured, so local and unconfigured builds stay unsigned and keep working. |
| `scripts/sign-windows.ps1` | Runs `signtool sign /fd SHA256 /tr http://timestamp.acs.microsoft.com /td SHA256 /dlib ... /dmdf ...` on each file Tauri hands it, with retries. |

Tauri signs the app exe, then the NSIS and MSI installers, and only then computes the updater `.sig` files, so the update feed matches the signed installers. The release job also signs the standalone `anvil.exe` CLI.

The signing steps run only with `WINDOWS_SIGNING=azure`, and then **all six** of these must exist: secrets `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`; variables `ARTIFACT_SIGNING_ENDPOINT`, `ARTIFACT_SIGNING_ACCOUNT`, `ARTIFACT_SIGNING_PROFILE`.

## One-time setup (owner checklist)

Identity validation can only be done in the **Azure portal**. Steps 1 to 5 are portal clicks; steps 6 to 9 can be done in the portal or with the commands shown.

- [ ] **1. Eligibility.** The subscription's billing account must be in your own legal name (individual) or your organisation's. Public identity validation is offered only in some countries: check the [Artifact Signing FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq) first. If yours is not listed, the fallback is an OV certificate in Azure Key Vault signed through `relic` ([Tauri docs](https://v2.tauri.app/distribute/sign/windows/)).
- [ ] **2. Register the provider.** Subscriptions > your subscription > Resource providers > `Microsoft.CodeSigning` > Register.
- [ ] **3. Create the Artifact Signing account.** Search "Artifact Signing" > Create. Resource group of your choice, a region (it decides the endpoint, see the table below), a globally unique name such as `anvil-signing`, Basic tier.
- [ ] **4. Give yourself two roles on the account.** Account > Access control (IAM) > Add role assignment: `Artifact Signing Identity Verifier` and `Artifact Signing Certificate Profile Signer`.
- [ ] **5. Identity validation, then a certificate profile.** Account > Identity validations > New > Public > Individual (or Organization), details exactly as on your ID and billing account; wait for **Completed** (hours to a few business days). Then Certificate profiles > Create > **Public Trust**, pick that validation, name it for example `anvil-public`; wait for **Active**.
- [ ] **6. An identity for CI.** Microsoft Entra ID > App registrations > New registration, name `anvil-ci-signing`, single tenant. Note the **Application (client) ID** and **Directory (tenant) ID**.
- [ ] **7. Federated credential for this repo.** The app > Certificates & secrets > Federated credentials > Add credential > *GitHub Actions deploying Azure resources*: Organization `LucianoAdonis`, Repository `anvil`, Entity type **Environment**, Environment name `release`, name `anvil-release`. (The release job runs in the `release` environment because tag-based subjects cannot use wildcards.) Same thing from the CLI:

  ```powershell
  az ad app federated-credential create --id <client-id> --parameters '{\"name\":\"anvil-release\",\"issuer\":\"https://token.actions.githubusercontent.com\",\"subject\":\"repo:LucianoAdonis/anvil:environment:release\",\"audiences\":[\"api://AzureADTokenExchange\"]}'
  ```

- [ ] **8. Let CI sign.** Artifact Signing account > Access control (IAM) > Add role assignment > `Artifact Signing Certificate Profile Signer` > Members: the `anvil-ci-signing` app. Or:

  ```powershell
  az role assignment create --assignee <client-id> --role "Artifact Signing Certificate Profile Signer" --scope (az resource show -g <resource-group> -n anvil-signing --resource-type Microsoft.CodeSigning/codeSigningAccounts --query id -o tsv)
  ```

- [ ] **9. Store the names in GitHub.** IDs are secrets; the endpoint, account and profile names are not secret, so they are variables:

  ```powershell
  $repo = "LucianoAdonis/anvil"
  gh secret set AZURE_CLIENT_ID --repo $repo --body "<application (client) id>"
  gh secret set AZURE_TENANT_ID --repo $repo --body "<directory (tenant) id>"
  gh secret set AZURE_SUBSCRIPTION_ID --repo $repo --body "<subscription id>"
  gh variable set ARTIFACT_SIGNING_ENDPOINT --repo $repo --body "https://eus.codesigning.azure.net"
  gh variable set ARTIFACT_SIGNING_ACCOUNT --repo $repo --body "anvil-signing"
  gh variable set ARTIFACT_SIGNING_PROFILE --repo $repo --body "anvil-public"
  ```

- [ ] **10. Optional: guard the environment.** `gh api -X PUT repos/LucianoAdonis/anvil/environments/release` creates it explicitly; in Settings > Environments > release you can add yourself as a required reviewer, so every signed release waits for your click.
- [ ] **11. Choose Azure.** `gh variable set WINDOWS_SIGNING --repo $repo --body azure` (without it the workflow uses SignPath when configured, otherwise builds unsigned).
- [ ] **12. Test.** Push a prerelease tag (`git tag v0.4.0-rc.1 && git push origin v0.4.0-rc.1`), then check the run log for "Signing" lines and the downloaded installer with the commands in "Check a release".

Endpoints (the region you picked in step 3; a mismatch fails with 403):

| Region | Endpoint |
|---|---|
| East US | `https://eus.codesigning.azure.net` |
| West US / West US 2 / West US 3 | `https://wus.codesigning.azure.net` / `https://wus2...` / `https://wus3...` |
| West Central US / North Central US / South Central US / Central US | `https://wcus...` / `https://ncus...` / `https://scus...` / `https://cus...` |
| North Europe / West Europe | `https://neu.codesigning.azure.net` / `https://weu.codesigning.azure.net` |
| Poland Central / Switzerland North | `https://plc...` / `https://swn...` |
| Brazil South / Japan East / Korea Central | `https://brs...` / `https://jpe...` / `https://krc...` |

(Every one ends in `.codesigning.azure.net`; Microsoft's [integration guide](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations) has the authoritative table.)

## Sign on this PC (optional)

Useful for a first test before CI. Needs `az login` with an account that has the signer role.

```powershell
winget install -e --id Microsoft.Azure.ArtifactSigningClientTools   # or let the script fetch NuGet packages
winget install -e --id Microsoft.AzureCLI
az login
. ./scripts/setup-artifact-signing.ps1 -Endpoint https://eus.codesigning.azure.net -Account anvil-signing -CertificateProfile anvil-public
pnpm tauri build --config src-tauri/tauri.windows-release.conf.json
```

Dot-sourcing (`. ./scripts/...`) keeps the exported `ARTIFACT_SIGNING_*` variables in your session. To see which files Tauri would sign without touching Azure, set `$env:ANVIL_SIGN_DRY_RUN = 1` before the build.

The timestamp matters: Artifact Signing certificates live about three days, so a signature without `/tr` stops validating almost at once. The script always timestamps.

## Check a release

```powershell
signtool verify /pa /v Anvil_0.4.0_x64-setup.exe
Get-AuthenticodeSignature .\Anvil_0.4.0_x64-setup.exe | Format-List Status, SignerCertificate, TimeStamperCertificate
```

`Status` must be `Valid` and there must be a timestamp certificate. SmartScreen reputation builds per certificate identity over downloads; Artifact Signing keeps the same identity across its short-lived certificates, so warnings fade after the first releases rather than coming back each time.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Run log: "Windows code signing is not configured" | `WINDOWS_SIGNING` is not `azure`, so Azure is not used. |
| Run fails: "WINDOWS_SIGNING=azure but one of the six..." | One of the six secrets/variables is missing or misspelled. |
| `azure/login` fails with `AADSTS70021` / no matching federated identity | The federated credential subject is not `repo:LucianoAdonis/anvil:environment:release`, or the job did not run in the `release` environment. |
| 403 Forbidden while signing | Endpoint region does not match the account; wrong account or profile name; the CI app lacks the Certificate Profile Signer role; identity validation not Completed or profile not Active. |
| `SignTool Error: An unexpected internal error has occurred` | Old SignTool (the dlib needs 10.0.22621 or later; the 20348 SDK is not supported) or a missing .NET 8 runtime. The workflow installs both. |
| Signature valid today, invalid in a few days | No `/tr` timestamp (the script always sets one). |

## References

- [Quickstart: Set up Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)
- [Set up signing integrations (SignTool, dlib, endpoints, authentication)](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations)
- [Resources and roles](https://learn.microsoft.com/en-us/azure/artifact-signing/concept-resources-roles) · [FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq)
- [Workload identity federation for GitHub Actions](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation-create-trust) · [azure/login](https://github.com/Azure/login)
- [Tauri: Windows code signing](https://v2.tauri.app/distribute/sign/windows/) (signCommand)
- [azure/artifact-signing-action](https://github.com/Azure/artifact-signing-action): an alternative that signs after the build; not used here because the updater signatures must be computed after Authenticode signing.

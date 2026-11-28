# Signing Anvil's Windows releases with Azure Artifact Signing

Status: guide, written 2026-11-28 against Microsoft's docs of that date. Azure renamed **Trusted Signing** to **Artifact Signing**; older posts, the `trusted-signing-cli` crate and the `azure/trusted-signing-action` still use the old name. Check the links at the end before a first real release, because names, regions and inputs have changed more than once.

Why bother: an unsigned installer triggers SmartScreen ("Windows protected your PC") and some antivirus tools. Artifact Signing gives an Authenticode signature from a Microsoft-managed certificate, without buying a certificate or holding a hardware token. Expect roughly US$10 a month for the Basic tier (check the pricing page; one 2026 comparison quotes $9.99/month).

There are two separate signatures in a Tauri release, and both are needed:

| Signature | Purpose | Key lives in |
|---|---|---|
| Authenticode (this guide) | Windows trusts the `.exe` / `.msi` | Azure Artifact Signing (never leaves Azure) |
| Tauri updater signature | The app trusts its own update bundles | `TAURI_SIGNING_PRIVATE_KEY` secret; back it up offline |

---

## 1. Check you are eligible

- You need an Azure subscription with a billing account in **your own legal name** (for an individual) or your organisation's name. Individual validation takes the identity details from that billing account.
- Public identity validation is only offered in some countries. Look up the current list in the [Artifact Signing FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq) before paying for anything. If your country is not listed, the fallback is an OV code-signing certificate stored in a cloud HSM (for example Azure Key Vault Premium), signed through `relic` as Tauri's docs show.
- Identity validation can only be done in the **Azure portal**, not the CLI.

## 2. Create the resources (Azure portal)

1. **Register the provider** (once per subscription): Subscriptions → your subscription → Resource providers → `Microsoft.CodeSigning` → Register.
2. **Create an Artifact Signing account**: search "Artifact Signing" → Create. Pick a resource group, a region (note it: the signing endpoint depends on it), a globally unique account name such as `anvil-signing`, and the Basic tier.
3. **Give yourself the roles** on that account (Access control (IAM) → Add role assignment):
   - `Artifact Signing Identity Verifier`: needed to submit identity validation.
   - `Artifact Signing Certificate Profile Signer`: needed to sign. CI's identity needs this one too (step 5).
4. **Identity validation**: in the account → Identity validations → New → Public → Individual (or Organization). Fill in the details exactly as on your ID and billing account. Microsoft verifies them; individuals usually go through an ID document and selfie check through a partner. It can take from hours to several business days. Wait until the status is **Completed**.
5. **Certificate profile**: in the account → Certificate profiles → Create → **Public Trust**. Choose the completed identity validation and name it, for example `anvil-public`. Wait until it is **Active**.

Write down three values; every signing method below needs them:

| Value | Example |
|---|---|
| Endpoint (from the account's region) | `https://eus.codesigning.azure.net/` (East US). Use the URI for *your* region from Microsoft's table; a mismatch fails with 403. |
| Account name | `anvil-signing` |
| Certificate profile name | `anvil-public` |

## 3. Sign by hand on this PC (signtool + dlib)

Good for a first test and for one-off builds.

```powershell
winget install -e --id Microsoft.Azure.ArtifactSigningClientTools
winget install -e --id Microsoft.AzureCLI
az login
```

The client tools install SignTool and the Artifact Signing dlib (`Azure.CodeSigning.Dlib.dll`). Find the dlib path after installing; it differs between versions:

```powershell
Get-ChildItem -Recurse -Filter Azure.CodeSigning.Dlib.dll "$env:LOCALAPPDATA","$env:ProgramFiles" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
```

Create `metadata.json` (keep it out of git, though it holds no secret):

```json
{
  "Endpoint": "https://eus.codesigning.azure.net/",
  "CodeSigningAccountName": "anvil-signing",
  "CertificateProfileName": "anvil-public"
}
```

Sign and check. The timestamp matters a lot here: Artifact Signing certificates live only about three days, so a signature without a timestamp stops validating almost at once.

```powershell
signtool sign /v /fd SHA256 /tr "http://timestamp.acs.microsoft.com" /td SHA256 /dlib "<path>\Azure.CodeSigning.Dlib.dll" /dmdf metadata.json "src-tauri\target\release\bundle\nsis\Anvil_0.1.0_x64-setup.exe"
```

```powershell
signtool verify /pa /v "src-tauri\target\release\bundle\nsis\Anvil_0.1.0_x64-setup.exe"
```

The dlib signs in as whoever `az login` (or environment variables, below) says, through Azure's DefaultAzureCredential.

## 4. Let Tauri sign during `tauri build`

Tauri's built-in Windows signing cannot pass `/dlib` and `/dmdf`, so use `bundle.windows.signCommand`. Tauri runs it once per file it needs signed (the app exe, the sidecars, the installer) and replaces `%1` with the file path.

Option A, call signtool directly (no extra tools). In `src-tauri/tauri.conf.json`:

```json
{
  "bundle": {
    "windows": {
      "signCommand": "signtool sign /fd SHA256 /tr http://timestamp.acs.microsoft.com /td SHA256 /dlib C:/path/to/Azure.CodeSigning.Dlib.dll /dmdf C:/path/to/metadata.json %1"
    }
  }
}
```

Option B, `trusted-signing-cli` (a community Rust tool that wraps the same calls; check its README for the current flags):

```powershell
cargo install trusted-signing-cli
```

```json
{
  "bundle": {
    "windows": {
      "signCommand": "trusted-signing-cli -e https://eus.codesigning.azure.net -a anvil-signing -c anvil-public -d Anvil %1"
    }
  }
}
```

Keep the sign command out of local development builds if you do not want every `pnpm tauri build` to sign: put it in a separate `tauri.windows-release.conf.json` and pass `--config src-tauri/tauri.windows-release.conf.json` only in release builds.

## 5. Sign in GitHub Actions

### 5.1 An identity for CI

Use federated credentials (OIDC), so no client secret is stored:

1. Microsoft Entra ID → App registrations → New (for example `anvil-ci-signing`). Note the **Application (client) ID** and **Directory (tenant) ID**.
2. In the app → Certificates & secrets → Federated credentials → Add → GitHub Actions. Organization `LucianoAdonis`, repository `anvil`, entity type **Tag** (or Environment `release`, which also lets you require a manual approval).
3. On the Artifact Signing account → Access control (IAM) → add `Artifact Signing Certificate Profile Signer` for that app.
4. Repository → Settings → Secrets and variables → Actions: add `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`.

(If you prefer a client secret instead, add `AZURE_CLIENT_SECRET` and skip the federated credential; rotate it before it expires.)

### 5.2 Workflow: build with tauri-action, then sign with the official action

```yaml
name: release
on:
  push:
    tags: ["v*"]
permissions:
  contents: write
  id-token: write   # OIDC login to Azure
jobs:
  windows:
    runs-on: windows-latest
    environment: release
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - uses: dtolnay/rust-toolchain@stable
      - run: pnpm install --frozen-lockfile

      - uses: azure/login@v2
        with:
          client-id: ${{ secrets.AZURE_CLIENT_ID }}
          tenant-id: ${{ secrets.AZURE_TENANT_ID }}
          subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}

      # Build without publishing yet.
      - run: pnpm tauri build
        env:
          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}

      - uses: azure/artifact-signing-action@v2   # check the README for the current major version
        with:
          endpoint: https://eus.codesigning.azure.net/
          signing-account-name: anvil-signing
          certificate-profile-name: anvil-public
          files-folder: ${{ github.workspace }}\target\release\bundle
          files-folder-filter: exe,msi
          files-folder-recurse: true
          file-digest: SHA256
          timestamp-rfc3161: http://timestamp.acs.microsoft.com
          timestamp-digest: SHA256
```

Caution with this order: the Tauri updater signature (`.sig`) is computed over the bundle at build time. If you sign the installer afterwards, regenerate the updater signature (`pnpm tauri signer sign <file>`) or, simpler, use the `signCommand` route from section 4 inside `pnpm tauri build` (the `azure/login` step makes the dlib's DefaultAzureCredential work), so Authenticode signing happens before the updater signs. The `signCommand` route is the recommended one for Anvil; the action is useful for signing other files, such as a standalone `anvil.exe` CLI.

The workspace target folder is `target/` at the repo root (Anvil is a Cargo workspace), not `src-tauri/target/`.

## 6. Check a release

```powershell
signtool verify /pa /v Anvil_0.1.0_x64-setup.exe
Get-AuthenticodeSignature .\Anvil_0.1.0_x64-setup.exe | Format-List Status, SignerCertificate, TimeStamperCertificate
```

`Status` must be `Valid` and there must be a timestamp certificate. SmartScreen reputation builds per certificate identity over downloads; Artifact Signing keeps the same identity across its short-lived certificates, so warnings fade after the first releases rather than coming back each time.

## 7. Troubleshooting

| Symptom | Likely cause |
|---|---|
| 403 Forbidden | Endpoint region does not match the account; wrong account or profile name; missing Certificate Profile Signer role; identity validation not Completed or profile not Active. |
| `SignTool Error: An unexpected internal error has occurred` | Old SignTool; install the current client tools and use the SignTool they bring. Also check the dlib path. |
| Signature valid today, invalid in a few days | No `/tr` timestamp. |
| Works locally, fails in CI | CI identity lacks the signer role, or `azure/login` ran without `id-token: write`. |

## References

- [Quickstart: Set up Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)
- [Set up signing integrations (SignTool, dlib, GitHub Actions)](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations)
- [Resources and roles](https://learn.microsoft.com/en-us/azure/artifact-signing/concept-resources-roles) · [Assign roles](https://learn.microsoft.com/azure/artifact-signing/tutorial-assign-roles) · [FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq)
- [azure/artifact-signing-action](https://github.com/Azure/artifact-signing-action)
- [Tauri: Windows code signing](https://v2.tauri.app/distribute/sign/windows/) · [trusted-signing-cli](https://github.com/Levminer/trusted-signing-cli)
- [Getting started with Azure Artifact Signing (itwriting.com)](https://www.itwriting.com/blog/12462-getting-started-with-azure-artifact-signing.html)

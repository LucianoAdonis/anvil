# Sign one file with Azure Artifact Signing through SignTool and the Artifact Signing dlib.
#
# Tauri calls this once per file it signs (the app exe, then the NSIS and MSI installers), via
# bundle.windows.signCommand in src-tauri/tauri.windows-release.conf.json. It reads its
# configuration from the environment, which scripts/setup-artifact-signing.ps1 prepares:
#
#   ARTIFACT_SIGNING_SIGNTOOL   path to signtool.exe (x64, Windows SDK 10.0.22621 or later)
#   ARTIFACT_SIGNING_DLIB       path to Azure.CodeSigning.Dlib.dll (x64)
#   ARTIFACT_SIGNING_METADATA   path to metadata.json (endpoint, account, certificate profile)
#
# Authentication is Azure's DefaultAzureCredential: in CI the azure/login step (OIDC), on a
# workstation `az login`. Set ANVIL_SIGN_DRY_RUN=1 to print what would be signed and exit 0.

param([Parameter(Mandatory = $true, Position = 0)][string]$File)

$ErrorActionPreference = 'Stop'

if ($env:ANVIL_SIGN_DRY_RUN) {
    Write-Host "sign-windows (dry run): would sign $File (cwd: $((Get-Location).Path))"
    exit 0
}

$signtool = $env:ARTIFACT_SIGNING_SIGNTOOL
$dlib = $env:ARTIFACT_SIGNING_DLIB
$metadata = $env:ARTIFACT_SIGNING_METADATA
foreach ($pair in @(@('ARTIFACT_SIGNING_SIGNTOOL', $signtool), @('ARTIFACT_SIGNING_DLIB', $dlib), @('ARTIFACT_SIGNING_METADATA', $metadata))) {
    if (-not $pair[1] -or -not (Test-Path -LiteralPath $pair[1])) {
        $host.UI.WriteErrorLine("$($pair[0]) is not set or does not exist. Run scripts/setup-artifact-signing.ps1 first.")
        exit 2
    }
}
if (-not (Test-Path -LiteralPath $File)) {
    $host.UI.WriteErrorLine("file to sign not found: $File")
    exit 2
}

# The signing service and the timestamp server fail transiently now and then; retry a little.
$attempts = 3
for ($i = 1; $i -le $attempts; $i++) {
    & $signtool sign /v /fd SHA256 /tr 'http://timestamp.acs.microsoft.com' /td SHA256 `
        /d 'Anvil' /du 'https://github.com/LucianoAdonis/anvil' `
        /dlib $dlib /dmdf $metadata $File
    if ($LASTEXITCODE -eq 0) { exit 0 }
    Write-Warning "signtool failed on $File (attempt $i of $attempts, exit $LASTEXITCODE)"
    if ($i -lt $attempts) { Start-Sleep -Seconds (5 * $i) }
}
exit 1

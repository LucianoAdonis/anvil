# Prepare SignTool and the Azure Artifact Signing dlib for scripts/sign-windows.ps1.
#
# Installs two official NuGet packages into -Dir (default: $env:RUNNER_TEMP or the temp folder):
#   Microsoft.Windows.SDK.BuildTools  (signtool.exe)
#   Microsoft.ArtifactSigning.Client  (Azure.CodeSigning.Dlib.dll)
# writes metadata.json from the endpoint, account and certificate profile, and exports
# ARTIFACT_SIGNING_SIGNTOOL / _DLIB / _METADATA (to $env:GITHUB_ENV in Actions, and to this
# PowerShell session). The dlib also needs the .NET 8 runtime.
#
# Usage:
#   ./scripts/setup-artifact-signing.ps1 -Endpoint https://eus.codesigning.azure.net `
#       -Account anvil-signing -CertificateProfile anvil-public
# Skip the download with -PackagesDir <folder that already holds both packages>.

param(
    [Parameter(Mandatory = $true)][string]$Endpoint,
    [Parameter(Mandatory = $true)][string]$Account,
    [Parameter(Mandatory = $true)][string]$CertificateProfile,
    [string]$Dir = $(if ($env:RUNNER_TEMP) { Join-Path $env:RUNNER_TEMP 'artifact-signing' } else { Join-Path ([IO.Path]::GetTempPath()) 'artifact-signing' }),
    [string]$PackagesDir = ''
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Dir | Out-Null

if (-not $PackagesDir) {
    $PackagesDir = Join-Path $Dir 'packages'
    New-Item -ItemType Directory -Force -Path $PackagesDir | Out-Null
    $nuget = (Get-Command nuget.exe -ErrorAction SilentlyContinue).Source
    if (-not $nuget) {
        $nuget = Join-Path $Dir 'nuget.exe'
        Invoke-WebRequest -Uri 'https://dist.nuget.org/win-x86-commandline/latest/nuget.exe' -OutFile $nuget
    }
    foreach ($pkg in 'Microsoft.Windows.SDK.BuildTools', 'Microsoft.ArtifactSigning.Client') {
        & $nuget install $pkg -ExcludeVersion -NonInteractive -OutputDirectory $PackagesDir | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "nuget install $pkg failed" }
    }
}

function Find-X64([string]$root, [string]$name) {
    $hit = Get-ChildItem -LiteralPath $root -Recurse -File -Filter $name -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match '[\\/]x64[\\/]' } |
        Sort-Object FullName -Descending |
        Select-Object -First 1
    if (-not $hit) { throw "no x64 $name under $root" }
    $hit.FullName
}

$signtool = Find-X64 $PackagesDir 'signtool.exe'
$dlib = Find-X64 $PackagesDir 'Azure.CodeSigning.Dlib.dll'

# Only the Azure CLI credential is needed in CI (azure/login) and on a workstation (az login);
# skipping the others makes a misconfiguration fail fast instead of timing out.
$metadata = Join-Path $Dir 'metadata.json'
[ordered]@{
    Endpoint               = $Endpoint
    CodeSigningAccountName = $Account
    CertificateProfileName = $CertificateProfile
    ExcludeCredentials     = @(
        'EnvironmentCredential', 'ManagedIdentityCredential', 'WorkloadIdentityCredential',
        'SharedTokenCacheCredential', 'VisualStudioCredential', 'VisualStudioCodeCredential',
        'AzurePowerShellCredential', 'AzureDeveloperCliCredential', 'InteractiveBrowserCredential'
    )
} | ConvertTo-Json | Set-Content -LiteralPath $metadata -Encoding utf8

$vars = [ordered]@{
    ARTIFACT_SIGNING_SIGNTOOL = $signtool
    ARTIFACT_SIGNING_DLIB     = $dlib
    ARTIFACT_SIGNING_METADATA = $metadata
}
foreach ($k in $vars.Keys) {
    Set-Item -Path "env:$k" -Value $vars[$k]
    if ($env:GITHUB_ENV) { Add-Content -LiteralPath $env:GITHUB_ENV -Value "$k=$($vars[$k])" -Encoding utf8 }
    Write-Host "$k=$($vars[$k])"
}

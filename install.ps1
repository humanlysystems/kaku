# Installs Kaku into your Cloudflare account. Run it from the Kaku folder: .\install.ps1
# Pass -DryRun to see each step without changing anything. The steps live in bin/install.mjs,
# shared with install.sh on macOS and Linux.
param([switch]$DryRun)
$ErrorActionPreference = "Stop"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Kaku needs Node.js 22.19 or newer: https://nodejs.org"
}
# The version Wrangler itself needs, as in package.json "engines".
if ([version](node -p "process.versions.node") -lt [version]"22.19.0") { Write-Error "Kaku needs Node.js 22.19 or newer; this is $(node -v)." }

Set-Location $PSScriptRoot
if (-not (Test-Path node_modules)) { npm ci }
$arguments = @("bin/install.mjs")
if ($DryRun) { $arguments += "--dry-run" }
node @arguments
exit $LASTEXITCODE

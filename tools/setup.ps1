# Installs the Colibri this project is pinned to (COLIBRI_COMMIT) into .engine\colibri and builds
# `colibri` from it. Needs git and Rust (https://rustup.rs).
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$commit = (Get-Content (Join-Path $root 'COLIBRI_COMMIT') -Raw).Trim()
$engine = Join-Path $root '.engine\colibri'
# Where Colibri's source is fetched from (set COLIBRI_REPO for a mirror).
$repo = if ($env:COLIBRI_REPO) { $env:COLIBRI_REPO } else { 'https://github.com/jalatodeguerra/Colibri.git' }

function Run($exe, $argList) {
    & $exe @argList
    if ($LASTEXITCODE -ne 0) { throw "$exe $($argList -join ' ') failed ($LASTEXITCODE)" }
}

if (-not (Test-Path (Join-Path $engine '.git'))) {
    New-Item -ItemType Directory -Force (Join-Path $root '.engine') | Out-Null
    Run git @('clone', $repo, $engine)
}
Run git @('-C', $engine, 'fetch', 'origin')
Run git @('-C', $engine, 'checkout', '--quiet', $commit)

Run cargo @('install', '--path', (Join-Path $engine 'crates\colibri-cli'), '--locked')

Write-Host ''
Write-Host "Colibri $commit is installed. tools\run.ps1 sets COLIBRI_SOURCE for you; for a shell of your own:"
Write-Host "  `$env:COLIBRI_SOURCE = '$engine'"

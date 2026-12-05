# Runs Quartz: sets COLIBRI_SOURCE (the engine checkout the binding runner is built against) and
# runs the package from its folder. Extra arguments go to the program: tools\run.ps1 --selftest
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$env:COLIBRI_SOURCE = Join-Path $root '.engine\colibri'
# Keep the runner cache in one place, so a shell without this variable does not build a second one.
if (-not $env:COLIBRI_HOME) { $env:COLIBRI_HOME = Join-Path $root '.engine\home' }

Push-Location $root
try {
    # `--` so that the program's own flags are not taken for the tool's.
    $colibri = Join-Path $root '.engine\bin\colibri.exe'
    if (-not (Test-Path $colibri)) { throw 'Colibri is not set up: run tools\setup.ps1 first' }
    & $colibri run . -- @args
    exit $LASTEXITCODE
} finally {
    Pop-Location
}

# Run after building the private reader. Keep it out of the public repository.
# An optional .dem path starts the import right away.
param([string]$Demo)
$ErrorActionPreference = 'Stop'

function Invoke-Tool([string]$Tool, [string[]]$Arguments) {
    & $Tool @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Tool failed with exit code $LASTEXITCODE" }
}

if (-not $env:JJ_READER) { throw 'Set $env:JJ_READER from deadlock-replay\build-windows.ps1' }
foreach ($file in 'runtime\bin\java.exe', 'lib\Replay.class') {
    if (-not (Test-Path -LiteralPath (Join-Path $env:JJ_READER $file))) { throw "JJ_READER has no $file" }
}
$arguments = @('--replays')
if ($Demo) { $arguments += (Resolve-Path -LiteralPath $Demo).ProviderPath }

Push-Location (Join-Path $PSScriptRoot '..')
$debug = $env:CARGO_PROFILE_DEV_DEBUG
try {
    Invoke-Tool 'npm.cmd' @('run', 'typecheck')
    Invoke-Tool 'npm.cmd' @('run', 'build:front')
    $env:CARGO_PROFILE_DEV_DEBUG = '0'
    Invoke-Tool 'cargo' @('build', '--manifest-path', 'src-tauri/Cargo.toml', '--locked',
        '--features', 'tauri/custom-protocol')
    Invoke-Tool 'src-tauri\target\debug\app-desktop.exe' $arguments
} finally {
    $env:CARGO_PROFILE_DEV_DEBUG = $debug
    Pop-Location
}

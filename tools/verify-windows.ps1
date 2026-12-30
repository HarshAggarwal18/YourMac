# Run from an x64 Visual Studio PowerShell session on an interactive Windows desktop.
[CmdletBinding()]
param([switch]$UsePackagedBinary)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    if (-not $UsePackagedBinary) {
        & blood check
        if ($LASTEXITCODE -ne 0) { throw 'Blood check failed' }
        & blood lint
        if ($LASTEXITCODE -ne 0) { throw 'Blood lint failed' }
        & blood test --engine native
        if ($LASTEXITCODE -ne 0) { throw 'Native tests failed' }
        & blood build -o Tide.exe
        if ($LASTEXITCODE -ne 0) { throw 'Native build failed' }
    }
    $binary = (Resolve-Path -LiteralPath '.\Tide.exe').Path
    $process = Start-Process -FilePath $binary -ArgumentList '--self-check' -PassThru
    if (-not $process.WaitForExit(15000)) {
        $process.Kill()
        throw 'Tide self-check did not finish within 15 seconds'
    }
    if ($process.ExitCode -ne 0) {
        throw "Tide self-check exited with $($process.ExitCode). See TESTING.md."
    }
    Write-Output 'Window creation, drawing setup and DWM thumbnail API calls passed.'
} finally {
    Pop-Location
}

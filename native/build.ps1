#requires -Version 5.1
<#
    Rebuild native/status-companion.exe with the in-box .NET Framework 4.x C# compiler.
    No SDK, NuGet packages, or external tools are required.

        pwsh -File native/build.ps1

    Only in-box .NET Framework assemblies are referenced: System, System.Core,
    System.Drawing, System.Web.Extensions (JavaScriptSerializer), and the WPF
    UI Automation client assemblies (UI Automation is used to locate DSH's taskbar
    button for the pill overlay). The output is an AnyCPU Windows executable
    (winexe: no console window; stdout/stderr are still usable when the Host
    redirects them).
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$nativeDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    throw "Built-in .NET Framework C# compiler not found at: $compiler"
}

$frameworkDir = Split-Path -Parent $compiler
$referenceNames = @('System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Web.Extensions.dll')
$referenceArgs = @()
foreach ($name in $referenceNames) {
    $path = Join-Path $frameworkDir $name
    if (-not (Test-Path -LiteralPath $path)) { throw "Required framework assembly not found: $path" }
    $referenceArgs += ('/r:' + $path)
}

# UI Automation client assemblies ship with .NET Framework 4.x under WPF. Use the
# architecture matching the compiler (Framework64 for the default 64-bit build).
$wpfDir = Join-Path $frameworkDir 'WPF'
foreach ($name in @('UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll')) {
    $path = Join-Path $wpfDir $name
    if (-not (Test-Path -LiteralPath $path)) { throw "Required UI Automation assembly not found: $path" }
    $referenceArgs += ('/r:' + $path)
}

$sources = @(
    (Join-Path $nativeDir 'StatusCompanion.cs')
    (Join-Path $nativeDir 'TaskbarPill.cs')
)
$output = Join-Path $nativeDir 'status-companion.exe'
foreach ($source in $sources) {
    if (-not (Test-Path -LiteralPath $source)) { throw "Source not found: $source" }
}

$compilerArgs = @(
    '/nologo'
    '/target:winexe'
    '/platform:anycpu'
    '/optimize+'
    '/warn:4'
    '/out:' + $output
) + $referenceArgs + $sources

Write-Host ('Compiling: ' + $compiler + ' ' + ($compilerArgs -join ' '))
& $compiler @compilerArgs
if ($LASTEXITCODE -ne 0) {
    throw "csc failed with exit code $LASTEXITCODE"
}
if (-not (Test-Path -LiteralPath $output)) {
    throw "Compiler reported success but output is missing: $output"
}

$file = Get-Item -LiteralPath $output
$hash = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash
Write-Host ('Built: ' + $file.FullName)
Write-Host ('Size:  ' + $file.Length + ' bytes')
Write-Host ('SHA256: ' + $hash)

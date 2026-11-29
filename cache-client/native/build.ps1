[CmdletBinding(DefaultParameterSetName = 'Sdk')]
param(
    [Parameter(Mandatory)][string]$OutDir,
    [Parameter(Mandatory, ParameterSetName = 'Sdk')][string]$WebView2SdkPath,
    [Parameter(Mandatory, ParameterSetName = 'Binaries')][string]$WebView2BinaryDir,
    [string]$CompilerPath
)
$ErrorActionPreference = 'Stop'
if (!$CompilerPath) {
    $CompilerPath = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
}
if (!(Test-Path -LiteralPath $CompilerPath -PathType Leaf)) {
    throw 'Pass -CompilerPath to the .NET Framework C# compiler.'
}
if ($WebView2SdkPath) {
    $core = Join-Path $WebView2SdkPath 'lib/net462/Microsoft.Web.WebView2.Core.dll'
    $forms = Join-Path $WebView2SdkPath 'lib/net462/Microsoft.Web.WebView2.WinForms.dll'
    $loader = Join-Path $WebView2SdkPath 'runtimes/win-x64/native/WebView2Loader.dll'
} else {
    $core = Join-Path $WebView2BinaryDir 'Microsoft.Web.WebView2.Core.dll'
    $forms = Join-Path $WebView2BinaryDir 'Microsoft.Web.WebView2.WinForms.dll'
    $loader = Join-Path $WebView2BinaryDir 'WebView2Loader.dll'
}
foreach ($file in @($core, $forms, $loader)) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing WebView2 SDK file: $file" }
}
$output = New-Item -ItemType Directory -Path $OutDir -Force
$exe = Join-Path $output.FullName 'FVTT-Cache-Client.exe'
$arguments = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/utf8output', '/codepage:65001',
    ('/win32manifest:' + (Join-Path $PSScriptRoot 'app.manifest')),
    ('/out:' + $exe),
    '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll',
    '/reference:System.Windows.Forms.dll', '/reference:System.Web.Extensions.dll', '/reference:System.Net.Http.dll',
    ('/reference:' + (Resolve-Path -LiteralPath $core).Path),
    ('/reference:' + (Resolve-Path -LiteralPath $forms).Path),
    (Join-Path $PSScriptRoot 'CacheClient.cs')
)
& $CompilerPath @arguments
if ($LASTEXITCODE -ne 0) { throw "Native client build failed (exit $LASTEXITCODE)." }
Copy-Item -LiteralPath $core, $forms, $loader -Destination $output.FullName -Force
Write-Output $exe

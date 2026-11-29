[CmdletBinding(DefaultParameterSetName = 'Sdk')]
param(
    [Parameter(Mandatory)][string]$OutputDir,
    [Parameter(Mandatory)][string]$WorkDir,
    [Parameter(Mandatory)][string]$NodePath,
    [Parameter(Mandatory, ParameterSetName = 'Sdk')][string]$WebView2SdkPath,
    [Parameter(Mandatory, ParameterSetName = 'Binaries')][string]$WebView2BinaryDir,
    [string]$WsPath,
    [string]$CompilerPath
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$source = Split-Path -Parent $PSScriptRoot
$app = Join-Path $source 'app'
if (!$WsPath) { $WsPath = Join-Path $app 'node_modules/ws' }
if (!(Test-Path -LiteralPath $NodePath -PathType Leaf)) { throw 'Supply a Windows x64 node.exe.' }
$nodeInfo = & $NodePath -p 'JSON.stringify({version:process.versions.node,platform:process.platform,arch:process.arch})' | ConvertFrom-Json
if ($LASTEXITCODE -or $nodeInfo.version -notlike '24.*' -or $nodeInfo.platform -ne 'win32' -or $nodeInfo.arch -ne 'x64') {
    throw 'Supply Node.js 24 for Windows x64.'
}
$package = Get-Content -LiteralPath (Join-Path $app 'package.json') -Raw | ConvertFrom-Json
$ws = Get-Content -LiteralPath (Join-Path $WsPath 'package.json') -Raw | ConvertFrom-Json
if ($ws.name -ne 'ws' -or $ws.version -ne $package.dependencies.ws) {
    throw "Supply ws $($package.dependencies.ws)."
}

$target = (New-Item -ItemType Directory -Path $OutputDir -Force).FullName
$working = (New-Item -ItemType Directory -Path $WorkDir -Force).FullName
$native = @{ CompilerPath = $CompilerPath }
if ($WebView2SdkPath) { $native['WebView2SdkPath'] = $WebView2SdkPath }
else { $native['WebView2BinaryDir'] = $WebView2BinaryDir }

foreach ($product in @('Client', 'Sync')) {
    $name = 'FVTT-Cache-' + $product + '-' + $package.version
    $stage = Join-Path $working $name
    if (Test-Path -LiteralPath $stage) { throw "Use a fresh work directory. Already exists: $stage" }
    $appStage = Join-Path $stage 'app'
    $modules = Join-Path $appStage 'node_modules'
    $runtime = Join-Path $stage 'runtime'
    $licenses = Join-Path $stage 'licenses'
    New-Item -ItemType Directory -Path $modules, $runtime, $licenses -Force | Out-Null
    Copy-Item -LiteralPath $NodePath -Destination (Join-Path $runtime 'node.exe')
    $wsStage = Join-Path $modules 'ws'
    New-Item -ItemType Directory -Path $wsStage | Out-Null
    foreach ($file in @('package.json', 'index.js', 'wrapper.mjs', 'browser.js', 'README.md', 'LICENSE', 'lib')) {
        Copy-Item -LiteralPath (Join-Path $WsPath $file) -Destination $wsStage -Recurse
    }
    Copy-Item -LiteralPath "$app/src", "$app/package.json" -Destination $appStage -Recurse
    Copy-Item -LiteralPath "$source/licenses/Node-LICENSE.txt", "$source/licenses/ws-LICENSE.txt" -Destination $licenses
    if ($product -eq 'Client') {
        & "$source/native/build.ps1" -OutDir $stage @native | Out-Null
        Copy-Item -LiteralPath "$app/ui" -Destination $appStage -Recurse
        Copy-Item -LiteralPath "$source/Import-Offline-Pack.ps1", "$source/Build-Offline-Pack.ps1", "$source/README.md" -Destination $stage
        New-Item -ItemType Directory -Path "$stage/tools" | Out-Null
        Copy-Item -LiteralPath "$source/tools/build-offline-pack.mjs", "$source/tools/write-seed-zip.mjs" -Destination "$stage/tools"
        Copy-Item -LiteralPath "$source/licenses/WebView2-LICENSE.txt", "$source/licenses/WebView2-NOTICE.txt" -Destination $licenses
    } else {
        foreach ($file in @('Start-Sync-Server.ps1', 'server-config.example.json', 'nginx.example.conf', 'Caddyfile.example', 'README.md')) {
            Copy-Item -LiteralPath "$source/sync/$file" -Destination $stage
        }
    }

    $sums = @(Get-ChildItem -LiteralPath $stage -Recurse -File | Sort-Object FullName | ForEach-Object {
        [ordered]@{
            path = $_.FullName.Substring($stage.Length + 1).Replace('\', '/')
            bytes = $_.Length
            sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        }
    })
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText((Join-Path $stage 'SHA256SUMS.json'), (ConvertTo-Json -InputObject $sums), $utf8)
    $archive = Join-Path $target ($name + '.zip')
    $partial = $archive + '.' + [Guid]::NewGuid().ToString('N') + '.part'
    try {
        [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $partial)
        Move-Item -LiteralPath $partial -Destination $archive -Force
    } finally {
        if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
    }
    Get-FileHash -LiteralPath $archive -Algorithm SHA256
}

param([string]$Config, [string]$NodePath)
$ErrorActionPreference = 'Stop'
if (!$Config) { $Config = Join-Path $PSScriptRoot 'server-config.json' }
if (!(Test-Path -LiteralPath $Config -PathType Leaf)) {
    throw 'Create server-config.json from server-config.example.json first.'
}
$settings = Get-Content -LiteralPath $Config -Raw | ConvertFrom-Json
foreach ($directory in @($settings.dataRoot, $settings.appRoot)) {
    if ($directory -and !(Test-Path -LiteralPath $directory -PathType Container)) {
        throw "Configured resource directory does not exist: $directory"
    }
}
if (!$NodePath) {
    $NodePath = Join-Path $PSScriptRoot 'runtime/node.exe'
    if (!(Test-Path -LiteralPath $NodePath -PathType Leaf)) {
        $NodePath = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
    }
}
$entry = Join-Path $PSScriptRoot 'app/src/server-main.mjs'
if (!(Test-Path -LiteralPath $entry -PathType Leaf)) {
    $entry = Join-Path $PSScriptRoot '../app/src/server-main.mjs'
}
& $NodePath $entry $Config
exit $LASTEXITCODE

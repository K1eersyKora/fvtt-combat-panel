param(
    [Parameter(Mandatory)][string]$DataRoot,
    [Parameter(Mandatory)][string[]]$Paths,
    [Parameter(Mandatory)][string]$OutZip,
    [string]$PackName,
    [switch]$ManifestOnly,
    [string]$NodePath
)
$ErrorActionPreference = 'Stop'
if (!$NodePath) {
    $NodePath = Join-Path $PSScriptRoot 'runtime/node.exe'
    if (!(Test-Path -LiteralPath $NodePath -PathType Leaf)) {
        $NodePath = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
    }
}
$entry = Join-Path $PSScriptRoot 'tools/build-offline-pack.mjs'
$arguments = @('--dataRoot', $DataRoot, '--outZip', $OutZip)
foreach ($item in $Paths) { $arguments += @('--paths', $item) }
if ($PackName) { $arguments += @('--packName', $PackName) }
if ($ManifestOnly) { $arguments += '--manifestOnly' }
& $NodePath $entry @arguments
exit $LASTEXITCODE

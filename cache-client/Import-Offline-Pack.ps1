param(
    [string]$Pack,
    [string]$Server,
    [string]$Profile,
    [string]$Name,
    [string]$DataDir,
    [string]$CacheDir,
    [string]$AssetRoot,
    [string]$NodePath
)
$ErrorActionPreference = 'Stop'
if (!$NodePath) {
    $NodePath = Join-Path $PSScriptRoot 'runtime/node.exe'
    if (!(Test-Path -LiteralPath $NodePath -PathType Leaf)) {
        $NodePath = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
    }
}
$entry = Join-Path $PSScriptRoot 'app/src/seed-import.mjs'
if (!$Pack) {
    $Pack = (Read-Host 'Path to the offline ZIP or extracted directory').Trim().Trim('"')
}
if (!$Pack) { throw 'No offline pack selected.' }
if ($Profile -and $Server) { throw 'Choose either -Profile or -Server.' }
$options = @()
if ($DataDir) { $options += @('--dataDir', $DataDir) }
if ($CacheDir) { $options += @('--cacheDir', $CacheDir) }
if (!$DataDir -and !$CacheDir -and (Get-Process -Name 'FVTT-Cache-Client' -ErrorAction SilentlyContinue)) {
    throw 'Close all FVTT Cache Client windows and run the import again.'
}
if (!$Profile -and !$Server -and !$CacheDir) {
    $profilesJson = & $NodePath $entry @options --list-profiles
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    $profiles = ConvertFrom-Json -InputObject ($profilesJson -join '')
    $profiles = @($profiles)
    if ($profiles.Count) {
        for ($i = 0; $i -lt $profiles.Count; $i++) {
            Write-Host ('[{0}] {1}  {2}' -f ($i + 1), $profiles[$i].name, $profiles[$i].url)
        }
        $selection = Read-Host 'Enter a profile number, or press Enter to type a server URL'
        if ($selection) {
            $number = 0
            if (![int]::TryParse($selection, [ref]$number) -or $number -lt 1 -or $number -gt $profiles.Count) {
                throw 'Invalid profile number.'
            }
            $Profile = $profiles[$number - 1].id
        }
    }
}
if (!$Profile -and !$Server) { $Server = (Read-Host 'Sync server URL (http://host:43435 or https://domain)').Trim() }
if ($Profile) { $options += @('--profile', $Profile) }
if ($Server) { $options += @('--server', $Server) }
if ($Name) { $options += @('--name', $Name) }
if ($AssetRoot) { $options += @('--assetRoot', $AssetRoot) }
& $NodePath $entry --pack $Pack @options
exit $LASTEXITCODE

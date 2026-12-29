param([Parameter(Mandatory)][string]$Tool)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$toolPath = (Resolve-Path -LiteralPath $Tool).Path
$destination = Join-Path $root 'resources/premiere'
$null = New-Item -ItemType Directory -Force -Path $destination
$build = Join-Path $root 'target'
$null = New-Item -ItemType Directory -Force -Path $build
$id = [guid]::NewGuid().ToString('N')
$cert = Join-Path $build "ply-$id.p12"
$temp = Join-Path $build "ply-$id.zxp"
$secret = [guid]::NewGuid().ToString('N')
try {
    & $toolPath -selfSignedCert CN Shanghai PlyMotion 'PlyMotion Integration' $secret $cert -validityDays 1825
    if ($LASTEXITCODE) { throw 'Certificate creation failed' }
    & $toolPath -sign (Join-Path $root 'premiere') $temp $cert $secret
    if ($LASTEXITCODE) { throw 'ZXP signing failed' }
    & $toolPath -verify $temp
    if ($LASTEXITCODE) { throw 'ZXP verification failed' }
    Copy-Item -LiteralPath $temp -Destination (Join-Path $destination 'PlyMotion.zxp') -Force
} finally {
    if (Test-Path -LiteralPath $cert) { Remove-Item -LiteralPath $cert }
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
}

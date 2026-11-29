$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$dataDirectory = Join-Path $projectRoot 'data'
$targetDatabase = Join-Path $dataDirectory 'philippines-poi.db'
$downloadId = [guid]::NewGuid().ToString('N')
$stagingDatabase = Join-Path $dataDirectory "philippines-poi.db.new-$downloadId"
$workingDirectory = Join-Path $env:TEMP "wer2go-vela-poi-$downloadId"
$archivePath = Join-Path $workingDirectory 'philippines.zip'
$extractDirectory = Join-Path $workingDirectory 'extracted'
$sourceDatabase = Join-Path $extractDirectory 'philippines.db'
$downloadUrl = 'https://github.com/PimpinPumpkin/Vela/releases/download/poi-packs/philippines.zip'

try {
  New-Item -ItemType Directory -Force -Path $dataDirectory, $workingDirectory, $extractDirectory | Out-Null
  Invoke-WebRequest -Uri $downloadUrl -OutFile $archivePath
  Expand-Archive -LiteralPath $archivePath -DestinationPath $extractDirectory

  if (!(Test-Path -LiteralPath $sourceDatabase -PathType Leaf)) {
    throw 'The downloaded Vela archive did not contain philippines.db.'
  }

  Copy-Item -LiteralPath $sourceDatabase -Destination $stagingDatabase
  Move-Item -LiteralPath $stagingDatabase -Destination $targetDatabase -Force
  $database = Get-Item -LiteralPath $targetDatabase
  Write-Output "Installed Philippines POI database: $([math]::Round($database.Length / 1MB, 1)) MB at $targetDatabase"
  Write-Output 'Restart Wer2Go to load the updated place database.'
} finally {
  if (Test-Path -LiteralPath $stagingDatabase) {
    Remove-Item -LiteralPath $stagingDatabase -Force
  }
  if (Test-Path -LiteralPath $workingDirectory) {
    Remove-Item -LiteralPath $workingDirectory -Recurse -Force
  }
}

$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.27.2/OpenExtract-Setup-0.27.2.exe'
  checksum64     = 'b7b88343cde6c8829209db2f190295a790d3133aac014eeaecf21fcb8ebd1aa5'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

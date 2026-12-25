$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.27.5/OpenExtract-Setup-0.27.5.exe'
  checksum64     = 'd4ce5b9cd39b9d87644d9e6ae6c5292b812aea49f7589a79390d02196628a029'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

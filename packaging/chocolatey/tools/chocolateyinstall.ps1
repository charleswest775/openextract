$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.27.7/OpenExtract-Setup-0.27.7.exe'
  checksum64     = '00fab31f10b9ef811cd99895e7f483d46cdcbb9ce6bc0e102054f6b5e02969c9'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

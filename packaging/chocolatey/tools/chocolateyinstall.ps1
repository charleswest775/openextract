$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.27.4/OpenExtract-Setup-0.27.4.exe'
  checksum64     = '8913a7ee4dd81880a16b59dbc6c85dd2f9f1ac4f95da446387c84095f892b43d'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

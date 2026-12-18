$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.27.1/OpenExtract-Setup-0.27.1.exe'
  checksum64     = '74dd9b2abb5367c18bb5dd69756340ca6ec38f04ab6574fd1d441d6824e9d84b'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

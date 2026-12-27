$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.27.6/OpenExtract-Setup-0.27.6.exe'
  checksum64     = 'f1b919dcea6ee56f1c7037a90771a079b8a9d8ef1e76e7f0e0e569b520fb78ad'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

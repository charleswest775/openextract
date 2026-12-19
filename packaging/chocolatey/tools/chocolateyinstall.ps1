$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.27.3/OpenExtract-Setup-0.27.3.exe'
  checksum64     = 'd958ec73e2e1194da44a319fe6ba30220386142fbc2bb825efcc60a39d613393'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

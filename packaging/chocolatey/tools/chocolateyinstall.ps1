$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.26.0/OpenExtract-Setup-0.26.0.exe'
  checksum64     = '1b016b2f1ef855cb1e38e568a5773ddd25cb97964bee0fa6191b8c3090449a56'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

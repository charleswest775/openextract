$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.24.0/OpenExtract-Setup-0.24.0.exe'
  checksum64     = '9c7694b31821d3e289ffd5da801f9ee6d3c19244f626ea2024618d3f3328c69b'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

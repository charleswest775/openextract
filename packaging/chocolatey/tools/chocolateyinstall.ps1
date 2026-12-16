$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.27.0/OpenExtract-Setup-0.27.0.exe'
  checksum64     = '40e8f68f7694fbe14ba40f6902c39d0576ddb879b4f32e1dbcac6e9defe13cdc'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

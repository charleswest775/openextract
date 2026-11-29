$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.23.0/OpenExtract-Setup-0.23.0.exe'
  checksum64     = '572e705adb98235cd479cd1ffffa5875e04850df62b2a87949fb63bfb8a0b050'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

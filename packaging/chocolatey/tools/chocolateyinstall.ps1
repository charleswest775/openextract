$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.27.8/OpenExtract-Setup-0.27.8.exe'
  checksum64     = '4fc18114fdeefafa2286575bd831d709cd7aa143295d629c0082812e4a304ff0'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

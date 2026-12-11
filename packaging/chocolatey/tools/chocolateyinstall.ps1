$ErrorActionPreference = 'Stop'

$packageArgs = @{
  packageName    = 'openextract'
  fileType       = 'exe'
  url64bit       = 'https://github.com/charleswest775/openextract/releases/download/v0.25.0/OpenExtract-Setup-0.25.0.exe'
  checksum64     = 'eb111a7380b6633922bd3eb37d21afcf3f32c541e1164d11d43432b867b7263b'
  checksumType64 = 'sha256'
  silentArgs     = '/S'
  validExitCodes = @(0)
}

Install-ChocolateyPackage @packageArgs

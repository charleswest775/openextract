# What openextract.app/ask promises people who already have OpenExtract, on Windows: the Ask edition takes the
# regular app's place, settings carry over, and installing the regular one again goes back. Installs the regular
# release, the Ask edition over it, then the regular release over that, checking after each.
#
#   pwsh scripts/installers/ask-over-regular.ps1 -Regular <OpenExtract-Setup-X.Y.Z.exe> -Ask <OpenExtract-Ask-Setup-....exe>
#
# It installs OpenExtract on the machine it runs on: for a CI runner, not your own computer.
param(
  [Parameter(Mandatory)] [string] $Regular,
  [Parameter(Mandatory)] [string] $Ask
)
$ErrorActionPreference = 'Stop'
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\openextract'
$settingsDir = Join-Path $env:APPDATA 'OpenExtract'
$marker = Join-Path $settingsDir 'ask-over-regular-marker.txt'
$script:failed = 0

function Check([string] $what, [bool] $ok, [string] $detail = '') {
  if ($ok) { Write-Output "ok    $what" } else { $script:failed++; Write-Output "::error::$what $detail" }
}

function Install([string] $installer) {
  $process = Start-Process -FilePath $installer -ArgumentList '/S' -PassThru
  if (-not $process.WaitForExit(300000)) { $process.Kill(); throw "$installer didn't finish in 5 minutes" }
  Check "$(Split-Path $installer -Leaf) installs silently" ($process.ExitCode -eq 0) "(exit code $($process.ExitCode))"
}

function CheckInstalled([string] $label, [string] $version, [bool] $hasAsk) {
  $exe = Join-Path $installDir 'OpenExtract.exe'
  Check "${label}: OpenExtract.exe is in $installDir" (Test-Path $exe)
  $entries = @(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object { $_.DisplayName -like 'OpenExtract*' })
  Check "${label}: Windows lists one OpenExtract" ($entries.Count -eq 1) "($($entries.Count): $($entries.DisplayName -join ', '))"
  Check "${label}: it's version $version" ($entries.Count -eq 1 -and $entries[0].DisplayVersion -eq $version) "(it's $($entries.DisplayVersion -join ', '))"
  $askExe = Join-Path $installDir 'resources\ask-server\openextract-ask.exe'
  Check "${label}: $(if ($hasAsk) { "Ask's program is there" } else { "nothing of Ask is there" })" ((Test-Path $askExe) -eq $hasAsk)
  if (-not $hasAsk) { Check "${label}: no ask-server folder is left" (-not (Test-Path (Join-Path $installDir 'resources\ask-server'))) }
  Check "${label}: settings are kept" (Test-Path $marker)
}

$regularVersion = [regex]::Match((Split-Path $Regular -Leaf), '\d+\.\d+\.\d+').Value
$askVersion = [regex]::Match((Split-Path $Ask -Leaf), '\d+\.\d+\.\d+-ask\.\d+').Value
New-Item -ItemType Directory -Force $settingsDir | Out-Null
Set-Content $marker 'settings from before'

Install $Regular
CheckInstalled 'regular' $regularVersion $false
Install $Ask
CheckInstalled 'the Ask edition over it' $askVersion $true
Install $Regular
CheckInstalled 'regular again' $regularVersion $false

if ($script:failed) { Write-Output "$($script:failed) failed"; exit 1 }

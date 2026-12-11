param(
  [int]$TargetProcessId = 0,
  [string]$AppPath = '',
  [string]$Screenshot = '',
  [int]$TimeoutSeconds = 120
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing
Add-Type -Path (Join-Path $PSScriptRoot '../../ci/windows-installer-ui.cs') -ReferencedAssemblies System,System.Core,System.Drawing
[ZhiYuan.Acceptance.InstallerUi]::UsePhysicalCoordinates()
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
do {
  $ids = @($TargetProcessId)
  if ($AppPath) {
    $ids = @(Get-CimInstance Win32_Process | Where-Object {
      $_.ExecutablePath -and $_.ExecutablePath -ieq $AppPath
    } | ForEach-Object { [int]$_.ProcessId })
  }
  $windows = @([ZhiYuan.Acceptance.InstallerUi]::Windows() | Where-Object {
    $_.ProcessId -in $ids -and $_.Width -gt 200 -and $_.Height -gt 200 -and
      (-not $AppPath -or $_.ClassName -eq 'Chrome_WidgetWin_1')
  })
  if ($windows.Count -eq 1) {
    $window = $windows[0]
    if ($Screenshot) { [ZhiYuan.Acceptance.InstallerUi]::Capture($window.Handle, $Screenshot) }
    [ordered]@{ processIds = $ids; window = $window } | ConvertTo-Json -Depth 6
    exit 0
  }
  if ($windows.Count -gt 1) { throw "Expected one target window, found $($windows.Count)" }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
throw "Timed out waiting for target window after $TimeoutSeconds seconds"

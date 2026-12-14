param(
  [Parameter(Mandatory = $true)][string]$InstallRoot,
  [int]$TimeoutSeconds = 30
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$prefix = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\') + '\'
function Get-OwnedProcesses {
  @(Get-CimInstance Win32_Process | Where-Object {
    $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
  })
}
Add-Type -AssemblyName System.Drawing
Add-Type -Path (Join-Path $PSScriptRoot '../../ci/windows-installer-ui.cs') -ReferencedAssemblies System,System.Core,System.Drawing
$processes = Get-OwnedProcesses
$ids = @($processes | ForEach-Object { [int]$_.ProcessId })
foreach ($window in @([ZhiYuan.Acceptance.InstallerUi]::Windows() | Where-Object { $_.ProcessId -in $ids })) {
  [ZhiYuan.Acceptance.InstallerUi]::Close($window.Handle)
}
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
while (@(Get-OwnedProcesses).Count -gt 0 -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 250
}
foreach ($process in Get-OwnedProcesses) {
  Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 500
$remaining = @(Get-OwnedProcesses)
[ordered]@{ stopped = $ids; remaining = @($remaining | ForEach-Object { $_.ProcessId }) } | ConvertTo-Json -Depth 4
if ($remaining.Count -gt 0) { throw 'Owned application processes did not exit' }

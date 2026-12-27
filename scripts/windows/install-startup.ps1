# Starts KhaoHom hidden in the tray when you log on, through a Task Scheduler task.
#   powershell -ExecutionPolicy Bypass -File scripts\windows\install-startup.ps1            install
#   powershell -ExecutionPolicy Bypass -File scripts\windows\install-startup.ps1 -Start     install and start now
#   powershell -ExecutionPolicy Bypass -File scripts\windows\install-startup.ps1 -Uninstall remove
# ASCII only: Windows PowerShell 5.1 misreads UTF-8 scripts without a BOM.
param([switch]$Uninstall, [switch]$Start)
$ErrorActionPreference = 'Stop'
$task = 'KhaoHom'

if ($Uninstall) {
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $task -Confirm:$false
    Write-Host "Removed startup task '$task'. A running KhaoHom keeps running until you quit it from the tray."
  } else { Write-Host "Startup task '$task' is not installed." }
  exit 0
}

$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$exe = Join-Path $root 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $exe)) {
  if (-not (Test-Path "$root\node_modules\electron\cli.js")) { throw "Run 'npm install' in $root first." }
  & node "$root\node_modules\electron\cli.js" --version | Out-Null  # downloads the Electron binary on first use
  if (-not (Test-Path $exe)) { throw 'Electron could not be downloaded. Check the network and try again.' }
}

$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$definition = @{
  TaskName  = $task
  Action    = New-ScheduledTaskAction -Execute $exe -Argument "`"$root`" --hidden" -WorkingDirectory $root
  Trigger   = New-ScheduledTaskTrigger -AtLogOn -User $user
  # Interactive + Limited: runs on your desktop, without admin rights.
  Principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  Settings  = $settings
}
try { Register-ScheduledTask @definition -Force | Out-Null } catch {
  if ("$_" -match 'denied') { throw 'Windows refused to create the task. Run this script again from an administrator PowerShell.' }
  throw
}
Write-Host "Installed startup task '$task' for $user."
if ($Start) { Start-ScheduledTask -TaskName $task; Write-Host 'Started. Look for the three-grain icon in the tray.' }

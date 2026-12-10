# Exercise the installer with real .lnk files and a disposable HKCU key.
$ErrorActionPreference = 'Stop'
$id = [guid]::NewGuid().ToString('N')
$root = Join-Path ([IO.Path]::GetTempPath()) "qw-skin-entries-$id"
$run = "HKCU:\Software\QwenSkinEntriesTest-$id"
$helper = Join-Path $PSScriptRoot '..\scripts\windows-launch-entries.ps1'
$exe = Join-Path $root 'Qianwen.exe'
$original = '--launch-from=desktopicon --user-data-dir="C:\Test Profile"'
$shell = New-Object -ComObject WScript.Shell
function Assert($Condition, [string]$Message) { if (!$Condition) { throw $Message } }
try {
  $dirs = @{ DesktopDir = "$root\desktop"; ProgramsDir = "$root\programs"; TaskBarDir = "$root\pins"; RunKey = $run }
  New-Item -ItemType Directory -Path $dirs.DesktopDir, $dirs.ProgramsDir, $dirs.TaskBarDir -Force | Out-Null
  New-Item -ItemType File -Path $exe | Out-Null
  $desktop = Join-Path $dirs.DesktopDir 'Qianwen.lnk'
  $pin = Join-Path $dirs.TaskBarDir 'my-port.lnk'
  foreach ($file in $desktop, $pin) {
    $link = $shell.CreateShortcut($file)
    $link.TargetPath = $exe
    $link.Arguments = if ($file -eq $pin) { '--remote-debugging-port=9000' } else { $original }
    $link.Save()
  }
  New-Item -Path $run | Out-Null
  $login = '"' + $exe + '" --launch-from=loginitem'
  New-ItemProperty -LiteralPath $run -Name qianwen -Value $login -PropertyType ExpandString | Out-Null
  foreach ($port in 19222, 19222, 29322) {
    $result = & $helper @dirs -Mode Install -QianwenExe $exe -Port $port | ConvertFrom-Json
    Assert ($result.warnings.Count -eq 0 -and $result.shortcuts.Count -eq 2) 'Expected desktop and Start menu links'
    $pair = "--remote-debugging-port=$port --qw-skin-port=$port"
    Assert ($shell.CreateShortcut($desktop).Arguments -ceq "$original $pair") 'Desktop arguments lost or duplicated'
    Assert ($shell.CreateShortcut($pin).Arguments -ceq '--remote-debugging-port=9000') 'User CDP port changed'
    Assert ((Get-ItemPropertyValue -LiteralPath $run -Name qianwen) -ceq "$login $pair") 'Login arguments incorrect'
  }
  # A later user edit survives uninstall.
  $link = $shell.CreateShortcut($desktop)
  $link.Arguments += ' --later'
  $link.Save()
  & $helper @dirs -Mode Remove | Out-Null
  & $helper @dirs -Mode Remove | Out-Null
  Assert ($shell.CreateShortcut($desktop).Arguments -ceq "$original --later") 'Uninstall changed user arguments'
  Assert (@(Get-ChildItem -LiteralPath $dirs.ProgramsDir).Count -eq 0) 'Generated Start menu shortcut survived uninstall'
  Assert ((Get-ItemPropertyValue -LiteralPath $run -Name qianwen) -ceq $login) 'Login command not restored'
  Assert ((Get-Item -LiteralPath $run).GetValueKind('qianwen') -eq 'ExpandString') 'Login value type changed'
} finally {
  if (Test-Path -LiteralPath $run) { Remove-Item -LiteralPath $run }
  if ((Test-Path -LiteralPath $root) -and (Get-Item -LiteralPath $root).Parent.FullName -eq [IO.Path]::GetTempPath().TrimEnd('\')) {
    Remove-Item -LiteralPath $root -Recurse -Force
  }
}

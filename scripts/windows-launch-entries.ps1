# Windows PowerShell 5.1 compatible. Only current-user launch entries are in scope.
param(
  [ValidateSet('Install', 'Remove')][string]$Mode = 'Install',
  [string]$QianwenExe,
  [string]$DaemonPath,
  [ValidateRange(1,65535)][int]$Port = 19222,
  [string]$DesktopDir = [Environment]::GetFolderPath('DesktopDirectory'),
  [string]$ProgramsDir = [Environment]::GetFolderPath('Programs'),
  [string]$TaskBarDir = "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar",
  [string]$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$install = $Mode -eq 'Install'
if ($install -and ([IO.Path]::GetFileName($QianwenExe) -ne 'qianwen.exe' -or !(Test-Path -LiteralPath $QianwenExe -PathType Leaf))) {
  throw 'Qianwen.exe was not found'
}
# The matching port in the second switch proves ownership. A user's existing CDP switch is left alone.
$owned = '(?:^| )--remote-debugging-port=(\d+) --qw-skin-port=\1(?=\s|$)'
$pair = "--remote-debugging-port=$Port --qw-skin-port=$Port"
$linkDescription = 'Qwen Skin Studio - Qianwen Desktop'
$linkName = "$([char]0x5343)$([char]0x95ee) ($([char]0x76ae)$([char]0x80a4)).lnk"
$shell = New-Object -ComObject WScript.Shell
$links = @()
$warnings = @()
function Update-Arguments([string]$Original) {
  $base = $Original -creplace $owned, ''
  if (!$install -or $base -match '(?:^|\s)--remote-debugging-port(?:=|\s|$)') { return $base }
  if (!$base) { return $pair }
  return "$base $pair"
}
foreach ($root in @($DesktopDir, $ProgramsDir, $TaskBarDir)) {
  if (!$root -or !(Test-Path -LiteralPath $root -PathType Container)) { continue }
  $usable = $false
  foreach ($file in (Get-ChildItem -LiteralPath $root -Filter '*.lnk' -File -Recurse:($root -eq $ProgramsDir) -ErrorAction SilentlyContinue)) {
    try {
      $link = $shell.CreateShortcut($file.FullName)
      if ([IO.Path]::GetFileName($link.TargetPath) -ne 'qianwen.exe') { continue }
      if ($install -and $link.TargetPath -ne $QianwenExe) { continue }
      $original = $link.Arguments
      if (!$install -and $link.Description -eq $linkDescription -and $original -cmatch '^--remote-debugging-port=(\d+) --qw-skin-port=\1$') {
        Remove-Item -LiteralPath $file.FullName
        continue
      }
      $updated = Update-Arguments $original
      if ($updated -cne $original) { $link.Arguments = $updated; $link.Save() }
      if ($install -and $updated -match "(?:^|\s)--remote-debugging-port=$Port(?=\s|$)") {
        $usable = $true
        $links += $file.FullName
      }
    } catch { $warnings += "$($file.FullName): $_" }
  }
  # A shared desktop/Start menu icon is read-only for a standard user. Supply a personal entry there.
  if ($install -and !$usable -and $root -ne $TaskBarDir) {
    $name = Join-Path $root $linkName
    try {
      if (Test-Path -LiteralPath $name) { throw 'Shortcut name already in use' }
      $link = $shell.CreateShortcut($name)
      $link.TargetPath = $QianwenExe
      $link.Arguments = $pair
      $link.Description = $linkDescription
      $link.WorkingDirectory = [IO.Path]::GetDirectoryName($QianwenExe)
      $link.Save()
      $links += $name
    } catch { $warnings += "${name}: $_" }
  }
}
# Preserve the app's own login preference and its value type. Never add a login item for Qianwen itself.
$key = Get-Item -LiteralPath $RunKey -ErrorAction SilentlyContinue
if ($key -and $key.GetValueNames() -contains 'qianwen') {
  $original = $key.GetValue('qianwen', $null, 'DoNotExpandEnvironmentNames')
  if ($original -is [string] -and $original -match '^\s*(?:"(?<exe>[^"]+)"|(?<exe>[^"]*?qianwen\.exe))(?=\s|$)') {
    $exe = [Environment]::ExpandEnvironmentVariables($Matches.exe)
    if ([IO.Path]::GetFileName($exe) -eq 'qianwen.exe' -and (!$install -or $exe -eq $QianwenExe)) {
      try {
        $updated = Update-Arguments $original
        if ($updated -cne $original) { Set-ItemProperty -LiteralPath $RunKey -Name qianwen -Value $updated }
      } catch { $warnings += "Login item: $_" }
    }
  }
}
if ($install -and $DaemonPath) {
  # Upgrades can leave two resident injectors even though there is only one pid file.
  # Keep the resident performing an online update alive to deliver its completion reply.
  $pattern = '^\s*(?:"[^"]+"|\S+)\s+"?' + [regex]::Escape($DaemonPath) + '"?\s+.*?--(?:launch|attach|watch)(?=\s|$)'
  try {
    $old = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match $pattern })
    if ($old.Count) {
      $ancestors = @()
      $ancestor = $PID
      while ($ancestor -and $ancestors -notcontains $ancestor) {
        $ancestors += $ancestor
        $ancestor = (Get-CimInstance Win32_Process -Filter "ProcessId=$ancestor").ParentProcessId
      }
      foreach ($node in $old) {
        if ($ancestors -contains $node.ProcessId) { continue }
        $process = Get-Process -Id $node.ProcessId -ErrorAction SilentlyContinue
        if ($process -and [Math]::Abs(($process.StartTime - $node.CreationDate).TotalMilliseconds) -lt 1) {
          $process.Kill()
        }
      }
    }
  } catch { $warnings += "Previous skin daemon: $_" }
}
[pscustomobject]@{ shortcuts = $links; warnings = $warnings } | ConvertTo-Json -Compress

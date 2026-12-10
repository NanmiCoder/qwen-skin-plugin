# qwen-skin-plugin · Windows PowerShell 零依赖一键安装脚本
# 用法：powershell -ExecutionPolicy Bypass -File scripts\install.ps1

param(
  [string]$TargetDir = "$env:USERPROFILE\.qianwen-skins\extension",
  [int]$CdpPort = 19222,
  [switch]$NoClipboard,
  [switch]$NoLauncher,
  [switch]$NoAutostart,
  [switch]$SkipBuild,
  [switch]$Uninstall,
  [switch]$PurgeRepo,
  [switch]$Json
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$SourceExt = Join-Path $RepoRoot "extension"
$SourceDaemon = Join-Path $RepoRoot "scripts\cdp-daemon.mjs"
$TargetDir = [System.IO.Path]::GetFullPath($TargetDir)
$BaseDir = Split-Path -Parent $TargetDir
$DefaultBaseDir = Join-Path $env:USERPROFILE ".qianwen-skins"

function Stop-DaemonFromPidFile([string]$PidPath) {
  if (-not (Test-Path $PidPath)) { return }
  try {
    $pidNum = [int](Get-Content -Path $PidPath -Raw).Trim()
    if ($pidNum -gt 0) {
      $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$pidNum" -ErrorAction SilentlyContinue
      if ($proc -and $proc.CommandLine -match "cdp-daemon\.mjs") {
        Stop-Process -Id $pidNum -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {}
}

if ($Uninstall) {
  $NodeCmdU = Get-Command node -ErrorAction SilentlyContinue
  $NodeBinU = if ($NodeCmdU -and $NodeCmdU.Source) { $NodeCmdU.Source } else { $null }
  if (-not $NodeBinU) {
    foreach ($nc in @(
      "$env:ProgramFiles\nodejs\node.exe",
      "$env:LOCALAPPDATA\Qianwen\qwen-agent\resources\bins\node.exe",
      "$env:APPDATA\Qianwen\qwen-agent\resources\bins\node.exe"
    )) {
      if ($nc -and (Test-Path $nc)) { $NodeBinU = $nc; break }
    }
  }
  $DaemonForTeardown = if (Test-Path (Join-Path $BaseDir "cdp-daemon.mjs")) { Join-Path $BaseDir "cdp-daemon.mjs" } else { $SourceDaemon }
  if ($NodeBinU -and (Test-Path $DaemonForTeardown)) {
    try {
      & $NodeBinU $DaemonForTeardown --teardown --purge-data --port=$CdpPort --json 2>$null | Out-Null
    } catch {}
  }
  if (!$NodeBinU) { & (Join-Path $PSScriptRoot "windows-launch-entries.ps1") -Mode Remove | Out-Null }
  Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "QianwenSkinWatcher" -ErrorAction SilentlyContinue
  Stop-DaemonFromPidFile (Join-Path $BaseDir "watcher.pid")
  Stop-DaemonFromPidFile (Join-Path $BaseDir "cdp-daemon.pid")
  if ($BaseDir -ne $DefaultBaseDir) {
    Stop-DaemonFromPidFile (Join-Path $DefaultBaseDir "cdp-daemon.pid")
  }
  if (Test-Path $TargetDir) { Remove-Item -Recurse -Force $TargetDir }
  foreach ($f in @("cdp-daemon.mjs", "cdp-daemon.pid", "cdp-daemon.log", "daemon-state.json", "install-info.json", "update-check.json", "state.json", "watcher.pid", "watcher.log", "watcher.log.1", "watcher.vbs", "windows-launch-entries.ps1", "launch-qianwen-skin.bat", "uninstall-qianwen-skin.bat")) {
    $p = Join-Path $BaseDir $f
    if (Test-Path $p) { Remove-Item -Force $p }
  }
  if ($PurgeRepo -and (Test-Path (Join-Path $BaseDir "repo\SKILL.md"))) {
    Remove-Item -Recurse -Force (Join-Path $BaseDir "repo")
  }
  if ($Json) {
    @{ ok = $true; action = "uninstall"; removed = $TargetDir; purgedRepo = [bool]$PurgeRepo } | ConvertTo-Json -Depth 3
  } else {
    Write-Host "✓ 已实时卸除千问页面皮肤并彻底卸载插件: $BaseDir" -ForegroundColor Green
  }
  exit 0
}

if (-not (Test-Path (Join-Path $SourceExt "manifest.json"))) {
  Write-Error "未找到扩展目录: $SourceExt"
  exit 1
}
if (-not (Test-Path $SourceDaemon)) {
  Write-Error "未找到 CDP 守护脚本: $SourceDaemon"
  exit 1
}

if (Test-Path $TargetDir) {
  Remove-Item -Recurse -Force $TargetDir
}
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
Copy-Item -Path (Join-Path $SourceExt "*") -Destination $TargetDir -Recurse -Force

$DaemonDst = Join-Path $BaseDir "cdp-daemon.mjs"
$LogFile = Join-Path $BaseDir "cdp-daemon.log"
Copy-Item -Path $SourceDaemon -Destination $DaemonDst -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "windows-launch-entries.ps1") -Destination $BaseDir -Force

$Candidates = @()
foreach ($dir in @("QianwenApp", "Qianwen")) {
  $Candidates += @(
    "$env:ProgramFiles\$dir\qianwen.exe",
    "$env:ProgramFiles\$dir\Application\qianwen.exe",
    "$env:LOCALAPPDATA\$dir\qianwen.exe",
    "$env:LOCALAPPDATA\$dir\Application\qianwen.exe",
    "$env:LOCALAPPDATA\Programs\$dir\qianwen.exe",
    "${env:ProgramFiles(x86)}\$dir\qianwen.exe",
    "${env:ProgramFiles(x86)}\$dir\Application\qianwen.exe"
  )
}
$QianwenExe = $null
foreach ($c in $Candidates) {
  if ($c -and (Test-Path $c)) {
    $QianwenExe = $c
    break
  }
}
if (-not $QianwenExe) {
  # Registry fallback: uninstall entries / App Paths -> a file literally named qianwen.exe
  $RegValues = @()
  $RegRoots = @(
    "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
    "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
    "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*"
  )
  Get-ItemProperty $RegRoots -ErrorAction SilentlyContinue |
    Where-Object { "$($_.DisplayName)|$($_.DisplayIcon)|$($_.InstallLocation)|$($_.UninstallString)" -match "qianwen|tongyi" } |
    ForEach-Object { $RegValues += @($_.DisplayIcon, $_.InstallLocation, $_.UninstallString) }
  foreach ($k in @("HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\qianwen.exe", "HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\qianwen.exe")) {
    $RegValues += (Get-ItemProperty $k -ErrorAction SilentlyContinue).'(default)'
  }
  foreach ($v in $RegValues) {
    if (-not $v) { continue }
    $p = "$v".Trim()
    if ($p -match '^"([^"]+)"') { $p = $Matches[1] }
    $p = $p -replace ',\s*-?\d+\s*$', ''
    if ($p -match '^(.*?\.exe)(\s|$)') { $p = $Matches[1] }
    if ($p -notmatch '^[A-Za-z]:\\') { continue }
    $dir = if ($p -match '\.[A-Za-z0-9]{2,4}$') { Split-Path $p -Parent } else { $p.TrimEnd('\') }
    $tries = @()
    if ((Split-Path $p -Leaf) -ieq "qianwen.exe") { $tries += $p }
    $tries += @((Join-Path $dir "qianwen.exe"), (Join-Path $dir "Application\qianwen.exe"))
    foreach ($t in $tries) { if (Test-Path $t) { $QianwenExe = $t; break } }
    if ($QianwenExe) { break }
  }
}

$NodeBin = $null
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($NodeCmd -and $NodeCmd.Source) {
  $NodeBin = $NodeCmd.Source
} else {
  foreach ($nc in @(
    "$env:ProgramFiles\nodejs\node.exe",
    "$env:LOCALAPPDATA\Qianwen\qwen-agent\resources\bins\node.exe",
    "$env:APPDATA\Qianwen\qwen-agent\resources\bins\node.exe"
  )) {
    if ($nc -and (Test-Path $nc)) { $NodeBin = $nc; break }
  }
}

$BatPath = $null
$RelaunchCmd = $null
$UninstBatPath = $null
$UninstallCmd = $null
$StatusCmd = if ($NodeCmd) { "node `"$DaemonDst`" --status --port=$CdpPort" } elseif ($NodeBin) { "`"$NodeBin`" `"$DaemonDst`" --status --port=$CdpPort" } else { "node `"$DaemonDst`" --status --port=$CdpPort" }

if (-not $NoLauncher) {
  $BatPath = Join-Path $BaseDir "launch-qianwen-skin.bat"
  $ExtFolderName = Split-Path -Leaf $TargetDir
  # Pure ASCII + CRLF + NO BOM + %~dp0 dynamic resolution so ANY Chinese/Unicode/space Windows username works!
  $BatLines = @(
    '@echo off',
    'setlocal',
    'set "BASE_DIR=%~dp0"',
    'if "%BASE_DIR:~-1%"=="\" set "BASE_DIR=%BASE_DIR:~0,-1%"',
    "set `"EXT_DIR=%BASE_DIR%\$ExtFolderName`"",
    'set "DAEMON_JS=%BASE_DIR%\cdp-daemon.mjs"',
    'set "LOG_FILE=%BASE_DIR%\cdp-daemon.log"',
    "if `"%QW_SKIN_CDP_PORT%`"==`"`" set `"QW_SKIN_CDP_PORT=$CdpPort`"",
    'set "NODE_BIN="',
    'for /f "delims=" %%i in (''where node 2^>nul'') do if not defined NODE_BIN set "NODE_BIN=%%i"',
    'if not defined NODE_BIN if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"',
    'if not defined NODE_BIN if exist "%LOCALAPPDATA%\Qianwen\qwen-agent\resources\bins\node.exe" set "NODE_BIN=%LOCALAPPDATA%\Qianwen\qwen-agent\resources\bins\node.exe"',
    'if not defined NODE_BIN if exist "%APPDATA%\Qianwen\qwen-agent\resources\bins\node.exe" set "NODE_BIN=%APPDATA%\Qianwen\qwen-agent\resources\bins\node.exe"',
    'if not defined NODE_BIN (',
    '  echo [ERROR] Node.js not found. Please install Node.js 18+ or open Qianwen once.',
    '  if /I not "%~1"=="--no-pause" pause',
    '  exit /b 1',
    ')',
    'echo [Qwen Skin] Launching Qianwen Desktop in zero-invasive CDP skin mode (port %QW_SKIN_CDP_PORT%)...',
    '"%NODE_BIN%" "%DAEMON_JS%" --launch --daemonize --port=%QW_SKIN_CDP_PORT% --ext-dir="%EXT_DIR%"',
    'for /L %%i in (1,1,20) do (',
    '  ping -n 2 127.0.0.1 >nul',
    '  "%NODE_BIN%" "%DAEMON_JS%" --status --port=%QW_SKIN_CDP_PORT% >nul 2>&1 && (',
    '    "%NODE_BIN%" "%DAEMON_JS%" --status --port=%QW_SKIN_CDP_PORT%',
    '    echo [Qwen Skin] Ready! Shortcuts: Ctrl+Shift+K Settings ^| Ctrl+Shift+0 Revert ^| Esc Skip Intro',
    '    exit /b 0',
    '  )',
    ')',
    'echo [WARN] Timed out waiting for Qianwen injection. Check log: %LOG_FILE%',
    'if /I not "%~1"=="--no-pause" pause',
    'exit /b 1'
  )
  $BatText = ($BatLines -join "`r`n") + "`r`n"
  [System.IO.File]::WriteAllText($BatPath, $BatText, [System.Text.ASCIIEncoding]::new())
  $RelaunchCmd = "cmd /c `"$BatPath`" --no-pause"

  $UninstBatPath = Join-Path $BaseDir "uninstall-qianwen-skin.bat"
  $UninstLines = @(
    '@echo off',
    'setlocal',
    'set "BASE_DIR=%~dp0"',
    'if "%BASE_DIR:~-1%"=="\" set "BASE_DIR=%BASE_DIR:~0,-1%"',
    'set "DAEMON_JS=%BASE_DIR%\cdp-daemon.mjs"',
    "if `"%QW_SKIN_CDP_PORT%`"==`"`" set `"QW_SKIN_CDP_PORT=$CdpPort`"",
    'set "NODE_BIN="',
    'for /f "delims=" %%i in (''where node 2^>nul'') do if not defined NODE_BIN set "NODE_BIN=%%i"',
    'if not defined NODE_BIN if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"',
    'if not defined NODE_BIN if exist "%LOCALAPPDATA%\Qianwen\qwen-agent\resources\bins\node.exe" set "NODE_BIN=%LOCALAPPDATA%\Qianwen\qwen-agent\resources\bins\node.exe"',
    'if not defined NODE_BIN if exist "%APPDATA%\Qianwen\qwen-agent\resources\bins\node.exe" set "NODE_BIN=%APPDATA%\Qianwen\qwen-agent\resources\bins\node.exe"',
    'echo [Qwen Skin] Unloading skin from live Qianwen and stopping background daemon...',
    'reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v QianwenSkinWatcher /f >nul 2>&1',
    'if defined NODE_BIN if exist "%DAEMON_JS%" "%NODE_BIN%" "%DAEMON_JS%" --teardown --purge-data --port=%QW_SKIN_CDP_PORT%',
    'if exist "%BASE_DIR%\windows-launch-entries.ps1" powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%BASE_DIR%\windows-launch-entries.ps1" -Mode Remove >nul',
    "if exist `"%BASE_DIR%\$ExtFolderName`" rmdir /S /Q `"%BASE_DIR%\$ExtFolderName`"",
    'if exist "%BASE_DIR%\repo\SKILL.md" rmdir /S /Q "%BASE_DIR%\repo"',
    'del /F /Q "%BASE_DIR%\cdp-daemon.mjs" "%BASE_DIR%\cdp-daemon.pid" "%BASE_DIR%\cdp-daemon.log" "%BASE_DIR%\daemon-state.json" "%BASE_DIR%\install-info.json" "%BASE_DIR%\update-check.json" "%BASE_DIR%\state.json" "%BASE_DIR%\watcher.pid" "%BASE_DIR%\watcher.log" "%BASE_DIR%\watcher.log.1" "%BASE_DIR%\watcher.vbs" "%BASE_DIR%\windows-launch-entries.ps1" "%BASE_DIR%\launch-qianwen-skin.bat" 2>nul',
    'echo [Qwen Skin] Completely uninstalled! Qianwen Desktop is untouched and restored to native.',
    'if /I not "%~1"=="--no-pause" pause',
    'start "" /MIN cmd /c "ping -n 2 127.0.0.1 >nul & del /F /Q "%~f0" >nul 2>&1 & rmdir "%BASE_DIR%" >nul 2>&1"',
    'exit /b 0'
  )
  $UninstText = ($UninstLines -join "`r`n") + "`r`n"
  [System.IO.File]::WriteAllText($UninstBatPath, $UninstText, [System.Text.ASCIIEncoding]::new())
  $UninstallCmd = "cmd /c `"$UninstBatPath`" --no-pause"
}

# Persistent skin: hidden HKCU Run watcher re-applies the skin on every normal Qianwen launch
$Autostart = @{ ok = $false; method = "disabled" }
if ($BatPath -and $NodeBin -and -not $NoAutostart) {
  try {
    $AsOut = & $NodeBin $DaemonDst --autostart=on --port=$CdpPort "--ext-dir=$TargetDir" --json 2>$null
    if ($AsOut) { $Autostart = ($AsOut -join "`n") | ConvertFrom-Json }
  } catch {
    $Autostart = @{ ok = $false; method = "HKCU Run"; error = "$_" }
  }
}

$Copied = $false
if (-not $NoClipboard) {
  try {
    Set-Clipboard -Value $TargetDir
    $Copied = $true
  } catch {}
}

$Warnings = @()
if (-not $NodeBin) {
  $Warnings += "未检测到 Node.js (>= 18)：千问桌面端 CDP 注入需安装 Node.js 18+ 或先启动一次千问工作助理。"
}

if ($Json) {
  @{
    ok = $true
    platform = "windows"
    injectionMode = "cdp-desktop"
    cdpPort = $CdpPort
    nodeAvailable = [bool]$NodeBin
    nodePath = $NodeBin
    extensionPath = $TargetDir
    daemonPath = $DaemonDst
    copiedToClipboard = $Copied
    qianwenExe = $QianwenExe
    launcherPath = $BatPath
    relaunchCommand = $RelaunchCmd
    uninstallerPath = $UninstBatPath
    uninstallCommand = $UninstallCmd
    statusCommand = $StatusCmd
    autostart = $Autostart
    warnings = $Warnings
  } | ConvertTo-Json -Depth 4
} else {
  Write-Host ""
  Write-Host "✦ 千问大小姐换肤插件 · Windows 安装完成" -ForegroundColor Cyan
  Write-Host "✓ 皮肤运行时目录: $TargetDir" -ForegroundColor Green
  Write-Host "✓ CDP 守护脚本  : $DaemonDst" -ForegroundColor Green
  if ($BatPath) { Write-Host "✓ 一键启动脚本  : $BatPath" -ForegroundColor Green }
  if ($Autostart.ok) { Write-Host "✓ 自动换肤已开启" -ForegroundColor Green }
  foreach ($shortcut in $Autostart.shortcuts) { Write-Host "✓ 换肤快捷方式: $shortcut" -ForegroundColor Green }
  foreach ($warning in $Autostart.warnings) { Write-Warning $warning }
  foreach ($w in $Warnings) { Write-Host "⚠ $w" -ForegroundColor Yellow }
  Write-Host ""
  if ($BatPath) {
    Write-Host "【千问桌面端立即生效】双击运行：$BatPath（会自动以零侵入 CDP 换肤模式启动并自检生效）"
  }
  Write-Host "快捷键：Ctrl+Shift+K 打开皮肤设置 | Ctrl+Shift+0 一键回退原版 | Esc 跳过开场"
}

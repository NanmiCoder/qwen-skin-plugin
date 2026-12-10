#!/usr/bin/env node
/**
 * qwen-skin-plugin · Cross-Platform Upgrade-Safe Installer (macOS / Windows / Linux)
 *
 * Zero external dependencies. Runs identically on Darwin, Win32, and Linux:
 *   node scripts/install.mjs [--target <dir>] [--rebuild] [--skip-build] [--no-launcher] [--launch] [--json] [--uninstall]
 *
 * Architecture:
 *   - Qianwen Desktop (Qianwen.app / Qianwen.exe): Zero-invasive Chromium CDP daemon
 *     (`~/.qianwen-skins/cdp-daemon.mjs`), zero modification to Qianwen binaries/signatures.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync as execFileSyncRaw, spawn, spawnSync as spawnSyncRaw } from 'node:child_process';

// Windows: hide the console of every helper we run (powershell / reg / where / clip / node), otherwise each call can
// flash an empty cmd window on screen when the installer runs without a console of its own (e.g. from an agent).
const execFileSync = (file, args, options = {}) => execFileSyncRaw(file, args, { windowsHide: true, ...options });
const spawnSync = (file, args, options = {}) => spawnSyncRaw(file, args, { windowsHide: true, ...options });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCE_EXT_DIR = path.join(ROOT_DIR, 'extension');
const SOURCE_DAEMON = path.join(ROOT_DIR, 'scripts', 'cdp-daemon.mjs');
const BUILD_SCRIPT = path.join(ROOT_DIR, 'scripts', 'build-extension.mjs');

const PLATFORM = process.platform; // 'darwin' | 'win32' | 'linux'
const HOME_DIR = os.homedir();
const DEFAULT_BASE_DIR = path.join(HOME_DIR, '.qianwen-skins');
const DEFAULT_TARGET_DIR = path.join(DEFAULT_BASE_DIR, 'extension');

function parseArgs(argv) {
  const opts = {
    target: DEFAULT_TARGET_DIR,
    rebuild: false,
    skipBuild: false,
    createLauncher: true,
    launchNow: false,
    json: false,
    uninstall: false,
    purgeRepo: false,
    copyClipboard: true,
    autostart: true,
    cdpPort: Number(process.env.QW_SKIN_CDP_PORT || 19222)
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target' && argv[i + 1]) {
      opts.target = path.resolve(argv[++i]);
    } else if (a === '--rebuild') {
      opts.rebuild = true;
    } else if (a === '--skip-build') {
      opts.skipBuild = true;
    } else if (a === '--no-launcher') {
      opts.createLauncher = false;
    } else if (a === '--launch') {
      opts.launchNow = true;
    } else if (a === '--no-autostart') {
      opts.autostart = false;
    } else if (a === '--no-clipboard') {
      opts.copyClipboard = false;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--uninstall') {
      opts.uninstall = true;
    } else if (a === '--purge-repo') {
      opts.purgeRepo = true;
    } else if (a.startsWith('--port=')) {
      opts.cdpPort = Number(a.slice(7)) || opts.cdpPort;
    } else if (a === '-h' || a === '--help') {
      console.log(`Usage: node scripts/install.mjs [options]
  --target <dir>   Install extension directory (default: ${DEFAULT_TARGET_DIR})
  --rebuild        Force rebuilding extension/ from skins/ before installing
  --skip-build     Use pre-built extension/ directly (default when pre-built exists)
  --no-launcher    Skip creating OS-native 1-click CDP skin launcher
  --launch         Immediately start CDP skin daemon & relaunch Qianwen in skinned mode
  --no-autostart   Do not register the background watcher (skin then only appears after running the launcher)
  --port=<num>     CDP port for Qianwen Desktop (default: 19222)
  --no-clipboard   Skip copying extension path to clipboard
  --json           Emit machine-readable JSON summary (ideal for Qianwen / AI Agents)
  --uninstall      Remove installed extension, daemon & launchers`);
      process.exit(0);
    }
  }
  return opts;
}

function copyDirRecursive(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db' || entry.name.startsWith('.tmp-')) continue;
    const sPath = path.join(src, entry.name);
    const dPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(sPath, dPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(sPath, dPath);
    }
  }
}

// Same lookup as cdp-daemon.mjs: uninstall entries / App Paths, read through PowerShell in UTF-8 (reg.exe output is in
// the OEM code page and garbles Chinese user names). Accepts only a file literally named qianwen.exe.
function pickQianwenExeFromRegValue(raw) {
  let v = String(raw || '').trim();
  const quoted = /^"([^"]+)"/.exec(v);
  if (quoted) v = quoted[1];
  v = v.replace(/,\s*-?\d+\s*$/, '').trim();
  const exeAt = /^(.*?\.exe)(\s|$)/i.exec(v);
  if (exeAt) v = exeAt[1];
  if (!/^[A-Za-z]:\\/.test(v)) return '';
  const dir = /\.[A-Za-z0-9]{2,4}$/.test(v) ? path.win32.dirname(v) : v.replace(/[\\/]+$/, '');
  const tries = [];
  if (/^qianwen\.exe$/i.test(path.win32.basename(v))) tries.push(v);
  tries.push(path.win32.join(dir, 'qianwen.exe'), path.win32.join(dir, 'Application', 'qianwen.exe'));
  return tries.find(t => fs.existsSync(t)) || '';
}

function findWindowsQianwenFromRegistry() {
  const ps = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "$roots = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
    'Get-ItemProperty $roots -ErrorAction SilentlyContinue | Where-Object { "$($_.DisplayName)|$($_.DisplayIcon)|$($_.InstallLocation)|$($_.UninstallString)" -match "qianwen|tongyi" } | ForEach-Object { $_.DisplayIcon; $_.InstallLocation; $_.UninstallString }',
    "foreach ($k in 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\qianwen.exe','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\qianwen.exe') { (Get-ItemProperty $k -ErrorAction SilentlyContinue).'(default)' }"
  ].join('; ');
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000
    });
    for (const line of out.split(/\r?\n/)) {
      const hit = pickQianwenExeFromRegValue(line);
      if (hit) return hit;
    }
  } catch (_) {}
  return '';
}

function detectQianwenApp() {
  if (PLATFORM === 'darwin') {
    const appCandidates = [
      '/Applications/Qianwen.app',
      path.join(HOME_DIR, 'Applications', 'Qianwen.app')
    ];
    for (const appPath of appCandidates) {
      const binPath = path.join(appPath, 'Contents', 'MacOS', 'Qianwen');
      const verFile = path.join(appPath, 'Contents', 'Resources', 'VERSION');
      if (fs.existsSync(binPath)) {
        let version = null;
        if (fs.existsSync(verFile)) {
          const raw = fs.readFileSync(verFile, 'utf8');
          const map = {};
          for (const line of raw.split(/\r?\n/)) {
            const m = /^([A-Z]+)=(\d+)$/.exec(line.trim());
            if (m) map[m[1]] = m[2];
          }
          if (map.MAJOR) version = `${map.MAJOR}.${map.MINOR || 0}.${map.BUILD || 0}.${map.PATCH || 0}`;
        }
        return { found: true, platform: 'macos', appPath, binPath, version };
      }
    }
    return { found: false, platform: 'macos', appPath: '/Applications/Qianwen.app', binPath: null, version: null };
  }

  if (PLATFORM === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(HOME_DIR, 'AppData', 'Local');
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const candidates = ['QianwenApp', 'Qianwen'].flatMap(dir => [
      path.join(programFiles, dir, 'qianwen.exe'),
      path.join(programFiles, dir, 'Application', 'qianwen.exe'),
      path.join(localAppData, dir, 'qianwen.exe'),
      path.join(localAppData, dir, 'Application', 'qianwen.exe'),
      path.join(localAppData, 'Programs', dir, 'qianwen.exe'),
      path.join(programFilesX86, dir, 'qianwen.exe'),
      path.join(programFilesX86, dir, 'Application', 'qianwen.exe')
    ]);
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        return { found: true, platform: 'windows', appPath: path.dirname(c), binPath: c, version: null };
      }
    }
    const fromRegistry = findWindowsQianwenFromRegistry();
    if (fromRegistry) {
      return { found: true, platform: 'windows', appPath: path.dirname(fromRegistry), binPath: fromRegistry, version: null, via: 'registry' };
    }
    return { found: false, platform: 'windows', appPath: null, binPath: null, version: null };
  }

  const linuxCandidates = [
    '/opt/Qianwen/qianwen',
    '/opt/qianwen/qianwen',
    '/usr/bin/qianwen',
    '/usr/local/bin/qianwen',
    path.join(HOME_DIR, '.local', 'bin', 'qianwen')
  ];
  for (const c of linuxCandidates) {
    if (fs.existsSync(c)) {
      return { found: true, platform: 'linux', appPath: path.dirname(c), binPath: c, version: null };
    }
  }
  return { found: false, platform: 'linux', appPath: null, binPath: null, version: null };
}

function tryCopyToClipboard(text) {
  try {
    if (PLATFORM === 'darwin') {
      const r = spawnSync('pbcopy', [], { input: text, encoding: 'utf8', timeout: 2000 });
      return r.status === 0;
    }
    if (PLATFORM === 'win32') {
      // Use PowerShell Set-Clipboard via env var to preserve Unicode/Chinese paths safely
      const r = spawnSync(
        'powershell',
        ['-NoProfile', '-Command', 'Set-Clipboard -Value $env:QW_CLIP_TEXT'],
        { env: { ...process.env, QW_CLIP_TEXT: text }, timeout: 3000 }
      );
      if (r.status === 0) return true;
      const bomBuf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
      const r2 = spawnSync('clip', [], { input: bomBuf, timeout: 2000, shell: true });
      return r2.status === 0;
    }
    for (const [cmd, args] of [
      ['wl-copy', []],
      ['xclip', ['-selection', 'clipboard']],
      ['xsel', ['--clipboard', '--input']]
    ]) {
      const r = spawnSync(cmd, args, { input: text, encoding: 'utf8', timeout: 2000 });
      if (r.status === 0) return true;
    }
  } catch {
    // Ignore clipboard unavailability in headless environments
  }
  return false;
}

function stopDaemonPidFile(pidFile) {
  if (!fs.existsSync(pidFile)) return;
  const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  if (!pid || pid === process.pid) return;
  try {
    if (PLATFORM === 'win32') {
      const out = execFileSync(
        'powershell',
        ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2500 }
      );
      if (/cdp-daemon\.mjs/i.test(out)) {
        process.kill(pid, 'SIGTERM');
      }
    } else {
      const out = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 2000
      });
      if (/cdp-daemon\.mjs/i.test(out)) {
        process.kill(pid, 'SIGTERM');
      }
    }
  } catch (_) {}
}

function formatNodeCommand(daemonTargetPath, cdpPort) {
  const inPath = spawnSync(PLATFORM === 'win32' ? 'where' : 'which', ['node'], { stdio: 'ignore' }).status === 0;
  const nodeCmd = inPath ? 'node' : `"${process.execPath}"`;
  return `${nodeCmd} "${daemonTargetPath}" --status --port=${cdpPort}`;
}

function createOsLauncher(targetExtDir, daemonTargetPath, cdpPort) {
  const baseDir = path.dirname(targetExtDir);
  fs.mkdirSync(baseDir, { recursive: true });
  const logFile = path.join(baseDir, 'cdp-daemon.log');
  const statusCommand = formatNodeCommand(daemonTargetPath, cdpPort);

  if (PLATFORM === 'darwin') {
    const launcherPath = path.join(baseDir, 'launch-qianwen-skin.command');
    const script = `#!/usr/bin/env bash
set -euo pipefail
EXT_DIR="${targetExtDir.replace(/"/g, '\\"')}"
DAEMON_JS="${daemonTargetPath.replace(/"/g, '\\"')}"
LOG_FILE="${logFile.replace(/"/g, '\\"')}"
CDP_PORT="\${QW_SKIN_CDP_PORT:-${cdpPort}}"

NODE_BIN="$(command -v node || true)"
for cand in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME/Library/Application Support/Qianwen/qwen-agent/resources/bins/node"; do
  if [[ -z "$NODE_BIN" && -x "$cand" ]]; then
    NODE_BIN="$cand"
  fi
done
if [[ -z "$NODE_BIN" && -d "$HOME/.nvm/versions/node" ]]; then
  NVM_NODE="$(ls -1d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_NODE" && -x "$NVM_NODE" ]]; then NODE_BIN="$NVM_NODE"; fi
fi

if [[ -z "$NODE_BIN" ]]; then
  echo "✗ 未检测到 Node.js，请安装 Node.js (>= 18) 或启动一次千问工作助理。"
  exit 1
fi

echo "✦ 正在以零侵入 CDP 换肤模式启动千问桌面端 (port \${CDP_PORT})..."
"$NODE_BIN" "$DAEMON_JS" --launch --daemonize --port="$CDP_PORT" --ext-dir="$EXT_DIR"

for _ in $(seq 1 20); do
  sleep 1
  if "$NODE_BIN" "$DAEMON_JS" --status --port="$CDP_PORT" >/dev/null 2>&1; then
    "$NODE_BIN" "$DAEMON_JS" --status --port="$CDP_PORT"
    echo "✦ 皮肤已生效。以后从 Dock / 启动台正常打开千问也会自动带上皮肤（卸载或在皮肤设置里关闭即停止）。"
    echo "✦ 快捷键：⌘⇧K 打开皮肤设置 | ⌘⇧0 一键回退原版 | Esc 跳过开场"
    exit 0
  fi
done

echo "⚠ 等待千问页面注入超时，请查看日志：\${LOG_FILE}"
tail -n 25 "$LOG_FILE" || true
exit 1
`;
    fs.writeFileSync(launcherPath, script, { mode: 0o755 });
    const uninstallerPath = path.join(baseDir, 'uninstall-qianwen-skin.command');
    const extFolderName = path.basename(targetExtDir);
    const uninstallScript = `#!/usr/bin/env bash
set -euo pipefail
BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
DAEMON_JS="$BASE_DIR/cdp-daemon.mjs"
CDP_PORT="\${QW_SKIN_CDP_PORT:-${cdpPort}}"

NODE_BIN="$(command -v node || true)"
for cand in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME/Library/Application Support/Qianwen/qwen-agent/resources/bins/node"; do
  if [[ -z "$NODE_BIN" && -x "$cand" ]]; then NODE_BIN="$cand"; fi
done
if [[ -z "$NODE_BIN" && -d "$HOME/.nvm/versions/node" ]]; then
  NVM_NODE="$(ls -1d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_NODE" && -x "$NVM_NODE" ]]; then NODE_BIN="$NVM_NODE"; fi
fi

echo "✦ 正在实时卸除千问皮肤并停止后台守护..."
launchctl bootout "gui/$(id -u)/com.qianwen-skins.watcher" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/com.qianwen-skins.watcher.plist"
if [[ -n "$NODE_BIN" && -f "$DAEMON_JS" ]]; then
  "$NODE_BIN" "$DAEMON_JS" --teardown --purge-data --port="$CDP_PORT" || true
fi

rm -rf "$BASE_DIR/${extFolderName}"
rm -f "$BASE_DIR/cdp-daemon.mjs" "$BASE_DIR/cdp-daemon.pid" "$BASE_DIR/cdp-daemon.log" "$BASE_DIR/daemon-state.json" "$BASE_DIR/install-info.json" "$BASE_DIR/update-check.json" "$BASE_DIR/state.json" "$BASE_DIR/watcher.pid" "$BASE_DIR/watcher.log" "$BASE_DIR/watcher.log.1" \\
      "$BASE_DIR/launch-qianwen-skin.command" "$BASE_DIR/launch-qianwen-skin.bat" "$BASE_DIR/launch-qianwen-skin.sh" \\
      "$BASE_DIR/启动千问-大小姐皮肤.command" "$BASE_DIR/启动千问-大小姐皮肤.bat"
if [[ -f "$BASE_DIR/repo/SKILL.md" ]]; then
  rm -rf "$BASE_DIR/repo"
fi
echo "✓ 已彻底卸载千问大小姐皮肤插件（千问本体零改动，已恢复原版千问）。"
rm -f "$BASE_DIR/uninstall-qianwen-skin.command"
rmdir "$BASE_DIR" 2>/dev/null || true
`;
    fs.writeFileSync(uninstallerPath, uninstallScript, { mode: 0o755 });
    return {
      launcherPath,
      relaunchCommand: `bash "${launcherPath}"`,
      uninstallerPath,
      uninstallCommand: `bash "${uninstallerPath}"`,
      statusCommand
    };
  }

  if (PLATFORM === 'win32') {
    const launcherPath = path.join(baseDir, 'launch-qianwen-skin.bat');
    const extFolderName = path.basename(targetExtDir);
    // Pure ASCII + CRLF + NO BOM + %~dp0 relative resolution so ANY Chinese/Unicode/space Windows username works!
    const bat = [
      '@echo off',
      'setlocal',
      'set "BASE_DIR=%~dp0"',
      'if "%BASE_DIR:~-1%"=="\\" set "BASE_DIR=%BASE_DIR:~0,-1%"',
      `set "EXT_DIR=%BASE_DIR%\\${extFolderName}"`,
      'set "DAEMON_JS=%BASE_DIR%\\cdp-daemon.mjs"',
      'set "LOG_FILE=%BASE_DIR%\\cdp-daemon.log"',
      `if "%QW_SKIN_CDP_PORT%"=="" set "QW_SKIN_CDP_PORT=${cdpPort}"`,
      'set "NODE_BIN="',
      'for /f "delims=" %%i in (\'where node 2^>nul\') do if not defined NODE_BIN set "NODE_BIN=%%i"',
      'if not defined NODE_BIN if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE_BIN=%ProgramFiles%\\nodejs\\node.exe"',
      'if not defined NODE_BIN if exist "%LOCALAPPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe" set "NODE_BIN=%LOCALAPPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe"',
      'if not defined NODE_BIN if exist "%APPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe" set "NODE_BIN=%APPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe"',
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
    ].join('\r\n') + '\r\n';
    fs.writeFileSync(launcherPath, bat, 'ascii');
    const uninstallerPath = path.join(baseDir, 'uninstall-qianwen-skin.bat');
    const uninstallBat = [
      '@echo off',
      'setlocal',
      'set "BASE_DIR=%~dp0"',
      'if "%BASE_DIR:~-1%"=="\\" set "BASE_DIR=%BASE_DIR:~0,-1%"',
      'set "DAEMON_JS=%BASE_DIR%\\cdp-daemon.mjs"',
      `if "%QW_SKIN_CDP_PORT%"=="" set "QW_SKIN_CDP_PORT=${cdpPort}"`,
      'set "NODE_BIN="',
      'for /f "delims=" %%i in (\'where node 2^>nul\') do if not defined NODE_BIN set "NODE_BIN=%%i"',
      'if not defined NODE_BIN if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE_BIN=%ProgramFiles%\\nodejs\\node.exe"',
      'if not defined NODE_BIN if exist "%LOCALAPPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe" set "NODE_BIN=%LOCALAPPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe"',
      'if not defined NODE_BIN if exist "%APPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe" set "NODE_BIN=%APPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe"',
      'echo [Qwen Skin] Unloading skin from live Qianwen and stopping background daemon...',
      'reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v QianwenSkinWatcher /f >nul 2>&1',
      'if defined NODE_BIN if exist "%DAEMON_JS%" "%NODE_BIN%" "%DAEMON_JS%" --teardown --purge-data --port=%QW_SKIN_CDP_PORT%',
      'if exist "%BASE_DIR%\\windows-launch-entries.ps1" powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%BASE_DIR%\\windows-launch-entries.ps1" -Mode Remove >nul',
      `if exist "%BASE_DIR%\\${extFolderName}" rmdir /S /Q "%BASE_DIR%\\${extFolderName}"`,
      'if exist "%BASE_DIR%\\repo\\SKILL.md" rmdir /S /Q "%BASE_DIR%\\repo"',
      'del /F /Q "%BASE_DIR%\\cdp-daemon.mjs" "%BASE_DIR%\\cdp-daemon.pid" "%BASE_DIR%\\cdp-daemon.log" "%BASE_DIR%\\daemon-state.json" "%BASE_DIR%\\install-info.json" "%BASE_DIR%\\update-check.json" "%BASE_DIR%\\state.json" "%BASE_DIR%\\watcher.pid" "%BASE_DIR%\\watcher.log" "%BASE_DIR%\\watcher.log.1" "%BASE_DIR%\\watcher.vbs" "%BASE_DIR%\\windows-launch-entries.ps1" "%BASE_DIR%\\launch-qianwen-skin.bat" 2>nul',
      'echo [Qwen Skin] Completely uninstalled! Qianwen Desktop is untouched and restored to native.',
      'if /I not "%~1"=="--no-pause" pause',
      'start "" /MIN cmd /c "ping -n 2 127.0.0.1 >nul & del /F /Q "%~f0" >nul 2>&1 & rmdir "%BASE_DIR%" >nul 2>&1"',
      'exit /b 0'
    ].join('\r\n') + '\r\n';
    fs.writeFileSync(uninstallerPath, uninstallBat, 'ascii');
    return {
      launcherPath,
      relaunchCommand: `cmd /c "${launcherPath}" --no-pause`,
      uninstallerPath,
      uninstallCommand: `cmd /c "${uninstallerPath}" --no-pause`,
      statusCommand
    };
  }

  const launcherPath = path.join(baseDir, 'launch-qianwen-skin.sh');
  const sh = `#!/usr/bin/env bash
set -euo pipefail
EXT_DIR="${targetExtDir.replace(/"/g, '\\"')}"
DAEMON_JS="${daemonTargetPath.replace(/"/g, '\\"')}"
LOG_FILE="${logFile.replace(/"/g, '\\"')}"
CDP_PORT="\${QW_SKIN_CDP_PORT:-${cdpPort}}"

NODE_BIN="$(command -v node || true)"
for cand in /usr/local/bin/node /usr/bin/node "$HOME/.volta/bin/node"; do
  if [[ -z "$NODE_BIN" && -x "$cand" ]]; then NODE_BIN="$cand"; fi
done
if [[ -z "$NODE_BIN" && -d "$HOME/.nvm/versions/node" ]]; then
  NVM_NODE="$(ls -1d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_NODE" && -x "$NVM_NODE" ]]; then NODE_BIN="$NVM_NODE"; fi
fi
if [[ -z "$NODE_BIN" ]]; then
  echo "✗ 未检测到 Node.js (>= 18)，请先安装 Node.js 18+ 后重试。" >&2
  exit 1
fi

echo "✦ 正在以零侵入 CDP 换肤模式启动千问桌面端 (port \${CDP_PORT})..."
"$NODE_BIN" "$DAEMON_JS" --launch --daemonize --port="$CDP_PORT" --ext-dir="$EXT_DIR"
for _ in $(seq 1 20); do
  sleep 1
  if "$NODE_BIN" "$DAEMON_JS" --status --port="$CDP_PORT" >/dev/null 2>&1; then
    "$NODE_BIN" "$DAEMON_JS" --status --port="$CDP_PORT"
    exit 0
  fi
done
tail -n 25 "$LOG_FILE" || true
exit 1
`;
  fs.writeFileSync(launcherPath, sh, { mode: 0o755 });
  const uninstallerPath = path.join(baseDir, 'uninstall-qianwen-skin.sh');
  const extFolderName = path.basename(targetExtDir);
  const uninstallSh = `#!/usr/bin/env bash
set -euo pipefail
BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
DAEMON_JS="$BASE_DIR/cdp-daemon.mjs"
CDP_PORT="\${QW_SKIN_CDP_PORT:-${cdpPort}}"
NODE_BIN="$(command -v node || true)"
for cand in /usr/local/bin/node /usr/bin/node "$HOME/.volta/bin/node"; do
  if [[ -z "$NODE_BIN" && -x "$cand" ]]; then NODE_BIN="$cand"; fi
done
if [[ -z "$NODE_BIN" && -d "$HOME/.nvm/versions/node" ]]; then
  NVM_NODE="$(ls -1d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_NODE" && -x "$NVM_NODE" ]]; then NODE_BIN="$NVM_NODE"; fi
fi
rm -f "\${XDG_CONFIG_HOME:-$HOME/.config}/autostart/qianwen-skin-watcher.desktop"
if [[ -n "$NODE_BIN" && -f "$DAEMON_JS" ]]; then
  "$NODE_BIN" "$DAEMON_JS" --teardown --purge-data --port="$CDP_PORT" || true
fi
rm -rf "$BASE_DIR/${extFolderName}"
rm -f "$BASE_DIR/cdp-daemon.mjs" "$BASE_DIR/cdp-daemon.pid" "$BASE_DIR/cdp-daemon.log" "$BASE_DIR/daemon-state.json" "$BASE_DIR/install-info.json" "$BASE_DIR/update-check.json" "$BASE_DIR/state.json" "$BASE_DIR/watcher.pid" "$BASE_DIR/watcher.log" "$BASE_DIR/watcher.log.1" "$BASE_DIR/launch-qianwen-skin.sh"
if [[ -f "$BASE_DIR/repo/SKILL.md" ]]; then rm -rf "$BASE_DIR/repo"; fi
echo "✓ 已彻底卸载千问大小姐皮肤插件。"
rm -f "$BASE_DIR/uninstall-qianwen-skin.sh"
rmdir "$BASE_DIR" 2>/dev/null || true
`;
  fs.writeFileSync(uninstallerPath, uninstallSh, { mode: 0o755 });
  return {
    launcherPath,
    relaunchCommand: `bash "${launcherPath}"`,
    uninstallerPath,
    uninstallCommand: `bash "${uninstallerPath}"`,
    statusCommand
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const baseDir = path.dirname(opts.target);

  if (opts.uninstall) {
    // 1) Live teardown running Qianwen pages & stop background daemon cleanly
    const daemonCandidates = [path.join(baseDir, 'cdp-daemon.mjs'), SOURCE_DAEMON];
    const daemonForTeardown = daemonCandidates.find(p => fs.existsSync(p));
    if (daemonForTeardown) {
      try {
        spawnSync(
          process.execPath,
          [daemonForTeardown, '--teardown', '--purge-data', `--port=${opts.cdpPort}`, '--json'],
          { stdio: 'ignore', timeout: 45000 }
        );
      } catch (_) {}
    }
    stopDaemonPidFile(path.join(baseDir, 'watcher.pid'));
    stopDaemonPidFile(path.join(baseDir, 'cdp-daemon.pid'));
    if (baseDir !== DEFAULT_BASE_DIR) {
      stopDaemonPidFile(path.join(DEFAULT_BASE_DIR, 'cdp-daemon.pid'));
    }
    fs.rmSync(opts.target, { recursive: true, force: true });
    for (const f of [
      'cdp-daemon.mjs',
      'cdp-daemon.pid',
      'cdp-daemon.log',
      'daemon-state.json', 'install-info.json', 'update-check.json',
      'state.json',
      'watcher.pid',
      'watcher.log',
      'watcher.log.1',
      'watcher.vbs', 'windows-launch-entries.ps1',
      'launch-qianwen-skin.command',
      'launch-qianwen-skin.bat',
      'launch-qianwen-skin.sh',
      'uninstall-qianwen-skin.command',
      'uninstall-qianwen-skin.bat',
      'uninstall-qianwen-skin.sh',
      '启动千问-大小姐皮肤.command',
      '启动千问-大小姐皮肤.bat'
    ]) {
      fs.rmSync(path.join(baseDir, f), { force: true });
    }
    if (opts.purgeRepo) {
      const repoDir = path.join(baseDir, 'repo');
      if (fs.existsSync(path.join(repoDir, 'SKILL.md'))) {
        fs.rmSync(repoDir, { recursive: true, force: true });
      }
    }
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, action: 'uninstall', removed: opts.target, purgedRepo: !!opts.purgeRepo }, null, 2));
    } else {
      console.log(`✓ 已实时卸除页面皮肤并彻底卸载插件: ${baseDir}`);
    }
    return;
  }

  const hasPrebuilt =
    fs.existsSync(path.join(SOURCE_EXT_DIR, 'manifest.json')) &&
    fs.existsSync(path.join(SOURCE_EXT_DIR, 'skins', 'index.json'));

  let buildStatus = 'pre-built';
  // Only rebuild when explicitly requested (--rebuild) or pre-built extension/ is missing,
  // so git pull updates on ~/.qianwen-skins/repo never hit dirty icon/manifest conflicts.
  if (
    !opts.skipBuild &&
    (opts.rebuild || !hasPrebuilt) &&
    fs.existsSync(BUILD_SCRIPT) &&
    fs.existsSync(path.join(ROOT_DIR, 'skins'))
  ) {
    try {
      execFileSync(process.execPath, [BUILD_SCRIPT], {
        cwd: ROOT_DIR,
        stdio: opts.json ? 'pipe' : 'inherit'
      });
      buildStatus = 'rebuilt';
    } catch (err) {
      if (!fs.existsSync(path.join(SOURCE_EXT_DIR, 'manifest.json'))) {
        throw err;
      }
      buildStatus = 'fallback-prebuilt';
    }
  }

  if (!fs.existsSync(path.join(SOURCE_EXT_DIR, 'manifest.json'))) {
    throw new Error(`未找到可安装的扩展清单: ${path.join(SOURCE_EXT_DIR, 'manifest.json')}`);
  }
  if (!fs.existsSync(SOURCE_DAEMON)) {
    throw new Error(`未找到桌面端 CDP 注入守护脚本: ${SOURCE_DAEMON}`);
  }

  copyDirRecursive(SOURCE_EXT_DIR, opts.target);
  fs.mkdirSync(baseDir, { recursive: true });
  const daemonTarget = path.join(baseDir, 'cdp-daemon.mjs');
  fs.copyFileSync(SOURCE_DAEMON, daemonTarget);
  if (PLATFORM === 'win32') fs.copyFileSync(path.join(__dirname, 'windows-launch-entries.ps1'), path.join(baseDir, 'windows-launch-entries.ps1'));
  try { fs.chmodSync(daemonTarget, 0o755); } catch (_) {}

  // Version stamp for the settings panel's online update (检查更新 compares it with GitHub main)
  let installCommit = process.env.QW_SKIN_INSTALL_COMMIT || '';
  if (!installCommit && fs.existsSync(path.join(ROOT_DIR, '.git'))) {
    try {
      installCommit = execFileSync('git', ['-C', ROOT_DIR, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).trim();
    } catch (_) {}
  }
  let installVersion = '';
  try { installVersion = JSON.parse(fs.readFileSync(path.join(SOURCE_EXT_DIR, 'manifest.json'), 'utf8')).version || ''; } catch (_) {}
  try {
    fs.writeFileSync(path.join(baseDir, 'install-info.json'), JSON.stringify({
      version: installVersion,
      commit: installCommit,
      source: process.env.QW_SKIN_INSTALL_SOURCE || (fs.existsSync(path.join(ROOT_DIR, '.git')) ? 'git' : 'zip'),
      repoDir: ROOT_DIR,
      installedAt: new Date().toISOString()
    }, null, 2));
  } catch (_) {}

  let skins = [];
  const indexFile = path.join(opts.target, 'skins', 'index.json');
  if (fs.existsSync(indexFile)) {
    try {
      const idx = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      skins = (idx.skins || []).map(s => ({ id: s.id, name: s.name, baseGround: s.baseGround }));
    } catch {
      skins = [];
    }
  }

  const qianwen = detectQianwenApp();
  const launcher = opts.createLauncher ? createOsLauncher(opts.target, daemonTarget, opts.cdpPort) : null;
  const copiedToClipboard = opts.copyClipboard ? tryCopyToClipboard(opts.target) : false;

  // Persistent skin: register the background watcher (LaunchAgent / HKCU Run / XDG autostart) so every normal
  // Qianwen launch (Dock, Start menu, login item) comes up skinned until uninstall or the user switches it off.
  let autostart = { ok: false, method: 'disabled' };
  if (launcher && opts.autostart) {
    const r = spawnSync(
      process.execPath,
      [daemonTarget, '--autostart=on', `--port=${opts.cdpPort}`, `--ext-dir=${opts.target}`, '--json'],
      { encoding: 'utf8', timeout: 45000 }
    );
    try {
      autostart = JSON.parse(String(r.stdout || '').trim());
    } catch (_) {
      autostart = { ok: false, method: PLATFORM, error: String(r.stderr || r.error || 'unknown').slice(0, 300) };
    }
  }

  if (opts.launchNow && launcher) {
    spawnSync(
      process.execPath,
      [daemonTarget, '--launch', '--daemonize', `--port=${opts.cdpPort}`, `--ext-dir=${opts.target}`],
      { stdio: 'ignore' }
    );
  }

  const summary = {
    ok: true,
    platform: PLATFORM,
    buildStatus,
    injectionMode: 'cdp-desktop',
    cdpPort: opts.cdpPort,
    nodePath: process.execPath,
    nodeAvailable: true,
    extensionPath: opts.target,
    daemonPath: daemonTarget,
    copiedToClipboard,
    skins,
    qianwen,
    launcherPath: launcher ? launcher.launcherPath : null,
    relaunchCommand: launcher ? launcher.relaunchCommand : null,
    uninstallerPath: launcher ? launcher.uninstallerPath : null,
    uninstallCommand: launcher ? launcher.uninstallCommand : null,
    statusCommand: launcher ? launcher.statusCommand : null,
    autostart,
    activation: {
      qianwenDesktopRecommended: launcher
        ? [
            autostart.ok
              ? '已开启自动换肤（Windows 使用 autostart.shortcuts 中的快捷方式）'
              : `自动换肤未开启（${autostart.error || autostart.method}），每次需运行一键启动器`,
            `首次立即生效：双击或运行一键启动器 ${launcher.launcherPath}`,
            '启动器会自动以零侵入 CDP 换肤模式重启千问桌面端（不改动 Qianwen.app / Qianwen.exe 任何文件）并实时自检确认注入成功',
            `自检命令：${launcher.statusCommand}`
          ]
        : []
    },
    shortcuts: {
      openSettings: PLATFORM === 'darwin' ? 'Cmd+Shift+K' : 'Ctrl+Shift+K',
      emergencyRevert: PLATFORM === 'darwin' ? 'Cmd+Shift+0' : 'Ctrl+Shift+0',
      skipIntro: 'Esc'
    }
  };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const osLabel = PLATFORM === 'darwin' ? 'macOS' : PLATFORM === 'win32' ? 'Windows' : 'Linux';
  console.log('');
  console.log(`✦ 千问大小姐换肤插件 · 跨平台安装完成 (${osLabel})`);
  console.log('──────────────────────────────────────────────────────────────');
  console.log(`✓ 皮肤运行时目录: ${opts.target}${copiedToClipboard ? '  (已自动复制到剪贴板)' : ''}`);
  console.log(`✓ CDP 守护脚本  : ${daemonTarget}`);
  console.log(`✓ 已装载皮肤数量: ${skins.length} 套 (${skins.map(s => s.name).join('、') || '默认'})`);
  if (qianwen.found) {
    console.log(`✓ 检测到千问桌面端: ${qianwen.binPath}${qianwen.version ? ` (v${qianwen.version})` : ''}`);
  } else {
    console.log('ℹ 未在默认路径检测到千问桌面端，请确认已安装千问桌面端 App');
  }
  if (launcher) {
    console.log(`✓ 一键启动器    : ${launcher.launcherPath}`);
    console.log(`✓ 一键卸载器    : ${launcher.uninstallerPath}`);
    console.log(autostart.ok
      ? `✓ 自动换肤      : 已开启（${autostart.method}），以后从配置的入口打开千问即可加载皮肤`
      : `ℹ 自动换肤      : 未开启（${autostart.error || autostart.method}）`);
  }
  console.log('');
  for (const link of autostart.shortcuts || []) console.log(`✓ 换肤快捷方式  : ${link}`);
  for (const warning of autostart.warnings || []) console.log(`! ${warning}`);
  console.log('【千问桌面端立即生效（零修改 App · 自动自检）】');
  if (launcher) {
    console.log(`  运行或双击：${launcher.launcherPath}`);
    console.log(`  命令方式  ：${launcher.relaunchCommand}`);
    console.log(`  核验注入  ：${launcher.statusCommand}`);
  }
  console.log('');
  console.log(`常用快捷键：${summary.shortcuts.openSettings} 打开皮肤设置 | ${summary.shortcuts.emergencyRevert} 紧急回退原版 | Esc 跳过开场`);
}

try {
  main();
} catch (err) {
  console.error(`[install.mjs] 安装失败: ${err && err.message ? err.message : err}`);
  process.exit(1);
}

#!/usr/bin/env python3
"""
qwen-skin-plugin · Cross-Platform Zero-Dependency Python Installer (macOS / Windows / Linux)
Deploys extension/ + cdp-daemon.mjs and generates OS-native CDP skin launchers.
"""

import argparse
import glob
import json
import os
import platform
import shutil
import signal
import stat
import subprocess
import sys
from pathlib import Path

# Windows: run every helper (powershell / clip / node) without a console window (CREATE_NO_WINDOW), otherwise each call
# can flash an empty cmd window when the installer itself runs without a console (e.g. launched by an agent).
_NO_WINDOW = {"creationflags": 0x08000000} if os.name == "nt" else {}


def _sp_run(*args, **kwargs):
    return subprocess.run(*args, **{**_NO_WINDOW, **kwargs})


def _sp_check_output(*args, **kwargs):
    return subprocess.check_output(*args, **{**_NO_WINDOW, **kwargs})

ROOT_DIR = Path(__file__).resolve().parent.parent
SOURCE_EXT_DIR = ROOT_DIR / "extension"
SOURCE_DAEMON = ROOT_DIR / "scripts" / "cdp-daemon.mjs"
SYSTEM = platform.system().lower()  # 'darwin' | 'windows' | 'linux'
HOME = Path.home()
DEFAULT_BASE = HOME / ".qianwen-skins"
DEFAULT_TARGET = DEFAULT_BASE / "extension"


def copy_clean(src: Path, dst: Path) -> None:
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst, ignore=shutil.ignore_patterns(".DS_Store", "Thumbs.db", ".tmp-*"))


def find_node_bin() -> str:
    found = shutil.which("node")
    if found:
        return found
    if SYSTEM == "darwin":
        cands = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            str(HOME / ".volta/bin/node"),
            str(HOME / "Library/Application Support/Qianwen/qwen-agent/resources/bins/node"),
        ]
        nvm_bins = sorted(glob.glob(str(HOME / ".nvm/versions/node/*/bin/node")))
        if nvm_bins:
            cands.append(nvm_bins[-1])
    elif SYSTEM == "windows":
        local_app = os.environ.get("LOCALAPPDATA", str(HOME / "AppData/Local"))
        app_data = os.environ.get("APPDATA", str(HOME / "AppData/Roaming"))
        pf = os.environ.get("ProgramFiles", r"C:\Program Files")
        cands = [
            os.path.join(pf, "nodejs", "node.exe"),
            os.path.join(local_app, "Qianwen", "qwen-agent", "resources", "bins", "node.exe"),
            os.path.join(app_data, "Qianwen", "qwen-agent", "resources", "bins", "node.exe"),
        ]
    else:
        cands = ["/usr/local/bin/node", "/usr/bin/node", str(HOME / ".volta/bin/node")]
        nvm_bins = sorted(glob.glob(str(HOME / ".nvm/versions/node/*/bin/node")))
        if nvm_bins:
            cands.append(nvm_bins[-1])
    for c in cands:
        if os.path.isfile(c):
            return c
    return ""


def _pick_qianwen_exe(raw):
    """Registry value -> qianwen.exe (quoted exe with icon index, uninstaller path, or install dir)."""
    import ntpath
    import re
    v = str(raw or "").strip()
    m = re.match(r'^"([^"]+)"', v)
    if m:
        v = m.group(1)
    v = re.sub(r",\s*-?\d+\s*$", "", v).strip()
    m = re.match(r"^(.*?\.exe)(\s|$)", v, re.I)
    if m:
        v = m.group(1)
    if not re.match(r"^[A-Za-z]:\\", v):
        return ""
    d = ntpath.dirname(v) if re.search(r"\.[A-Za-z0-9]{2,4}$", v) else v.rstrip("\\/")
    tries = [v] if ntpath.basename(v).lower() == "qianwen.exe" else []
    tries += [ntpath.join(d, "qianwen.exe"), ntpath.join(d, "Application", "qianwen.exe")]
    for t in tries:
        if os.path.exists(t):
            return t
    return ""


def find_windows_qianwen_from_registry():
    """Uninstall entries / App Paths via winreg (Unicode-safe, no console window)."""
    try:
        import winreg
    except ImportError:
        return ""
    values = []
    roots = [
        (winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
    ]
    for hive, key in roots:
        try:
            with winreg.OpenKey(hive, key) as k:
                for i in range(winreg.QueryInfoKey(k)[0]):
                    try:
                        with winreg.OpenKey(k, winreg.EnumKey(k, i)) as sub:
                            vals = {}
                            for name in ("DisplayName", "DisplayIcon", "InstallLocation", "UninstallString"):
                                try:
                                    vals[name] = str(winreg.QueryValueEx(sub, name)[0])
                                except OSError:
                                    vals[name] = ""
                            if any(t in "|".join(vals.values()).lower() for t in ("qianwen", "tongyi")):
                                values += [vals["DisplayIcon"], vals["InstallLocation"], vals["UninstallString"]]
                    except OSError:
                        continue
        except OSError:
            continue
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(hive, r"Software\Microsoft\Windows\CurrentVersion\App Paths\qianwen.exe") as k:
                values.append(str(winreg.QueryValueEx(k, "")[0]))
        except OSError:
            pass
    for v in values:
        hit = _pick_qianwen_exe(v)
        if hit:
            return hit
    return ""



def detect_qianwen() -> dict:
    if SYSTEM == "darwin":
        for app_path in (Path("/Applications/Qianwen.app"), HOME / "Applications/Qianwen.app"):
            bin_path = app_path / "Contents/MacOS/Qianwen"
            if bin_path.exists():
                return {"found": True, "platform": "macos", "binPath": str(bin_path)}
        return {"found": False, "platform": "macos", "binPath": None}
    if SYSTEM == "windows":
        local_app = Path(os.environ.get("LOCALAPPDATA", str(HOME / "AppData/Local")))
        pf = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
        pf86 = Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))
        cands = []
        for d in ("QianwenApp", "Qianwen"):
            cands += [
                pf / d / "qianwen.exe",
                pf / d / "Application/qianwen.exe",
                local_app / d / "qianwen.exe",
                local_app / d / "Application/qianwen.exe",
                local_app / "Programs" / d / "qianwen.exe",
                pf86 / d / "qianwen.exe",
                pf86 / d / "Application/qianwen.exe",
            ]
        for c in cands:
            if c.exists():
                return {"found": True, "platform": "windows", "binPath": str(c)}
        hit = find_windows_qianwen_from_registry()
        if hit:
            return {"found": True, "platform": "windows", "binPath": hit, "via": "registry"}
        return {"found": False, "platform": "windows", "binPath": None}

    for c in [
        Path("/opt/Qianwen/qianwen"),
        Path("/opt/qianwen/qianwen"),
        Path("/usr/bin/qianwen"),
        Path("/usr/local/bin/qianwen"),
        HOME / ".local/bin/qianwen",
    ]:
        if c.exists():
            return {"found": True, "platform": "linux", "binPath": str(c)}
    return {"found": False, "platform": "linux", "binPath": None}


def copy_clipboard(text: str) -> bool:
    try:
        if SYSTEM == "darwin":
            return _sp_run(["pbcopy"], input=text.encode(), timeout=2).returncode == 0
        if SYSTEM == "windows":
            env = {**os.environ, "QW_CLIP_TEXT": text}
            r = _sp_run(
                ["powershell", "-NoProfile", "-Command", "Set-Clipboard -Value $env:QW_CLIP_TEXT"],
                env=env,
                timeout=3,
            )
            if r.returncode == 0:
                return True
            bom_bytes = b"\xff\xfe" + text.encode("utf-16le")
            return _sp_run(["clip"], input=bom_bytes, timeout=2, shell=True).returncode == 0
        for cmd in (["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]):
            if shutil.which(cmd[0]):
                return _sp_run(cmd, input=text.encode(), timeout=2).returncode == 0
    except Exception:
        pass
    return False


def stop_daemon_pid(pid_file: Path) -> None:
    if not pid_file.exists():
        return
    try:
        pid = int(pid_file.read_text(encoding="utf-8").strip())
        if pid <= 0 or pid == os.getpid():
            return
        if SYSTEM == "windows":
            out = _sp_check_output(
                [
                    "powershell",
                    "-NoProfile",
                    "-Command",
                    f'(Get-CimInstance Win32_Process -Filter "ProcessId={pid}").CommandLine',
                ],
                text=True,
                timeout=3,
                stderr=subprocess.DEVNULL,
            )
            if "cdp-daemon.mjs" in out.lower():
                os.kill(pid, signal.SIGTERM)
        else:
            out = _sp_check_output(
                ["ps", "-p", str(pid), "-o", "command="],
                text=True,
                timeout=2,
                stderr=subprocess.DEVNULL,
            )
            if "cdp-daemon.mjs" in out:
                os.kill(pid, signal.SIGTERM)
    except Exception:
        pass


def write_launcher(target: Path, daemon_path: Path, cdp_port: int, node_bin: str) -> tuple[str, str, str, str, str]:
    base = target.parent
    base.mkdir(parents=True, exist_ok=True)
    log_file = base / "cdp-daemon.log"
    ext_name = target.name
    node_cmd = "node" if shutil.which("node") else (f'"{node_bin}"' if node_bin else "node")
    status_cmd = f'{node_cmd} "{daemon_path}" --status --port={cdp_port}'

    if SYSTEM == "darwin":
        lp = base / "launch-qianwen-skin.command"
        lp.write_text(
            f'''#!/usr/bin/env bash
set -euo pipefail
EXT_DIR="{target}"
DAEMON_JS="{daemon_path}"
LOG_FILE="{log_file}"
CDP_PORT="${{QW_SKIN_CDP_PORT:-{cdp_port}}}"
NODE_BIN="$(command -v node || true)"
for cand in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME/Library/Application Support/Qianwen/qwen-agent/resources/bins/node"; do
  if [[ -z "$NODE_BIN" && -x "$cand" ]]; then NODE_BIN="$cand"; fi
done
if [[ -z "$NODE_BIN" && -d "$HOME/.nvm/versions/node" ]]; then
  NVM_NODE="$(ls -1d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_NODE" && -x "$NVM_NODE" ]]; then NODE_BIN="$NVM_NODE"; fi
fi
if [[ -z "$NODE_BIN" ]]; then echo "✗ 未检测到 Node.js (>= 18)"; exit 1; fi
echo "✦ 正在以零侵入 CDP 换肤模式启动千问桌面端 (port ${{CDP_PORT}})..."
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
''',
            encoding="utf-8",
        )
        lp.chmod(lp.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        up = base / "uninstall-qianwen-skin.command"
        up.write_text(
            f'''#!/usr/bin/env bash
set -euo pipefail
BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
DAEMON_JS="$BASE_DIR/cdp-daemon.mjs"
CDP_PORT="${{QW_SKIN_CDP_PORT:-{cdp_port}}}"
NODE_BIN="$(command -v node || true)"
for cand in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME/Library/Application Support/Qianwen/qwen-agent/resources/bins/node"; do
  if [[ -z "$NODE_BIN" && -x "$cand" ]]; then NODE_BIN="$cand"; fi
done
if [[ -z "$NODE_BIN" && -d "$HOME/.nvm/versions/node" ]]; then
  NVM_NODE="$(ls -1d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_NODE" && -x "$NVM_NODE" ]]; then NODE_BIN="$NVM_NODE"; fi
fi
launchctl bootout "gui/$(id -u)/com.qianwen-skins.watcher" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/com.qianwen-skins.watcher.plist" "${{XDG_CONFIG_HOME:-$HOME/.config}}/autostart/qianwen-skin-watcher.desktop"
if [[ -n "$NODE_BIN" && -f "$DAEMON_JS" ]]; then
  "$NODE_BIN" "$DAEMON_JS" --teardown --purge-data --port="$CDP_PORT" || true
fi
rm -rf "$BASE_DIR/{ext_name}"
rm -f "$BASE_DIR/cdp-daemon.mjs" "$BASE_DIR/cdp-daemon.pid" "$BASE_DIR/cdp-daemon.log" "$BASE_DIR/daemon-state.json" "$BASE_DIR/install-info.json" "$BASE_DIR/update-check.json" "$BASE_DIR/state.json" "$BASE_DIR/watcher.pid" "$BASE_DIR/watcher.log" "$BASE_DIR/watcher.log.1" \\
      "$BASE_DIR/launch-qianwen-skin.command" "$BASE_DIR/launch-qianwen-skin.bat" "$BASE_DIR/launch-qianwen-skin.sh"
if [[ -f "$BASE_DIR/repo/SKILL.md" ]]; then rm -rf "$BASE_DIR/repo"; fi
echo "✓ 已彻底卸载千问大小姐皮肤插件（千问本体零改动，已恢复原版千问）。"
rm -f "$BASE_DIR/uninstall-qianwen-skin.command"
rmdir "$BASE_DIR" 2>/dev/null || true
''',
            encoding="utf-8",
        )
        up.chmod(up.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        return str(lp), f'bash "{lp}"', str(up), f'bash "{up}"', status_cmd

    if SYSTEM == "windows":
        lp = base / "launch-qianwen-skin.bat"
        lines = [
            "@echo off",
            "setlocal",
            'set "BASE_DIR=%~dp0"',
            'if "%BASE_DIR:~-1%"=="\\" set "BASE_DIR=%BASE_DIR:~0,-1%"',
            f'set "EXT_DIR=%BASE_DIR%\\{ext_name}"',
            'set "DAEMON_JS=%BASE_DIR%\\cdp-daemon.mjs"',
            'set "LOG_FILE=%BASE_DIR%\\cdp-daemon.log"',
            f'if "%QW_SKIN_CDP_PORT%"=="" set "QW_SKIN_CDP_PORT={cdp_port}"',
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
            "exit /b 1",
        ]
        lp.write_bytes(("\r\n".join(lines) + "\r\n").encode("ascii", errors="replace"))
        up = base / "uninstall-qianwen-skin.bat"
        ulines = [
            "@echo off",
            "setlocal",
            'set "BASE_DIR=%~dp0"',
            'if "%BASE_DIR:~-1%"=="\\" set "BASE_DIR=%BASE_DIR:~0,-1%"',
            'set "DAEMON_JS=%BASE_DIR%\\cdp-daemon.mjs"',
            f'if "%QW_SKIN_CDP_PORT%"=="" set "QW_SKIN_CDP_PORT={cdp_port}"',
            'set "NODE_BIN="',
            'for /f "delims=" %%i in (\'where node 2^>nul\') do if not defined NODE_BIN set "NODE_BIN=%%i"',
            'if not defined NODE_BIN if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE_BIN=%ProgramFiles%\\nodejs\\node.exe"',
            'if not defined NODE_BIN if exist "%LOCALAPPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe" set "NODE_BIN=%LOCALAPPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe"',
            'if not defined NODE_BIN if exist "%APPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe" set "NODE_BIN=%APPDATA%\\Qianwen\\qwen-agent\\resources\\bins\\node.exe"',
            'echo [Qwen Skin] Unloading skin from live Qianwen and stopping background daemon...',
            'reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v QianwenSkinWatcher /f >nul 2>&1',
            'if defined NODE_BIN if exist "%DAEMON_JS%" "%NODE_BIN%" "%DAEMON_JS%" --teardown --purge-data --port=%QW_SKIN_CDP_PORT%',
            'if exist "%BASE_DIR%\\windows-launch-entries.ps1" powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%BASE_DIR%\\windows-launch-entries.ps1" -Mode Remove >nul',
            f'if exist "%BASE_DIR%\\{ext_name}" rmdir /S /Q "%BASE_DIR%\\{ext_name}"',
            'if exist "%BASE_DIR%\\repo\\SKILL.md" rmdir /S /Q "%BASE_DIR%\\repo"',
            'del /F /Q "%BASE_DIR%\\cdp-daemon.mjs" "%BASE_DIR%\\cdp-daemon.pid" "%BASE_DIR%\\cdp-daemon.log" "%BASE_DIR%\\daemon-state.json" "%BASE_DIR%\\install-info.json" "%BASE_DIR%\\update-check.json" "%BASE_DIR%\\state.json" "%BASE_DIR%\\watcher.pid" "%BASE_DIR%\\watcher.log" "%BASE_DIR%\\watcher.log.1" "%BASE_DIR%\\watcher.vbs" "%BASE_DIR%\\windows-launch-entries.ps1" "%BASE_DIR%\\launch-qianwen-skin.bat" 2>nul',
            'echo [Qwen Skin] Completely uninstalled! Qianwen Desktop is untouched and restored to native.',
            'if /I not "%~1"=="--no-pause" pause',
            'start "" /MIN cmd /c "ping -n 2 127.0.0.1 >nul & del /F /Q "%~f0" >nul 2>&1 & rmdir "%BASE_DIR%" >nul 2>&1"',
            "exit /b 0",
        ]
        up.write_bytes(("\r\n".join(ulines) + "\r\n").encode("ascii", errors="replace"))
        return str(lp), f'cmd /c "{lp}" --no-pause', str(up), f'cmd /c "{up}" --no-pause', status_cmd

    lp = base / "launch-qianwen-skin.sh"
    lp.write_text(
        f'''#!/usr/bin/env bash
set -euo pipefail
EXT_DIR="{target}"
DAEMON_JS="{daemon_path}"
LOG_FILE="{log_file}"
CDP_PORT="${{QW_SKIN_CDP_PORT:-{cdp_port}}}"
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
echo "✦ 正在以零侵入 CDP 换肤模式启动千问桌面端 (port ${{CDP_PORT}})..."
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
''',
        encoding="utf-8",
    )
    lp.chmod(lp.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    up = base / "uninstall-qianwen-skin.sh"
    up.write_text(
        f'''#!/usr/bin/env bash
set -euo pipefail
BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
DAEMON_JS="$BASE_DIR/cdp-daemon.mjs"
CDP_PORT="${{QW_SKIN_CDP_PORT:-{cdp_port}}}"
NODE_BIN="$(command -v node || true)"
for cand in /usr/local/bin/node /usr/bin/node "$HOME/.volta/bin/node"; do
  if [[ -z "$NODE_BIN" && -x "$cand" ]]; then NODE_BIN="$cand"; fi
done
if [[ -z "$NODE_BIN" && -d "$HOME/.nvm/versions/node" ]]; then
  NVM_NODE="$(ls -1d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_NODE" && -x "$NVM_NODE" ]]; then NODE_BIN="$NVM_NODE"; fi
fi
launchctl bootout "gui/$(id -u)/com.qianwen-skins.watcher" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/com.qianwen-skins.watcher.plist" "${{XDG_CONFIG_HOME:-$HOME/.config}}/autostart/qianwen-skin-watcher.desktop"
if [[ -n "$NODE_BIN" && -f "$DAEMON_JS" ]]; then
  "$NODE_BIN" "$DAEMON_JS" --teardown --purge-data --port="$CDP_PORT" || true
fi
rm -rf "$BASE_DIR/{ext_name}"
rm -f "$BASE_DIR/cdp-daemon.mjs" "$BASE_DIR/cdp-daemon.pid" "$BASE_DIR/cdp-daemon.log" "$BASE_DIR/daemon-state.json" "$BASE_DIR/install-info.json" "$BASE_DIR/update-check.json" "$BASE_DIR/state.json" "$BASE_DIR/watcher.pid" "$BASE_DIR/watcher.log" "$BASE_DIR/watcher.log.1" "$BASE_DIR/launch-qianwen-skin.sh"
if [[ -f "$BASE_DIR/repo/SKILL.md" ]]; then rm -rf "$BASE_DIR/repo"; fi
echo "✓ 已彻底卸载千问大小姐皮肤插件。"
rm -f "$BASE_DIR/uninstall-qianwen-skin.sh"
rmdir "$BASE_DIR" 2>/dev/null || true
''',
        encoding="utf-8",
    )
    up.chmod(up.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return str(lp), f'bash "{lp}"', str(up), f'bash "{up}"', status_cmd


def main() -> None:
    parser = argparse.ArgumentParser(description="Cross-platform installer for qwen-skin-plugin")
    parser.add_argument("--target", default=str(DEFAULT_TARGET))
    parser.add_argument("--port", type=int, default=int(os.environ.get("QW_SKIN_CDP_PORT", "19222")))
    parser.add_argument("--skip-build", action="store_true")
    parser.add_argument("--rebuild", action="store_true")
    parser.add_argument("--no-launcher", action="store_true")
    parser.add_argument("--launch", action="store_true")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--no-clipboard", action="store_true")
    parser.add_argument("--no-autostart", action="store_true")
    parser.add_argument("--uninstall", action="store_true")
    parser.add_argument("--purge-repo", action="store_true")
    args = parser.parse_args()

    target = Path(args.target).expanduser().resolve()
    base = target.parent
    if args.uninstall:
        node_bin = find_node_bin()
        daemon_for_teardown = (base / "cdp-daemon.mjs") if (base / "cdp-daemon.mjs").exists() else SOURCE_DAEMON
        if node_bin and daemon_for_teardown.exists():
            try:
                _sp_run(
                    [node_bin, str(daemon_for_teardown), "--teardown", "--purge-data", f"--port={args.port}", "--json"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=45,
                )
            except Exception:
                pass
        if SYSTEM == "windows" and not node_bin:
            _sp_run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
                     str(SOURCE_DAEMON.with_name("windows-launch-entries.ps1")), "-Mode", "Remove"], check=True)
        stop_daemon_pid(base / "watcher.pid")
        stop_daemon_pid(base / "cdp-daemon.pid")
        if base != DEFAULT_BASE:
            stop_daemon_pid(DEFAULT_BASE / "cdp-daemon.pid")
        if target.exists():
            shutil.rmtree(target)
        for fname in (
            "cdp-daemon.mjs",
            "cdp-daemon.pid",
            "cdp-daemon.log",
            "daemon-state.json", "install-info.json", "update-check.json",
            "state.json",
            "watcher.pid",
            "watcher.log",
            "watcher.log.1",
            "watcher.vbs", "windows-launch-entries.ps1",
            "launch-qianwen-skin.command",
            "launch-qianwen-skin.bat",
            "launch-qianwen-skin.sh",
            "uninstall-qianwen-skin.command",
            "uninstall-qianwen-skin.bat",
            "uninstall-qianwen-skin.sh",
            "启动千问-大小姐皮肤.command",
            "启动千问-大小姐皮肤.bat",
        ):
            p = base / fname
            if p.exists():
                p.unlink()
        if args.purge_repo and (base / "repo" / "SKILL.md").exists():
            shutil.rmtree(base / "repo")
        out = {"ok": True, "action": "uninstall", "removed": str(target), "purgedRepo": bool(args.purge_repo)}
        print(json.dumps(out, ensure_ascii=False, indent=2) if args.json else f"✓ 已实时卸除页面皮肤并彻底卸载: {base}")
        return

    manifest = SOURCE_EXT_DIR / "manifest.json"
    if not manifest.exists() or not SOURCE_DAEMON.exists():
        print(f"错误：缺少扩展或守护脚本: {manifest}", file=sys.stderr)
        sys.exit(1)

    copy_clean(SOURCE_EXT_DIR, target)
    base.mkdir(parents=True, exist_ok=True)
    daemon_dst = base / "cdp-daemon.mjs"
    shutil.copy2(SOURCE_DAEMON, daemon_dst)
    if SYSTEM == "windows":
        shutil.copy2(SOURCE_DAEMON.with_name("windows-launch-entries.ps1"), base / "windows-launch-entries.ps1")
    try:
        daemon_dst.chmod(daemon_dst.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    except Exception:
        pass

    qianwen = detect_qianwen()
    node_bin = find_node_bin()
    launcher_path = relaunch_cmd = uninstaller_path = uninstall_cmd = status_cmd = None
    if not args.no_launcher:
        launcher_path, relaunch_cmd, uninstaller_path, uninstall_cmd, status_cmd = write_launcher(target, daemon_dst, args.port, node_bin)
    copied = False if args.no_clipboard else copy_clipboard(str(target))

    # Persistent skin: background watcher (LaunchAgent / HKCU Run / XDG autostart) re-applies the skin on every
    # normal Qianwen launch until uninstall or the user switches the skin off in its settings.
    autostart = {"ok": False, "method": "disabled"}
    if launcher_path and node_bin and not args.no_autostart:
        try:
            r = _sp_run(
                [node_bin, str(daemon_dst), "--autostart=on", f"--port={args.port}", f"--ext-dir={target}", "--json"],
                capture_output=True, encoding="utf-8", timeout=45,
            )
            autostart = json.loads((r.stdout or "").strip() or "{}") or autostart
        except Exception as exc:  # noqa: BLE001
            autostart = {"ok": False, "method": SYSTEM, "error": str(exc)[:300]}

    if args.launch and node_bin:
        _sp_run(
            [node_bin, str(daemon_dst), "--launch", "--daemonize", f"--port={args.port}", f"--ext-dir={target}"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    skins = []
    idx_file = target / "skins" / "index.json"
    if idx_file.exists():
        data = json.loads(idx_file.read_text(encoding="utf-8"))
        skins = [{"id": s.get("id"), "name": s.get("name"), "baseGround": s.get("baseGround")} for s in data.get("skins", [])]

    warnings = []
    if not node_bin:
        warnings.append("未检测到 Node.js (>= 18)：千问桌面端 CDP 注入需安装 Node.js 18+ 或先启动一次千问工作助理。")

    summary = {
        "ok": True,
        "platform": SYSTEM,
        "injectionMode": "cdp-desktop",
        "cdpPort": args.port,
        "nodeAvailable": bool(node_bin),
        "nodePath": node_bin or None,
        "extensionPath": str(target),
        "daemonPath": str(daemon_dst),
        "copiedToClipboard": copied,
        "skins": skins,
        "qianwen": qianwen,
        "launcherPath": launcher_path,
        "relaunchCommand": relaunch_cmd,
        "uninstallerPath": uninstaller_path,
        "uninstallCommand": uninstall_cmd,
        "statusCommand": status_cmd,
        "autostart": autostart,
        "warnings": warnings,
    }

    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(f"✓ 千问大小姐换肤运行时已安装至: {target}")
        if launcher_path:
            print(f"✓ CDP 桌面端一键启动器: {launcher_path}")
        if status_cmd:
            print(f"✓ 注入状态自检命令: {status_cmd}")
        if autostart.get("ok"):
            print(f"✓ 自动换肤已开启（{autostart.get('method')}）：以后从配置的入口打开千问即可加载皮肤")
        for link in autostart.get("shortcuts", []):
            print(f"✓ 换肤快捷方式: {link}")
        for w in warnings + autostart.get("warnings", []):
            print(f"⚠ {w}")


if __name__ == "__main__":
    main()

---
name: qwen-skin-installer
description: 为千问桌面端（macOS / Windows / Linux）一键安装「千问大小姐」抗升级换肤插件（内置 7 套深浅主题 + 零侵入 CDP 桌面端注入 + 全屏代码绘人开场动画 + Shadow DOM 设置中心 + DIY .qwskin.zip 导入导出）。当用户把本 GitHub 仓库链接发给千问或任意 AI Agent 要求「安装千问皮肤 / 换上千问大小姐同款皮肤」时触发执行。
---

# 千问 / AI Agent 自动安装指令（跨平台：macOS / Windows / Linux）

当用户把本仓库地址（`https://github.com/NanmiCoder/qwen-skin-plugin`）发给你并说「帮我装上这个千问大小姐皮肤」时，请**严格按以下 3 步完成安装，并附带第 4 步快捷键说明**。本方案采用 **零侵入 Chromium CDP 运行时注入**（不修改 `/Applications/Qianwen.app` 或 `Qianwen.exe` 内部任何文件与签名，尽量兼容千问客户端后续版本更新）。

> **为什么仅支持千问桌面端、不用 `chrome://extensions`？**  
> 本插件专注服务**千问桌面端 App**，统一走零侵入 CDP 注入引擎（`cdp-daemon.mjs`），免手点 `chrome://extensions` 且可实时自检确认 DOM 注入成功，不注入普通浏览器网页版。

## Step 1：获取仓库代码到本地抗升级目录
- 优先使用 `git` 克隆（如 `~/.qianwen-skins/repo` 已存在则 `git -C ~/.qianwen-skins/repo pull --ff-only`）：
  - **macOS / Linux**：`git clone https://github.com/NanmiCoder/qwen-skin-plugin.git ~/.qianwen-skins/repo`
  - **Windows PowerShell**：`git clone https://github.com/NanmiCoder/qwen-skin-plugin.git "$HOME\.qianwen-skins\repo"`
  - **Windows CMD**：`git clone https://github.com/NanmiCoder/qwen-skin-plugin.git "%USERPROFILE%\.qianwen-skins\repo"`
- **若机器未安装 `git`**：下载 Zip（`https://github.com/NanmiCoder/qwen-skin-plugin/archive/refs/heads/main.zip`）解压后，注意 GitHub Zip 内含一层 `qwen-skin-plugin-main/` 目录——请将**内层目录内容**放至 `~/.qianwen-skins/repo`（确保 `~/.qianwen-skins/repo/scripts/install.mjs` 直接存在，零 `npm install` 依赖）。

## Step 2：运行跨平台零依赖安装器
进入 `~/.qianwen-skins/repo` 后，按当前系统与可用环境任选其一执行（默认直接复用仓库预构建的 `extension/`，不会弄脏 Git 工作区）：
- **全平台首选（Node.js）**：`node scripts/install.mjs --json`
- **macOS / Linux 自动探测包装脚本**：`bash scripts/install.sh --json`（自动查找系统或千问内置 Node，无 Node 时回退 Python 3）
- **Windows 纯 PowerShell**：`powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Json`
- **全平台备选（Python 3）**：macOS/Linux `python3 scripts/install.py --json` ｜ Windows `python scripts\install.py --json`

执行完成后会返回 JSON 摘要（含 `launcherPath`、`relaunchCommand`、`statusCommand`、`nodeAvailable`），并自动部署：
- `~/.qianwen-skins/extension/`（7 套皮肤运行时与资产，供桌面端 CDP 引擎加载）
- `~/.qianwen-skins/cdp-daemon.mjs`（零依赖 CDP 桌面注入与自检守护进程）
- 对应平台的纯英文一键启动器（macOS `launch-qianwen-skin.command` / Windows `launch-qianwen-skin.bat` / Linux `launch-qianwen-skin.sh`）
- **自动换肤后台守护**（JSON 中 `autostart.ok: true`）：macOS `~/Library/LaunchAgents/com.qianwen-skins.watcher.plist`、Windows `HKCU\…\Run\QianwenSkinWatcher`、Linux `~/.config/autostart/qianwen-skin-watcher.desktop`。Windows 安装器为当前用户的千问快捷方式和已有登录启动项预置换肤参数；请展示 `autostart.shortcuts` 中的入口，有公共图标时请使用个人的「千问 (皮肤)」。守护只连接已开启换肤端口的千问，直接打开原始 EXE 会保持原版。macOS / Linux 守护在千问刚启动时重开为换肤模式，**无需每次运行启动器**；已运行一段时间的千问不会被打断。不需要时加 `--no-autostart` 安装，或执行 `node ~/.qianwen-skins/cdp-daemon.mjs --autostart=off`

> 若返回 JSON 中 `"nodeAvailable": false`，请明确告知用户：千问桌面端 CDP 引擎需要 Node.js 18+（安装 Node.js 18+ 或先启动一次千问工作助理以自动就位内置 Node 后重试）。

## Step 3：启用并自检确认注入生效
- 启动器只需**首次**运行一次；此后正常打开千问即自动带皮肤（见上方自动换肤后台守护）。请把这一点明确告诉用户。
- **若当前对话就是千问桌面端自己**：先完整回报安装结果，并把一键启动器路径展示给用户；**不要在回复中途强杀自己当前进程**，提示用户双击或运行一键启动器即可平滑重启进入换肤模式：
  - macOS：`bash ~/.qianwen-skins/launch-qianwen-skin.command`（或在 Finder 双击该文件）
  - Windows（PowerShell）：`& "$HOME\.qianwen-skins\launch-qianwen-skin.bat"`（或在资源管理器双击该文件）
  - Windows（CMD）：`"%USERPROFILE%\.qianwen-skins\launch-qianwen-skin.bat"`
  - Linux：`bash ~/.qianwen-skins/launch-qianwen-skin.sh`
- **若由外部终端 / 其他 Agent 执行且获用户授权重启千问**：直接运行安装器 JSON 返回的 `relaunchCommand`（Windows 下已带 `--no-pause` 避免阻塞），随后执行安装器 JSON 返回的 `statusCommand`（追加 `--json`）做实时 DOM 注入核验：
  ```bash
  node ~/.qianwen-skins/cdp-daemon.mjs --status --json
  ```
  仅当返回 JSON 中 `"ok": true` 且 `pages` 中出现 `injected: true` 与 `hasEntryButton: true`（开启皮肤时含 `hasBackdrop: true`）时，才向用户确认注入成功！若千问安装在非默认路径，可通过环境变量 `QW_SKIN_QIANWEN_BIN` 指定可执行文件路径；若 19222 端口被占用，可通过 `QW_SKIN_CDP_PORT=19223` 切换端口。

## Step 4：常用快捷键、切换皮肤与 DIY 导入
- **`⌘⇧K`**（Windows / Linux：**`Ctrl+Shift+K`**）：打开或关闭「外观与皮肤」独立设置中心（也可从左下角悬浮按钮进入），自由切换 **7 套官方皮肤**（默认帘影流光、青花星穹、云间茶会、赛博霓虹、落樱书阁、墨韵宣纸、暖金夜读），或在「自定义与外部皮肤包（DIY）」区一键复制 AI 制作提示词、拖入/导入 `.qwskin.zip` / `skin.json` 皮肤包；
- **`⌘⇧0`**（Windows / Linux：**`Ctrl+Shift+0`**）：紧急熔断，一键关闭皮肤瞬间恢复原版千问；关闭状态会被记住，之后正常打开千问保持原版，再运行一次一键启动器即可恢复皮肤；
- **`Esc`**：跳过正在播放的全屏代码绘人开场动画。

## Step 4.5：更新到最新版本（当用户说「帮我更新千问皮肤」或贴来皮肤设置里复制的更新提示词）
皮肤设置中心「更新与关于」页自带在线更新（后台守护执行 `git pull` / 下载 zip → 重跑安装器）；失败时会生成一段提示词交给 Agent。Agent 手动更新步骤：
1. `git -C ~/.qianwen-skins/repo pull --ff-only origin main`（Windows：`git -C "%USERPROFILE%\.qianwen-skins\repo" pull --ff-only origin main`）；目录不存在或不是 git 仓库时按 Step 1 重新获取（先改名备份旧目录）。
2. 在 `~/.qianwen-skins/repo` 重新运行 Step 2 的安装器，确认 JSON 中 `"ok": true`（会写入 `~/.qianwen-skins/install-info.json` 版本戳）。
3. 让用户完全退出并重新打开千问（或运行一键启动器）；若你就运行在千问里，不要强杀自身进程。
4. 用 `node ~/.qianwen-skins/cdp-daemon.mjs --status --json` 核验 `"ok": true`。

## Step 5：一键彻底卸载（当用户说「帮我卸载千问皮肤 / 彻底删掉皮肤」）
本插件不改动千问本体，卸载时**不需要杀掉千问进程**，直接运行对应系统的一键卸载器即可实时卸除当前页面皮肤、停止后台 CDP 守护、注销自动换肤守护（LaunchAgent / 登录启动项 / autostart）并清空 `~/.qianwen-skins/` 目录（含克隆仓库与本地缓存）：
- **macOS**：`bash ~/.qianwen-skins/uninstall-qianwen-skin.command`
- **Windows PowerShell**：`cmd /c "$HOME\.qianwen-skins\uninstall-qianwen-skin.bat" --no-pause`
- **Windows CMD**：`cmd /c "%USERPROFILE%\.qianwen-skins\uninstall-qianwen-skin.bat" --no-pause`
- **Linux**：`bash ~/.qianwen-skins/uninstall-qianwen-skin.sh`
- 若一键卸载器已被手动删除，也可在仓库目录运行 `node scripts/install.mjs --uninstall --purge-repo --json`（或 `scripts/install.py --uninstall --purge-repo` / Windows `scripts/install.ps1 -Uninstall -PurgeRepo`）。
- 卸载完成后告知用户：千问桌面端已实时还原为 100% 原版，全部外置目录与后台守护已清空。

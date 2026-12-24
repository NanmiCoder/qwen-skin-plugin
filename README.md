<p align="center">
  <img src="./assets/readme/hero-banner.jpg" width="100%" alt="千问大小姐 · 千问桌面端抗升级换肤插件主视觉" />
</p>

<h1 align="center">千问大小姐 · 千问桌面端抗升级换肤插件</h1>

<p align="center">
  专为 <strong>千问桌面端（macOS / Windows / Linux）</strong> 打造的二次元声明式换肤插件。<br/>
  一句口令丢给千问即可零侵入安装，自带<strong>「终帧即壁纸」全屏开场</strong>与<strong>独立设置中心</strong>，不改动千问本体文件。
</p>

https://github.com/user-attachments/assets/94430513-edfe-47cb-a3a2-5a93f6d70643

<p align="center"><sub>▲ 开场预览（1080p · 27 秒 · 有配乐，点开声音更好）｜ 仓库内同款文件：<a href="./assets/readme/qianwen-intro-1080p.mp4"><code>assets/readme/qianwen-intro-1080p.mp4</code></a></sub></p>

<p align="center">
  <img src="https://img.shields.io/badge/平台支持-macOS%20%7C%20Windows%20%7C%20Linux-182144?style=flat-square&labelColor=090D1E" alt="支持平台" />
  <img src="https://img.shields.io/badge/架构-CDP%20零侵入%20%2B%20----ty--*%20语义变量-182144?style=flat-square&labelColor=090D1E&color=D6A54A" alt="抗升级架构" />
  <img src="https://img.shields.io/badge/阅读对比度-WCAG%20AA%20全线通过-182144?style=flat-square&labelColor=090D1E&color=4FA879" alt="WCAG AA 对比度" />
  <img src="https://img.shields.io/badge/主题风格-7%20套内置全开%20%2B%20DIY%20皮肤包导入-182144?style=flat-square&labelColor=090D1E&color=6D8FE8" alt="主题风格数量" />
</p>

<p align="center">
  <a href="#一句话安装">一句话安装</a> ·
  <a href="#手动安装按平台展开">手动安装</a> ·
  <a href="#一键彻底卸载">一键卸载</a> ·
  <a href="#换肤对比与全屏开场">实机对比</a> ·
  <a href="#7-套内置主题总览">7 套内置皮肤</a> ·
  <a href="#diy-专属皮肤包">DIY 皮肤包</a> ·
  <a href="#独立外观设置中心">设置中心</a> ·
  <a href="#抗升级三层架构">抗升级架构</a>
</p>

---

## 一句话安装

无需 `npm install`，仓库已预置零依赖跨平台 CDP 桌面注入引擎（[`scripts/cdp-daemon.mjs`](./scripts/cdp-daemon.mjs)）与皮肤资源（[`extension/`](./extension/)）。macOS、Windows 和 Linux 都可以复制下面这段话，发给 **千问桌面端（工作助理）** 或能在本机执行命令的编程 Agent。

```text
请按仓库里的 SKILL.md 为我的千问桌面端安装千问大小姐皮肤。如果是 Windows，请先检查是否已独立安装 Node.js，缺少时提醒我安装 Node.js LTS。安装后告诉我从哪里打开千问，并在打开后确认主页面已显示皮肤入口和背景。
https://github.com/NanmiCoder/qwen-skin-plugin
```

> [!TIP]
> 千问会自动按 [`SKILL.md`](./SKILL.md) 与 [`AGENTS.md`](./AGENTS.md) 将插件部署到 `~/.qianwen-skins/`，**不触碰** `Qianwen.app` / `Qianwen.exe` 内部签名文件，尽量减少官方更新带来的影响。
>
> **装一次，一直生效**：安装时会注册一个轻量后台守护（macOS LaunchAgent / Windows 登录启动项 / Linux XDG autostart）。macOS / Linux 正常打开千问即自动换肤。Windows 从安装器配置的千问快捷方式或已有的千问登录启动项打开，首次启动进程便会加载皮肤。在皮肤设置里关掉皮肤（或按 `⌘⇧0`），下次打开就保持原版；想恢复，再运行一次启动器。卸载时这个守护会一并移除。

### 手动安装（按平台展开）

<details>
<summary><strong>macOS 手动安装（命令行 / 一键启动器）</strong></summary>

**1. 克隆仓库并执行零依赖安装器**

```bash
git clone https://github.com/NanmiCoder/qwen-skin-plugin.git ~/.qianwen-skins/repo
cd ~/.qianwen-skins/repo

# 首选（Node.js）
node scripts/install.mjs --json

# 备选：自动探测系统或千问内置 Node（无 Node 时回退 Python 3）
# bash scripts/install.sh --json
# python3 scripts/install.py --json
```

**2. 首次立即生效**（也可在 Finder 中直接双击 `~/.qianwen-skins/launch-qianwen-skin.command`；之后正常打开千问就会自动带皮肤）

```bash
bash ~/.qianwen-skins/launch-qianwen-skin.command
```

**3. 实时 DOM 注入自检（可选）**

```bash
node ~/.qianwen-skins/cdp-daemon.mjs --status --json
```

> 如千问安装在非默认路径，可通过 `QW_SKIN_QIANWEN_BIN` 指定可执行文件；端口冲突时可设 `QW_SKIN_CDP_PORT=19223`。

</details>

<details>
<summary><strong>Windows 手动安装（PowerShell 推荐 / CMD）</strong></summary>

> Windows 上请先独立安装 Node.js LTS，供后台换肤使用。一键启动器 `launch-qianwen-skin.bat` 采用纯 ASCII、CRLF 和 `%~dp0` 相对路径，支持中文用户名和含空格的路径。

Windows 安装器会配置当前用户已有的千问桌面、开始菜单和任务栏快捷方式。若桌面或开始菜单只有公共图标，安装器会创建个人快捷方式 **千问 (皮肤)**。安装结果的 `autostart.shortcuts` 列出了可用入口。直接双击原始 EXE、使用未配置的公共图标或外部链接冷启动时，千问保持原版。若千问已在托盘运行，请先右键退出，再从换肤快捷方式打开。卸载会还原参数并移除插件创建的快捷方式。

#### 方式一：PowerShell（推荐）

```powershell
git clone https://github.com/NanmiCoder/qwen-skin-plugin.git "$HOME\.qianwen-skins\repo"
cd "$HOME\.qianwen-skins\repo"

# 零依赖安装（亦可使用 node scripts\install.mjs --json）
powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Json

# 启动千问桌面端换肤模式（也可在资源管理器直接双击 launch-qianwen-skin.bat）
& "$HOME\.qianwen-skins\launch-qianwen-skin.bat"
```

#### 方式二：CMD 命令提示符

```bat
git clone https://github.com/NanmiCoder/qwen-skin-plugin.git "%USERPROFILE%\.qianwen-skins\repo"
cd /d "%USERPROFILE%\.qianwen-skins\repo"

:: 首选 Node.js（备选：python scripts\install.py --json）
node scripts\install.mjs --json

:: 启动千问桌面端换肤模式
"%USERPROFILE%\.qianwen-skins\launch-qianwen-skin.bat"
```

**实时 DOM 注入自检（可选）**

```powershell
node "$HOME\.qianwen-skins\cdp-daemon.mjs" --status --json
```

> 自定义安装路径可设置环境变量 `QW_SKIN_QIANWEN_BIN`，端口冲突可设置 `QW_SKIN_CDP_PORT=19223`。

</details>

<details>
<summary><strong>Linux 手动安装（命令行）</strong></summary>

**1. 克隆仓库并执行零依赖安装器**

```bash
git clone https://github.com/NanmiCoder/qwen-skin-plugin.git ~/.qianwen-skins/repo
cd ~/.qianwen-skins/repo

# 首选（Node.js），备选：bash scripts/install.sh --json 或 python3 scripts/install.py --json
node scripts/install.mjs --json
```

**2. 启动千问桌面端换肤模式并核验注入状态**

```bash
bash ~/.qianwen-skins/launch-qianwen-skin.sh

# 可选：随时核验实时 DOM 注入状态
node ~/.qianwen-skins/cdp-daemon.mjs --status --json
```

> 如千问安装在自定义路径，执行前设置 `export QW_SKIN_QIANWEN_BIN=/path/to/qianwen`；端口冲突可设置 `export QW_SKIN_CDP_PORT=19223`。

</details>

<details>
<summary><strong>无 Git 环境：直接下载 ZIP 安装</strong></summary>

1. 直接下载仓库源码包：[qwen-skin-plugin-main.zip](https://github.com/NanmiCoder/qwen-skin-plugin/archive/refs/heads/main.zip)。
2. 解压后注意 GitHub ZIP 会多包一层目录——请**进入内层的 `qwen-skin-plugin-main/` 目录**（确认该目录下直接包含 `scripts/install.mjs` 与 `SKILL.md`）。
3. 在内层目录打开终端，按系统运行对应安装命令：

   ```bash
   # macOS / Linux
   bash scripts/install.sh --json
   ```

   ```powershell
   # Windows PowerShell
   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Json
   ```

4. 部署完成后，按上方对应系统说明运行一次 `~/.qianwen-skins/launch-qianwen-skin.*` 让皮肤立即生效。之后正常打开千问桌面客户端会自动带皮肤。

</details>

### 一键彻底卸载

全程**不改动千问本体文件**，卸载时**无需杀进程或重启千问**——会自动实时还原当前界面为 100% 原版、注销自动换肤的后台守护（LaunchAgent / 登录启动项 / autostart）并清空 `~/.qianwen-skins/` 目录。

最简单的方式：在千问桌面端打开皮肤设置（`⌘⇧K` / `Ctrl+Shift+K`）→「彻底卸载与本地缓存清理」→ 点 **「彻底卸载」** 并确认，几秒内皮肤、配置、后台守护和全部文件都会删除干净，之后也不会被重新创建。

也可以直接对千问说：

```text
帮我彻底卸载千问大小姐皮肤，按 SKILL.md 实时还原界面并清理 ~/.qianwen-skins/
```

<details>
<summary><strong>macOS / Linux 命令行一键卸载</strong></summary>

```bash
# macOS（也可在 Finder 直接双击该文件）
bash ~/.qianwen-skins/uninstall-qianwen-skin.command

# Linux
bash ~/.qianwen-skins/uninstall-qianwen-skin.sh

# 若一键卸载器已被删除，可在仓库目录执行兜底卸载：
# node scripts/install.mjs --uninstall --purge-repo --json
```

</details>

<details>
<summary><strong>Windows 一键卸载（PowerShell / CMD）</strong></summary>

```powershell
# PowerShell（也可在资源管理器直接双击 uninstall-qianwen-skin.bat）
cmd /c "$HOME\.qianwen-skins\uninstall-qianwen-skin.bat" --no-pause

# 仓库兜底卸载：
# powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Uninstall -PurgeRepo -Json
```

```bat
:: CMD 命令提示符
cmd /c "%USERPROFILE%\.qianwen-skins\uninstall-qianwen-skin.bat" --no-pause
```

</details>

- **千问界面内即时卸除**：按 `⌘⇧K`（Windows 为 `Ctrl+Shift+K`）→「兼容与安全」→ 点击 **「清空并卸除」**（或直接按 `⌘⇧0` / `Ctrl+Shift+0` 一键回退原版）。
- 卸载过程不触碰千问本体，执行完成后千问桌面端即刻恢复 100% 原版，无需杀进程。

---

## 换肤对比与全屏开场

完整保留千问桌面端原生 **1:1 居中对话布局与全部功能入口**，通过左侧柔雾遮罩（Scrim）守住阅读清晰度（旗舰皮肤实测主字对比度 **15.13:1**、按钮 **9.98:1**，全线通过 WCAG AA 校验），同时让千问大小姐自然融入右侧视觉焦点：

<p align="center">
  <img src="./assets/readme/before-after.jpg" width="100%" alt="千问桌面端换肤前后 1:1 实机对比" />
</p>

启动千问时播放 **`100vw × 100vh` 全屏「终帧即壁纸」五拍开场**：主题笔触从大小姐的瞳孔出发，沿壁纸真实边缘勾出线稿 → 主题遮罩把壁纸染成全彩 → 瞳孔点睛、标题落款 → 画面最后一帧与壁纸层**逐像素对齐**，侧栏与输入框原地分层浮现，没有任何硬切（支持按次 / 每日首次 / 彻底关闭，随时按 `Esc` 平滑跳过）：

<p align="center">
  <img src="./assets/readme/intro-five-beats.jpg" width="100%" alt="终帧即壁纸五拍开场：瞳孔光点、鎏金勾线、青花釉显影、点睛落款、主界面浮现" />
</p>

<details>
<summary><strong>七套皮肤各自的开场手法 · 给宣传片卡点用的时间轴</strong></summary>

<br/>

| 皮肤 | 勾线 | 显影 | 点睛 / 落款 |
|---|---|---|---|
| **默认 · 帘影流光** | 淡紫线稿从瞳孔描出，连帘幕的柔和褶皱也一起勾出；显影前黑场抽空、耳坠 → 唇角 → 左眼 → 瞳孔四连闪特写 | 闪白冲击，一道暖金光缝沿画中斜光劈开成全彩 | 「千问大小姐 · 驾到」被光「擦亮」，紫色天鹅绒帘幕横扫拂过，落到宽屏壁纸上，侧栏与输入框分层入场 |
| 01 青花星穹 | 星点闪烁，鎏金线从瞳孔向外描 | 青花釉色从折扇晕开，釉裂金边 + 金粉 | 扇面扫光，鎏金字逐字点亮 |
| 02 云间茶会 | 香芋紫拉花线稿 | 奶茶旋涡从杯口卷开 | 「千问帮我」，珍珠落下弹跳成省略号 |
| 03 赛博霓虹 | 全息扫描线自上而下扫出线框 | 切片故障 + RGB 分离锁定全彩 | 准星锁定瞳孔 `LINK · OK`，标题乱码解码 |
| 04 落樱书阁 | 绯色线稿，零星花瓣 | 一阵风把花瓣吹过画面，花瓣经过处留下颜色 | 暮光斜扫，字随风落定 |
| 05 墨韵宣纸 | 毛笔飞白勾线 | 六滴墨在宣纸上晕染成画 | 竖排行书 + 朱砂「千问」印落下 |
| 06 暖金夜读 | 琥珀暖线 | 灯芯闪两下点燃，暖光圈照亮整间书房 | 光尘浮动，字从光里浮出 |

开场是 `t → 画面` 的确定性函数，固定节拍点如下（秒，可整体用 `timeScale` 缩放或用 `cues` 逐个对齐到音乐）：

```js
IntroEngine.cues
// { spark: 0.36, draw: 0.5, reveal: 2.24, glint: 3.56, handoff: 5.3, end: 6.15 }
//   瞳孔光点      勾线起笔    显影爆发      点睛落款      交还主界面      结束
```

帘影流光（`veil`）默认开启「蓄力抽空」：显影前 1.5s 黑场，在显影前 1.0 / 0.6 / 0.4 / 0.2s 四连闪特写（皮肤包 `intro.crops` 指定 4 个位置，缺省围绕瞳孔自动取），显影瞬间闪白 + 镜头冲击；未自定义 `cues.reveal` 时，显影及之后的节拍整体顺延 1.5s（`opts.stutter: false` 可关闭）。

</details>

---

## 7 套内置主题总览

围绕「千问大小姐」打造 **7 套深浅主题**（5 暗 + 2 浅），安装后默认是「帘影流光」：大小姐从紫色帘幕后探出身来、一道暖金光缝劈开画面的电影开场，结束后直接落在同一张宽屏壁纸上，**全部预置内置、零延迟瞬切**（按 `⌘⇧K` / `Ctrl+Shift+K`），每套均具备独立壁纸构图、专属开场手法与主题粒子风场，并完成 **日常对话 / 工作台 / 技能广场 / 文件面板 / 独立设置窗口** 的深浅全表面适配：

<table>
  <tr>
    <td colspan="2" valign="top">
      <img src="./assets/readme/skin-07-velvet-veil.jpg" width="100%" alt="帘影流光 Velvet Veil" />
      <p>
        <strong>帘影流光 · Velvet Veil</strong> &nbsp;<code>暗色</code> <code>默认主题</code><br/>
        默认主题：大小姐从紫色天鹅绒帘幕后探出身来，一道暖金光缝劈开画面；帘幕扫过后落在宽屏壁纸上（大小姐拢袖端坐丝绒扶手椅），人物让位右侧、左侧深紫暗场托住文字，主字对比度 15.75:1。
      </p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/readme/skin-01-porcelain-starlight.jpg" width="100%" alt="01 青花星穹 Porcelain Starlight" />
      <p>
        <strong>01 青花星穹 · Porcelain Starlight</strong> &nbsp;<code>暗色</code> <code>经典旗舰</code><br/>
        深靛夜空 × 鎏金折扇微光，鎏金勾线 + 青花釉晕开开场，实测主字对比度 15.13:1。
      </p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/readme/skin-02-cloud-milktea.jpg" width="100%" alt="02 云间茶会 Cloud Milktea" />
      <p>
        <strong>02 云间茶会 · Cloud Milktea</strong> &nbsp;<code>浅色</code> <code>日间护眼</code><br/>
        「请全国人民喝奶茶」热梗瓷白浅紫主题，奶茶旋涡显影 + 珍珠弹跳开场，对比度 15.88:1 清爽护眼。
      </p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/readme/skin-03-neon-cyber.jpg" width="100%" alt="03 赛博霓虹 Neon Cyber" />
      <p>
        <strong>03 赛博霓虹 · Neon Cyber</strong> &nbsp;<code>暗色</code> <code>机能极客</code><br/>
        青紫全息折扇 × 机能直角工作台，全息扫描 + 切片故障 + 准星锁瞳开场，对比度 16.26:1 极客拉满。
      </p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/readme/skin-04-sakura-twilight.jpg" width="100%" alt="04 落樱书阁 Sakura Twilight" />
      <p>
        <strong>04 落樱书阁 · Sakura Twilight</strong> &nbsp;<code>暗色</code> <code>浪漫氛围</code><br/>
        暮樱紫霞与木栏庭院电影光感，花瓣随风吹过即显色的开场，柔和温暖不刺目。
      </p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/readme/skin-05-ink-jade.jpg" width="100%" alt="05 墨韵宣纸 Ink Jade" />
      <p>
        <strong>05 墨韵宣纸 · Ink Jade</strong> &nbsp;<code>浅色</code> <code>极简办公</code><br/>
        新中式宣纸留白 × 飞白勾线、墨滴晕染与朱砂「千问」落印开场，16.03:1 徽墨对比度，长文办公首选。
      </p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/readme/skin-06-amber-atelier.jpg" width="100%" alt="06 暖金夜读 Amber Atelier" />
      <p>
        <strong>06 暖金夜读 · Amber Atelier</strong> &nbsp;<code>暗色</code> <code>深夜沉浸</code><br/>
        酒红胡桃书房 × 琥珀台灯与黄铜浑天仪微光，灯芯点燃照亮书房的开场，越夜越沉浸。
      </p>
    </td>
  </tr>
</table>

> 想在浏览器里单独预览全部 7 套风格与开场？运行 `python3 preview/serve.py 18441` 后访问 `http://127.0.0.1:18441/preview/`。

---

## DIY 专属皮肤包

参考 [`CC-haha`](https://github.com/NanmiCoder/claude-code-haha) 便携皮肤包机制，内置 **「AI 制作提示词」+「零依赖 `.qwskin.zip` / `skin.json` 导入导出」**，两步把任意角色或配色变成专属千问皮肤：

1. **复制提示词交给 AI**：按 `⌘⇧K` →「皮肤方案」→ **「复制 AI 制作提示词」**，发给千问工作助理 / Claude Code / Codex / Antigravity 并附上主题想法，AI 会自动生成壁纸、立绘、配色并打包 `<slug>.qwskin.zip`。
2. **拖入预览并一键启用**：将 `.qwskin.zip`（或 `skin.json` / JSON 代码块）拖入「自定义与外部皮肤包」，完成 **16:9 实景预览 + WCAG 对比度评分 + 图片魔数校验** 后即可启用（本地 IndexedDB 持久化，支持随时打包导出分享）。

```text
my-custom-skin.qwskin.zip
├── skin.json                    # 必填：核心 --ty-* 色值 + 开场 / 粒子 / 默认参数，其余界面变量自动派生
└── assets/                      # 本地图片（PNG / JPEG / WebP，单张 <= 6 MB，整包 <= 18 MB）
    ├── wallpaper.jpg            # 推荐 16:9（2560×1440 JPEG），主角靠右 60%~85%，左侧留负空间承托文字
    ├── intro.jpg                # 可选：专属开场画面，演完后帘幕扫过落到壁纸（默认主题帘影流光同款）
    ├── mascot-chibi.png         # 可选：右下角 Q 版陪伴挂件（真透明底 RGBA 裁边）
    └── mascot-fullbody.png      # 可选：右下角正比立绘挂件（真透明底 RGBA 裁边）
```

> 提示词已用 Codex CLI 与 Antigravity CLI 实测：按它生成的皮肤包可直接导入、开场正常播放。AI 的回复里夹着说明文字时也能直接「粘贴 JSON」；某张图没生成出来时，导入会跳过它并提示，不会整包失败。

<details>
<summary><strong>点击展开：可直接复制发给 AI 的「千问皮肤包制作提示词」</strong></summary>

````markdown
# 千问皮肤工坊 · 外部 AI / Agent 自定义皮肤包制作规范（.qwskin.zip · schemaVersion 1）

请严格按照下面的契约，为我创作并打包一个**可以直接导入**的千问桌面端皮肤包。
皮肤只通过「声明式 `--ty-*` 语义颜色变量 + 本地图片 + 开场/粒子参数」生效：**不要写任何 CSS / JS，不要用任何外链图片 URL，不要发明清单里没有的字段**。导入器会做 ZIP 结构、图片魔数、安全关键字与 WCAG 对比度检查，任何一条硬性规则不满足都会整包拒收。

---

## 0. 最终交付物（二选一）

- **A. 完整皮肤包（推荐，带壁纸和开场）**：一个 `<slug>.qwskin.zip` 文件。请把它保存为真实文件并告诉我完整路径。
- **B. 纯配色 JSON（只在你无法写文件或无法生图时使用）**：只输出**一个** ```json 代码块，代码块前后不要夹带任何说明文字，`assets` 写 `{}`。纯 JSON 只会生效配色、粒子与文案，**不会带任何图片**（导入器会忽略 JSON 里的图片路径，外链 URL 会直接被拒）。

做完后请按第 6 节汇报。

---

## 1. 压缩包目录结构（文件名请原样照抄）

```text
<slug>.qwskin.zip
├── skin.json              # 必填：清单（UTF-8、标准 JSON，不能有注释和尾逗号）
└── assets/
    ├── wallpaper.jpg      # 必填（A 方案）：主题宽屏壁纸，开场最后一帧也落在这张图上
    ├── intro.jpg          # 可选：专属开场画面；有它时开场先演这张，再用「帘幕扫过」转场到壁纸
    ├── mascot-chibi.png   # 可选：右下角 Q 版挂件（必须是真透明底）
    └── mascot-fullbody.png# 可选：右下角正比立绘挂件（必须是真透明底）
```

硬性规则：
- `skin.json` 必须在压缩包根目录（或者整个包只有一层外壳文件夹，导入器会自动剥掉这一层）。
- 图片只能放在根目录或 `assets/` 下一层，不能再建子目录；扩展名只能是 `.jpg` / `.jpeg` / `.png` / `.webp`，并且**文件内容必须真的是该格式**（按文件头魔数校验，禁止 SVG / GIF / AVIF / HEIC）。
- **`skin.json` 的 `assets` 里只能写包里真实存在的文件**。某张图生成失败就把它从 `assets` 里删掉（导入器会跳过不存在的图并给出警告，但对应效果就没了）。
- 单张图片 ≤ 6 MB，整个 zip ≤ 18 MB，解压后总计 ≤ 30 MB，有效文件 ≤ 24 个；不要加密、不要分卷、不要 ZIP64。

---

## 2. 图片生成要求

**通用**：原创角色与原创场景；不要使用任何现有动漫/游戏/影视角色、品牌 Logo、水印、真人肖像；画面健康得体，服装完整、姿态自然，不要任何擦边、暴露或性暗示内容；画面里不要出现文字。

**人物手部**：生图最容易出错的是手。手臂要从肩膀连贯地连到手，每只手五根手指、不多手不少手；尽量用不需要抓东西的放松姿势（例如双手收在袖中、交叠放在身前，或让手不入画），生成后请放大检查，畸形就重画。

| 文件 | 尺寸 / 格式 | 构图要求 |
|---|---|---|
| `wallpaper.jpg` | **16:9**，推荐 2560×1440（至少 1920×1080），JPEG 质量 85~90（通常 0.3~1.5 MB） | 主角放在画面右侧 **60%~85%** 区间，脸和眼睛在上半部；左侧约 45% 保持干净、低细节、低对比（暗色皮用深色、浅色皮用浅色），用来承托聊天文字。不要拉伸变形；生图工具只能出 3:2 / 1:1 时，请**裁切**成 16:9 再保存。 |
| `intro.jpg`（可选，**只有我明确要求专属开场画面时才做**，默认只做壁纸） | **16:9**，1920×1080，JPEG | 与 `wallpaper.jpg` 是**同一个角色、同一套服装和发型**的开场专属电影感画面（比如角色从帘幕后探身、推门、回眸），会全屏铺满并居中裁切，所以人物脸部放在画面中央 70% 安全区内；标题文字所在的那一侧（默认左侧，`titleAlign:"right"` 时为右侧）保持干净。 |
| `mascot-chibi.png`（可选） | PNG/WebP **带真实 alpha 透明通道**，约 650×900，四周裁掉空白 | Q 版全身；界面用图片 alpha 做遮罩，**底色不透明的图会显示成一整块方框**——生图工具做不出真透明就不要提供挂件。 |
| `mascot-fullbody.png`（可选） | PNG/WebP 真透明，约 460×900，裁边 | 正比例全身立绘，同上。 |

> 只有一张 `wallpaper.jpg` 就能完整生效：开场会直接在壁纸上演出「勾线 → 显影 → 点睛」，最后一帧与壁纸逐像素对齐，主界面原地浮现。

---

## 3. `skin.json` 模板

### 3.1 只有壁纸（最常用，直接改值即可）

```json
{
  "schemaVersion": 1,
  "id": "midnight-orchid",
  "name": "午夜兰庭",
  "subtitle": "紫金夜色 · 暗色",
  "badge": "DIY",
  "baseGround": "dark",
  "description": "深紫夜色庭院与暖金灯火，左侧暗场承托文字，大小姐倚栏立于右侧。",
  "assets": {
    "wallpaper": "assets/wallpaper.jpg"
  },
  "intro": {
    "style": "veil",
    "kicker": "LADY QWEN · MIDNIGHT ORCHID",
    "title": "午夜兰庭 · 启幕",
    "line": "「灯已点亮，今天想一起完成什么？」",
    "focus": { "x": 0.72, "y": 0.3 },
    "anchor": { "x": 0.6, "y": 0.55 }
  },
  "defaults": {
    "wpOpacity": 0.9,
    "wpBlur": 0,
    "surfaceOpacity": 0.8,
    "scrimOpacity": 0.65,
    "wpPosX": 80,
    "radiusStyle": "soft",
    "mascotMode": "none",
    "mascotOpacity": 0.9,
    "particles": true,
    "clickEffects": true,
    "parallax": true
  },
  "particleTheme": {
    "type": "stardust",
    "colors": ["#efb862", "#c9b6ff", "#fff1d6"],
    "count": 26
  },
  "tokens": {
    "--ty-theme-primary": "#efb862",
    "--ty-text-link": "#bfaeff",
    "--ty-background-base": "#120d1c",
    "--ty-background-pc-sidebar": "#0d0915",
    "--ty-background-card": "#1d162d",
    "--ty-background-user-query": "#34264e",
    "--ty-text-primary": "#f7f1ff",
    "--ty-text-secondary": "#d5cae8",
    "--ty-text-caption": "#a597bd"
  },
  "accentPresets": ["#efb862", "#bfaeff", "#e88fb8", "#7fb6ff"],
  "mascotLines": [
    "灯亮啦，今天也请多指教～",
    "按 ⌘⇧K（Windows：Ctrl+Shift+K）可以随时微调壁纸与动效 ✨"
  ]
}
```

### 3.2 带专属开场画面 `intro.jpg`（可选进阶）

在 3.1 的基础上改两处：

```json
"assets": {
  "wallpaper": "assets/wallpaper.jpg",
  "introImage": "assets/intro.jpg"
},
"intro": {
  "style": "veil",
  "bridge": "curtain",
  "titleAlign": "right",
  "kicker": "LADY QWEN · MIDNIGHT ORCHID",
  "title": "午夜兰庭 · 启幕",
  "line": "「灯已点亮，今天想一起完成什么？」",
  "focus": { "x": 0.37, "y": 0.44 },
  "anchor": { "x": 0.1, "y": 0.74 },
  "wallpaperFocus": { "x": 0.72, "y": 0.3 },
  "crops": [
    { "x": 0.69, "y": 0.70, "z": 2.3 },
    { "x": 0.38, "y": 0.71, "z": 2.4 },
    { "x": 0.27, "y": 0.48, "z": 2.7 },
    { "x": 0.37, "y": 0.44, "z": 3.1 }
  ]
}
```

注意坐标含义会变（见 4.3）：**有 `introImage` 时 `focus` / `anchor` / `crops` 都是 `intro.jpg` 上的坐标，壁纸上的眼睛位置改写在 `wallpaperFocus`。**

---

## 4. 字段规范（导入器实际行为）

### 4.1 基础字段
| 字段 | 规则 |
|---|---|
| `schemaVersion` | 固定 `1`（其他值整包拒收） |
| `id` | 小写字母、数字、连字符，≤ 48 字符；不要用 `native`；与已有皮肤重名时会自动加 `-2` 后缀 |
| `name` | **必填**，≤ 40 字（导入时还可以在弹窗里改名） |
| `subtitle` ≤ 48 字，`badge` ≤ 16 字，`description` ≤ 180 字 | 超长会被截断 |
| `baseGround` | `"dark"` 或 `"light"`（其他值按 dark 处理） |
| `assets` | 只认 `wallpaper` / `introImage` / `mascotChibi` / `mascotFullbody`（以及旧版 `introPortrait`，有壁纸时开场用不到，不建议提供）；值是包内相对路径字符串 |

### 4.2 `tokens`（必填对象）
- 键名只能是 `--ty-*` 或 `--qw-*`；值必须是非空字符串，不能含 `;` `{` `}` `<` `>` `\`、换行、`/*`、`url(`、`@import`、`expression(`、`javascript:`。
- 下面这些核心色**只能**写 `#RRGGBB` 或 `rgba(r,g,b,a)`（逗号分隔；`hsl()`、颜色英文名、`rgb(r g b / a)` 新语法都会被拒）。**推荐一律用不透明的 `#RRGGBB`**，因为引擎派生各层表面色时会丢掉 alpha：
  `--ty-theme-primary`（强调色/主按钮）、`--ty-background-base`（画布底）、`--ty-background-pc-sidebar`（侧栏）、`--ty-background-card`（卡片/输入框）、`--ty-text-primary`、`--ty-text-secondary`、`--ty-text-caption`，以及可选的 `--ty-background-input`、`--ty-text-on-inverse`、`--ty-color-primary`。
- 另外建议填写 `--ty-text-link`（次强调色）与 `--ty-background-user-query`（用户气泡）。其余侧栏、下拉、工作台、技能广场、Markdown 代码块、独立设置窗等几十个变量都由引擎自动派生，不需要也不建议手写。
- 主按钮上的文字颜色由引擎根据强调色**自动**在 `#101426`（深）和 `#ffffff`（白）之间二选一，`--ty-text-on-inverse` 写了也会被覆盖，所以请直接保证**强调色与其中之一的对比度 ≥ 4.5:1**。
- 明度阶梯：暗色皮 `pc-sidebar` < `base` < `card` < `user-query` 逐级变亮；浅色皮反过来逐级变深或保持纸白，不要糊成一片。

### 4.3 `intro`（可选；不写时导入器会按 dark→porcelain、light→milktea 自动生成）
| 字段 | 规则 |
|---|---|
| `style` | 必须是下列**小写**值之一，否则静默回退成 `porcelain`（dark）/ `milktea`（light）。**开场的底色、线稿与标题颜色由 style 固定，不跟随 `--ty-theme-primary`。先按深浅选组，再在组内挑色调最接近的一种：浅色皮（`baseGround:"light"`）只能用 `breeze` / `milktea` / `ink`（浅底深色标题）；暗色皮只能用 `veil` / `porcelain` / `neon` / `sakura` / `amber`（暗场白字标题）。选错组时标题会看不清，导入器会自动改成同组默认并提示**：`"veil"`（淡紫线稿 + 暖金；暗场光缝劈开 + 显影前「黑场 → 四连闪特写 → 闪白」蓄力，最适合暗色电影感，默认主题帘影流光同款）/ `"breeze"`（靛蓝线稿；风吹水彩铺开，适合浅色水彩）/ `"porcelain"`（鎏金线稿 + 青花蓝；星座勾线 · 青花釉晕开）/ `"milktea"`（香芋紫；拉花流线 · 奶茶旋涡 · 珍珠落下，浅色）/ `"neon"`（青色霓虹；全息扫描 · 切片故障 · 准星锁瞳）/ `"sakura"`（绯粉；落樱风吹显色）/ `"ink"`（墨黑 + 朱砂；飞白勾线 · 墨晕 · 朱砂落印，浅色宣纸）/ `"amber"`（琥珀暖金；灯芯点燃 · 暖光圈） |
| `kicker` | ≤ 64 字符，小号等宽大写字，建议英文 |
| `title` | ≤ 40 字；` · ` 前是大标题（单行巨字，**建议 ≤ 6 个汉字**，太长会超出屏幕），` · ` 后是副标题 |
| `subtitle` | 可选，≤ 40 字，写了会替代 `title` 里 ` · ` 之后的副标题 |
| `line` | ≤ 100 字，一句台词 |
| `focus` | `{x,y}`，0~1，按**表演画面原图**宽高归一化：没有 `introImage` 时是 `wallpaper.jpg` 里角色**两眼瞳孔中心**（不是眉毛或额头）的位置，有 `introImage` 时是 `intro.jpg` 里眼睛的位置。勾线从这里出发、镜头从这里拉远。请根据你实际生成的图来填，不要照抄示例 |
| `anchor` | `{x,y}`，0~1，显影爆发点（灯、扇、杯、帘缝等），坐标系同 `focus` |
| `wallpaperFocus` | `{x,y}`，0~1，**仅在有 `introImage` 时使用**：`wallpaper.jpg` 里眼睛的位置 |
| `bridge` | `"curtain"` 或 `"none"`；只在有 `introImage` 时生效，省略时默认 `"curtain"`（丝绒帘幕扫过转场到壁纸；帘幕默认染成你的强调色，浅色皮会用偏浅的布料色调；不想要转场就写 `"none"` 直接淡入壁纸） |
| `curtainColor` | 可选，`#RRGGBB`，单独指定帘幕颜色（默认用 `--ty-theme-primary`） |
| `titleAlign` | 只能是 `"right"`（标题放右侧，适合人物在左的开场画面）；默认左侧就省略此字段 |
| `crops` | 可选，**必须正好 4 个** `{x,y,z}`（少于 4 个整组丢弃），坐标系同 `focus`，`z` 为放大倍数 1.4~4；顺序由远到近，最后一个就是眼睛。只有 `veil` 的四连闪会用到，省略则自动围绕眼睛取景 |

### 4.4 `defaults`（可选，超出范围会被夹紧；请按你的壁纸明暗来调，不要照抄示例）
`wpOpacity` 0.1~1（壁纸不透明度）· `wpBlur` 0~14（像素）· `surfaceOpacity` 0.45~0.98（毛玻璃卡片不透明度）· `scrimOpacity` 0~1（阅读遮罩）· `wpPosX` 35~100（壁纸水平对齐百分比，主角在右时用 **78~85**）· `radiusStyle` `"sharp"|"balanced"|"soft"` · `mascotMode` `"none"|"chibi"|"fullbody"`（**提供了对应挂件图才设为 chibi / fullbody，否则必须是 none**）· `mascotOpacity` 0.2~1 · `particles` / `clickEffects` / `parallax` 布尔值。

### 4.5 其他
- `particleTheme.type`：`"stardust"|"pearls"|"cyber"|"sakura"|"inkgold"|"embers"`；`colors` 最多 4 个 `#RRGGBB`；`count` 10~48。
- `accentPresets`：最多 6 个 `#RRGGBB`，第一个建议等于 `--ty-theme-primary`。
- `mascotLines`：最多 5 句，每句 ≤ 80 字。
- **整个 skin.json（包括 description、台词）任何位置都不能出现 `url(`、`@import`、`javascript:`、`expression(` 这几个字样**，否则整包拒收。

---

## 5. 对比度目标（导入预览会打分；不达标会标黄警告，请一次做到全部达标）

- 主字 `--ty-text-primary` 对「卡片实际底色」≥ **7.0:1**。卡片实际底色 = `--ty-background-card` 与 `--ty-background-base` 按 `surfaceOpacity` 混合（`card × surfaceOpacity + base × (1 − surfaceOpacity)`）。
- 次字 `--ty-text-secondary` 对 `--ty-background-base` ≥ **4.5:1**。
- 强调色 `--ty-theme-primary` 对 `#101426` 或 `#ffffff`（取较高者）≥ **4.5:1**。
- 对比度按 WCAG 2.x 相对亮度公式计算。

---

## 6. 打包、自检与汇报

1) 在工作目录 `./skin-build/` 下放好 `skin.json` 和 `assets/`，然后打包（任选其一）：

```bash
# macOS / Linux
cd skin-build && rm -f ../<slug>.qwskin.zip && zip -r -X ../<slug>.qwskin.zip skin.json assets && cd ..
```

```bash
# 任意平台（Python 3）
python3 -c "import zipfile,os;z=zipfile.ZipFile('<slug>.qwskin.zip','w',zipfile.ZIP_DEFLATED);[z.write(os.path.join(r,f),os.path.relpath(os.path.join(r,f),'skin-build').replace(os.sep,'/')) for r,_,fs in os.walk('skin-build') for f in fs if not f.startswith('.')];z.close()"
```

2) 打包后运行下面的自检脚本（Python 3，无第三方依赖），**输出 `ALL CHECKS PASSED` 才算完成**，否则按提示修正后重新打包：

```python
import json, sys, zipfile, re
P = sys.argv[1] if len(sys.argv) > 1 else '<slug>.qwskin.zip'
z = zipfile.ZipFile(P); names = [n for n in z.namelist() if not n.endswith('/') and '__MACOSX' not in n and not n.split('/')[-1].startswith('.')]
errs = []
import os
if os.path.getsize(P) > 18 * 1024 * 1024: errs.append('zip > 18MB')
if len(names) > 24: errs.append('文件数 > 24')
roots = {n.split('/')[0] for n in names if '/' in n}
pre = (list(roots)[0] + '/') if len(roots) == 1 and 'skin.json' not in names and list(roots)[0] != 'assets' else ''
raw = z.read(pre + 'skin.json').decode('utf-8')
if re.search(r'url\s*\(|@import|javascript\s*:|expression\s*\(', raw, re.I): errs.append('skin.json 含禁止关键字')
m = json.loads(raw)
if m.get('schemaVersion', 1) not in (1, '1'): errs.append('schemaVersion 必须为 1')
if not str(m.get('name', '')).strip(): errs.append('缺少 name')
t = m.get('tokens')
if not isinstance(t, dict): errs.append('缺少 tokens 对象'); t = {}
HEX = re.compile(r'^#([0-9a-fA-F]{6})$')
CORE = ['--ty-theme-primary','--ty-background-base','--ty-background-pc-sidebar','--ty-background-card','--ty-text-primary','--ty-text-secondary','--ty-text-caption']
for k, v in t.items():
    if not re.match(r'^--(ty|qw)-[a-z0-9-]+$', k, re.I): errs.append('非法 token 键 ' + k)
    if not isinstance(v, str) or re.search(r'[;{}<>\\\r\n]|/\*', v): errs.append('非法 token 值 ' + k)
for k in CORE:
    if k not in t or not HEX.match(t[k]): errs.append('核心色缺失或不是 #RRGGBB: ' + k)
MAG = lambda b: b[:8] == b'\x89PNG\r\n\x1a\n' or b[:3] == b'\xff\xd8\xff' or (b[:4] == b'RIFF' and b[8:12] == b'WEBP')
for slot, path in (m.get('assets') or {}).items():
    if slot not in ('wallpaper','introImage','introPortrait','mascotChibi','mascotFullbody'): errs.append('未知 assets 槽位 ' + slot); continue
    p = path.lstrip('./') if path.startswith('./') else path
    if not re.match(r'^(assets/)?[^/]+\.(png|jpe?g|webp)$', p, re.I): errs.append('非法路径 ' + path); continue
    if pre + p not in names: errs.append('assets 引用了不存在的文件 ' + p); continue
    b = z.read(pre + p)
    if len(b) > 6 * 1024 * 1024: errs.append(p + ' > 6MB')
    if not MAG(b): errs.append(p + ' 不是真实 PNG/JPEG/WebP')
it = m.get('intro') or {}
if it and it.get('style') not in ('veil','breeze','porcelain','milktea','neon','sakura','ink','amber'): errs.append('intro.style 非法')
if it and m.get('baseGround') == 'light' and it.get('style') not in ('breeze','milktea','ink'): errs.append('浅色皮的 intro.style 只能是 breeze / milktea / ink')
if it and m.get('baseGround', 'dark') != 'light' and it.get('style') in ('breeze','milktea','ink'): errs.append('暗色皮的 intro.style 只能是 veil / porcelain / neon / sakura / amber')
if 'crops' in it and len(it['crops']) != 4: errs.append('intro.crops 必须正好 4 个')
if 'introImage' in (m.get('assets') or {}) and 'wallpaperFocus' not in it: errs.append('有 introImage 时请填写 wallpaperFocus')
d = m.get('defaults') or {}
mm = d.get('mascotMode', 'none'); a = m.get('assets') or {}
if (mm == 'chibi' and 'mascotChibi' not in a) or (mm == 'fullbody' and 'mascotFullbody' not in a): errs.append('mascotMode 指向了不存在的挂件')
def lum(h):
    c = [int(h[i:i+2], 16) / 255 for i in (1, 3, 5)]
    c = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
def cr(a, b):
    la, lb = sorted([lum(a), lum(b)], reverse=True); return (la + 0.05) / (lb + 0.05)
def mix(a, b, w):
    return '#' + ''.join('%02x' % round(int(a[i:i+2], 16) * w + int(b[i:i+2], 16) * (1 - w)) for i in (1, 3, 5))
if all(k in t and HEX.match(t[k]) for k in CORE):
    so = max(0.45, min(0.98, float(d.get('surfaceOpacity', 0.82))))
    p1 = cr(t['--ty-text-primary'], mix(t['--ty-background-card'], t['--ty-background-base'], so))
    p2 = cr(t['--ty-text-secondary'], t['--ty-background-base'])
    p3 = max(cr(t['--ty-theme-primary'], '#101426'), cr(t['--ty-theme-primary'], '#ffffff'))
    print('contrast primary %.2f  secondary %.2f  button %.2f' % (p1, p2, p3))
    if p1 < 7: errs.append('主字对比度 < 7.0')
    if p2 < 4.5: errs.append('次字对比度 < 4.5')
    if p3 < 4.5: errs.append('强调色按钮对比度 < 4.5')
print('\n'.join('ERROR: ' + e for e in errs) if errs else 'ALL CHECKS PASSED')
```

3) 汇报格式：
- `.qwskin.zip` 的完整路径与大小；
- 包内文件清单（文件名、像素尺寸、体积）；
- 核心色板（每个 token 的 hex）与自检脚本输出的三项对比度；
- 选用的 `intro.style`，以及 `focus` 等坐标是怎么从图里量出来的。

导入方法：千问里按 `⌘⇧K`（Windows：`Ctrl+Shift+K`）→「皮肤方案」→「自定义与外部皮肤包（DIY）」，把 `.qwskin.zip` 拖进去或点「导入皮肤包」，预览后启用；B 方案点「粘贴 JSON」，**只粘贴 ```json 代码块本身**。

---
本次我想要的千问皮肤主题 / 角色设定 / 本地参考图：
````

</details>

---

## 独立外观设置中心

全部控制项、开场舞台与立绘挂件均采用 **Shadow DOM 隔离渲染**，既会自动语义挂载到千问左下角设置菜单，也提供可拖拽悬浮入口与全局快捷键，不与千问原生样式冲突：

<p align="center">
  <img src="./assets/readme/settings-showcase.jpg" width="100%" alt="Shadow DOM 独立外观与皮肤设置中心界面实拍" />
</p>

| 控制项 / 快捷键 | 说明 |
|---|---|
| **皮肤秒切 & DIY 导入** | 一键切换 7 套内置皮肤或回退原版；支持 AI 提示词复制、`.qwskin.zip` / `skin.json` 拖拽预览导入与导出分享 |
| **全屏开场控制** | 独立开关与频次策略（每次启动 / 每日首次 / 每次刷新），支持随时一键全屏试播 |
| **交互动效开关** | 鼠标点击光波/粒子、背景悬浮粒子与光轨、2.5D 背景轻视差均可逐项开关，尊重系统 `prefers-reduced-motion` |
| **视觉精调 & 对比度守卫** | 实时调节壁纸透明度、毛玻璃、阅读遮罩、构图对齐与强调色，内置 WCAG AA 对比度红线检测 |
| **`⌘⇧K` / `Ctrl+Shift+K`** | 随时呼出或收起「外观与皮肤」独立设置中心 |
| **`⌘⇧0` / `Ctrl+Shift+0`** | **紧急熔断**：一键停用全部换肤效果，瞬间恢复 100% 原版千问 |
| **`Esc`** | 立即跳过正在播放的全屏开场动画 |

---

## 抗升级三层架构

基于实测的千问桌面端 Chromium 内核与 `@ali/qianwen-theme` 语义主题系统构建三层防线，兼顾抗官方升级与日常对话零干扰：

换肤仅限千问桌面主界面和独立设置窗。主界面须带有 `html.qwen-root[data-html-entry="desktop"]` 标记。客户端升级后若识别不到该标记，插件会跳过注入。皮肤通过 `data-qw-ground` 和 CSS 控制明暗，只读取客户端的原生主题，避免双方反复改写主题导致启动卡死。

<p align="center">
  <img src="./assets/readme/architecture-flow.svg" width="100%" alt="千问大小姐换肤插件三层抗升级架构流程图" />
</p>

1. **挂载层零侵入 · 脱离式 CDP 零干扰**：不触碰 `Qianwen.app` / `Qianwen.exe` 签名文件；桌面端采用 **「瞬时注入即断连（Instant Inject & Disconnect）+ 浏览器级 `Target` 事件监听」** 脱离式 CDP 守护（`cdp-daemon.mjs`），**不在主千问页面保留常驻 DevTools 会话**，避免干扰千问日常对话签名接口，仅对独立设置窗按需同步，资产独立常驻 `~/.qianwen-skins/`，不破坏官方客户端更新。
2. **样式层零 Hash 依赖 · 全表面适配**：绝不硬编码 Webpack 编译生成的随机 Hash 类名，统一覆写 `@ali/qianwen-theme` 语义 CSS 变量（`--ty-*`）与语义属性，深度覆盖日常对话、工作台、技能广场、文件面板与独立设置窗的深浅双主题。
3. **控制层三重自愈 + 紧急熔断**：语义挂载原生设置入口 + 左下角独立入口 + 全局快捷键 `⌘⇧K` 三重保障，配合 `cdp-daemon.mjs --status` 实机核验与 `⌘⇧0` 一键回退原版。

> 深入底层原理与皮肤包 Schema 规范，请参阅 [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) 与 [`docs/PLUGIN_CONTRACT.md`](./docs/PLUGIN_CONTRACT.md)。

---

## 开发扩展与本地预览

除了直接导入 `.qwskin.zip`，向仓库贡献第 7 套及更多内置皮肤也**无需改动任何引擎代码**：

1. 在 `skins/` 下新建 `skins/<nn>-<slug>/`，放入 `skin.json`（`schemaVersion: 1`）与 `assets/`（`wallpaper.jpg`、`intro-portrait.png`、`mascot-chibi.png`、`mascot-fullbody.png`）。
2. 确保 `skin.json` 不含 `url(` / `@import` / `javascript:` 等危险关键字，且文字对比度满足 WCAG AA 门禁。
3. 运行零依赖构建、7 项自动化质检与本地同步：

```bash
node scripts/build-extension.mjs
node tests/verify-plugin.mjs
node scripts/install.mjs
```

<details>
<summary><strong>展开查看项目目录结构</strong></summary>

```text
qwen-skin-plugin/
├── SKILL.md                      # 千问 / AI Agent 直读跨平台自动安装与卸载指令
├── AGENTS.md                     # 多 Agent 自动安装与多皮肤扩展约定
├── assets/
│   ├── themes/                   # 主题壁纸与透明立绘素材
│   └── readme/                   # README 实机截图、主视觉展板与抗升级架构 SVG
├── skins/
│   ├── 01-porcelain-starlight/   # 01 青花星穹（暗色旗舰）
│   ├── 02-cloud-milktea/         # 02 云间茶会（浅色护眼 · 奶茶热梗）
│   ├── 03-neon-cyber/            # 03 赛博霓虹（暗色机能）
│   ├── 04-sakura-twilight/       # 04 落樱书阁（暗色暮霞）
│   ├── 05-ink-jade/              # 05 墨韵宣纸（浅色极简）
│   └── 06-amber-atelier/         # 06 暖金夜读（暗色书房）
├── extension/                    # 预构建就绪的 Chromium MV3 扩展包（含皮肤包编解码与 IndexedDB 存储）
├── preview/                      # 本地多套风格交互选型与开场预览工作室
├── scripts/
│   ├── cdp-daemon.mjs            # 零依赖跨平台脱离式 CDP 桌面端注入守护与实机自检引擎
│   ├── install.mjs               # 跨平台零依赖安装与卸载器（macOS / Windows / Linux · Node.js）
│   ├── install.py                # 跨平台零依赖安装与卸载器（macOS / Windows / Linux · Python 3）
│   ├── install.ps1               # Windows 原生 PowerShell 零依赖安装与卸载器
│   ├── install.sh                # macOS / Linux Bash 快捷安装脚本
│   └── build-extension.mjs       # 零依赖多皮肤自动构建打包脚本
├── tests/
│   ├── verify-plugin.mjs         # 契约、WCAG AA、零 Hash、脱离式 CDP 与便携皮肤包质检门禁（7/7）
│   └── e2e-harness.html          # 真实千问 DOM 端到端联调测试页
└── docs/
    ├── ARCHITECTURE.md           # 千问桌面端底层实测与三层抗升级架构文档
    └── PLUGIN_CONTRACT.md        # 声明式皮肤包与运行时接口契约
```

</details>

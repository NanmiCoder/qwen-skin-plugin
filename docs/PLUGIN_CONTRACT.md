# 千问皮肤插件（qwen-skin-plugin）模块契约与目录规范

> 本文档锁定多 Agent 并行开发的共享契约，保证零文件冲突、零接口错位、后续扩展第 2~6 套皮肤无需修改引擎。

## 1. 目录边界与文件所有权

- **Agent A（核心运行时）**：
  - `extension/manifest.json`
  - `extension/background.js`
  - `extension/src/storage.js`
  - `extension/src/mediaRegistry.js`（`__QWEN_SKIN_MEDIA__`：视频登记 / 释放 / 媒体分片 URL 映射）
  - `extension/src/tokenEngine.js`
  - `extension/src/backdropLayer.js`
  - `extension/src/content.js`
  - `extension/popup/popup.html`, `extension/popup/popup.css`, `extension/popup/popup.js`
- **Agent B（设置控制中心 + 原生入口自愈挂载）**：
  - `extension/src/settingsPanel.js`
  - `extension/src/settingsHook.js`
- **Agent C（Skin 01 皮肤包 + 构建脚本 + 安装脚本 + 质检测试 + 文档）**：
  - `skins/01-porcelain-starlight/skin.json` & `skins/01-porcelain-starlight/assets/*`
  - `scripts/build-extension.mjs`
  - `scripts/install.sh`
  - `tests/verify-plugin.mjs`
  - `.gitignore`, `README.md`
- **共享引擎产出（构建脚本自动同步，来源于 Claude Opus 5.5 重构的 `preview/`）**：
  - `extension/src/engines/introEngine.js`
  - `extension/src/engines/ambientEngine.js`
  - `extension/skins/index.json` & `extension/skins/<id>/*`
  - `extension/icons/icon-16.png`, `icon-48.png`, `icon-128.png`

---

## 2. 声明式皮肤包格式（`skins/<id>/skin.json`）

```json
{
  "schemaVersion": 1,
  "id": "porcelain-starlight",
  "order": 1,
  "name": "青花星穹",
  "subtitle": "蓝金国风 · 暗色旗舰",
  "badge": "首套主打",
  "baseGround": "dark",
  "description": "深靛青花星穹 × 鎏金折扇微光，左侧星夜柔和承托文字，千问大小姐优雅执扇陪伴右侧。",
  "assets": {
    "wallpaper": "assets/wallpaper.jpg",
    "introPortrait": "assets/intro-portrait.png",
    "mascotChibi": "assets/mascot-chibi.png",
    "mascotFullbody": "assets/mascot-fullbody.png"
  },
  "intro": {
    "style": "porcelain-starlight",
    "kicker": "LADY QWEN · PORCELAIN STARLIGHT",
    "title": "青花星穹 · 执扇启卷",
    "line": "「千问大小姐已就位，今天想一起完成什么大作呢？」",
    "focus": { "x": 0.686, "y": 0.272 },
    "anchor": { "x": 0.55, "y": 0.42 }
  },
  "defaults": {
    "wpOpacity": 0.86,
    "wpBlur": 0,
    "surfaceOpacity": 0.80,
    "scrimOpacity": 0.72,
    "wpPosX": 82,
    "radiusStyle": "soft",
    "mascotMode": "none",
    "mascotOpacity": 0.90,
    "particles": true,
    "clickEffects": true,
    "parallax": true
  },
  "particleTheme": {
    "type": "stardust",
    "colors": ["#e5b969", "#8eb4ff", "#ffffff"],
    "count": 32
  },
  "tokens": {
    "--ty-theme-primary": "#e5b969",
    "--ty-color-primary": "#e5b969",
    "--ty-text-theme": "#e5b969",
    "--ty-background-base": "#0e1224",
    "--ty-color-bg-base": "#0e1224",
    "--ty-background-primary": "#0e1224",
    "--ty-background-pc-sidebar": "#090c1a",
    "--ty-background-card": "#161e3d",
    "--ty-background-answer-card": "#161e3d",
    "--ty-background-input": "#141c3a",
    "--ty-background-pop": "#151d3a",
    "--ty-background-capsule": "#1a2346",
    "--ty-background-setting": "#11162c",
    "--ty-background-user-query": "#222d5a",
    "--ty-background-button": "#e5b969",
    "--ty-background-button-hover": "#f0ca7f",
    "--ty-background-black-button": "#e5b969",
    "--ty-text-primary": "#f4f6ff",
    "--ty-text-line-base": "#f4f6ff",
    "--ty-color-text-line": "#f4f6ff",
    "--ty-text-secondary": "#c4cee8",
    "--ty-text-caption": "#94a2c7",
    "--ty-text-on-inverse": "#101426",
    "--ty-line-border": "rgba(229, 185, 105, 0.24)",
    "--ty-line-heavier": "rgba(229, 185, 105, 0.44)",
    "--ty-line-theme": "rgba(229, 185, 105, 0.72)",
    "--ty-background-option-on": "rgba(229, 185, 105, 0.16)",
    "--ty-background-tag": "rgba(229, 185, 105, 0.16)",
    "--ty-background-hover": "rgba(123, 163, 255, 0.12)"
  },
  "accentPresets": ["#e5b969", "#7ba3ff", "#9c8cff", "#5cd6d0", "#f4a27e"],
  "mascotLines": [
    "星穹已点亮，需要大小姐帮你写代码吗？",
    "放心交给我吧，千问帮我，事半功倍～",
    "按 ⌘⇧K 可以随时打开皮肤与开场动画设置哦 ✨"
  ]
}
```

### `assets` 槽位

| 槽位 | 类型 | 说明 |
|---|---|---|
| `wallpaper` | 图片（PNG / JPEG / WebP） | 宽屏主题壁纸，推荐 2560×1440；开场最后一帧落在它上面 |
| `introImage` | 图片 | 可选，开场专用画面（配合 `intro.bridge` 帘幕转场到壁纸） |
| `introPortrait` | 图片 | 旧版兜底立绘，仅在没有壁纸时使用 |
| `mascotChibi` / `mascotFullbody` | 透明 PNG | 右下角挂件 |
| `wallpaperVideo` | MP4（H.264） | 可选，**仅内置皮肤**：无缝循环的动态壁纸，必须同时提供 `wallpaper` 作为它的第 0 帧海报 |
| `introVideo` | MP4（H.264） | 可选，**仅内置皮肤**：开场显影段视频，必须同时提供 `introImage` 作为它的第 0 帧海报 |

图片槽位里只能放图片（构建门禁按文件头魔数校验，MP4 写进图片槽位会被拦下）；媒体类型只由槽位名决定，运行时不按扩展名或 MIME 嗅探。

### 动态素材（仅内置皮肤）

- **成对规则**：`wallpaperVideo` ↔ `wallpaper`、`introVideo` ↔ `introImage`。视频槽位不能单独存在，海报与视频像素尺寸必须相同（同一套 `focus` / `anchor` / `crops` / `wallpaperFocus` 坐标同时适用）。
- **海报 = 第 0 帧**：海报必须由 `node scripts/encode-motion.mjs` 从**编码后的**视频第 0 帧导出（bt709 限定范围 → JPEG bt601 全范围的正确色彩矩阵），并写入 `assets/motion.lock.json`：`{ "<视频槽位>": { "video": sha256, "poster": sha256, "frame": 0, "tool": 1 } }`。构建与质检只比对 sha256（不依赖 ffmpeg），手动替换其中任何一个文件都会失败。
  - `encode <源视频> --slot wallpaper|intro --out-dir skins/<id>/assets`：2-pass 重编码，并自动导出海报、重算 lock
  - `poster <视频> --slot wallpaper|intro`：只导出海报
  - `lock <皮肤目录>`：只重算 lock
  - 取景重构（缩放、移位、延展背景）是一次性美术处理，在 encode 之前单独完成。
- **编码规格**：H.264 High（`avc1`，8bit 4:2:0）、**限定范围** + bt709（SPS VUI 与容器 `colr` 都标注 primaries / transfer / matrix = bt709）、≤ 2560×1440、单 GOP（`stss` 只有第 0 帧一个关键帧）、`+faststart`（moov 在 mdat 之前）、无音轨、首尾帧可无缝循环；门禁解析 avcC/SPS、colr、stss 逐项校验，全范围（yuvj）或非 bt709 矩阵直接拒绝；体积 `wallpaperVideo` ≤ 4 MB、`introVideo` ≤ 2 MB（参考：壁纸 2560×1440 3 Mbps、开场 1920×1080 2.5 Mbps）。不使用 HEVC（Chromium 无软件兜底）或全范围 yuvj420p。
- **交付**：海报照常内联在主注入包里，刷新时壁纸同步出现；视频不进主包，由守护进程在主包之后通过同一条短连接注入「媒体分片」，在页面里转成 `blob:` URL（`__QWEN_SKIN_MEDIA__.urls`）后派发 `qw-skin-media-ready`。独立设置窗口不注入媒体分片。分片未到或失败时整套皮肤退化为静态海报。
- **运行时语义**：
  - 背景视频叠在海报之上，真正开始播放后才淡入；视频出错、被关闭或不满足条件时回到海报。
  - 开场期间背景视频停在第 0 帧（= 海报 = 开场落点），交接淡出结束后才从 0 起播。
  - 开场视频在显影（reveal）时从第 0 帧起播一次、跟随 `timeScale` 调速、播完停在最后一帧，帘幕完全遮住后立即释放；到点击闪光（glint）仍未就绪则整场使用海报。勾线、残影、四连闪都基于海报（第 0 帧）。
  - `prefers-reduced-motion`、设置项 `motionWallpaperEnabled: false`、壁纸模糊 ≥ 6px 时不创建播放器（已有的会释放解码器）；页面隐藏时暂停，可见后继续；窗口失焦不暂停。
  - 掉帧看门狗：每 10s 采样 `getVideoPlaybackQuality()`，连续两个窗口掉帧率 > 15% 时本会话改用海报。
  - 关闭皮肤 / 切原版 / `⌘⇧0` / 实时卸载都会释放解码器（`pause` → 移除 `src` → `load()`）并在卸载时 revoke 全部 `blob:` URL。
- **便携皮肤包（`.qwskin.zip`）忽略这两个槽位**：导入时只认图片槽位，导出内置皮肤时只带海报图片，得到一个完整可用的静态皮肤包。

### `intro` 字段（开场 v2 ·「终帧即壁纸」）

| 字段 | 说明 |
|---|---|
| `style` | 开场签名手法（线稿与标题颜色由 style 固定）：`veil`（淡紫 + 暖金，暗场光缝 + 蓄力四连闪，默认主题）/ `breeze`（靛蓝，风吹水彩）/ `porcelain`（星座勾线 · 青花釉）/ `milktea`（拉花 · 奶茶旋涡 · 珍珠）/ `neon`（全息扫描 · 切片故障 · 准星）/ `sakura`（落樱风显色）/ `ink`（飞白 · 墨晕 · 朱印）/ `amber`（灯芯点燃 · 暖光圈）；也接受完整皮肤 ID 别名 |
| `kicker` / `title` / `line` / `subtitle` | 落款文案；`title` 中 `·` 之后的部分作为副标题（`subtitle` 可单独覆盖） |
| `focus` | 可选，表演画面原图中大小姐**眼睛**的位置（0~1 归一化），勾线从这里出发、镜头从这里拉远 |
| `anchor` | 可选，显影爆发点（折扇 / 奶茶杯 / 台灯，0~1 归一化） |
| `bridge` | 有 `assets.introImage` 时生效：`curtain`（默认，帘幕扫过转场到壁纸）/ `none` |
| `titleAlign` | `right` 时标题放右侧 |
| `wallpaperFocus` | 有 `introImage` 时，壁纸原图中眼睛的位置（此时 `focus` / `anchor` / `crops` 都按开场画面取坐标） |
| `crops` | 正好 4 个 `{x,y,z}`（z 为 1.4~4 倍），`veil` 蓄力四连闪的特写位置，由远到近 |

没有 `assets.introImage` 时，开场直接演出 `assets.wallpaper`，并按壁纸层相同的 `inset: -4%`、`object-position: wpPosX% 38%`、`wpOpacity` 取景，因此最后一帧与壁纸逐像素对齐；有 `introImage` 时先在开场画面上演出，再按 `bridge` 转场到壁纸。`introPortrait` 仅在皮肤没有壁纸时作为旧版兜底。

构建后，`extension/skins/index.json` 的结构为：
```json
{
  "version": 1,
  "defaultSkinId": "velvet-veil",
  "skins": [
    { ...full skin manifest with asset paths prefixed by "skins/01-porcelain-starlight/"... }
  ]
}
```

---

## 3. 持久化设置契约（`chrome.storage.local` 键名：`qwSkinSettings`）

```js
const DEFAULT_SETTINGS = {
  enabled: true,                  // 皮肤总开关（关闭即一键回退原版千问）
  activeSkinId: 'porcelain-starlight', // 或 'native'
  introEnabled: true,             // 打开千问时播放全屏开场动画
  introFrequency: 'session',      // 'session'（每次启动千问播放一次）| 'daily'（每日首次）| 'always'（每次刷新）
  clickEffects: true,             // 点击鼠标粒子/光波反馈动效（可独立开关！）
  particlesEnabled: true,         // 环境悬浮粒子与光标拖尾（可独立开关！）
  parallaxEnabled: true,          // 2.5D 背景视差与轻呼吸（可独立开关！）
  motionWallpaperEnabled: true,   // 动态壁纸：带 wallpaperVideo / introVideo 的皮肤播放循环背景与开场视频；关闭后使用静态海报
  showEntryButton: true,          // 是否在千问界面内显示换肤设置入口按钮
  perSkinOverrides: {}            // { [skinId]: { wpOpacity, wpBlur, surfaceOpacity, scrimOpacity, wpPosX, radiusStyle, mascotMode, mascotOpacity, accent } }
};
```

---

## 4. Content Script 内部运行时接口（`globalThis.__QWEN_SKIN_RUNTIME__`）

由 `extension/src/content.js` 初始化并挂载到 `globalThis.__QWEN_SKIN_RUNTIME__`，供 `settingsPanel.js` 与 `settingsHook.js` 调用：

- `getCatalog()` -> `Array<SkinManifest>`（包含所有已打包皮肤 + 虚拟 `native` 原版千问条目）
- `getSettings()` -> `Settings`
- `getEffectiveTuning(skin)` -> 合并 `skin.defaults` 与 `perSkinOverrides[skin.id]`
- `updateSettings(partial)` -> `Promise<Settings>`（持久化并实时生效）
- `setSkinOverride(skinId, key, value)` -> `Promise<Settings>`
- `resetSkinOverrides(skinId)` -> `Promise<Settings>`
- `playIntro(skinId?)` -> `void`（立即在全屏 100vw × 100vh 播放该皮肤的「终帧即壁纸」五拍开场：勾线 → 显影 → 点睛 → 主界面分层浮现）
- `openSettings()` / `closeSettings()` / `toggleSettings()` -> `void`
- `emergencyDisable()` -> `Promise<void>`（`⌘⇧0` 一键关闭皮肤回退原版，防极端改版卡死）
- `subscribe(listener)` -> `() => void`
- `computeContrast(skin, tuning)` -> `{ primary: number, secondary: number, button: number }`
- `exportSkinJson(skinId)` -> `string`
- `resolveAssetUrl(path)` -> `string`（安全封装 `chrome.runtime.getURL`，非扩展预览环境自动降级为相对路径）

---

## 5. 抗升级铁律（所有模块必须遵守）

1. **禁止依赖 Webpack Hash 类名**（如 `.panel-_BNGIL`、`.sidebar-Ab3xZ` 等）。
2. **样式覆盖只依赖 `@ali/qianwen-theme` 语义变量（`--ty-*`）与标准 HTML/ARIA/语义属性**（`html.qwen-root`, `[data-theme]`, `textarea`, `[role="textbox"]`, `aside`, `nav`）。
3. **所有插件自绘 UI（全屏开场层、设置中心弹窗、右下角立绘挂件）全部使用 Shadow DOM 隔离**，不污染千问 DOM，也不受千问样式变更影响。
4. **所有挂载点（用户区按钮、弹出菜单注入）具备 MutationObserver 节流监听 + 重复挂载幂等保护 + 找不到挂载点时优雅降级为 `⌘⇧K` 与可拖拽极简悬浮徽章**。
5. **扩展内 Canvas 采样图片必须设置 `img.crossOrigin = 'anonymous'` 且所有图片列在 `manifest.json` 的 `web_accessible_resources` 中**，确保在 `https://www.qianwen.com` 上 `getImageData()` 永不跨域报错。

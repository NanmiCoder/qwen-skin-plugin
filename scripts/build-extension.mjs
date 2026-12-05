#!/usr/bin/env node
/**
 * qwen-skin-plugin · 零依赖构建脚本（Node.js ESM）
 *
 * 功能：
 *  1. 扫描 skins/<dir>/skin.json（按 order 排序），校验契约字段、安全禁词与 WCAG AA 对比度，
 *     以及素材类型门禁（图片槽位必须是图片；wallpaperVideo / introVideo 的编码、体积、海报成对与 motion.lock.json）
 *  2. 复制皮肤包资产至 extension/skins/<dir>/ 并生成 extension/skins/index.json
 *  3. 同步 preview/introEngine.js 与 preview/ambientEngine.js 至 extension/src/engines/
 *     （同步时自动保证 introEngine 具备 crossOrigin='anonymous' 与完整皮肤 ID 别名兼容）
 *  4. 基于 assets/themes/mascot-chibi.png 生成高清方形扩展图标（16 / 48 / 128）
 *  5. 输出清晰构建报告（皮肤列表、包体积、WCAG 对比度评分）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { checkSkinMedia, MOTION_LOCK_FILE } from './lib/media-probe.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SKINS_SRC_DIR = path.join(ROOT, 'skins');
const PREVIEW_DIR = path.join(ROOT, 'preview');
const EXT_DIR = path.join(ROOT, 'extension');
const EXT_SKINS_DIR = path.join(EXT_DIR, 'skins');
const EXT_ENGINES_DIR = path.join(EXT_DIR, 'src', 'engines');
const EXT_ICONS_DIR = path.join(EXT_DIR, 'icons');

const FORBIDDEN_PATTERNS = [
  { label: 'url(', regex: /url\s*\(/i },
  { label: '@import', regex: /@import\b/i },
  { label: 'javascript:', regex: /javascript\s*:/i }
];

const WCAG_RULES = [
  {
    key: 'primary',
    label: '--ty-text-primary / --ty-background-card',
    fg: '--ty-text-primary',
    bg: '--ty-background-card',
    min: 7.0
  },
  {
    key: 'secondary',
    label: '--ty-text-secondary / --ty-background-base',
    fg: '--ty-text-secondary',
    bg: '--ty-background-base',
    min: 4.5
  },
  {
    key: 'button',
    label: '--ty-text-on-inverse / --ty-theme-primary',
    fg: '--ty-text-on-inverse',
    bg: '--ty-theme-primary',
    min: 4.5
  }
];

/* --------------------------------------------------------------------------
 * Color & WCAG AA contrast utilities
 * -------------------------------------------------------------------------- */
function parseColor(input) {
  if (typeof input !== 'string') return null;
  const str = input.trim();

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(str);
  if (hexMatch) {
    let hex = hexMatch[1];
    if (hex.length === 3) {
      hex = hex.split('').map(c => c + c).join('');
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return [r, g, b, a];
  }

  const rgbMatch = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(str);
  if (rgbMatch) {
    return [
      Number(rgbMatch[1]),
      Number(rgbMatch[2]),
      Number(rgbMatch[3]),
      rgbMatch[4] === undefined ? 1 : Number(rgbMatch[4])
    ];
  }

  return null;
}

function compositeOver(fg, bg) {
  const a = fg[3];
  if (a >= 0.999) return [fg[0], fg[1], fg[2]];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a)
  ];
}

function relativeLuminance([r, g, b]) {
  const linear = v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(fgStr, bgStr) {
  const fg = parseColor(fgStr);
  const bg = parseColor(bgStr);
  if (!fg || !bg) return null;
  const fgRgb = compositeOver(fg, bg);
  const l1 = relativeLuminance(fgRgb);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function dirSize(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

/* --------------------------------------------------------------------------
 * Skin discovery, validation & bundling
 * -------------------------------------------------------------------------- */
function validateSkin(dirName, skinDir, rawText, manifest) {
  const errors = [];
  const label = `skins/${dirName}/skin.json`;

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`${label}: 顶层必须是 JSON 对象`);
  }

  for (const { label: patLabel, regex } of FORBIDDEN_PATTERNS) {
    if (regex.test(rawText)) {
      errors.push(`包含禁止的安全关键字 "${patLabel}"`);
    }
  }

  if (manifest.schemaVersion !== 1) {
    errors.push(`schemaVersion 必须为 1，实际为 ${JSON.stringify(manifest.schemaVersion)}`);
  }

  for (const field of ['id', 'name', 'subtitle', 'badge', 'description']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
      errors.push(`缺少非空字符串字段 "${field}"`);
    }
  }

  if (typeof manifest.order !== 'number' || !Number.isFinite(manifest.order)) {
    errors.push('缺少数值型字段 "order"');
  }

  if (!['dark', 'light'].includes(manifest.baseGround)) {
    errors.push(`baseGround 必须为 "dark" 或 "light"，实际为 ${JSON.stringify(manifest.baseGround)}`);
  }

  // Assets check
  if (!manifest.assets || typeof manifest.assets !== 'object') {
    errors.push('缺少 assets 对象');
  } else {
    for (const [assetKey, relPath] of Object.entries(manifest.assets)) {
      if (typeof relPath !== 'string' || !relPath.trim()) {
        errors.push(`assets.${assetKey} 必须是非空相对路径`);
        continue;
      }
      const normalized = relPath.replace(/^\/+/, '');
      const resolved = path.resolve(skinDir, normalized);
      if (!resolved.startsWith(skinDir + path.sep)) {
        errors.push(`assets.${assetKey} 存在越界路径: ${relPath}`);
        continue;
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        errors.push(`assets.${assetKey} 指向的本地文件不存在: ${relPath}`);
      } else if (fs.statSync(resolved).size === 0) {
        errors.push(`assets.${assetKey} 文件为空: ${relPath}`);
      }
    }
  }

  // Media type gate: image slots must be real images, motion slots must be compliant H.264 MP4 paired with a
  // frame-0 poster whose sha256 is pinned in assets/motion.lock.json (see scripts/encode-motion.mjs)
  if (errors.length === 0 && manifest.assets && typeof manifest.assets === 'object') {
    errors.push(...checkSkinMedia(skinDir, manifest.assets).errors);
  }

  // Intro / defaults / particleTheme / arrays
  if (!manifest.intro || typeof manifest.intro !== 'object' || typeof manifest.intro.style !== 'string') {
    errors.push('缺少有效的 intro 配置（需含 intro.style）');
  }
  if (!manifest.defaults || typeof manifest.defaults !== 'object') {
    errors.push('缺少 defaults 配置对象');
  }
  if (!manifest.particleTheme || typeof manifest.particleTheme !== 'object') {
    errors.push('缺少 particleTheme 配置对象');
  }
  if (!Array.isArray(manifest.accentPresets) || manifest.accentPresets.length === 0) {
    errors.push('accentPresets 必须是非空颜色数组');
  }
  if (!Array.isArray(manifest.mascotLines) || manifest.mascotLines.length === 0) {
    errors.push('mascotLines 必须是非空台词数组');
  }

  // Tokens + WCAG AA contrast
  const scores = {};
  if (!manifest.tokens || typeof manifest.tokens !== 'object') {
    errors.push('缺少 tokens 映射表');
  } else {
    for (const [tokenName, tokenVal] of Object.entries(manifest.tokens)) {
      if (!tokenName.startsWith('--ty-') && !tokenName.startsWith('--qw-')) {
        errors.push(`不合法的 Token 键名（必须以 --ty- 或 --qw- 开头）: ${tokenName}`);
      }
      if (typeof tokenVal !== 'string' || !tokenVal.trim()) {
        errors.push(`Token "${tokenName}" 的值必须为非空字符串`);
      }
    }

    for (const rule of WCAG_RULES) {
      const fg = manifest.tokens[rule.fg];
      const bg = manifest.tokens[rule.bg];
      const ratio = contrastRatio(fg, bg);
      if (ratio === null) {
        errors.push(`WCAG 校验失败：无法解析 ${rule.label} (${fg} / ${bg})`);
      } else {
        scores[rule.key] = Number(ratio.toFixed(2));
        if (ratio < rule.min) {
          errors.push(`WCAG 对比度不达标：${rule.label} = ${ratio.toFixed(2)}:1（要求 >= ${rule.min}:1）`);
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`${label} 校验失败：\n  - ${errors.join('\n  - ')}`);
  }

  return scores;
}

function buildSkins() {
  if (!fs.existsSync(SKINS_SRC_DIR)) {
    throw new Error(`未找到皮肤源目录: ${SKINS_SRC_DIR}`);
  }

  const entries = fs.readdirSync(SKINS_SRC_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  const packs = [];
  const seenIds = new Set();

  for (const entry of entries) {
    const skinDir = path.join(SKINS_SRC_DIR, entry.name);
    const jsonPath = path.join(skinDir, 'skin.json');
    if (!fs.existsSync(jsonPath)) continue;

    const rawText = fs.readFileSync(jsonPath, 'utf8');
    let manifest;
    try {
      manifest = JSON.parse(rawText);
    } catch (err) {
      throw new Error(`skins/${entry.name}/skin.json 解析 JSON 失败: ${err.message}`);
    }

    const scores = validateSkin(entry.name, skinDir, rawText, manifest);
    if (seenIds.has(manifest.id)) {
      throw new Error(`发现重复的皮肤 id: "${manifest.id}"（目录 skins/${entry.name}）`);
    }
    seenIds.add(manifest.id);

    packs.push({
      dirName: entry.name,
      skinDir,
      manifest,
      scores
    });
  }

  if (packs.length === 0) {
    throw new Error(`skins/ 目录下未发现任何有效的皮肤包（需包含 skin.json）`);
  }

  packs.sort((a, b) => (a.manifest.order - b.manifest.order) || a.dirName.localeCompare(b.dirName));

  // Recreate extension/skins cleanly so deleted/renamed packs don't leave stale files
  fs.mkdirSync(EXT_SKINS_DIR, { recursive: true });
  for (const existing of fs.readdirSync(EXT_SKINS_DIR)) {
    fs.rmSync(path.join(EXT_SKINS_DIR, existing), { recursive: true, force: true });
  }

  const indexSkins = [];
  const summary = [];

  for (const pack of packs) {
    const destSkinDir = path.join(EXT_SKINS_DIR, pack.dirName);
    fs.mkdirSync(destSkinDir, { recursive: true });

    // Copy skin.json
    fs.copyFileSync(
      path.join(pack.skinDir, 'skin.json'),
      path.join(destSkinDir, 'skin.json')
    );

    // Copy all referenced assets & rewrite extension-relative paths
    const resolvedAssets = {};
    let assetBytes = 0;
    let assetCount = 0;

    for (const [assetKey, relPath] of Object.entries(pack.manifest.assets)) {
      const cleanRel = relPath.replace(/^\.?\//, '').split(path.sep).join('/');
      const srcAsset = path.join(pack.skinDir, cleanRel);
      const dstAsset = path.join(destSkinDir, cleanRel);
      fs.mkdirSync(path.dirname(dstAsset), { recursive: true });
      fs.copyFileSync(srcAsset, dstAsset);
      assetBytes += fs.statSync(dstAsset).size;
      assetCount += 1;
      resolvedAssets[assetKey] = `skins/${pack.dirName}/${cleanRel}`;
    }

    // Motion lock travels with the packed assets so the bundled copy stays verifiable
    const lockSrc = path.join(pack.skinDir, 'assets', MOTION_LOCK_FILE);
    if (fs.existsSync(lockSrc)) {
      fs.mkdirSync(path.join(destSkinDir, 'assets'), { recursive: true });
      fs.copyFileSync(lockSrc, path.join(destSkinDir, 'assets', MOTION_LOCK_FILE));
    }

    indexSkins.push({
      ...pack.manifest,
      assets: resolvedAssets
    });

    summary.push({
      dirName: pack.dirName,
      id: pack.manifest.id,
      order: pack.manifest.order,
      name: pack.manifest.name,
      baseGround: pack.manifest.baseGround,
      assetCount,
      assetBytes,
      scores: pack.scores
    });
  }

  const indexPayload = {
    version: 1,
    defaultSkinId: indexSkins[0].id,
    skins: indexSkins
  };

  fs.writeFileSync(
    path.join(EXT_SKINS_DIR, 'index.json'),
    JSON.stringify(indexPayload, null, 2) + '\n',
    'utf8'
  );

  return summary;
}

/* --------------------------------------------------------------------------
 * Engine sync (preview/ -> extension/src/engines/)
 * -------------------------------------------------------------------------- */
function patchIntroEngineForExtension(code) {
  let out = code;

  // 1. Contract Section 5 Rule 5: enforce crossOrigin = 'anonymous' before im.src
  if (!/\.crossOrigin\s*=\s*['"]anonymous['"]/.test(out)) {
    const replaced = out.replace(
      /(const\s+im\s*=\s*new\s+Image\(\)\s*;)/,
      `$1\n        im.crossOrigin = 'anonymous';`
    );
    if (replaced !== out) {
      out = replaced;
    }
  }

  // 2. Allow full skin IDs (e.g. "porcelain-starlight") in addition to short style keys ("porcelain")
  if (!out.includes('__QW_STYLE_ALIAS__')) {
    const aliasSnippet = `const __QW_STYLE_ALIAS__ = { 'porcelain-starlight': 'porcelain', 'cloud-milktea': 'milktea', 'neon-cyber': 'neon', 'sakura-twilight': 'sakura', 'ink-jade': 'ink', 'amber-atelier': 'amber' };
    const requestedStyle = __QW_STYLE_ALIAS__[cfg.style] || cfg.style;
    const styleKey = STYLES[requestedStyle] ? requestedStyle : 'porcelain';`;
    out = out.replace(
      /const\s+styleKey\s*=\s*STYLES\[cfg\.style\]\s*\?\s*cfg\.style\s*:\s*'porcelain'\s*;/,
      aliasSnippet
    );
  }

  return out;
}

function syncEngines() {
  fs.mkdirSync(EXT_ENGINES_DIR, { recursive: true });
  const results = [];

  const files = [
    { name: 'introEngine.js', transform: patchIntroEngineForExtension },
    { name: 'ambientEngine.js', transform: code => code }
  ];

  for (const { name, transform } of files) {
    const src = path.join(PREVIEW_DIR, name);
    const dst = path.join(EXT_ENGINES_DIR, name);
    if (!fs.existsSync(src)) {
      results.push({ name, status: 'skipped (source not found)', bytes: 0 });
      continue;
    }
    const content = transform(fs.readFileSync(src, 'utf8'));
    fs.writeFileSync(dst, content, 'utf8');
    // Verify syntax immediately
    execFileSync(process.execPath, ['--check', dst], { stdio: 'pipe' });
    results.push({ name, status: 'synced', bytes: Buffer.byteLength(content, 'utf8') });
  }

  return results;
}

/* --------------------------------------------------------------------------
 * Extension icon generation (16 / 48 / 128 PNG)
 * -------------------------------------------------------------------------- */
function generateIcons() {
  fs.mkdirSync(EXT_ICONS_DIR, { recursive: true });
  const sizes = [16, 48, 128];
  const outputs = sizes.map(s => path.join(EXT_ICONS_DIR, `icon-${s}.png`));

  const candidates = [
    path.join(ROOT, 'assets', 'themes', 'mascot-chibi.png'),
    path.join(SKINS_SRC_DIR, '01-porcelain-starlight', 'assets', 'mascot-chibi.png')
  ];
  const sourceIcon = candidates.find(p => fs.existsSync(p));

  if (!sourceIcon) {
    if (outputs.every(p => fs.existsSync(p))) {
      return { status: 'kept existing (source missing)', files: outputs };
    }
    throw new Error('找不到用于生成扩展图标的源图 assets/themes/mascot-chibi.png');
  }

  // Strategy 1: Python 3 + Pillow (renders crisp porcelain-starlight circular/squircle badge)
  const pyScript = `
import os, sys
from PIL import Image, ImageDraw, ImageFilter

src_path = sys.argv[1]
out_dir = sys.argv[2]
sizes = [16, 48, 128]

# Render at high 512px master resolution, then Lanczos downsample for razor-sharp icons
MASTER = 512
canvas = Image.new("RGBA", (MASTER, MASTER), (0, 0, 0, 0))

# 1. Rounded-square deep porcelain-indigo backdrop with subtle inner glow
mask = Image.new("L", (MASTER, MASTER), 0)
md = ImageDraw.Draw(mask)
radius = int(MASTER * 0.22)
md.rounded_rectangle([8, 8, MASTER - 9, MASTER - 9], radius=radius, fill=255)

bg = Image.new("RGBA", (MASTER, MASTER), (14, 18, 36, 255))
bg_draw = ImageDraw.Draw(bg)
# Soft radial glow behind character
glow = Image.new("RGBA", (MASTER, MASTER), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse([64, 40, MASTER - 64, MASTER - 80], fill=(42, 62, 132, 210))
gd.ellipse([128, 96, MASTER - 128, MASTER - 140], fill=(123, 163, 255, 95))
glow = glow.filter(ImageFilter.GaussianBlur(radius=56))
bg = Image.alpha_composite(bg, glow)

# 2. Crop upper portrait of chibi mascot (beret + face + bow + shoulders)
chibi = Image.open(src_path).convert("RGBA")
cw, ch = chibi.size
crop_h = min(ch, int(cw * 0.96))
head = chibi.crop((0, 0, cw, crop_h))
target_w = int(MASTER * 0.94)
target_h = int(target_w * (head.height / head.width))
head = head.resize((target_w, target_h), Image.Resampling.LANCZOS)

paste_x = (MASTER - target_w) // 2
paste_y = int(MASTER * 0.05)
bg.alpha_composite(head, (paste_x, paste_y))

# Apply rounded square mask
canvas.paste(bg, (0, 0), mask)

# 3. Crisp porcelain-gold outer frame ring
ring = Image.new("RGBA", (MASTER, MASTER), (0, 0, 0, 0))
rd = ImageDraw.Draw(ring)
rd.rounded_rectangle([12, 12, MASTER - 13, MASTER - 13], radius=radius - 3, outline=(229, 185, 105, 235), width=14)
canvas = Image.alpha_composite(canvas, ring)

for s in sizes:
    resized = canvas.resize((s, s), Image.Resampling.LANCZOS)
    out_path = os.path.join(out_dir, f"icon-{s}.png")
    resized.save(out_path, format="PNG", optimize=True)
`;

  try {
    execFileSync('python3', ['-c', pyScript, sourceIcon, EXT_ICONS_DIR], { stdio: 'pipe' });
    return { status: 'generated (Pillow)', files: outputs };
  } catch {
    // Fallback to macOS sips
  }

  const tmpSquare = path.join(EXT_ICONS_DIR, '.tmp-icon-square.png');
  try {
    fs.copyFileSync(sourceIcon, tmpSquare);
    // Read pixel width for square upper crop
    const info = execFileSync('sips', ['-g', 'pixelWidth', tmpSquare], { encoding: 'utf8' });
    const widthMatch = /pixelWidth:\s*(\d+)/.exec(info);
    const w = widthMatch ? Number(widthMatch[1]) : 512;
    execFileSync('sips', ['--cropToHeightWidth', String(w), String(w), '--cropOffset', '0', '0', tmpSquare], { stdio: 'pipe' });
    for (const s of sizes) {
      const outPath = path.join(EXT_ICONS_DIR, `icon-${s}.png`);
      execFileSync('sips', ['-z', String(s), String(s), tmpSquare, '--out', outPath], { stdio: 'pipe' });
    }
    return { status: 'generated (sips)', files: outputs };
  } catch {
    if (outputs.every(p => fs.existsSync(p))) {
      return { status: 'kept existing (no Pillow/sips available)', files: outputs };
    }
    throw new Error('生成扩展图标失败：需要 python3+Pillow 或 macOS sips');
  } finally {
    fs.rmSync(tmpSquare, { force: true });
  }
}

/* --------------------------------------------------------------------------
 * Main
 * -------------------------------------------------------------------------- */
function main() {
  const startMs = Date.now();
  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log('║        qwen-skin-plugin · Extension Build Pipeline          ║');
  console.log('╚══════════════════════════════════════════════════════════════╝\n');

  const skinSummary = buildSkins();
  const engineSummary = syncEngines();
  const iconSummary = generateIcons();

  console.log(`1) 皮肤包打包完成（共 ${skinSummary.length} 套，输出至 extension/skins/index.json）：`);
  for (const s of skinSummary) {
    console.log(
      `   • [#${String(s.order).padStart(2, '0')}] ${s.name} (${s.id}, ${s.baseGround}) — ${s.assetCount} 个资产 (${formatBytes(s.assetBytes)})`
    );
    console.log(
      `     WCAG AA 对比度: 主字/卡片 ${s.scores.primary}:1 (≥7.0) | 次字/底色 ${s.scores.secondary}:1 (≥4.5) | 按钮反白 ${s.scores.button}:1 (≥4.5)  ✓`
    );
  }

  console.log('\n2) 共享动效引擎同步（preview/ -> extension/src/engines/）：');
  for (const e of engineSummary) {
    const sz = e.bytes ? ` (${formatBytes(e.bytes)})` : '';
    console.log(`   • ${e.name}: ${e.status}${sz}`);
  }

  console.log(`\n3) 扩展图标（extension/icons/）：${iconSummary.status}`);
  for (const file of iconSummary.files) {
    const rel = path.relative(ROOT, file);
    const sz = fs.existsSync(file) ? formatBytes(fs.statSync(file).size) : 'missing';
    console.log(`   • ${rel} (${sz})`);
  }

  const skinsBytes = dirSize(EXT_SKINS_DIR);
  const totalBytes = dirSize(EXT_DIR);
  const elapsed = Date.now() - startMs;

  console.log('\n────────────────────────────────────────────────────────────────');
  console.log(`构建完成 (${elapsed} ms) | 皮肤包总计: ${formatBytes(skinsBytes)} | extension/ 总大小: ${formatBytes(totalBytes)}`);
  console.log('────────────────────────────────────────────────────────────────\n');
}

try {
  main();
} catch (err) {
  console.error(`\n[BUILD FAILED] ${err.message}\n`);
  process.exit(1);
}

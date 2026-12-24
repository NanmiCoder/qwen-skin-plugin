#!/usr/bin/env node
/**
 * qwen-skin-plugin · 自动化质量门禁（零依赖 Node.js ESM）
 *
 * 检查项：
 *  1. extension/manifest.json 合规性（MV3、必填字段、引用文件与 PNG 图标存在性）
 *  2. extension/ 下所有 .js/.mjs 文件通过 `node --check` 语法校验
 *  3. skins/<dir>/skin.json 契约校验（schemaVersion:1、资产存在、零禁词、WCAG AA 对比度红线）
 *  4. 抗升级回归扫描：确认 extension/src/ 中零脆弱 Webpack/CSS-Module Hash 类名选择器，
 *     且 introEngine.js 已启用 crossOrigin = 'anonymous'
 *  5. extension/skins/index.json 完整性与全部打包资产文件存在性校验
 *  6. CDP 守护引擎（注入包 / 媒体分片 / 签名安全 / 卸载）
 *  7. 便携皮肤包编解码与安全（含：视频槽位不进便携包、mp4 冒充图片被拒）
 *  动态素材（wallpaperVideo / introVideo）的类型、编码、海报成对与 motion.lock.json 校验并入第 3、5 项。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { checkSkinMedia, detectImageKind, probeMp4, VIDEO_SLOTS } from '../scripts/lib/media-probe.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const EXT_DIR = path.join(ROOT, 'extension');
const EXT_SRC_DIR = path.join(EXT_DIR, 'src');
const SKINS_SRC_DIR = path.join(ROOT, 'skins');
const EXT_SKINS_INDEX = path.join(EXT_DIR, 'skins', 'index.json');

const FORBIDDEN_PATTERNS = [
  { label: 'url(', regex: /url\s*\(/i },
  { label: '@import', regex: /@import\b/i },
  { label: 'javascript:', regex: /javascript\s*:/i }
];

const WCAG_RULES = [
  { key: 'primary', label: '--ty-text-primary vs --ty-background-card', fg: '--ty-text-primary', bg: '--ty-background-card', min: 7.0 },
  { key: 'secondary', label: '--ty-text-secondary vs --ty-background-base', fg: '--ty-text-secondary', bg: '--ty-background-base', min: 4.5 },
  { key: 'button', label: '--ty-text-on-inverse vs --ty-theme-primary', fg: '--ty-text-on-inverse', bg: '--ty-theme-primary', min: 4.5 }
];

const TINY_MP4 = path.join(ROOT, 'tests', 'fixtures', 'tiny-loop.mp4');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const results = [];

function record(name, ok, details = []) {
  results.push({ name, ok, details });
  const icon = ok ? '✓' : '✗';
  console.log(`${icon} ${name}`);
  for (const line of details) {
    console.log(`    ${line}`);
  }
}

/* --------------------------------------------------------------------------
 * Utilities
 * -------------------------------------------------------------------------- */
function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, predicate, out);
    else if (entry.isFile() && predicate(full)) out.push(full);
  }
  return out;
}

function parseColor(input) {
  if (typeof input !== 'string') return null;
  const str = input.trim();
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(str);
  if (hexMatch) {
    let hex = hexMatch[1];
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
    ];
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

function contrastRatio(fgStr, bgStr) {
  const fg = parseColor(fgStr);
  const bg = parseColor(bgStr);
  if (!fg || !bg) return null;
  const a = fg[3];
  const fgRgb = a >= 0.999 ? fg.slice(0, 3) : [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a)
  ];
  const lum = ([r, g, b]) => {
    const f = v => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const l1 = lum(fgRgb);
  const l2 = lum(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Strip JS / CSS comments while preserving strings and line numbers.
 */
function stripCommentsPreserveLines(source, isCss) {
  let out = '';
  let i = 0;
  const n = source.length;
  let quote = null;

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < n) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || (!isCss && ch === '`')) {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < n) {
        out += '  ';
        i += 2;
      }
      continue;
    }

    if (!isCss && ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function isPngFile(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(8);
    const bytesRead = fs.readSync(fd, buf, 0, 8, 0);
    return bytesRead === 8 && buf.equals(PNG_MAGIC);
  } finally {
    fs.closeSync(fd);
  }
}

/* --------------------------------------------------------------------------
 * Check 1: extension/manifest.json
 * -------------------------------------------------------------------------- */
function checkManifest() {
  const manifestPath = path.join(EXT_DIR, 'manifest.json');
  const errors = [];
  const info = [];

  if (!fs.existsSync(manifestPath)) {
    record('1. MV3 manifest.json 校验', false, ['缺失 extension/manifest.json']);
    return;
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    record('1. MV3 manifest.json 校验', false, [`JSON 解析失败: ${err.message}`]);
    return;
  }

  if (manifest.manifest_version !== 3) {
    errors.push(`manifest_version 必须为 3，当前为 ${JSON.stringify(manifest.manifest_version)}`);
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    errors.push('缺少有效 name 字段');
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    errors.push('缺少有效 version 字段');
  }

  // content_scripts
  if (!Array.isArray(manifest.content_scripts) || manifest.content_scripts.length === 0) {
    errors.push('缺少非空 content_scripts 配置');
  } else {
    for (const [idx, cs] of manifest.content_scripts.entries()) {
      if (!Array.isArray(cs.matches) || cs.matches.length === 0) {
        errors.push(`content_scripts[${idx}] 缺少 matches`);
      }
      for (const rel of [...(cs.js || []), ...(cs.css || [])]) {
        const full = path.join(EXT_DIR, rel);
        if (!fs.existsSync(full)) errors.push(`content_scripts[${idx}] 引用的文件不存在: ${rel}`);
      }
    }
  }

  // web_accessible_resources
  if (!Array.isArray(manifest.web_accessible_resources) || manifest.web_accessible_resources.length === 0) {
    errors.push('缺少 web_accessible_resources 配置');
  } else {
    const allRes = manifest.web_accessible_resources.flatMap(r => Array.isArray(r.resources) ? r.resources : []);
    const coversSkins = allRes.some(p => p.includes('skins/'));
    if (!coversSkins) {
      errors.push('web_accessible_resources 未暴露 skins/* 资产，页面 Canvas 采样与背景加载将失败');
    }
  }

  // icons
  if (!manifest.icons || typeof manifest.icons !== 'object') {
    errors.push('缺少 icons 配置');
  } else {
    for (const size of ['16', '48', '128']) {
      const rel = manifest.icons[size];
      if (!rel) {
        errors.push(`icons 缺少 ${size} 尺寸`);
      } else {
        const full = path.join(EXT_DIR, rel);
        if (!fs.existsSync(full)) errors.push(`图标文件不存在: ${rel}`);
        else if (!isPngFile(full)) errors.push(`图标文件不是有效 PNG: ${rel}`);
      }
    }
  }

  // optional background & action popup existence
  if (manifest.background?.service_worker) {
    const sw = path.join(EXT_DIR, manifest.background.service_worker);
    if (!fs.existsSync(sw)) errors.push(`background.service_worker 文件不存在: ${manifest.background.service_worker}`);
  }
  if (manifest.action?.default_popup) {
    const popup = path.join(EXT_DIR, manifest.action.default_popup);
    if (!fs.existsSync(popup)) errors.push(`action.default_popup 文件不存在: ${manifest.action.default_popup}`);
  }

  if (errors.length === 0) {
    info.push(`${manifest.name} v${manifest.version} (MV3) — content_scripts / web_accessible_resources / icons 全部通过`);
  }
  record('1. MV3 manifest.json 校验', errors.length === 0, errors.length ? errors : info);
}

/* --------------------------------------------------------------------------
 * Check 2: Syntax validation of all JS files in extension/
 * -------------------------------------------------------------------------- */
function checkJsSyntax() {
  const jsFiles = walkFiles(EXT_DIR, p => p.endsWith('.js') || p.endsWith('.mjs')).sort();
  if (jsFiles.length === 0) {
    record('2. extension/ JS 语法校验', false, ['未在 extension/ 下找到任何 JS 文件']);
    return;
  }

  const errors = [];
  for (const file of jsFiles) {
    try {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    } catch (err) {
      const rel = path.relative(ROOT, file);
      const stderr = err.stderr ? String(err.stderr).trim().split('\n')[0] : err.message;
      errors.push(`${rel}: ${stderr}`);
    }
  }

  record(
    '2. extension/ JS 语法校验',
    errors.length === 0,
    errors.length ? errors : [`全部 ${jsFiles.length} 个 JS 文件通过 node --check`]
  );
}

/* --------------------------------------------------------------------------
 * Check 3: All skins/<dir>/skin.json contract, security & WCAG AA validation
 * -------------------------------------------------------------------------- */
function checkSourceSkins() {
  const errors = [];
  const details = [];
  const discoveredIds = [];

  if (!fs.existsSync(SKINS_SRC_DIR)) {
    record('3. skins/*/skin.json 契约与 WCAG AA 校验', false, ['缺失 skins/ 目录']);
    return discoveredIds;
  }

  const dirs = fs.readdirSync(SKINS_SRC_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  let skinCount = 0;
  for (const dir of dirs) {
    const skinDir = path.join(SKINS_SRC_DIR, dir.name);
    const jsonPath = path.join(skinDir, 'skin.json');
    if (!fs.existsSync(jsonPath)) continue;
    skinCount += 1;

    const relLabel = `skins/${dir.name}/skin.json`;
    const raw = fs.readFileSync(jsonPath, 'utf8');

    for (const { label, regex } of FORBIDDEN_PATTERNS) {
      if (regex.test(raw)) {
        errors.push(`${relLabel}: 包含禁止关键字 "${label}"`);
      }
    }

    let skin;
    try {
      skin = JSON.parse(raw);
    } catch (err) {
      errors.push(`${relLabel}: JSON 解析失败 (${err.message})`);
      continue;
    }

    if (skin.schemaVersion !== 1) {
      errors.push(`${relLabel}: schemaVersion 必须为 1`);
    }
    if (typeof skin.id !== 'string' || !skin.id.trim()) {
      errors.push(`${relLabel}: 缺少有效 id`);
    } else {
      discoveredIds.push(skin.id);
    }

    for (const field of ['name', 'subtitle', 'badge', 'description']) {
      if (typeof skin[field] !== 'string' || !skin[field].trim()) {
        errors.push(`${relLabel}: 缺少字段 ${field}`);
      }
    }
    if (!['dark', 'light'].includes(skin.baseGround)) {
      errors.push(`${relLabel}: baseGround 必须为 dark 或 light`);
    }

    // Assets existence
    if (!skin.assets || typeof skin.assets !== 'object') {
      errors.push(`${relLabel}: 缺少 assets`);
    } else {
      for (const [k, relAsset] of Object.entries(skin.assets)) {
        const resolved = path.resolve(skinDir, relAsset);
        if (!resolved.startsWith(skinDir + path.sep)) {
          errors.push(`${relLabel}: assets.${k} 越界路径 (${relAsset})`);
        } else if (!fs.existsSync(resolved) || fs.statSync(resolved).size === 0) {
          errors.push(`${relLabel}: assets.${k} 缺失或为空 (${relAsset})`);
        } else if (k === 'introPortrait' && fs.statSync(resolved).size > 1.2 * 1024 * 1024) {
          errors.push(`${relLabel}: introPortrait 超过 1.2MB 上限 (${(fs.statSync(resolved).size / 1024 / 1024).toFixed(2)} MB)`);
        }
      }
    }

    // WCAG AA contrast
    const scoreParts = [];
    if (!skin.tokens || typeof skin.tokens !== 'object') {
      errors.push(`${relLabel}: 缺少 tokens`);
    } else {
      for (const rule of WCAG_RULES) {
        const ratio = contrastRatio(skin.tokens[rule.fg], skin.tokens[rule.bg]);
        if (ratio === null) {
          errors.push(`${relLabel}: 无法计算对比度 ${rule.label}`);
        } else if (ratio < rule.min) {
          errors.push(`${relLabel}: ${rule.label} 对比度 ${ratio.toFixed(2)}:1 低于门槛 ${rule.min}:1`);
        } else {
          scoreParts.push(`${rule.key}=${ratio.toFixed(2)}:1`);
        }
      }
    }

    // Media type gate (image slots are images, motion slots are compliant MP4 + frame-0 poster + motion.lock.json)
    const media = checkSkinMedia(skinDir, skin.assets);
    for (const e of media.errors) errors.push(`${relLabel}: ${e}`);

    details.push(`${dir.name} (${skin.id}): schemaVersion=1, 零禁词, WCAG(${scoreParts.join(', ')})${media.info.length ? ` | ${media.info.join(' | ')}` : ''}`);
  }

  if (skinCount === 0) {
    errors.push('skins/ 下未找到任何包含 skin.json 的皮肤包');
  }

  // MP4 probe self-test on the tiny fixture
  if (!fs.existsSync(TINY_MP4)) {
    errors.push('缺失测试夹具 tests/fixtures/tiny-loop.mp4');
  } else {
    const p = probeMp4(fs.readFileSync(TINY_MP4));
    if (!p.ok || p.codec !== 'avc1' || p.videoTracks !== 1 || p.hasAudio || !p.faststart || p.width !== 64 || p.height !== 36) {
      errors.push(`probeMp4 解析 tiny-loop.mp4 异常: ${JSON.stringify(p)}`);
    }
    if (detectImageKind(fs.readFileSync(TINY_MP4))) errors.push('detectImageKind 把 MP4 误判为图片');
    // negative fixture: Main profile, full-range bt601 (yuvj420p), keyframe every 6 frames → all three must be rejected
    const badPath = path.join(ROOT, 'tests', 'fixtures', 'tiny-bad-fullrange-gop.mp4');
    if (!fs.existsSync(badPath)) {
      errors.push('缺失测试夹具 tests/fixtures/tiny-bad-fullrange-gop.mp4');
    } else {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-verify-media-'));
      try {
        fs.mkdirSync(path.join(tmp, 'assets'));
        fs.copyFileSync(badPath, path.join(tmp, 'assets', 'w.mp4'));
        fs.copyFileSync(path.join(SKINS_SRC_DIR, '07-velvet-veil', 'assets', 'wallpaper.jpg'), path.join(tmp, 'assets', 'w.jpg'));
        const bad = checkSkinMedia(tmp, { wallpaper: 'assets/w.jpg', wallpaperVideo: 'assets/w.mp4' }).errors.join('\n');
        for (const [need, label] of [['High profile', 'High profile'], ['全范围', '全范围'], ['单 GOP', '单关键帧'], ['bt709', 'bt709 矩阵'], ['motion.lock.json', 'lock']]) {
          if (!bad.includes(need)) errors.push(`素材门禁未拦截不合规视频的 ${label} 问题`);
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
    if (probeMp4(fs.readFileSync(path.join(SKINS_SRC_DIR, '07-velvet-veil', 'assets', 'mascot-chibi.png'))).ok) {
      errors.push('probeMp4 把 PNG 误判为 MP4');
    }
  }

  record('3. skins/*/skin.json 契约与 WCAG AA 校验', errors.length === 0, errors.length ? errors : details);
  return discoveredIds;
}

/* --------------------------------------------------------------------------
 * Check 4: Anti-upgrade regression check (zero fragile webpack hash selectors)
 * -------------------------------------------------------------------------- */
function checkAntiUpgradeRegression() {
  const files = walkFiles(EXT_SRC_DIR, p => p.endsWith('.js') || p.endsWith('.css')).sort();
  const violations = [];
  const OWN_PREFIXES = new Set(['qw', 'qwen', 'intro', 'ambient', 'skin', 'is', 'has', 'webkit', 'moz', 'ms']);

  // Matches potential CSS class selector `.word-Hash123` not preceded by JS identifier/property char
  const hashClassRegex = /(?<![a-zA-Z0-9_$)\]])\.([a-zA-Z][a-zA-Z0-9]*)-([A-Za-z0-9_]{5,})\b/g;
  const cssModuleDoubleUnder = /(?<![a-zA-Z0-9_$)\]])\.([a-zA-Z][a-zA-Z0-9]*)__([A-Za-z0-9_-]{5,})\b/g;
  const scopedHashRegex = /(?<![a-zA-Z0-9_$)\]])\.(?:css|sc|emotion)-[a-zA-Z0-9]{5,}\b|\[data-v-[a-f0-9]{6,}\]/g;

  for (const file of files) {
    const isCss = file.endsWith('.css');
    const raw = fs.readFileSync(file, 'utf8');
    const stripped = stripCommentsPreserveLines(raw, isCss);
    const lines = stripped.split('\n');
    const rel = path.relative(ROOT, file);

    lines.forEach((line, idx) => {
      const lineNo = idx + 1;

      for (const match of line.matchAll(hashClassRegex)) {
        const [fullMatch, prefix, suffix] = match;
        if (OWN_PREFIXES.has(prefix.toLowerCase())) continue;
        // Flag only when suffix looks like a generated hash (contains uppercase, digit, or underscore)
        if (/[A-Z0-9_]/.test(suffix)) {
          violations.push(`${rel}:${lineNo} 命中疑似 Webpack Hash 选择器: "${fullMatch}"`);
        }
      }

      for (const match of line.matchAll(cssModuleDoubleUnder)) {
        const [fullMatch, prefix, suffix] = match;
        if (OWN_PREFIXES.has(prefix.toLowerCase())) continue;
        if (/[A-Z0-9]/.test(suffix)) {
          violations.push(`${rel}:${lineNo} 命中疑似 CSS Module Hash 选择器: "${fullMatch}"`);
        }
      }

      for (const match of line.matchAll(scopedHashRegex)) {
        violations.push(`${rel}:${lineNo} 命中疑似框架构建 Hash 选择器: "${match[0]}"`);
      }
    });
  }

  // Media types come from the skin.json slot name, never from the URL: blob: URLs carry no extension, and the two
  // ad-hoc sniffers that once lived here disagreed with each other
  const SNIFF_RULES = [
    /\bisVideo(?:Src|Url|Path|File|Asset)?\b/,                                  // isVideoSrc(…) style helpers
    /data:video/i,                                                             // data:video/… prefix checks
    /\\\.(?:mp4|webm|mov|m4v)\b/i,                                             // /\.mp4$/ regex literals
    /(?:\(\?:|\(|\|)(?:mp4|webm|mov|m4v)(?:\||\))/i,                           // (mp4|webm) alternations
    /\.(?:endsWith|includes|indexOf|lastIndexOf|match|search)\(\s*['"`]\.?(?:mp4|webm|mov|m4v)\b/i, // .endsWith('.mp4')
    /\.(?:startsWith|includes|indexOf|match|test)\(\s*['"`/^\\]*video\\?\//i, // type.startsWith('video/')
    /\^video\\/i                                                               // /^video\// regex literals (the comment stripper eats the trailing //)
  ];
  // files allowed to talk about video URLs/types (the registry only stores what the daemon's chunk publishes)
  const SNIFF_ALLOW = new Set([path.join('extension', 'src', 'mediaRegistry.js')]);
  let videoCreateSites = 0;
  for (const file of walkFiles(EXT_SRC_DIR, p => p.endsWith('.js'))) {
    const stripped = stripCommentsPreserveLines(fs.readFileSync(file, 'utf8'), false);
    const rel = path.relative(ROOT, file);
    stripped.split('\n').forEach((line, idx) => {
      if (!SNIFF_ALLOW.has(rel) && SNIFF_RULES.some(r => r.test(line))) violations.push(`${rel}:${idx + 1} 疑似按扩展名嗅探视频（必须由 wallpaperVideo / introVideo 槽位声明类型）`);
      if (/createElement\(\s*['"]video['"]\s*\)/.test(line)) {
        videoCreateSites += 1;
        if (!rel.endsWith(path.join('engines', 'introEngine.js'))) violations.push(`${rel}:${idx + 1} 只允许 introEngine 的 acquireIntroVideo 动态创建 <video>`);
      }
    });
  }
  if (videoCreateSites > 1) violations.push(`extension/src 中动态创建 <video> 的位置有 ${videoCreateSites} 处（只允许 1 处）`);

  // Also verify Rule 5 on extension/src/engines/introEngine.js
  const introEnginePath = path.join(EXT_SRC_DIR, 'engines', 'introEngine.js');
  if (fs.existsSync(introEnginePath)) {
    const introCode = fs.readFileSync(introEnginePath, 'utf8').replace(/\r\n/g, '\n');
    if (!/\.crossOrigin\s*=\s*['"]anonymous['"]/.test(introCode)) {
      violations.push('extension/src/engines/introEngine.js 缺少 im.crossOrigin = "anonymous"（违背契约第 5.5 条）');
    }
    // every intro clip is registered (local Set + media registry) before it gets a src, so every exit path frees it
    const acq = introCode.slice(introCode.indexOf('function acquireIntroVideo'));
    const body = acq.slice(0, acq.indexOf('\n    }\n') + 1);
    const iAdd = body.indexOf('media.add(v)'), iTrack = body.indexOf('M.track(v)'), iSrc = body.indexOf('v.src = ');
    if (iAdd < 0 || iTrack < 0 || iSrc < 0 || iAdd > iSrc || iTrack > iSrc) {
      violations.push('introEngine.acquireIntroVideo 必须先 media.add(v) 与 __QWEN_SKIN_MEDIA__.track(v)，再设置 src');
    }
    if (/\bloadIntroMedia\b/.test(introCode)) violations.push('introEngine 不得再为壁纸/开场图加载视频（loadIntroMedia 已删除）');
    // every exit path must free the intro clip — asserted per path, so dropping any single call turns the gate red
    const between = (from, to) => {
      const a = introCode.indexOf(from);
      if (a < 0) return '';
      const b = introCode.indexOf(to, a + from.length);
      return b < 0 ? '' : introCode.slice(a, b + to.length);
    };
    const RELEASE = 'releaseMedia()';
    const releasePaths = [
      ['finish()', between('const finish = () => {', '\n    };').includes(RELEASE)],
      ['ctrl.abort()', (introCode.split('\n').find(l => /^\s*abort\(\) \{/.test(l)) || '').includes(RELEASE)],
      ['skip()（跳过 / stopIntro / 关皮肤立即释放）', between('const skip = () => {', '\n    };').includes(RELEASE)],
      ['超时 / 加载失败（race catch → finish）', /new Error\('timeout'\)[\s\S]{0,120}\]\)\.then\([\s\S]{0,400}\}\)\.catch\(\(\) => finish\(\)\)/.test(introCode)],
      ['setup 抛错（catch → finish）', /try \{ setup\([^\n]{0,80}?\); \} catch \(err\) \{[^}\n]*finish\(\); \}/.test(introCode)],
      ['帘幕完全遮住（!oldVisible）', /if \(!oldVisible\) \{\s*curtainCovered = true;/.test(introCode) && /if \(curtainCovered && media\.size\) releaseMedia\(\);/.test(introCode)],
      ['reduced-motion（runReduced）', between('function runReduced(', '\n      out.setTransform').includes(RELEASE)],
      ['显影后到 glint 仍未就绪（放弃起播）', /\} else if \(t >= C\.glint\) \{\s*releaseMedia\(\);/.test(introCode)],
      ['视频 error 回调', /v\.onerror = \(\) => \{ releaseMedia\(\); \};/.test(introCode)],
      ['视频回调里 if (aborted)', /v\.onloadeddata = \(\) => \{ if \(aborted\) releaseMedia\(\); \};/.test(introCode)]
    ];
    for (const [label, ok] of releasePaths) {
      if (!ok) violations.push(`introEngine 的开场视频释放路径缺失：${label}`);
    }
  }

  record(
    '4. 抗升级回归扫描（零 Webpack Hash 选择器 + CORS 安全）',
    violations.length === 0,
    violations.length
      ? violations
      : [`已扫描 extension/src/ 下 ${files.length} 个源码文件，零脆弱 Hash 选择器，Canvas CORS 合规，零扩展名视频嗅探，<video> 唯一创建点先登记后设 src`]
  );
}

/* --------------------------------------------------------------------------
 * Check 5: extension/skins/index.json & bundled assets existence
 * -------------------------------------------------------------------------- */
function checkBundledSkinsIndex(sourceSkinIds) {
  const errors = [];
  const details = [];

  if (!fs.existsSync(EXT_SKINS_INDEX)) {
    record('5. extension/skins/index.json 与打包资产校验', false, ['缺失 extension/skins/index.json，请先运行 node scripts/build-extension.mjs']);
    return;
  }

  let index;
  try {
    index = JSON.parse(fs.readFileSync(EXT_SKINS_INDEX, 'utf8'));
  } catch (err) {
    record('5. extension/skins/index.json 与打包资产校验', false, [`JSON 解析失败: ${err.message}`]);
    return;
  }

  if (index.version !== 1) errors.push(`index.json version 必须为 1`);
  if (!Array.isArray(index.skins) || index.skins.length === 0) {
    errors.push('index.json skins 必须为非空数组');
  } else {
    const bundledIds = new Set(index.skins.map(s => s.id));
    if (!bundledIds.has(index.defaultSkinId)) {
      errors.push(`defaultSkinId "${index.defaultSkinId}" 不在 skins 列表中`);
    }
    for (const srcId of sourceSkinIds) {
      if (!bundledIds.has(srcId)) {
        errors.push(`源皮肤 "${srcId}" 尚未打包进 extension/skins/index.json，请重新运行构建脚本`);
      }
    }

    let totalAssets = 0;
    for (const skin of index.skins) {
      if (!skin.assets || typeof skin.assets !== 'object') {
        errors.push(`index.json 中皮肤 "${skin.id}" 缺少 assets`);
        continue;
      }
      for (const [k, relPath] of Object.entries(skin.assets)) {
        totalAssets += 1;
        if (!relPath.startsWith('skins/')) {
          errors.push(`index.json 中皮肤 "${skin.id}".assets.${k} 路径必须以 "skins/" 开头，实际为 "${relPath}"`);
          continue;
        }
        const full = path.join(EXT_DIR, relPath);
        if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
          errors.push(`index.json 引用的打包资产不存在或为空: ${relPath}`);
        }
      }
    }
    // Bundled copies pass the same media gate (paths in the packed skin.json are relative to its folder)
    let motionSkins = 0;
    for (const skin of index.skins) {
      const any = Object.values(skin.assets || {}).find(v => typeof v === 'string' && v.startsWith('skins/'));
      if (!any) continue;
      const packDir = path.join(EXT_DIR, any.split('/').slice(0, 2).join('/'));
      const packedJson = path.join(packDir, 'skin.json');
      if (!fs.existsSync(packedJson)) { errors.push(`缺少打包后的 ${path.relative(ROOT, packedJson)}`); continue; }
      const packed = JSON.parse(fs.readFileSync(packedJson, 'utf8'));
      for (const e of checkSkinMedia(packDir, packed.assets).errors) errors.push(`打包皮肤 ${skin.id}: ${e}`);
      for (const [slot, rule] of Object.entries(VIDEO_SLOTS)) {
        if (skin.assets[slot] && !skin.assets[rule.poster]) errors.push(`index.json 中 ${skin.id}.assets.${slot} 缺少配对海报 ${rule.poster}`);
      }
      if (Object.keys(VIDEO_SLOTS).some(k => skin.assets[k])) motionSkins += 1;
    }
    details.push(`共 ${index.skins.length} 套皮肤（默认: ${index.defaultSkinId}），全部 ${totalAssets} 个打包资产存在且非空；${motionSkins} 套带动态素材，打包副本通过素材门禁`);
  }

  record('5. extension/skins/index.json 与打包资产校验', errors.length === 0, errors.length ? errors : details);
}

/* --------------------------------------------------------------------------
 * Check 6: CDP Desktop Daemon syntax & bundle integrity
 * -------------------------------------------------------------------------- */
async function checkCdpDesktopDaemon() {
  const daemonPath = path.join(ROOT, 'scripts', 'cdp-daemon.mjs');
  const errors = [];
  const details = [];

  if (!fs.existsSync(daemonPath)) {
    record('6. CDP 桌面端零侵入守护引擎校验', false, ['缺失 scripts/cdp-daemon.mjs']);
    return;
  }

  try {
    execFileSync(process.execPath, ['--check', daemonPath], { stdio: 'pipe' });
  } catch (err) {
    errors.push(`scripts/cdp-daemon.mjs 语法校验失败: ${(err.stderr || err.message || '').toString().trim()}`);
  }

  if (errors.length === 0) {
    try {
      const mod = await import(pathToFileURL(daemonPath).href);
      if (typeof mod.buildInjectionBundle !== 'function') {
        errors.push('cdp-daemon.mjs 未导出 buildInjectionBundle()');
      } else {
        const bundle = mod.buildInjectionBundle(EXT_DIR, 'http://127.0.0.1:19223/');
        if (bundle.length < 20000) {
          errors.push(`生成注入包异常过短 (${bundle.length} bytes)`);
        }
        if (!bundle.includes('__QWEN_SKIN_DATA_URIS__') || !bundle.includes('__QWEN_SKIN_CATALOG__')) {
          errors.push('生成注入包缺少预载目录或内联资产映射');
        }
        // Syntax check the generated bundle itself!
        new Function(bundle);
        if (bundle.includes('data:video/')) errors.push('主注入包不得内联视频（data:video/），视频只走媒体分片');
        if (bundle.length > 6 * 1024 * 1024) errors.push(`主注入包 ${(bundle.length / 1048576).toFixed(2)} MB 超过 6 MB 上限`);
        details.push(`cdp-daemon.mjs 语法通过，生成自包含 CDP 注入包 ${(bundle.length / 1024).toFixed(1)} KB（已通过 JS 语法解析与资产内联校验，零视频内联）`);
      }
      if (typeof mod.buildMediaChunk !== 'function' || typeof mod.shouldInjectMediaChunk !== 'function') {
        errors.push('cdp-daemon.mjs 未导出 buildMediaChunk() / shouldInjectMediaChunk()');
      } else {
        const chunk = mod.buildMediaChunk(EXT_DIR);
        const index = JSON.parse(fs.readFileSync(EXT_SKINS_INDEX, 'utf8'));
        const velvet = (index.skins || []).find(sk => sk.id === 'velvet-veil');
        for (const slot of ['wallpaperVideo', 'introVideo']) {
          const key = velvet && velvet.assets && velvet.assets[slot];
          if (!key || !chunk.includes(JSON.stringify(key))) errors.push(`媒体分片缺少帘影流光的 ${slot}`);
        }
        try { new Function(chunk); } catch (e) { errors.push(`媒体分片语法错误: ${e.message}`); }
        if (!chunk.includes('qw-skin-media-ready') || !chunk.includes('createObjectURL')) errors.push('媒体分片必须转 blob: URL 并派发 qw-skin-media-ready');
        if (mod.shouldInjectMediaChunk({ url: 'chrome://qianwen-settings/' }) !== false) errors.push('设置窗口不得注入媒体分片');
        for (const u of ['https://www.qianwen.com/', 'https://www.qianwen.com/chat/abc', 'chrome://newtab/']) {
          if (mod.shouldInjectMediaChunk({ url: u }) !== true) errors.push(`主千问页 (${u}) 应注入媒体分片`);
        }
        details.push(`媒体分片 ${(chunk.length / 1024).toFixed(1)} KB（blob: URL，设置窗口不注入，主包零视频）`);
      }

      // Desktop chat can be advertised as newtab. Neither the URL nor qwen-root alone is sufficient.
      const chat = 'https://www.qianwen.com/chat';
      const tab = 'chrome://newtab/';
      const settings = 'chrome://qianwen-settings/';
      const pricing = 'https://platform.qianwenai.com/pricing/token-plan';
      for (const [url, href, isDesktopRoot, expected] of [
        [tab, chat, true, true],
        [chat, chat + '/workbench', true, true],
        [settings, settings, false, true],
        [chat, chat, false, false],
        [tab, tab, false, false],
        [tab, pricing, true, false],
        [pricing, pricing, true, false],
        [settings, chat, true, false],
        [chat, chat + '?qw-skin=off', true, false],
        [tab, 'https://www.qianwen.com/desktop-pages/launcher', true, false]
      ]) {
        const allowed = mod.isEligibleProbedTarget({ url }, { href, isQwenRoot: true, isDesktopRoot });
        if (allowed !== expected) errors.push(`客户端注入范围错误: ${url} → ${href}, desktop=${isDesktopRoot}`);
      }
      if (mod.shouldInjectMediaChunk({ url: pricing })) errors.push('禁止向定价网页注入媒体');

      // Signing-safety regression check: NEVER hold persistent page-level CDP WebSocket on main Qianwen pages
      // (holding page WS breaks chrome.quarkWirelessSecurityGuardPrivate.sign -> 403 EX015)
      if (typeof mod.shouldKeepPageSessionOpen !== 'function') {
        errors.push('cdp-daemon.mjs 未导出 shouldKeepPageSessionOpen() 策略函数');
      } else {
        const mainUrls = [
          'chrome://newtab/',
          'https://www.qianwen.com/',
          'https://www.qianwen.com/chat/abc123'
        ];
        for (const u of mainUrls) {
          if (mod.shouldKeepPageSessionOpen({ url: u }, 'attach') !== false) {
            errors.push(`cdp-daemon.mjs 对主千问页 (${u}) 仍保持常驻页面级 CDP 连接，会触发签名接口 EX015 报错`);
          }
          if (mod.shouldKeepPageSessionOpen({ url: u }, 'launch') !== false) {
            errors.push(`cdp-daemon.mjs launch 模式对主千问页 (${u}) 保持常驻页面级 CDP 连接`);
          }
        }
        if (mod.shouldKeepPageSessionOpen({ url: 'chrome://qianwen-settings/' }, 'attach') !== true) {
          errors.push('cdp-daemon.mjs 应对独立设置页 chrome://qianwen-settings/ 允许常驻同步');
        }
        if (mod.shouldKeepPageSessionOpen({ url: 'chrome://qianwen-settings/' }, 'once') !== false) {
          errors.push('cdp-daemon.mjs once 模式不应保持任何常驻连接');
        }
      }

      if (typeof mod.shouldReprobeOnTargetChange !== 'function') {
        errors.push('cdp-daemon.mjs 未导出 shouldReprobeOnTargetChange() 刷新检测函数');
      } else {
        // Normal SPA chat navigation/rename must NOT trigger re-probe/attach!
        if (
          mod.shouldReprobeOnTargetChange(
            { url: 'https://www.qianwen.com/chat/a', title: '新对话' },
            { url: 'https://www.qianwen.com/chat/b', title: '1+1等于几' }
          ) !== false
        ) {
          errors.push('正常日常对话 SPA 切会话/改标题不应触发页面级 CDP 重连探测');
        }
        if (
          mod.shouldReprobeOnTargetChange(
            { url: 'https://www.qianwen.com/chat/a', title: '新对话' },
            { url: 'https://www.qianwen.com/chat/b', title: '千问怎么用' }
          ) !== false
        ) {
          errors.push('以"千问"开头的普通会话标题不应误触发重连探测');
        }
        // Identical steady-state url+title MUST NOT loop re-probing (even on 新标签页/千问/empty)
        for (const steadyTitle of ['', '新标签页', 'chrome://newtab/', '千问']) {
          if (
            mod.shouldReprobeOnTargetChange(
              { url: 'chrome://newtab/', title: steadyTitle },
              { url: 'chrome://newtab/', title: steadyTitle }
            ) !== false
          ) {
            errors.push(`稳态未变化标题 (${JSON.stringify(steadyTitle)}) 不应循环触发重连探测`);
          }
        }
        // Genuine reload or origin navigation MUST trigger re-probe!
        if (
          mod.shouldReprobeOnTargetChange(
            { url: 'chrome://newtab/', title: '新对话' },
            { url: 'chrome://newtab/', title: 'chrome://newtab/' }
          ) !== true
        ) {
          errors.push('页面手动刷新 (title 重置为 chrome://newtab/) 应触发浏览器级事件驱动的重注入');
        }
        if (
          mod.shouldReprobeOnTargetChange(
            { url: 'chrome://newtab/', title: '计算1加1' },
            { url: 'chrome://newtab/', title: '千问' }
          ) !== true
        ) {
          errors.push('页面刷新标题重置为"千问"应触发浏览器级事件驱动的重注入');
        }
        if (
          mod.shouldReprobeOnTargetChange(
            { url: 'https://create.qianwen.com/r/ai-studio-pc/main/gen', title: 'AI 创作' },
            { url: 'https://create.qianwen.com/r/ai-studio-pc/main/gen', title: 'create.qianwen.com/r/ai-studio-pc/main/gen' }
          ) !== true
        ) {
          errors.push('千问子域名页面刷新 (create.qianwen.com) 应触发重注入');
        }
        if (
          mod.shouldReprobeOnTargetChange(
            { url: 'https://www.qianwen.com/chat/a', title: '新对话' },
            { url: 'chrome://newtab/', title: '千问' }
          ) !== true
        ) {
          errors.push('跨源跳转回 chrome://newtab/ 应触发重注入');
        }
      }

      const daemonSrc = fs.readFileSync(daemonPath, 'utf8');
      if (!daemonSrc.includes('Target.setDiscoverTargets')) {
        errors.push('cdp-daemon.mjs 缺少浏览器级 Target.setDiscoverTargets 监听');
      }
      // Persistent skin (autostart watcher) invariants
      if (typeof mod.parseEtime !== 'function' || mod.parseEtime('05:07') !== 307 || mod.parseEtime('1-02:03:04') !== 93784) {
        errors.push('watcher 进程存活时长解析 parseEtime 异常');
      }
      const macApp = '/Applications/Qianwen.app/Contents/MacOS/Qianwen';
      const shell = `123 00:01 zsh /bin/zsh -c echo ${macApp} --remote-debugging-port=19222`;
      const app = `456 00:03 Qianwen     ${macApp}`;
      const macMain = mod.pickMacMainProcess(`${shell}\n${app}`);
      if (mod.pickMacMainProcess(shell) || macMain?.pid !== 456 || macMain.port !== 0 ||
          mod.pickMacMainProcess(`${app} --remote-debugging-port=19222`)?.port !== 19222) {
        errors.push('macOS 守护须识别千问主进程，跳过命令行中提到客户端路径的其他进程');
      }
      for (const needle of ['--watch', 'registerAutostart', 'unregisterAutostart', 'FRESH_LAUNCH_SEC', 'syncUserSwitchFromSideTarget']) {
        if (!daemonSrc.includes(needle)) errors.push(`cdp-daemon.mjs 缺少持久换肤能力: ${needle}`);
      }
      if (!/if \(opts\.purgeData\) \{\s*result\.autostart = unregisterAutostart\(\);/.test(daemonSrc)) {
        errors.push('--teardown --purge-data 必须先注销自启 watcher，否则卸载后会被重新注入');
      }
      if (!/desktop-pages/.test(daemonSrc.slice(daemonSrc.indexOf('async function syncUserSwitchFromSideTarget')).slice(0, 600))) {
        errors.push('皮肤开关同步只能读取隐藏的 desktop-pages 同源页，严禁附着主对话页');
      }
      const installers = ['install.mjs', 'install.py', 'install.ps1'].map(f => [f, fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8')]);
      for (const [name, src] of [['cdp-daemon.mjs', daemonSrc], ...installers]) {
        for (const line of src.split('\n')) {
          if (/(writeFileSync|rmSync|unlinkSync|renameSync|Remove-Item|Set-Content|write_text|defaults write|plutil -replace|PlistBuddy)/.test(line) && /Qianwen\.(app|exe)/.test(line)) {
            errors.push(`${name} 存在写入千问本体的操作（违反零侵入）: ${line.trim().slice(0, 120)}`);
          }
        }
        if (name !== 'cdp-daemon.mjs' && !(src.includes('watcher.pid') && src.includes('state.json'))) {
          errors.push(`${name} 卸载清单未包含 watcher.pid / state.json`);
        }
      }
      const [, mjsSrc] = installers[0];
      if (!mjsSrc.includes('com.qianwen-skins.watcher') || !mjsSrc.includes('QianwenSkinWatcher') || !mjsSrc.includes('qianwen-skin-watcher.desktop')) {
        errors.push('install.mjs 生成的卸载器未覆盖 LaunchAgent / HKCU Run / XDG autostart 三端自启清理');
      }
      // Windows regressions: hidden consoles, QianwenApp install dir, registry fallback, main-process pick
      for (const [name, src] of [['cdp-daemon.mjs', daemonSrc], ...installers.filter(([n]) => n === 'install.mjs')]) {
        if (!/const execFileSync = \(file, args, options = \{\}\) => execFileSyncRaw\(file, args, \{ windowsHide: true/.test(src)) {
          errors.push(`${name} 的子进程调用必须统一带 windowsHide（否则 Windows 后台守护每次调用都会弹出空白 cmd 窗口）`);
        }
      }
      if (!installers.find(([n]) => n === 'install.py')[1].includes('0x08000000')) {
        errors.push('install.py 的子进程调用必须带 CREATE_NO_WINDOW');
      }
      for (const [name, src] of [['cdp-daemon.mjs', daemonSrc], ...installers]) {
        if (!src.includes('QianwenApp')) errors.push(`${name} 未覆盖 Windows 默认安装目录 Program Files\\QianwenApp`);
      }
      if (typeof mod.pickQianwenExeFromRegValue === 'function') {
        const has = p => p === 'C:\\Program Files\\QianwenApp\\qianwen.exe';
        const cases = [
          ['"C:\\Program Files\\QianwenApp\\qianwen.exe",0', 'C:\\Program Files\\QianwenApp\\qianwen.exe'],
          ['C:\\Program Files\\QianwenApp\\Uninstall Qianwen.exe', 'C:\\Program Files\\QianwenApp\\qianwen.exe'],
          ['C:\\Program Files\\QianwenApp\\', 'C:\\Program Files\\QianwenApp\\qianwen.exe'],
          ['C:\\Tools\\NotQianwen.exe', '']
        ];
        for (const [input, want] of cases) {
          if (mod.pickQianwenExeFromRegValue(input, has) !== want) errors.push(`注册表兜底解析错误: ${input} -> ${mod.pickQianwenExeFromRegValue(input, has)}`);
        }
      } else errors.push('cdp-daemon.mjs 缺少 pickQianwenExeFromRegValue');
      if (typeof mod.pickWinMainProcess === 'function') {
        const m = mod.pickWinMainProcess('9001|0|C:\\q\\qianwen.exe|"qianwen.exe" qwen://x\r\n4000|3600|C:\\q\\qianwen.exe|"qianwen.exe"\r\n4100|3590|C:\\q\\qianwen.exe|qianwen.exe --type=renderer\r\n');
        if (!m || m.pid !== 4000) errors.push('Windows 主进程识别必须选最早启动的非 --type 进程（防止第二实例被误判为新启动而重启正在使用的千问）');
        const bad = mod.pickWinMainProcess('5000||C:\\q\\qianwen.exe|"qianwen.exe"\r\n');
        if (!bad || bad.ageSec <= 25) errors.push('进程存活时长解析失败时必须视为老进程，不得触发重启');
      } else errors.push('cdp-daemon.mjs 缺少 pickWinMainProcess');
      if (process.platform === 'win32') {
        execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', path.join(__dirname, 'windows-launch-entries.ps1')], { windowsHide: true, timeout: 30000 });
        // An old watcher can dispatch a relaunch child while install replaces its daemon script.
        execFileSync(process.execPath, [daemonPath, '--launch', '--from-watch', '--ext-dir=missing-test-extension'],
          { windowsHide: true, timeout: 4000 });
      }
      // Uninstall must leave nothing behind and nothing may rebuild ~/.qianwen-skins afterwards
      for (const needle of ['pluginFilesGoneFor(6000)', 'qw-skin-uninstall-request-v1', 'stopOtherPluginProcesses()', 'wipeSkinHome()', 'removeAutostartEntries(winEntryScript)']) {
        if (!daemonSrc.includes(needle)) errors.push(`cdp-daemon.mjs 缺少彻底卸载 / 防重建能力: ${needle}`);
      }
      for (const fn of ['function watchLog', 'function spawnDaemonChild', 'function writeDaemonState']) {
        if (!/if \(pluginFilesGone\(\)\) return/.test(daemonSrc.slice(daemonSrc.indexOf(fn)).slice(0, 200))) {
          errors.push(`${fn} 必须在插件文件被删除后停止写盘，否则会重建 ~/.qianwen-skins`);
        }
      }
      if (!daemonSrc.includes(`'[ -f "$1" ] || exit 0; exec "$0" "$@"'`)) {
        errors.push('macOS LaunchAgent 必须在 cdp-daemon.mjs 不存在时以 0 退出，否则 KeepAlive 会无限重启');
      }
      if (!/detachedPlaying/.test(daemonSrc) || !/__QWEN_SKIN_MEDIA__[\s\S]{0,200}revokeAll/.test(daemonSrc)) {
        errors.push('--status 必须上报 media 状态，--teardown 必须 revoke 全部媒体 objectURL');
      }
      if (/127\.0\.0\.1[^\n]*\.mp4|wallpaperVideo[^\n]*ASSET_BASE/.test(daemonSrc)) {
        errors.push('视频不得经 127.0.0.1 资源服务器交付');
      }
      const contentSrc = fs.readFileSync(path.join(ROOT, 'extension', 'src', 'content.js'), 'utf8');
      const resolveMedia = contentSrc.slice(contentSrc.indexOf('function resolveMediaUrl'), contentSrc.indexOf('function releaseMediaRegistry'));
      if (!resolveMedia || /ASSET_BASE|127\.0\.0\.1|DATA_URIS/.test(resolveMedia)) {
        errors.push('content.js resolveMediaUrl 在 CDP 模式下只能查媒体映射，不得回落 http://127.0.0.1 或内联包');
      }
      if (!/options\.requestUninstall && root\.__QWEN_SKIN_CDP_MODE__/.test(contentSrc)) {
        errors.push('设置中心「彻底卸载」只能在桌面端 CDP 模式下请求守护删除文件');
      }
      if (errors.length === 0) {
        details.push('卸载：设置中心一键删除全部文件与自启、所有插件进程按命令行清理、文件被删后守护自行退出且不重建目录');
        details.push('Windows：启动入口预置换肤端口，守护只连接千问监听端口；旧版守护派发的重启请求失效');
        details.push('主千问页零常驻页面级 CDP WS + 浏览器级 Target.setDiscoverTargets 刷新自愈策略校验通过');
        details.push('持久换肤 watcher：自启注册/卸载对称、purge 先注销自启、开关只读隐藏同源页、零写入千问本体');
      }
    } catch (err) {
      errors.push(`buildInjectionBundle 校验失败: ${err.message}`);
    }
  }

  record('6. CDP 桌面端零侵入守护引擎校验', errors.length === 0, errors.length ? errors : details);
}

/* --------------------------------------------------------------------------
 * Check 7: Portable `.qwskin.zip` codec, security guard & authoring prompt
 * -------------------------------------------------------------------------- */
async function checkSkinPackEngine() {
  const errors = [];
  const details = [];
  const tokenEnginePath = path.join(EXT_SRC_DIR, 'tokenEngine.js');
  const skinPackPath = path.join(EXT_SRC_DIR, 'skinPack.js');

  if (!fs.existsSync(skinPackPath)) {
    record('7. 便携皮肤包 (.qwskin.zip) 编解码与安全校验', false, ['缺失 extension/src/skinPack.js']);
    return;
  }

  try {
    const vm = await import('node:vm');
    const sandbox = {
      globalThis: null,
      Uint8Array,
      Uint32Array,
      DataView,
      TextEncoder,
      TextDecoder,
      Blob,
      Response,
      URL,
      CompressionStream: globalThis.CompressionStream,
      DecompressionStream: globalThis.DecompressionStream,
      setTimeout: () => 0,
      clearTimeout: () => {}
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(fs.readFileSync(tokenEnginePath, 'utf8'), sandbox);
    vm.runInNewContext(fs.readFileSync(skinPackPath, 'utf8'), sandbox);

    const pack = sandbox.__QWEN_SKIN_PACK__;
    if (!pack) throw new Error('未挂载 __QWEN_SKIN_PACK__');

    // 1. Authoring prompt sanity
    const zhPrompt = pack.buildExternalSkinAuthoringPrompt('zh');
    const enPrompt = pack.buildExternalSkinAuthoringPrompt('en');
    if (!zhPrompt.includes('.qwskin.zip') || !zhPrompt.includes('skin.json') || !zhPrompt.includes('zip -r')) {
      errors.push('中文外部 AI 制作提示词缺少关键打包契约');
    }
    if (!enPrompt.includes('.qwskin.zip') || !enPrompt.includes('skin.json')) {
      errors.push('英文外部 AI 制作提示词缺少关键打包契约');
    }

    // 2. Build a realistic ZIP wrapped in a single folder + macOS __MACOSX junk + real PNG header
    const minimalPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89
    ]);
    const sampleManifest = {
      schemaVersion: 1,
      id: 'test-diy-aurora',
      name: '极光自定义皮肤',
      baseGround: 'dark',
      assets: { wallpaper: './assets/wallpaper.png' },
      tokens: {
        '--ty-theme-primary': '#5cd6d0',
        '--ty-background-base': '#0a1220',
        '--ty-background-pc-sidebar': '#070c16',
        '--ty-background-card': '#122038',
        '--ty-text-primary': '#f2f7ff',
        '--ty-text-secondary': '#b8cce6',
        '--ty-text-caption': '#8099ba'
      }
    };
    const enc = new TextEncoder();
    const zipBlob = await pack.buildZipArchive([
      { name: 'my-folder/skin.json', bytes: enc.encode(JSON.stringify(sampleManifest)), compress: true },
      { name: 'my-folder/assets/wallpaper.png', bytes: minimalPng, compress: false },
      { name: '__MACOSX/my-folder/._skin.json', bytes: enc.encode('junk'), compress: false }
    ]);

    const inspected = await pack.inspectSkinPack(zipBlob, 'test-diy-aurora.qwskin.zip');
    if (inspected.format !== 'zip') errors.push(`期望 format=zip，实际 ${inspected.format}`);
    if (inspected.manifest.name !== '极光自定义皮肤') errors.push('ZIP 清单解析名称异常');
    if (inspected.bundledAssets.length !== 1 || inspected.bundledAssets[0].mime !== 'image/png') {
      errors.push('ZIP 内嵌图片魔数识别异常');
    }
    if (!inspected.contrast.passed) {
      errors.push(`最小 Token 派生对比度未通过: ${JSON.stringify(inspected.contrast)}`);
    }
    if (inspected.previewWallpaperUrl) {
      try { URL.revokeObjectURL(inspected.previewWallpaperUrl); } catch (_) {}
    }

    // 3. Reject disguised SVG / fake PNG & CSS injection
    const fakePngZip = await pack.buildZipArchive([
      { name: 'skin.json', bytes: enc.encode(JSON.stringify(sampleManifest)), compress: true },
      { name: 'assets/wallpaper.png', bytes: enc.encode('<svg onload=alert(1)></svg>'), compress: false }
    ]);
    let blockedFakePng = false;
    try {
      await pack.inspectSkinPack(fakePngZip, 'evil.qwskin.zip');
    } catch (_) {
      blockedFakePng = true;
    }
    if (!blockedFakePng) errors.push('未能拦截伪装成 PNG 的 SVG/脚本素材');

    let blockedCssInject = false;
    try {
      await pack.inspectSkinPack(JSON.stringify({
        ...sampleManifest,
        assets: {},
        tokens: { ...sampleManifest.tokens, '--ty-theme-primary': '#fff; background: url(https://evil.test)' }
      }));
    } catch (_) {
      blockedCssInject = true;
    }
    if (!blockedCssInject) errors.push('未能拦截含 url(/分号 的 CSS 注入 Token');

    // 3b. Reject token KEY CSS injection & JSON Unicode escape bypass (\u0075rl()
    let blockedKeyInject = false;
    try {
      await pack.inspectSkinPack(JSON.stringify({
        ...sampleManifest,
        assets: {},
        tokens: {
          ...sampleManifest.tokens,
          '--ty-theme-primary: #fff; } body { display: none': '#fff'
        }
      }));
    } catch (_) {
      blockedKeyInject = true;
    }
    if (!blockedKeyInject) errors.push('未能拦截 Token 键名注入攻击');

    let blockedUnicodeBypass = false;
    try {
      const unicodeEvilJson = JSON.stringify({
        ...sampleManifest,
        assets: {},
        description: 'PLACEHOLDER'
      }).replace('PLACEHOLDER', '\\u0075rl(https://evil.example/leak)');
      await pack.inspectSkinPack(unicodeEvilJson);
    } catch (_) {
      blockedUnicodeBypass = true;
    }
    if (!blockedUnicodeBypass) errors.push('未能拦截 JSON Unicode 转义绕过 (\\u0075rl)');

    // 3c. Reject unparseable color names & verify particleTheme rgba -> #RRGGBB normalization
    let blockedBadColor = false;
    try {
      await pack.inspectSkinPack(JSON.stringify({
        ...sampleManifest,
        assets: {},
        tokens: { ...sampleManifest.tokens, '--ty-text-primary': 'white' }
      }));
    } catch (_) {
      blockedBadColor = true;
    }
    if (!blockedBadColor) errors.push('未能拦截非标准颜色名 Token (white)');

    const rgbaParticleInspected = await pack.inspectSkinPack(JSON.stringify({
      ...sampleManifest,
      assets: {},
      particleTheme: { type: 'pearls', colors: ['rgba(92, 214, 208, 0.8)', '#ff88cc'], count: 24 }
    }));
    if (
      !rgbaParticleInspected.manifest.particleTheme.colors.every(c => /^#[0-9a-f]{6}$/i.test(c))
    ) {
      errors.push(`particleTheme.colors 未规范化为 #RRGGBB: ${JSON.stringify(rgbaParticleInspected.manifest.particleTheme.colors)}`);
    }

    // 3d. Verify tokenEngine preserves ALL 7 derived Qianwen namespaces while dropping malicious external keys
    const mockStyle = { textContent: '', id: '', setAttribute() {} };
    // The desktop client owns its theme. Even a write of the same value notifies its observers.
    const nativeWrites = [];
    function mockRoot(name) {
      const attrs = new Map([['data-theme', 'auto'], ['data-theme-actual', 'light'], ['color-scheme-lock', 'light']]);
      return {
        getAttribute(key) { return attrs.get(key) ?? null; },
        setAttribute(key, value) {
          if (!key.startsWith('data-qw-')) nativeWrites.push(`${name} set ${key}`);
          attrs.set(key, value);
        },
        removeAttribute(key) {
          if (!key.startsWith('data-qw-')) nativeWrites.push(`${name} remove ${key}`);
          attrs.delete(key);
        }
      };
    }
    const quark = mockRoot('.quark-root');
    const mockDoc = {
      documentElement: mockRoot('html'),
      head: { appendChild() {} },
      body: null,
      getElementById() { return mockStyle; },
      createElement() { return mockStyle; },
      querySelector(sel) { return sel === '.quark-root' ? quark : null; },
      querySelectorAll() { return []; }
    };
    sandbox.document = mockDoc;
    const te = sandbox.__QWEN_SKIN_TOKEN_ENGINE__;
    te.apply({
      id: 'ns-test',
      baseGround: 'dark',
      tokens: {
        ...sampleManifest.tokens,
        '--evil-external-key': 'red',
        '--ty-theme-primary; } body { display: none': '#fff'
      },
      defaults: { surfaceOpacity: 0.8, scrimOpacity: 0.7, radiusStyle: 'soft' }
    }, { surfaceOpacity: 0.8, scrimOpacity: 0.7, radiusStyle: 'soft' });
    const cssOut = mockStyle.textContent || '';
    if (mockDoc.documentElement.getAttribute('data-qw-ground') !== 'dark' || !cssOut.includes('color-scheme: dark')) {
      errors.push('客户端保持浅色时，深色皮肤仍须通过插件属性和 CSS 生效');
    }
    for (const requiredPrefix of [
      '--ty-theme-primary:',
      '--quark-pc-color-',
      '--qwen-pc-color-',
      '--color-Text_Black:',
      '--ant-color-primary:',
      '--workbench-question-background:',
      '--chat-input-glow-',
      '--qk-md-code-light-code-pre-bg:',
      '--qk-md-code-dark-code-pre-bg:',
      '[data-snapshot-workbench-detail-panel="true"]',
      '[data-task-center-top-bar="true"]::before',
      '[data-preview-surface="true"]',
      '[data-slot="switch"][data-state="checked"]',
      '[data-user-query-block="true"]',
      '[data-role="user"] [data-question-collapsed]'
    ]) {
      if (!cssOut.includes(requiredPrefix)) {
        errors.push(`tokenEngine 输出 CSS 遗漏关键适配规则/命名空间: ${requiredPrefix}`);
      }
    }
    if (cssOut.includes('--evil-external-key') || cssOut.includes('display: none')) {
      errors.push('tokenEngine 未能拦截非法外部 Token 键名');
    }

    // 3e. Verify light-skin rice-paper preservation (ink-jade) & clean shell-attr teardown on clear()
    const inkSkin = JSON.parse(
      fs.readFileSync(path.join(SKINS_SRC_DIR, '05-ink-jade', 'skin.json'), 'utf8')
    );
    te.apply(inkSkin, inkSkin.defaults);
    const inkCssOut = mockStyle.textContent || '';
    if (!inkCssOut.includes('#f7f6f1')) {
      errors.push('浅色皮肤 ink-jade 宣纸底色 (#f7f6f1) 被意外扁平化覆盖');
    }
    let residualRemoved = false;
    mockDoc.querySelectorAll = sel =>
      sel === '[data-qw-shell-layer]'
        ? [{ removeAttribute(a) { if (a === 'data-qw-shell-layer') residualRemoved = true; } }]
        : [];
    te.clear();
    if (nativeWrites.length) errors.push(`换肤或清理改写了客户端原生属性: ${nativeWrites.join(', ')}`);
    if (mockDoc.documentElement.getAttribute('data-qw-ground') || quark.getAttribute('data-qw-skin')) {
      errors.push('关闭皮肤后插件属性未清除');
    }
    if (!residualRemoved) {
      errors.push('tokenEngine.clear() 未兜底清理页面残留的 data-qw-shell-layer 属性');
    }

    // 4. Markdown fenced JSON paste tolerance
    const fenced = '```json\n' + JSON.stringify({ ...sampleManifest, assets: {} }) + '\n```';
    const pastedInspected = await pack.inspectSkinPack(fenced, 'pasted.json');
    if (pastedInspected.format !== 'json' || pastedInspected.manifest.id !== 'test-diy-aurora') {
      errors.push('未能正确解析带 Markdown 围栏的粘贴 JSON');
    }

    // 5. AI reply with prose around the ```json block still imports
    const proseReply = '好的，这是你的皮肤：\n\n' + fenced + '\n\n拖进设置中心即可。';
    const proseInspected = await pack.inspectSkinPack(proseReply, 'pasted.txt').catch(e => ({ error: e.message }));
    if (!proseInspected.manifest || proseInspected.manifest.id !== 'test-diy-aurora') {
      errors.push(`AI 回复夹带说明文字时粘贴 JSON 失败: ${proseInspected.error || ''}`);
    }

    // 6. The templates in BOTH prompts must import as-is (as pasted JSON and as a wallpaper-only zip), and a pack that
    //    references an image the AI failed to generate must import with a warning instead of being rejected
    for (const [loc, prompt] of [['zh', zhPrompt], ['en', enPrompt]]) {
      const tpl = (prompt.match(/```json\n([\s\S]*?)\n```/) || [])[1];
      if (!tpl) { errors.push(`${loc} 提示词缺少 skin.json 模板`); continue; }
      try {
        const asJson = await pack.inspectSkinPack(tpl, 'skin.json');
        const w = (asJson.contrast && asJson.contrast.warnings) || [];
        if (w.length) errors.push(`${loc} 提示词模板导入有警告: ${w.join(' / ')}`);
        const tplZip = await pack.buildZipArchive([
          { name: 'skin.json', bytes: enc.encode(tpl), compress: true },
          { name: 'assets/wallpaper.jpg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]), compress: false }
        ]);
        const asZip = await pack.inspectSkinPack(new Uint8Array(await tplZip.arrayBuffer()), 'tpl.qwskin.zip');
        if (!asZip.bundledAssets.some(a => a.slots.includes('wallpaper'))) errors.push(`${loc} 提示词模板打包后壁纸未识别`);
      } catch (e) {
        errors.push(`${loc} 提示词模板无法导入: ${e.message}`);
      }
    }
    const missManifest = { ...sampleManifest, assets: { wallpaper: 'assets/wallpaper.png', mascotChibi: 'assets/mascot-chibi.png' }, defaults: { mascotMode: 'chibi' } };
    const missZip = await pack.buildZipArchive([
      { name: 'skin.json', bytes: enc.encode(JSON.stringify(missManifest)), compress: true },
      { name: 'assets/wallpaper.png', bytes: minimalPng, compress: false }
    ]);
    try {
      const miss = await pack.inspectSkinPack(new Uint8Array(await missZip.arrayBuffer()), 'miss.qwskin.zip');
      if (!(miss.contrast.warnings || []).some(w => w.includes('mascot-chibi'))) errors.push('缺失图片未给出跳过警告');
      if (miss.manifest.defaults.mascotMode !== 'none') errors.push('挂件图缺失时 mascotMode 未回退为 none');
    } catch (e) {
      errors.push(`引用了缺失图片的皮肤包被整包拒收: ${e.message}`);
    }
    // A light skin must never play a dark-stage intro (white title on a light picture is unreadable) — and vice versa
    const lightTokens = { ...sampleManifest.tokens, '--ty-theme-primary': '#2f6f62', '--ty-background-base': '#f7f4ee', '--ty-background-pc-sidebar': '#efe9df', '--ty-background-card': '#ffffff', '--ty-text-primary': '#1d2330', '--ty-text-secondary': '#4a5566', '--ty-text-caption': '#6b7686' };
    for (const [ground, style, want] of [['light', 'sakura', 'milktea'], ['light', 'breeze', 'breeze'], ['dark', 'milktea', 'porcelain'], ['dark', 'veil', 'veil']]) {
      const m = { ...sampleManifest, baseGround: ground, tokens: ground === 'light' ? lightTokens : sampleManifest.tokens, assets: {}, intro: { style, title: '测试' } };
      const r = await pack.inspectSkinPack(JSON.stringify(m), 'g.json');
      if (r.manifest.intro.style !== want) errors.push(`${ground} 皮肤的开场风格 ${style} 应为 ${want}，实际 ${r.manifest.intro.style}`);
    }
    // Opaque mascot (RGB PNG, colour type 2) renders as a solid box: warned and never enabled by default
    const opaquePng = minimalPng.slice(); opaquePng[25] = 2;
    const opaqueZip = await pack.buildZipArchive([
      { name: 'skin.json', bytes: enc.encode(JSON.stringify({ ...sampleManifest, assets: { wallpaper: 'assets/wallpaper.png', mascotChibi: 'assets/mascot-chibi.png' }, defaults: { mascotMode: 'chibi' } })), compress: true },
      { name: 'assets/wallpaper.png', bytes: minimalPng, compress: false },
      { name: 'assets/mascot-chibi.png', bytes: opaquePng, compress: false }
    ]);
    const opaque = await pack.inspectSkinPack(new Uint8Array(await opaqueZip.arrayBuffer()), 'o.qwskin.zip');
    if (opaque.manifest.defaults.mascotMode !== 'none' || !(opaque.contrast.warnings || []).some(w => w.includes('透明通道'))) {
      errors.push('不透明挂件图必须提示并默认关闭挂件');
    }
    // A pack's own curtainColor survives import
    const curtainR = await pack.inspectSkinPack(JSON.stringify({ ...sampleManifest, assets: {}, intro: { style: 'veil', curtainColor: '#8a2b3c' } }), 'c.json');
    if (curtainR.manifest.intro.curtainColor !== '#8a2b3c') errors.push('intro.curtainColor 未被导入保留');

    // Motion slots are built-in only: a pack declaring wallpaperVideo imports as a still skin, mp4 bytes posing as a
    // .jpg are rejected by the magic check, and exporting a built-in motion skin ships its posters only
    const tinyMp4 = new Uint8Array(fs.readFileSync(TINY_MP4));
    const videoManifest = { ...sampleManifest, assets: { wallpaper: 'assets/wallpaper.png', wallpaperVideo: 'assets/wallpaper.mp4' } };
    const videoZip = await pack.buildZipArchive([
      { name: 'skin.json', bytes: enc.encode(JSON.stringify(videoManifest)), compress: true },
      { name: 'assets/wallpaper.png', bytes: minimalPng, compress: false },
      { name: 'assets/wallpaper.mp4', bytes: tinyMp4, compress: false }
    ]);
    try {
      const vi = await pack.inspectSkinPack(new Uint8Array(await videoZip.arrayBuffer()), 'video.qwskin.zip');
      if (vi.manifest.assets && 'wallpaperVideo' in vi.manifest.assets) errors.push('便携包导入后 manifest 不应保留 wallpaperVideo 槽位');
      if (vi.bundledAssets.some(a => a.slots.includes('wallpaperVideo') || /mp4/i.test(a.mime))) errors.push('便携包不应导入视频素材');
      if (!vi.bundledAssets.some(a => a.slots.includes('wallpaper'))) errors.push('带 wallpaperVideo 的便携包丢失了壁纸图片');
    } catch (e) {
      errors.push(`带 wallpaperVideo 的便携包导入报错: ${e.message}`);
    }
    const disguisedZip = await pack.buildZipArchive([
      { name: 'skin.json', bytes: enc.encode(JSON.stringify({ ...sampleManifest, assets: { wallpaper: 'assets/wallpaper.jpg' } })), compress: true },
      { name: 'assets/wallpaper.jpg', bytes: tinyMp4, compress: false }
    ]);
    let blockedDisguisedMp4 = false;
    try { await pack.inspectSkinPack(new Uint8Array(await disguisedZip.arrayBuffer()), 'mp4.qwskin.zip'); } catch (_) { blockedDisguisedMp4 = true; }
    if (!blockedDisguisedMp4) errors.push('未能拦截冒充 wallpaper.jpg 的 MP4');

    const velvetPacked = JSON.parse(fs.readFileSync(EXT_SKINS_INDEX, 'utf8')).skins.find(sk => sk.id === 'velvet-veil');
    if (!velvetPacked || !velvetPacked.assets.wallpaperVideo) {
      errors.push('index.json 中帘影流光缺少 wallpaperVideo，无法验证导出');
    } else {
      const exported = await pack.exportSkinToZip(velvetPacked, null, async ref => new Blob([fs.readFileSync(path.join(EXT_DIR, ref))]));
      const entries = await pack.parseZipArchive(new Uint8Array(await exported.blob.arrayBuffer()));
      const names = [...entries.keys()].sort();
      const want = ['assets/intro-image.jpg', 'assets/mascot-chibi.png', 'assets/mascot-fullbody.png', 'assets/wallpaper.jpg', 'skin.json'];
      if (JSON.stringify(names) !== JSON.stringify(want)) errors.push(`导出帘影流光应只含图片，实际 ${names.join(', ')}`);
      const exportedManifest = JSON.parse(new TextDecoder().decode(entries.get('skin.json')));
      if (Object.keys(exportedManifest.assets).some(k => k in VIDEO_SLOTS)) errors.push('导出的 skin.json 不应含视频槽位');
      const reimported = await pack.inspectSkinPack(new Uint8Array(await exported.blob.arrayBuffer()), 'velvet.qwskin.zip');
      if (!reimported.bundledAssets.some(a => a.slots.includes('introImage'))) errors.push('导出的帘影流光重新导入后缺少开场图');
    }

    if (errors.length === 0) {
      details.push('ZIP 打包/套壳解包/__MACOSX 过滤、真实图片魔数、CSS 注入拦截、围栏 JSON 粘贴与 AI 提示词全部通过');
      details.push('视频槽位不进便携包：导入忽略 wallpaperVideo、mp4 冒充 jpg 被拒、导出帘影流光只含海报且可重新导入');
      details.push('中英提示词模板可原样导入、AI 回复夹带说明文字可粘贴、缺失图片跳过并警告');
    }
  } catch (err) {
    errors.push(`皮肤包引擎自测异常: ${err.message}`);
  }

  record('7. 便携皮肤包 (.qwskin.zip) 编解码与安全校验', errors.length === 0, errors.length ? errors : details);
}

/* --------------------------------------------------------------------------
 * Run all checks
 * -------------------------------------------------------------------------- */
console.log('\n╔══════════════════════════════════════════════════════════════╗');
console.log('║        qwen-skin-plugin · Quality Gate Verification         ║');
console.log('╚══════════════════════════════════════════════════════════════╝\n');

checkManifest();
checkJsSyntax();
const sourceIds = checkSourceSkins();
checkAntiUpgradeRegression();
checkBundledSkinsIndex(sourceIds);
await checkCdpDesktopDaemon();
await checkSkinPackEngine();

const passed = results.filter(r => r.ok).length;
const failed = results.length - passed;

console.log('\n────────────────────────────────────────────────────────────────');
console.log(`质检结果: ${passed}/${results.length} 通过` + (failed ? `，${failed} 项失败` : '（全部通过 ✓）'));
console.log('────────────────────────────────────────────────────────────────\n');

process.exit(failed === 0 ? 0 : 1);

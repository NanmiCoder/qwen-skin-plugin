#!/usr/bin/env node
/**
 * qwen-skin-plugin · 动态素材作者工具（零依赖 Node.js ESM，需要本机 ffmpeg / ffprobe，仅皮肤作者使用）
 *
 * 用法：
 *   node scripts/encode-motion.mjs encode <源视频> --slot wallpaper|intro --out-dir <skins/xx/assets> [--no-poster]
 *       按契约规格 2-pass 重编码，默认随后导出海报（第 0 帧）并重算 motion.lock.json
 *         wallpaper → wallpaper.mp4：2560×1440、H.264 High、3 Mbps、yuv420p 限定范围 bt709（全范围 bt601 源自动转换）
 *         intro     → intro.mp4    ：1920×1080、H.264 High、2.5 Mbps、yuv420p 限定范围 bt709
 *       两者都是单 GOP（关键帧间隔按源帧数自适应，第 0 帧是唯一 I 帧）、+faststart、去掉音轨，
 *       VUI 与容器 colr 都写入 bt709 / 限定范围标签，帧数与帧率保持源不变（无缝循环原样保留）。
 *   node scripts/encode-motion.mjs poster <视频> --slot wallpaper|intro [--out <jpg>]
 *       用正确的色彩矩阵（bt709 限定范围 → JPEG 的 bt601 全范围）导出第 0 帧海报 wallpaper.jpg / intro.jpg
 *   node scripts/encode-motion.mjs lock <皮肤目录>
 *       按 skin.json 的 wallpaperVideo / introVideo 及其海报重算 assets/motion.lock.json
 *
 * 构建门禁（build-extension / verify-plugin）只校验 lock 中的 sha256，不依赖 ffmpeg。
 * 取景重构（缩放、移位、延展背景）属于一次性美术处理，请在 encode 之前单独完成，本脚本不做裁切或构图。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { MOTION_LOCK_FILE, MOTION_LOCK_TOOL, VIDEO_SLOTS, sha256 } from './lib/media-probe.mjs';

const SLOT_PROFILES = {
  wallpaper: { file: 'wallpaper.mp4', poster: 'wallpaper.jpg', width: 2560, height: 1440, kbps: 3000, level: '5.1' },
  intro: { file: 'intro.mp4', poster: 'intro.jpg', width: 1920, height: 1080, kbps: 2500, level: '4.1' }
};

function fail(msg) {
  console.error(`[encode-motion] ${msg}`);
  process.exit(1);
}

function parseFlags(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i += 1; }
    } else out._.push(a);
  }
  return out;
}

function run(cmd, args) {
  return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

function probeColor(src) {
  try {
    const out = run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,color_range,color_space', '-of', 'json', src]);
    const s = (JSON.parse(out).streams || [])[0] || {};
    const full = s.color_range === 'pc' || /^yuvj/.test(s.pix_fmt || '');
    const matrix = /bt709/.test(s.color_space || '') ? 'bt709' : (s.color_space ? 'bt601' : (full ? 'bt601' : 'bt709'));
    return { inRange: full ? 'full' : 'tv', inMatrix: matrix };
  } catch (_) {
    return { inRange: 'tv', inMatrix: 'bt709' };
  }
}

function countFrames(src) {
  try {
    const out = run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets,nb_frames', '-of', 'json', src]);
    const st = (JSON.parse(out).streams || [])[0] || {};
    const n = Number(st.nb_read_packets) || Number(st.nb_frames) || 0;
    if (n > 0) return n;
  } catch (_) {}
  fail(`无法统计源视频帧数: ${src}`);
}

// colour tags written into the H.264 VUI (bitstream) as well as the container (colr), without touching pixels
const H264_COLOUR_BSF = 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0';

function encode(src, slot, outDir) {
  const prof = SLOT_PROFILES[slot];
  if (!prof) fail(`未知 --slot ${slot}（可选 wallpaper | intro）`);
  if (!fs.existsSync(src)) fail(`源视频不存在: ${src}`);
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, prof.file);
  const { inRange, inMatrix } = probeColor(src);
  // single GOP whatever the clip length: the keyframe interval is longer than the clip, so frame 0 is the only I frame
  const gop = String(countFrames(src) + 1);
  const vf = `scale=${prof.width}:${prof.height}:flags=lanczos:in_range=${inRange}:out_range=tv:in_color_matrix=${inMatrix}:out_color_matrix=bt709,format=yuv420p`;
  const common = [
    '-an', '-vf', vf, '-c:v', 'libx264', '-preset', 'veryslow', '-tune', 'animation',
    '-profile:v', 'high', '-level:v', prof.level,
    '-b:v', `${prof.kbps}k`, '-maxrate', `${Math.round(prof.kbps * 1.5)}k`, '-bufsize', `${prof.kbps * 2}k`,
    '-g', gop, '-keyint_min', gop, '-sc_threshold', '0',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-map_metadata', '-1'
  ];
  const logBase = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qw-motion-')), 'pass');
  console.log(`→ ${slot}: ${src} → ${out}（${prof.width}×${prof.height} ${prof.kbps} kbps，源 ${inRange}/${inMatrix}）`);
  run('ffmpeg', ['-y', '-v', 'error', '-i', src, ...common, '-pass', '1', '-passlogfile', logBase, '-f', 'mp4', os.platform() === 'win32' ? 'NUL' : '/dev/null']);
  run('ffmpeg', ['-y', '-v', 'error', '-i', src, ...common, '-pass', '2', '-passlogfile', logBase,
    '-bsf:v', H264_COLOUR_BSF, '-movflags', '+faststart+write_colr', out]);
  fs.rmSync(path.dirname(logBase), { recursive: true, force: true });
  return out;
}

function poster(video, slot, outPath) {
  const prof = SLOT_PROFILES[slot];
  if (!prof) fail(`未知 --slot ${slot}（可选 wallpaper | intro）`);
  if (!fs.existsSync(video)) fail(`视频不存在: ${video}`);
  const out = outPath || path.join(path.dirname(video), prof.poster);
  run('ffmpeg', [
    '-y', '-v', 'error', '-i', video, '-frames:v', '1',
    '-vf', 'scale=in_color_matrix=bt709:in_range=tv:out_color_matrix=bt601:out_range=pc,format=yuvj420p',
    '-q:v', '2', out
  ]);
  console.log(`→ 海报（第 0 帧）: ${out}`);
  return out;
}

function lock(skinDir) {
  const manifestPath = path.join(skinDir, 'skin.json');
  if (!fs.existsSync(manifestPath)) fail(`未找到 ${manifestPath}`);
  const assets = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).assets || {};
  const out = {};
  for (const [slot, rule] of Object.entries(VIDEO_SLOTS)) {
    if (!assets[slot]) continue;
    if (!assets[rule.poster]) fail(`assets.${slot} 缺少配对海报 assets.${rule.poster}`);
    const video = fs.readFileSync(path.join(skinDir, assets[slot]));
    const posterBuf = fs.readFileSync(path.join(skinDir, assets[rule.poster]));
    out[slot] = { video: sha256(video), poster: sha256(posterBuf), frame: 0, tool: MOTION_LOCK_TOOL };
  }
  const lockPath = path.join(skinDir, 'assets', MOTION_LOCK_FILE);
  if (!Object.keys(out).length) {
    fs.rmSync(lockPath, { force: true });
    console.log('→ skin.json 未声明动态素材，已移除 lock');
    return;
  }
  fs.writeFileSync(lockPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`→ 已写入 ${lockPath}`);
}

const [cmd, ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);
if (cmd === 'encode') {
  const [src] = flags._;
  if (!src || !flags.slot || !flags['out-dir']) fail('用法: encode <源视频> --slot wallpaper|intro --out-dir <皮肤 assets 目录>');
  const out = encode(path.resolve(src), flags.slot, path.resolve(flags['out-dir']));
  if (!flags['no-poster']) {
    poster(out, flags.slot);
    const skinDir = path.dirname(path.resolve(flags['out-dir']));
    if (fs.existsSync(path.join(skinDir, 'skin.json'))) lock(skinDir);
  }
} else if (cmd === 'poster') {
  const [video] = flags._;
  if (!video || !flags.slot) fail('用法: poster <视频> --slot wallpaper|intro [--out <jpg>]');
  poster(path.resolve(video), flags.slot, flags.out ? path.resolve(flags.out) : '');
} else if (cmd === 'lock') {
  const [skinDir] = flags._;
  if (!skinDir) fail('用法: lock <皮肤目录>');
  lock(path.resolve(skinDir));
} else {
  fail('子命令: encode | poster | lock（详见文件头注释）');
}

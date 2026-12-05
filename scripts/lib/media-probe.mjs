/**
 * qwen-skin-plugin · 素材类型探测（零依赖，build-extension 与 verify-plugin 共用）
 *
 *  - detectImageKind(buf)  : PNG / JPEG / WebP 魔数识别（与 extension/src/skinPack.js 的导入校验一致）
 *  - readImageSize(buf)    : 读取上述三种图片的像素宽高
 *  - probeMp4(buf)         : 解析 MP4 box 树：ftyp、视频/音频轨数、视频编码、tkhd 宽高、mvhd 时长、moov 是否在 mdat 之前、
 *                            avcC（profile / SPS VUI：色彩范围与 primaries/transfer/matrix）、colr(nclx)、stsz 帧数、stss 关键帧数
 *  - checkSkinMedia(...)   : 皮肤包素材门禁（图片槽位必须是图片；视频槽位的编码/体积/成对/海报尺寸/motion.lock.json）
 *
 * 动态素材（wallpaperVideo / introVideo）只给内置皮肤用，生成与重算 lock 见 scripts/encode-motion.mjs。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const IMAGE_SLOTS = ['wallpaper', 'introImage', 'introPortrait', 'mascotChibi', 'mascotFullbody'];

// 视频槽位 → 必须同时存在的海报槽位 + 体积上限
export const VIDEO_SLOTS = {
  wallpaperVideo: { poster: 'wallpaper', maxBytes: 4 * 1024 * 1024 },
  introVideo: { poster: 'introImage', maxBytes: 2 * 1024 * 1024 }
};

export const MAX_VIDEO_WIDTH = 2560;
export const MAX_VIDEO_HEIGHT = 1440;
export const MOTION_LOCK_FILE = 'motion.lock.json';
export const MOTION_LOCK_TOOL = 1;

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function detectImageKind(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'webp';
  return null;
}

export function readImageSize(buf) {
  const kind = detectImageKind(buf);
  try {
    if (kind === 'png') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (kind === 'jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i += 1; continue; }
        const marker = buf[i + 1];
        if (marker === 0xff) { i += 1; continue; }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        const len = buf.readUInt16BE(i + 2);
        const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        i += 2 + len;
      }
      return null;
    }
    if (kind === 'webp') {
      const fourcc = buf.toString('ascii', 12, 16);
      if (fourcc === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (fourcc === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
      if (fourcc === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
    }
  } catch (_) {}
  return null;
}

function readBoxes(buf, start, end) {
  const out = [];
  let off = start;
  while (off + 8 <= end) {
    let size = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    let header = 8;
    if (size === 1) {
      if (off + 16 > end) break;
      size = Number(buf.readBigUInt64BE(off + 8));
      header = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (size < header || off + size > end) {
      out.push({ type, start: off, header, end: end, truncated: true });
      break;
    }
    out.push({ type, start: off, header, end: off + size });
    off += size;
  }
  return out;
}

const child = (buf, box, type) => readBoxes(buf, box.start + box.header, box.end).find(b => b.type === type) || null;

/* ---- H.264 SPS (only what the gate needs: profile, chroma, VUI video_signal_type) ---- */
function unescapeRbsp(nal) {
  const out = [];
  for (let i = 0; i < nal.length; i++) {
    if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0 && out.length >= 2 && out[out.length - 1] === 0 && out[out.length - 2] === 0) continue;
    out.push(nal[i]);
  }
  return Uint8Array.from(out);
}
function bitReader(bytes) {
  let pos = 0;
  const u = n => {
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (pos >= bytes.length * 8) throw new Error('SPS 越界');
      v = v * 2 + ((bytes[pos >> 3] >> (7 - (pos & 7))) & 1);
      pos += 1;
    }
    return v;
  };
  const ue = () => { let z = 0; while (u(1) === 0) { z += 1; if (z > 31) throw new Error('SPS ue 溢出'); } return (2 ** z - 1) + (z ? u(z) : 0); };
  const se = () => { const k = ue(); return k & 1 ? (k + 1) / 2 : -(k / 2); };
  return { u, ue, se };
}
export function parseSps(nal) {
  const r = bitReader(unescapeRbsp(nal.subarray(1))); // skip NAL header
  const sps = { profileIdc: r.u(8) };
  r.u(8); // constraint flags
  sps.levelIdc = r.u(8);
  r.ue(); // seq_parameter_set_id
  sps.chromaFormatIdc = 1;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(sps.profileIdc)) {
    sps.chromaFormatIdc = r.ue();
    if (sps.chromaFormatIdc === 3) r.u(1);
    sps.bitDepthLuma = r.ue() + 8;
    r.ue(); r.u(1);
    if (r.u(1)) {
      for (let i = 0; i < (sps.chromaFormatIdc !== 3 ? 8 : 12); i++) {
        if (!r.u(1)) continue;
        let last = 8, next = 8;
        for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
          if (next !== 0) next = (last + r.se() + 256) % 256;
          last = next === 0 ? last : next;
        }
      }
    }
  }
  r.ue(); // log2_max_frame_num_minus4
  const pocType = r.ue();
  if (pocType === 0) r.ue();
  else if (pocType === 1) { r.u(1); r.se(); r.se(); const n = r.ue(); for (let i = 0; i < n; i++) r.se(); }
  r.ue(); r.u(1);
  r.ue(); r.ue(); // pic size in mbs
  if (!r.u(1)) r.u(1); // frame_mbs_only / mb_adaptive
  r.u(1);
  if (r.u(1)) { r.ue(); r.ue(); r.ue(); r.ue(); }
  sps.vui = false;
  if (r.u(1)) {
    sps.vui = true;
    if (r.u(1)) { if (r.u(8) === 255) { r.u(16); r.u(16); } }
    if (r.u(1)) r.u(1);
    if (r.u(1)) {
      sps.videoFormat = r.u(3);
      sps.fullRange = r.u(1) === 1;
      if (r.u(1)) { sps.primaries = r.u(8); sps.transfer = r.u(8); sps.matrix = r.u(8); }
    }
  }
  return sps;
}

/**
 * 解析 MP4/ISO-BMFF 元数据（不解码）。返回：
 * { ok, error, ftyp, brands, faststart, videoTracks, audioTracks, hasAudio, codec, width, height, durationSec }
 */
export function probeMp4(buf) {
  const res = {
    ok: false, error: '', ftyp: false, brands: [], faststart: false,
    videoTracks: 0, audioTracks: 0, hasAudio: false, codec: '', width: 0, height: 0, durationSec: 0,
    profile: '', profileIdc: 0, levelIdc: 0, chromaFormatIdc: 0, bitDepth: 0,
    fullRange: null, primaries: null, transfer: null, matrix: null, colr: null,
    sampleCount: 0, syncSamples: -1 // -1 = no stss box → every sample is a sync sample
  };
  if (!buf || buf.length < 16) { res.error = '文件过短'; return res; }
  try {
    const top = readBoxes(buf, 0, buf.length);
    const ftyp = top.find(b => b.type === 'ftyp');
    const moov = top.find(b => b.type === 'moov');
    const mdat = top.find(b => b.type === 'mdat');
    if (!ftyp || top[0].type !== 'ftyp') { res.error = '缺少 ftyp（不是 MP4）'; return res; }
    res.ftyp = true;
    const fs0 = ftyp.start + ftyp.header;
    res.brands.push(buf.toString('latin1', fs0, fs0 + 4));
    for (let o = fs0 + 8; o + 4 <= ftyp.end; o += 4) res.brands.push(buf.toString('latin1', o, o + 4));
    if (!moov || moov.truncated) { res.error = '缺少完整的 moov'; return res; }
    res.faststart = !mdat || moov.start < mdat.start;

    const mvhd = child(buf, moov, 'mvhd');
    if (mvhd) {
      const p = mvhd.start + mvhd.header;
      const v = buf[p];
      const timescale = v === 1 ? buf.readUInt32BE(p + 20) : buf.readUInt32BE(p + 12);
      const duration = v === 1 ? Number(buf.readBigUInt64BE(p + 24)) : buf.readUInt32BE(p + 16);
      if (timescale) res.durationSec = duration / timescale;
    }

    for (const trak of readBoxes(buf, moov.start + moov.header, moov.end).filter(b => b.type === 'trak')) {
      const mdia = child(buf, trak, 'mdia');
      const hdlr = mdia && child(buf, mdia, 'hdlr');
      const handler = hdlr ? buf.toString('latin1', hdlr.start + hdlr.header + 8, hdlr.start + hdlr.header + 12) : '';
      if (handler === 'soun') { res.audioTracks += 1; continue; }
      if (handler !== 'vide') continue;
      res.videoTracks += 1;
      const tkhd = child(buf, trak, 'tkhd');
      if (tkhd && !res.width) {
        const p = tkhd.start + tkhd.header;
        const base = buf[p] === 1 ? p + 4 + 32 : p + 4 + 20; // version/flags + times/ids/duration
        const wOff = base + 8 + 2 + 2 + 2 + 2 + 36;           // reserved, layer, alt group, volume, reserved, matrix
        res.width = Math.round(buf.readUInt32BE(wOff) / 65536);
        res.height = Math.round(buf.readUInt32BE(wOff + 4) / 65536);
      }
      const minf = mdia && child(buf, mdia, 'minf');
      const stbl = minf && child(buf, minf, 'stbl');
      const stsd = stbl && child(buf, stbl, 'stsd');
      if (stsd && !res.codec) {
        const p = stsd.start + stsd.header + 8; // version/flags + entry_count
        res.codec = buf.toString('latin1', p + 4, p + 8);
        const entryEnd = p + buf.readUInt32BE(p);
        if (res.codec === 'avc1' || res.codec === 'avc3') {
          // VisualSampleEntry: 8 header + 78 fixed bytes, then child boxes (avcC, colr, pasp, btrt…)
          for (const b of readBoxes(buf, p + 86, Math.min(entryEnd, stsd.end))) {
            const q = b.start + b.header;
            if (b.type === 'avcC') {
              res.profileIdc = buf[q + 1];
              res.levelIdc = buf[q + 3];
              const nSps = buf[q + 5] & 0x1f;
              if (nSps > 0) {
                const len = buf.readUInt16BE(q + 6);
                const sps = parseSps(buf.subarray(q + 8, q + 8 + len));
                res.chromaFormatIdc = sps.chromaFormatIdc;
                res.bitDepth = sps.bitDepthLuma || 8;
                if (typeof sps.fullRange === 'boolean') res.fullRange = sps.fullRange;
                if (sps.matrix !== undefined) { res.primaries = sps.primaries; res.transfer = sps.transfer; res.matrix = sps.matrix; }
              }
            } else if (b.type === 'colr' && buf.toString('latin1', q, q + 4) === 'nclx') {
              res.colr = {
                primaries: buf.readUInt16BE(q + 4),
                transfer: buf.readUInt16BE(q + 6),
                matrix: buf.readUInt16BE(q + 8),
                fullRange: (buf[q + 10] & 0x80) !== 0
              };
            }
          }
          res.profile = { 66: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High', 110: 'High 10', 122: 'High 4:2:2', 244: 'High 4:4:4' }[res.profileIdc] || String(res.profileIdc);
        }
      }
      const stsz = stbl && child(buf, stbl, 'stsz');
      if (stsz && !res.sampleCount) res.sampleCount = buf.readUInt32BE(stsz.start + stsz.header + 8);
      const stss = stbl && child(buf, stbl, 'stss');
      if (stss && res.syncSamples < 0) res.syncSamples = buf.readUInt32BE(stss.start + stss.header + 4);
    }
    res.hasAudio = res.audioTracks > 0;
    res.ok = true;
  } catch (err) {
    res.error = `MP4 解析失败: ${err.message}`;
  }
  return res;
}

export function readMotionLock(skinDir) {
  const lockPath = path.join(skinDir, 'assets', MOTION_LOCK_FILE);
  if (!fs.existsSync(lockPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch (_) {
    return { __invalid: true };
  }
}

/**
 * 皮肤素材门禁。skinDir 为皮肤包目录，assets 为 skin.json 的 assets（相对 skinDir 的路径）。
 * 返回错误字符串数组（空数组 = 通过）与 info（视频摘要）。
 */
export function checkSkinMedia(skinDir, assets) {
  const errors = [];
  const info = [];
  if (!assets || typeof assets !== 'object') return { errors, info };
  const readAsset = rel => {
    if (typeof rel !== 'string' || !rel.trim()) return null;
    const abs = path.resolve(skinDir, rel.replace(/^\.?\//, ''));
    if (!abs.startsWith(path.resolve(skinDir) + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
    return fs.readFileSync(abs);
  };

  for (const slot of IMAGE_SLOTS) {
    if (!(slot in assets)) continue;
    const buf = readAsset(assets[slot]);
    if (!buf) continue; // 缺失由既有的存在性检查报告
    if (!detectImageKind(buf)) {
      errors.push(`assets.${slot} 必须是 PNG / JPEG / WebP 图片（魔数校验未通过：${assets[slot]}）；视频请放 wallpaperVideo / introVideo 槽位`);
    }
  }

  const videoSlots = Object.keys(VIDEO_SLOTS).filter(s => s in assets);
  if (!videoSlots.length) return { errors, info };

  const lock = readMotionLock(skinDir);
  if (!lock) errors.push(`有动态素材时必须提供 assets/${MOTION_LOCK_FILE}（运行 node scripts/encode-motion.mjs lock <皮肤目录> 生成）`);
  else if (lock.__invalid) errors.push(`assets/${MOTION_LOCK_FILE} 不是合法 JSON`);

  for (const slot of videoSlots) {
    const rule = VIDEO_SLOTS[slot];
    const buf = readAsset(assets[slot]);
    if (!buf) { errors.push(`assets.${slot} 指向的视频不存在: ${assets[slot]}`); continue; }
    const p = probeMp4(buf);
    const label = `assets.${slot} (${assets[slot]})`;
    if (!p.ok) { errors.push(`${label} 不是有效的 MP4：${p.error}`); continue; }
    if (p.codec !== 'avc1') errors.push(`${label} 编码必须是 H.264 (avc1)，实际 ${p.codec || '未知'}`);
    if (p.profileIdc !== 100) errors.push(`${label} 必须是 H.264 High profile 8bit，实际 ${p.profile || '未知'}`);
    if (p.chromaFormatIdc !== 1 || p.bitDepth !== 8) errors.push(`${label} 必须是 yuv420p 8bit（chroma_format_idc=${p.chromaFormatIdc}, bitDepth=${p.bitDepth}）`);
    if (p.fullRange === true || (p.colr && p.colr.fullRange)) errors.push(`${label} 不允许全范围（yuvj / pc range），请按限定范围 tv 重新编码`);
    const matrix = p.colr ? p.colr.matrix : p.matrix;
    if (matrix !== null && matrix !== undefined && matrix !== 1) errors.push(`${label} 色彩矩阵必须是 bt709（matrix_coefficients=1），实际 ${matrix}`);
    if (p.syncSamples < 0) errors.push(`${label} 缺少 stss（每帧都是关键帧），必须单 GOP：只有第 0 帧是关键帧`);
    else if (p.syncSamples !== 1) errors.push(`${label} 必须单 GOP（只有第 0 帧是关键帧），实际 ${p.syncSamples} 个关键帧`);
    if (p.videoTracks !== 1) errors.push(`${label} 必须只有 1 条视频轨，实际 ${p.videoTracks}`);
    if (p.hasAudio) errors.push(`${label} 不允许带音轨`);
    if (!p.faststart) errors.push(`${label} 必须 faststart（moov 位于 mdat 之前，编码加 -movflags +faststart）`);
    if (!p.width || !p.height || p.width > MAX_VIDEO_WIDTH || p.height > MAX_VIDEO_HEIGHT) {
      errors.push(`${label} 尺寸 ${p.width}×${p.height} 超出 ${MAX_VIDEO_WIDTH}×${MAX_VIDEO_HEIGHT} 上限`);
    }
    if (buf.length > rule.maxBytes) {
      errors.push(`${label} 体积 ${(buf.length / 1048576).toFixed(2)} MB 超过 ${rule.maxBytes / 1048576} MB 上限`);
    }

    const posterRel = assets[rule.poster];
    const poster = posterRel ? readAsset(posterRel) : null;
    if (!posterRel) {
      errors.push(`${label} 必须同时提供海报 assets.${rule.poster}（视频第 0 帧）`);
    } else if (poster) {
      const size = readImageSize(poster);
      if (!size) errors.push(`assets.${rule.poster} 无法读取图片尺寸`);
      else if (size.width !== p.width || size.height !== p.height) {
        errors.push(`海报 assets.${rule.poster} 尺寸 ${size.width}×${size.height} 必须与 ${slot} 的 ${p.width}×${p.height} 一致`);
      }
    }

    if (lock && !lock.__invalid) {
      const entry = lock[slot];
      if (!entry || typeof entry !== 'object') {
        errors.push(`${MOTION_LOCK_FILE} 缺少 ${slot} 条目`);
      } else {
        if (entry.video !== sha256(buf)) errors.push(`${MOTION_LOCK_FILE} 中 ${slot}.video 的 sha256 与视频文件不一致（视频被替换后请重跑 encode-motion）`);
        if (poster && entry.poster !== sha256(poster)) errors.push(`${MOTION_LOCK_FILE} 中 ${slot}.poster 的 sha256 与 assets.${rule.poster} 不一致（海报必须由 encode-motion 从视频第 0 帧导出）`);
        if (entry.frame !== 0) errors.push(`${MOTION_LOCK_FILE} 中 ${slot}.frame 必须为 0`);
      }
    }
    const tag = v => (v === null || v === undefined ? '?' : v);
    info.push(`${slot}: avc1 ${p.profile} ${p.width}×${p.height} ${p.sampleCount}f/${p.syncSamples}key ${p.durationSec.toFixed(2)}s ${(buf.length / 1048576).toFixed(2)} MB ${p.fullRange ? 'pc' : 'tv'} ${tag(p.primaries)}/${tag(p.transfer)}/${tag(p.matrix)}${p.colr ? ' colr' : ''} faststart`);
  }
  return { errors, info };
}

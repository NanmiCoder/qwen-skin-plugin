/* ==========================================================================
   千问大小姐 · Cinematic Intro Engine v2  (introEngine.js)
   --------------------------------------------------------------------------
   「终帧即壁纸」五拍导演：开场直接演出当前皮肤的壁纸本身，最后一帧与
   壁纸层（object-fit: cover + inset -4%）逐像素对齐，主界面原地浮现。

     Beat 0  静场   主题氛围 + 壁纸残影
     Beat 1  勾线   主题笔触从瞳孔出发，沿壁纸真实边缘描出大小姐
     Beat 2  显影   主题遮罩（青花釉 / 奶茶旋涡 / 故障扫描 / 落樱风 / 墨晕 / 灯光）
     Beat 3  点睛   瞳孔高光 + 标题落款
     Beat 4  入场   画布淡出，宿主页 UI 分层入场（由 backdropLayer 驱动）

   时间轴是 t → 画面 的确定性函数（同一 t 必得同一帧），并对外暴露 cues，
   方便宣传片按音乐卡点（opts.timeScale / opts.cues / opts.freezeAt）。
   ========================================================================== */
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const E = {
    linear: t => t,
    inQuad: t => t * t,
    inCubic: t => t * t * t,
    outQuad: t => 1 - (1 - t) * (1 - t),
    outCubic: t => 1 - Math.pow(1 - t, 3),
    outQuart: t => 1 - Math.pow(1 - t, 4),
    outExpo: t => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
    inOutSine: t => -(Math.cos(Math.PI * t) - 1) / 2,
    inOutCubic: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    inOutQuart: t => (t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2)
  };
  const win = (t, a, b) => clamp((t - a) / Math.max(1e-6, b - a));
  /** smooth 0→1→0 envelope peaking at `peak` inside [a, b] */
  const pulse = (t, a, peak, b) => (t <= a || t >= b ? 0 : t < peak ? E.outCubic((t - a) / (peak - a)) : 1 - E.inQuad((t - peak) / (b - peak)));
  /* Curtain bridge palette. No colour = the original deep-violet velvet (built-in 帘影流光, unchanged).
     A colour (DIY skins pass their accent) = velvet dyed in that hue: deep folds on dark skins,
     a lighter mid-tone fabric on light skins so it never slams a dark slab across a pastel picture. */
  function curtainPalette(color, ground) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(color || '').trim());
    if (!m) {
      return {
        base: '#1d0f30', edge: 'rgba(14,6,24,1)', mid: '#43255f', mid2: '#3a1f55',
        hi: (a, b, c) => `rgba(${118 + a * 30 | 0},${78 + b * 20 | 0},${150 + c * 30 | 0},1)`,
        shade: a => `rgba(8,3,14,${a})`, shadow: a => `rgba(6,2,12,${a})`, trail: a => `rgba(30,12,50,${a})`
      };
    }
    const n = parseInt(m[1], 16), c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    const toward = (t, k) => c.map(v => Math.round(v + (t - v) * k));
    const css = (rgb, a = 1) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
    const light = ground === 'light';
    const D = k => toward(0, k), L = k => toward(255, k);
    const hiBase = light ? L(0.22) : D(0.3);
    return {
      base: css(light ? D(0.35) : D(0.8)),
      edge: css(light ? D(0.6) : D(0.92)),
      mid: css(light ? D(0.16) : D(0.62)),
      mid2: css(light ? D(0.24) : D(0.68)),
      hi: (a, b, d) => css(hiBase.map((v, i) => Math.max(0, Math.min(255, Math.round(v + ([a, b, d][i] - 0.5) * 24))))),
      shade: a => css(light ? D(0.7) : D(0.95), light ? a * 0.6 : a),
      shadow: a => css(light ? D(0.6) : D(0.96), light ? a * 0.55 : a),
      trail: a => css(light ? D(0.4) : D(0.75), a)
    };
  }

  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }
  const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    return c;
  }
  function hexRgb(hex) {
    let h = String(hex || '#ffffff').replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16) || 0;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgba = (hex, a) => { const [r, g, b] = hexRgb(hex); return `rgba(${r},${g},${b},${a})`; };
  const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  /* ------------------------------------------------------------------------
     Sprites (pre-rendered once)
     ------------------------------------------------------------------------ */
  const sprites = new Map();
  function sprite(key, size, paint) {
    if (sprites.has(key)) return sprites.get(key);
    const c = makeCanvas(size, size);
    paint(c.getContext('2d'), size);
    sprites.set(key, c);
    return c;
  }
  const glowSprite = hex => sprite('glow' + hex, 64, (g, s) => {
    const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.18, rgba(hex, 0.9));
    gr.addColorStop(0.45, rgba(hex, 0.22));
    gr.addColorStop(1, rgba(hex, 0));
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
  });
  const softSprite = hex => sprite('soft' + hex, 64, (g, s) => {
    const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, rgba(hex, 0.85));
    gr.addColorStop(0.5, rgba(hex, 0.3));
    gr.addColorStop(1, rgba(hex, 0));
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
  });
  const ringSprite = hex => sprite('ring' + hex, 96, (g, s) => {
    const c = s / 2;
    g.strokeStyle = rgba(hex, 0.9); g.lineWidth = 2;
    g.beginPath(); g.arc(c, c, c - 4, 0, TAU); g.stroke();
  });
  const flareSprite = hex => sprite('flare' + hex, 128, (g, s) => {
    const c = s / 2;
    const gr = g.createRadialGradient(c, c, 0, c, c, c * 0.42);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, rgba(hex, 0.7)); gr.addColorStop(1, rgba(hex, 0));
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
    g.globalCompositeOperation = 'lighter';
    const ray = (len, th) => {
      const lg = g.createLinearGradient(c - len / 2, 0, c + len / 2, 0);
      lg.addColorStop(0, rgba(hex, 0)); lg.addColorStop(0.5, 'rgba(255,255,255,0.95)'); lg.addColorStop(1, rgba(hex, 0));
      g.fillStyle = lg; g.fillRect(c - len / 2, c - th / 2, len, th);
    };
    ray(s, 2.4);
    g.save(); g.translate(c, c); g.rotate(Math.PI / 2); g.translate(-c, -c); ray(s * 0.72, 2.2); g.restore();
    g.save(); g.translate(c, c); g.rotate(Math.PI / 4); g.translate(-c, -c); ray(s * 0.34, 1.4); g.restore();
    g.save(); g.translate(c, c); g.rotate(-Math.PI / 4); g.translate(-c, -c); ray(s * 0.34, 1.4); g.restore();
  });
  const petalSprite = (hex, k) => sprite('petal' + hex + k, 40, (g, s) => {
    g.translate(s / 2, s / 2); g.rotate((k / 12) * TAU); g.scale(1, 0.62 + 0.38 * Math.abs(Math.cos(k * 0.9)));
    const gr = g.createLinearGradient(0, -14, 0, 14);
    gr.addColorStop(0, '#fff4f8'); gr.addColorStop(0.55, hex); gr.addColorStop(1, rgba(hex, 0.7));
    g.fillStyle = gr;
    g.beginPath();
    g.moveTo(0, 14); g.bezierCurveTo(11, 6, 10, -9, 3, -14); g.lineTo(0, -10.5); g.lineTo(-3, -14); g.bezierCurveTo(-10, -9, -11, 6, 0, 14);
    g.fill();
  });
  const pearlSprite = () => sprite('pearl', 48, (g, s) => {
    const c = s / 2;
    const gr = g.createRadialGradient(c - 6, c - 7, 1, c, c, c * 0.86);
    gr.addColorStop(0, '#8a6a58'); gr.addColorStop(0.35, '#3c2a22'); gr.addColorStop(1, '#1a110d');
    g.fillStyle = gr; g.beginPath(); g.arc(c, c, c * 0.84, 0, TAU); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.75)'; g.beginPath(); g.ellipse(c - 6, c - 8, 4.5, 2.6, -0.6, 0, TAU); g.fill();
  });

  /* ------------------------------------------------------------------------
     Image loading
     ------------------------------------------------------------------------ */
  const imgCache = new Map();
  function loadImage(src) {
    if (!src) return Promise.reject(new Error('no src'));
    if (!imgCache.has(src)) {
      const p = new Promise((res, rej) => {
        const im = new Image();
        if (!/^(data|blob):/.test(src)) im.crossOrigin = 'anonymous';
        im.decoding = 'async';
        im.onload = () => res(im);
        im.onerror = rej;
        im.src = src;
      });
      p.catch(() => imgCache.delete(src));
      imgCache.set(src, p);
    }
    return imgCache.get(src);
  }
  const analysisCache = new Map();

  /* ------------------------------------------------------------------------
     Edge analysis on the wallpaper exactly as framed on screen.
     Canny-lite (Sobel → NMS → hysteresis) → traced, smoothed pen strokes.
     ------------------------------------------------------------------------ */
  function traceStrokes(source, W, H, key, focus) {
    if (analysisCache.has(key)) return analysisCache.get(key);
    const aw = Math.min(760, Math.round(W)), ah = Math.max(2, Math.round(aw * H / W));
    const c = makeCanvas(aw, ah);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    try { g.filter = 'blur(0.6px)'; } catch (_) {}
    g.drawImage(source, 0, 0, aw, ah);
    let d;
    try { d = g.getImageData(0, 0, aw, ah).data; } catch (_) { return { strokes: [] }; }
    const N = aw * ah;
    const L = new Float32Array(N);
    for (let i = 0, j = 0; i < N; i++, j += 4) L[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    const M = new Float32Array(N), Q = new Uint8Array(N);
    const fx = focus.x * aw / W, fy = focus.y * ah / H;
    const rx = aw * 0.26, ry = ah * 0.62, cy0 = fy + ah * 0.3;
    const weight = (x, y) => Math.exp(-(((x - fx) / rx) ** 2 + ((y - cy0) / ry) ** 2) * 1.1);
    const samples = [];
    for (let y = 1; y < ah - 1; y++) {
      for (let x = 1; x < aw - 1; x++) {
        const i = y * aw + x;
        const gx = (L[i - aw + 1] + 2 * L[i + 1] + L[i + aw + 1]) - (L[i - aw - 1] + 2 * L[i - 1] + L[i + aw - 1]);
        const gy = (L[i + aw - 1] + 2 * L[i + aw] + L[i + aw + 1]) - (L[i - aw - 1] + 2 * L[i - aw] + L[i - aw + 1]);
        const m = Math.sqrt(gx * gx + gy * gy);
        M[i] = m;
        const q = Math.round(Math.atan2(gy, gx) / (Math.PI / 4));
        Q[i] = ((q % 4) + 4) % 4;
        if ((i & 7) === 0 && weight(x, y) > 0.35) samples.push(m);
      }
    }
    samples.sort((a, b) => a - b);
    const hi = Math.max(24, samples[Math.floor(samples.length * 0.8)] || 60);
    const lo = hi * 0.5;
    const OFF = [[1, 0], [1, 1], [0, 1], [-1, 1]];
    const EM = new Uint8Array(N);
    for (let y = 1; y < ah - 1; y++) {
      for (let x = 1; x < aw - 1; x++) {
        const i = y * aw + x, m = M[i];
        if (m < lo) continue;
        const [dx, dy] = OFF[Q[i]];
        if (m < M[i + dy * aw + dx] || m < M[i - dy * aw - dx]) continue;
        EM[i] = m >= hi ? 2 : 1;
      }
    }
    const NB = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
    const sx = W / aw, sy = H / ah;
    const raw = [];
    function trace(E, minN, fold) {
      const vis = new Uint8Array(N);
      for (let y = 1; y < ah - 1; y++) {
        for (let x = 1; x < aw - 1; x++) {
          const i0 = y * aw + x;
          if (E[i0] !== 2 || vis[i0]) continue;
          const pts = [x, y];
          vis[i0] = 1;
          let cx = x, cy = y, pd = -1;
          for (let guard = 0; guard < 600; guard++) {
            let best = -1, bs = -1e9, bj = -1;
            for (let k = 0; k < 8; k++) {
              const nx = cx + NB[k][0], ny = cy + NB[k][1];
              if (nx < 1 || ny < 1 || nx >= aw - 1 || ny >= ah - 1) continue;
              const j = ny * aw + nx;
              if (!E[j] || vis[j]) continue;
              let dd = pd < 0 ? 0 : Math.abs(k - pd) % 8; dd = Math.min(dd, 8 - dd);
              const sc = -dd + (E[j] === 2 ? 0.4 : 0);
              if (sc > bs) { bs = sc; best = k; bj = j; }
            }
            if (best < 0) break;
            cx += NB[best][0]; cy += NB[best][1];
            vis[bj] = 1; pts.push(cx, cy); pd = best;
          }
          const n = pts.length / 2;
          if (n < minN) continue;
          // smooth staircase (moving average r=2) and resample every 3rd point
          const out = [];
          let wsum = 0, len = 0, px = 0, py = 0;
          for (let k = 0; k < n; k += 3) {
            let ax = 0, ay = 0, cc = 0;
            for (let o = -2; o <= 2; o++) {
              const j = Math.min(n - 1, Math.max(0, k + o));
              ax += pts[j * 2]; ay += pts[j * 2 + 1]; cc++;
            }
            const X = (ax / cc) * sx, Y = (ay / cc) * sy;
            if (out.length) len += Math.hypot(X - px, Y - py);
            out.push(X, Y); px = X; py = Y;
            wsum += weight(ax / cc, ay / cc);
          }
          if (out.length < 6) continue;
          const w = wsum / (out.length / 2);
          raw.push({ pts: new Float32Array(out), len, w, fold });
        }
      }
    }
    trace(EM, 7, false);

    /* 第二道：粗尺度布料褶皱。帘幕、衣褶这类大块柔和明暗在细尺度下没有强边缘，
       画面会空出一大块。对重度模糊后的亮度做局部对比度归一的边缘检测，取长而顺的褶皱线；
       和细线重合的丢掉，只补细线没覆盖到的地方。 */
    const blur = (src, r) => {
      const t = new Float32Array(N), o = new Float32Array(N), k = 2 * r + 1;
      for (let y = 0; y < ah; y++) { let acc = 0; const row = y * aw;
        for (let x = -r; x <= r; x++) acc += src[row + Math.min(aw - 1, Math.max(0, x))];
        for (let x = 0; x < aw; x++) { t[row + x] = acc / k; acc += src[row + Math.min(aw - 1, x + r + 1)] - src[row + Math.max(0, x - r)]; } }
      for (let x = 0; x < aw; x++) { let acc = 0;
        for (let y = -r; y <= r; y++) acc += t[Math.min(ah - 1, Math.max(0, y)) * aw + x];
        for (let y = 0; y < ah; y++) { o[y * aw + x] = acc / k; acc += t[Math.min(ah - 1, y + r + 1) * aw + x] - t[Math.max(0, y - r) * aw + x]; } }
      return o;
    };
    const LB = blur(blur(blur(L, 6), 6), 6);
    const M2 = new Float32Array(N), Q2 = new Uint8Array(N);
    for (let y = 1; y < ah - 1; y++) {
      for (let x = 1; x < aw - 1; x++) {
        const i = y * aw + x;
        const gx = (LB[i - aw + 1] + 2 * LB[i + 1] + LB[i + aw + 1]) - (LB[i - aw - 1] + 2 * LB[i - 1] + LB[i + aw - 1]);
        const gy = (LB[i + aw - 1] + 2 * LB[i + aw] + LB[i + aw + 1]) - (LB[i - aw - 1] + 2 * LB[i - aw] + LB[i - aw + 1]);
        M2[i] = Math.sqrt(gx * gx + gy * gy);
        const q = Math.round(Math.atan2(gy, gx) / (Math.PI / 4));
        Q2[i] = ((q % 4) + 4) % 4;
      }
    }
    const LOC = blur(blur(M2, 18), 18);
    const EM2 = new Uint8Array(N);
    for (let y = 1; y < ah - 1; y++) {
      for (let x = 1; x < aw - 1; x++) {
        const i = y * aw + x, m = M2[i];
        if (m < 3) continue;
        const nn = m / (LOC[i] + 3);
        if (nn < 0.7) continue;
        const [dx, dy] = OFF[Q2[i]];
        if (m < M2[i + dy * aw + dx] || m < M2[i - dy * aw - dx]) continue;
        EM2[i] = nn >= 0.95 ? 2 : 1;
      }
    }
    trace(EM2, 14, true);
    const res = { strokes: raw };
    analysisCache.set(key, res);
    return res;
  }

  /* ------------------------------------------------------------------------
     Shared drawing helpers
     ------------------------------------------------------------------------ */
  /** organic closed blob: radius modulated by seeded harmonics */
  function blobPath(g, cx, cy, R, seed, amp, t, steps = 72) {
    const p1 = hash(seed) * TAU, p2 = hash(seed + 1) * TAU, p3 = hash(seed + 2) * TAU, p4 = hash(seed + 3) * TAU;
    g.beginPath();
    for (let k = 0; k <= steps; k++) {
      const th = (k / steps) * TAU;
      const n = 0.5 * Math.sin(3 * th + p1 + t * 0.6) + 0.3 * Math.sin(7 * th + p2 - t * 0.9) + 0.14 * Math.sin(13 * th + p3 + t * 1.3) + 0.06 * Math.sin(23 * th + p4);
      const r = Math.max(0, R * (1 + amp * n));
      const x = cx + Math.cos(th) * r, y = cy + Math.sin(th) * r;
      if (k === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
  }
  function farthest(cx, cy, W, H) {
    return Math.max(Math.hypot(cx, cy), Math.hypot(W - cx, cy), Math.hypot(cx, H - cy), Math.hypot(W - cx, H - cy));
  }
  function drawFlare(g, x, y, size, alpha, hex, rot) {
    if (alpha <= 0.002 || size <= 0.5) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = clamp(alpha);
    g.translate(x, y); g.rotate(rot || 0);
    g.drawImage(flareSprite(hex), -size / 2, -size / 2, size, size);
    g.restore();
  }

  /* ------------------------------------------------------------------------
     Timeline (seconds). Cues are the "hit points" for beat-synced edits.
     ------------------------------------------------------------------------ */
  const BASE_CUES = Object.freeze({
    spark: 0.36,    // 瞳孔第一颗光点（第一下鼓点）
    draw: 0.5,      // 勾线开始
    reveal: 2.24,   // 显影爆发（drop）
    glint: 3.56,    // 点睛高光 + 标题落款
    handoff: 5.3,   // 交还主界面
    end: 6.15
  });

  /* ------------------------------------------------------------------------
     Per-skin art direction ("signatures")
     Every signature is a set of pure functions of (t, p) in world space.
     ------------------------------------------------------------------------ */
  const SIGS = {
    porcelain: {
      ground: 'dark', base: '#050817', ghost: 0.2, ghostFilter: 'blur(22px) saturate(1.25) brightness(0.7)',
      line: { color: '#ffd895', width: 1.05, glow: 0.85, head: '#ffe2a8', order: 'focus', maxStrokes: 1500 },
      revealDur: 1.75, revealEase: 'outCubic', feather: 3,
      glint: '#ffe2a8', camera: 1.3,
      anchors: f => ({ a: { x: f.x - 0.13, y: f.y + 0.15 } })
    },
    milktea: {
      ground: 'light', base: '#fbf8f3', ghost: 0.1, ghostFilter: 'blur(18px) saturate(0.7) brightness(1.08)',
      line: { color: '#5a47cf', width: 1.45, glow: 0, head: '#8f7cff', order: 'focus', maxStrokes: 1300 },
      revealDur: 1.75, revealEase: 'outCubic', feather: 4,
      glint: '#ffffff', camera: 1.24,
      anchors: f => ({ a: { x: f.x - 0.16, y: f.y + 0.3 } })
    },
    neon: {
      ground: 'dark', base: '#03050d', ghost: 0.14, ghostFilter: 'blur(20px) saturate(1.6) hue-rotate(-10deg) brightness(0.6)',
      line: { color: '#53fff0', width: 1, glow: 1, head: '#c8fffb', order: 'scan', maxStrokes: 1500 },
      revealDur: 1.2, revealEase: 'outCubic', feather: 0.8,
      glint: '#7ffcff', camera: 1.28,
      anchors: f => ({ a: { x: f.x + 0.2, y: f.y + 0.07 } })
    },
    sakura: {
      ground: 'dark', base: '#120b1e', ghost: 0.24, ghostFilter: 'blur(22px) saturate(1.2) brightness(0.62)',
      line: { color: '#ffc6d6', width: 1.05, glow: 0.7, head: '#ffe3ec', order: 'focus', maxStrokes: 1400 },
      revealDur: 1.85, revealEase: 'outCubic', feather: 4,
      glint: '#ffd6e2', camera: 1.28,
      anchors: f => ({ a: { x: f.x - 0.08, y: f.y + 0.2 } })
    },
    ink: {
      ground: 'light', base: '#f4f1e7', ghost: 0.1, ghostFilter: 'blur(16px) grayscale(0.6) brightness(1.1)',
      line: { color: '#1b2233', width: 1.35, glow: 0, head: '#2e478c', order: 'focus', maxStrokes: 1100, brush: true },
      revealDur: 1.9, revealEase: 'outCubic', feather: 3,
      glint: '#ffffff', camera: 1.22,
      anchors: f => ({ a: { x: f.x - 0.14, y: f.y + 0.2 } })
    },
    amber: {
      ground: 'dark', base: '#060404', ghost: 0.09, ghostFilter: 'blur(24px) saturate(1.1) brightness(0.55)',
      line: { color: '#ffc677', width: 1.05, glow: 0.75, head: '#fff0cf', order: 'focus', maxStrokes: 1300 },
      revealDur: 1.8, revealEase: 'outCubic', feather: 9,
      glint: '#ffd9a0', camera: 1.26,
      anchors: f => ({ a: { x: Math.min(0.99, f.x + 0.26), y: f.y + 0.18 } })
    }
  };
  SIGS.veil = {
    ground: 'dark', base: '#07050c', ghost: 0.16, ghostFilter: 'blur(22px) saturate(1.2) brightness(0.55)',
    line: { color: '#eadcff', width: 1.05, glow: 0.8, head: '#ffe2b0', order: 'focus', maxStrokes: 1400 },
    revealDur: 1.6, revealEase: 'outCubic', feather: 5,
    glint: '#ffe0a8', camera: 1.3,
    // 蓄力抽空：显影前黑场 → 四连闪特写 → 闪白冲击（与宣传片同一套节拍）
    stutter: true,
    anchors: f => ({ a: { x: 0.1, y: 0.12 } })
  };
  SIGS.breeze = {
    ground: 'light', base: '#fbfaff', ghost: 0.12, ghostFilter: 'blur(16px) saturate(0.85) brightness(1.08)',
    line: { color: '#4152c8', width: 1.6, glow: 0, head: '#9fb0ff', order: 'focus', maxStrokes: 1300 },
    revealDur: 1.8, revealEase: 'outCubic', feather: 7,
    glint: '#ffffff', camera: 1.24,
    anchors: f => ({ a: { x: 0.0, y: 0.55 } })
  };
  const STYLE_ALIAS = {
    'porcelain-starlight': 'porcelain', 'cloud-milktea': 'milktea', 'neon-cyber': 'neon',
    'sakura-twilight': 'sakura', 'ink-jade': 'ink', 'amber-atelier': 'amber',
    'velvet-veil': 'veil'
  };

  /* ------------------------------------------------------------------------
     Styles (injected once per root node: works inside Shadow DOM)
     ------------------------------------------------------------------------ */
  const CSS = `
  .qi-root{position:absolute;inset:0;z-index:30;overflow:hidden;cursor:pointer;user-select:none;-webkit-user-select:none;
    background:var(--qi-base,#050817);opacity:1;contain:strict;
    --qi-ease:cubic-bezier(.16,1,.3,1);--qi-spring:cubic-bezier(.34,1.56,.64,1);
    --qi-ui:-apple-system,BlinkMacSystemFont,"PingFang SC","SF Pro Text","Helvetica Neue","Microsoft YaHei",sans-serif;
    --qi-mono:"SF Mono","JetBrains Mono",ui-monospace,Menlo,Consolas,monospace;
    --qi-serif:"Songti SC","STSong","Noto Serif SC","Source Han Serif SC","SimSun",serif;
    --qi-kai:"STKaiti","Kaiti SC","KaiTi","Songti SC",serif;font-family:var(--qi-ui)}
  .qi-root.is-done{display:none}
  .qi-canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
  .qi-type{position:absolute;left:7.4vw;top:50%;transform:translateY(-52%);max-width:46vw;pointer-events:none;color:#fff;
    transition:opacity .42s ease,transform .6s var(--qi-ease),filter .42s ease}
  .qi-kicker{display:flex;align-items:center;gap:14px;white-space:nowrap;font:600 11px/1 var(--qi-mono);letter-spacing:.38em;
    text-transform:uppercase;opacity:0;transform:translateX(-12px);transition:opacity .7s ease,transform 1s var(--qi-ease)}
  .qi-kicker i{display:block;width:0;height:1px;background:currentColor;opacity:.8;transition:width 1.1s var(--qi-ease) .1s}
  .qi-title{margin:18px 0 10px;font:800 clamp(36px,4.6vw,84px)/1.08 var(--qi-serif);letter-spacing:.06em;white-space:nowrap}
  .qi-ch{display:inline-block;opacity:0;will-change:transform,opacity,filter}
  .qi-sub{font:600 clamp(12px,1.05vw,17px)/1.45 var(--qi-mono);letter-spacing:.28em;text-transform:uppercase;opacity:0;transform:translateY(8px);
    transition:opacity .8s ease .5s,transform 1s var(--qi-ease) .5s}
  .qi-line{margin:22px 0 0;font-size:clamp(13px,1.05vw,16px);line-height:1.75;letter-spacing:.08em;opacity:0;transform:translateY(10px);
    transition:opacity .9s ease .82s,transform 1.1s var(--qi-ease) .82s}
  .qi-line-en{margin:6px 0 0;font:500 clamp(11px,.88vw,13.5px)/1.6 var(--qi-ui);letter-spacing:.06em;opacity:0;transform:translateY(8px);
    transition:opacity .95s ease .96s,transform 1.15s var(--qi-ease) .96s}
  .qi-line-en:empty{display:none}
  .qi-root:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-kicker{opacity:.86;transform:none}
  .qi-root:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-kicker i{width:42px}
  .qi-root:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-sub{opacity:.9;transform:none}
  .qi-root:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-line{opacity:.86;transform:none}
  .qi-root:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-line-en{opacity:.64;transform:none}
  .qi-root:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-ch{animation:qi-rise 1s var(--qi-ease) both;animation-delay:calc(var(--i) * 70ms)}
  .qi-root:is([data-beat="handoff"],[data-beat="bridge"]) .qi-type{opacity:0;transform:translateY(-52%) translateY(-14px);filter:blur(8px)}
  .qi-root.is-right .qi-type{left:auto;right:6.6vw;text-align:right}
  .qi-root.is-right .qi-kicker{flex-direction:row-reverse}
  .qi-skip{position:absolute;right:22px;bottom:20px;display:inline-flex;align-items:center;gap:8px;height:28px;padding:0 12px;border-radius:99px;
    font:500 11px/1 var(--qi-ui);letter-spacing:.12em;color:rgba(255,255,255,.72);background:rgba(10,12,24,.32);border:1px solid rgba(255,255,255,.14);
    backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);opacity:0;transition:opacity .6s ease .6s;cursor:pointer}
  .qi-skip kbd{font:600 10px var(--qi-mono);padding:2px 5px;border-radius:5px;background:rgba(255,255,255,.12)}
  .qi-root:not([data-beat="boot"]):not([data-beat="handoff"]) .qi-skip{opacity:.62}
  .qi-skip:hover{opacity:1 !important}
  .qi-bar{position:absolute;left:0;bottom:0;height:2px;width:100%;transform-origin:0 50%;transform:scaleX(var(--qi-p,0));
    background:linear-gradient(90deg,transparent,var(--qi-accent,#ffd58a));opacity:.55;transition:opacity .4s}
  .qi-root:is([data-beat="handoff"],[data-beat="bridge"]) .qi-bar,.qi-root:is([data-beat="handoff"],[data-beat="bridge"]) .qi-skip{opacity:0 !important}
  .qi-root.is-clean .qi-skip,.qi-root.is-clean .qi-bar{display:none}
  .qi-seal{display:none}
  @keyframes qi-rise{from{opacity:0;transform:translateY(.42em) scale(.96);filter:blur(12px)}to{opacity:1;transform:none;filter:none}}

  /* 01 青花星穹 · 鎏金描边 + 扫光 */
  .qi-root[data-style="porcelain"] .qi-kicker{color:#f1cf8e}
  .qi-root[data-style="porcelain"] .qi-ch{background:linear-gradient(100deg,#fff7e2 0%,#f3d18c 38%,#fffaf0 50%,#d9a650 62%,#f7dfa8 100%);
    background-size:260% 100%;background-position:120% 0;-webkit-background-clip:text;background-clip:text;color:transparent;
    filter:drop-shadow(0 0 18px rgba(255,200,120,.28))}
  .qi-root[data-style="porcelain"]:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-ch{animation:qi-rise 1s var(--qi-ease) both,qi-gild 2.2s ease-in-out both;
    animation-delay:calc(var(--i) * 80ms),calc(var(--i) * 80ms + 300ms)}
  @keyframes qi-gild{from{background-position:120% 0}to{background-position:-30% 0}}
  .qi-root[data-style="porcelain"] .qi-sub{color:#cfd9ff}
  .qi-root[data-style="porcelain"] .qi-line{color:rgba(232,238,255,.86)}
  .qi-root[data-style="porcelain"] .qi-line-en{color:rgba(207,217,255,.78)}

  /* 02 云间茶会 · 珍珠弹跳 */
  .qi-root[data-style="milktea"] .qi-type{color:#3e3470}
  .qi-root[data-style="milktea"] .qi-kicker{color:#8c7fd6}
  .qi-root[data-style="milktea"] .qi-title{font-family:var(--qi-ui);font-weight:900;letter-spacing:.04em;color:#5b4cc9;
    text-shadow:0 2px 0 #fff,0 12px 30px rgba(120,100,220,.22)}
  .qi-root[data-style="milktea"]:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-ch{animation:qi-bounce .95s var(--qi-ease) both;animation-delay:calc(var(--i) * 95ms)}
  @keyframes qi-bounce{0%{opacity:0;transform:translateY(-1.1em) scale(.9)}45%{opacity:1;transform:translateY(.08em) scale(1.08,.86)}
    70%{transform:translateY(-.12em) scale(.97,1.04)}100%{opacity:1;transform:none}}
  .qi-root[data-style="milktea"] .qi-sub{color:#7d6fc9}
  .qi-root[data-style="milktea"] .qi-line{color:#5c537f}
  .qi-root[data-style="milktea"] .qi-line-en{color:#6f6599}
  .qi-root[data-style="milktea"] .qi-skip,.qi-root[data-style="ink"] .qi-skip{color:#3b3f55;background:rgba(255,255,255,.6);border-color:rgba(40,40,80,.14)}
  .qi-root[data-style="milktea"] .qi-skip kbd,.qi-root[data-style="ink"] .qi-skip kbd{background:rgba(40,40,80,.08)}

  /* 03 赛博霓虹 · 解码 */
  .qi-root[data-style="neon"] .qi-kicker{color:#53fff0}
  .qi-root[data-style="neon"] .qi-title{font-family:var(--qi-ui);font-weight:900;letter-spacing:.1em;color:#e9fffd;
    text-shadow:-2px 0 rgba(255,40,190,.55),2px 0 rgba(40,255,240,.6),0 0 26px rgba(60,240,255,.45)}
  .qi-root[data-style="neon"]:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-ch{animation:qi-flick .5s steps(2,end) both;animation-delay:calc(var(--i) * 60ms)}
  @keyframes qi-flick{0%{opacity:0}30%{opacity:1}45%{opacity:.25}60%{opacity:1}100%{opacity:1}}
  .qi-root[data-style="neon"] .qi-ch.is-scramble{color:#53fff0}
  .qi-root[data-style="neon"] .qi-sub{color:#b48bff;font-family:var(--qi-mono);letter-spacing:.32em}
  .qi-root[data-style="neon"] .qi-line{color:rgba(200,255,250,.84);font-family:var(--qi-mono)}
  .qi-root[data-style="neon"] .qi-line-en{color:rgba(83,255,240,.72);font-family:var(--qi-mono);letter-spacing:.08em}

  /* 04 落樱暮色 · 随风落定 */
  .qi-root[data-style="sakura"] .qi-kicker{color:#ffc2d4}
  .qi-root[data-style="sakura"] .qi-title{color:#fff2f6;text-shadow:0 0 28px rgba(255,150,190,.4)}
  .qi-root[data-style="sakura"]:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-ch{animation:qi-drift 1.15s var(--qi-ease) both;animation-delay:calc((var(--n, 6) - var(--i)) * 75ms + 40ms)}
  @keyframes qi-drift{from{opacity:0;transform:translate(1.4em,-.5em) rotate(14deg);filter:blur(8px)}to{opacity:1;transform:none;filter:none}}
  .qi-root[data-style="sakura"] .qi-sub{color:#ffd9c9}
  .qi-root[data-style="sakura"] .qi-line{color:rgba(255,232,238,.86)}
  .qi-root[data-style="sakura"] .qi-line-en{color:rgba(255,217,201,.78)}

  /* 05 墨韵宣纸 · 竖排 + 朱砂印 */
  .qi-root[data-style="ink"] .qi-type{top:12vh;left:7.5vw;transform:none;writing-mode:vertical-rl;color:#1b1f2a;display:flex;flex-direction:column;gap:20px;align-items:flex-start;max-height:78vh}
  .qi-root[data-style="ink"][data-beat="handoff"] .qi-type{transform:translateY(-12px)}
  .qi-root[data-style="ink"] .qi-kicker{color:#8a8f99;letter-spacing:.26em;transform:translateY(-12px)}
  .qi-root[data-style="ink"] .qi-title{margin:0;font-family:var(--qi-kai);font-size:clamp(34px,4.8vh,68px);font-weight:700;letter-spacing:.14em;color:#151a26}
  .qi-root[data-style="ink"]:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-ch{animation:qi-brush 1.2s ease both;animation-delay:calc(var(--i) * 115ms)}
  @keyframes qi-brush{0%{opacity:0;filter:blur(9px);transform:scale(1.12)}45%{opacity:.75;filter:blur(2px)}100%{opacity:1;filter:none;transform:none}}
  .qi-root[data-style="ink"] .qi-sub{color:#3a4258;font-family:var(--qi-mono);font-size:clamp(11px,1.4vh,14px);letter-spacing:.26em;white-space:nowrap;transform:translateY(-8px)}
  .qi-root[data-style="ink"] .qi-line{margin:0;color:#4a5268;font-family:var(--qi-kai);white-space:nowrap;transform:translateY(-8px)}
  .qi-root[data-style="ink"] .qi-line-en{margin:0;color:#5c657c;font-family:var(--qi-mono);font-size:clamp(10px,1.25vh,13px);letter-spacing:.12em;white-space:nowrap;transform:translateY(-8px)}
  .qi-root[data-style="ink"] .qi-seal{display:flex;writing-mode:vertical-rl;align-items:center;justify-content:center;width:54px;height:54px;border-radius:7px;
    background:#c23b26;color:#fbf3e6;font:700 20px/1 var(--qi-kai);letter-spacing:.06em;box-shadow:inset 0 0 0 3px #c23b26,inset 0 0 0 4.5px #fbf3e6;
    opacity:0;transform:scale(1.9) rotate(-8deg);margin-top:6px}
  .qi-root[data-style="ink"]:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-seal{animation:qi-stamp .62s cubic-bezier(.2,.9,.25,1.25) 1.05s both}
  @keyframes qi-stamp{0%{opacity:0;transform:scale(1.9) rotate(-8deg)}55%{opacity:1;transform:scale(.88) rotate(-3deg)}100%{opacity:1;transform:scale(1) rotate(-3deg)}}

  /* 06 琥珀夜读 · 从光里浮现 */
  .qi-root[data-style="amber"] .qi-kicker{color:#f3c47e}
  .qi-root[data-style="amber"] .qi-title{color:#fff1dc}
  .qi-root[data-style="amber"]:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-ch{animation:qi-glow 1.3s ease-out both;animation-delay:calc(var(--i) * 110ms)}
  @keyframes qi-glow{0%{opacity:0;transform:translateY(.25em);text-shadow:0 0 60px rgba(255,170,80,1),0 0 20px rgba(255,210,140,1)}
    100%{opacity:1;transform:none;text-shadow:0 0 26px rgba(255,170,80,.42)}}
  .qi-root[data-style="amber"] .qi-sub{color:#ffd9a6}
  .qi-root[data-style="amber"] .qi-line{color:rgba(255,228,196,.86)}
  .qi-root[data-style="amber"] .qi-line-en{color:rgba(255,217,166,.76)}

  /* 07 帘影流光 · 光缝擦亮 */
  .qi-root[data-style="veil"] .qi-kicker{color:#f3c77a}
  .qi-root[data-style="veil"] .qi-title{color:#fff6e6;text-shadow:0 0 30px rgba(255,190,110,.35)}
  .qi-root[data-style="veil"]:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-ch{animation:qi-slit 1.1s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i) * 85ms)}
  @keyframes qi-slit{0%{opacity:0;clip-path:inset(0 100% 0 0);letter-spacing:.5em;text-shadow:0 0 40px rgba(255,200,120,1)}
    35%{opacity:1}100%{opacity:1;clip-path:inset(0 0 0 0);text-shadow:0 0 30px rgba(255,190,110,.35)}}
  .qi-root[data-style="veil"] .qi-sub{color:#d9c8ff}
  .qi-root[data-style="veil"] .qi-line{color:rgba(240,230,255,.86)}
  .qi-root[data-style="veil"] .qi-line-en{color:rgba(243,199,122,.78)}

  /* breeze · 随风吹入（浅色水彩壁纸可选的开场手法） */
  .qi-root[data-style="breeze"] .qi-type{color:#262b5a}
  .qi-root[data-style="breeze"] .qi-kicker{color:#7b86d6}
  .qi-root[data-style="breeze"] .qi-title{color:#3a48b8;text-shadow:0 2px 0 rgba(255,255,255,.9),0 14px 34px rgba(90,100,220,.2)}
  .qi-root[data-style="breeze"]:is([data-beat="title"],[data-beat="handoff"],[data-beat="bridge"]) .qi-ch{animation:qi-gust 1.05s cubic-bezier(.16,1,.3,1) both;animation-delay:calc(var(--i) * 80ms)}
  @keyframes qi-gust{from{opacity:0;transform:translateX(-.9em) skewX(-14deg);filter:blur(7px)}to{opacity:1;transform:none;filter:none}}
  .qi-root[data-style="breeze"] .qi-sub{color:#6470c8}
  .qi-root[data-style="breeze"] .qi-line{color:#4d5380}
  .qi-root[data-style="breeze"] .qi-line-en{color:#666d9c}
  .qi-root[data-style="breeze"] .qi-skip{color:#3b3f55;background:rgba(255,255,255,.6);border-color:rgba(40,40,80,.14)}
  .qi-root[data-style="breeze"] .qi-skip kbd{background:rgba(40,40,80,.08)}

  @media (max-width:820px){.qi-type{left:6vw;max-width:80vw}.qi-title{font-size:clamp(36px,9vw,64px)}}
  `;
  function ensureCss(container) {
    const host = container.getRootNode ? container.getRootNode() : document;
    const parent = host && host !== document && host.appendChild ? host : document.head || document.documentElement;
    if (parent.querySelector && parent.querySelector('style[data-qi-css="v2"]')) return;
    const st = document.createElement('style');
    st.setAttribute('data-qi-css', 'v2');
    st.textContent = CSS;
    parent.appendChild(st);
  }

  /* ------------------------------------------------------------------------
     The Director
     ------------------------------------------------------------------------ */
  let current = null;
  const SCRAMBLE = '千问01ΛΣΞ#/<>{}≡∴万象智QWEN';

  function buildDom(container, cfg, styleKey, sig, opts) {
    container.querySelectorAll(':scope > .qi-root, :scope > .intro-root').forEach(n => n.remove());
    const root = document.createElement('div');
    root.className = 'qi-root';
    root.dataset.style = styleKey;
    root.dataset.ground = sig.ground;
    root.dataset.beat = 'boot';
    if (opts.clean) root.classList.add('is-clean');
    if (cfg.titleAlign === 'right') root.classList.add('is-right');
    root.style.setProperty('--qi-base', sig.base);
    root.style.setProperty('--qi-accent', sig.line.color);
    const rawTitle = String(cfg.title || '千问大小姐');
    const parts = rawTitle.split(/\s*[·•|｜]\s*/);
    const main = parts[0] || rawTitle;
    const sub = cfg.subtitle || parts.slice(1).join(' · ');
    root.innerHTML = `
      <canvas class="qi-canvas"></canvas>
      <div class="qi-type">
        <div class="qi-kicker"><i></i><span></span></div>
        <h2 class="qi-title"></h2>
        <div class="qi-sub"></div>
        <p class="qi-line"></p>
        <p class="qi-line-en"></p>
        <div class="qi-seal" aria-hidden="true">千问</div>
      </div>
      <div class="qi-bar" aria-hidden="true"></div>
      <button type="button" class="qi-skip">跳过开场 <kbd>Esc</kbd></button>`;
    root.querySelector('.qi-kicker span').textContent = cfg.kicker || 'LADY QWEN';
    const titleEl = root.querySelector('.qi-title');
    const chars = [];
    const mainChars = [...main];
    titleEl.style.setProperty('--n', Math.max(0, mainChars.length - 1));
    mainChars.forEach((ch, i) => {
      const s = document.createElement('span');
      s.className = 'qi-ch';
      s.textContent = ch === ' ' ? '\u00a0' : ch;
      s.dataset.ch = s.textContent;
      s.style.setProperty('--i', i);
      titleEl.appendChild(s);
      chars.push(s);
    });
    root.querySelector('.qi-sub').textContent = sub || '';
    root.querySelector('.qi-line').textContent = cfg.line || '';
    root.querySelector('.qi-line-en').textContent = cfg.lineEn || '';
    container.appendChild(root);
    return { root, chars, canvas: root.querySelector('.qi-canvas'), bar: root.querySelector('.qi-bar') };
  }

  function play(container, cfg = {}, opts = {}) {
    if (current) current.abort();
    ensureCss(container);
    const requested = STYLE_ALIAS[cfg.style] || cfg.style;
    const styleKey = SIGS[requested] ? requested : 'porcelain';
    const sig = SIGS[styleKey];
    const { root, chars, canvas, bar } = buildDom(container, cfg, styleKey, sig, opts);

    const rect = container.getBoundingClientRect();
    const W = Math.max(320, rect.width || window.innerWidth || 1280);
    const H = Math.max(240, rect.height || window.innerHeight || 800);
    let dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    dpr = Math.max(0.75, Math.min(dpr, Math.sqrt(4.4e6 / (W * H))));
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const out = canvas.getContext('2d');

    const timeScale = clamp(Number(opts.timeScale) || 1, 0.4, 3);
    const C = {};
    Object.keys(BASE_CUES).forEach(k => {
      const v = opts.cues && Number.isFinite(opts.cues[k]) ? opts.cues[k] : BASE_CUES[k] * timeScale;
      C[k] = v;
    });

    // 蓄力抽空（veil 默认开）：显影前 1.5s 黑场 + 四连闪；未自定义 reveal 时整体顺延 1.5s 让出节拍
    const stutterOn = opts.stutter != null ? !!opts.stutter : !!sig.stutter;
    const STUT = { gap: 1.5, hits: [1.0, 0.6, 0.4, 0.2] }; // 相对 reveal 往前数（秒 × timeScale）
    if (stutterOn && !(opts.cues && Number.isFinite(opts.cues.reveal))) {
      const st = STUT.gap * timeScale;
      C.reveal += st; C.glint += st; C.handoff += st; C.end += st;
    }

    // optional dedicated intro image + bridge transition into the theme wallpaper
    const introSrc = (cfg.introImage && cfg.introImage.src) || '';
    // optional intro clip: cfg.introImage.video() → url | '' (evaluated lazily, shortly before the reveal).
    // Its frame 0 is the intro image itself, so strokes / ghost / four-flash all keep using the image.
    const introVideoFn = introSrc && cfg.introImage && typeof cfg.introImage.video === 'function' ? cfg.introImage.video : null;
    const bridge = introSrc && cfg.bridge !== 'none' ? (cfg.bridge || 'curtain') : null;
    if (bridge && !(opts.cues && Number.isFinite(opts.cues.bridge))) {
      C.bridge = C.handoff - 0.2 * timeScale;
      C.bridgeEnd = C.bridge + 1.3 * timeScale;
      C.handoff = C.bridgeEnd + 0.3 * timeScale;
      C.end = C.handoff + 0.7 * timeScale;
    }

    let aborted = false, raf = 0, skipAt = -1, startedAt = -1, exited = false, resolveFn;
    const done = new Promise(res => { resolveFn = res; });
    const pool = [];
    const freeCanvases = () => { pool.forEach(c => { c.width = 1; c.height = 1; }); pool.length = 0; };
    const mk = (w, h) => { const c = makeCanvas(w, h); pool.push(c); return c; };

    /* ---- intro clip: one creation point, one release point ------------- */
    const media = new Set();
    const vid = { el: null, state: introVideoFn ? 'idle' : 'off', dirty: false, lastT: -1, rate: clamp(1 / timeScale, 0.5, 2) };
    let perfPaint = null, introPoster = null, curtainCovered = false;
    const mediaRegistry = () => { const M = window.__QWEN_SKIN_MEDIA__; return M && typeof M.track === 'function' ? M : null; };
    const releaseMedia = () => {
      const M = mediaRegistry();
      for (const v of media) {
        try { v.onloadeddata = null; v.onerror = null; v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {}
        if (M) M.untrack(v);
      }
      media.clear();
      vid.el = null;
      if (vid.state !== 'off') vid.state = 'done';
    };
    function acquireIntroVideo(url) {
      const v = document.createElement('video');
      media.add(v);
      const M = mediaRegistry();
      if (M) M.track(v);
      v.muted = true; v.defaultMuted = true; v.playsInline = true;
      v.loop = false; v.autoplay = false; v.preload = 'auto';
      v.setAttribute('aria-hidden', 'true');
      if (!/^(data|blob):/.test(url)) v.crossOrigin = 'anonymous';
      v.onloadeddata = () => { if (aborted) releaseMedia(); };
      v.onerror = () => { releaseMedia(); };
      v.src = url;
      return v;
    }
    const armFrameCallback = v => {
      if (!v || typeof v.requestVideoFrameCallback !== 'function') return;
      v.requestVideoFrameCallback(() => { if (vid.el === v) { vid.dirty = true; armFrameCallback(v); } });
    };
    // reveal-locked playback: fetch the url while the stage is still black, start exactly at the reveal from frame 0,
    // give up (poster for the whole show) if it is not decodable by the glint, hold the last frame when it ends
    function mediaStep(t) {
      if (vid.state === 'off' || vid.state === 'done' || vid.state === 'captured') return;
      if (skipAt >= 0) { releaseMedia(); return; } // skipped: the clip never (re)starts
      if (vid.state === 'idle') {
        if (t < C.reveal - 1.5 * timeScale) return;
        if (!perfPaint) { vid.state = 'done'; return; } // no dedicated intro stage to paint the clip on
        let url = '';
        try { url = introVideoFn() || ''; } catch (_) { url = ''; }
        if (!url || aborted) { vid.state = 'done'; return; }
        vid.el = acquireIntroVideo(url);
        vid.state = 'loading';
      }
      if (vid.state === 'loading' && t >= C.reveal) {
        const v = vid.el;
        if (v && v.readyState >= 2) {
          try { v.currentTime = 0; } catch (_) {}
          v.playbackRate = vid.rate;
          vid.state = 'playing';
          armFrameCallback(v);
          const pr = v.play();
          if (pr && typeof pr.catch === 'function') pr.catch(() => { if (vid.el === v) releaseMedia(); });
        } else if (t >= C.glint) {
          releaseMedia();
        }
      }
      if (vid.state === 'playing' && vid.el && perfPaint && vid.el.readyState >= 2) {
        const v = vid.el;
        const fresh = typeof v.requestVideoFrameCallback === 'function' ? vid.dirty : v.currentTime !== vid.lastT;
        if (fresh) {
          vid.dirty = false;
          vid.lastT = v.currentTime;
          perfPaint(v);
        }
      }
    }

    const finish = () => {
      if (aborted) return;
      aborted = true;
      releaseMedia();
      cancelAnimationFrame(raf);
      cleanupListeners();
      root.classList.add('is-done');
      root.dataset.beat = 'done';
      current = null;
      freeCanvases();
      canvas.width = 1; canvas.height = 1;
      if (!exited && opts.onExit) { exited = true; try { opts.onExit(); } catch (_) {} }
      opts.onDone && opts.onDone();
      resolveFn();
      setTimeout(() => root.remove(), 50);
    };
    const nowT = () => (performance.now() - startedAt) / 1000;
    const skip = () => {
      if (aborted) return;
      // skip / stopIntro / switching the skin off: hand the decoder back now; perfC keeps the last painted frame
      releaseMedia();
      if (startedAt < 0) { finish(); return; }
      if (skipAt < 0) skipAt = Math.min(nowT(), C.handoff);
    };
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); skip(); } };
    const onClick = () => skip();
    root.addEventListener('click', onClick);
    window.addEventListener('keydown', onKey, true);
    function cleanupListeners() {
      root.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKey, true);
    }
    const ctrl = {
      skip, done, cues: C,
      abort() { if (!aborted) { aborted = true; releaseMedia(); cancelAnimationFrame(raf); cleanupListeners(); freeCanvases(); root.remove(); current = null; } },
      /** capture tools: seek the intro clip to the frame shown at time t (resolves once perfC holds it) */
      seekMedia(t) {
        return new Promise(resolve => {
          if (!introVideoFn || aborted || !perfPaint) { resolve(false); return; }
          if (t < C.reveal) { if (introPoster) perfPaint(introPoster); resolve(true); return; }
          if (!vid.el) {
            let url = '';
            try { url = introVideoFn() || ''; } catch (_) { url = ''; }
            if (!url) { resolve(false); return; }
            vid.el = acquireIntroVideo(url);
          }
          vid.state = 'captured';
          const v = vid.el;
          try { v.pause(); } catch (_) {}
          const go = () => {
            if (aborted || vid.el !== v) { resolve(false); return; }
            const dur = Number.isFinite(v.duration) ? v.duration : 0;
            const target = Math.max(0, (t - C.reveal) * vid.rate);
            const at = dur ? Math.min(target, Math.max(0, dur - 0.001)) : target;
            const paint = () => { if (!aborted && vid.el === v && v.readyState >= 2) perfPaint(v); resolve(true); };
            if (Math.abs(v.currentTime - at) < 1e-3 && v.readyState >= 2) { paint(); return; }
            v.addEventListener('seeked', paint, { once: true });
            try { v.currentTime = at; } catch (_) { resolve(false); }
          };
          if (v.readyState >= 1) go();
          else {
            v.addEventListener('loadedmetadata', go, { once: true });
            v.addEventListener('error', () => resolve(false), { once: true });
          }
        });
      }
    };
    current = ctrl;

    // wallpaper source (preferred) → else legacy portrait composed onto a virtual wallpaper
    const wp = cfg.wallpaper || null;
    const src = (wp && wp.src) || cfg.character || '';
    // stills only: the wallpaper is always a picture here (its motion lives in the backdrop layer, never in the engine)
    Promise.race([
      Promise.all([loadImage(src), introSrc ? loadImage(introSrc).catch(() => null) : Promise.resolve(null)]),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3500))
    ]).then(([img, introImg]) => {
      if (aborted) return;
      try { setup(img, !!(wp && wp.src), introImg); } catch (err) { console.warn('[QwenIntro] setup failed', err); finish(); }
    }).catch(() => finish());

    function setup(img, isWallpaper, introImg) {
      /* ---- wallpaper framed exactly like the backdrop layer ------------- */
      const inset = wp && Number.isFinite(wp.inset) ? wp.inset : 0.04;
      const posX = clamp((wp && Number.isFinite(wp.posX) ? wp.posX : 82) / 100);
      const posY = clamp((wp && Number.isFinite(wp.posY) ? wp.posY : 38) / 100);
      const wpOpacity = wp && Number.isFinite(wp.opacity) ? clamp(wp.opacity) : 0.86;
      const baseBg = (wp && wp.base) || sig.base;
      const Lx = -inset * W, Ly = -inset * H, Lw = W * (1 + 2 * inset), Lh = H * (1 + 2 * inset);
      let fNorm = cfg.focus && Number.isFinite(cfg.focus.x) ? { x: clamp(cfg.focus.x), y: clamp(cfg.focus.y) } : { x: 0.68, y: 0.29 };
      let geo;
      const wpC = mk(W * dpr, H * dpr), wg = wpC.getContext('2d');
      wg.setTransform(dpr, 0, 0, dpr, 0, 0);
      wg.fillStyle = baseBg; wg.fillRect(0, 0, W, H);
      if (isWallpaper) {
        const s = Math.max(Lw / img.naturalWidth, Lh / img.naturalHeight);
        const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
        geo = { x: Lx + (Lw - dw) * posX, y: Ly + (Lh - dh) * posY, w: dw, h: dh };
        wg.globalAlpha = wpOpacity;
        if (wp && wp.blur > 0) { try { wg.filter = `blur(${wp.blur}px)`; } catch (_) {} }
        wg.imageSmoothingQuality = 'high';
        wg.drawImage(img, geo.x, geo.y, geo.w, geo.h);
        wg.filter = 'none'; wg.globalAlpha = 1;
      } else {
        // legacy DIY pack without wallpaper: stage the cut-out portrait on the right
        const aspect = img.naturalWidth / img.naturalHeight;
        const ch = H * 0.86, cw = ch * aspect;
        geo = { x: W * 0.68 - cw / 2, y: H * 0.1, w: cw, h: ch };
        wg.drawImage(img, geo.x, geo.y, geo.w, geo.h);
        fNorm = { x: 0.5, y: 0.22 };
      }
      const wFocus = { x: geo.x + fNorm.x * geo.w, y: geo.y + fNorm.y * geo.h };
      const toScreenIn = (g0, n) => ({ x: g0.x + clamp(n.x, -0.2, 1.2) * g0.w, y: g0.y + clamp(n.y, -0.2, 1.2) * g0.h });
      let focus = wFocus, A, perfC = wpC, perfGeo = geo;
      if (introImg && bridge) {
        // the performance happens on the dedicated intro image, framed full-bleed
        const ii = cfg.introImage || {};
        perfC = mk(W * dpr, H * dpr);
        const pg = perfC.getContext('2d');
        pg.setTransform(dpr, 0, 0, dpr, 0, 0);
        pg.fillStyle = sig.base; pg.fillRect(0, 0, W, H);
        const s2 = Math.max(W / introImg.naturalWidth, H / introImg.naturalHeight);
        const dw2 = introImg.naturalWidth * s2, dh2 = introImg.naturalHeight * s2;
        const cx2 = Number.isFinite(ii.centerX) ? clamp(ii.centerX) : 0.5, cy2 = Number.isFinite(ii.centerY) ? clamp(ii.centerY) : 0.45;
        const g2 = { x: (W - dw2) * cx2, y: (H - dh2) * cy2, w: dw2, h: dh2 };
        perfGeo = g2;
        pg.imageSmoothingQuality = 'high';
        pg.drawImage(introImg, g2.x, g2.y, g2.w, g2.h);
        introPoster = introImg;
        perfPaint = srcEl => { try { pg.drawImage(srcEl, g2.x, g2.y, g2.w, g2.h); } catch (_) {} };
        const fN2 = ii.focus && Number.isFinite(ii.focus.x) ? { x: clamp(ii.focus.x), y: clamp(ii.focus.y) } : { x: 0.5, y: 0.4 };
        focus = toScreenIn(g2, fN2);
        A = toScreenIn(g2, (ii.anchor && Number.isFinite(ii.anchor.x)) ? ii.anchor : (sig.anchors(fN2).a || fN2));
      } else {
        const anc = Object.assign({}, sig.anchors(fNorm), cfg.anchors || {});
        A = toScreenIn(geo, anc.a || fNorm);
      }
      A.x = clamp(A.x, 24, W - 24); A.y = clamp(A.y, 24, H - 24);

      // 蓄力抽空的四连闪特写：皮肤包 intro.crops（表演画面的归一化坐标 + 放大倍数）由远到近收向瞳孔；缺省围绕瞳孔自动取
      const crops = (Array.isArray(cfg.crops) && cfg.crops.length >= 4 ? cfg.crops.slice(0, 4) : null)
        ? cfg.crops.slice(0, 4).map(c => { const pt = toScreenIn(perfGeo, c); return { x: pt.x, y: pt.y, z: clamp(Number(c.z) || 2.5, 1.4, 4) }; })
        : [
          { x: focus.x + 0.18 * W, y: focus.y + 0.3 * H, z: 2.2 },
          { x: focus.x - 0.04 * W, y: focus.y + 0.3 * H, z: 2.4 },
          { x: focus.x - 0.16 * W, y: focus.y + 0.1 * H, z: 2.7 },
          { x: focus.x, y: focus.y, z: 3.1 }
        ];
      const stutHits = STUT.hits.map(h => C.reveal - h * timeScale);
      const stutGap = C.reveal - STUT.gap * timeScale;

      const reduced = reduceMotion() || opts.reduced;
      if (reduced) return runReduced(wpC);

      /* ---- void (Beat 0): theme ground + latent ghost of the wallpaper -- */
      const voidC = mk(W * dpr, H * dpr), vg = voidC.getContext('2d');
      vg.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintVoid(vg, W, H, styleKey, sig, perfC, focus);

      /* ---- strokes (Beat 1) -------------------------------------------- */
      const perfKey = perfC === wpC ? src : introSrc;
      const an = traceStrokes(perfC, W, H, `${perfKey.slice(0, 64)}|${perfKey.length}|${W}x${H}|${posX}|${posY}|${perfC === wpC ? 'wp' : 'intro'}`, focus);
      const ls = sig.line;
      const foldQuota = Math.round(ls.maxStrokes * 0.22);
      const fine = an.strokes
        .filter(s => !s.fold && (s.w > 0.06 || s.len > 60))
        .map(s => ({ s, score: s.len * (0.12 + s.w * s.w) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, ls.maxStrokes - foldQuota)
        .map(o => o.s);
      // 褶皱线只补细线没画到的地方：大半和已画细线落在同一 10px 格里的算重复，丢掉
      const OC = 10, ogw = Math.ceil(W / OC) + 1, ogh = Math.ceil(H / OC) + 1, occ = new Uint8Array(ogw * ogh);
      for (const s of fine) {
        if (s.len < 60) continue;
        const p = s.pts;
        for (let k = 0; k < p.length; k += 2) {
          const X = (p[k] / OC) | 0, Y = (p[k + 1] / OC) | 0;
          if (X < ogw && Y < ogh) occ[Y * ogw + X] = 1;
        }
      }
      const folds = an.strokes.filter(s => {
        if (!s.fold || s.len < 50) return false;
        const p = s.pts; let hit = 0;
        for (let k = 0; k < p.length; k += 2) if (occ[((p[k + 1] / OC) | 0) * ogw + ((p[k] / OC) | 0)]) hit++;
        return hit / (p.length / 2) <= 0.5;
      }).sort((a, b) => b.len - a.len).slice(0, foldQuota);
      let strokes = fine.concat(folds);
      const maxD = farthest(focus.x, focus.y, W, H);
      // 蓄力抽空时显影前 1.5s 已经黑场：勾线必须在黑场前画完，远处的帘幕褶皱才看得到
      const drawEnd = stutterOn ? C.reveal - STUT.gap * timeScale - 0.15 * timeScale : C.reveal + 0.25;
      const drawSpan = drawEnd - C.draw;
      const sr = rng(9001 + styleKey.length * 31);
      strokes = strokes.map(s => {
        const p = s.pts;
        let key;
        if (ls.order === 'scan') key = p[1] / H;
        else {
          let best = 1e9;
          for (let k = 0; k < p.length; k += 2) { const dd = Math.hypot(p[k] - focus.x, p[k + 1] - focus.y); if (dd < best) best = dd; }
          key = Math.pow(best / maxD, 0.8);
        }
        const dur = clamp(s.len / (W * 0.5), 0.14, 0.5) * timeScale;
        const t0 = C.draw + key * (drawSpan - 0.35 * timeScale) + sr() * 0.12 * timeScale;
        return { pts: p, t0, dur, n: p.length / 2, drawn: 0, alpha: s.fold ? 0.5 + 0.3 * clamp(s.len / 400) : 0.32 + 0.68 * clamp(s.w * 1.4), wmul: 0.7 + sr() * 0.6 };
      }).sort((a, b) => a.t0 - b.t0);
      const lineC = mk(W * dpr, H * dpr), lg = lineC.getContext('2d');
      lg.setTransform(dpr, 0, 0, dpr, 0, 0);
      lg.lineCap = 'round'; lg.lineJoin = 'round';
      const bloomC = ls.glow > 0 ? mk(W / 4, H / 4) : null, bg = bloomC && bloomC.getContext('2d');
      let lastLineT = -1;

      function advanceLines(t) {
        if (t < lastLineT) {
          lg.save(); lg.setTransform(1, 0, 0, 1, 0, 0); lg.clearRect(0, 0, lineC.width, lineC.height); lg.restore();
          strokes.forEach(s => { s.drawn = 0; });
        }
        lastLineT = t;
        const heads = [];
        for (const s of strokes) {
          if (t < s.t0) break;
          const q = E.outQuad(clamp((t - s.t0) / s.dur));
          const k = Math.max(1, Math.floor(q * (s.n - 1)));
          if (k > s.drawn) {
            const p = s.pts;
            lg.strokeStyle = rgba(ls.color, s.alpha);
            if (ls.brush) {
              for (let j = s.drawn; j < k; j++) {
                const f = j / (s.n - 1);
                lg.lineWidth = ls.width * s.wmul * (0.5 + 1.6 * Math.sin(Math.PI * clamp(f * 0.9 + 0.08)) * (0.75 + 0.25 * hash(j + s.t0)));
                lg.globalAlpha = 0.55 + 0.45 * (1 - f);
                lg.beginPath(); lg.moveTo(p[j * 2], p[j * 2 + 1]); lg.lineTo(p[j * 2 + 2], p[j * 2 + 3]); lg.stroke();
              }
              lg.globalAlpha = 1;
            } else {
              lg.lineWidth = ls.width * s.wmul;
              lg.beginPath(); lg.moveTo(p[s.drawn * 2], p[s.drawn * 2 + 1]);
              for (let j = s.drawn + 1; j <= k; j++) lg.lineTo(p[j * 2], p[j * 2 + 1]);
              lg.stroke();
            }
            s.drawn = k;
          }
          if (q < 1 && heads.length < 90) heads.push(s.pts[k * 2], s.pts[k * 2 + 1], 1 - q);
        }
        return heads;
      }

      /* ---- reveal machinery (Beat 2) ------------------------------------ */
      const ms = 0.25;
      const maskC = mk(W * ms, H * ms), mg = maskC.getContext('2d');
      const tmpC = mk(W * dpr, H * dpr), tg = tmpC.getContext('2d');
      let tintA = null, tintB = null;
      if (styleKey === 'neon') {
        const tint = col => { const c = mk(W * dpr, H * dpr), g = c.getContext('2d'); g.drawImage(perfC, 0, 0); g.globalCompositeOperation = 'multiply'; g.fillStyle = col; g.fillRect(0, 0, c.width, c.height); return c; };
        tintA = tint('#00fff0'); tintB = tint('#ff2bd0');
      }
      const envDiag = Math.hypot(W, H);
      const scaleK = Math.min(W, H) / 900;

      const ctx = { W, H, focus, A, maxD, envDiag, scaleK, sig, styleKey, C, ts: timeScale };
      const S = SIGNATURES[styleKey];

      function renderMask(t, p) {
        mg.setTransform(1, 0, 0, 1, 0, 0);
        mg.clearRect(0, 0, maskC.width, maskC.height);
        if (p <= 0) return;
        mg.setTransform(ms, 0, 0, ms, 0, 0);
        mg.fillStyle = '#fff';
        try { mg.filter = sig.feather > 0 ? `blur(${sig.feather}px)` : 'none'; } catch (_) {}
        S.mask(mg, t, p, ctx);
        mg.filter = 'none';
      }

      /* ---- bridge (curtain pass) ----------------------------------------- */
      const CW = W * 1.3;
      const CP = curtainPalette(cfg.curtainColor, cfg.ground || sig.ground);
      const curtainShadow = CP.shadow, curtainTrail = CP.trail;
      let curC = null;
      if (bridge) {
        const cs = 0.5;
        curC = mk(CW * cs, H * cs);
        const cg = curC.getContext('2d');
        cg.setTransform(cs, 0, 0, cs, 0, 0);
        cg.fillStyle = CP.base; cg.fillRect(0, 0, CW, H);
        const r = rng(31337), n = 22;
        let x = 0;
        for (let k = 0; k < n; k++) {
          const w = (CW / n) * (0.75 + r() * 0.5);
          const lg = cg.createLinearGradient(x, 0, x + w, 0);
          lg.addColorStop(0, CP.edge); lg.addColorStop(0.32, CP.mid); lg.addColorStop(0.5, CP.hi(r(), r(), r()));
          lg.addColorStop(0.68, CP.mid2); lg.addColorStop(1, CP.edge);
          cg.fillStyle = lg; cg.fillRect(x - 1, 0, w + 2, H);
          x += w;
        }
        const vg2 = cg.createLinearGradient(0, 0, 0, H);
        vg2.addColorStop(0, CP.shade(0.55)); vg2.addColorStop(0.35, CP.shade(0)); vg2.addColorStop(0.8, CP.shade(0.1)); vg2.addColorStop(1, CP.shade(0.6));
        cg.fillStyle = vg2; cg.fillRect(0, 0, CW, H);
        // velvet sheen
        cg.globalCompositeOperation = 'soft-light';
        const sh = cg.createRadialGradient(CW * 0.55, H * 0.35, 0, CW * 0.55, H * 0.35, H * 0.9);
        sh.addColorStop(0, 'rgba(255,220,255,0.55)'); sh.addColorStop(1, 'rgba(255,220,255,0)');
        cg.fillStyle = sh; cg.fillRect(0, 0, CW, H);
        cg.globalCompositeOperation = 'source-over';
        // gold trims on both hems
        [[CW - 7, '#d9b46a'], [3, '#c9a15c']].forEach(([tx, col]) => {
          cg.fillStyle = col; cg.fillRect(tx, 0, 4, H);
          cg.fillStyle = 'rgba(255,220,150,0.35)'; cg.fillRect(tx - 3, 0, 10, H);
        });
      }
      function windAccent(g, u, fade) {
        if (u <= 0 || fade <= 0) return;
        g.save();
        g.lineCap = 'round';
        for (let k = 0; k < 16; k++) {
          const t0 = hash(k + 300) * 0.5, uu = u - t0;
          if (uu < 0 || uu > 1.5) continue;
          const y0 = (0.1 + 0.8 * hash(k + 301)) * H, len = (240 + 300 * hash(k + 302)) * scaleK;
          const head = -len * 0.5 + uu * (W + len) * (0.85 + 0.4 * hash(k + 303));
          const a = Math.sin(Math.PI * clamp(uu / 1.5)) * fade;
          g.strokeStyle = k % 3 ? `rgba(255,255,255,${0.8 * a})` : `rgba(150,160,255,${0.55 * a})`;
          g.lineWidth = (1.2 + 2.2 * hash(k + 304)) * scaleK;
          g.beginPath();
          for (let j = 0; j <= 14; j++) {
            const xx = head - len + (j / 14) * len, yy = y0 + Math.sin(xx * 0.005 + k + u * 1.6) * 30 * scaleK;
            if (j === 0) g.moveTo(xx, yy); else g.lineTo(xx, yy);
          }
          g.stroke();
        }
        for (let k = 0; k < 26; k++) {
          const t0 = hash(k + 400) * 0.6, uu = u - t0;
          if (uu < 0) continue;
          const xx = -30 + uu * W * (0.55 + 0.5 * hash(k + 401)), yy = hash(k + 402) * H + Math.sin(uu * 2.4 + k) * 34 * scaleK + uu * 20;
          if (xx > W + 40) continue;
          const z = (14 + 12 * hash(k + 403)) * scaleK;
          g.globalAlpha = 0.9 * fade;
          g.drawImage(petalSprite(k % 2 ? '#c3b8ff' : '#f0c6ec', (k + Math.floor(uu * 9)) % 12), xx - z / 2, yy - z / 2, z, z);
        }
        g.restore();
      }
      function drawNewScene(t, bs, be, handoffAt, handoffEnd) {
        const ns = 1 + 0.05 * (1 - E.outCubic(win(t, bs + (be - bs) * 0.4, handoffAt)));
        out.setTransform(dpr * ns, 0, 0, dpr * ns, dpr * (wFocus.x - wFocus.x * ns), dpr * (wFocus.y - wFocus.y * ns));
        out.globalAlpha = 1; out.globalCompositeOperation = 'source-over';
        out.drawImage(wpC, 0, 0, W, H);
        out.setTransform(dpr, 0, 0, dpr, 0, 0);
        windAccent(out, t - (bs + (be - bs) * 0.35), 1 - win(t, handoffAt, handoffEnd));
      }

      /* ---- frame --------------------------------------------------------- */
      const voidIn = E.outCubic;
      let lastBeat = '';
      function frame(t) {
        // progress channels (deterministic in t)
        let sk = skipAt >= 0 ? Math.max(0, t - skipAt) : -1;
        let p = E[sig.revealEase](win(t, C.reveal, C.reveal + sig.revealDur * timeScale));
        if (sk >= 0) p = Math.max(p, E.outCubic(clamp(sk / 0.38)));
        let bs = Infinity, be = Infinity;
        if (bridge) {
          bs = C.bridge; let bd = C.bridgeEnd - C.bridge;
          if (sk >= 0 && skipAt + 0.05 < bs) { bs = skipAt + 0.05; bd = Math.min(bd, 0.7); }
          be = bs + bd;
        }
        const handoffAt = bridge ? (sk >= 0 ? Math.min(C.handoff, be + 0.12) : C.handoff) : (sk >= 0 ? skipAt + 0.28 : C.handoff);
        const handoffEnd = bridge ? handoffAt + (sk >= 0 ? 0.45 : C.end - C.handoff) : (sk >= 0 ? handoffAt + 0.55 : C.end);
        const hp = win(t, handoffAt, handoffEnd);

        const beat = t >= handoffAt ? 'handoff' : (bridge && t >= bs) ? 'bridge' : sk >= 0 ? 'reveal' : t >= C.glint ? 'title' : t >= C.reveal ? 'reveal' : t >= C.draw ? 'draw' : 'void';
        if (beat !== lastBeat) {
          lastBeat = beat;
          root.dataset.beat = beat;
          if (beat === 'handoff') {
            root.style.pointerEvents = 'none';
            if (!exited && opts.onExit) { exited = true; try { opts.onExit(); } catch (_) {} }
          }
        }
        if (beat === 'handoff' || beat === 'bridge' || beat === 'title' || sk >= 0) bar.style.setProperty('--qi-p', '1');
        else bar.style.setProperty('--qi-p', String(clamp(t / C.handoff)).slice(0, 5));

        // camera: dolly-out from the eye, landing exactly on the wallpaper framing
        const camEnd = C.glint + 0.95 * timeScale;
        let cq = 1 - E.inOutCubic(win(t, 0, camEnd));
        if (sk >= 0) cq *= 1 - E.outCubic(clamp(sk / 0.38));
        const punch = stutterOn && sk < 0 && t >= C.reveal ? 1 + 0.075 * Math.exp(-(t - C.reveal) / 0.32) : 1; // 显影瞬间的镜头冲击
        const s = (1 + ((perfC !== wpC ? Math.min(sig.camera, 1.12) : sig.camera) - 1) * cq) * (bridge ? 1 + 0.07 * E.inCubic(win(t, bs, be)) : 1) * punch;
        const ox = (W * 0.5 - focus.x) * 0.3 * cq, oy = (H * 0.5 - focus.y) * 0.3 * cq;
        const camT = (g, d) => g.setTransform(d * s, 0, 0, d * s, d * (focus.x + ox - focus.x * s), d * (focus.y + oy - focus.y * s));

        out.setTransform(1, 0, 0, 1, 0, 0);
        out.globalAlpha = 1; out.globalCompositeOperation = 'source-over';
        out.fillStyle = sig.base; out.fillRect(0, 0, canvas.width, canvas.height);

        const bE = bridge && t >= bs ? E.inOutCubic(win(t, bs, be)) : 0;
        const leadX = lerp(0, W + CW, bE), trailX = leadX - CW;
        const oldVisible = !bridge || t < bs || leadX < W;
        if (!oldVisible) {
          curtainCovered = true;
          drawNewScene(t, bs, be, handoffAt, handoffEnd);
          root.style.opacity = hp > 0 ? String(1 - E.inOutSine(hp)) : '';
          return hp;
        }

        camT(out, dpr);
        if (p < 1) {
          // void + ambience
          out.globalAlpha = voidIn(win(t, 0, 0.42 * timeScale));
          out.drawImage(voidC, 0, 0, W, H);
          out.globalAlpha = 1;
          S.ambient && S.ambient(out, t, p, ctx);
          // line art
          const heads = advanceLines(t);
          const la = 1 - E.inQuad(clamp((p - 0.55) / 0.45));
          if (la > 0) {
            if (bloomC) {
              bg.setTransform(1, 0, 0, 1, 0, 0);
              bg.clearRect(0, 0, bloomC.width, bloomC.height);
              bg.drawImage(lineC, 0, 0, bloomC.width, bloomC.height);
              out.globalCompositeOperation = 'lighter';
              out.globalAlpha = ls.glow * la * 0.9;
              out.drawImage(bloomC, 0, 0, W, H);
              out.drawImage(bloomC, -1.5, -1.5, W + 3, H + 3);
            }
            out.globalCompositeOperation = sig.ground === 'dark' ? 'lighter' : 'source-over';
            out.globalAlpha = la;
            out.drawImage(lineC, 0, 0, W, H);
            // pen heads
            out.globalCompositeOperation = 'lighter';
            const hs = glowSprite(ls.head);
            for (let i = 0; i < heads.length; i += 3) {
              const z = (sig.ground === 'dark' ? 14 : 9) * (0.6 + heads[i + 2] * 0.6);
              out.globalAlpha = la * (sig.ground === 'dark' ? 0.95 : 0.55);
              out.drawImage(hs, heads[i] - z / 2, heads[i + 1] - z / 2, z, z);
            }
            out.globalAlpha = 1; out.globalCompositeOperation = 'source-over';
          }
          // first spark in the eye
          const sp = pulse(t, C.spark - 0.12, C.spark + 0.1, C.draw + 0.75);
          drawFlare(out, focus.x, focus.y, 110 * scaleK * sp, sp, sig.glint, t * 0.6);
        }
        // colour reveal
        if (p > 0) {
          if (p >= 1) {
            out.drawImage(perfC, 0, 0, W, H);
          } else {
            renderMask(t, p);
            tg.setTransform(1, 0, 0, 1, 0, 0);
            tg.globalCompositeOperation = 'source-over';
            tg.clearRect(0, 0, tmpC.width, tmpC.height);
            tg.drawImage(perfC, 0, 0);
            if (tintA) {
              const d = (1 - p) * 16 * scaleK * dpr * (0.6 + 0.4 * Math.sin(t * 40));
              tg.globalCompositeOperation = 'lighter';
              tg.globalAlpha = 0.42 * (1 - p);
              tg.drawImage(tintA, -d, 0); tg.drawImage(tintB, d, 0);
              tg.globalAlpha = 1;
            }
            tg.globalCompositeOperation = 'destination-in';
            tg.drawImage(maskC, 0, 0, tmpC.width, tmpC.height);
            tg.globalCompositeOperation = 'source-over';
            out.drawImage(tmpC, 0, 0, W, H);
          }
          // dark themes: a last whisper of line glow over the fresh colour
          if (sig.ground === 'dark' && p < 1) {
            out.globalCompositeOperation = 'lighter';
            out.globalAlpha = 0.32 * Math.pow(1 - p, 2);
            out.drawImage(lineC, 0, 0, W, H);
            out.globalAlpha = 1; out.globalCompositeOperation = 'source-over';
          }
        }
        S.accent && S.accent(out, t, p, ctx);
        // 点睛 · eye glint
        const gp = sk >= 0 ? 0 : pulse(t, C.glint - 0.06, C.glint + 0.16, C.glint + 0.95 * timeScale);
        if (gp > 0) {
          drawFlare(out, focus.x, focus.y, 132 * scaleK * gp, gp * 0.85, sig.glint, 0.4 + t * 0.35);
          out.save();
          out.globalCompositeOperation = 'lighter';
          const rp = win(t, C.glint, C.glint + 0.8 * timeScale);
          out.globalAlpha = (1 - rp) * 0.45;
          const rr = 12 * scaleK + E.outCubic(rp) * 120 * scaleK;
          out.drawImage(ringSprite(sig.glint), focus.x - rr, focus.y - rr, rr * 2, rr * 2);
          out.restore();
        }
        out.setTransform(1, 0, 0, 1, 0, 0);
        S.screen && S.screen(out, t, p, ctx, dpr, sk);

        // 蓄力抽空：黑场 → 四连闪特写 → 显影闪白（跳过开场时不演）
        if (stutterOn && sk < 0 && t >= stutGap - 0.01 && t < C.reveal + 0.7) {
          out.setTransform(1, 0, 0, 1, 0, 0);
          if (t < C.reveal) {
            let k = -1;
            for (let i = 0; i < stutHits.length; i++) if (t >= stutHits[i]) k = i;
            if (t >= stutGap && k < 0) {
              out.fillStyle = '#05040a'; out.fillRect(0, 0, canvas.width, canvas.height);
            } else if (k >= 0) {
              const c = crops[k], z = c.z * (1 + 0.05 * win(t, stutHits[k], stutHits[k] + 0.4 * timeScale));
              const sw = W / z, sh = H / z, sx = clamp(c.x - sw / 2, 0, W - sw), sy = clamp(c.y - sh / 2, 0, H - sh);
              out.imageSmoothingQuality = 'high';
              out.drawImage(perfC, sx * dpr, sy * dpr, sw * dpr, sh * dpr, 0, 0, canvas.width, canvas.height);
            }
          }
          let fl = 0;
          const hit = (tt, a, tau) => { if (t >= tt && t < tt + tau * 6) fl = Math.max(fl, a * Math.exp(-(t - tt) / tau)); };
          hit(C.reveal, 0.9, 0.11);
          stutHits.forEach(tt => hit(tt, 0.28, 0.05));
          if (fl > 0.003) {
            out.globalCompositeOperation = 'screen'; out.globalAlpha = fl;
            out.fillStyle = '#fff7ec'; out.fillRect(0, 0, canvas.width, canvas.height);
            out.globalAlpha = 1; out.globalCompositeOperation = 'source-over';
          }
        }

        // curtain pass: old shot → velvet → new theme, wind follows the curtain
        if (bridge && t >= bs) {
          out.setTransform(dpr, 0, 0, dpr, 0, 0);
          // soft shadow the curtain casts ahead onto the old shot
          const shL = out.createLinearGradient(leadX, 0, leadX + 160 * scaleK, 0);
          shL.addColorStop(0, curtainShadow(0.75)); shL.addColorStop(1, curtainShadow(0));
          out.fillStyle = shL; out.fillRect(leadX, 0, 160 * scaleK, H);
          if (trailX > 0) {
            out.save(); out.beginPath(); out.rect(0, 0, trailX, H); out.clip();
            drawNewScene(t, bs, be, handoffAt, handoffEnd);
            out.setTransform(dpr, 0, 0, dpr, 0, 0);
            const shT = out.createLinearGradient(trailX - 120 * scaleK, 0, trailX, 0);
            shT.addColorStop(0, curtainTrail(0)); shT.addColorStop(1, curtainTrail(0.45));
            out.fillStyle = shT; out.fillRect(trailX - 120 * scaleK, 0, 120 * scaleK, H);
            out.restore();
          }
          // the velvet itself, with a slight billow
          const bil = Math.sin(win(t, bs, be) * Math.PI) * 0.035;
          out.save();
          out.setTransform(dpr * (1 + bil), 0, 0, dpr, dpr * (trailX - CW * bil * 0.5), 0);
          out.drawImage(curC, 0, 0, CW, H);
          out.restore();
          out.setTransform(1, 0, 0, 1, 0, 0);
        }

        // neon title decode
        if (styleKey === 'neon' && (beat === 'title' || beat === 'handoff')) {
          chars.forEach((el, i) => {
            const lockAt = C.glint + 0.12 + i * 0.11;
            if (t < lockAt) {
              const g = SCRAMBLE[Math.floor(hash(i * 13 + Math.floor(t * 24)) * SCRAMBLE.length)];
              if (el.textContent !== g) el.textContent = g;
              el.classList.add('is-scramble');
            } else if (el.textContent !== el.dataset.ch) {
              el.textContent = el.dataset.ch;
              el.classList.remove('is-scramble');
            }
          });
        }
        // hand the stage back
        root.style.opacity = hp > 0 ? String(1 - E.inOutSine(hp)) : '';
        return hp;
      }

      root.dataset.beat = 'void';
      startedAt = performance.now();
      // deterministic frame access for capture tools; with an intro clip it waits for the matching video frame
      ctrl.render = t => (introVideoFn && perfPaint ? ctrl.seekMedia(t).then(() => frame(t)) : frame(t));
      if (opts.freezeAt != null) {
        const ft = Number(opts.freezeAt) || 0;
        frame(ft);
        if (introVideoFn && perfPaint && ft >= C.reveal) ctrl.seekMedia(ft).then(ok => { if (ok && !aborted) frame(ft); });
        return;
      }
      const tick = () => {
        if (aborted) return;
        const t = nowT();
        mediaStep(t);
        const hp = frame(t);
        // the curtain now hides the performance completely: hand the decoder back right away
        if (curtainCovered && media.size) releaseMedia();
        if (hp >= 1) { finish(); return; }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }

    function runReduced(wpC) {
      releaseMedia();
      out.setTransform(1, 0, 0, 1, 0, 0);
      out.drawImage(wpC, 0, 0);
      root.dataset.beat = 'title';
      startedAt = performance.now();
      setTimeout(() => {
        if (aborted) return;
        root.dataset.beat = 'handoff';
        root.style.pointerEvents = 'none';
        if (!exited && opts.onExit) { exited = true; try { opts.onExit(); } catch (_) {} }
        root.style.transition = 'opacity .5s ease';
        root.style.opacity = '0';
      }, 1100);
      setTimeout(() => finish(), 1650);
    }

    return ctrl;
  }

  /* ------------------------------------------------------------------------
     Void painters (static, painted once)
     ------------------------------------------------------------------------ */
  function paintVoid(g, W, H, styleKey, sig, wpC, focus) {
    const r = rng(77 + styleKey.length);
    const rad = (x, y, rr, stops) => {
      const gr = g.createRadialGradient(x, y, 0, x, y, rr);
      stops.forEach(([o, c]) => gr.addColorStop(o, c));
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
    };
    if (styleKey === 'porcelain') {
      rad(focus.x, focus.y, Math.max(W, H), [[0, '#172350'], [0.5, '#090e28'], [1, '#03050e']]);
    } else if (styleKey === 'milktea') {
      const lg = g.createLinearGradient(0, 0, W * 0.4, H);
      lg.addColorStop(0, '#fffdf9'); lg.addColorStop(1, '#f4eee6');
      g.fillStyle = lg; g.fillRect(0, 0, W, H);
    } else if (styleKey === 'neon') {
      rad(focus.x, focus.y, Math.max(W, H) * 0.9, [[0, '#0b1230'], [0.6, '#050817'], [1, '#020308']]);
    } else if (styleKey === 'sakura') {
      const lg = g.createLinearGradient(0, 0, 0, H);
      lg.addColorStop(0, '#120a20'); lg.addColorStop(0.55, '#2c1736'); lg.addColorStop(1, '#5a2a44');
      g.fillStyle = lg; g.fillRect(0, 0, W, H);
    } else if (styleKey === 'ink') {
      g.fillStyle = '#f4f1e7'; g.fillRect(0, 0, W, H);
    } else if (styleKey === 'amber') {
      rad(W * 0.8, H * 0.45, Math.max(W, H), [[0, '#160d08'], [1, '#040303']]);
    } else if (styleKey === 'veil') {
      rad(focus.x, focus.y, Math.max(W, H), [[0, '#1d1230'], [0.5, '#0c0816'], [1, '#040308']]);
    } else if (styleKey === 'breeze') {
      const lg = g.createLinearGradient(0, 0, W, H);
      lg.addColorStop(0, '#fdfcff'); lg.addColorStop(0.6, '#f4f2fd'); lg.addColorStop(1, '#f8eef7');
      g.fillStyle = lg; g.fillRect(0, 0, W, H);
    }
    // latent ghost of the very wallpaper we are about to reveal
    g.save();
    try { g.filter = sig.ghostFilter; } catch (_) {}
    g.globalAlpha = sig.ghost;
    g.globalCompositeOperation = sig.ground === 'dark' ? 'screen' : 'multiply';
    g.drawImage(wpC, 0, 0, W, H);
    g.restore();
    g.filter = 'none';
    if (styleKey === 'ink' || styleKey === 'milktea' || styleKey === 'breeze') {
      // paper grain
      const nc = makeCanvas(160, 160), ng = nc.getContext('2d');
      const id = ng.createImageData(160, 160);
      for (let i = 0; i < id.data.length; i += 4) {
        const v = 190 + r() * 65;
        id.data[i] = v; id.data[i + 1] = v - 3; id.data[i + 2] = v - 12; id.data[i + 3] = styleKey === 'ink' ? 22 : 10;
      }
      ng.putImageData(id, 0, 0);
      g.fillStyle = g.createPattern(nc, 'repeat'); g.fillRect(0, 0, W, H);
    }
    if (styleKey === 'neon') {
      // perspective floor grid
      g.save();
      g.strokeStyle = 'rgba(70,240,255,0.10)'; g.lineWidth = 1;
      const hz = H * 0.62;
      for (let i = -14; i <= 14; i++) { g.beginPath(); g.moveTo(W * 0.5 + i * 30, hz); g.lineTo(W * 0.5 + i * W * 0.16, H); g.stroke(); }
      for (let k = 0; k < 9; k++) { const y = hz + Math.pow(k / 8, 2.2) * (H - hz); g.globalAlpha = 0.3 + k / 12; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
      g.restore();
    }
    const vg = g.createRadialGradient(W * 0.6, H * 0.45, Math.min(W, H) * 0.3, W * 0.6, H * 0.45, Math.max(W, H) * 0.85);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, sig.ground === 'dark' ? 'rgba(0,0,0,0.6)' : 'rgba(110,90,70,0.10)');
    g.fillStyle = vg; g.fillRect(0, 0, W, H);
  }

  /* ------------------------------------------------------------------------
     Signatures
     ------------------------------------------------------------------------ */
  const STAR_FIELD = (() => { const r = rng(4242); return Array.from({ length: 220 }, () => [r(), r(), r(), r()]); })();
  const SIGNATURES = {
    /* 01 · 青花星穹 —— 星点 → 鎏金星座线 → 青花釉色从扇面晕开，釉裂金边 */
    porcelain: {
      ambient(g, t, p, c) {
        g.save(); g.globalCompositeOperation = 'lighter';
        const st = softSprite('#cfdcff');
        for (const [x, y, a, b] of STAR_FIELD) {
          const tw = 0.25 + 0.75 * Math.pow(Math.sin(t * (1.2 + b * 2.4) + a * 20) * 0.5 + 0.5, 2);
          const z = 1.4 + b * 3.2;
          g.globalAlpha = tw * (0.25 + a * 0.6) * win(t, 0.05, 0.6);
          g.drawImage(st, x * c.W - z, y * c.H - z, z * 2, z * 2);
        }
        g.restore();
      },
      blobs(t, p, c) {
        const R1 = clamp(p * 1.04) * farthest(c.A.x, c.A.y, c.W, c.H) * 1.12;
        const R2 = clamp((p - 0.08) / 0.92) * c.maxD * 1.1;
        return [[c.A.x, c.A.y, R1, 11, 0.16], [c.focus.x, c.focus.y, R2, 23, 0.14]];
      },
      mask(g, t, p, c) { for (const [x, y, R, sd, am] of this.blobs(t, p, c)) { if (R > 0) { blobPath(g, x, y, R, sd, am, t); g.fill(); } } },
      accent(g, t, p, c) {
        if (p <= 0 || p >= 1) return;
        g.save(); g.globalCompositeOperation = 'lighter';
        const a = Math.sin(Math.PI * p);
        for (const [x, y, R, sd, am] of this.blobs(t, p, c)) {
          const rf = 1 - clamp(R / (c.maxD * 0.9));
          if (R <= 2 || rf <= 0) continue;
          blobPath(g, x, y, R, sd, am, t);
          g.strokeStyle = `rgba(255,206,120,${0.6 * a * rf})`; g.lineWidth = 2.2; g.stroke();
          g.strokeStyle = `rgba(255,236,190,${0.22 * a * rf})`; g.lineWidth = 9; g.stroke();
        }
        // gold dust shed by the glaze front
        const [x, y, R] = this.blobs(t, p, c)[0];
        const st = glowSprite('#ffd58a');
        for (let k = 0; k < 46; k++) {
          const th = hash(k) * TAU + t * 0.2, rr = R * (0.92 + 0.12 * hash(k + 9));
          const z = 6 + 10 * hash(k + 3);
          g.globalAlpha = a * (0.4 + 0.6 * hash(k + 5));
          g.drawImage(st, x + Math.cos(th) * rr - z / 2, y + Math.sin(th) * rr - z / 2, z, z);
        }
        g.restore();
      },
      screen(g, t, p, c, dpr, sk) {
        // fan sheen: a single diagonal light pass right after the glint
        const q = sk >= 0 ? 0 : win(t, c.C.glint + 0.1, c.C.glint + 1.2);
        if (q <= 0 || q >= 1) return;
        g.save(); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.globalCompositeOperation = 'soft-light';
        const x = lerp(-0.3, 1.3, E.inOutSine(q)) * c.W;
        const lg = g.createLinearGradient(x - 220, 0, x + 220, c.H * 0.3);
        lg.addColorStop(0, 'rgba(255,240,200,0)'); lg.addColorStop(0.5, 'rgba(255,240,200,0.75)'); lg.addColorStop(1, 'rgba(255,240,200,0)');
        g.fillStyle = lg; g.fillRect(0, 0, c.W, c.H);
        g.restore();
      }
    },

    /* 02 · 云间茶会 —— 奶茶拉花流线 → 牛奶入茶般的旋涡晕开 → 珍珠落下 */
    milktea: {
      ambient(g, t, p, c) {
        g.save();
        const sp = softSprite('#d9cffc');
        for (let k = 0; k < 26; k++) {
          const x = hash(k) * c.W, y = ((hash(k + 40) * c.H - t * (14 + 26 * hash(k + 7))) % c.H + c.H) % c.H;
          const z = (30 + 70 * hash(k + 3)) * c.scaleK;
          g.globalAlpha = 0.18 * win(t, 0, 0.8);
          g.drawImage(sp, x - z / 2, y - z / 2, z, z);
        }
        g.restore();
      },
      swirl(t, p, c) {
        const list = [];
        const N = 30;
        for (let k = 0; k < N; k++) {
          const dk = (k / N) * 0.55;
          const q = E.outCubic(clamp((p - dk) / 0.45));
          if (q <= 0) continue;
          const ang = k * 0.72 + p * 2.4;
          const dist = (k / N) * c.maxD * 0.82 * q;
          list.push([c.A.x + Math.cos(ang) * dist, c.A.y + Math.sin(ang) * dist * 0.86, q * (46 + k * 11) * c.scaleK * 1.6, k]);
        }
        return list;
      },
      mask(g, t, p, c) {
        for (const [x, y, R, k] of this.swirl(t, p, c)) { blobPath(g, x, y, R, 300 + k, 0.2, t, 40); g.fill(); }
        const R = E.inCubic(clamp((p - 0.25) / 0.75)) * c.maxD * 1.25;
        if (R > 0) { blobPath(g, c.A.x, c.A.y, R, 77, 0.12, t); g.fill(); }
      },
      accent(g, t, p, c) {
        if (p > 0 && p < 1) {
          g.save();
          const a = Math.sin(Math.PI * p);
          for (const [x, y, R, k] of this.swirl(t, p, c)) {
            blobPath(g, x, y, R, 300 + k, 0.2, t, 40);
            g.strokeStyle = `rgba(255,255,255,${0.75 * a})`; g.lineWidth = 3; g.stroke();
          }
          g.restore();
        }
        // tapioca pearls dropping & bouncing beside the title (glint beat)
        const C = c.C;
        if (t > C.glint - 0.1) {
          const ps = pearlSprite();
          g.save();
          for (let k = 0; k < 5; k++) {
            const t0 = C.glint + 0.55 + k * 0.11;
            const u = t - t0; if (u <= 0) continue;
            const x = c.W * 0.074 + k * 30 * c.scaleK + 12;
            const floorY = c.H * 0.5 + 150 * c.scaleK;
            // drop then two damped bounces (analytic)
            const g1 = 2400 * c.scaleK, v0 = 0;
            const tf = Math.sqrt((2 * (floorY + 60)) / g1);
            let y;
            if (u < tf) y = -60 + 0.5 * g1 * u * u + v0;
            else {
              const v1 = g1 * tf * 0.42, u2 = u - tf, tb = (2 * v1) / g1;
              if (u2 < tb) y = floorY - (v1 * u2 - 0.5 * g1 * u2 * u2);
              else { const v2 = v1 * 0.35, u3 = u2 - tb, tc = (2 * v2) / g1; y = u3 < tc ? floorY - (v2 * u3 - 0.5 * g1 * u3 * u3) : floorY; }
            }
            const z = 22 * c.scaleK;
            g.globalAlpha = 1;
            g.drawImage(ps, x - z / 2, y - z / 2, z, z);
          }
          g.restore();
        }
      }
    },

    /* 03 · 赛博霓虹 —— 全息扫描线 → 切片故障显影 + RGB 分离 → 准星锁定瞳孔 */
    neon: {
      ambient(g, t, p, c) {
        g.save(); g.globalCompositeOperation = 'lighter';
        const sp = softSprite('#53fff0');
        for (let k = 0; k < 60; k++) {
          const x = hash(k + 1) * c.W, y = ((hash(k + 50) * c.H - t * (30 + 80 * hash(k + 9))) % c.H + c.H) % c.H;
          const z = 2 + 4 * hash(k + 4);
          g.globalAlpha = 0.5 * hash(k + 2) * win(t, 0, 0.5);
          g.drawImage(sp, x - z, y - z, z * 2, z * 2);
        }
        // scan beam during line art
        const q = win(t, c.C.draw, c.C.reveal + 0.2);
        if (q > 0 && q < 1) {
          const y = lerp(-0.05, 1.05, q) * c.H;
          const lg = g.createLinearGradient(0, y - 60, 0, y + 6);
          lg.addColorStop(0, 'rgba(83,255,240,0)'); lg.addColorStop(0.9, 'rgba(83,255,240,0.18)'); lg.addColorStop(1, 'rgba(220,255,252,0.9)');
          g.globalAlpha = 1; g.fillStyle = lg; g.fillRect(0, y - 60, c.W, 62);
        }
        g.restore();
      },
      mask(g, t, p, c) {
        if (p > 0.95) { g.fillRect(-20, -20, c.W + 40, c.H + 40); return; }
        const bands = 34, bh = c.H / bands;
        for (let j = 0; j < bands; j++) {
          const u = hash(j * 7.3) * 0.62;
          const q = E.outExpo(clamp((p - u) / 0.32));
          if (q <= 0) continue;
          const jit = (hash(j + Math.floor(t * 30)) - 0.5) * 60 * (1 - q);
          const fromRight = hash(j + 2) > 0.5;
          const w = c.W * q;
          g.fillRect(fromRight ? c.W - w + jit : jit - 8, j * bh - 3, w + 8, bh + 6);
        }
      },
      accent(g, t, p, c) {
        // targeting reticle closing on the eye
        const C = c.C;
        const q = win(t, C.glint - 0.5, C.glint + 0.1);
        const fade = 1 - win(t, C.glint + 0.9, C.glint + 1.5);
        if (q <= 0 || fade <= 0) return;
        const { x, y } = c.focus;
        const R = lerp(220, 46, E.outExpo(q)) * c.scaleK;
        g.save(); g.globalCompositeOperation = 'lighter';
        g.globalAlpha = fade * (0.6 + 0.4 * (Math.floor(t * 18) % 2));
        g.strokeStyle = '#53fff0'; g.lineWidth = 1.6;
        const L = R * 0.42;
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sy]) => {
          g.beginPath(); g.moveTo(x + sx * R, y + sy * (R - L)); g.lineTo(x + sx * R, y + sy * R); g.lineTo(x + sx * (R - L), y + sy * R); g.stroke();
        });
        g.globalAlpha = fade * 0.55;
        g.beginPath(); g.arc(x, y, R * 1.35, t * 2, t * 2 + 1.4); g.stroke();
        g.beginPath(); g.arc(x, y, R * 1.35, t * 2 + Math.PI, t * 2 + Math.PI + 1.4); g.stroke();
        if (q >= 1) {
          g.globalAlpha = fade;
          g.fillStyle = '#c8fffb';
          g.font = `600 ${Math.round(11 * Math.max(1, c.scaleK))}px "SF Mono", Menlo, Consolas, monospace`;
          g.fillText('LINK · OK', x + R + 12, y - R + 10);
          g.fillStyle = 'rgba(83,255,240,0.7)';
          g.fillText('QWEN.EYE  ' + (98 + Math.floor(hash(Math.floor(t * 12)) * 2)) + '.7%', x + R + 12, y - R + 26);
        }
        g.restore();
      },
      screen(g, t, p, c, dpr) {
        // slice displacement glitches while decoding
        if (p <= 0.02 || p >= 0.98) return;
        const f = Math.floor(t * 22);
        if (hash(f) < 0.45) return;
        const cw = g.canvas.width, chh = g.canvas.height;
        for (let k = 0; k < 3; k++) {
          const y = Math.floor(hash(f * 3 + k) * chh), h = Math.floor((8 + 40 * hash(f + k * 5)) * dpr);
          const dx = Math.floor((hash(f + k * 11) - 0.5) * 80 * dpr);
          try { g.drawImage(g.canvas, 0, y, cw, h, dx, y, cw, h); } catch (_) {}
        }
      }
    },

    /* 04 · 落樱暮色 —— 风把花瓣吹进画面，花瓣经过处留下颜色，暮光斜扫 */
    sakura: {
      petals(t, c, n) {
        const arr = [];
        for (let k = 0; k < n; k++) {
          const sp = 0.55 + 0.6 * hash(k + 3);
          const t0 = c.C.reveal - 0.5 + hash(k) * 1.2;
          const u = t - t0;
          if (u < 0) continue;
          const x = -60 + u * c.W * 0.62 * sp;
          if (x > c.W + 80) continue;
          const y = hash(k + 11) * c.H * 1.1 - 40 + Math.sin(u * 2.2 + k) * 40 * c.scaleK + u * 30;
          arr.push([x, y, k, u]);
        }
        return arr;
      },
      ambient(g, t, p, c) {
        // a few early petals before the gust
        g.save();
        for (let k = 0; k < 10; k++) {
          const x = ((hash(k) * c.W + t * 40 * (0.5 + hash(k + 1))) % (c.W + 80)) - 40;
          const y = ((hash(k + 5) * c.H + t * 34) % (c.H + 80)) - 40;
          const z = 16 * c.scaleK + 8 * hash(k);
          g.globalAlpha = 0.5 * win(t, 0.1, 0.8);
          g.drawImage(petalSprite('#ff9eb8', (k + Math.floor(t * 6)) % 12), x - z / 2, y - z / 2, z, z);
        }
        g.restore();
      },
      mask(g, t, p, c) {
        const front = lerp(-0.06, 1.3, p) * c.W;
        g.beginPath(); g.moveTo(-10, -10);
        const steps = 24;
        for (let k = 0; k <= steps; k++) {
          const y = (k / steps) * (c.H + 20) - 10;
          const x = front - (y / c.H) * c.W * 0.18 + Math.sin(k * 1.3 + t * 1.6) * 40 * c.scaleK + Math.sin(k * 3.7) * 24;
          g.lineTo(x, y);
        }
        g.lineTo(-10, c.H + 10); g.closePath(); g.fill();
        for (const [x, y, k] of this.petals(t, c, 70)) {
          if (x > front + c.W * 0.25) continue;
          const R = (26 + 40 * hash(k + 4)) * c.scaleK * (0.4 + p);
          g.beginPath(); g.arc(x, y, R, 0, TAU); g.fill();
        }
      },
      accent(g, t, p, c) {
        g.save();
        const fade = 1 - win(t, c.C.handoff - 0.2, c.C.handoff + 0.5);
        for (const [x, y, k, u] of this.petals(t, c, 70)) {
          const z = (16 + 14 * hash(k + 8)) * c.scaleK * 1.2;
          g.globalAlpha = 0.9 * fade;
          g.drawImage(petalSprite(k % 3 ? '#ff9eb8' : '#ffc4d6', (k + Math.floor(u * 9)) % 12), x - z / 2, y - z / 2, z, z);
        }
        g.restore();
      },
      screen(g, t, p, c, dpr, sk) {
        const q = sk >= 0 ? 0 : win(t, c.C.glint - 0.2, c.C.glint + 1.4);
        if (q <= 0 || q >= 1) return;
        g.save(); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.globalCompositeOperation = 'soft-light';
        const x = lerp(-0.4, 1.4, E.inOutSine(q)) * c.W;
        const lg = g.createLinearGradient(x - 320, c.H, x + 320, 0);
        lg.addColorStop(0, 'rgba(255,170,120,0)'); lg.addColorStop(0.5, 'rgba(255,190,150,0.8)'); lg.addColorStop(1, 'rgba(255,170,120,0)');
        g.fillStyle = lg; g.fillRect(0, 0, c.W, c.H);
        g.restore();
      }
    },

    /* 05 · 墨韵宣纸 —— 毛笔飞白勾线 → 数滴墨在宣纸上晕染成画 → 朱砂落印 */
    ink: {
      drops(t, p, c) {
        const f = c.focus, a = c.A;
        const seeds = [
          [f.x, f.y, 0.0, 1.0], [a.x, a.y, 0.08, 0.9], [f.x + c.W * 0.04, c.H * 0.92, 0.18, 0.8],
          [c.W * 0.18, c.H * 0.86, 0.3, 0.7], [c.W * 0.32, c.H * 0.22, 0.4, 0.7], [c.W * 0.95, c.H * 0.15, 0.26, 0.6]
        ];
        return seeds.map(([x, y, d, s], i) => {
          const q = clamp((p - d) / (1 - d));
          return [x, y, q * farthest(x, y, c.W, c.H) * (0.55 + 0.6 * s), 500 + i * 7, 0.24];
        });
      },
      ambient(g, t, p, c) {},
      mask(g, t, p, c) { for (const [x, y, R, sd, am] of this.drops(t, p, c)) { if (R > 0) { blobPath(g, x, y, R, sd, am, t * 0.3, 96); g.fill(); } } },
      accent(g, t, p, c) {
        if (p <= 0 || p >= 1) return;
        g.save();
        const a = Math.sin(Math.PI * p);
        for (const [x, y, R, sd, am] of this.drops(t, p, c)) {
          const rf = 1 - clamp(R / (c.maxD * 0.55));
          if (R <= 2 || rf <= 0) continue;
          blobPath(g, x, y, R, sd, am, t * 0.3, 96);
          g.strokeStyle = `rgba(28,36,58,${0.16 * a * rf})`; g.lineWidth = 6; g.stroke();
          g.strokeStyle = `rgba(28,36,58,${0.32 * a * rf})`; g.lineWidth = 1.2; g.stroke();
        }
        g.restore();
      }
    },

    /* 06 · 琥珀夜读 —— 一片黑里灯芯闪两下点燃，暖光圈带着闪烁向外照亮书房 */
    amber: {
      lampOn(t, c) {
        const r = c.C.reveal;
        if (t < r - 0.42) return 0;
        const u = t - (r - 0.42);
        const flick = [[0, 0], [0.06, 0.9], [0.11, 0.1], [0.19, 0.75], [0.25, 0.2], [0.34, 1]];
        if (u >= 0.34) return 1;
        for (let i = flick.length - 1; i >= 0; i--) if (u >= flick[i][0]) return flick[i][1];
        return 0;
      },
      ambient(g, t, p, c) {
        g.save(); g.globalCompositeOperation = 'lighter';
        const sp = softSprite('#ffb85c');
        for (let k = 0; k < 40; k++) {
          const x = hash(k) * c.W + Math.sin(t * 0.6 + k) * 20, y = ((hash(k + 30) * c.H - t * (8 + 14 * hash(k + 4))) % c.H + c.H) % c.H;
          const z = 2 + 5 * hash(k + 6);
          g.globalAlpha = 0.35 * hash(k + 9) * win(t, 0.2, 1.2);
          g.drawImage(sp, x - z, y - z, z * 2, z * 2);
        }
        const on = this.lampOn(t, c);
        if (on > 0) {
          g.globalAlpha = on * 0.9;
          const z = 360 * c.scaleK;
          g.drawImage(glowSprite('#ffb85c'), c.A.x - z / 2, c.A.y - z / 2, z, z);
        }
        g.restore();
      },
      mask(g, t, p, c) {
        const R = p * farthest(c.A.x, c.A.y, c.W, c.H) * 1.25 * (1 + 0.025 * Math.sin(t * 31) + 0.015 * Math.sin(t * 53));
        if (R > 0) { blobPath(g, c.A.x, c.A.y, R, 900, 0.06, t * 2); g.fill(); }
      },
      accent(g, t, p, c) {
        g.save(); g.globalCompositeOperation = 'lighter';
        const fade = 1 - win(t, c.C.handoff - 0.3, c.C.handoff + 0.4);
        if (p > 0) {
          // dust drifting through the lamp beam
          const sp = softSprite('#ffd79a');
          for (let k = 0; k < 34; k++) {
            const ang = hash(k) * TAU, d0 = (0.1 + 0.8 * hash(k + 1)) * c.maxD * 0.55 * p;
            const x = c.A.x + Math.cos(ang) * d0 + Math.sin(t * 0.7 + k) * 18, y = c.A.y + Math.sin(ang) * d0 * 0.7 - t * 6;
            const z = 2.5 + 4 * hash(k + 2);
            g.globalAlpha = 0.55 * hash(k + 3) * fade;
            g.drawImage(sp, x - z, y - z, z * 2, z * 2);
          }
          // warm bloom around the lamp, settling down with the reveal
          const z = 520 * c.scaleK;
          g.globalAlpha = (0.35 + 0.25 * (1 - p)) * fade * (0.92 + 0.08 * Math.sin(t * 23));
          g.drawImage(glowSprite('#ffb05a'), c.A.x - z / 2, c.A.y - z / 2, z, z);
        }
        g.restore();
      }
    }
  };

  /* 07 · 帘影流光 —— 暗场里一道光缝沿着斜光方向劈开，向两侧推开成全彩 */
  SIGNATURES.veil = {
    geom(c) {
      // beam direction: from the light source (anchor) through the eye
      const dx = c.focus.x - c.A.x, dy = c.focus.y - c.A.y, L = Math.hypot(dx, dy) || 1;
      const ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
      let maxN = 0;
      [[0, 0], [c.W, 0], [0, c.H], [c.W, c.H]].forEach(([x, y]) => { maxN = Math.max(maxN, Math.abs((x - c.focus.x) * nx + (y - c.focus.y) * ny)); });
      return { ux, uy, nx, ny, maxN, len: c.envDiag * 1.5 };
    },
    band(g, c, w, t) {
      const G = this.geom(c), f = c.focus;
      const ax = f.x - G.ux * G.len, ay = f.y - G.uy * G.len, bx = f.x + G.ux * G.len, by = f.y + G.uy * G.len;
      const wob = (k) => w * (1 + 0.04 * Math.sin(t * 2 + k));
      g.beginPath();
      g.moveTo(ax + G.nx * wob(0), ay + G.ny * wob(0)); g.lineTo(bx + G.nx * wob(1), by + G.ny * wob(1));
      g.lineTo(bx - G.nx * wob(2), by - G.ny * wob(2)); g.lineTo(ax - G.nx * wob(3), ay - G.ny * wob(3));
      g.closePath();
    },
    width(p, c) { const G = this.geom(c); return 4 + p * G.maxN * 1.15; },
    ambient(g, t, p, c) {
      g.save(); g.globalCompositeOperation = 'lighter';
      const sp = softSprite('#d9c4ff');
      for (let k = 0; k < 50; k++) {
        const x = hash(k + 3) * c.W + Math.sin(t * 0.5 + k) * 14, y = ((hash(k + 21) * c.H - t * (6 + 12 * hash(k + 4))) % c.H + c.H) % c.H;
        const z = 1.5 + 3.5 * hash(k + 8);
        g.globalAlpha = 0.4 * hash(k + 1) * win(t, 0.1, 0.9);
        g.drawImage(sp, x - z, y - z, z * 2, z * 2);
      }
      // the slit of light is "charging" right before the reveal
      const pre = pulse(t, c.C.reveal - 0.5, c.C.reveal, c.C.reveal + 0.2);
      if (pre > 0) {
        this.band(g, c, 1.5 + pre * 2.5, t);
        g.fillStyle = `rgba(255,226,170,${0.65 * pre})`; g.fill();
      }
      g.restore();
    },
    mask(g, t, p, c) { this.band(g, c, this.width(p, c), t); g.fill(); },
    accent(g, t, p, c) {
      if (p <= 0 || p >= 1) return;
      const w = this.width(p, c), G = this.geom(c), f = c.focus;
      const a = Math.pow(1 - p, 0.7);
      g.save(); g.globalCompositeOperation = 'lighter';
      [1, -1].forEach(sgn => {
        const ox = G.nx * w * sgn, oy = G.ny * w * sgn;
        const x1 = f.x - G.ux * G.len + ox, y1 = f.y - G.uy * G.len + oy, x2 = f.x + G.ux * G.len + ox, y2 = f.y + G.uy * G.len + oy;
        [[34, 0.08], [12, 0.22], [2.4, 0.85]].forEach(([lw, al]) => {
          g.strokeStyle = `rgba(255,214,150,${al * a})`; g.lineWidth = lw;
          g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
        });
      });
      // dust caught in the opening beam
      const sp = softSprite('#ffe2b0');
      for (let k = 0; k < 60; k++) {
        const along = (hash(k) - 0.5) * c.envDiag, across = (hash(k + 7) - 0.5) * 2 * w;
        const x = f.x + G.ux * along + G.nx * across + Math.sin(t + k) * 8, y = f.y + G.uy * along + G.ny * across - t * 10;
        const z = 2 + 4 * hash(k + 2);
        g.globalAlpha = 0.6 * a * hash(k + 5);
        g.drawImage(sp, x - z, y - z, z * 2, z * 2);
      }
      g.restore();
    },
    screen(g, t, p, c, dpr, sk) {
      // warm flare sliding along the beam right after the glint
      const q = sk >= 0 ? 0 : win(t, c.C.glint, c.C.glint + 1.1);
      if (q <= 0 || q >= 1) return;
      const G = this.geom(c), f = c.focus;
      const along = lerp(-0.6, 0.6, E.inOutSine(q)) * c.envDiag;
      g.save(); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.globalCompositeOperation = 'soft-light';
      const x = f.x + G.ux * along, y = f.y + G.uy * along, r = 260 * c.scaleK;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,225,170,0.9)'); gr.addColorStop(1, 'rgba(255,225,170,0)');
      g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
      g.restore();
    }
  };

  /* breeze —— 一阵风从左吹来，水彩随风铺开，发丝般的光带掠过（供 DIY 浅色皮肤选用） */
  SIGNATURES.breeze = {
    ambient(g, t, p, c) {
      g.save();
      const sp = softSprite('#d8d0ff');
      for (let k = 0; k < 22; k++) {
        const x = ((hash(k) * c.W + t * 30 * (0.5 + hash(k + 2))) % (c.W + 120)) - 60, y = hash(k + 9) * c.H;
        const z = (40 + 80 * hash(k + 3)) * c.scaleK;
        g.globalAlpha = 0.16 * win(t, 0, 0.8);
        g.drawImage(sp, x - z / 2, y - z / 2, z, z);
      }
      g.restore();
    },
    front(p, c) { return lerp(-0.08, 1.35, p) * c.W; },
    mask(g, t, p, c) {
      const fr = this.front(p, c);
      g.beginPath(); g.moveTo(-20, -20);
      const steps = 30;
      for (let k = 0; k <= steps; k++) {
        const y = (k / steps) * (c.H + 40) - 20;
        const x = fr + Math.sin(k * 0.55 + t * 2.2) * 70 * c.scaleK + Math.sin(k * 1.9 - t * 1.3) * 28 * c.scaleK - Math.pow((y / c.H) - 0.45, 2) * c.W * 0.25;
        g.lineTo(x, y);
      }
      g.lineTo(-20, c.H + 20); g.closePath(); g.fill();
      // detached watercolour blooms riding ahead of the front
      for (let k = 0; k < 16; k++) {
        const y = hash(k + 31) * c.H, x = fr + (40 + 160 * hash(k + 4)) * c.scaleK;
        const R = (30 + 60 * hash(k + 6)) * c.scaleK * clamp(p * 3);
        blobPath(g, x, y, R, 700 + k, 0.3, t, 36); g.fill();
      }
    },
    accent(g, t, p, c) {
      const fade = 1 - win(t, c.C.handoff - 0.3, c.C.handoff + 0.4);
      if (fade <= 0) return;
      // hair-like wind ribbons streaking left → right
      const on = win(t, c.C.reveal - 0.3, c.C.reveal + 0.2);
      if (on <= 0) return;
      g.save();
      g.lineCap = 'round';
      for (let k = 0; k < 14; k++) {
        const t0 = c.C.reveal - 0.3 + hash(k) * 1.6, u = t - t0;
        if (u < 0 || u > 1.4) continue;
        const y0 = (0.15 + 0.7 * hash(k + 3)) * c.H, len = (220 + 280 * hash(k + 5)) * c.scaleK;
        const head = -len + u * (c.W + len * 2) * (0.7 + 0.4 * hash(k + 8));
        const a = Math.sin(Math.PI * clamp(u / 1.4)) * fade;
        g.strokeStyle = k % 3 ? `rgba(255,255,255,${0.75 * a})` : `rgba(160,170,255,${0.5 * a})`;
        g.lineWidth = (1.2 + 2 * hash(k + 9)) * c.scaleK;
        g.beginPath();
        for (let j = 0; j <= 12; j++) {
          const x = head - len + (j / 12) * len, y = y0 + Math.sin(x * 0.006 + k + t * 1.5) * 26 * c.scaleK;
          if (j === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.stroke();
      }
      // a few lavender petals in the gust
      for (let k = 0; k < 18; k++) {
        const t0 = c.C.reveal - 0.2 + hash(k + 50) * 1.4, u = t - t0;
        if (u < 0) continue;
        const x = -40 + u * c.W * (0.45 + 0.4 * hash(k + 51)), y = hash(k + 52) * c.H + Math.sin(u * 2 + k) * 30;
        if (x > c.W + 40) continue;
        const z = (14 + 10 * hash(k + 53)) * c.scaleK;
        g.globalAlpha = 0.85 * fade;
        g.drawImage(petalSprite(k % 2 ? '#c3b8ff' : '#e9c6ff', (k + Math.floor(u * 8)) % 12), x - z / 2, y - z / 2, z, z);
      }
      g.restore();
    }
  };

  window.IntroEngine = {
    version: 2,
    styles: Object.keys(SIGS),
    cues: BASE_CUES,
    /** cue table for a given timeScale — feed this to your NLE to cut music on the hits */
    timeline(timeScale = 1) {
      const o = {}; Object.keys(BASE_CUES).forEach(k => { o[k] = +(BASE_CUES[k] * timeScale).toFixed(3); }); return o;
    },
    preload(srcs) { (srcs || []).filter(Boolean).forEach(s => loadImage(s).catch(() => {})); },
    evictUrls(urls) {
      if (!Array.isArray(urls) || !urls.length) return;
      for (const u of urls) {
        if (!u) continue;
        imgCache.delete(u);
        const prefix = `${String(u).slice(0, 64)}|${String(u).length}|`;
        for (const k of analysisCache.keys()) if (k.startsWith(prefix)) analysisCache.delete(k);
      }
    },
    play,
    skip() { current && current.skip(); },
    get playing() { return !!current; }
  };
})();

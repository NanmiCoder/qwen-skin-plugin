/* ==========================================================================
   Qwen Skin Studio · Shadow DOM Visual Backdrop, FX, Mascot & Intro Portal
   --------------------------------------------------------------------------
   Exposes `globalThis.__QWEN_SKIN_BACKDROP__`:
   - `#qw-skin-backdrop-host` (z-index: 0, pointer-events: none)
       Wallpaper + 2.5D parallax + atmosphere + reading scrim + ambient canvas
   - `#qw-skin-fx-host`       (z-index: 2147483610, pointer-events: none)
       Foreground cursor trail + click light-ripples & particle bursts
   - `#qw-skin-mascot-host`   (z-index: 2147483620, interactive corner pendant)
       Chibi / fullbody breathing mascot with sheen & dialogue speech bubble
   - `#qw-skin-intro-host`    (z-index: 2147483640, fullscreen 100vw × 100vh)
       Code-drawn portrait + particle convergence 3-act intro overlay

   Gracefully bridges to `window.QwenIntroEngine || window.IntroEngine` and
   `window.QwenAmbientEngine || window.AmbientEngine`, with sleek built-in
   Canvas 2D fallbacks so visual effects never fail.
   ========================================================================== */
(function (root) {
  'use strict';

  const TAU = Math.PI * 2;
  const BACKDROP_HOST_ID = 'qw-skin-backdrop-host';
  const FX_HOST_ID = 'qw-skin-fx-host';
  const MASCOT_HOST_ID = 'qw-skin-mascot-host';
  const INTRO_HOST_ID = 'qw-skin-intro-host';

  const STYLE_ALIAS_MAP = {
    'porcelain-starlight': 'porcelain',
    porcelain: 'porcelain',
    'cloud-milktea': 'milktea',
    milktea: 'milktea',
    'neon-cyber': 'neon',
    neon: 'neon',
    'sakura-twilight': 'sakura',
    sakura: 'sakura',
    'ink-jade': 'ink',
    ink: 'ink',
    'amber-atelier': 'amber',
    amber: 'amber',
    'velvet-veil': 'veil',
    veil: 'veil',
    breeze: 'breeze'
  };

  let mounted = false;
  let enabled = false;
  let introPlaying = false;
  let currentSkin = null;
  let currentTuning = null;
  let currentSettings = null;
  let currentResolveUrl = p => p || '';

  // Shadow DOM references
  let backdropHost = null;
  let fxHost = null;
  let mascotHost = null;
  let introHost = null;

  let sceneEl = null;
  let wpWrap = null;
  let wpImg = null;
  let wpVideo = null;
  let scrimEl = null;
  let underCanvas = null;
  let overCanvas = null;
  let mascotWrap = null;
  let mascotImg = null;
  let mascotBubble = null;
  let introStage = null;

  // Engine state
  let ambientDriver = null;
  let ambientInitialized = false;
  let currentWallpaperSrc = '';

  // Motion wallpaper state (assets.wallpaperVideo, poster = assets.wallpaper)
  let mediaResolver = () => '';
  let motionPath = '';
  let motionSrc = '';
  let motionErrorSrc = '';
  let motionFallback = '';
  let motionListenersBound = false;
  const watchdog = { timer: 0, total: 0, dropped: 0, bad: 0 };
  const WATCHDOG_INTERVAL_MS = 10000;
  const WATCHDOG_DROP_RATE = 0.15;
  let mascotLineIdx = 0;
  let mascotBubbleTimer = 0;
  let activeFallbackIntroAbort = null;

  // Mascot parallax state
  const mascotPtr = { nx: 0, ny: 0, sx: 0, sy: 0, raf: 0 };
  const safePortraitCache = new Map();

  const reduceMotion = () =>
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function clamp(v, a = 0, b = 1) {
    return v < a ? a : v > b ? b : v;
  }

  function hexToRgb(hex) {
    const clean = String(hex || '#e5b969').replace('#', '');
    const full =
      clean.length === 3
        ? clean
            .split('')
            .map(c => c + c)
            .join('')
        : clean.slice(0, 6);
    const n = parseInt(full, 16);
    if (Number.isNaN(n)) return [229, 185, 105];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgbaStr(hex, a) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${clamp(a).toFixed(3)})`;
  }

  function normalizeIntroStyle(rawStyle, skinId) {
    if (rawStyle && STYLE_ALIAS_MAP[rawStyle]) return STYLE_ALIAS_MAP[rawStyle];
    if (skinId && STYLE_ALIAS_MAP[skinId]) return STYLE_ALIAS_MAP[skinId];
    return rawStyle || 'porcelain';
  }

  function getExternalIntroEngine() {
    return (
      (typeof window !== 'undefined' && (window.QwenIntroEngine || window.IntroEngine)) || null
    );
  }

  function getExternalAmbientEngine() {
    return (
      (typeof window !== 'undefined' && (window.QwenAmbientEngine || window.AmbientEngine)) ||
      null
    );
  }

  /* ========================================================================
     Built-in High-FPS Fallback Ambient & Click-FX Engine
     ======================================================================== */
  function createFallbackAmbientEngine() {
    let rootEl = null;
    let under = null;
    let over = null;
    let ug = null;
    let og = null;
    let W = 0;
    let H = 0;
    let dpr = 1;
    let cfg = null;
    let paused = false;
    let raf = 0;
    let lastTs = 0;
    let resizeObs = null;

    const flags = { particles: true, trail: true, parallax: true, bursts: true };
    const ptr = { x: -9999, y: -9999, vx: 0, vy: 0, inside: false, nx: 0, ny: 0, sx: 0, sy: 0 };
    const parts = [];
    const trails = [];
    const sparks = [];
    const rings = [];

    function resize() {
      if (!rootEl || !under || !over) return;
      const r = rootEl.getBoundingClientRect();
      W = Math.max(1, r.width || window.innerWidth || 1280);
      H = Math.max(1, r.height || window.innerHeight || 800);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      for (const c of [under, over]) {
        c.width = Math.round(W * dpr);
        c.height = Math.round(H * dpr);
        c.style.width = `${W}px`;
        c.style.height = `${H}px`;
      }
      if (ug) ug.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (og) og.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function pick(arr) {
      return arr[(Math.random() * arr.length) | 0] || '#e5b969';
    }

    function spawnParticle(initial) {
      const cols = (cfg && cfg.colors && cfg.colors.length ? cfg.colors : ['#e5b969', '#8eb4ff', '#ffffff']);
      return {
        x: Math.random() * W,
        y: initial ? Math.random() * H : H + 12,
        vx: (Math.random() - 0.5) * 10,
        vy: -(4 + Math.random() * 12),
        bx: (Math.random() - 0.5) * 8,
        by: -(4 + Math.random() * 11),
        r: Math.random() < 0.82 ? 1.1 + Math.random() * 1.6 : 2.5 + Math.random() * 1.4,
        a: 0.25 + Math.random() * 0.65,
        ph: Math.random() * TAU,
        depth: 0.35 + Math.random() * 0.65,
        col: pick(cols)
      };
    }

    function wake() {
      if (!raf && rootEl && !paused && !document.hidden) {
        lastTs = performance.now();
        raf = requestAnimationFrame(tick);
      }
    }

    function onMove(e) {
      if (!rootEl) return;
      const r = rootEl.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      ptr.inside = x >= 0 && y >= 0 && x <= r.width && y <= r.height;
      if (!ptr.inside) {
        ptr.nx = 0;
        ptr.ny = 0;
        wake();
        return;
      }
      ptr.vx = ptr.x < -999 ? 0 : x - ptr.x;
      ptr.vy = ptr.y < -999 ? 0 : y - ptr.y;
      ptr.x = x;
      ptr.y = y;
      ptr.nx = (x / Math.max(1, r.width)) * 2 - 1;
      ptr.ny = (y / Math.max(1, r.height)) * 2 - 1;

      if (flags.trail && cfg && !paused && !reduceMotion()) {
        const dist = Math.hypot(ptr.vx, ptr.vy);
        const count = Math.min(3, Math.floor(dist / 10) + (Math.random() < 0.35 ? 1 : 0));
        const cols = cfg.colors || ['#e5b969', '#8eb4ff', '#ffffff'];
        for (let i = 0; i < count; i++) {
          const life = 0.4 + Math.random() * 0.35;
          trails.push({
            x: x + (Math.random() - 0.5) * 5,
            y: y + (Math.random() - 0.5) * 5,
            vx: -ptr.vx * 0.35 + (Math.random() - 0.5) * 18,
            vy: -ptr.vy * 0.35 + (Math.random() - 0.5) * 18,
            life,
            max: life,
            r: 1.6 + Math.random() * 2.2,
            col: pick(cols)
          });
        }
        if (trails.length > 180) trails.splice(0, trails.length - 180);
      }
      wake();
    }

    function tick(now) {
      raf = 0;
      if (!rootEl || paused || document.hidden) return;
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      let busy = false;

      // 2.5D parallax CSS vars
      if (flags.parallax && !reduceMotion()) {
        ptr.sx += (ptr.nx - ptr.sx) * Math.min(1, dt * 4.5);
        ptr.sy += (ptr.ny - ptr.sy) * Math.min(1, dt * 4.5);
        rootEl.style.setProperty('--px', ptr.sx.toFixed(4));
        rootEl.style.setProperty('--py', ptr.sy.toFixed(4));
        if (Math.abs(ptr.nx - ptr.sx) > 0.002 || Math.abs(ptr.ny - ptr.sy) > 0.002) {
          busy = true;
        }
      } else {
        rootEl.style.setProperty('--px', '0');
        rootEl.style.setProperty('--py', '0');
      }

      // Under layer: ambient particles
      if (ug) {
        ug.clearRect(0, 0, W, H);
        if (cfg && flags.particles && !reduceMotion() && parts.length) {
          busy = true;
          const time = now / 1000;
          ug.save();
          ug.globalCompositeOperation = cfg.ground === 'light' ? 'source-over' : 'lighter';
          for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            if (ptr.inside) {
              const dx = p.x - ptr.x;
              const dy = p.y - ptr.y;
              const d = Math.hypot(dx, dy);
              if (d < 120 && d > 0.5) {
                const f = Math.pow(1 - d / 120, 2);
                p.vx += (dx / d) * f * 420 * dt;
                p.vy += (dy / d) * f * 420 * dt;
              }
            }
            p.vx += (p.bx - p.vx) * Math.min(1, dt * 1.8);
            p.vy += (p.by - p.vy) * Math.min(1, dt * 1.8);
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            if (p.y < -16) Object.assign(p, spawnParticle(false));
            if (p.x < -20) p.x = W + 16;
            else if (p.x > W + 20) p.x = -16;

            const twinkle = 0.45 + 0.55 * Math.sin(time * (1.4 + p.depth) + p.ph);
            const px = p.x + ptr.sx * -12 * p.depth;
            const py = p.y + ptr.sy * -8 * p.depth;
            ug.globalAlpha = clamp(p.a * twinkle);
            ug.fillStyle = p.col;
            ug.beginPath();
            ug.arc(px, py, p.r, 0, TAU);
            ug.fill();
          }
          ug.restore();
        }
      }

      // Over layer: trails, click sparks, expanding light-rings
      if (og) {
        og.clearRect(0, 0, W, H);
        if (cfg && (trails.length || sparks.length || rings.length)) {
          busy = true;
          og.save();
          og.globalCompositeOperation = cfg.ground === 'light' ? 'source-over' : 'lighter';
          const stepDots = (arr, drag) => {
            for (let i = arr.length - 1; i >= 0; i--) {
              const p = arr[i];
              p.life -= dt;
              if (p.life <= 0) {
                arr.splice(i, 1);
                continue;
              }
              p.vx *= Math.pow(drag, dt * 60);
              p.vy = p.vy * Math.pow(drag, dt * 60) + 22 * dt;
              p.x += p.vx * dt;
              p.y += p.vy * dt;
              const k = p.life / p.max;
              og.globalAlpha = clamp(k * 0.9);
              og.fillStyle = p.col;
              og.beginPath();
              og.arc(p.x, p.y, Math.max(0.6, p.r * (0.4 + 0.6 * k)), 0, TAU);
              og.fill();
            }
          };
          stepDots(trails, 0.91);
          stepDots(sparks, 0.93);

          for (let i = rings.length - 1; i >= 0; i--) {
            const ring = rings[i];
            ring.t += dt;
            const k = clamp(ring.t / ring.life);
            if (k >= 1) {
              rings.splice(i, 1);
              continue;
            }
            const ease = 1 - Math.pow(1 - k, 3);
            og.globalAlpha = (1 - k) * 0.72;
            og.strokeStyle = ring.col;
            og.lineWidth = 2 * (1 - k) + 0.5;
            og.beginPath();
            og.arc(ring.x, ring.y, 4 + ease * ring.max, 0, TAU);
            og.stroke();
          }
          og.restore();
        }
      }

      if (busy) raf = requestAnimationFrame(tick);
    }

    return {
      init({ root: rEl, under: uEl, over: oEl }) {
        rootEl = rEl;
        under = uEl;
        over = oEl;
        ug = under.getContext('2d');
        og = over.getContext('2d');
        resize();
        if (typeof ResizeObserver !== 'undefined') {
          resizeObs = new ResizeObserver(() => {
            resize();
            wake();
          });
          resizeObs.observe(rootEl);
        }
        window.addEventListener('pointermove', onMove, { passive: true });
        document.addEventListener('visibilitychange', wake);
      },
      configure(next) {
        cfg = next && next.type ? next : null;
        parts.length = 0;
        if (cfg && rootEl) {
          resize();
          const n = Math.max(12, Math.min(72, cfg.count || 36));
          for (let i = 0; i < n; i++) parts.push(spawnParticle(true));
        }
        wake();
      },
      burst(clientX, clientY, opts = {}) {
        if (!rootEl || !cfg || !flags.bursts || reduceMotion()) return;
        const r = rootEl.getBoundingClientRect();
        const x = clientX - r.left;
        const y = clientY - r.top;
        const power = opts.power || 1;
        const cols = cfg.colors && cfg.colors.length ? cfg.colors : ['#e5b969', '#8eb4ff', '#ffffff'];
        rings.push({ x, y, max: (opts.radius || 84) * power, life: 0.62, t: 0, col: cols[0] });
        const count = Math.round((opts.count || 16) * power);
        for (let i = 0; i < count; i++) {
          const a = (i / count) * TAU + (Math.random() - 0.5) * 0.25;
          const speed = (65 + Math.random() * 170) * Math.sqrt(power);
          const life = 0.5 + Math.random() * 0.45;
          sparks.push({
            x,
            y,
            vx: Math.cos(a) * speed,
            vy: Math.sin(a) * speed,
            life,
            max: life,
            r: 1.5 + Math.random() * 2.4,
            col: pick(cols)
          });
        }
        wake();
      },
      setFlags(nextFlags) {
        Object.assign(flags, nextFlags || {});
        if (!flags.particles && ug) ug.clearRect(0, 0, W, H);
        if (!flags.bursts) {
          sparks.length = 0;
          rings.length = 0;
        }
        if (!flags.trail) {
          trails.length = 0;
        }
        if (!flags.parallax && rootEl) {
          rootEl.style.setProperty('--px', '0');
          rootEl.style.setProperty('--py', '0');
        }
        wake();
      },
      pause(v) {
        paused = !!v;
        if (paused && raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        } else if (!paused) {
          wake();
        }
      }
    };
  }

  /* ========================================================================
     Safe Portrait Loader (prevents tainted canvas `getImageData` errors)
     ======================================================================== */
  function loadImageWithCors(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  async function resolveSafePortraitUrl(rawUrl) {
    if (!rawUrl) return '';
    if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return rawUrl;
    if (safePortraitCache.has(rawUrl)) return safePortraitCache.get(rawUrl);

    // Convert chrome-extension:// or cross-origin asset into a data: URI so
    // `IntroEngine`'s offscreen canvas `getImageData()` never throws SecurityError.
    try {
      const resp = await fetch(rawUrl);
      if (resp.ok) {
        const blob = await resp.blob();
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        if (dataUrl) {
          // Verify CSP permits data: images before locking it in
          try {
            await loadImageWithCors(dataUrl);
            safePortraitCache.set(rawUrl, dataUrl);
            return dataUrl;
          } catch (_) {
            // Fall back to direct URL if page CSP blocks data: URI
          }
        }
      }
    } catch (_) {
      // Ignore fetch fallback errors (e.g. file:// local preview)
    }

    safePortraitCache.set(rawUrl, rawUrl);
    return rawUrl;
  }

  /* ========================================================================
     Built-in Sleek Fallback Fullscreen Intro (when IntroEngine is absent)
     ======================================================================== */
  function playFallbackIntro(stageEl, cfg, onDone) {
    if (activeFallbackIntroAbort) {
      activeFallbackIntroAbort();
      activeFallbackIntroAbort = null;
    }

    stageEl.innerHTML = `
      <div class="intro-root is-on" data-style="${cfg.style || 'porcelain'}" data-ground="${cfg.ground || 'dark'}" data-act="1">
        <canvas class="intro-canvas"></canvas>
        <div class="intro-bars" aria-hidden="true"></div>
        <div class="intro-type">
          <div class="intro-kicker"></div>
          <h2 class="intro-title"></h2>
          <p class="intro-line"></p>
        </div>
        <button type="button" class="intro-skip">跳过开场 <kbd>Esc</kbd></button>
      </div>
    `;

    const rootEl = stageEl.querySelector('.intro-root');
    const canvas = stageEl.querySelector('.intro-canvas');
    rootEl.querySelector('.intro-kicker').textContent = cfg.kicker || '';
    const titleEl = rootEl.querySelector('.intro-title');
    [...(cfg.title || '')].forEach((ch, idx) => {
      const span = document.createElement('span');
      span.textContent = ch === ' ' ? '\u00a0' : ch;
      span.style.setProperty('--i', String(idx));
      titleEl.appendChild(span);
    });
    rootEl.querySelector('.intro-line').textContent = cfg.line || '';

    const W = window.innerWidth || 1280;
    const H = window.innerHeight || 800;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    const g = canvas.getContext('2d');

    let finished = false;
    let raf = 0;
    const start = performance.now();
    const duration = reduceMotion() ? 1.1 : 3.2;
    const accent = cfg.accent || '#e5b969';
    const isLight = cfg.ground === 'light';

    let portraitImg = null;
    if (cfg.character) {
      loadImageWithCors(cfg.character)
        .then(im => {
          portraitImg = im;
        })
        .catch(() => {});
    }

    const particles = Array.from({ length: 140 }, (_, i) => {
      const a = (i / 140) * TAU + Math.random() * 0.2;
      const dist = Math.max(W, H) * (0.28 + Math.random() * 0.36);
      return {
        sx: W * 0.66 + Math.cos(a) * dist,
        sy: H * 0.5 + Math.sin(a) * dist * 0.72,
        tx: W * 0.66 + (Math.random() - 0.5) * H * 0.36,
        ty: H * 0.5 + (Math.random() - 0.5) * H * 0.62,
        r: 1.2 + Math.random() * 2.4,
        delay: Math.random() * 0.35
      };
    });

    function cleanup() {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(raf);
      rootEl.removeEventListener('click', cleanup);
      window.removeEventListener('keydown', onKey, true);
      activeFallbackIntroAbort = null;
      stageEl.innerHTML = '';
      if (onDone) onDone();
    }

    function onKey(e) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        cleanup();
      }
    }

    rootEl.addEventListener('click', cleanup);
    window.addEventListener('keydown', onKey, true);
    activeFallbackIntroAbort = cleanup;

    function frame(now) {
      if (finished) return;
      const t = (now - start) / 1000;
      if (t >= duration) {
        cleanup();
        return;
      }

      const act = t > duration - 0.55 ? 'exit' : t > 1.45 ? '3' : t > 0.65 ? '2' : '1';
      rootEl.dataset.act = act;
      const exitFade = t > duration - 0.55 ? clamp((duration - t) / 0.55) : 1;

      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      g.globalAlpha = exitFade;

      // Backdrop radial gradient
      const bg = g.createRadialGradient(W * 0.64, H * 0.42, 0, W * 0.64, H * 0.42, Math.max(W, H) * 0.85);
      if (isLight) {
        bg.addColorStop(0, '#fcfbff');
        bg.addColorStop(1, '#ece7f7');
      } else {
        bg.addColorStop(0, '#1c2758');
        bg.addColorStop(0.5, '#0c1230');
        bg.addColorStop(1, '#04060f');
      }
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);

      // Rotating starlight rings
      const cx = W * 0.66;
      const cy = H * 0.48;
      g.save();
      g.strokeStyle = rgbaStr(accent, 0.52 * exitFade);
      g.lineWidth = 1.2;
      for (let k = 0; k < 3; k++) {
        const rad = H * (0.18 + k * 0.11);
        const rot = t * (k % 2 ? -0.35 : 0.25);
        g.setLineDash(k === 1 ? [10, 8] : []);
        g.beginPath();
        g.ellipse(cx, cy, rad, rad * 0.92, 0, rot, rot + TAU * clamp((t - k * 0.12) / 0.85));
        g.stroke();
      }
      g.setLineDash([]);
      g.restore();

      // Converging particles
      const convAlpha = clamp(1 - Math.max(0, t - 1.7) / 0.6) * exitFade;
      if (convAlpha > 0.01) {
        g.save();
        g.globalCompositeOperation = isLight ? 'source-over' : 'lighter';
        for (const p of particles) {
          const u = clamp((t - p.delay) / 1.35);
          const e = 1 - Math.pow(1 - u, 3);
          const x = p.sx + (p.tx - p.sx) * e;
          const y = p.sy + (p.ty - p.sy) * e;
          g.globalAlpha = convAlpha * (0.3 + 0.7 * e);
          g.fillStyle = accent;
          g.beginPath();
          g.arc(x, y, p.r, 0, TAU);
          g.fill();
        }
        g.restore();
      }

      // Portrait reveal
      if (portraitImg && t > 1.05) {
        const pAlpha = clamp((t - 1.05) / 0.55) * exitFade;
        const aspect = portraitImg.naturalWidth / Math.max(1, portraitImg.naturalHeight);
        const ph = H * 0.78;
        const pw = ph * aspect;
        g.save();
        g.globalAlpha = pAlpha;
        g.drawImage(portraitImg, cx - pw / 2, H * 0.11, pw, ph);
        g.restore();
      }

      raf = requestAnimationFrame(frame);
    }

    raf = requestAnimationFrame(frame);
  }

  /* ========================================================================
     Shadow DOM Stylesheets
     ======================================================================== */
  const BACKDROP_CSS = `
    :host {
      all: initial;
      display: block;
      width: 100%;
      height: 100%;
    }
    * { box-sizing: border-box; }
    .qw-scene {
      --px: 0;
      --py: 0;
      --qw-wp-opacity: 0.86;
      --qw-wp-blur: 0px;
      --qw-wp-pos-x: 82%;
      --qw-scrim-opacity: 0.72;
      --qw-scrim-gradient: none;
      --qw-base-ground: #0e1224;
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      overflow: hidden;
      pointer-events: none;
      background: var(--qw-base-ground);
    }
    .qw-layer {
      position: absolute;
      inset: -4%;
      will-change: transform;
      pointer-events: none;
    }
    .qw-layer-bg {
      transform: translate3d(calc(var(--px) * -14px), calc(var(--py) * -9px), 0);
    }
    /* opacity / blur / breathing live on the wrapper so the poster <img> and the motion <video>
       stack inside it at full opacity and composite exactly like a single wallpaper layer */
    .qw-wp {
      position: absolute;
      inset: 0;
      opacity: var(--qw-wp-opacity);
      filter: blur(var(--qw-wp-blur));
      transform-origin: var(--qw-wp-pos-x) 42%;
      animation: qw-breathe 10s ease-in-out infinite;
    }
    .qw-wallpaper {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: var(--qw-wp-pos-x) 38%;
      display: block;
      transition: opacity 0.55s ease;
    }
    .qw-wallpaper.is-swapping {
      opacity: 0 !important;
    }
    .qw-wallpaper.is-empty {
      display: none;
    }
    .qw-wp-video {
      opacity: 0;
      transition: opacity 0.4s ease;
    }
    .qw-wp-video.is-live {
      opacity: 1;
    }
    @keyframes qw-breathe {
      0%, 100% { transform: scale(1); }
      50% { transform: scale(1.018) translateY(-0.35%); }
    }
    .qw-layer-atmos {
      transform: translate3d(calc(var(--px) * -24px), calc(var(--py) * -14px), 0);
    }
    .atmos {
      position: absolute;
      display: block;
      pointer-events: none;
    }
    .qw-scene[data-skin="porcelain-starlight"] .atmos-1,
    .qw-scene[data-skin="porcelain-starlight"] .atmos-2 {
      left: 58%;
      top: 6%;
      width: 40%;
      height: 62%;
      border-radius: 50%;
      border: 1px dashed rgba(240, 202, 127, 0.28);
      transform: perspective(900px) rotateX(72deg) rotateZ(0deg);
      animation: atm-orbit 40s linear infinite;
    }
    .qw-scene[data-skin="porcelain-starlight"] .atmos-2 {
      left: 62%;
      top: 12%;
      width: 32%;
      height: 52%;
      border: 1px solid rgba(140, 170, 255, 0.2);
      animation-duration: 56s;
      animation-direction: reverse;
    }
    .qw-scene[data-skin="porcelain-starlight"] .atmos-3 {
      left: 55%;
      top: 0;
      width: 45%;
      height: 85%;
      background: radial-gradient(closest-side, rgba(120, 150, 255, 0.22), rgba(229, 185, 105, 0.08) 55%, transparent);
      mix-blend-mode: screen;
      animation: atm-pulse 6s ease-in-out infinite;
    }
    @keyframes atm-orbit {
      to { transform: perspective(900px) rotateX(72deg) rotateZ(360deg); }
    }
    @keyframes atm-pulse {
      50% { opacity: 0.55; transform: scale(1.04); }
    }
    .qw-sheen {
      position: absolute;
      top: 0;
      bottom: 0;
      left: 52%;
      right: 0;
      background: linear-gradient(105deg, transparent 38%, rgba(255, 255, 255, 0.45) 48%, rgba(255, 255, 255, 0) 58%) no-repeat;
      background-size: 260% 100%;
      background-position: 140% 0;
      mix-blend-mode: soft-light;
      opacity: 0;
      -webkit-mask-image: radial-gradient(48% 60% at 62% 42%, #000 30%, transparent 75%);
      mask-image: radial-gradient(48% 60% at 62% 42%, #000 30%, transparent 75%);
      animation: qw-sheen 12s ease-in-out infinite 2s;
    }
    @keyframes qw-sheen {
      0%, 70% { background-position: 140% 0; opacity: 0; }
      72% { opacity: 0.85; }
      88% { background-position: -40% 0; opacity: 0.85; }
      92%, 100% { opacity: 0; background-position: -40% 0; }
    }
    .qw-scrim {
      position: absolute;
      inset: 0;
      background: var(--qw-scrim-gradient);
      opacity: var(--qw-scrim-opacity);
      transition: opacity 0.35s ease;
      pointer-events: none;
    }
    .qw-canvas-under {
      position: absolute;
      inset: 0;
      display: block;
      pointer-events: none;
    }
    .qw-scene.no-parallax .qw-layer {
      transform: none !important;
    }
    .qw-scene.no-parallax .qw-wp,
    .qw-scene.no-parallax .atmos,
    .qw-scene.no-parallax .qw-sheen {
      animation: none !important;
    }
    @media (prefers-reduced-motion: reduce) {
      .qw-layer { transform: none !important; }
      .qw-wp, .atmos, .qw-sheen { animation: none !important; }
    }
  `;

  const FX_CSS = `
    :host {
      all: initial;
      display: block;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .qw-canvas-over {
      position: fixed;
      inset: 0;
      display: block;
      pointer-events: none;
    }
  `;

  const MASCOT_CSS = `
    :host {
      all: initial;
      display: block;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "SF Pro Text", "Helvetica Neue", "Microsoft YaHei", sans-serif;
    }
    * { box-sizing: border-box; }
    .qw-mascot {
      --px: 0;
      --py: 0;
      --qw-mascot-width: 128px;
      --qw-mascot-opacity: 0.9;
      --qw-bubble-bg: rgba(20, 28, 58, 0.92);
      --qw-bubble-fg: #f4f6ff;
      --qw-bubble-border: rgba(229, 185, 105, 0.34);
      position: relative;
      width: var(--qw-mascot-width);
      opacity: var(--qw-mascot-opacity);
      pointer-events: auto;
      cursor: pointer;
      user-select: none;
      transform: translate3d(calc(var(--px) * 10px), calc(var(--py) * 6px), 0);
      transition: opacity 0.25s ease;
    }
    .qw-mascot.hidden {
      display: none !important;
    }
    .qw-mascot.no-parallax {
      transform: none !important;
    }
    .qw-mascot-body {
      position: relative;
      animation: qw-float 5.5s ease-in-out infinite;
      transform-origin: 50% 100%;
    }
    .qw-mascot.no-parallax .qw-mascot-body {
      animation: none;
    }
    .qw-mascot-body img {
      width: 100%;
      display: block;
      filter: drop-shadow(0 10px 18px rgba(0, 0, 0, 0.28));
      transition: transform 0.35s cubic-bezier(.34, 1.56, .64, 1);
    }
    .qw-mascot:hover .qw-mascot-body img {
      transform: translateY(-4px) rotate(-2deg);
    }
    .qw-mascot-sheen {
      position: absolute;
      inset: 0;
      pointer-events: none;
      background: linear-gradient(110deg, transparent 35%, rgba(255, 255, 255, 0.65) 48%, transparent 60%) no-repeat;
      background-size: 300% 100%;
      background-position: 150% 0;
      -webkit-mask: var(--mask) center / 100% 100% no-repeat;
      mask: var(--mask) center / 100% 100% no-repeat;
      mix-blend-mode: soft-light;
      animation: qw-mascot-sheen 7s ease-in-out infinite 1.2s;
    }
    @keyframes qw-mascot-sheen {
      0%, 60% { background-position: 150% 0; }
      85%, 100% { background-position: -50% 0; }
    }
    @keyframes qw-float {
      0%, 100% { transform: translateY(0) scale(1, 1); }
      50% { transform: translateY(-5px) scale(1.006, 1.012); }
    }
    .qw-mascot-shadow {
      display: block;
      margin: -6px auto 0;
      width: 60%;
      height: 10px;
      border-radius: 50%;
      background: radial-gradient(closest-side, rgba(0, 0, 0, 0.3), transparent);
    }
    .qw-mascot-bubble {
      position: absolute;
      right: 72%;
      bottom: 84%;
      width: max-content;
      max-width: 240px;
      padding: 9px 13px;
      border-radius: 14px 14px 4px 14px;
      font-size: 12.5px;
      line-height: 1.5;
      color: var(--qw-bubble-fg);
      background: var(--qw-bubble-bg);
      border: 1px solid var(--qw-bubble-border);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      box-shadow: 0 12px 30px -10px rgba(0, 0, 0, 0.42);
      opacity: 0;
      transform: translateY(6px) scale(0.96);
      transform-origin: 100% 100%;
      transition: opacity 0.25s ease, transform 0.35s cubic-bezier(.34, 1.56, .64, 1);
      pointer-events: none;
    }
    .qw-mascot-bubble.show {
      opacity: 1;
      transform: none;
    }
  `;

  const INTRO_CSS = `
    :host {
      all: initial;
      display: block;
      width: 100%;
      height: 100%;
      --font-ui: -apple-system, BlinkMacSystemFont, "PingFang SC", "SF Pro Text", "Helvetica Neue", "Microsoft YaHei", sans-serif;
      --font-mono: "SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace;
      --font-serif: "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", serif;
      --font-kai: "STKaiti", "Kaiti SC", "KaiTi", "Songti SC", serif;
      --ease-out: cubic-bezier(.16, 1, .3, 1);
      --ease-spring: cubic-bezier(.34, 1.56, .64, 1);
      font-family: var(--font-ui);
    }
    * { box-sizing: border-box; }
    button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
    .qw-intro-stage {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      overflow: hidden;
      container-type: size;
    }
    .intro-root {
      position: absolute; inset: 0; z-index: 20; display: none; overflow: hidden;
      cursor: pointer; user-select: none;
    }
    .intro-root.is-on { display: block; }
    .intro-root.is-booting { background: radial-gradient(90% 90% at 62% 40%, #1c2758, #0b1030 50%, #04060f); }
    .intro-root.is-booting[data-ground="light"] { background: #f5f2ea; }
    .intro-root.is-fading { opacity: 0; transition: opacity .5s ease; }
    .intro-canvas { position: absolute; inset: 0; display: block; }
    .intro-bars::before, .intro-bars::after {
      content: ""; position: absolute; left: 0; right: 0; height: 0; background: #000; z-index: 2;
      transition: height .7s var(--ease-out);
    }
    .intro-bars::before { top: 0; }
    .intro-bars::after { bottom: 0; }
    .intro-root.has-letterbox:is([data-act="1"], [data-act="2"], [data-act="3"]) .intro-bars::before,
    .intro-root.has-letterbox:is([data-act="1"], [data-act="2"], [data-act="3"]) .intro-bars::after { height: 6.5%; }
    .intro-root[data-act="exit"] .intro-bars::before,
    .intro-root[data-act="exit"] .intro-bars::after { height: 0; transition-duration: .4s; }

    .intro-type {
      position: absolute; z-index: 3; left: 7.5%; top: 50%; max-width: 44%;
      transform: translateY(-50%); pointer-events: none;
      transition: opacity .4s ease, transform .5s var(--ease-out), filter .4s;
    }
    .intro-root[data-act="exit"] .intro-type {
      opacity: 0; transform: translateY(-50%) translateX(-18px); filter: blur(6px);
    }
    .intro-kicker {
      display: flex; align-items: center; gap: 12px; white-space: nowrap;
      font: 600 11px/1 var(--font-mono); letter-spacing: .32em; text-transform: uppercase;
      color: rgba(255, 255, 255, .64); opacity: 0; transform: translateX(-10px);
      transition: opacity .6s ease, transform .8s var(--ease-out);
    }
    .intro-kicker::before { content: ""; width: 36px; height: 1px; background: currentColor; opacity: .7; }
    .intro-title {
      margin: 18px 0 16px; font-family: var(--font-serif); font-weight: 800;
      font-size: clamp(36px, 5.2vw, 84px); line-height: 1.1; letter-spacing: .06em; color: #fff;
    }
    .intro-title span { display: inline-block; opacity: 0; }
    .intro-line {
      margin: 0; font-size: clamp(13px, 1.25vw, 17px); line-height: 1.8; letter-spacing: .06em;
      color: rgba(255, 255, 255, .8); opacity: 0; transform: translateY(8px);
      transition: opacity .7s ease .55s, transform .9s var(--ease-out) .55s;
    }
    .intro-root:is([data-act="3"], [data-act="exit"]) .intro-kicker { opacity: 1; transform: none; }
    .intro-root:is([data-act="3"], [data-act="exit"]) .intro-line { opacity: 1; transform: none; }
    .intro-root:is([data-act="3"], [data-act="exit"]) .intro-title span {
      animation: intro-char .9s var(--ease-out) both;
      animation-delay: calc(var(--i) * 60ms + 80ms);
    }
    @keyframes intro-char {
      from { opacity: 0; transform: translateY(.45em) scale(.96); filter: blur(10px); }
      to { opacity: 1; transform: none; filter: none; }
    }

    .intro-hud {
      position: absolute; z-index: 3; left: 22px; bottom: calc(6.5% + 14px); display: flex; gap: 16px;
      font: 500 10px var(--font-mono); letter-spacing: .2em; color: rgba(255, 255, 255, .5); pointer-events: none;
      opacity: 0; transition: opacity .5s;
    }
    .intro-root:not(.has-letterbox) .intro-hud { bottom: 20px; }
    .intro-root:is([data-act="1"], [data-act="2"], [data-act="3"]) .intro-hud { opacity: 1; }
    .intro-hud-tc { color: rgba(255, 255, 255, .32); }
    .intro-skip {
      position: absolute; z-index: 4; right: 20px; bottom: calc(6.5% + 10px);
      display: inline-flex; align-items: center; gap: 8px; height: 30px; padding: 0 12px; border-radius: 999px;
      font-size: 12px; color: rgba(255, 255, 255, .82); background: rgba(255, 255, 255, .09);
      border: 1px solid rgba(255, 255, 255, .16); backdrop-filter: blur(10px);
      opacity: 0; transition: opacity .4s .3s, background .2s;
    }
    .intro-root:not(.has-letterbox) .intro-skip { bottom: 18px; }
    .intro-skip kbd { font: 10px var(--font-mono); padding: 1px 5px; border-radius: 4px; background: rgba(255, 255, 255, .14); }
    .intro-skip:hover { background: rgba(255, 255, 255, .18); }
    .intro-root:is([data-act="1"], [data-act="2"], [data-act="3"]) .intro-skip { opacity: 1; }

    /* Per-style typography */
    .intro-root[data-style="porcelain"] .intro-kicker { color: #e9cf98; }
    .intro-root[data-style="porcelain"] .intro-title span {
      background: linear-gradient(180deg, #fffaf0 20%, #e5b969 95%);
      -webkit-background-clip: text; background-clip: text; color: transparent;
      filter: drop-shadow(0 2px 18px rgba(229, 185, 105, .35));
    }
    .intro-root[data-style="milktea"] .intro-kicker { color: #8b7be0; }
    .intro-root[data-style="milktea"] .intro-title { color: #3b2f82; font-family: var(--font-ui); font-weight: 800; }
    .intro-root[data-style="milktea"] .intro-line { color: #5d5490; }
    .intro-root[data-style="milktea"]:is([data-act="3"], [data-act="exit"]) .intro-title span {
      animation: intro-pop .8s var(--ease-spring) both;
      animation-delay: calc(var(--i) * 55ms + 60ms);
    }
    @keyframes intro-pop {
      0% { opacity: 0; transform: translateY(.5em) scale(.6); }
      60% { opacity: 1; transform: translateY(-.08em) scale(1.08); }
      100% { opacity: 1; transform: none; }
    }
    .intro-root[data-style="milktea"] .intro-hud,
    .intro-root[data-style="milktea"] .intro-hud-tc { color: rgba(80, 64, 160, .45); }
    .intro-root[data-style="neon"] .intro-kicker { color: #2ef2e2; }
    .intro-root[data-style="neon"] .intro-title {
      font-family: var(--font-ui); font-weight: 800; letter-spacing: .08em;
      text-shadow: 0 0 22px rgba(46, 242, 226, .55);
    }
    .intro-root[data-style="neon"]:is([data-act="3"], [data-act="exit"]) .intro-title span {
      animation: intro-glitch .7s steps(1) both, intro-char .5s var(--ease-out) both;
      animation-delay: calc(var(--i) * 45ms + 40ms);
    }
    @keyframes intro-glitch {
      0% { opacity: 0; }
      20% { opacity: 1; text-shadow: 3px 0 #ff3cc8, -3px 0 #2ef2e2; transform: translateX(4px); }
      40% { text-shadow: -2px 0 #ff3cc8, 2px 0 #2ef2e2; transform: translateX(-3px) skewX(-8deg); }
      60% { text-shadow: 1px 0 #ff3cc8; transform: none; }
      100% { opacity: 1; text-shadow: 0 0 22px rgba(46, 242, 226, .55); }
    }
    .intro-root[data-style="neon"] .intro-line {
      color: rgba(190, 240, 255, .82); font-family: var(--font-mono); font-size: clamp(12px, 1.1vw, 15px);
    }
    .intro-root[data-style="sakura"] .intro-kicker { color: #ffc0d0; }
    .intro-root[data-style="sakura"] .intro-title { text-shadow: 0 0 28px rgba(255, 150, 180, .55); }
    .intro-root[data-style="ink"] .intro-kicker { color: #8b8f98; }
    .intro-root[data-style="ink"] .intro-title {
      color: #1b1f2a; font-family: var(--font-kai); font-weight: 700; letter-spacing: .12em;
    }
    .intro-root[data-style="ink"]:is([data-act="3"], [data-act="exit"]) .intro-title span {
      animation: intro-ink 1.1s ease both;
      animation-delay: calc(var(--i) * 90ms + 60ms);
    }
    @keyframes intro-ink {
      from { opacity: 0; filter: blur(8px); letter-spacing: .4em; }
      40% { opacity: .6; }
      to { opacity: 1; filter: none; }
    }
    .intro-root[data-style="ink"] .intro-line { color: #4a5268; font-family: var(--font-kai); }
    .intro-root[data-style="ink"] .intro-hud,
    .intro-root[data-style="ink"] .intro-hud-tc { color: rgba(40, 46, 60, .45); }
    .intro-root[data-ground="light"] .intro-skip {
      color: #3b3f55; background: rgba(255, 255, 255, .65); border-color: rgba(40, 40, 80, .14);
    }
    .intro-root[data-ground="light"] .intro-skip kbd { background: rgba(40, 40, 80, .08); }
    .intro-root[data-style="amber"] .intro-kicker { color: #f3c47e; }
    .intro-root[data-style="amber"] .intro-title { color: #fff1dc; text-shadow: 0 0 30px rgba(255, 170, 80, .5); }
    .intro-root[data-style="amber"] .intro-line { color: rgba(255, 228, 196, .78); }
  `;

  /* ========================================================================
     Portal Creation & Global Passive Interaction Listeners
     ======================================================================== */
  function createHost(id, portalName, cssText) {
    let el = document.getElementById(id);
    if (el) return el;
    el = document.createElement('div');
    el.id = id;
    el.setAttribute('data-qw-portal', portalName);
    el.style.cssText = cssText;
    return el;
  }

  function ensureMounted() {
    if (mounted || typeof document === 'undefined') return;
    mounted = true;

    const mountRoot = document.documentElement || document.body;

    // 1. Backdrop portal (z-index: 0, behind Qianwen UI)
    backdropHost = createHost(
      BACKDROP_HOST_ID,
      'backdrop',
      'position:fixed;inset:0;width:100vw;height:100vh;z-index:0;pointer-events:none;overflow:hidden;display:none;'
    );
    if (!backdropHost.parentNode) {
      if (document.body && mountRoot === document.documentElement) {
        mountRoot.insertBefore(backdropHost, document.body);
      } else {
        mountRoot.appendChild(backdropHost);
      }
    }
    const bShadow = backdropHost.shadowRoot || backdropHost.attachShadow({ mode: 'open' });
    bShadow.innerHTML = `
      <style>${BACKDROP_CSS}</style>
      <div class="qw-scene">
        <div class="qw-layer qw-layer-bg">
          <div class="qw-wp">
            <img class="qw-wallpaper is-empty" alt="" aria-hidden="true" />
            <video class="qw-wallpaper qw-wp-video" muted playsinline loop preload="none" disablepictureinpicture disableremoteplayback aria-hidden="true"></video>
          </div>
        </div>
        <div class="qw-layer qw-layer-atmos" aria-hidden="true">
          <span class="atmos atmos-1"></span>
          <span class="atmos atmos-2"></span>
          <span class="atmos atmos-3"></span>
        </div>
        <div class="qw-sheen" aria-hidden="true"></div>
        <div class="qw-scrim" aria-hidden="true"></div>
        <canvas class="qw-canvas-under" aria-hidden="true"></canvas>
      </div>
    `;
    sceneEl = bShadow.querySelector('.qw-scene');
    wpWrap = bShadow.querySelector('.qw-wp');
    wpImg = bShadow.querySelector('img.qw-wallpaper');
    wpVideo = bShadow.querySelector('video.qw-wp-video');
    initMotionVideo();
    scrimEl = bShadow.querySelector('.qw-scrim');
    underCanvas = bShadow.querySelector('.qw-canvas-under');

    // 2. Foreground FX portal (z-index: 2147483610, pointer-events: none)
    fxHost = createHost(
      FX_HOST_ID,
      'fx',
      'position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483610;pointer-events:none;overflow:hidden;display:none;'
    );
    if (!fxHost.parentNode) mountRoot.appendChild(fxHost);
    const fxShadow = fxHost.shadowRoot || fxHost.attachShadow({ mode: 'open' });
    fxShadow.innerHTML = `
      <style>${FX_CSS}</style>
      <canvas class="qw-canvas-over" aria-hidden="true"></canvas>
    `;
    overCanvas = fxShadow.querySelector('.qw-canvas-over');

    // 3. Corner Mascot portal (z-index: 2147483620)
    mascotHost = createHost(
      MASCOT_HOST_ID,
      'mascot',
      'position:fixed;right:20px;bottom:16px;z-index:2147483620;pointer-events:none;display:none;'
    );
    if (!mascotHost.parentNode) mountRoot.appendChild(mascotHost);
    const mShadow = mascotHost.shadowRoot || mascotHost.attachShadow({ mode: 'open' });
    mShadow.innerHTML = `
      <style>${MASCOT_CSS}</style>
      <div class="qw-mascot hidden" role="button" tabindex="0" aria-label="千问大小姐立绘挂件">
        <div class="qw-mascot-bubble" aria-live="polite"></div>
        <div class="qw-mascot-body">
          <img alt="千问大小姐" draggable="false" />
          <div class="qw-mascot-sheen" aria-hidden="true"></div>
        </div>
        <span class="qw-mascot-shadow" aria-hidden="true"></span>
      </div>
    `;
    mascotWrap = mShadow.querySelector('.qw-mascot');
    mascotImg = mShadow.querySelector('.qw-mascot-body img');
    mascotBubble = mShadow.querySelector('.qw-mascot-bubble');

    const handleMascotInteract = () => {
      if (!currentSkin || !enabled) return;
      if (currentSettings && currentSettings.clickEffects && mascotWrap) {
        const rect = mascotWrap.getBoundingClientRect();
        triggerBurst(rect.left + rect.width / 2, rect.top + rect.height * 0.45, {
          power: 1.15,
          count: 22,
          radius: 110
        });
      }
      const lines =
        (currentSkin.mascotLines && currentSkin.mascotLines.length && currentSkin.mascotLines) ||
        ['千问大小姐随时待命，按 ⌘⇧K 可打开皮肤设置 ✨'];
      mascotBubble.textContent = lines[mascotLineIdx++ % lines.length];
      mascotBubble.classList.add('show');
      clearTimeout(mascotBubbleTimer);
      mascotBubbleTimer = setTimeout(() => {
        if (mascotBubble) mascotBubble.classList.remove('show');
      }, 3400);
    };
    mascotWrap.addEventListener('click', handleMascotInteract);
    mascotWrap.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleMascotInteract();
      }
    });

    // 4. Fullscreen Intro portal (z-index: 2147483647 — top-most pure fullscreen cinema)
    introHost = createHost(
      INTRO_HOST_ID,
      'intro',
      'position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647;pointer-events:none;display:none;'
    );
    if (!introHost.parentNode) mountRoot.appendChild(introHost);
    const iShadow = introHost.shadowRoot || introHost.attachShadow({ mode: 'open' });
    iShadow.innerHTML = `
      <style>${INTRO_CSS}</style>
      <div class="qw-intro-stage"></div>
    `;
    introStage = iShadow.querySelector('.qw-intro-stage');

    // Initialize ambient engine (bridge to external engine or built-in fallback)
    ambientDriver = getExternalAmbientEngine() || createFallbackAmbientEngine();
    if (!ambientInitialized && ambientDriver && typeof ambientDriver.init === 'function') {
      ambientDriver.init({ root: sceneEl, under: underCanvas, over: overCanvas });
      ambientInitialized = true;
    }

    // Passive global listeners across the whole Qianwen window (never blocks clicks)
    window.addEventListener('pointerdown', onGlobalPointerDown, { passive: true, capture: true });
    window.addEventListener('pointermove', onGlobalPointerMove, { passive: true });
  }

  function isInteractiveTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return !!target.closest('button, a, [role="button"], [type="submit"], summary');
  }

  function onGlobalPointerDown(e) {
    if (!enabled || introPlaying) return;
    if (!currentSettings || !currentSettings.clickEffects) return;
    if (!currentSkin || currentSkin.id === 'native' || currentSkin.isNative) return;
    // Only react to primary mouse/pen/touch interactions
    if (e.button !== undefined && e.button !== 0) return;
    // Skip clicks directly on the fullscreen intro overlay
    if (introHost && e.target === introHost) return;

    const strong = isInteractiveTarget(e.target);
    triggerBurst(e.clientX, e.clientY, {
      power: strong ? 1.05 : 0.72,
      count: strong ? 22 : 14,
      radius: strong ? 105 : 72
    });
  }

  function stepMascotParallax() {
    mascotPtr.raf = 0;
    if (!enabled || !mascotWrap || !currentSettings || !currentSettings.parallaxEnabled || reduceMotion()) {
      return;
    }
    mascotPtr.sx += (mascotPtr.nx - mascotPtr.sx) * 0.14;
    mascotPtr.sy += (mascotPtr.ny - mascotPtr.sy) * 0.14;
    mascotWrap.style.setProperty('--px', mascotPtr.sx.toFixed(4));
    mascotWrap.style.setProperty('--py', mascotPtr.sy.toFixed(4));
    if (Math.abs(mascotPtr.nx - mascotPtr.sx) > 0.004 || Math.abs(mascotPtr.ny - mascotPtr.sy) > 0.004) {
      mascotPtr.raf = requestAnimationFrame(stepMascotParallax);
    }
  }

  function onGlobalPointerMove(e) {
    if (!enabled || !mascotWrap || mascotWrap.classList.contains('hidden')) return;
    if (!currentSettings || !currentSettings.parallaxEnabled || reduceMotion()) return;
    const w = window.innerWidth || 1280;
    const h = window.innerHeight || 800;
    mascotPtr.nx = (e.clientX / w) * 2 - 1;
    mascotPtr.ny = (e.clientY / h) * 2 - 1;
    if (!mascotPtr.raf) {
      mascotPtr.raf = requestAnimationFrame(stepMascotParallax);
    }
  }

  function triggerBurst(clientX, clientY, opts) {
    if (!enabled || !currentSettings || !currentSettings.clickEffects) return;
    if (ambientDriver && typeof ambientDriver.burst === 'function') {
      ambientDriver.burst(clientX, clientY, opts || {});
    }
  }

  function clearCanvas(canvas) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
    }
  }

  /* ========================================================================
     Motion wallpaper: the poster <img> is always the base layer; the looping
     <video> fades in on top once it really plays. syncMotion() is the single
     place that decides between release (decoder freed) / pause / play.
     ======================================================================== */
  const MEDIA = () => {
    const M = root.__QWEN_SKIN_MEDIA__;
    return M && typeof M.track === 'function' ? M : null;
  };

  function motionBlockReason() {
    if (!enabled) return 'disabled';
    if (!motionSrc) return 'no-source';
    if (currentSettings && currentSettings.motionWallpaperEnabled === false) return 'user-off';
    if (reduceMotion()) return 'reduced-motion';
    if (Number((currentTuning && currentTuning.wpBlur) || 0) >= 6) return 'blur';
    if (motionFallback) return motionFallback;
    if (motionErrorSrc && motionErrorSrc === motionSrc) return 'error';
    return '';
  }

  function stopWatchdog() {
    if (watchdog.timer) clearInterval(watchdog.timer);
    watchdog.timer = 0;
    watchdog.bad = 0;
  }

  function startWatchdog() {
    if (watchdog.timer || !wpVideo || typeof wpVideo.getVideoPlaybackQuality !== 'function') return;
    const q0 = wpVideo.getVideoPlaybackQuality();
    watchdog.total = q0.totalVideoFrames;
    watchdog.dropped = q0.droppedVideoFrames;
    watchdog.bad = 0;
    watchdog.timer = setInterval(() => {
      if (!wpVideo || typeof wpVideo.getVideoPlaybackQuality !== 'function') return;
      const q = wpVideo.getVideoPlaybackQuality();
      const total = q.totalVideoFrames - watchdog.total;
      const dropped = q.droppedVideoFrames - watchdog.dropped;
      watchdog.total = q.totalVideoFrames;
      watchdog.dropped = q.droppedVideoFrames;
      if (total < 24 || dropped < 0) return; // paused most of the window, or counters reset with a new src
      watchdog.bad = dropped / total > WATCHDOG_DROP_RATE ? watchdog.bad + 1 : 0;
      if (watchdog.bad >= 2) {
        // this machine cannot keep up: stay on the poster for the rest of the session
        motionFallback = 'dropped-frames';
        syncMotion();
      }
    }, WATCHDOG_INTERVAL_MS);
  }

  function releaseWallpaperVideo() {
    stopWatchdog();
    if (!wpVideo) return;
    wpVideo.classList.remove('is-live');
    const M = MEDIA();
    if (wpVideo.hasAttribute('src')) {
      if (M) {
        M.release(wpVideo);
      } else {
        try { wpVideo.pause(); } catch (_) {}
        wpVideo.removeAttribute('src');
        try { wpVideo.load(); } catch (_) {}
      }
    } else if (M) {
      M.untrack(wpVideo);
    }
  }

  function syncMotion() {
    if (!wpVideo) return;
    if (motionBlockReason()) {
      releaseWallpaperVideo();
      return;
    }
    if (wpVideo.getAttribute('src') !== motionSrc) {
      const M = MEDIA();
      if (M) M.track(wpVideo);
      wpVideo.preload = 'auto';
      wpVideo.src = motionSrc;
    }
    if (introPlaying) {
      // handoff invariant: during the intro the background shows frame 0 (= the poster the intro lands on)
      stopWatchdog();
      wpVideo.classList.remove('is-live');
      try { wpVideo.pause(); } catch (_) {}
      try { if (wpVideo.currentTime !== 0) wpVideo.currentTime = 0; } catch (_) {}
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      stopWatchdog();
      try { wpVideo.pause(); } catch (_) {}
      return;
    }
    if (wpVideo.paused) {
      const p = wpVideo.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
    startWatchdog();
  }

  function refreshMotion() {
    if (!enabled || !currentSkin) return;
    const next = motionPath ? mediaResolver(motionPath) || '' : '';
    if (next !== motionSrc) {
      releaseWallpaperVideo();
      motionSrc = next;
    }
    syncMotion();
  }

  function initMotionVideo() {
    if (!wpVideo) return;
    wpVideo.muted = true;
    wpVideo.defaultMuted = true;
    wpVideo.playsInline = true;
    wpVideo.loop = true;
    wpVideo.addEventListener('playing', () => {
      if (!motionBlockReason() && !introPlaying && wpVideo.hasAttribute('src')) wpVideo.classList.add('is-live');
    });
    wpVideo.addEventListener('error', () => {
      const bad = wpVideo.getAttribute('src');
      if (!bad) return;
      motionErrorSrc = bad; // a broken clip never retries; the poster stays
      releaseWallpaperVideo();
    });
    if (motionListenersBound || typeof document === 'undefined') return;
    motionListenersBound = true;
    document.addEventListener('visibilitychange', syncMotion);
    try {
      const mq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
      if (mq && typeof mq.addEventListener === 'function') mq.addEventListener('change', syncMotion);
      else if (mq && typeof mq.addListener === 'function') mq.addListener(syncMotion);
    } catch (_) {}
  }

  function introVideoGetter(skin) {
    const path = skin && skin.assets && skin.assets.introVideo;
    if (!path) return null;
    // evaluated lazily right before the reveal, so a media chunk that arrives mid-intro is still used
    return () => {
      if (currentSettings && currentSettings.motionWallpaperEnabled === false) return '';
      if (reduceMotion() || motionFallback) return '';
      return mediaResolver(path) || '';
    };
  }

  function getMotionState() {
    const block = motionBlockReason();
    return {
      src: motionSrc ? motionSrc.slice(0, 64) : '',
      live: !!(wpVideo && wpVideo.classList.contains('is-live')),
      paused: wpVideo ? wpVideo.paused : true,
      currentTime: wpVideo ? wpVideo.currentTime : 0,
      blocked: block,
      fallbackReason: motionFallback || (block === 'error' ? 'error' : '')
    };
  }

  /* ========================================================================
     Public Lifecycle API
     ======================================================================== */
  function apply(skin, tuning, settings, resolveAssetUrl) {
    if (typeof document === 'undefined') return;
    currentResolveUrl = typeof resolveAssetUrl === 'function' ? resolveAssetUrl : p => p || '';

    if (!skin || skin.id === 'native' || skin.isNative || (settings && !settings.enabled)) {
      disable();
      return;
    }

    ensureMounted();
    enabled = true;
    currentSkin = skin;
    currentTuning = tuning || skin.defaults || {};
    currentSettings = settings || {};

    backdropHost.style.display = 'block';
    fxHost.style.display = 'block';

    const ground = skin.baseGround === 'light' ? 'light' : 'dark';
    const baseBg =
      (skin.tokens && skin.tokens['--ty-background-base']) ||
      (ground === 'light' ? '#f7f6fc' : '#0e1224');
    const scrimGradient =
      ground === 'light'
        ? `radial-gradient(46% 52% at 56% 50%, ${rgbaStr(baseBg, 0.74)} 0%, ${rgbaStr(baseBg, 0.34)} 58%, transparent 100%), linear-gradient(92deg, ${rgbaStr(baseBg, 0.68)} 0%, ${rgbaStr(baseBg, 0.34)} 42%, ${rgbaStr(baseBg, 0.06)} 74%, transparent 100%)`
        : `radial-gradient(46% 52% at 56% 50%, ${rgbaStr(baseBg, 0.72)} 0%, ${rgbaStr(baseBg, 0.34)} 58%, transparent 100%), linear-gradient(92deg, ${rgbaStr(baseBg, 0.66)} 0%, ${rgbaStr(baseBg, 0.32)} 42%, ${rgbaStr(baseBg, 0.05)} 74%, transparent 100%)`;

    sceneEl.dataset.skin = skin.id;
    sceneEl.dataset.ground = ground;
    sceneEl.style.setProperty('--qw-base-ground', baseBg);
    sceneEl.style.setProperty('--qw-wp-opacity', String(currentTuning.wpOpacity ?? 0.86));
    sceneEl.style.setProperty('--qw-wp-blur', `${currentTuning.wpBlur ?? 0}px`);
    sceneEl.style.setProperty('--qw-wp-pos-x', `${currentTuning.wpPosX ?? 82}%`);
    sceneEl.style.setProperty('--qw-scrim-opacity', String(currentTuning.scrimOpacity ?? 0.72));
    sceneEl.style.setProperty('--qw-scrim-gradient', scrimGradient);

    const parallaxOn = currentSettings.parallaxEnabled !== false;
    sceneEl.classList.toggle('no-parallax', !parallaxOn);
    if (!parallaxOn) {
      sceneEl.style.setProperty('--px', '0');
      sceneEl.style.setProperty('--py', '0');
    }

    // Wallpaper image with smooth crossfade
    const wpPath = skin.assets && skin.assets.wallpaper ? currentResolveUrl(skin.assets.wallpaper) : '';
    if (!wpPath) {
      currentWallpaperSrc = '';
      wpImg.classList.add('is-empty');
      wpImg.removeAttribute('src');
    } else if (wpPath !== currentWallpaperSrc) {
      currentWallpaperSrc = wpPath;
      wpImg.classList.remove('is-empty');
      wpImg.classList.add('is-swapping');
      const pre = new Image();
      pre.crossOrigin = 'anonymous';
      pre.onload = () => {
        if (currentWallpaperSrc !== wpPath) return;
        wpImg.src = wpPath;
        requestAnimationFrame(() => wpImg.classList.remove('is-swapping'));
      };
      pre.onerror = () => {
        if (currentWallpaperSrc !== wpPath) return;
        wpImg.src = wpPath;
        wpImg.classList.remove('is-swapping');
      };
      pre.src = wpPath;
    } else {
      wpImg.classList.remove('is-empty', 'is-swapping');
    }

    // Motion layer over the poster (only built-in skins declare assets.wallpaperVideo)
    motionPath = (skin.assets && skin.assets.wallpaperVideo) || '';
    const nextMotion = motionPath ? mediaResolver(motionPath) || '' : '';
    if (nextMotion !== motionSrc) {
      releaseWallpaperVideo();
      motionSrc = nextMotion;
    }
    syncMotion();

    // Corner mascot pendant
    const mascotMode = currentTuning.mascotMode || 'none';
    const mascotPath =
      mascotMode === 'fullbody'
        ? skin.assets && skin.assets.mascotFullbody
        : mascotMode === 'chibi'
          ? skin.assets && skin.assets.mascotChibi
          : '';
    const resolvedMascot = mascotPath ? currentResolveUrl(mascotPath) : '';

    if (mascotMode === 'none' || !resolvedMascot) {
      mascotHost.style.display = 'none';
      mascotWrap.classList.add('hidden');
    } else {
      mascotHost.style.display = 'block';
      mascotWrap.classList.remove('hidden');
      mascotWrap.classList.toggle('no-parallax', !parallaxOn);
      if (!parallaxOn) {
        mascotWrap.style.setProperty('--px', '0');
        mascotWrap.style.setProperty('--py', '0');
      }
      if (mascotImg.src !== resolvedMascot) {
        mascotImg.crossOrigin = 'anonymous';
        mascotImg.src = resolvedMascot;
      }
      mascotWrap.style.setProperty('--mask', `url("${resolvedMascot}")`);
      mascotWrap.style.setProperty('--qw-mascot-width', mascotMode === 'fullbody' ? '114px' : '132px');
      mascotWrap.style.setProperty('--qw-mascot-opacity', String(currentTuning.mascotOpacity ?? 0.9));
      const bubbleBg =
        ground === 'light' ? 'rgba(255, 255, 255, 0.94)' : rgbaStr(baseBg, 0.92);
      const bubbleFg =
        (skin.tokens && skin.tokens['--ty-text-primary']) || (ground === 'light' ? '#1f2329' : '#f4f6ff');
      const bubbleBorder =
        (skin.tokens && skin.tokens['--ty-line-border']) || 'rgba(229, 185, 105, 0.34)';
      mascotWrap.style.setProperty('--qw-bubble-bg', bubbleBg);
      mascotWrap.style.setProperty('--qw-bubble-fg', bubbleFg);
      mascotWrap.style.setProperty('--qw-bubble-border', bubbleBorder);
    }

    // Ambient + Click-FX engine sync
    const particlesOn = currentSettings.particlesEnabled !== false;
    const clickFxOn = currentSettings.clickEffects !== false;
    const pt = skin.particleTheme || skin.ambient || null;

    if (ambientDriver) {
      if (typeof ambientDriver.setFlags === 'function') {
        ambientDriver.setFlags({
          particles: particlesOn,
          trail: particlesOn,
          parallax: parallaxOn,
          bursts: clickFxOn
        });
      }
      if (typeof ambientDriver.configure === 'function') {
        ambientDriver.configure(
          pt
            ? {
                type: pt.type || 'stardust',
                colors: pt.colors || ['#e5b969', '#8eb4ff', '#ffffff'],
                count: pt.count || 32,
                ground
              }
            : null
        );
      }
      if (typeof ambientDriver.pause === 'function') {
        ambientDriver.pause(introPlaying);
      }
    }

    if (!particlesOn) {
      clearCanvas(underCanvas);
    }
    if (!particlesOn && !clickFxOn) {
      clearCanvas(overCanvas);
    }
  }

  function finishIntroHost() {
    introPlaying = false;
    if (introHost) {
      introHost.style.display = 'none';
      introHost.style.pointerEvents = 'none';
    }
    if (enabled && ambientDriver && typeof ambientDriver.pause === 'function') {
      ambientDriver.pause(false);
    }
    // the curtain has fully faded over frame 0: start the loop from there
    syncMotion();
  }

  function playIntro(skin, resolveAssetUrl, opts = {}) {
    if (typeof document === 'undefined' || !skin || !skin.intro) return;
    ensureMounted();

    const resolver = typeof resolveAssetUrl === 'function' ? resolveAssetUrl : currentResolveUrl;
    const styleKey = normalizeIntroStyle(skin.intro.style, skin.id);
    // Prefer dedicated custom introPortrait first; for built-in skins prefer transparent cutouts
    // (milktea uses chibi cutout, other built-ins use fullbody / introPortrait).
    const rawPortrait =
      (skin.intro && skin.intro.character) ||
      (skin.isCustom && skin.assets && skin.assets.introPortrait) ||
      (styleKey === 'milktea' && skin.assets && skin.assets.mascotChibi) ||
      (skin.assets && (skin.assets.introPortrait || skin.assets.mascotFullbody || skin.assets.mascotChibi)) ||
      '';
    const resolvedPortrait = rawPortrait ? resolver(rawPortrait) : '';

    introPlaying = true;
    if (ambientDriver && typeof ambientDriver.pause === 'function') {
      ambientDriver.pause(true);
    }
    syncMotion();

    introHost.style.display = 'block';
    introHost.style.pointerEvents = 'auto';

    const onIntroComplete = () => {
      finishIntroHost();
      if (typeof opts.onDone === 'function') {
        opts.onDone();
      }
    };

    // v2 "final frame = wallpaper": the engine performs on the very wallpaper the
    // backdrop layer shows, framed with the same inset / object-position / opacity.
    const tuning = currentTuning || skin.defaults || {};
    const rawWallpaper = skin.assets && skin.assets.wallpaper ? resolver(skin.assets.wallpaper) : '';
    const ground = skin.baseGround === 'light' ? 'light' : 'dark';
    const baseBg =
      (skin.tokens && skin.tokens['--ty-background-base']) || (ground === 'light' ? '#f7f6fc' : '#0e1224');

    const rawIntroImage = skin.assets && skin.assets.introImage ? resolver(skin.assets.introImage) : '';
    Promise.all([
      resolveSafePortraitUrl(rawWallpaper),
      resolveSafePortraitUrl(resolvedPortrait),
      resolveSafePortraitUrl(rawIntroImage)
    ])
      .then(([safeWallpaperUrl, safePortraitUrl, safeIntroImageUrl]) => {
        if (!introPlaying) return;
        const intro = skin.intro || {};
        const cfg = {
          style: styleKey,
          character: safePortraitUrl,
          wallpaper: safeWallpaperUrl
            ? {
                src: safeWallpaperUrl,
                posX: Number(tuning.wpPosX ?? 82),
                posY: 38,
                inset: 0.04,
                opacity: Number(tuning.wpOpacity ?? 0.86),
                blur: Number(tuning.wpBlur ?? 0),
                base: baseBg
              }
            : null,
          // with a dedicated intro image, focus/anchor describe that image; the wallpaper keeps its own focus
          // `video` resolves the optional intro clip lazily (null = poster only); its frame 0 is the poster
          introImage: safeIntroImageUrl
            ? { src: safeIntroImageUrl, video: introVideoGetter(skin), focus: intro.focus || null, anchor: intro.anchor || null, centerX: intro.centerX, centerY: intro.centerY }
            : null,
          bridge: intro.bridge || (safeIntroImageUrl ? 'curtain' : null),
          titleAlign: intro.titleAlign === 'right' ? 'right' : 'left',
          focus: safeIntroImageUrl ? intro.wallpaperFocus || null : intro.focus || null,
          anchors: !safeIntroImageUrl && intro.anchor ? { a: intro.anchor } : null,
          // 蓄力抽空四连闪的特写位置（表演画面归一化坐标 + 放大倍数），缺省由引擎围绕瞳孔自动取
          crops: Array.isArray(intro.crops) ? intro.crops : null,
          kicker: intro.kicker || 'LADY QWEN',
          title: intro.title || skin.name || '千问大小姐驾到',
          subtitle: intro.subtitle || '',
          line: intro.line || '',
          lineEn: intro.lineEn || '',
          ground,
          accent: (skin.tokens && skin.tokens['--ty-theme-primary']) || '#e5b969',
          // DIY skins: the curtain bridge is dyed in their own colour (intro.curtainColor, else the accent);
          // built-in skins keep their hand-tuned velvet unless they set curtainColor themselves
          curtainColor: intro.curtainColor || (skin.isCustom ? (skin.tokens && skin.tokens['--ty-theme-primary']) || null : null)
        };

        const engine = getExternalIntroEngine();
        if (engine && typeof engine.play === 'function' && (safeWallpaperUrl || safePortraitUrl || safeIntroImageUrl)) {
          try {
            engine.play(introStage, cfg, {
              timeScale: opts.timeScale,
              cues: opts.cues,
              clean: opts.clean,
              onExit: () => beginIntroHandoff(),
              onDone: onIntroComplete
            });
            return;
          } catch (_) {
            // Fall through cleanly to built-in Canvas 2D intro
          }
        }

        playFallbackIntro(introStage, cfg, onIntroComplete);
      })
      .catch(() => {
        onIntroComplete();
      });
  }

  /* ========================================================================
     Intro → UI handoff: the intro canvas fades over a pixel-identical wallpaper
     while the host UI enters in layers (sidebar glides, composer rises).
     Only transform / opacity / filter are animated; everything is removed after.
     ======================================================================== */
  const ENTRANCE_STYLE_ID = 'qw-skin-intro-entrance';
  const ENTRANCE_CLASS = 'qk-intro-enter';
  let entranceTimer = 0;
  const ENTRANCE_CSS = `
@keyframes qk-enter-side { from { opacity: 0; transform: translate3d(-28px,0,0); filter: blur(8px); } to { opacity: 1; transform: none; filter: none; } }
@keyframes qk-enter-main { from { opacity: 0; } to { opacity: 1; } }
@keyframes qk-enter-rise { 0% { opacity: 0; transform: translate3d(0,30px,0) scale(.97); filter: blur(6px); } 70% { opacity: 1; transform: translate3d(0,-3px,0) scale(1.004); filter: none; } 100% { opacity: 1; transform: none; filter: none; } }
html.${ENTRANCE_CLASS} aside:not([data-snapshot-workbench-detail-panel="true"]):not(aside aside) {
  animation: qk-enter-side .78s cubic-bezier(.2,.8,.2,1) both;
}
html.${ENTRANCE_CLASS} #qw-chat-content,
html.${ENTRANCE_CLASS} body > #root main {
  animation: qk-enter-main .7s ease .08s both;
}
html.${ENTRANCE_CLASS} [data-chat-input-shell="true"],
html.${ENTRANCE_CLASS} body > #root main .composer-box {
  animation: qk-enter-rise .9s cubic-bezier(.22,1,.36,1) .2s both;
}
@media (prefers-reduced-motion: reduce) {
  html.${ENTRANCE_CLASS} * { animation: none !important; }
}`;

  function beginIntroHandoff() {
    if (typeof document === 'undefined') return;
    // let the user interact immediately while the curtain fades
    if (introHost) introHost.style.pointerEvents = 'none';
    // restart the wallpaper breathing so it sits exactly at scale(1) under the fading canvas
    if (wpWrap) {
      wpWrap.style.animation = 'none';
      void wpWrap.offsetWidth;
      wpWrap.style.animation = '';
    }
    if (enabled && ambientDriver && typeof ambientDriver.pause === 'function') {
      ambientDriver.pause(false);
    }
    const docEl = document.documentElement;
    let st = document.getElementById(ENTRANCE_STYLE_ID);
    if (!st) {
      st = document.createElement('style');
      st.id = ENTRANCE_STYLE_ID;
      st.textContent = ENTRANCE_CSS;
      (document.head || docEl).appendChild(st);
    }
    docEl.classList.remove(ENTRANCE_CLASS);
    void docEl.offsetWidth;
    docEl.classList.add(ENTRANCE_CLASS);
    clearTimeout(entranceTimer);
    entranceTimer = setTimeout(endIntroHandoff, 1400);
  }

  function endIntroHandoff() {
    clearTimeout(entranceTimer);
    entranceTimer = 0;
    if (typeof document === 'undefined') return;
    document.documentElement.classList.remove(ENTRANCE_CLASS);
    const st = document.getElementById(ENTRANCE_STYLE_ID);
    if (st) st.remove();
  }

  function stopIntro() {
    const engine = getExternalIntroEngine();
    if (engine && typeof engine.skip === 'function' && engine.playing) {
      try {
        engine.skip();
      } catch (_) {}
    }
    if (activeFallbackIntroAbort) {
      activeFallbackIntroAbort();
    }
    finishIntroHost();
  }

  function disable() {
    enabled = false;
    currentSkin = null;
    stopIntro();
    endIntroHandoff();
    // free the decoder (pausing alone keeps it) and forget the sources so a later apply() restores everything
    releaseWallpaperVideo();
    motionPath = '';
    motionSrc = '';
    currentWallpaperSrc = '';

    if (ambientDriver) {
      if (typeof ambientDriver.pause === 'function') ambientDriver.pause(true);
      if (typeof ambientDriver.configure === 'function') ambientDriver.configure(null);
    }
    clearCanvas(underCanvas);
    clearCanvas(overCanvas);

    if (mascotPtr.raf) {
      cancelAnimationFrame(mascotPtr.raf);
      mascotPtr.raf = 0;
    }
    if (backdropHost) backdropHost.style.display = 'none';
    if (fxHost) fxHost.style.display = 'none';
    if (mascotHost) mascotHost.style.display = 'none';
    if (mascotWrap) mascotWrap.classList.add('hidden');
  }

  root.__QWEN_SKIN_BACKDROP__ = {
    apply,
    disable,
    playIntro,
    stopIntro,
    triggerBurst,
    refreshMotion,
    getMotionState,
    setMediaResolver(fn) {
      mediaResolver = typeof fn === 'function' ? fn : () => '';
    },
    isIntroPlaying: () => introPlaying
  };
})(globalThis);

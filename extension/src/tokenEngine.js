/* ==========================================================================
   Qwen Skin Studio · Semantic Token & Transparency Engine (tokenEngine.js)
   --------------------------------------------------------------------------
   Exposes `globalThis.__QWEN_SKIN_TOKEN_ENGINE__`:
   - Zero webpack hashed class names (anti-upgrade invariant)
   - Synchronizes all 7 parallel Qianwen CSS token namespaces (`--ty-*`,
     `--quark-*`, `--quark-style-*`, `--quark-pc-color-*`, `--color-*`,
     `--qw-code-*` / `--workbench-*` / `--chat-input-glow-*`, `--ant-color-*`)
   - Preserves and cleanly restores Qianwen's original `data-theme`,
     `data-theme-actual`, and `color-scheme-lock` attributes
   - Softens opaque canvas layout shells via computed-style inspection
     (`softenOpaqueShells()`) with strict card/dialog/artifact guardrails
   - WCAG 2.1 contrast calculator (`computeContrast(skin, tuning)`)
   ========================================================================== */
(function (root) {
  'use strict';

  const STYLE_ID = 'qw-skin-runtime-style';
  const SHELL_ATTR = 'data-qw-shell-layer';
  const SKIN_ATTR = 'data-qw-skin';
  const GROUND_ATTR = 'data-qw-ground';
  const ORIG_THEME_ATTR = 'data-qw-orig-theme';
  const SURFACE_ATTR = 'data-qw-surface';

  const RADIUS_MAP = {
    sharp: { card: '10px', control: '6px' },
    balanced: { card: '16px', control: '9px' },
    soft: { card: '22px', control: '12px' }
  };

  let origThemeSaved = false;
  let origHtmlTheme = null;
  let origHtmlThemeActual = null;
  let origColorSchemeLock = null;
  let origBootGround = 'light';
  let origQuarkTheme = null;
  let activeSkin = null;
  let activeTuning = null;
  let shellObserver = null;
  let themeAttrObserver = null;
  let themeAttrTimer = 0;
  let lastThemeRepair = 0;
  let shellTimer = 0;
  let shellFollowupTimer = 0;
  let resizeHandler = null;
  let clickScanHandler = null;
  let navScanHandler = null;
  const taggedShells = new Set();

  /* ---------------- Environment Helpers ---------------- */

  function isSettingsSurface() {
    try {
      if (root.__QWEN_SKIN_SURFACE__ === 'settings') return true;
      if (typeof location !== 'undefined') {
        const proto = String(location.protocol || '').toLowerCase();
        const host = String(location.hostname || '').toLowerCase();
        if (proto === 'chrome:' && host === 'qianwen-settings') return true;
      }
    } catch (_) {}
    return false;
  }

  /* ---------------- Colour & WCAG Math ---------------- */

  function parseColorToRgb(input) {
    if (!input || typeof input !== 'string') return null;
    const s = input.trim();
    if (s.startsWith('#')) {
      let hex = s.slice(1);
      if (hex.length === 3) {
        hex = hex
          .split('')
          .map(ch => ch + ch)
          .join('');
      }
      if (hex.length === 8) {
        hex = hex.slice(0, 6);
      }
      if (hex.length !== 6) return null;
      const n = parseInt(hex, 16);
      if (Number.isNaN(n)) return null;
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
    if (m) {
      return [Number(m[1]), Number(m[2]), Number(m[3])];
    }
    return null;
  }

  function parseColorWithAlpha(input) {
    if (!input || typeof input !== 'string') return null;
    const s = input.trim();
    if (s === 'transparent') return [0, 0, 0, 0];
    const m = s.match(
      /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i
    );
    if (m) {
      let a = 1;
      if (m[4] !== undefined) {
        a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      }
      return [Number(m[1]), Number(m[2]), Number(m[3]), Number.isNaN(a) ? 1 : a];
    }
    const rgb = parseColorToRgb(s);
    return rgb ? [rgb[0], rgb[1], rgb[2], 1] : null;
  }

  function hexToRgb(hex) {
    return parseColorToRgb(hex) || [14, 18, 36];
  }

  function rgbToHex(rgb) {
    return (
      '#' +
      rgb
        .slice(0, 3)
        .map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
        .join('')
    );
  }

  function rgba(color, alpha) {
    const [r, g, b] = hexToRgb(color);
    const a = Math.max(0, Math.min(1, Number(alpha)));
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
  }

  function mix(colorA, colorB, weightA) {
    const a = hexToRgb(colorA);
    const b = hexToRgb(colorB);
    const t = Math.max(0, Math.min(1, Number(weightA)));
    return rgbToHex([
      a[0] * t + b[0] * (1 - t),
      a[1] * t + b[1] * (1 - t),
      a[2] * t + b[2] * (1 - t)
    ]);
  }

  function relativeLuminance(color) {
    const [r, g, b] = hexToRgb(color);
    const linear = ch => {
      const v = ch / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  }

  function contrastRatio(colorA, colorB) {
    const l1 = relativeLuminance(colorA);
    const l2 = relativeLuminance(colorB);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
  }

  function pickInverseText(accentColor) {
    const darkInk = '#101426';
    const lightInk = '#ffffff';
    return contrastRatio(accentColor, darkInk) >= contrastRatio(accentColor, lightInk)
      ? darkInk
      : lightInk;
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function computeContrast(skin, tuning) {
    const tokens = (skin && skin.tokens) || {};
    const t = tuning || (skin && skin.defaults) || {};
    const isNative = !skin || skin.id === 'native' || skin.isNative;
    const baseBg = tokens['--ty-background-base'] || (skin && skin.baseGround === 'light' ? '#ffffff' : '#0e1224');
    const cardBg = tokens['--ty-background-card'] || tokens['--ty-background-input'] || baseBg;
    const textPrimary = tokens['--ty-text-primary'] || (skin && skin.baseGround === 'light' ? '#1f2329' : '#f4f6ff');
    const textSecondary = tokens['--ty-text-secondary'] || (skin && skin.baseGround === 'light' ? '#555b66' : '#c4cee8');
    const accent = t.accent || tokens['--ty-theme-primary'] || '#e5b969';
    const surfaceOp = typeof t.surfaceOpacity === 'number' ? t.surfaceOpacity : 0.8;

    const effectiveCard = isNative ? cardBg : mix(cardBg, baseBg, surfaceOp);
    const inverseInk = pickInverseText(accent);

    return {
      primary: round2(contrastRatio(textPrimary, effectiveCard)),
      secondary: round2(contrastRatio(textSecondary, baseBg)),
      button: round2(contrastRatio(inverseInk, accent))
    };
  }

  /* ---------------- Theme Attribute Preservation ---------------- */

  function saveOriginalThemeOnce() {
    if (origThemeSaved || typeof document === 'undefined') return;
    origThemeSaved = true;
    const html = document.documentElement;
    if (html) {
      origHtmlTheme = html.getAttribute('data-theme');
      origHtmlThemeActual = html.getAttribute('data-theme-actual');
      origColorSchemeLock = html.getAttribute('color-scheme-lock');
      const inferred = (origHtmlThemeActual || origHtmlTheme || origColorSchemeLock || '').toLowerCase();
      if (inferred === 'dark') {
        origBootGround = 'dark';
      } else if (inferred === 'light') {
        origBootGround = 'light';
      } else if (
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches
      ) {
        origBootGround = 'dark';
      } else {
        origBootGround = 'light';
      }
    }
    const quark = document.querySelector('.quark-root');
    if (quark) {
      origQuarkTheme = quark.getAttribute('data-theme');
    }
  }

  function restoreOriginalTheme() {
    if (typeof document === 'undefined') return;
    const html = document.documentElement;
    if (html) {
      html.removeAttribute(SKIN_ATTR);
      html.removeAttribute(GROUND_ATTR);
      html.removeAttribute(ORIG_THEME_ATTR);
      html.removeAttribute(SURFACE_ATTR);
      if (origThemeSaved) {
        if (origHtmlTheme === null) {
          html.removeAttribute('data-theme');
        } else {
          html.setAttribute('data-theme', origHtmlTheme);
        }
        if (origHtmlThemeActual === null) {
          html.removeAttribute('data-theme-actual');
        } else {
          html.setAttribute('data-theme-actual', origHtmlThemeActual);
        }
        if (origColorSchemeLock === null) {
          html.removeAttribute('color-scheme-lock');
        } else {
          html.setAttribute('color-scheme-lock', origColorSchemeLock);
        }
      }
    }
    const quark = document.querySelector('.quark-root');
    if (quark) {
      quark.removeAttribute(SKIN_ATTR);
      quark.removeAttribute(GROUND_ATTR);
      if (origThemeSaved) {
        if (origQuarkTheme === null) {
          quark.removeAttribute('data-theme');
        } else {
          quark.setAttribute('data-theme', origQuarkTheme);
        }
      }
    }
  }

  /* ---------------- Semantic Token CSS Builder ---------------- */

  function buildScrimGradient(baseHex, ground) {
    if (ground === 'light') {
      return (
        `radial-gradient(46% 52% at 56% 50%, ${rgba(baseHex, 0.74)} 0%, ${rgba(baseHex, 0.34)} 58%, transparent 100%), ` +
        `linear-gradient(92deg, ${rgba(baseHex, 0.68)} 0%, ${rgba(baseHex, 0.34)} 42%, ${rgba(baseHex, 0.06)} 74%, transparent 100%)`
      );
    }
    return (
      `radial-gradient(46% 52% at 56% 50%, ${rgba(baseHex, 0.72)} 0%, ${rgba(baseHex, 0.34)} 58%, transparent 100%), ` +
      `linear-gradient(92deg, ${rgba(baseHex, 0.66)} 0%, ${rgba(baseHex, 0.32)} 42%, ${rgba(baseHex, 0.05)} 74%, transparent 100%)`
    );
  }

  const EXTERNAL_TOKEN_KEY_RE = /^--(?:ty|qw)-[a-z0-9-]+$/i;
  const DERIVED_TOKEN_KEY_RE = /^--[a-z0-9_-]+$/i;
  const UNSAFE_TOKEN_VAL_RE = /[;{}<>\\]|\/\*|\burl\s*\(|@import\b|expression\s*\(|javascript\s*:|[\r\n]/i;

  function deriveSurfaceLadder(skin, sanitizedTokens) {
    const tokens = sanitizedTokens || (skin && skin.tokens) || {};
    const ground = skin && skin.baseGround === 'light' ? 'light' : 'dark';
    const isDark = ground === 'dark';

    const baseBg = tokens['--ty-background-base'] || (isDark ? '#0e1224' : '#f7f6fc');
    const sidebarBg = tokens['--ty-background-pc-sidebar'] || (isDark ? '#090c1a' : '#f3f1fb');
    const cardBg = tokens['--ty-background-card'] || (isDark ? '#161e3d' : '#ffffff');
    const popBg = tokens['--ty-background-pop'] || tokens['--ty-background-setting'] || cardBg;
    const menuBg = tokens['--ty-background-menu'] || popBg;
    const settingBg = tokens['--ty-background-setting'] || popBg;
    const userQueryBg = tokens['--ty-background-user-query'] || (isDark ? '#253668' : '#ebf3ff');
    const textPrimary = tokens['--ty-text-primary'] || (isDark ? '#f4f6ff' : '#14192e');

    // Monotonic, hue-faithful 7-tier surface elevation ladder:
    // - Dark skins lift strictly along each skin's own hue (zero hardcoded porcelain-blue tint on amber/sakura!)
    //   and preserve WCAG AA >= 4.5:1 even for --ty-text-caption across all elevated/popover surfaces.
    // - Light skins respect skin-defined paper tokens (e.g. ink-jade #fdfcf8 warm rice-paper, never flattened to #ffffff).
    const sidebarHex = sidebarBg;
    const promoHex = isDark ? mix(sidebarBg, cardBg, 0.48) : mix(sidebarBg, cardBg, 0.52);
    const answerHex = isDark ? mix(sidebarBg, cardBg, 0.36) : mix(cardBg, baseBg, 0.72);
    const composerHex = isDark ? mix(cardBg, textPrimary, 0.955) : cardBg;
    const elevatedHex = isDark ? mix(cardBg, textPrimary, 0.93) : cardBg;
    const menuHex = isDark ? mix(cardBg, textPrimary, 0.925) : menuBg;
    const popHex = isDark ? mix(cardBg, textPrimary, 0.92) : popBg;
    const settingSolidHex = isDark ? mix(baseBg, cardBg, 0.55) : settingBg;

    const codeHeaderHex = isDark ? mix(sidebarBg, cardBg, 0.35) : mix(sidebarBg, cardBg, 0.45);
    const codeBodyHex = isDark ? mix(sidebarBg, '#000000', 0.72) : mix(baseBg, cardBg, 0.55);
    const codeCollapseHex = isDark ? mix(sidebarBg, cardBg, 0.52) : mix(sidebarBg, cardBg, 0.55);

    return {
      ground,
      isDark,
      baseBg,
      sidebarBg,
      cardBg,
      popBg,
      menuBg,
      settingBg,
      userQueryBg,
      textPrimary,
      sidebarHex,
      promoHex,
      answerHex,
      composerHex,
      elevatedHex,
      menuHex,
      popHex,
      settingSolidHex,
      codeHeaderHex,
      codeBodyHex,
      codeCollapseHex
    };
  }

  function buildRuntimeCss(skin, tuning) {
    // Sanitize untrusted external skin.tokens BEFORE deriving the 7 Qianwen namespaces!
    const tokens = {};
    for (const [k, v] of Object.entries((skin && skin.tokens) || {})) {
      if (typeof k === 'string' && EXTERNAL_TOKEN_KEY_RE.test(k) && v !== undefined && v !== null) {
        const strVal = String(v).trim();
        if (strVal && !UNSAFE_TOKEN_VAL_RE.test(strVal)) {
          tokens[k] = strVal;
        }
      }
    }

    const surfaceOp = Math.max(
      0.5,
      Math.min(0.98, typeof tuning.surfaceOpacity === 'number' ? tuning.surfaceOpacity : 0.8)
    );
    const scrimOp = Math.max(
      0,
      Math.min(1, typeof tuning.scrimOpacity === 'number' ? tuning.scrimOpacity : 0.72)
    );
    const radius = RADIUS_MAP[tuning.radiusStyle] || RADIUS_MAP.soft;

    const ladder = deriveSurfaceLadder(skin, tokens);
    const {
      ground,
      isDark,
      baseBg,
      sidebarBg,
      cardBg,
      settingBg,
      userQueryBg,
      textPrimary,
      sidebarHex,
      promoHex,
      answerHex,
      composerHex,
      elevatedHex,
      menuHex,
      popHex,
      settingSolidHex,
      codeHeaderHex,
      codeBodyHex,
      codeCollapseHex
    } = ladder;

    const textSecondary = tokens['--ty-text-secondary'] || (isDark ? '#c4cee8' : '#555b66');
    const textCaption = tokens['--ty-text-caption'] || (isDark ? '#94a2c7' : '#565c82');
    const primaryRgb = hexToRgb(textPrimary).join(', ');

    const defaultAccent = tokens['--ty-theme-primary'] || '#e5b969';
    const accent = tuning.accent || defaultAccent;
    const accentHover = isDark ? mix(accent, '#ffffff', 0.82) : mix(accent, '#000000', 0.86);
    const accentActive = isDark ? mix(accent, '#000000', 0.86) : mix(accent, '#000000', 0.78);
    const accentText = isDark ? mix(accent, '#ffffff', 0.88) : accent;
    const inverseInk = pickInverseText(accent);

    // Secondary harmonious cool tint (used for "本地电脑" badge, links, subtle cool highlights)
    const secondaryTint = tokens['--ty-text-link'] || (isDark ? '#7ba3ff' : '#4a6cf7');
    const secondaryText = isDark ? mix(secondaryTint, '#ffffff', 0.72) : secondaryTint;

    // Workbench SVG user bubble (hardcoded white `#ffffff` text inside — guarantee >= 9:1 contrast!)
    const workbenchBubbleHex = isDark
      ? mix(userQueryBg, sidebarBg, 0.72)
      : mix(accent, '#14192e', 0.46);
    // High-contrast pastel tints for inline skill/plugin/file pills INSIDE dark user bubbles (CR >= 7.3:1 on both dark & light skins!)
    const bubbleSkillColor = '#c6dcff';
    const bubblePluginColor = '#ffe0a6';
    const bubbleFileColor = '#b8f0e4';

    // Distinct glass RGBA tiers: sidebar < promo/answer < cardGlass < composer < elevated < menu/pop
    const sidebarRgba = rgba(sidebarHex, Math.min(0.92, Math.max(0.78, surfaceOp * 0.98)));
    const promoRgba = rgba(promoHex, Math.min(0.88, Math.max(0.68, surfaceOp * 0.90)));
    const cardGlassRgba = rgba(cardBg, Math.min(0.92, surfaceOp + 0.06));
    const composerRgba = rgba(composerHex, Math.min(0.94, surfaceOp + 0.10));
    const elevatedRgba = rgba(elevatedHex, Math.min(0.95, surfaceOp + 0.12));
    const answerCardRgba = rgba(answerHex, Math.min(0.88, surfaceOp * 0.96));
    const userMsgRgba = rgba(userQueryBg, Math.min(0.92, surfaceOp + 0.10));
    const popRgba = rgba(popHex, Math.min(0.97, surfaceOp + 0.16));
    const menuRgba = rgba(menuHex, Math.min(0.96, surfaceOp + 0.15));
    const settingRgba = rgba(settingBg, Math.min(0.96, surfaceOp + 0.15));
    const baseGlassRgba = rgba(baseBg, Math.min(0.90, surfaceOp));

    // Distinct neutral interactive ladder + accent-tinted selected state:
    // option (6.5%/5.2%) < hover (10.5%/9.5%) < tag/track (13.5%/8.8%) < gray-hover (17.5%/12.5%) < press (22%/16%)
    // option-on (selected): accent-tinted so active choice reads immediately vs neutral hover
    const optionRgba = isDark ? rgba(textPrimary, 0.065) : rgba(textPrimary, 0.052);
    const hoverRgba = isDark ? rgba(textPrimary, 0.105) : rgba(accent, 0.095);
    const trackRgba = isDark ? rgba(textPrimary, 0.135) : rgba(textPrimary, 0.088);
    const optionHoverRgba = isDark ? rgba(textPrimary, 0.175) : rgba(textPrimary, 0.125);
    const pressRgba = isDark ? rgba(textPrimary, 0.22) : rgba(textPrimary, 0.16);
    const optionOnRgba = isDark ? rgba(accent, 0.20) : rgba(accent, 0.15);
    const weakenRgba = isDark ? rgba(accent, 0.13) : rgba(accent, 0.10);
    const areaRgba = isDark ? rgba(accent, 0.22) : rgba(accent, 0.16);
    const accentCardBorderRgba = rgba(accent, isDark ? 0.28 : 0.20);
    const inlineCodeBg = isDark ? rgba(textPrimary, 0.12) : rgba(textPrimary, 0.068);
    const inlineCodeColor = isDark ? mix(secondaryTint, '#ffffff', 0.36) : textPrimary;

    const statusGreen = isDark ? '#4ade80' : '#16a34a';
    const statusGreen10 = isDark ? 'rgba(74, 222, 128, 0.14)' : 'rgba(22, 163, 74, 0.10)';
    const statusGreen20 = isDark ? 'rgba(74, 222, 128, 0.24)' : 'rgba(22, 163, 74, 0.18)';
    const statusRed = isDark ? '#ff6b6b' : '#e53935';
    const statusRed10 = isDark ? 'rgba(255, 107, 107, 0.16)' : 'rgba(229, 57, 53, 0.10)';
    const statusOrange = isDark ? '#ffb35c' : '#ea580c';
    const statusOrange10 = isDark ? 'rgba(255, 179, 92, 0.14)' : 'rgba(234, 88, 12, 0.10)';
    const statusOrange20 = isDark ? 'rgba(255, 179, 92, 0.24)' : 'rgba(234, 88, 12, 0.18)';
    const statusCyan = isDark ? '#38e8df' : '#0891b2';
    const statusCyan10 = isDark ? 'rgba(56, 232, 223, 0.14)' : 'rgba(8, 145, 178, 0.10)';
    const statusCyan20 = isDark ? 'rgba(56, 232, 223, 0.24)' : 'rgba(8, 145, 178, 0.18)';
    const statusYellow = isDark ? '#f6c367' : '#d97706';
    const statusYellowLight = isDark ? 'rgba(246, 195, 103, 0.16)' : 'rgba(245, 158, 11, 0.14)';
    const statusEarth = isDark ? '#d6a472' : '#9a6324';

    const mask5 = isDark ? 'rgba(0, 0, 0, 0.08)' : 'rgba(13, 18, 38, 0.05)';
    const mask10 = isDark ? 'rgba(0, 0, 0, 0.16)' : 'rgba(13, 18, 38, 0.10)';
    const mask50 = isDark ? 'rgba(4, 6, 16, 0.56)' : 'rgba(13, 18, 38, 0.44)';
    const mask70 = isDark ? 'rgba(4, 6, 16, 0.74)' : 'rgba(13, 18, 38, 0.64)';
    const overlayBg = isDark ? 'rgba(4, 6, 16, 0.54)' : 'rgba(13, 18, 38, 0.38)';

    // 1. Primary `--ty-*` semantic tokens
    tokens['--ty-theme-primary'] = accent;
    tokens['--ty-color-primary'] = accent;
    tokens['--ty-brand-6'] = accent;
    tokens['--ty-text-theme'] = accentText;
    tokens['--ty-text-theme50'] = rgba(accent, 0.56);
    tokens['--ty-text-theme-50'] = rgba(accent, 0.56);
    tokens['--ty-text-theme70'] = rgba(accent, 0.78);
    tokens['--ty-text-theme-disabled'] = rgba(accent, isDark ? 0.38 : 0.42);
    tokens['--ty-text-link'] = secondaryText;
    tokens['--ty-text-primary'] = textPrimary;
    tokens['--ty-text-line-base'] = textPrimary;
    tokens['--ty-color-text-line'] = textPrimary;
    tokens['--ty-text-black'] = textPrimary;
    tokens['--ty-text-secondary'] = textSecondary;
    tokens['--ty-text-caption'] = textCaption;
    tokens['--ty-text-tertiary'] = textCaption;
    tokens['--ty-text-on-inverse'] = inverseInk;
    tokens['--ty-text-inverse'] = inverseInk;
    tokens['--ty-text-white'] = '#ffffff';
    tokens['--ty-text-white70'] = 'rgba(255, 255, 255, 0.72)';
    tokens['--ty-text-white50'] = 'rgba(255, 255, 255, 0.52)';
    tokens['--ty-text-opacity60'] = isDark
      ? 'rgba(236, 241, 255, 0.88)'
      : 'rgba(22, 28, 52, 0.84)';
    tokens['--ty-text-disabled'] = isDark
      ? 'rgba(196, 210, 240, 0.42)'
      : 'rgba(22, 28, 52, 0.36)';
    tokens['--ty-text-primary-rgb'] = primaryRgb;
    tokens['--ty-default-black-100'] = textPrimary;

    // Critical CTA pair lock: `--ty-background-black-button` + `--ty-line-circle`
    tokens['--ty-background-button'] = accent;
    tokens['--ty-background-button-hover'] = accentHover;
    tokens['--ty-background-black-button'] = accent;
    tokens['--ty-line-circle'] = inverseInk;
    tokens['--ty-background-radio-selected'] = accent;
    tokens['--ty-background-select'] = rgba(accent, isDark ? 0.28 : 0.20);
    tokens['--ty-gradient-purple'] = `linear-gradient(135deg, ${accent} 0%, ${secondaryTint} 100%)`;
    tokens['--ty-gradient-dpurple'] = `linear-gradient(135deg, ${mix(accent, '#000000', 0.8)} 0%, ${mix(secondaryTint, '#000000', 0.8)} 100%)`;

    // Status & alert tokens (complete `@ali/qianwen-theme` status spectrum)
    tokens['--ty-danger'] = statusRed;
    tokens['--ty-red'] = statusRed;
    tokens['--ty-danger-clicked'] = isDark ? '#ff5252' : '#c62828';
    tokens['--ty-danger-disabled'] = isDark ? 'rgba(255, 107, 107, 0.42)' : 'rgba(229, 57, 53, 0.42)';
    tokens['--ty-text-error'] = isDark ? '#ff7878' : '#d93025';
    tokens['--ty-danger-background'] = statusRed10;
    tokens['--ty-warning'] = statusYellow;
    tokens['--ty-warning-background'] = statusYellowLight;
    tokens['--ty-yellow'] = statusYellow;
    tokens['--ty-yellow-light'] = statusYellowLight;
    tokens['--ty-success'] = statusGreen;
    tokens['--ty-success-background'] = statusGreen10;
    tokens['--ty-green'] = statusGreen;
    tokens['--ty-green10'] = statusGreen10;
    tokens['--ty-green20'] = statusGreen20;
    tokens['--ty-orange'] = statusOrange;
    tokens['--ty-orange10'] = statusOrange10;
    tokens['--ty-orange20'] = statusOrange20;
    tokens['--ty-cyan'] = statusCyan;
    tokens['--ty-cyan10'] = statusCyan10;
    tokens['--ty-cyan20'] = statusCyan20;
    tokens['--ty-earth'] = statusEarth;

    // Surface assignments
    tokens['--ty-background-base'] = 'transparent';
    tokens['--ty-background-home'] = 'transparent';
    // AntD DatePicker.colorBgElevated binds `--ty-color-bg-base` directly — NEVER set transparent!
    tokens['--ty-color-bg-base'] = popRgba;
    tokens['--ty-color-bg-container'] = cardGlassRgba;
    // Active segmented pill, Skills cards, elevated panels
    tokens['--ty-background-primary'] = elevatedRgba;
    tokens['--ty-background-pc-sidebar'] = sidebarRgba;
    tokens['--ty-background-light'] = promoRgba;
    tokens['--ty-background-light-gray'] = promoRgba;
    tokens['--ty-background-light-grey'] = trackRgba;
    tokens['--ty-background-secondary'] = promoRgba;
    tokens['--ty-background-capsule'] = composerRgba;
    tokens['--ty-bg-capsule'] = composerRgba;
    tokens['--ty-background-input'] = composerRgba;
    // True native semantic of `--ty-background-card`: translucent theme tint (promo badge border / range highlight)
    tokens['--ty-background-card'] = accentCardBorderRgba;
    tokens['--ty-background-answer-card'] = answerCardRgba;
    tokens['--ty-background-user-query'] = userMsgRgba;
    tokens['--ty-background-query'] = userMsgRgba;
    tokens['--ty-background-area'] = areaRgba;
    tokens['--ty-background-option'] = optionRgba;
    tokens['--ty-background-option-on'] = optionOnRgba;
    tokens['--ty-background-gray-button-hover'] = optionHoverRgba;
    tokens['--ty-background-hover'] = hoverRgba;
    tokens['--ty-background-press'] = pressRgba;
    tokens['--ty-color-fill-hover'] = hoverRgba;
    tokens['--ty-fill-primary'] = elevatedRgba;
    tokens['--ty-background-tag'] = trackRgba;
    tokens['--ty-background-weaken'] = weakenRgba;
    tokens['--ty-background-pop'] = popRgba;
    tokens['--ty-background-floating'] = popRgba;
    tokens['--ty-background-menu'] = menuRgba;
    tokens['--ty-background-setting'] = settingRgba;
    tokens['--ty-background-toast'] = isDark ? 'rgba(9, 13, 28, 0.96)' : 'rgba(20, 26, 48, 0.94)';
    tokens['--ty-background-white80'] = composerRgba;
    tokens['--ty-background-white50'] = rgba(cardBg, 0.56);
    tokens['--ty-background-white30'] = rgba(cardBg, isDark ? 0.34 : 0.42);
    tokens['--ty-background-white20'] = rgba(textPrimary, isDark ? 0.14 : 0.12);
    tokens['--ty-background-white10'] = rgba(textPrimary, isDark ? 0.08 : 0.08);
    tokens['--ty-background-mask5'] = mask5;
    tokens['--ty-background-mask10'] = mask10;
    tokens['--ty-background-mask50'] = mask50;
    tokens['--ty-background-mask70'] = mask70;
    tokens['--ty-background-overlay'] = overlayBg;
    // Eliminates harsh pure-white 42x42 icon bricks in Skills plaza on dark skins
    // (`--ty-text-white` stays `#ffffff`, Switch thumbs styled explicitly below)
    tokens['--ty-white'] = isDark ? rgba(mix(cardBg, textPrimary, 0.84), 0.82) : cardBg;

    // Borders & elevation shadows (3-step border ladder)
    tokens['--ty-line-parting'] = isDark ? 'rgba(255, 255, 255, 0.08)' : rgba(textPrimary, 0.09);
    tokens['--ty-line-divider'] = isDark ? 'rgba(255, 255, 255, 0.10)' : rgba(textPrimary, 0.11);
    tokens['--ty-line-border'] = isDark ? rgba(accent, 0.24) : rgba(accent, 0.22);
    tokens['--ty-line-capsule'] = isDark ? rgba(textPrimary, 0.18) : rgba(textPrimary, 0.14);
    tokens['--ty-line-heavier'] = isDark ? rgba(accent, 0.44) : rgba(accent, 0.36);
    tokens['--ty-line-tag'] = isDark ? rgba(textPrimary, 0.18) : rgba(textPrimary, 0.15);
    tokens['--ty-line-theme'] = rgba(accent, isDark ? 0.78 : 0.66);
    tokens['--ty-line-theme20'] = rgba(accent, isDark ? 0.24 : 0.18);
    tokens['--ty-line-theme50'] = rgba(accent, isDark ? 0.52 : 0.42);
    tokens['--ty-line-theme-disabled'] = rgba(accent, isDark ? 0.22 : 0.16);
    tokens['--ty-line-black'] = textPrimary;
    tokens['--ty-shadow1'] = isDark
      ? `0 4px 14px -2px rgba(2, 5, 16, 0.54), 0 0 0 1px ${rgba(accent, 0.22)}`
      : '0 4px 12px -2px rgba(22, 28, 58, 0.10), 0 0 0 1px rgba(22, 28, 58, 0.07)';
    tokens['--ty-shadow2'] = isDark
      ? '0 14px 36px -8px rgba(2, 5, 16, 0.64)'
      : '0 12px 32px -8px rgba(22, 28, 58, 0.14)';
    tokens['--ty-shadow3'] = isDark
      ? '0 22px 54px -6px rgba(2, 5, 16, 0.78)'
      : '0 18px 44px -8px rgba(22, 28, 58, 0.18)';

    // 2. Quark alias layer (beats `.qwen-root.qwen-root` hardcoded overrides)
    tokens['--quark-seablue'] = secondaryText;
    tokens['--quark-themecolor'] = accent;
    tokens['--quark-theme-color-disabled'] = rgba(accent, 0.40);
    tokens['--quark-text-link'] = secondaryText;
    tokens['--quark-background-black-button'] = accent;
    tokens['--quark-background-light-gray'] = promoRgba;
    tokens['--quark-background-option-on'] = optionOnRgba;
    tokens['--quark-background-weaken'] = weakenRgba;
    tokens['--quark-background-mask5'] = mask5;
    tokens['--quark-background-mask10'] = mask10;
    tokens['--quark-background-mask50'] = mask50;
    tokens['--quark-background-mask70'] = mask70;
    tokens['--quark-black-fixed'] = '#0c101d';
    tokens['--quark-blue20'] = rgba(secondaryTint, 0.22);
    tokens['--quark-sea-blue10'] = rgba(secondaryTint, 0.12);
    tokens['--quark-sea-blue20'] = rgba(secondaryTint, 0.24);
    tokens['--quark-sea-blue50'] = rgba(secondaryTint, 0.52);
    tokens['--quark-white'] = elevatedRgba;
    tokens['--quark-white50'] = rgba(cardBg, 0.56);
    tokens['--quark-white80'] = composerRgba;
    tokens['--quark-ash50-opaque'] = sidebarRgba;
    tokens['--quark-gray'] = textPrimary;
    tokens['--quark-gray5'] = optionRgba;
    tokens['--quark-gray10'] = trackRgba;
    tokens['--quark-gray10-opaque'] = optionHoverRgba;
    tokens['--quark-gray20'] = isDark ? rgba(textPrimary, 0.22) : rgba(textPrimary, 0.14);
    tokens['--quark-gray30'] = isDark ? rgba(textPrimary, 0.30) : rgba(textPrimary, 0.22);
    tokens['--quark-gray50'] = textCaption;
    tokens['--quark-gray70'] = textSecondary;
    tokens['--quark-white-button'] = composerRgba;
    tokens['--quark-chatblue'] = userMsgRgba;
    tokens['--quark-red'] = statusRed;
    tokens['--quark-red10'] = statusRed10;
    tokens['--quark-green'] = statusGreen;
    tokens['--quark-green10'] = statusGreen10;
    tokens['--quark-green20'] = statusGreen20;
    tokens['--quark-orange'] = statusOrange;
    tokens['--quark-orange10'] = statusOrange10;
    tokens['--quark-orange20'] = statusOrange20;
    tokens['--quark-cyan'] = statusCyan;
    tokens['--quark-cyan10'] = statusCyan10;
    tokens['--quark-cyan20'] = statusCyan20;
    tokens['--quark-yellow'] = statusYellow;
    tokens['--quark-yellow-light'] = statusYellowLight;
    tokens['--quark-earth'] = statusEarth;

    // 3. `--quark-pc-color-*` & `--qwen-pc-color-*` (inline code & artifact / VIP cards)
    tokens['--quark-pc-color-content-gray'] = textPrimary;
    tokens['--quark-pc-color-content-gray10'] = inlineCodeBg;
    tokens['--quark-pc-color-content-gray20'] = isDark ? rgba(textPrimary, 0.20) : rgba(textPrimary, 0.12);
    tokens['--quark-pc-color-content-gray30'] = isDark ? rgba(textPrimary, 0.28) : rgba(textPrimary, 0.18);
    tokens['--quark-pc-color-content-gray50'] = textCaption;
    tokens['--quark-pc-color-content-gray70'] = textSecondary;
    tokens['--quark-pc-color-chroma-blue-link'] = secondaryText;
    tokens['--quark-pc-color-chroma-theme-color10'] = weakenRgba;
    tokens['--quark-pc-color-chroma-theme-color20'] = areaRgba;
    tokens['--qwen-pc-color-content-gray'] = textPrimary;
    tokens['--qwen-pc-color-content-gray5'] = optionRgba;
    tokens['--qwen-pc-color-content-gray10'] = inlineCodeBg;
    tokens['--qwen-pc-color-content-gray50'] = textCaption;
    tokens['--qwen-pc-color-content-gray60'] = textSecondary;
    tokens['--qwen-pc-color-background-white-white'] = elevatedRgba;
    tokens['--qwen-pc-color-background-gray-bg-ash50-opaque'] = sidebarRgba;
    tokens['--qwen-pc-color-background-secondary-white-white-button'] = composerRgba;
    tokens['--qwen-pc-color-chroma-theme-color'] = accent;
    tokens['--qwen-pc-color-chroma-blue-link'] = secondaryText;

    // 4. Markdown `--color-*`, inline code, `--qk-md-code-light/dark-*` & `--ifm-*`
    tokens['--color-bg'] = 'transparent';
    tokens['--color-canvas-default'] = 'transparent';
    tokens['--color-canvas-subtle'] = optionRgba;
    tokens['--color-fg-default'] = textPrimary;
    tokens['--color-li-default'] = textPrimary;
    tokens['--color-li-before-bg'] = accent;
    tokens['--color-heading'] = isDark ? '#ffffff' : textPrimary;
    tokens['--color-strong'] = isDark ? '#ffffff' : textPrimary;
    tokens['--color-link'] = secondaryText;
    tokens['--color-link-border'] = rgba(secondaryTint, 0.40);
    tokens['--color-qk-link-border'] = rgba(secondaryTint, 0.40);
    tokens['--color-Text_Black'] = textPrimary;
    tokens['--color-Text_Grey1'] = textSecondary;
    tokens['--color-Text_Grey2'] = textCaption;
    tokens['--color-inline-code-bg'] = inlineCodeBg;
    tokens['--color-inline-code-color'] = inlineCodeColor;
    tokens['--qw-inline-code-bg'] = inlineCodeBg;
    tokens['--qw-inline-code-color'] = inlineCodeColor;
    tokens['--color-table-border'] = tokens['--ty-line-border'];
    tokens['--color-border-default'] = tokens['--ty-line-border'];
    tokens['--color-border-muted'] = tokens['--ty-line-parting'];
    tokens['--color-overflow-mask-bgi'] = `linear-gradient(90deg, transparent, ${rgba(cardBg, 0.88)})`;
    tokens['--color-table-head-bg'] = optionRgba;
    tokens['--color-table-head-th-bg'] = optionRgba;
    tokens['--color-table-head-th-color'] = textPrimary;
    tokens['--color-table-row-color'] = textPrimary;
    tokens['--color-table-row-border'] = tokens['--ty-line-parting'];
    tokens['--code-bg'] = codeBodyHex;
    tokens['--qw-code-header-bg'] = codeHeaderHex;
    tokens['--qw-code-body-bg'] = codeBodyHex;
    tokens['--qw-code-collapse-bg'] = codeCollapseHex;
    tokens['--qw-code-token-blue'] = isDark ? '#8bb4ff' : '#2f54eb';
    tokens['--ifm-code-background'] = codeBodyHex;
    tokens['--ifm-pre-background'] = codeBodyHex;
    tokens['--ifm-background-color'] = 'transparent';
    tokens['--ifm-background-surface-color'] = cardGlassRgba;
    tokens['--ifm-font-color-base'] = textPrimary;
    tokens['--ifm-color-primary'] = accent;
    tokens['--ifm-toc-border-color'] = tokens['--ty-line-parting'];

    // Unify BOTH light & dark Qianwen Markdown code-block CSS vars to active skin polarity
    // (fixes light-booted dark skins rendering `#FBFBFC` white code blocks and vice versa!)
    const mdCodeVars = {};
    for (const mode of ['light', 'dark']) {
      mdCodeVars[`--qk-md-code-${mode}-bg`] = codeBodyHex;
      mdCodeVars[`--qk-md-code-${mode}-bg-code`] = codeBodyHex;
      mdCodeVars[`--qk-md-code-${mode}-bg-header`] = codeHeaderHex;
      mdCodeVars[`--qk-md-code-${mode}-bg-language`] = textSecondary;
      mdCodeVars[`--qk-md-code-${mode}-code-pre-bg`] = codeBodyHex;
      mdCodeVars[`--qk-md-code-${mode}-code-pre-color`] = textPrimary;
      mdCodeVars[`--qk-md-code-${mode}-hl-bg`] = codeBodyHex;
      mdCodeVars[`--qk-md-code-${mode}-hl-code-bg`] = codeBodyHex;
      mdCodeVars[`--qk-md-code-${mode}-hl-header-bg`] = codeHeaderHex;
      mdCodeVars[`--qk-md-code-${mode}-hl-header-text`] = textSecondary;
      mdCodeVars[`--qk-md-code-${mode}-hl-header-copy-stroke`] = textSecondary;
      mdCodeVars[`--qk-md-code-${mode}-hl-scrollbar-thumb-bg`] = isDark ? rgba(textPrimary, 0.24) : rgba(textPrimary, 0.20);
      mdCodeVars[`--qk-md-code-${mode}-base-text-dark`] = textPrimary;
      mdCodeVars[`--qk-md-code-${mode}-code-button-color`] = textSecondary;
      mdCodeVars[`--qk-md-code-${mode}-keyword-color`] = isDark ? '#c792ea' : '#7c3aed';
      mdCodeVars[`--qk-md-code-${mode}-string-color`] = isDark ? '#98e09e' : '#15803d';
      mdCodeVars[`--qk-md-code-${mode}-comment-color`] = textCaption;
      mdCodeVars[`--qk-md-code-${mode}-function-color`] = isDark ? '#82aaff' : '#2563eb';
      mdCodeVars[`--qk-md-code-${mode}-number-color`] = isDark ? '#f7b267' : '#c2410c';
      mdCodeVars[`--qk-md-code-${mode}-class-color`] = isDark ? '#ffcb6b' : '#b45309';
      mdCodeVars[`--qk-md-code-${mode}-operator-color`] = isDark ? '#89ddff' : '#0284c7';
      mdCodeVars[`--qk-md-code-${mode}-attr-color`] = isDark ? '#f0a6ca' : '#be185d';
    }
    Object.assign(tokens, mdCodeVars);

    // 5. Feature-module private tokens (Glow Composer + Workbench + Skills)
    tokens['--chat-input-glow-surface-bg'] = composerRgba;
    tokens['--chat-input-glow-blue-1'] = accent;
    tokens['--chat-input-glow-blue-2'] = secondaryTint;
    tokens['--chat-input-glow-blue-3'] = mix(accent, '#ffffff', 0.55);
    tokens['--chat-input-glow-gray-1'] = isDark ? rgba(accent, 0.35) : rgba('#1a2240', 0.20);
    tokens['--chat-input-glow-gray-2'] = isDark ? rgba(secondaryTint, 0.30) : rgba('#1a2240', 0.14);
    tokens['--workbench-question-background'] = workbenchBubbleHex;
    tokens['--workbench-inline-skill-color'] = isDark ? '#9ec0ff' : secondaryTint;
    tokens['--workbench-inline-plugin-color'] = isDark ? mix(accent, '#ffffff', 0.72) : accent;
    tokens['--workbench-inline-file-color'] = isDark ? '#9ec0ff' : secondaryTint;
    tokens['--workbench-detail-card-surface'] = cardGlassRgba;
    tokens['--tool-call-step-text-color'] = tokens['--ty-text-opacity60'];
    tokens['--expert-suite-background'] = isDark
      ? `linear-gradient(135deg, ${rgba(mix(cardBg, secondaryTint, 0.80), 0.85)} 0%, ${rgba(mix(cardBg, accent, 0.84), 0.74)} 100%)`
      : `linear-gradient(135deg, ${rgba(sidebarBg, 0.92)} 0%, ${rgba(accent, 0.14)} 100%)`;
    tokens['--subscribe-entry-tag-gradient'] = isDark
      ? `linear-gradient(90deg, ${accent}, ${mix(secondaryTint, '#ffffff', 0.65)})`
      : `linear-gradient(90deg, ${accent}, ${secondaryTint})`;

    // 6. AntD runtime CSS variables (protects light-booted React & native Settings window)
    tokens['--ant-color-primary'] = accent;
    tokens['--ant-color-primary-hover'] = accentHover;
    tokens['--ant-color-primary-active'] = accentActive;
    tokens['--ant-color-primary-bg'] = weakenRgba;
    tokens['--ant-color-primary-bg-hover'] = areaRgba;
    tokens['--ant-color-primary-border'] = tokens['--ty-line-border'];
    tokens['--ant-color-bg-base'] = settingSolidHex;
    tokens['--ant-color-bg-layout'] = isDark ? sidebarHex : baseBg;
    tokens['--ant-color-bg-container'] = isDark ? rgba(cardBg, 0.88) : cardBg;
    tokens['--ant-color-bg-elevated'] = popRgba;
    tokens['--ant-color-bg-spotlight'] = tokens['--ty-background-toast'];
    tokens['--ant-color-bg-mask'] = mask50;
    tokens['--ant-color-text'] = textPrimary;
    tokens['--ant-color-text-secondary'] = textSecondary;
    tokens['--ant-color-text-tertiary'] = textCaption;
    tokens['--ant-color-text-quaternary'] = tokens['--ty-text-disabled'];
    tokens['--ant-color-border'] = tokens['--ty-line-border'];
    tokens['--ant-color-border-secondary'] = tokens['--ty-line-parting'];
    tokens['--ant-color-fill'] = optionHoverRgba;
    tokens['--ant-color-fill-secondary'] = trackRgba;
    tokens['--ant-color-fill-tertiary'] = optionRgba;
    tokens['--ant-color-fill-quaternary'] = optionRgba;
    tokens['--ant-control-item-bg-hover'] = hoverRgba;
    tokens['--ant-control-item-bg-active'] = optionOnRgba;
    tokens['--ant-control-outline'] = rgba(accent, 0.24);
    tokens['--ant-box-shadow-secondary'] = tokens['--ty-shadow3'];
    tokens['--ant-tooltip-color'] = '#ffffff';

    // 7. `--quark-style-*` (beats vendor-async-shared.css `!important` rules on citations, Office cards & Settings window)
    const opaqueGray5 = isDark ? mix(settingSolidHex, textPrimary, 0.94) : mix(settingSolidHex, textPrimary, 0.95);
    const opaqueGray10 = isDark ? mix(settingSolidHex, textPrimary, 0.89) : mix(settingSolidHex, textPrimary, 0.90);
    const opaqueGray20 = isDark ? mix(settingSolidHex, textPrimary, 0.82) : mix(settingSolidHex, textPrimary, 0.84);
    const quarkStyleVars = {
      '--quark-style-white-color': settingSolidHex,
      '--quark-style-white-10-color': rgba(cardBg, 0.10),
      '--quark-style-white-20-color': rgba(cardBg, 0.20),
      '--quark-style-white-30-color': rgba(cardBg, 0.30),
      '--quark-style-white-50-color': rgba(cardBg, 0.50),
      '--quark-style-white-60-color': rgba(cardBg, 0.60),
      '--quark-style-white-70-color': rgba(cardBg, 0.70),
      '--quark-style-white-80-color': rgba(cardBg, 0.80),
      '--quark-style-white-90-color': rgba(cardBg, 0.90),
      '--quark-style-white-button-color': composerRgba,
      '--quark-style-white-button-10-color': rgba(composerHex, 0.10),
      '--quark-style-white-button-30-color': rgba(composerHex, 0.30),
      '--quark-style-white-button-50-color': rgba(composerHex, 0.50),
      '--quark-style-white-button-70-color': rgba(composerHex, 0.70),
      '--quark-style-white-button-80-color': rgba(composerHex, 0.80),
      '--quark-style-white-button-90-color': rgba(composerHex, 0.90),
      '--quark-style-ash-50-opaque-color': isDark ? sidebarHex : sidebarBg,
      '--quark-style-ash-color': isDark ? mix(sidebarHex, settingSolidHex, 0.5) : sidebarBg,
      '--quark-style-ash-30-color': rgba(sidebarHex, 0.30),
      '--quark-style-ash-40-color': rgba(sidebarHex, 0.40),
      '--quark-style-ash-50-color': rgba(sidebarHex, 0.50),
      '--quark-style-ash-60-color': rgba(sidebarHex, 0.60),
      '--quark-style-ash-70-color': rgba(sidebarHex, 0.70),
      '--quark-style-ash-80-color': rgba(sidebarHex, 0.80),
      '--quark-style-ash-90-color': rgba(sidebarHex, 0.90),
      '--quark-style-ash-theme-color-color': weakenRgba,
      '--quark-style-gray-color': textPrimary,
      '--quark-style-black-color': textPrimary,
      '--quark-style-gray-90-color': rgba(textPrimary, 0.90),
      '--quark-style-gray-80-color': rgba(textPrimary, 0.82),
      '--quark-style-gray-70-color': textSecondary,
      '--quark-style-gray-60-color': rgba(textPrimary, 0.64),
      '--quark-style-gray-50-color': textCaption,
      '--quark-style-gray-40-color': rgba(textPrimary, 0.44),
      '--quark-style-gray-30-color': rgba(textPrimary, 0.32),
      '--quark-style-gray-20-color': isDark ? rgba(textPrimary, 0.22) : rgba(textPrimary, 0.14),
      '--quark-style-gray-10-color': isDark ? rgba(textPrimary, 0.13) : rgba(textPrimary, 0.085),
      '--quark-style-gray-5-color': optionRgba,
      '--quark-style-gray-5-opaque-color': opaqueGray5,
      '--quark-style-gray-10-opaque-color': opaqueGray10,
      '--quark-style-gray-20-opaque-color': opaqueGray20,
      '--quark-style-theme-color-color': accentText,
      '--quark-style-theme-color-5-color': rgba(accent, 0.06),
      '--quark-style-theme-color-10-color': weakenRgba,
      '--quark-style-theme-color-20-color': areaRgba,
      '--quark-style-theme-color-50-color': rgba(accent, 0.52),
      '--quark-style-sea-blue-color': secondaryText,
      '--quark-style-sea-blue-10-color': rgba(secondaryTint, 0.12),
      '--quark-style-sea-blue-20-color': rgba(secondaryTint, 0.24),
      '--quark-style-sea-blue-50-color': rgba(secondaryTint, 0.52),
      '--quark-style-blue-link-color': secondaryText,
      '--quark-style-chat-blue-color': userMsgRgba,
      '--quark-style-red-color': statusRed,
      '--quark-style-red-10-color': statusRed10,
      '--quark-style-orange-color': statusOrange,
      '--quark-style-orange-10-color': statusOrange10,
      '--quark-style-orange-20-color': statusOrange20,
      '--quark-style-cyan-color': statusCyan,
      '--quark-style-cyan-10-color': statusCyan10,
      '--quark-style-cyan-20-color': statusCyan20
    };

    const derivedVars = {
      '--qw-base-ground': baseBg,
      '--qw-base-glass': baseGlassRgba,
      '--qw-sidebar-rgba': sidebarRgba,
      '--qw-card-rgba': cardGlassRgba,
      '--qw-card-glass-rgba': cardGlassRgba,
      '--qw-input-rgba': composerRgba,
      '--qw-elevated-rgba': elevatedRgba,
      '--qw-pop-rgba': popRgba,
      '--qw-setting-rgba': settingRgba,
      '--qw-setting-solid': settingSolidHex,
      '--qw-user-msg-rgba': userMsgRgba,
      '--qw-accent': accent,
      '--qw-accent-hover': accentHover,
      '--qw-on-accent': inverseInk,
      '--qw-btn-gradient': `linear-gradient(135deg, ${mix(accent, '#ffffff', 0.8)} 0%, ${mix(accent, '#000000', 0.82)} 100%)`,
      '--qw-btn-glow': `0 6px 22px ${rgba(accent, 0.4)}`,
      '--qw-focus-ring': `0 0 0 1px ${rgba(accent, 0.56)}, 0 16px 40px -12px ${rgba(accent, 0.44)}`,
      '--qw-surface-blur': '18px',
      '--qw-radius-card': radius.card,
      '--qw-radius-control': radius.control,
      '--qw-scrim-gradient': buildScrimGradient(baseBg, ground),
      '--qw-scrim-opacity': String(scrimOp)
    };

    const allVarLines = [];
    for (const [k, v] of Object.entries(tokens)) {
      if (
        typeof k === 'string' &&
        DERIVED_TOKEN_KEY_RE.test(k) &&
        v !== undefined &&
        v !== null
      ) {
        const strVal = String(v).trim();
        if (strVal && !UNSAFE_TOKEN_VAL_RE.test(strVal)) {
          allVarLines.push(`  ${k}: ${strVal};`);
        }
      }
    }
    for (const [k, v] of Object.entries(quarkStyleVars)) {
      allVarLines.push(`  ${k}: ${v} !important;`);
    }
    for (const [k, v] of Object.entries(derivedVars)) {
      allVarLines.push(`  ${k}: ${v};`);
    }

    const mdCodeVarLines = Object.entries(mdCodeVars)
      .map(([k, v]) => `  ${k}: ${v};`)
      .join('\n');

    const scopeSelector = [
      `html.qwen-root.qwen-root[${SKIN_ATTR}]`,
      `html.qwen-root.qwen-root[${SKIN_ATTR}][data-theme]`,
      `html.qwen-root[${SKIN_ATTR}]`,
      `html.qwen-root[${SKIN_ATTR}][data-theme]`,
      `.quark-root.quark-root[${SKIN_ATTR}]`,
      `.quark-root[${SKIN_ATTR}]`,
      `html[${SKIN_ATTR}][color-scheme-lock]`,
      `html[${SKIN_ATTR}][data-theme]`,
      `html[${SKIN_ATTR}]`,
      `:root[${SKIN_ATTR}]`
    ].join(',\n');

    return `/* Qwen Skin Studio Runtime Styles — Zero Hash Class Dependency */
${scopeSelector} {
  color-scheme: ${ground};
${allVarLines.join('\n')}
}

/* ==========================================================================
   1. Transparent Outer & Mid-Level Canvas Wrappers (Main Window Only)
   Preserves elevated --ty-background-primary on active tabs, cards & dialogs
   ========================================================================== */
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]),
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) body,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #ice-container,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #root,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #app,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #qianwen-left-panel,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #qw-chat-content,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) .chat-room-outer-wrap,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) .text-area-slot-container,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) .text-area-slot-container::before,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) main,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-pcwork-workspace],
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-pcwork-panel],
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-pcwork-conversation],
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-task-workspace="true"],
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-workbench-chat-column="true"],
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-workbench-messages-shell="true"],
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [${SHELL_ATTR}="canvas"] {
  background: transparent !important;
  background-color: transparent !important;
}

html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [${SHELL_ATTR}="canvas"] {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}

/* Clear deep canvas & disclaimer .bg-primary wrappers inside chat pane without flattening buttons/keycaps/cards */
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #qw-chat-content .bg-primary:not(button):not([role="button"]):not([role="dialog"]):not([role="menu"]):not([role="listbox"]):not([role="tab"]):not(span):not(input):not(article):not([data-chat-input-shell="true"]),
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #qw-chat-content div:has(> [data-qw-chat-input-position="chat"]),
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #qw-chat-content div:has(> div > [data-qw-chat-input-position="chat"]),
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #qianwen-left-panel > .bg-primary,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) main header,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) .workbenchComposerRegion[data-phase="active"] [data-workbench-composer-stack="true"] > div > div:has(> p),
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) .workbenchComposerRegion[data-phase="active"] [data-workbench-composer-stack="true"] > div > div:last-child:not([data-chat-input-shell]) {
  background: transparent !important;
  background-color: transparent !important;
}

/* Remove Workbench top-left 40x48 gradient smudge & Daily chat bottom horizontal gradient bar */
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-task-center-top-bar="true"]::before,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-task-center-top-bar="true"]::after,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-session-switch-surface="chat"] > div::after {
  background: none !important;
  background-image: none !important;
}

/* Keep Qianwen root above backdrop (z-index: 0) without trapping body-level modals */
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #ice-container,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #root,
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) #app {
  position: relative;
  z-index: 1;
}

/* Subtle readability halo for caption/disclaimer text directly over wallpaper (dark & light) */
html[${SKIN_ATTR}][${GROUND_ATTR}="dark"]:not([${SURFACE_ATTR}="settings"]) #qw-chat-content .text-caption,
html[${SKIN_ATTR}][${GROUND_ATTR}="dark"]:not([${SURFACE_ATTR}="settings"]) .workbenchComposerRegion [data-workbench-composer-stack="true"] p {
  text-shadow: 0 1px 8px rgba(5, 8, 22, 0.82);
}

html[${SKIN_ATTR}][${GROUND_ATTR}="light"]:not([${SURFACE_ATTR}="settings"]) #qw-chat-content .text-caption,
html[${SKIN_ATTR}][${GROUND_ATTR}="light"]:not([${SURFACE_ATTR}="settings"]) .workbenchComposerRegion [data-workbench-composer-stack="true"] p {
  text-shadow: 0 1px 6px rgba(255, 255, 255, 0.92);
}

/* Lightweight frosted glass for genuinely sticky scroll bars (e.g. 云空间 / sticky category strips) */
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [${SHELL_ATTR}="sticky"] {
  background-color: ${isDark ? rgba(sidebarHex, 0.56) : rgba(cardBg, 0.74)} !important;
  backdrop-filter: blur(14px) saturate(1.26);
  -webkit-backdrop-filter: blur(14px) saturate(1.26);
  border-bottom: 1px solid var(--ty-line-parting);
}

html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-session-switch-surface="my-space"] [${SHELL_ATTR}="sticky"] {
  border-radius: 12px;
  border: 1px solid var(--ty-line-parting);
}

html[${SKIN_ATTR}] body {
  color: var(--ty-text-primary);
}

/* ==========================================================================
   2. Left Sidebar vs Workbench Right Detail Panel vs Artifact Preview Panel
   ========================================================================== */
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) aside:not([data-artifact-preview-panel]):not([data-snapshot-workbench-detail-panel]):not(.workbenchTaskDetail):not([${SHELL_ATTR}="canvas"]),
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) nav:not(aside nav),
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [${SHELL_ATTR}="sidebar"] {
  background-color: var(--qw-sidebar-rgba) !important;
  backdrop-filter: blur(var(--qw-surface-blur)) saturate(1.32);
  -webkit-backdrop-filter: blur(var(--qw-surface-blur)) saturate(1.32);
}

/* Prevent double-stacked frosted bands on <nav> nested inside left <aside> */
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) aside nav {
  background: transparent !important;
  background-color: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}

html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) aside:not([data-artifact-preview-panel]):not([data-snapshot-workbench-detail-panel]):not(.workbenchTaskDetail):not([${SHELL_ATTR}="canvas"]) {
  border-right: 1px solid var(--ty-line-border);
}

/* Workbench Right Detail Panel (计划 / 使用的技能与连接 / 工作文件):
   Native Qianwen renders a transparent container with floating rounded cards — zero opaque slab! */
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-snapshot-workbench-detail-panel="true"],
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) .workbenchTaskDetail {
  background: transparent !important;
  background-color: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  border: none !important;
  box-shadow: none !important;
}

html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) [data-snapshot-workbench-detail-panel="true"] [data-card],
html[${SKIN_ATTR}]:not([${SURFACE_ATTR}="settings"]) .workbenchTaskDetail [data-card] {
  background-color: var(--qw-card-glass-rgba) !important;
  backdrop-filter: blur(16px) saturate(1.28);
  -webkit-backdrop-filter: blur(16px) saturate(1.28);
  border: 1px solid var(--ty-line-border) !important;
  box-shadow: var(--ty-shadow1);
}

/* Right Artifact Preview Panel: single refined frosted glass layer (prevents triple-stacked opaque slab!) */
html[${SKIN_ATTR}] [data-artifact-preview-panel="true"] {
  background-color: var(--qw-card-glass-rgba) !important;
  border-left: 1px solid var(--ty-line-border);
  backdrop-filter: blur(20px) saturate(1.3);
  -webkit-backdrop-filter: blur(20px) saturate(1.3);
  box-shadow: var(--ty-shadow2);
}

html[${SKIN_ATTR}] [data-artifact-preview-panel="true"] [data-preview-surface="true"],
html[${SKIN_ATTR}] [data-artifact-preview-panel="true"] [data-preview-surface="true"] > div {
  background-color: transparent !important;
}

/* Crisp segmented switch contrast (日常 / 工作) */
html[${SKIN_ATTR}] aside [role="tablist"],
html[${SKIN_ATTR}] [role="tablist"][aria-label="对话模式"] {
  background-color: var(--ty-background-tag);
  border: 1px solid var(--ty-line-parting);
}
html[${SKIN_ATTR}] aside [role="tablist"] [role="tab"][aria-selected="true"],
html[${SKIN_ATTR}] [role="tablist"][aria-label="对话模式"] [role="tab"][aria-selected="true"] {
  background-color: var(--qw-elevated-rgba) !important;
  color: var(--ty-text-primary) !important;
  box-shadow: var(--ty-shadow1);
}

/* ==========================================================================
   3. Composer Shell (Scoped Strictly to [data-chat-input-shell="true"])
   Generic .bg-capsule stays clean so model dropdown rows & Skills 38x24
   "安装" buttons are never polluted with giant composer shadows
   ========================================================================== */
html[${SKIN_ATTR}] [data-chat-input-shell="true"] {
  background-color: var(--qw-input-rgba) !important;
  --chat-input-glow-surface-bg: var(--qw-input-rgba);
  border-color: var(--ty-line-heavier);
  backdrop-filter: blur(var(--qw-surface-blur)) saturate(1.35);
  -webkit-backdrop-filter: blur(var(--qw-surface-blur)) saturate(1.35);
  box-shadow: var(--ty-shadow2), inset 0 1px 0 ${isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(255, 255, 255, 0.78)'};
}

html[${SKIN_ATTR}] [data-chat-input-shell="true"]:focus-within {
  border-color: var(--ty-line-theme);
  box-shadow: var(--qw-focus-ring), inset 0 1px 0 ${isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.90)'};
}

/* Promo & light-gray secondary cards */
html[${SKIN_ATTR}] .bg-light-gray {
  backdrop-filter: blur(14px) saturate(1.24);
  -webkit-backdrop-filter: blur(14px) saturate(1.24);
  border-color: var(--ty-line-border);
}

/* ==========================================================================
   4. Multi-turn Chat Bubbles, Markdown, Code Blocks, Tables & Office Cards
   ========================================================================== */
html[${SKIN_ATTR}] .merged-question-bubble,
html[${SKIN_ATTR}] .question-text-card:not(.merged-question-bubble .question-text-card) {
  border: 1px solid var(--ty-line-capsule);
  backdrop-filter: blur(14px) saturate(1.28);
  -webkit-backdrop-filter: blur(14px) saturate(1.28);
  box-shadow: var(--ty-shadow1);
}

html[${SKIN_ATTR}] .merged-question-bubble .question-text-card,
html[${SKIN_ATTR}] .merged-question-bubble-wrapper .question-text-card {
  border: none !important;
  box-shadow: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  background: transparent !important;
}

html[${SKIN_ATTR}] .answer-common-card {
  color: var(--ty-text-primary);
}

html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown,
html[${SKIN_ATTR}] .markdown-typo-inline #qk-markdown-react.qk-markdown {
  --qw-code-header-bg: ${codeHeaderHex};
  --qw-code-body-bg: ${codeBodyHex};
  --qw-code-collapse-bg: ${codeCollapseHex};
  --qw-code-token-blue: ${isDark ? '#8bb4ff' : '#2f54eb'};
  --code-bg: ${codeBodyHex};
  --ifm-code-background: ${codeBodyHex};
  --ifm-pre-background: ${codeBodyHex};
  --color-inline-code-bg: ${inlineCodeBg};
  --color-inline-code-color: ${inlineCodeColor};
  --qw-inline-code-bg: ${inlineCodeBg};
  --qw-inline-code-color: ${inlineCodeColor};
  --color-border-muted: var(--ty-line-parting);
  --color-overflow-mask-bgi: linear-gradient(90deg, transparent, ${rgba(cardBg, 0.88)});
${mdCodeVarLines}
}

html[${SKIN_ATTR}] .qk-md-code {
  border: 1px solid var(--ty-line-tag);
}

html[${SKIN_ATTR}] #qk-markdown-react #qk-md-code-pre {
  background-color: ${codeBodyHex} !important;
  color: ${textPrimary} !important;
}

html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown .qk-md-hl-language,
html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown .qk-md-code-button {
  color: var(--ty-text-secondary) !important;
}

html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown blockquote {
  background-color: var(--ty-background-option);
  border-left: 3px solid var(--ty-theme-primary);
  border-radius: 0 8px 8px 0;
  color: var(--ty-text-secondary);
  padding: 8px 14px;
}

/* Frosted glass card backing for Markdown tables so rows stay crisp over detailed wallpaper */
html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown .qk-md-table-wrapper,
html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown .qk-md-table-v2 {
  background-color: var(--qw-card-glass-rgba);
  backdrop-filter: blur(14px) saturate(1.24);
  -webkit-backdrop-filter: blur(14px) saturate(1.24);
  border: 1px solid var(--ty-line-border);
  border-radius: 12px;
}

html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown .qk-md-table-wrapper .qk-md-table-v2 {
  background: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  border: none;
  border-radius: 0;
}

html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown table,
html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown th,
html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown td {
  color: var(--ty-text-primary);
  border-color: var(--ty-line-parting);
}

html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown thead th {
  background-color: ${isDark ? rgba(sidebarHex, 0.72) : rgba(sidebarBg, 0.85)};
}

html[${SKIN_ATTR}] #qk-markdown-react.qk-markdown tbody tr:hover {
  background-color: var(--ty-background-option);
}

/* Dark rescue for React light-locked Workbench code blocks */
html[${SKIN_ATTR}][${GROUND_ATTR}="dark"] [data-work-code-block="true"] {
  background-color: ${codeBodyHex} !important;
  color: ${textPrimary} !important;
  border-color: var(--ty-line-border) !important;
}
html[${SKIN_ATTR}][${GROUND_ATTR}="dark"] [data-work-code-block="true"] .linenumber {
  color: ${textCaption} !important;
}

/* Override local hardcoded #3a3d42 on Workbench SVG user bubbles (guaranteed >= 9:1 contrast vs white text).
   Inside dark user bubbles (DIV[data-role="user"] > DIV[data-user-query-block="true"] > DIV[data-question-collapsed]),
   force high-contrast light pastel skill/plugin/file tints on BOTH dark & light skins so inline tags like "浏览器操作"
   never stay #5996ff (dark-blue-on-dark-navy)! */
html[${SKIN_ATTR}] [data-workbench-messages-shell="true"] *,
html[${SKIN_ATTR}] [data-user-query-block="true"],
html[${SKIN_ATTR}] [data-user-query-block="true"] *,
html[${SKIN_ATTR}] [data-role="user"] [data-question-collapsed],
html[${SKIN_ATTR}] [data-role="user"] [data-question-collapsed] *,
html[${SKIN_ATTR}] [data-work-parent-user-item-id],
html[${SKIN_ATTR}] [data-work-parent-user-item-id] * {
  --workbench-question-background: ${workbenchBubbleHex} !important;
}

html[${SKIN_ATTR}] [data-user-query-block="true"],
html[${SKIN_ATTR}] [data-user-query-block="true"] *,
html[${SKIN_ATTR}] [data-role="user"] [data-question-collapsed],
html[${SKIN_ATTR}] [data-role="user"] [data-question-collapsed] * {
  --workbench-inline-skill-color: ${bubbleSkillColor} !important;
  --workbench-inline-plugin-color: ${bubblePluginColor} !important;
  --workbench-inline-file-color: ${bubbleFileColor} !important;
}

/* Dark rescue for inline rgb(255, 255, 255) background Office document attachment cards in chat */
html[${SKIN_ATTR}][${GROUND_ATTR}="dark"] #qw-chat-content [style*="background"][style*="rgb(255, 255, 255)"] {
  background-color: var(--qw-card-glass-rgba) !important;
  background-image: linear-gradient(106deg, ${rgba(secondaryTint, 0.16)} 5%, ${rgba(accent, 0.08)} 52%, transparent 92%) !important;
  border-color: var(--ty-line-border) !important;
  color: var(--ty-text-primary) !important;
}

/* ==========================================================================
   5. Light/Dark Booted Brand Wordmark, Work Hero Asterisk & Loading Icon Rescue
   ========================================================================== */
html[${SKIN_ATTR}][${GROUND_ATTR}="dark"][${ORIG_THEME_ATTR}="light"] aside:not([data-artifact-preview-panel]):not([data-snapshot-workbench-detail-panel]) img[alt="tyIcon"],
html[${SKIN_ATTR}][${GROUND_ATTR}="dark"] img[alt="千问"][src*="fill%3D%22black%22"],
html[${SKIN_ATTR}][${GROUND_ATTR}="dark"] img[alt="千问"][src*="fill=%22black%22"],
html[${SKIN_ATTR}][${GROUND_ATTR}="dark"] img[alt="loading"][src*="O1CN01j4EyXgdcbpD062dM"] {
  filter: invert(1) brightness(1.08);
}

/* Work Home hero dark-charcoal asterisk logo rescue on dark skins (turns black petals crisp white, keeps blue dot) */
html[${SKIN_ATTR}][${GROUND_ATTR}="dark"] [role="status"][aria-label*="工作助理"] img {
  filter: invert(1) hue-rotate(180deg) brightness(1.18);
}

html[${SKIN_ATTR}][${GROUND_ATTR}="light"][${ORIG_THEME_ATTR}="dark"] aside:not([data-artifact-preview-panel]):not([data-snapshot-workbench-detail-panel]) img[alt="tyIcon"] {
  filter: invert(1) brightness(0.18);
}

/* ==========================================================================
   6. Inputs, Dialogs, Menus, Switches, Chrome & Scrollbars
   ========================================================================== */
html[${SKIN_ATTR}] textarea,
html[${SKIN_ATTR}] input,
html[${SKIN_ATTR}] [role="textbox"] {
  color: var(--ty-text-primary);
  caret-color: var(--ty-theme-primary);
}

html[${SKIN_ATTR}] textarea::placeholder,
html[${SKIN_ATTR}] input::placeholder {
  color: var(--ty-text-caption);
}

html[${SKIN_ATTR}] [role="dialog"],
html[${SKIN_ATTR}] [role="alertdialog"],
html[${SKIN_ATTR}] [role="menu"],
html[${SKIN_ATTR}] [role="listbox"],
html[${SKIN_ATTR}] [data-slot="pop-modal-content"],
html[${SKIN_ATTR}] [data-slot="drawer-content"],
html[${SKIN_ATTR}] [data-workbench-composer-panel="true"],
html[${SKIN_ATTR}] .qwtp-panel {
  backdrop-filter: blur(18px) saturate(1.3);
  -webkit-backdrop-filter: blur(18px) saturate(1.3);
}

html[${SKIN_ATTR}] [role="menu"],
html[${SKIN_ATTR}] [role="listbox"],
html[${SKIN_ATTR}] [data-slot="pop-modal-content"],
html[${SKIN_ATTR}] [data-slot="drawer-content"] {
  border-color: var(--ty-line-border);
  box-shadow: var(--ty-shadow3);
}

/* Beat hardcoded #fff !important on AntD overlays across main & settings */
html[${SKIN_ATTR}] .ant-modal-content,
html[${SKIN_ATTR}] .ant-drawer-content,
html[${SKIN_ATTR}] .ant-popover-inner,
html[${SKIN_ATTR}] .ant-dropdown-menu,
html[${SKIN_ATTR}] .ant-select-dropdown {
  background-color: var(--qw-pop-rgba) !important;
  color: var(--ty-text-primary);
  border: 1px solid var(--ty-line-border);
  box-shadow: var(--ty-shadow3);
  backdrop-filter: blur(18px) saturate(1.3);
  -webkit-backdrop-filter: blur(18px) saturate(1.3);
}

html[${SKIN_ATTR}] [data-slot="dialog-overlay"],
html[${SKIN_ATTR}] [data-slot="drawer-overlay"],
html[${SKIN_ATTR}] [data-slot="alert-dialog-overlay"],
html[${SKIN_ATTR}] .ant-modal-mask,
html[${SKIN_ATTR}] .ant-drawer-mask {
  background-color: var(--ty-background-overlay) !important;
}

/* Radix & AntD Toggle Switches (fixes inverted white-track/dark-thumb in Skills Installed tab!) */
html[${SKIN_ATTR}] [data-slot="switch"],
html[${SKIN_ATTR}] [role="switch"] {
  background-color: var(--ty-background-tag) !important;
  border-color: var(--ty-line-capsule);
}

html[${SKIN_ATTR}] [data-slot="switch"][data-state="checked"],
html[${SKIN_ATTR}] [role="switch"][aria-checked="true"],
html[${SKIN_ATTR}] .ant-switch.ant-switch-checked {
  background-color: var(--ty-theme-primary) !important;
  border-color: var(--ty-theme-primary) !important;
}

html[${SKIN_ATTR}] [data-slot="switch"] [data-slot="switch-thumb"],
html[${SKIN_ATTR}] [role="switch"] [data-slot="switch-thumb"] {
  background-color: ${isDark ? textPrimary : '#ffffff'} !important;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.24);
}

html[${SKIN_ATTR}] [data-slot="switch"][data-state="checked"] [data-slot="switch-thumb"],
html[${SKIN_ATTR}] [role="switch"][aria-checked="true"] [data-slot="switch-thumb"],
html[${SKIN_ATTR}] .ant-switch.ant-switch-checked .ant-switch-handle::before {
  background-color: var(--ty-text-on-inverse) !important;
}

/* Segmented controls, Dividers, Tags & Skeleton shimmers */
html[${SKIN_ATTR}] .ant-segmented {
  background-color: var(--ty-background-tag);
  color: var(--ty-text-secondary);
}

html[${SKIN_ATTR}] .ant-segmented-item-selected {
  background-color: var(--qw-elevated-rgba);
  color: var(--ty-text-primary);
  box-shadow: var(--ty-shadow1);
}

html[${SKIN_ATTR}] hr,
html[${SKIN_ATTR}] [role="separator"],
html[${SKIN_ATTR}] .ant-divider {
  border-color: var(--ty-line-divider);
}

html[${SKIN_ATTR}] .ant-tag {
  background-color: var(--ty-background-tag);
  border-color: var(--ty-line-tag);
  color: var(--ty-text-primary);
}

html[${SKIN_ATTR}] .ant-skeleton-title,
html[${SKIN_ATTR}] .ant-skeleton-paragraph > li,
html[${SKIN_ATTR}] .ant-skeleton-avatar,
html[${SKIN_ATTR}] .qk-loading-skeleton-container {
  background-color: var(--ty-background-option);
}

/* Scrollbars (skin-tinted without forcing global dimensions so hidden horizontal scrollers stay hidden) */
html[${SKIN_ATTR}] * {
  scrollbar-color: ${isDark ? rgba(textPrimary, 0.22) : rgba(textPrimary, 0.20)} transparent;
}

html[${SKIN_ATTR}] ::-webkit-scrollbar-track {
  background: transparent;
}

html[${SKIN_ATTR}] ::-webkit-scrollbar-thumb {
  background-color: ${isDark ? rgba(textPrimary, 0.20) : rgba(textPrimary, 0.18)};
  border-radius: 999px;
}

html[${SKIN_ATTR}] ::-webkit-scrollbar-thumb:hover {
  background-color: ${isDark ? rgba(accent, 0.48) : rgba(accent, 0.42)};
}

/* Text Selection & Accessible Keyboard Focus Ring */
html[${SKIN_ATTR}] ::selection {
  background-color: ${rgba(accent, isDark ? 0.34 : 0.26)};
  color: var(--ty-text-primary);
}

html[${SKIN_ATTR}] :is(button, a, [role="button"], [role="tab"], [role="menuitem"], input):focus-visible {
  outline: 2px solid ${rgba(accent, 0.65)};
  outline-offset: 2px;
}

html[${SKIN_ATTR}] [data-chat-input-shell="true"] :is(textarea, [role="textbox"]):focus-visible {
  outline: none;
}

/* ==========================================================================
   7. Standalone Native Settings Window (chrome://qianwen-settings/)
   Uses --quark-style-* + Ant Design controls (no .qwen-root / no wallpaper)
   ========================================================================== */
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"],
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] body {
  background: ${settingSolidHex} !important;
  background-color: ${settingSolidHex} !important;
  color: var(--ty-text-primary) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select-selector,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-btn,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-input,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-input-affix-wrapper {
  background-color: ${optionRgba} !important;
  border-color: var(--ty-line-border) !important;
  color: var(--ty-text-primary) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select *,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select-selection-item,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select-content,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select-arrow,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-btn > span {
  color: var(--ty-text-primary) !important;
  -webkit-text-fill-color: var(--ty-text-primary) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select-dropdown {
  background-color: ${popHex} !important;
  border: 1px solid var(--ty-line-border) !important;
  color: var(--ty-text-primary) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select-item {
  color: var(--ty-text-primary) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select-item-option-selected,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-select-item-option-active {
  background-color: ${optionHoverRgba} !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-switch {
  background-color: ${isDark ? rgba(textPrimary, 0.22) : rgba(textPrimary, 0.18)} !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-switch.ant-switch-checked {
  background-color: var(--ty-theme-primary) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-switch.ant-switch-checked .ant-switch-handle::before {
  background-color: var(--ty-text-on-inverse) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-checkbox-inner,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-radio-inner {
  background-color: transparent !important;
  border-color: var(--ty-line-heavier) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-checkbox-checked .ant-checkbox-inner,
html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-radio-checked .ant-radio-inner {
  background-color: var(--ty-theme-primary) !important;
  border-color: var(--ty-theme-primary) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-checkbox-checked .ant-checkbox-inner::after {
  border-color: var(--ty-text-on-inverse) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-tabs-tab {
  color: var(--ty-text-secondary) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-tabs-tab-active .ant-tabs-tab-btn {
  color: var(--ty-text-theme) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-tabs-ink-bar {
  background-color: var(--ty-theme-primary) !important;
}

html[${SKIN_ATTR}][${SURFACE_ATTR}="settings"] .ant-tooltip-inner {
  background-color: var(--ty-background-toast) !important;
  color: #ffffff !important;
}
`;
  }

  /* ---------------- Upgrade-Resilient Shell Scanner ---------------- */

  function isSolidShellColor(rgbaArr) {
    if (!rgbaArr) return false;
    const [r, g, b, a] = rgbaArr;
    if (a < 0.45) return false;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const spread = max - min;

    // Qianwen light solids: #ffffff, #f7f7f9, #f5f6f8, #f4f5f7, #fafafa
    if (r >= 234 && g >= 234 && b >= 234 && spread <= 18) {
      return true;
    }
    // Qianwen dark solids: #222222, #111112, #141416, #18181b, #000000, #1f1f24, #2c2c2c, #34343a
    if (r <= 58 && g <= 58 && b <= 66 && spread <= 24) {
      return true;
    }
    // Also match ALL derived surface ladder colors of the active skin if painted on a canvas shell
    if (activeSkin && activeSkin.tokens) {
      const ladder = deriveSurfaceLadder(activeSkin, activeSkin.tokens);
      const candidates = [
        activeSkin.tokens['--ty-background-base'],
        activeSkin.tokens['--ty-color-bg-base'],
        activeSkin.tokens['--ty-background-primary'],
        activeSkin.tokens['--ty-background-pc-sidebar'],
        ladder.baseBg,
        ladder.sidebarHex,
        ladder.promoHex,
        ladder.answerHex,
        ladder.cardBg,
        ladder.composerHex,
        ladder.elevatedHex,
        ladder.menuHex,
        ladder.popHex,
        ladder.settingSolidHex
      ];
      for (const hex of candidates) {
        const ref = parseColorToRgb(hex);
        if (
          ref &&
          Math.abs(r - ref[0]) <= 28 &&
          Math.abs(g - ref[1]) <= 28 &&
          Math.abs(b - ref[2]) <= 28
        ) {
          return true;
        }
      }
    }
    return false;
  }

  function isSkippedShellNode(el) {
    if (!el || el.nodeType !== 1) return true;
    const tag = el.tagName;
    if (
      tag === 'SCRIPT' ||
      tag === 'STYLE' ||
      tag === 'LINK' ||
      tag === 'SVG' ||
      tag === 'CANVAS' ||
      tag === 'IMG' ||
      tag === 'VIDEO' ||
      tag === 'IFRAME' ||
      tag === 'PRE' ||
      tag === 'CODE' ||
      tag === 'BUTTON' ||
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'FORM' ||
      tag === 'ARTICLE' ||
      tag === 'TABLE'
    ) {
      return true;
    }
    if (
      el.hasAttribute('data-qw-portal') ||
      el.hasAttribute('data-card') ||
      el.hasAttribute('data-artifact-preview-panel') ||
      el.hasAttribute('data-workbench-composer-panel') ||
      el.hasAttribute('data-workbench-fullscreen-composer') ||
      el.hasAttribute('data-chat-input-shell') ||
      el.hasAttribute('data-work-code-block') ||
      el.hasAttribute('data-workbench-personal-board') ||
      el.hasAttribute('data-workbench-template-preview')
    ) {
      return true;
    }
    if (el.id === 'qk-markdown-react') return true;
    const slot = el.getAttribute('data-slot');
    if (slot === 'pop-modal-content' || slot === 'drawer-content' || slot === 'switch' || slot === 'switch-thumb') {
      return true;
    }
    if (
      el.classList &&
      (el.classList.contains('qwtp-panel') ||
        el.classList.contains('qwtp-content') ||
        el.classList.contains('rn-right-navigator') ||
        el.classList.contains('question-text-card') ||
        el.classList.contains('merged-question-bubble'))
    ) {
      return true;
    }
    const role = el.getAttribute('role');
    if (
      role === 'dialog' ||
      role === 'alertdialog' ||
      role === 'menu' ||
      role === 'listbox' ||
      role === 'tooltip' ||
      role === 'textbox' ||
      role === 'tablist' ||
      role === 'tab' ||
      role === 'switch'
    ) {
      return true;
    }
    if (el.getAttribute('aria-modal') === 'true') return true;
    return false;
  }

  function clearShellLayers() {
    for (const el of taggedShells) {
      try {
        el.removeAttribute(SHELL_ATTR);
      } catch (_) {
        // Ignore detached elements.
      }
    }
    taggedShells.clear();
    if (typeof document !== 'undefined') {
      try {
        const residual = document.querySelectorAll(`[${SHELL_ATTR}]`);
        for (let i = 0; i < residual.length; i++) {
          residual[i].removeAttribute(SHELL_ATTR);
        }
      } catch (_) {}
    }
  }

  function softenOpaqueShells() {
    if (
      typeof document === 'undefined' ||
      typeof window === 'undefined' ||
      !activeSkin ||
      isSettingsSurface()
    ) {
      return 0;
    }
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const rootNode =
      document.getElementById('ice-container') ||
      document.getElementById('root') ||
      document.getElementById('app') ||
      document.body;
    if (!rootNode) return 0;

    // Direct structural container scan (zero depth cap, zero BFS node starvation!)
    // Skips inside sidebars, chat input shells, markdown, code blocks, artifact panels, detail cards, and modals.
    const SKIP_ANCESTOR_SEL =
      'nav, [data-qw-portal], [data-card], [data-chat-input-shell], [data-artifact-preview-panel], ' +
      '[data-snapshot-workbench-detail-panel], [data-workbench-composer-panel], [data-workbench-fullscreen-composer], ' +
      '[data-work-code-block], [data-workbench-personal-board], [data-workbench-template-preview], #qk-markdown-react, ' +
      '[data-slot="pop-modal-content"], [data-slot="drawer-content"], .qwtp-panel, .rn-right-navigator, ' +
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tablist"]';

    const nextTagged = new Set();
    const candidates = rootNode.querySelectorAll('div, section, header, main, aside');

    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (isSkippedShellNode(el)) continue;
      if (el.closest(SKIP_ANCESTOR_SEL)) continue;
      // Never soften descendants inside any <aside>, while still allowing a right-docked <aside> container itself to be inspected
      if (el.parentElement && el.parentElement.closest('aside')) continue;

      const rect = el.getBoundingClientRect();
      // Fast geometric filter BEFORE getComputedStyle (keeps scan < 1ms across the entire page)
      if (rect.height < 24) continue;
      const isLeftCandidate =
        rect.left <= 36 &&
        rect.width >= 160 &&
        rect.width <= Math.max(360, vw * 0.34) &&
        rect.height >= vh * 0.62;
      const isRightPanelCandidate =
        rect.right >= vw - 48 &&
        rect.left >= vw * 0.42 &&
        rect.width >= 200 &&
        rect.width <= vw * 0.52 &&
        rect.height >= vh * 0.48;
      const isWideCandidate = rect.width >= Math.max(260, vw * 0.30);
      if (!isLeftCandidate && !isRightPanelCandidate && !isWideCandidate) continue;
      // Left-docked <aside> is already styled by the sidebar CSS rule
      if (el.tagName === 'ASIDE' && isLeftCandidate) continue;

      const cs = window.getComputedStyle(el);
      const pos = cs.position;
      const z = parseInt(cs.zIndex, 10);
      const br = parseFloat(cs.borderRadius) || 0;
      const isDockedEdgePanel =
        (isLeftCandidate || isRightPanelCandidate) &&
        rect.height >= vh * 0.72 &&
        br < 12 &&
        cs.boxShadow === 'none';
      const isFloatingPopup =
        !isDockedEdgePanel &&
        (pos === 'fixed' || pos === 'absolute') &&
        !Number.isNaN(z) &&
        z > 20 &&
        rect.width < vw * 0.9;
      if (isFloatingPopup) continue;

      // Preserve existing layer tag on subsequent scans (once tagged "canvas", its own computed bg is now transparent!)
      const existingLayer = el.getAttribute(SHELL_ATTR);
      if (existingLayer === 'canvas' || existingLayer === 'sticky' || existingLayer === 'sidebar') {
        nextTagged.add(el);
        continue;
      }

      const hasBgImage = cs.backgroundImage && cs.backgroundImage !== 'none';
      if (hasBgImage) continue;

      const bgColor = parseColorWithAlpha(cs.backgroundColor);
      if (!isSolidShellColor(bgColor)) continue;

      const isTall = rect.height >= vh * 0.62;

      if (isLeftCandidate && el.tagName !== 'MAIN') {
        el.setAttribute(SHELL_ATTR, 'sidebar');
        nextTagged.add(el);
        continue;
      }

      // Docked right-side structural panel (non-rounded, non-dialog/artifact) -> transparent canvas
      if (isRightPanelCandidate && br < 12) {
        el.setAttribute(SHELL_ATTR, 'canvas');
        nextTagged.add(el);
        continue;
      }

      // Direct/near wrapper hugging [data-chat-input-shell="true"] inside Daily (#qw-chat-content)
      const isInputOuterWrapper =
        rect.width >= vw * 0.35 &&
        rect.height >= 56 &&
        rect.height <= 240 &&
        !!el.closest('#qw-chat-content') &&
        !!el.querySelector('[data-chat-input-shell="true"], [data-qw-chat-input-position="chat"]');

      const isStickyHeader =
        pos === 'sticky' &&
        rect.width >= vw * 0.38 &&
        rect.height >= 24 &&
        rect.height <= 180;

      // Non-sticky static floating top bars (e.g. Skills Plaza / Connectors top bar at y=54)
      const isTopHeaderBar =
        rect.top <= 104 &&
        rect.width >= vw * 0.35 &&
        rect.height >= 28 &&
        rect.height <= 144 &&
        br < 10;

      const isWideCanvas =
        isInputOuterWrapper ||
        isStickyHeader ||
        isTopHeaderBar ||
        (br < 12 &&
          ((isTall && rect.width >= Math.max(260, vw * 0.30)) ||
            (rect.width >= vw * 0.50 && rect.height >= Math.min(vh * 0.28, 220))));

      if (isWideCanvas) {
        // Preserve lightweight frosted glass ONLY on sticky/fixed headers where cards scroll underneath
        const layerType = isStickyHeader || (isTopHeaderBar && (pos === 'sticky' || pos === 'fixed'))
          ? 'sticky'
          : 'canvas';
        el.setAttribute(SHELL_ATTR, layerType);
        nextTagged.add(el);
      }
    }

    // Remove stale tags ONLY on visible/detached elements; preserve tags on hidden inactive tabs (zero flicker on switch back!)
    for (const prev of taggedShells) {
      if (!nextTagged.has(prev)) {
        try {
          if (prev.isConnected) {
            const r = prev.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) {
              nextTagged.add(prev);
              continue;
            }
          }
          prev.removeAttribute(SHELL_ATTR);
        } catch (_) {}
      }
    }
    taggedShells.clear();
    for (const el of nextTagged) {
      taggedShells.add(el);
    }
    return taggedShells.size;
  }

  function scheduleShellScan(delayMs = 160) {
    if (!activeSkin || isSettingsSurface()) return;
    if (shellTimer) clearTimeout(shellTimer);
    shellTimer = setTimeout(() => {
      shellTimer = 0;
      softenOpaqueShells();
    }, delayMs);
  }

  function scheduleInteractionScan() {
    scheduleShellScan(100);
    if (shellFollowupTimer) clearTimeout(shellFollowupTimer);
    shellFollowupTimer = setTimeout(() => {
      shellFollowupTimer = 0;
      softenOpaqueShells();
    }, 460);
  }

  function enforceThemeAttrs() {
    if (!activeSkin || typeof document === 'undefined') return;
    const ground = activeSkin.baseGround === 'light' ? 'light' : 'dark';
    const html = document.documentElement;
    if (html) {
      if (html.getAttribute('data-theme') !== ground) html.setAttribute('data-theme', ground);
      if (html.getAttribute('data-theme-actual') !== ground) html.setAttribute('data-theme-actual', ground);
      if (html.getAttribute('color-scheme-lock') !== ground) html.setAttribute('color-scheme-lock', ground);
    }
    const quark = document.querySelector('.quark-root');
    if (quark && quark.getAttribute('data-theme') !== ground) {
      quark.setAttribute('data-theme', ground);
    }
  }

  function startThemeAttrObserver() {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    const html = document.documentElement;
    if (!html || themeAttrObserver) return;
    themeAttrObserver = new MutationObserver(mutations => {
      if (!activeSkin) return;
      // Qianwen's new-tab renderer also observes these attributes. Writing from both
      // observers in the same microtask checkpoint can starve rendering and CDP.
      if (!themeAttrTimer && Date.now() - lastThemeRepair > 500) {
        themeAttrTimer = setTimeout(() => {
          themeAttrTimer = 0;
          lastThemeRepair = Date.now();
          enforceThemeAttrs();
        }, 100);
      }
      for (const m of mutations) {
        if (m.attributeName === 'data-active-surface') {
          scheduleInteractionScan();
          break;
        }
      }
    });
    themeAttrObserver.observe(html, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-theme-actual', 'color-scheme-lock', 'data-active-surface']
    });
  }

  function stopThemeAttrObserver() {
    clearTimeout(themeAttrTimer);
    themeAttrTimer = 0;
    lastThemeRepair = 0;
    if (themeAttrObserver) {
      themeAttrObserver.disconnect();
      themeAttrObserver = null;
    }
  }

  function startShellObserver() {
    if (isSettingsSurface()) return;
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    if (!shellObserver && document.body) {
      shellObserver = new MutationObserver(mutations => {
        for (const m of mutations) {
          if (m.type === 'childList' && (m.addedNodes.length || m.removedNodes.length)) {
            scheduleShellScan();
            return;
          }
        }
      });
      shellObserver.observe(document.body, { childList: true, subtree: true });
    }
    if (typeof window !== 'undefined') {
      if (!resizeHandler) {
        resizeHandler = () => scheduleShellScan();
        window.addEventListener('resize', resizeHandler, { passive: true });
      }
      if (!clickScanHandler) {
        clickScanHandler = () => scheduleInteractionScan();
        window.addEventListener('click', clickScanHandler, { capture: true, passive: true });
      }
      if (!navScanHandler) {
        navScanHandler = () => scheduleInteractionScan();
        window.addEventListener('popstate', navScanHandler, { passive: true });
        window.addEventListener('hashchange', navScanHandler, { passive: true });
      }
    }
  }

  function stopShellObserver() {
    if (shellTimer) {
      clearTimeout(shellTimer);
      shellTimer = 0;
    }
    if (shellFollowupTimer) {
      clearTimeout(shellFollowupTimer);
      shellFollowupTimer = 0;
    }
    if (shellObserver) {
      shellObserver.disconnect();
      shellObserver = null;
    }
    if (typeof window !== 'undefined') {
      if (resizeHandler) {
        window.removeEventListener('resize', resizeHandler);
        resizeHandler = null;
      }
      if (clickScanHandler) {
        window.removeEventListener('click', clickScanHandler, { capture: true });
        clickScanHandler = null;
      }
      if (navScanHandler) {
        window.removeEventListener('popstate', navScanHandler);
        window.removeEventListener('hashchange', navScanHandler);
        navScanHandler = null;
      }
    }
  }

  /* ---------------- Public API ---------------- */

  function ensureStyleElement() {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      style.setAttribute('data-qw-portal', 'style');
      (document.head || document.documentElement).appendChild(style);
    }
    return style;
  }

  function apply(skin, tuning) {
    if (typeof document === 'undefined') return;
    if (!skin || skin.id === 'native' || skin.isNative) {
      clear();
      return;
    }

    saveOriginalThemeOnce();
    activeSkin = skin;
    activeTuning = tuning || skin.defaults || {};

    const ground = skin.baseGround === 'light' ? 'light' : 'dark';
    const settingsMode = isSettingsSurface();
    const html = document.documentElement;
    if (html) {
      html.setAttribute('data-theme', ground);
      html.setAttribute('data-theme-actual', ground);
      html.setAttribute('color-scheme-lock', ground);
      html.setAttribute(SKIN_ATTR, skin.id);
      html.setAttribute(GROUND_ATTR, ground);
      html.setAttribute(ORIG_THEME_ATTR, origBootGround);
      html.setAttribute(SURFACE_ATTR, settingsMode ? 'settings' : 'main');
    }
    const quark = document.querySelector('.quark-root');
    if (quark) {
      quark.setAttribute('data-theme', ground);
      quark.setAttribute(SKIN_ATTR, skin.id);
      quark.setAttribute(GROUND_ATTR, ground);
    }

    const style = ensureStyleElement();
    style.textContent = buildRuntimeCss(skin, activeTuning);
    startThemeAttrObserver();

    if (!settingsMode) {
      // Run shell scanner immediately and keep watching SPA transitions (debounced to avoid slider storms).
      softenOpaqueShells();
      scheduleShellScan(500);
      if (shellFollowupTimer) clearTimeout(shellFollowupTimer);
      shellFollowupTimer = setTimeout(() => {
        shellFollowupTimer = 0;
        enforceThemeAttrs();
        softenOpaqueShells();
      }, 1600);
      startShellObserver();
    } else {
      stopShellObserver();
      clearShellLayers();
    }
  }

  function clear() {
    activeSkin = null;
    activeTuning = null;
    stopThemeAttrObserver();
    stopShellObserver();
    clearShellLayers();
    if (typeof document !== 'undefined') {
      const style = document.getElementById(STYLE_ID);
      if (style && style.parentNode) {
        style.parentNode.removeChild(style);
      }
    }
    restoreOriginalTheme();
  }

  root.__QWEN_SKIN_TOKEN_ENGINE__ = {
    STYLE_ID,
    apply,
    clear,
    softenOpaqueShells,
    computeContrast,
    colorUtils: {
      hexToRgb,
      rgbToHex,
      rgba,
      mix,
      relativeLuminance,
      contrastRatio,
      pickInverseText
    }
  };
})(globalThis);

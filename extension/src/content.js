/* ==========================================================================
   Qwen Skin Studio · Content Script Orchestrator (content.js)
   --------------------------------------------------------------------------
   Responsibilities:
   1. Honor emergency URL kill switch (`?qw-skin=off`)
   2. Load bundled skin catalog from `skins/index.json` (with built-in fallback)
   3. Expose `globalThis.__QWEN_SKIN_RUNTIME__` matching docs/PLUGIN_CONTRACT.md
   4. Apply semantic tokens + Shadow DOM visual backdrop + interactive effects
   5. Mount `__QWEN_SKIN_SETTINGS_PANEL__` & `__QWEN_SKIN_SETTINGS_HOOK__`
   6. Play fullscreen intro on boot according to `introFrequency`
   7. Listen for MV3 messages (`QW_OPEN_SETTINGS`, `QW_PLAY_INTRO`,
      `QW_SETTINGS_CHANGED`, `QW_GET_STATE`), storage changes, `⌘⇧K`, and `⌘⇧0`
   ========================================================================== */
(function (root) {
  'use strict';

  // Prevent duplicate initialization.
  if (root.__QWEN_SKIN_RUNTIME__) return;

  // Desktop-only guard: only inject inside Qianwen Desktop CDP mode (disable web-browser injection).
  if (!root.__QWEN_SKIN_CDP_MODE__) return;

  // Safe kill switch: appending `?qw-skin=off` bypasses all skin injection cleanly.
  function hasKillSwitch() {
    try {
      if (typeof location === 'undefined') return false;
      const search = String(location.search || '');
      if (search.includes('qw-skin=off')) return true;
      const params = new URLSearchParams(search);
      return params.get('qw-skin') === 'off';
    } catch (_) {
      return false;
    }
  }

  if (hasKillSwitch()) {
    return;
  }

  const STORAGE = root.__QWEN_SKIN_STORAGE__;
  const TOKEN_ENGINE = root.__QWEN_SKIN_TOKEN_ENGINE__;
  const BACKDROP = root.__QWEN_SKIN_BACKDROP__;
  const SKIN_PACK = root.__QWEN_SKIN_PACK__;
  const CUSTOM_STORE = root.__QWEN_SKIN_CUSTOM_STORE__;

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

  const SETTINGS_SURFACE = isSettingsSurface();

  /* ---------------- Bundled Fallback Catalog ---------------- */

  const NATIVE_SKIN = Object.freeze({
    schemaVersion: 1,
    id: 'native',
    order: 999,
    isNative: true,
    name: '原版千问',
    subtitle: '官方默认界面',
    badge: '原版',
    baseGround: 'light',
    description: '关闭换肤效果，100% 恢复千问原生界面与配色。',
    assets: {},
    intro: null,
    defaults: {
      wpOpacity: 0,
      wpBlur: 0,
      surfaceOpacity: 1,
      scrimOpacity: 0,
      wpPosX: 50,
      radiusStyle: 'soft',
      mascotMode: 'none',
      mascotOpacity: 0,
      particles: false,
      clickEffects: false,
      parallax: false
    },
    particleTheme: null,
    tokens: {
      '--ty-theme-primary': '#426eff',
      '--ty-color-primary': '#426eff',
      '--ty-background-base': '#ffffff',
      '--ty-background-pc-sidebar': '#f5f6f8',
      '--ty-background-card': '#ffffff',
      '--ty-background-input': '#ffffff',
      '--ty-text-primary': '#1f2329',
      '--ty-text-secondary': '#555b66',
      '--ty-text-caption': '#8e95a3',
      '--ty-text-on-inverse': '#ffffff'
    },
    accentPresets: ['#426eff'],
    mascotLines: []
  });

  const FALLBACK_SKIN_01 = {
    schemaVersion: 1,
    id: 'porcelain-starlight',
    order: 1,
    name: '青花星穹',
    subtitle: '蓝金国风 · 暗色旗舰',
    badge: '首套主打',
    baseGround: 'dark',
    description:
      '深靛青花星穹 × 鎏金折扇微光，左侧星夜柔和承托文字，千问大小姐优雅执扇陪伴右侧。',
    assets: {
      wallpaper: 'skins/01-porcelain-starlight/assets/wallpaper.jpg',
      introPortrait: 'skins/01-porcelain-starlight/assets/intro-portrait.png',
      mascotChibi: 'skins/01-porcelain-starlight/assets/mascot-chibi.png',
      mascotFullbody: 'skins/01-porcelain-starlight/assets/mascot-fullbody.png'
    },
    intro: {
      style: 'porcelain-starlight',
      kicker: 'LADY QWEN · PORCELAIN STARLIGHT',
      title: '青花星穹 · 执扇启卷',
      line: '「千问大小姐已就位，今天想一起完成什么大作呢？」'
    },
    defaults: {
      wpOpacity: 0.86,
      wpBlur: 0,
      surfaceOpacity: 0.8,
      scrimOpacity: 0.72,
      wpPosX: 82,
      radiusStyle: 'soft',
      mascotMode: 'none',
      mascotOpacity: 0.9,
      particles: true,
      clickEffects: true,
      parallax: true
    },
    particleTheme: {
      type: 'stardust',
      colors: ['#e5b969', '#8eb4ff', '#ffffff'],
      count: 32
    },
    tokens: {
      '--ty-theme-primary': '#e5b969',
      '--ty-color-primary': '#e5b969',
      '--ty-text-theme': '#e5b969',
      '--ty-text-link': '#7ba3ff',
      '--ty-background-base': '#0e1224',
      '--ty-color-bg-base': '#0e1224',
      '--ty-background-primary': '#0e1224',
      '--ty-background-pc-sidebar': '#090c1a',
      '--ty-background-card': '#161e3d',
      '--ty-background-answer-card': '#161e3d',
      '--ty-background-input': '#141c3a',
      '--ty-background-pop': '#151d3a',
      '--ty-background-capsule': '#1a2346',
      '--ty-background-setting': '#11162c',
      '--ty-background-user-query': '#222d5a',
      '--ty-background-button': '#e5b969',
      '--ty-background-button-hover': '#f0ca7f',
      '--ty-background-black-button': '#e5b969',
      '--ty-text-primary': '#f4f6ff',
      '--ty-text-line-base': '#f4f6ff',
      '--ty-color-text-line': '#f4f6ff',
      '--ty-text-secondary': '#c4cee8',
      '--ty-text-caption': '#94a2c7',
      '--ty-text-on-inverse': '#101426',
      '--ty-line-border': 'rgba(229, 185, 105, 0.24)',
      '--ty-line-heavier': 'rgba(229, 185, 105, 0.44)',
      '--ty-line-theme': 'rgba(229, 185, 105, 0.72)',
      '--ty-background-option-on': 'rgba(229, 185, 105, 0.16)',
      '--ty-background-tag': 'rgba(229, 185, 105, 0.16)',
      '--ty-background-hover': 'rgba(123, 163, 255, 0.12)'
    },
    accentPresets: ['#e5b969', '#7ba3ff', '#9c8cff', '#5cd6d0', '#f4a27e'],
    mascotLines: [
      '星穹已点亮，需要大小姐帮你写代码吗？',
      '放心交给我吧，千问帮我，事半功倍～',
      '按 ⌘⇧K 可以随时打开皮肤与开场动画设置哦 ✨'
    ]
  };

  /* ---------------- Runtime State ---------------- */

  let builtinSkins = [FALLBACK_SKIN_01];
  let customSkins = CUSTOM_STORE && !SETTINGS_SURFACE ? CUSTOM_STORE.loadCustomSkinsSync() : [];
  let externalActiveSkin = (SETTINGS_SURFACE && root.__QWEN_SKIN_EXTERNAL_ACTIVE__) || null;
  let catalog = [...builtinSkins, ...customSkins, NATIVE_SKIN];
  let defaultSkinId = 'porcelain-starlight';

  function rebuildCatalog() {
    const merged = [...builtinSkins, ...customSkins];
    if (externalActiveSkin && externalActiveSkin.id && !merged.some(s => s.id === externalActiveSkin.id)) {
      merged.push(externalActiveSkin);
    }
    catalog = [...merged, NATIVE_SKIN];
  }
  rebuildCatalog();
  let settings = STORAGE ? STORAGE.loadSettingsSync() : {
    enabled: true,
    activeSkinId: 'porcelain-starlight',
    introEnabled: true,
    introFrequency: 'session',
    clickEffects: true,
    particlesEnabled: true,
    parallaxEnabled: true,
    motionWallpaperEnabled: true,
    showEntryButton: true,
    perSkinOverrides: {}
  };
  let settingsPanelOpen = false;
  const listeners = new Set();

  /* ---------------- Helpers ---------------- */

  function resolveAssetUrl(path) {
    if (!path || typeof path !== 'string') return '';
    const trimmed = path.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('idb:')) {
      if (CUSTOM_STORE && typeof CUSTOM_STORE.getCachedAssetUrl === 'function') {
        return CUSTOM_STORE.getCachedAssetUrl(trimmed) || '';
      }
      return '';
    }
    if (/^(https?:|data:|blob:|chrome-extension:|moz-extension:)/i.test(trimmed)) {
      return trimmed;
    }
    const clean = trimmed.replace(/^\.?\//, '');
    if (
      root.__QWEN_SKIN_DATA_URIS__ &&
      typeof root.__QWEN_SKIN_DATA_URIS__[clean] === 'string' &&
      root.__QWEN_SKIN_DATA_URIS__[clean]
    ) {
      return root.__QWEN_SKIN_DATA_URIS__[clean];
    }
    if (typeof root.__QWEN_SKIN_ASSET_BASE__ === 'string' && root.__QWEN_SKIN_ASSET_BASE__) {
      return root.__QWEN_SKIN_ASSET_BASE__.replace(/\/+$/, '') + '/' + clean;
    }
    try {
      if (
        typeof chrome !== 'undefined' &&
        chrome &&
        chrome.runtime &&
        typeof chrome.runtime.getURL === 'function'
      ) {
        return chrome.runtime.getURL(clean);
      }
    } catch (_) {
      // Fall back to relative path in non-extension preview/test environments.
    }
    return clean;
  }

  // Video slots (assets.wallpaperVideo / introVideo) never fall back to a network URL: in desktop CDP mode they only
  // resolve through the media chunk's blob: map (posters stay on screen until it arrives, or forever if it never does).
  function resolveMediaUrl(path) {
    if (!path || typeof path !== 'string') return '';
    const trimmed = path.trim();
    if (!trimmed || trimmed.startsWith('idb:')) return '';
    if (/^blob:/i.test(trimmed)) return trimmed;
    const clean = trimmed.replace(/^\.?\//, '');
    if (root.__QWEN_SKIN_CDP_MODE__) {
      const M = root.__QWEN_SKIN_MEDIA__;
      const url = M && M.urls ? M.urls[clean] : '';
      return typeof url === 'string' ? url : '';
    }
    try {
      if (typeof chrome !== 'undefined' && chrome && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
        return chrome.runtime.getURL(clean);
      }
    } catch (_) {}
    return '';
  }

  function releaseMediaRegistry() {
    const M = root.__QWEN_SKIN_MEDIA__;
    try {
      if (M && typeof M.revokeAll === 'function') M.revokeAll();
      else if (M && M.urls) for (const k of Object.keys(M.urls)) URL.revokeObjectURL(M.urls[k]);
    } catch (_) {}
    try { delete root.__QWEN_SKIN_MEDIA__; } catch (_) { root.__QWEN_SKIN_MEDIA__ = undefined; }
  }

  if (BACKDROP && typeof BACKDROP.setMediaResolver === 'function') {
    BACKDROP.setMediaResolver(resolveMediaUrl);
  }
  if (!SETTINGS_SURFACE && typeof root.addEventListener === 'function') {
    root.addEventListener('qw-skin-media-ready', () => {
      if (BACKDROP && typeof BACKDROP.refreshMotion === 'function') BACKDROP.refreshMotion();
    });
  }

  function cloneSettings(s) {
    return STORAGE ? STORAGE.normalizeSettings(s) : JSON.parse(JSON.stringify(s));
  }

  function findSkinById(skinId) {
    if (!skinId) return null;
    return catalog.find(item => item.id === skinId) || null;
  }

  function getActiveSkin() {
    if (!settings.enabled || settings.activeSkinId === 'native') {
      return NATIVE_SKIN;
    }
    return findSkinById(settings.activeSkinId) || findSkinById(defaultSkinId) || catalog[0] || NATIVE_SKIN;
  }

  function getEffectiveTuning(skinOrId) {
    const skin = typeof skinOrId === 'string' ? findSkinById(skinOrId) : skinOrId;
    if (!skin) {
      return {
        wpOpacity: 0.86,
        wpBlur: 0,
        surfaceOpacity: 0.8,
        scrimOpacity: 0.72,
        wpPosX: 82,
        radiusStyle: 'soft',
        mascotMode: 'none',
        mascotOpacity: 0.9,
        accent: '#e5b969'
      };
    }
    const defaults = skin.defaults || {};
    const defaultAccent = (skin.tokens && skin.tokens['--ty-theme-primary']) || '#e5b969';
    const override = (settings.perSkinOverrides && settings.perSkinOverrides[skin.id]) || {};
    return {
      ...defaults,
      accent: defaultAccent,
      ...override
    };
  }

  function notifySubscribers() {
    const snapshot = {
      settings: cloneSettings(settings),
      activeSkin: getActiveSkin(),
      catalog: catalog.slice()
    };
    for (const fn of listeners) {
      try {
        fn(snapshot);
      } catch (_) {
        // Isolate listener errors so one faulty UI hook never breaks runtime.
      }
    }
  }

  function applyCurrentState() {
    const activeSkin = getActiveSkin();
    if (!settings.enabled || !activeSkin || activeSkin.id === 'native' || activeSkin.isNative) {
      if (TOKEN_ENGINE) TOKEN_ENGINE.clear();
      if (BACKDROP && !SETTINGS_SURFACE) BACKDROP.disable();
      return;
    }
    const tuning = getEffectiveTuning(activeSkin);
    if (TOKEN_ENGINE) TOKEN_ENGINE.apply(activeSkin, tuning);
    if (BACKDROP && !SETTINGS_SURFACE) BACKDROP.apply(activeSkin, tuning, settings, resolveAssetUrl);
  }

  function showToast(message) {
    if (typeof document === 'undefined' || !message) return;
    const hostId = 'qw-skin-toast-host';
    let host = document.getElementById(hostId);
    if (!host) {
      host = document.createElement('div');
      host.id = hostId;
      host.setAttribute('data-qw-portal', 'toast');
      host.style.cssText =
        'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;';
      (document.documentElement || document.body).appendChild(host);
    }
    if (typeof host.attachShadow !== 'function' && !host.shadowRoot) return;
    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        .qw-toast {
          padding: 10px 16px;
          border-radius: 999px;
          background: rgba(14, 18, 36, 0.94);
          color: #f4f6ff;
          border: 1px solid rgba(229, 185, 105, 0.42);
          box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
          font: 500 13px/1.4 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
          backdrop-filter: blur(14px);
          animation: qw-toast-in 0.24s cubic-bezier(.16,1,.3,1);
          white-space: nowrap;
        }
        @keyframes qw-toast-in {
          from { opacity: 0; transform: translateY(8px) scale(0.96); }
          to { opacity: 1; transform: none; }
        }
      </style>
      <div class="qw-toast" role="status"></div>
    `;
    shadow.querySelector('.qw-toast').textContent = message;
    clearTimeout(host._qwTimer);
    host._qwTimer = setTimeout(() => {
      if (host && host.parentNode) host.parentNode.removeChild(host);
    }, 3200);
  }

  /* ---------------- Catalog Loader ---------------- */

  async function loadCatalog() {
    try {
      let data = root.__QWEN_SKIN_CATALOG__ || null;
      if (!data) {
        const url = resolveAssetUrl('skins/index.json');
        if (!url) return catalog;
        const resp = await fetch(url);
        if (!resp.ok) return catalog;
        data = await resp.json();
      }
      if (data && Array.isArray(data.skins) && data.skins.length > 0) {
        const bundled = data.skins
          .filter(s => s && s.id && s.id !== 'native')
          .sort((a, b) => (a.order || 99) - (b.order || 99));
        if (bundled.length > 0) {
          defaultSkinId = data.defaultSkinId || bundled[0].id;
          builtinSkins = bundled;
          rebuildCatalog();
        }
      }
    } catch (_) {
      // Retain built-in fallback catalog seamlessly.
    }
    return catalog;
  }

  /* ---------------- Panel Control Wrappers ---------------- */

  function getSettingsPanel() {
    return root.__QWEN_SKIN_SETTINGS_PANEL__ || null;
  }

  function openSettings() {
    const panel = getSettingsPanel();
    settingsPanelOpen = true;
    if (panel && typeof panel.open === 'function') {
      panel.open();
    }
  }

  function closeSettings() {
    const panel = getSettingsPanel();
    settingsPanelOpen = false;
    if (panel && typeof panel.close === 'function') {
      panel.close();
    }
  }

  function toggleSettings() {
    const panel = getSettingsPanel();
    if (panel && typeof panel.toggle === 'function') {
      settingsPanelOpen = !settingsPanelOpen;
      panel.toggle();
      return;
    }
    if (settingsPanelOpen) {
      closeSettings();
    } else {
      openSettings();
    }
  }

  /* ---------------- Public Runtime API (PLUGIN_CONTRACT.md) ---------------- */

  const runtime = {
    getCatalog() {
      return catalog.slice();
    },

    getSettings() {
      return cloneSettings(settings);
    },

    getActiveSkin() {
      return getActiveSkin();
    },

    getEffectiveTuning(skin) {
      return getEffectiveTuning(skin);
    },

    async updateSettings(partial) {
      const patch = partial && typeof partial === 'object' ? partial : {};
      const merged = {
        ...settings,
        ...patch,
        perSkinOverrides:
          patch.perSkinOverrides !== undefined
            ? patch.perSkinOverrides
            : settings.perSkinOverrides
      };
      settings = STORAGE ? await STORAGE.saveSettings(merged) : cloneSettings(merged);
      applyCurrentState();
      notifySubscribers();
      return cloneSettings(settings);
    },

    async setSkinOverride(skinId, key, value) {
      if (!skinId || !key) return cloneSettings(settings);
      const nextOverrides = { ...(settings.perSkinOverrides || {}) };
      nextOverrides[skinId] = {
        ...(nextOverrides[skinId] || {}),
        [key]: value
      };
      return runtime.updateSettings({ perSkinOverrides: nextOverrides });
    },

    async resetSkinOverrides(skinId) {
      if (!skinId) return cloneSettings(settings);
      const nextOverrides = { ...(settings.perSkinOverrides || {}) };
      delete nextOverrides[skinId];
      return runtime.updateSettings({ perSkinOverrides: nextOverrides });
    },

    playIntro(skinId) {
      if (skinId === 'native') return;
      let target = skinId ? findSkinById(skinId) : getActiveSkin();
      if (!target || target.id === 'native') {
        if (skinId) return;
        target = catalog.find(s => !s.isNative && s.intro) || null;
      }
      if (!target || !BACKDROP) return;
      if (!target.intro) {
        const hasAnyPortrait =
          target.assets &&
          (target.assets.wallpaper || target.assets.introPortrait || target.assets.mascotFullbody || target.assets.mascotChibi);
        if (!hasAnyPortrait) {
          showToast('当前自定义皮肤没有壁纸或立绘素材，无法播放开场演出（打包 wallpaper.jpg 即可体验）');
          return;
        }
        target = {
          ...target,
          intro: {
            style: target.baseGround === 'light' ? 'milktea' : 'porcelain',
            kicker: `QWEN SKIN · ${String(target.id || 'CUSTOM').toUpperCase()}`,
            title: target.name || '自定义皮肤',
            line: `「${target.name || '专属皮肤'} 已就绪，开始今天的创作吧！」`
          }
        };
      }
      closeSettings();
      BACKDROP.playIntro(target, resolveAssetUrl);
    },

    openSettings,
    closeSettings,
    toggleSettings,

    async emergencyDisable() {
      closeSettings();
      if (BACKDROP) BACKDROP.stopIntro();
      await runtime.updateSettings({ enabled: false });
      if (TOKEN_ENGINE) TOKEN_ENGINE.clear();
      if (BACKDROP) BACKDROP.disable();
      showToast('已一键回退原版千问（按 ⌘⇧K 可随时重新开启皮肤）');
    },

    async teardownFromPage(options = {}) {
      const purgeData = !!options.purgeData;
      closeSettings();
      if (BACKDROP) {
        if (typeof BACKDROP.stopIntro === 'function') BACKDROP.stopIntro();
        if (typeof BACKDROP.disable === 'function') BACKDROP.disable();
      }
      if (TOKEN_ENGINE && typeof TOKEN_ENGINE.clear === 'function') {
        TOKEN_ENGINE.clear();
      }
      releaseMediaRegistry();
      const hook = root.__QWEN_SKIN_SETTINGS_HOOK__;
      if (hook && typeof hook.destroy === 'function') {
        try { hook.destroy(); } catch (_) {}
      }

      if (purgeData) {
        if (CUSTOM_STORE && typeof CUSTOM_STORE.purgeAllCustomSkins === 'function') {
          const res = await CUSTOM_STORE.purgeAllCustomSkins().catch(() => null);
          if (
            res &&
            Array.isArray(res.revokedUrls) &&
            res.revokedUrls.length &&
            root.IntroEngine &&
            typeof root.IntroEngine.evictUrls === 'function'
          ) {
            root.IntroEngine.evictUrls(res.revokedUrls);
          }
        }
        customSkins = [];
        rebuildCatalog();
        try {
          if (typeof localStorage !== 'undefined') {
            for (const k of [
              'qw-skin-settings-v1',
              'qw-skin-custom-meta-v1',
              'qw-skin-intro-daily-v1',
              'qw-skin-entry-top-v1',
              'qwSkinEntryBottomPx'
            ]) {
              localStorage.removeItem(k);
            }
            // Desktop (CDP) only: ask the resident daemon to remove files + autostart. It reads this flag through the
            // hidden same-origin desktop-pages target, consumes it, then uninstalls everything.
            if (options.requestUninstall && root.__QWEN_SKIN_CDP_MODE__) {
              localStorage.setItem('qw-skin-uninstall-request-v1', String(Date.now()));
            }
          }
        } catch (_) {}
        try {
          if (typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.local) {
            chrome.storage.local.remove('qwSkinSettingsV1');
          }
        } catch (_) {}
      }

      if (typeof document !== 'undefined') {
        for (const id of [
          'qw-skin-runtime-style',
          'qw-skin-backdrop-host',
          'qw-skin-fx-host',
          'qw-skin-mascot-host',
          'qw-skin-entry-host',
          'qw-skin-settings-host',
          'qw-skin-intro-host',
          'qw-skin-toast-host'
        ]) {
          try {
            const el = document.getElementById(id);
            if (el && el.parentNode) el.parentNode.removeChild(el);
          } catch (_) {}
        }
      }

      if (options.showNotice) {
        showToast(options.requestUninstall && root.__QWEN_SKIN_CDP_MODE__
          ? '正在彻底卸载：皮肤文件与自动换肤守护会在几秒内全部删除，千问保持原版'
          : '已卸除当前页皮肤并清空本地缓存（如需彻底删除文件请运行一键卸载脚本）');
      }
      return { ok: true, purged: purgeData };
    },

    subscribe(listener) {
      if (typeof listener !== 'function') return function noop() {};
      listeners.add(listener);
      return function unsubscribe() {
        listeners.delete(listener);
      };
    },

    computeContrast(skin, tuning) {
      const targetSkin = typeof skin === 'string' ? findSkinById(skin) : skin || getActiveSkin();
      const targetTuning = tuning || getEffectiveTuning(targetSkin);
      if (TOKEN_ENGINE && typeof TOKEN_ENGINE.computeContrast === 'function') {
        return TOKEN_ENGINE.computeContrast(targetSkin, targetTuning);
      }
      return { primary: 12, secondary: 7, button: 7 };
    },

    exportSkinJson(skinId) {
      const target =
        (skinId ? findSkinById(skinId) : getActiveSkin()) ||
        catalog.find(s => !s.isNative) ||
        FALLBACK_SKIN_01;
      const tuning = getEffectiveTuning(target);
      const accent = tuning.accent || (target.tokens && target.tokens['--ty-theme-primary']) || '#e5b969';
      const inverseInk =
        TOKEN_ENGINE && TOKEN_ENGINE.colorUtils
          ? TOKEN_ENGINE.colorUtils.pickInverseText(accent)
          : '#101426';

      const payload = {
        schemaVersion: target.schemaVersion || 1,
        id: target.id,
        order: target.order || 1,
        name: target.name,
        subtitle: target.subtitle,
        badge: target.badge,
        baseGround: target.baseGround || 'dark',
        description: target.description || '',
        // Strip internal idb:/bundled paths so exported standalone skin.json can always be re-imported cleanly
        assets: {},
        intro: target.intro ? { ...target.intro } : null,
        defaults: {
          ...(target.defaults || {}),
          wpOpacity: tuning.wpOpacity,
          wpBlur: tuning.wpBlur,
          surfaceOpacity: tuning.surfaceOpacity,
          scrimOpacity: tuning.scrimOpacity,
          wpPosX: tuning.wpPosX,
          radiusStyle: tuning.radiusStyle,
          mascotMode: tuning.mascotMode,
          mascotOpacity: tuning.mascotOpacity,
          particles: settings.particlesEnabled,
          clickEffects: settings.clickEffects,
          parallax: settings.parallaxEnabled
        },
        particleTheme: target.particleTheme ? { ...target.particleTheme } : null,
        tokens: {
          ...(target.tokens || {}),
          '--ty-theme-primary': accent,
          '--ty-color-primary': accent,
          '--ty-background-button': accent,
          '--ty-text-on-inverse': inverseInk
        },
        accentPresets: Array.isArray(target.accentPresets) ? target.accentPresets.slice() : [accent],
        mascotLines: Array.isArray(target.mascotLines) ? target.mascotLines.slice() : []
      };
      return JSON.stringify(payload, null, 2);
    },

    resolveAssetUrl,

    getAuthoringPrompt(locale = 'zh') {
      if (SKIN_PACK && typeof SKIN_PACK.buildExternalSkinAuthoringPrompt === 'function') {
        return SKIN_PACK.buildExternalSkinAuthoringPrompt(locale);
      }
      return '';
    },

    async inspectSkinPack(input, filename = '') {
      if (!SKIN_PACK || typeof SKIN_PACK.inspectSkinPack !== 'function') {
        throw new Error('皮肤包解析模块未加载');
      }
      return SKIN_PACK.inspectSkinPack(input, filename);
    },

    async importSkinPack(inspectedOrInput, options = {}) {
      if (!SKIN_PACK || !CUSTOM_STORE) {
        throw new Error('自定义皮肤包存储模块未加载');
      }
      const isPreInspected = !!(inspectedOrInput && inspectedOrInput.manifest && inspectedOrInput.contrast);
      const inspected = isPreInspected
        ? inspectedOrInput
        : await SKIN_PACK.inspectSkinPack(inspectedOrInput, options.filename || '');

      try {
        const reservedIds = [...builtinSkins.map(s => s.id), 'native', 'native-light'];
        const saved = await CUSTOM_STORE.saveInspectedPack(inspected, {
          name: options.name,
          reservedIds
        });

        customSkins = [...customSkins.filter(s => s.id !== saved.id), saved];
        rebuildCatalog();

        if (options.activate !== false) {
          await runtime.updateSettings({ enabled: true, activeSkinId: saved.id });
        } else {
          notifySubscribers();
        }
        return saved;
      } finally {
        if (!isPreInspected && inspected && inspected.previewWallpaperUrl) {
          try {
            URL.revokeObjectURL(inspected.previewWallpaperUrl);
          } catch (_) {}
        }
      }
    },

    async deleteCustomSkin(skinId) {
      if (!skinId || !CUSTOM_STORE) return false;
      const target = customSkins.find(s => s.id === skinId);
      if (!target) return false;
      const delRes = await CUSTOM_STORE.deleteCustomSkin(skinId);
      if (
        delRes &&
        Array.isArray(delRes.revokedUrls) &&
        delRes.revokedUrls.length &&
        root.IntroEngine &&
        typeof root.IntroEngine.evictUrls === 'function'
      ) {
        root.IntroEngine.evictUrls(delRes.revokedUrls);
      }
      customSkins = customSkins.filter(s => s.id !== skinId);
      rebuildCatalog();

      const nextOverrides = { ...(settings.perSkinOverrides || {}) };
      delete nextOverrides[skinId];
      if (settings.activeSkinId === skinId) {
        await runtime.updateSettings({
          activeSkinId: defaultSkinId,
          perSkinOverrides: nextOverrides
        });
      } else {
        await runtime.updateSettings({ perSkinOverrides: nextOverrides });
      }
      return true;
    },

    async exportSkinPackZip(skinId) {
      if (!SKIN_PACK || typeof SKIN_PACK.exportSkinToZip !== 'function') {
        throw new Error('皮肤包导出模块未加载');
      }
      const target = (skinId ? findSkinById(skinId) : getActiveSkin()) || builtinSkins[0] || FALLBACK_SKIN_01;
      const tuning = getEffectiveTuning(target);
      const accent = tuning.accent || (target.tokens && target.tokens['--ty-theme-primary']) || '#e5b969';
      const inverseInk =
        TOKEN_ENGINE && TOKEN_ENGINE.colorUtils
          ? TOKEN_ENGINE.colorUtils.pickInverseText(accent)
          : '#101426';

      const tunedSkin = {
        ...target,
        defaults: {
          ...(target.defaults || {}),
          wpOpacity: tuning.wpOpacity,
          wpBlur: tuning.wpBlur,
          surfaceOpacity: tuning.surfaceOpacity,
          scrimOpacity: tuning.scrimOpacity,
          wpPosX: tuning.wpPosX,
          radiusStyle: tuning.radiusStyle,
          mascotMode: tuning.mascotMode,
          mascotOpacity: tuning.mascotOpacity,
          particles: settings.particlesEnabled,
          clickEffects: settings.clickEffects,
          parallax: settings.parallaxEnabled
        },
        tokens: {
          ...(target.tokens || {}),
          '--ty-theme-primary': accent,
          '--ty-color-primary': accent,
          '--ty-background-button': accent,
          '--ty-background-black-button': accent,
          '--ty-text-on-inverse': inverseInk
        }
      };

      return SKIN_PACK.exportSkinToZip(
        tunedSkin,
        resolveAssetUrl,
        CUSTOM_STORE ? CUSTOM_STORE.getAssetBlob : null
      );
    },

    applyExternalSettings(nextRaw, nextCustomActive) {
      if (nextCustomActive !== undefined) {
        externalActiveSkin = nextCustomActive || null;
        rebuildCatalog();
      }
      applyExternalSettings(nextRaw);
    },
    isSettingsSurface() {
      return SETTINGS_SURFACE;
    }
  };

  root.__QWEN_SKIN_RUNTIME__ = runtime;

  /* ---------------- External Sync, Messages & Shortcuts ---------------- */

  function applyExternalSettings(nextRaw) {
    settings = STORAGE ? STORAGE.normalizeSettings(nextRaw) : cloneSettings(nextRaw);
    if (
      !SETTINGS_SURFACE &&
      CUSTOM_STORE &&
      typeof CUSTOM_STORE.loadAllCustomSkins === 'function' &&
      settings.activeSkinId &&
      settings.activeSkinId !== 'native' &&
      !findSkinById(settings.activeSkinId)
    ) {
      CUSTOM_STORE.loadAllCustomSkins()
        .then(loaded => {
          customSkins = Array.isArray(loaded) ? loaded : [];
          rebuildCatalog();
          applyCurrentState();
          notifySubscribers();
        })
        .catch(() => {
          applyCurrentState();
          notifySubscribers();
        });
      return;
    }
    applyCurrentState();
    notifySubscribers();
  }

  // Cross-tab custom skin catalog sync via localStorage mirror event
  if (!SETTINGS_SURFACE && typeof window !== 'undefined' && CUSTOM_STORE && CUSTOM_STORE.MIRROR_KEY) {
    window.addEventListener('storage', e => {
      if (!e || e.key !== CUSTOM_STORE.MIRROR_KEY) return;
      CUSTOM_STORE.loadAllCustomSkins()
        .then(loaded => {
          customSkins = Array.isArray(loaded) ? loaded : [];
          rebuildCatalog();
          applyCurrentState();
          notifySubscribers();
        })
        .catch(() => {});
    });
  }

  if (STORAGE && typeof STORAGE.onStorageChanged === 'function') {
    STORAGE.onStorageChanged(nextSettings => {
      applyExternalSettings(nextSettings);
    });
  }

  if (typeof chrome !== 'undefined' && chrome && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== 'object') return false;
      switch (message.type) {
        case 'QW_OPEN_SETTINGS':
          runtime.openSettings();
          sendResponse({ ok: true });
          return false;
        case 'QW_TOGGLE_SETTINGS':
          runtime.toggleSettings();
          sendResponse({ ok: true });
          return false;
        case 'QW_PLAY_INTRO':
          runtime.playIntro(message.skinId);
          sendResponse({ ok: true });
          return false;
        case 'QW_SETTINGS_CHANGED':
          if (message.settings) {
            applyExternalSettings(message.settings);
            sendResponse({ ok: true });
            return false;
          }
          if (STORAGE) {
            STORAGE.loadSettings().then(loaded => {
              applyExternalSettings(loaded);
              sendResponse({ ok: true });
            });
            return true;
          }
          sendResponse({ ok: true });
          return false;
        case 'QW_GET_STATE': {
          const active = getActiveSkin();
          sendResponse({
            ok: true,
            settings: runtime.getSettings(),
            activeSkin: active
              ? {
                  id: active.id,
                  order: active.order,
                  name: active.name,
                  subtitle: active.subtitle,
                  badge: active.badge,
                  isNative: !!active.isNative
                }
              : null
          });
          return false;
        }
        default:
          return false;
      }
    });
  }

  // Global keyboard shortcuts (single authoritative handler):
  // ⌘⇧K / Ctrl+Shift+K (toggle settings), ⌘⇧0 / Ctrl+Shift+0 (emergency disable)
  // Skipped on standalone chrome://qianwen-settings/ window to avoid desyncing from main window.
  if (!SETTINGS_SURFACE && typeof window !== 'undefined') {
    window.addEventListener(
      'keydown',
      e => {
        if (e.defaultPrevented) return;
        if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return;
        const key = String(e.key || '').toLowerCase();
        const code = String(e.code || '');
        if (key === 'k' || code === 'KeyK') {
          e.preventDefault();
          e.stopImmediatePropagation();
          runtime.toggleSettings();
        } else if (key === '0' || key === ')' || code === 'Digit0') {
          e.preventDefault();
          e.stopImmediatePropagation();
          runtime.emergencyDisable();
        }
      },
      true
    );
  }

  /* ---------------- Boot Sequence ---------------- */

  function mountUiModules() {
    if (SETTINGS_SURFACE) return;

    const panel = root.__QWEN_SKIN_SETTINGS_PANEL__;
    if (panel) {
      if (typeof panel.mount === 'function') panel.mount(runtime);
      else if (typeof panel.init === 'function') panel.init(runtime);
    }

    const hook = root.__QWEN_SKIN_SETTINGS_HOOK__;
    if (hook) {
      if (typeof hook.mount === 'function') hook.mount(runtime);
      else if (typeof hook.init === 'function') hook.init(runtime);
    }
  }

  async function boot() {
    if (root.__QWEN_SKIN_INITIAL_SETTINGS__ && typeof root.__QWEN_SKIN_INITIAL_SETTINGS__ === 'object') {
      settings = STORAGE
        ? STORAGE.normalizeSettings(root.__QWEN_SKIN_INITIAL_SETTINGS__)
        : cloneSettings(root.__QWEN_SKIN_INITIAL_SETTINGS__);
    }

    // Immediate zero-latency pass from localStorage mirror (anti-FOUC)
    applyCurrentState();

    // Load bundled catalog + IndexedDB custom skins + authoritative settings
    const [, loadedCustom, loadedSettings] = await Promise.all([
      loadCatalog(),
      !SETTINGS_SURFACE && CUSTOM_STORE ? CUSTOM_STORE.loadAllCustomSkins() : Promise.resolve([]),
      root.__QWEN_SKIN_INITIAL_SETTINGS__ && SETTINGS_SURFACE
        ? Promise.resolve(settings)
        : STORAGE
          ? STORAGE.loadSettings()
          : Promise.resolve(settings)
    ]);

    if (!SETTINGS_SURFACE && Array.isArray(loadedCustom)) {
      customSkins = loadedCustom;
      rebuildCatalog();
    }

    settings = loadedSettings;

    // Validate activeSkinId against loaded catalog
    if (!settings.activeSkinId || (settings.activeSkinId !== 'native' && !findSkinById(settings.activeSkinId))) {
      settings.activeSkinId = defaultSkinId;
    }

    applyCurrentState();
    mountUiModules();
    notifySubscribers();

    // Trigger fullscreen intro if eligible on boot (never inside standalone Settings window)
    const activeSkin = getActiveSkin();
    if (
      !SETTINGS_SURFACE &&
      STORAGE &&
      STORAGE.shouldPlayIntroOnBoot(settings) &&
      activeSkin &&
      !activeSkin.isNative &&
      activeSkin.intro
    ) {
      STORAGE.markIntroPlayed(settings);
      runtime.playIntro(activeSkin.id);
    }
  }

  if (typeof document !== 'undefined' && document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        boot();
      },
      { once: true }
    );
  } else {
    boot();
  }
})(globalThis);

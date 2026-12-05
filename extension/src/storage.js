/* ==========================================================================
   Qwen Skin Studio · Persistence & Intro Frequency Storage (storage.js)
   --------------------------------------------------------------------------
   Exposes `globalThis.__QWEN_SKIN_STORAGE__`:
   - `DEFAULT_SETTINGS`
   - `normalizeSettings(raw)`
   - `loadSettingsSync()`  -> instant localStorage mirror read (anti-FOUC)
   - `loadSettings()`      -> async chrome.storage.local read + mirror sync
   - `saveSettings(next)`  -> writes chrome.storage.local + localStorage mirror
   - `shouldPlayIntroOnBoot(settings)` -> 'session' | 'daily' | 'always'
   - `markIntroPlayed(settings)`
   - `onStorageChanged(cb)` -> live cross-tab / popup sync listener
   ========================================================================== */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'qwSkinSettings';
  const MIRROR_KEY = 'qw-skin-settings-v1';
  const INTRO_SESSION_KEY = 'qw-skin-intro-played-session-v1';
  const INTRO_DAILY_KEY = 'qw-skin-intro-played-date-v1';
  const VALID_FREQUENCIES = new Set(['session', 'daily', 'always']);

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    // '' = follow the bundled catalog's defaultSkinId (first skin by `order`)
    activeSkinId: '',
    introEnabled: true,
    introFrequency: 'session',
    clickEffects: true,
    particlesEnabled: true,
    parallaxEnabled: true,
    // looping background video + intro clip on skins that ship them (posters are used when off)
    motionWallpaperEnabled: true,
    showEntryButton: true,
    perSkinOverrides: {}
  });

  function cloneOverrides(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [skinId, ov] of Object.entries(raw)) {
      if (ov && typeof ov === 'object' && !Array.isArray(ov)) {
        out[skinId] = { ...ov };
      }
    }
    return out;
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
      activeSkinId:
        typeof src.activeSkinId === 'string' && src.activeSkinId.trim()
          ? src.activeSkinId.trim()
          : DEFAULT_SETTINGS.activeSkinId,
      introEnabled:
        typeof src.introEnabled === 'boolean' ? src.introEnabled : DEFAULT_SETTINGS.introEnabled,
      introFrequency: VALID_FREQUENCIES.has(src.introFrequency)
        ? src.introFrequency
        : DEFAULT_SETTINGS.introFrequency,
      clickEffects:
        typeof src.clickEffects === 'boolean' ? src.clickEffects : DEFAULT_SETTINGS.clickEffects,
      particlesEnabled:
        typeof src.particlesEnabled === 'boolean'
          ? src.particlesEnabled
          : DEFAULT_SETTINGS.particlesEnabled,
      parallaxEnabled:
        typeof src.parallaxEnabled === 'boolean'
          ? src.parallaxEnabled
          : DEFAULT_SETTINGS.parallaxEnabled,
      motionWallpaperEnabled:
        typeof src.motionWallpaperEnabled === 'boolean'
          ? src.motionWallpaperEnabled
          : DEFAULT_SETTINGS.motionWallpaperEnabled,
      showEntryButton:
        typeof src.showEntryButton === 'boolean'
          ? src.showEntryButton
          : DEFAULT_SETTINGS.showEntryButton,
      perSkinOverrides: cloneOverrides(src.perSkinOverrides)
    };
  }

  function hasChromeStorage() {
    try {
      return !!(
        typeof chrome !== 'undefined' &&
        chrome &&
        chrome.storage &&
        chrome.storage.local &&
        typeof chrome.storage.local.get === 'function'
      );
    } catch (_) {
      return false;
    }
  }

  function readMirror() {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(MIRROR_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function writeMirror(settings) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(MIRROR_KEY, JSON.stringify(settings));
    } catch (_) {
      // Ignore quota / private-mode errors.
    }
  }

  function loadSettingsSync() {
    return normalizeSettings(readMirror());
  }

  function loadSettings() {
    return new Promise(resolve => {
      const fallback = normalizeSettings(readMirror());
      if (!hasChromeStorage()) {
        resolve(fallback);
        return;
      }
      try {
        chrome.storage.local.get(STORAGE_KEY, result => {
          if (chrome.runtime && chrome.runtime.lastError) {
            resolve(fallback);
            return;
          }
          const stored = result && result[STORAGE_KEY];
          const normalized = stored ? normalizeSettings(stored) : fallback;
          writeMirror(normalized);
          resolve(normalized);
        });
      } catch (_) {
        resolve(fallback);
      }
    });
  }

  function saveSettings(settings) {
    const normalized = normalizeSettings(settings);
    writeMirror(normalized);

    return new Promise(resolve => {
      if (!hasChromeStorage()) {
        resolve(normalized);
        return;
      }
      try {
        chrome.storage.local.set({ [STORAGE_KEY]: normalized }, () => {
          // Swallow transient extension context invalidation errors cleanly.
          resolve(normalized);
        });
      } catch (_) {
        resolve(normalized);
      }
    });
  }

  function getTodayKey() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function shouldPlayIntroOnBoot(settings) {
    const s = normalizeSettings(settings);
    if (!s.enabled || !s.introEnabled) return false;
    if (!s.activeSkinId || s.activeSkinId === 'native') return false;

    if (s.introFrequency === 'always') {
      return true;
    }

    if (s.introFrequency === 'daily') {
      try {
        if (typeof localStorage === 'undefined') return true;
        return localStorage.getItem(INTRO_DAILY_KEY) !== getTodayKey();
      } catch (_) {
        return false;
      }
    }

    // Default: 'session' (once per Qianwen launch / browser tab session)
    try {
      if (typeof sessionStorage === 'undefined') return true;
      return !sessionStorage.getItem(INTRO_SESSION_KEY);
    } catch (_) {
      return false;
    }
  }

  function markIntroPlayed(settings) {
    const s = settings ? normalizeSettings(settings) : null;
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(INTRO_SESSION_KEY, '1');
      }
    } catch (_) {
      // Ignore storage access errors.
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(INTRO_DAILY_KEY, getTodayKey());
      }
    } catch (_) {
      // Ignore storage access errors.
    }
    return s;
  }

  function onStorageChanged(callback) {
    if (typeof callback !== 'function') {
      return function noop() {};
    }

    const unsubs = [];

    if (typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.onChanged) {
      const listener = (changes, areaName) => {
        if (areaName !== 'local' || !changes || !changes[STORAGE_KEY]) return;
        const nextRaw = changes[STORAGE_KEY].newValue;
        if (!nextRaw) return;
        const normalized = normalizeSettings(nextRaw);
        writeMirror(normalized);
        callback(normalized);
      };
      try {
        chrome.storage.onChanged.addListener(listener);
        unsubs.push(() => {
          try {
            chrome.storage.onChanged.removeListener(listener);
          } catch (_) {}
        });
      } catch (_) {}
    } else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      // CDP desktop / standalone mode: sync settings across same-origin tabs via localStorage mirror
      const onWinStorage = e => {
        if (!e || e.key !== MIRROR_KEY || !e.newValue) return;
        try {
          const parsed = JSON.parse(e.newValue);
          if (parsed && typeof parsed === 'object') {
            callback(normalizeSettings(parsed));
          }
        } catch (_) {}
      };
      window.addEventListener('storage', onWinStorage);
      unsubs.push(() => {
        try {
          window.removeEventListener('storage', onWinStorage);
        } catch (_) {}
      });
    }

    return function unsubscribe() {
      for (const fn of unsubs) fn();
    };
  }

  root.__QWEN_SKIN_STORAGE__ = {
    STORAGE_KEY,
    MIRROR_KEY,
    DEFAULT_SETTINGS,
    normalizeSettings,
    loadSettingsSync,
    loadSettings,
    saveSettings,
    shouldPlayIntroOnBoot,
    markIntroPlayed,
    onStorageChanged
  };
})(globalThis);

/* ==========================================================================
   Qwen Skin Studio · Popup Controller (popup.js)
   --------------------------------------------------------------------------
   Reads/writes `chrome.storage.local["qwSkinSettings"]`, displays active
   skin metadata from `skins/index.json`, and forwards commands to the active
   Qianwen tab via `background.js`.
   ========================================================================== */
(function () {
  'use strict';

  const STORAGE_KEY = 'qwSkinSettings';

  const DEFAULT_SETTINGS = {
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

  const FALLBACK_SKINS = [
    {
      id: 'porcelain-starlight',
      order: 1,
      name: '青花星穹',
      subtitle: '蓝金国风 · 暗色旗舰'
    }
  ];

  let settings = { ...DEFAULT_SETTINGS };
  let catalog = FALLBACK_SKINS.slice();
  let noticeTimer = 0;

  const $ = id => document.getElementById(id);

  function showNotice(text, isWarn = false) {
    const el = $('notice');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-warn', !!isWarn);
    el.classList.add('show');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function formatSkinLabel(skin) {
    if (!skin || skin.id === 'native') return '原版千问';
    const num = skin.order ? String(skin.order).padStart(2, '0') + ' ' : '';
    return `${num}${skin.name || skin.id}`;
  }

  let liveActiveSkin = null;

  function render() {
    const banner = $('skinBanner');
    const statusLabel = $('statusLabel');
    const nameEl = $('activeSkinName');
    const subEl = $('activeSkinSubtitle');

    const isNative = !settings.enabled || settings.activeSkinId === 'native';
    const active = isNative
      ? null
      : (liveActiveSkin && liveActiveSkin.id === settings.activeSkinId ? liveActiveSkin : null) ||
        catalog.find(s => s.id === settings.activeSkinId) ||
        catalog[0] ||
        FALLBACK_SKINS[0];

    banner.classList.toggle('is-native', isNative);
    statusLabel.textContent = isNative ? '已回退原版' : '当前启用皮肤';
    nameEl.textContent = isNative ? '原版千问' : formatSkinLabel(active);
    subEl.textContent = isNative
      ? '官方默认界面 · 零样式覆盖'
      : (active && active.subtitle) || '语义 Token 抗升级换肤';

    $('optEnabled').checked = !!settings.enabled;
    $('optIntro').checked = !!settings.introEnabled;
    $('optClickEffects').checked = !!settings.clickEffects;
    $('optParticles').checked = !!settings.particlesEnabled;
  }

  function loadSettings() {
    return new Promise(resolve => {
      try {
        chrome.storage.local.get(STORAGE_KEY, result => {
          if (chrome.runtime.lastError || !result || !result[STORAGE_KEY]) {
            resolve({ ...DEFAULT_SETTINGS });
            return;
          }
          resolve({ ...DEFAULT_SETTINGS, ...result[STORAGE_KEY] });
        });
      } catch (_) {
        resolve({ ...DEFAULT_SETTINGS });
      }
    });
  }

  function saveSettings(next) {
    settings = { ...DEFAULT_SETTINGS, ...next };
    return new Promise(resolve => {
      try {
        chrome.storage.local.set({ [STORAGE_KEY]: settings }, () => {
          resolve(settings);
        });
      } catch (_) {
        resolve(settings);
      }
    });
  }

  async function loadCatalog() {
    try {
      const url = chrome.runtime.getURL('skins/index.json');
      const resp = await fetch(url);
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && Array.isArray(data.skins) && data.skins.length) {
        catalog = data.skins.slice().sort((a, b) => (a.order || 99) - (b.order || 99));
      }
    } catch (_) {
      // Keep fallback skin list.
    }
  }

  function sendCommand(payload) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage(payload, response => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, reason: 'RUNTIME_ERROR' });
            return;
          }
          resolve(response || { ok: false, reason: 'NO_RESPONSE' });
        });
      } catch (_) {
        resolve({ ok: false, reason: 'EXCEPTION' });
      }
    });
  }

  async function updateToggle(key, value) {
    const next = { ...settings, [key]: !!value };
    await saveSettings(next);
    render();
    const res = await sendCommand({ type: 'QW_SETTINGS_CHANGED', settings });
    if (res && res.ok) {
      showNotice('已实时生效 ✓');
    } else {
      showNotice('已保存，打开千问页面后自动生效');
    }
  }

  async function init() {
    const [, loaded, liveState] = await Promise.all([
      loadCatalog(),
      loadSettings(),
      sendCommand({ type: 'QW_GET_STATE', source: 'popup' })
    ]);
    settings = loaded;
    const statePayload = liveState && liveState.ok ? (liveState.response || liveState) : null;
    if (statePayload && statePayload.ok !== false) {
      if (statePayload.settings) settings = { ...DEFAULT_SETTINGS, ...statePayload.settings };
      if (statePayload.activeSkin) liveActiveSkin = statePayload.activeSkin;
    }
    render();

    $('optEnabled').addEventListener('change', e => updateToggle('enabled', e.target.checked));
    $('optIntro').addEventListener('change', e => updateToggle('introEnabled', e.target.checked));
    $('optClickEffects').addEventListener('change', e =>
      updateToggle('clickEffects', e.target.checked)
    );
    $('optParticles').addEventListener('change', e =>
      updateToggle('particlesEnabled', e.target.checked)
    );

    $('btnOpenSettings').addEventListener('click', async () => {
      const res = await sendCommand({ type: 'QW_OPEN_SETTINGS', source: 'popup' });
      if (res && res.ok) {
        window.close();
      } else {
        showNotice('请先切换到千问页面（qianwen.com）后再打开面板', true);
      }
    });

    $('btnPlayIntro').addEventListener('click', async () => {
      const res = await sendCommand({
        type: 'QW_PLAY_INTRO',
        skinId: settings.activeSkinId === 'native' ? undefined : settings.activeSkinId,
        source: 'popup'
      });
      if (res && res.ok) {
        window.close();
      } else {
        showNotice('请先切换到千问页面（qianwen.com）再试播开场动画', true);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();

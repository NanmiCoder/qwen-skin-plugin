/* ==========================================================================
   Qwen Skin Studio · Background Service Worker (MV3)
   --------------------------------------------------------------------------
   Responsibilities:
   1. Handle keyboard command `open-skin-settings` (⌘⇧K / Ctrl+Shift+K)
   2. Forward messages from popup (`QW_OPEN_SETTINGS`, `QW_PLAY_INTRO`,
      `QW_SETTINGS_CHANGED`, `QW_GET_STATE`) to the active Qianwen tab
   3. Seed default settings into `chrome.storage.local` on fresh install
   ========================================================================== */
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

const FORWARDABLE_TYPES = new Set([
  'QW_OPEN_SETTINGS',
  'QW_TOGGLE_SETTINGS',
  'QW_PLAY_INTRO',
  'QW_SETTINGS_CHANGED',
  'QW_GET_STATE'
]);

/**
 * Send a payload to the active tab in the current window.
 * Resolves cleanly even if the active tab is not a matched Qianwen origin.
 */
function sendToActiveTab(payload) {
  return new Promise(resolve => {
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
        if (chrome.runtime.lastError || !tabs || !tabs.length) {
          resolve({ ok: false, reason: 'NO_ACTIVE_TAB' });
          return;
        }
        const tab = tabs[0];
        if (typeof tab.id !== 'number') {
          resolve({ ok: false, reason: 'INVALID_TAB' });
          return;
        }
        chrome.tabs.sendMessage(tab.id, payload, response => {
          if (chrome.runtime.lastError) {
            resolve({
              ok: false,
              reason: 'NOT_QIANWEN_TAB',
              error: chrome.runtime.lastError.message
            });
            return;
          }
          resolve({ ok: true, response: response || { ok: true } });
        });
      });
    } catch (err) {
      resolve({ ok: false, reason: 'ERROR', error: String(err && err.message ? err.message : err) });
    }
  });
}

// Seed default settings once on install without clobbering existing preferences.
if (chrome.runtime && chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    try {
      chrome.storage.local.get(STORAGE_KEY, result => {
        if (chrome.runtime.lastError) return;
        if (!result || !result[STORAGE_KEY]) {
          chrome.storage.local.set({ [STORAGE_KEY]: { ...DEFAULT_SETTINGS } });
        }
      });
    } catch (_) {
      // Ignore storage initialization errors in restricted environments.
    }
  });
}

// Handle MV3 keyboard commands.
if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener(command => {
    if (command === 'open-skin-settings') {
      sendToActiveTab({ type: 'QW_TOGGLE_SETTINGS', source: 'command' });
    }
  });
}

// Forward extension popup messages to the active Qianwen tab.
if (chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;
    // Ignore messages originating from content scripts to avoid echo loops.
    if (sender && sender.tab) return false;

    if (FORWARDABLE_TYPES.has(message.type)) {
      sendToActiveTab(message).then(result => {
        try {
          sendResponse(result);
        } catch (_) {
          // Popup may have closed before response arrived.
        }
      });
      return true;
    }

    return false;
  });
}

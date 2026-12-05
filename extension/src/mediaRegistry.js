/* ==========================================================================
   Qwen Skin Studio · Media Registry (mediaRegistry.js)
   --------------------------------------------------------------------------
   `globalThis.__QWEN_SKIN_MEDIA__` — the single bookkeeping point for every
   <video> the runtime creates (background loop + intro clip):
   - `urls`            : asset path → playable URL, filled by the daemon's media
                         chunk (blob: URLs) which fires `qw-skin-media-ready`
   - `track(el)`       : MUST be called before an element gets its `src`
   - `untrack(el)`     : forget an element without touching it
   - `release(el)`     : pause → drop src → load() (frees the decoder) → untrack
   - `stats()`         : { ready, keys, tracked, playing, detachedPlaying }
   - `revokeAll()`     : release every tracked element and revoke all URLs
   The media chunk may arrive before or after this script, so both sides merge
   into the same object instead of replacing it.
   ========================================================================== */
(function (root) {
  'use strict';

  let M = root.__QWEN_SKIN_MEDIA__;
  if (!M || typeof M !== 'object') {
    M = {};
    root.__QWEN_SKIN_MEDIA__ = M;
  }
  if (typeof M.track === 'function') return;
  if (!M.urls || typeof M.urls !== 'object') M.urls = Object.create(null);

  const tracked = new Set();

  M.track = function track(el) {
    if (el) tracked.add(el);
    return el;
  };

  M.untrack = function untrack(el) {
    tracked.delete(el);
  };

  M.release = function release(el) {
    if (!el) return;
    try { el.pause(); } catch (_) {}
    try {
      if (el.hasAttribute('src')) {
        el.removeAttribute('src');
        el.load();
      }
    } catch (_) {}
    tracked.delete(el);
  };

  M.stats = function stats() {
    let playing = 0;
    let detachedPlaying = 0;
    for (const el of tracked) {
      if (!el.paused && !el.ended && el.hasAttribute('src')) {
        playing += 1;
        if (!el.isConnected) detachedPlaying += 1;
      }
    }
    return {
      ready: !!M.ready,
      keys: Object.keys(M.urls || {}).length,
      tracked: tracked.size,
      playing,
      detachedPlaying
    };
  };

  M.revokeAll = function revokeAll() {
    for (const el of Array.from(tracked)) M.release(el);
    const urls = M.urls || {};
    for (const k of Object.keys(urls)) {
      try { URL.revokeObjectURL(urls[k]); } catch (_) {}
    }
    M.urls = Object.create(null);
    M.ready = false;
    M.chunkId = '';
  };
})(globalThis);

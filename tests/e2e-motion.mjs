#!/usr/bin/env node
/**
 * qwen-skin-plugin · 动态壁纸 / 开场视频端到端测试（headless Chrome，零依赖 Node ESM）
 *
 * 用 tests/e2e-harness.html 的页面骨架（去掉其中的脚本），按守护进程的真实方式注入：
 * 先 Runtime.evaluate 主注入包（buildInjectionBundle），再 evaluate 媒体分片（buildMediaChunk）。
 *
 * 播放器泄漏用两套互相独立的判据：
 *  - CDP Media 域：每个 WebMediaPlayer 的创建与 kWebMediaPlayerDestroyed（DOM 里找不到的脱离视频也能抓到）
 *  - 页面内 __QWEN_SKIN_MEDIA__.stats()（tracked / playing / detachedPlaying）
 *
 * 用法：node tests/e2e-motion.mjs [--chrome <path>] [--port 19931] [--only name1,name2] [--keep]
 * 不计入 verify-plugin 的 7 项门禁。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildInjectionBundle, buildMediaChunk } from '../scripts/cdp-daemon.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, 'extension');
const args = process.argv.slice(2);
const argOf = (k, d) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const ONLY = new Set((argOf('--only', '') || '').split(',').filter(Boolean));
const PORT = Number(argOf('--port', '19931'));
const CHROME = argOf('--chrome', process.env.CHROME_BIN || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
].find(p => fs.existsSync(p)));
if (!CHROME) { console.error('未找到 Chrome，可用 --chrome 或 CHROME_BIN 指定'); process.exit(2); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const VELVET = 'velvet-veil';
const WP_VIDEO = 'skins/07-velvet-veil/assets/wallpaper.mp4';
const INTRO_VIDEO = 'skins/07-velvet-veil/assets/intro.mp4';
const WP_POSTER = 'skins/07-velvet-veil/assets/wallpaper.jpg';

/* ---------------- fixtures ---------------- */
const bundle = buildInjectionBundle(EXT_DIR, '');
const chunk = buildMediaChunk(EXT_DIR);
const harness = fs.readFileSync(path.join(ROOT, 'tests', 'e2e-harness.html'), 'utf8')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''); // real Qianwen has no chrome.* shim; the daemon injects everything
const server = http.createServer((req, res) => {
  if ((req.url || '/').split('?')[0] === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(harness); return; }
  res.writeHead(404); res.end();
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const PAGE_URL = `http://127.0.0.1:${server.address().port}/`;

const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-e2e-motion-'));
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run',
  '--no-default-browser-check', '--window-size=1600,1000', '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank'
], { stdio: 'ignore' });

let wsUrl = '';
for (let i = 0; i < 80 && !wsUrl; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const p = list.find(t => t.type === 'page');
    if (p) wsUrl = p.webSocketDebuggerUrl;
  } catch (_) {}
  if (!wsUrl) await sleep(150);
}
if (!wsUrl) { console.error('Chrome 远程调试端口未就绪'); chrome.kill(); process.exit(2); }

/* ---------------- CDP ---------------- */
const sock = new WebSocket(wsUrl);
await new Promise((res, rej) => { sock.onopen = res; sock.onerror = rej; });
let seq = 0;
const pending = new Map();
const players = new Map(); // playerId -> { destroyed } (Chrome may reuse an id when the same element is re-sourced)
let createdCount = 0;
const pageErrors = [];
sock.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Media.playersCreated' || m.method === 'Media.playerCreated') {
    // older protocol: playersCreated { players: [id | {playerId}] }; current: playerCreated { player: {playerId} }
    const list = m.method === 'Media.playerCreated' ? [m.params.player] : (m.params.players || []);
    for (const p of list) {
      const id = typeof p === 'string' ? p : p && p.playerId;
      if (!id) continue;
      players.set(id, { destroyed: false });
      createdCount += 1;
    }
  } else if (m.method === 'Media.playerEventsAdded') {
    if (!players.has(m.params.playerId)) createdCount += 1; // first sign of a player we missed the creation of
    const rec = players.get(m.params.playerId) || { destroyed: false };
    for (const ev of m.params.events || []) if (/WebMediaPlayerDestroyed/i.test(String(ev.value || ''))) rec.destroyed = true;
    players.set(m.params.playerId, rec);
  } else if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails || {};
    pageErrors.push((d.exception && d.exception.description) || d.text || 'exception');
  } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    pageErrors.push((m.params.args || []).map(a => a.value || a.description || '').join(' '));
  }
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, m => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  sock.send(JSON.stringify({ id, method, params }));
});
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
  return r.result ? r.result.value : undefined;
}
const alivePlayers = () => [...players.values()].filter(p => !p.destroyed).length;

await send('Page.enable');
await send('Runtime.enable');
await send('Media.enable');

/* ---------------- page helpers ---------------- */
const HELPERS = `(() => {
  const sr = () => { const h = document.getElementById('qw-skin-backdrop-host'); return h && h.shadowRoot; };
  window.__e2e = {
    bg() {
      const r = sr(); const v = r && r.querySelector('video.qw-wp-video'); const im = r && r.querySelector('img.qw-wallpaper');
      const uris = globalThis.__QWEN_SKIN_DATA_URIS__ || {};
      return {
        video: v ? { src: v.hasAttribute('src'), paused: v.paused, t: v.currentTime, live: v.classList.contains('is-live'), rs: v.readyState, op: getComputedStyle(v).opacity } : null,
        img: im ? { velvet: im.getAttribute('src') === uris[${JSON.stringify(WP_POSTER)}], nw: im.naturalWidth, complete: im.complete, empty: im.classList.contains('is-empty'), swapping: im.classList.contains('is-swapping') } : null
      };
    },
    stats() { const M = globalThis.__QWEN_SKIN_MEDIA__; return M && M.stats ? M.stats() : null; },
    motion() { const b = globalThis.__QWEN_SKIN_BACKDROP__; return b && b.getMotionState ? b.getMotionState() : null; },
    beat() { const h = document.getElementById('qw-skin-intro-host'); const n = h && h.shadowRoot && h.shadowRoot.querySelector('[data-beat]'); return n ? n.dataset.beat : 'none'; },
    introPlaying() { const b = globalThis.__QWEN_SKIN_BACKDROP__; return !!(b && b.isIntroPlaying()) || !!(window.IntroEngine && window.IntroEngine.playing); }
  };
  return true;
})()`;

async function freshPage({ settings = {}, introOnBoot = false, reduced = false } = {}) {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(700);
  const st = { enabled: true, activeSkinId: VELVET, introEnabled: true, introFrequency: 'session', ...settings };
  await ev(`localStorage.setItem('qw-skin-settings-v1', ${JSON.stringify(JSON.stringify(st))});
    ${introOnBoot ? "sessionStorage.removeItem('qw-skin-intro-played-session-v1')" : "sessionStorage.setItem('qw-skin-intro-played-session-v1', '1')"}; true`);
  await sleep(300); // let destroy events of the previous document land before resetting the oracle
  players.clear();
  createdCount = 0;
  pageErrors.length = 0;
}
async function injectMain() {
  const r = await send('Runtime.evaluate', { expression: bundle, returnByValue: false });
  if (r.exceptionDetails) throw new Error(`主包注入异常: ${r.exceptionDetails.text}`);
  await ev(HELPERS);
}
async function injectChunk() {
  const r = await send('Runtime.evaluate', { expression: chunk, returnByValue: false });
  if (r.exceptionDetails) throw new Error(`媒体分片注入异常: ${r.exceptionDetails.text}`);
}
async function waitFor(pred, timeoutMs, stepMs = 100) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await pred();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
}
const waitIntroStart = (ms = 5000) => waitFor(() => ev('__e2e.introPlaying()'), ms, 30);
const waitIntroDone = (ms = 16000) => waitFor(() => ev('!__e2e.introPlaying()'), ms, 150);
const waitLive = (ms = 4000) => waitFor(async () => { const b = await ev('__e2e.bg()'); return b.video && b.video.live && !b.video.paused ? b : null; }, ms);
const rt = expr => ev(`(async () => { const R = globalThis.__QWEN_SKIN_RUNTIME__; return ${expr}; })()`);

/* ---------------- scenarios ---------------- */
const results = [];
const metrics = {};
function check(scn, cond, msg, data) {
  if (!cond) scn.fails.push(data !== undefined ? `${msg} :: ${JSON.stringify(data)}` : msg);
}
const scenarios = [];
const scenario = (name, fn) => scenarios.push({ name, fn });

scenario('cold-start-theme-observer', async s => {
  await freshPage();
  await ev(`(() => {
    const html = document.documentElement;
    const attrs = ['data-theme', 'data-theme-actual', 'color-scheme-lock'];
    for (const key of attrs) html.setAttribute(key, 'light');
    window.nativeThemeWrites = 0;
    const observer = new MutationObserver(records => {
      window.nativeThemeWrites += records.length;
      // Cap the simulated client so a regression fails the test instead of hanging the renderer.
      if (window.nativeThemeWrites >= 100) observer.disconnect();
      for (const key of attrs) {
        if (html.getAttribute(key) !== 'light') html.setAttribute(key, 'light');
      }
    });
    observer.observe(html, { attributes: true, attributeFilter: attrs });
  })()`);
  await injectMain();
  await sleep(1900); // Include the delayed 1600 ms shell scan.
  const ready = await ev(`!!document.getElementById('qw-skin-entry-host') && !!document.getElementById('qw-skin-backdrop-host')
    && document.documentElement.dataset.qwGround === 'dark' && getComputedStyle(document.documentElement).colorScheme === 'dark'`);
  const writes = await ev('window.nativeThemeWrites');
  check(s, ready && writes === 0, '客户端保持浅色，深色皮肤生效且不改写原生主题', { ready, writes });
});

scenario('boot-intro', async s => {
  await freshPage({ introOnBoot: true });
  await injectMain();
  await injectChunk();
  check(s, !!(await waitIntroStart()), '启动后应播放开场');
  let sawClipPlaying = false, sawHandoff = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 16000) {
    const [beat, bg, st] = await Promise.all([ev('__e2e.beat()'), ev('__e2e.bg()'), ev('__e2e.stats()')]);
    if (!(await ev('__e2e.introPlaying()'))) break;
    if (['void', 'draw', 'reveal', 'title', 'bridge', 'handoff'].includes(beat) && bg.video && bg.video.src) {
      check(s, bg.video.paused && bg.video.t === 0 && !bg.video.live, `开场中(${beat})背景视频必须暂停在 t=0 且无 is-live`, bg.video);
    }
    if (beat === 'title' && st && st.playing >= 1) sawClipPlaying = true;
    if (beat === 'handoff') sawHandoff = true;
    check(s, !st || st.detachedPlaying <= 1, '开场中脱离 DOM 的在播视频最多 1 个（开场视频）', st);
    await sleep(120);
  }
  check(s, sawClipPlaying, '标题段应能看到开场视频在播（显影起播）');
  check(s, sawHandoff, '应经过 handoff 交接');
  const live = await waitLive(3000);
  await sleep(1200);
  const bg = await ev('__e2e.bg()');
  const st = await ev('__e2e.stats()');
  check(s, !!live && bg.video.live && !bg.video.paused && bg.video.t > 0, '开场结束后背景视频应从 0 起播并 is-live', bg);
  check(s, alivePlayers() === 1, '开场结束后只剩背景播放器（开场播放器 destroyed）', { alive: alivePlayers(), created: createdCount });
  check(s, st.tracked === 1 && st.detachedPlaying === 0, 'stats: tracked=1、detachedPlaying=0', st);
  metrics.bootIntroPlayersCreated = createdCount;
});

scenario('replay-x3', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  await waitLive();
  for (let k = 0; k < 3; k++) {
    await rt(`R.playIntro('${VELVET}')`);
    check(s, !!(await waitIntroStart()), `第 ${k + 1} 次重播应开始`);
    await waitIntroDone();
    await waitLive(3000);
    await sleep(600);
    const st = await ev('__e2e.stats()');
    check(s, alivePlayers() === 1, `第 ${k + 1} 次重播后存活播放器应为 1`, { alive: alivePlayers(), created: createdCount });
    check(s, st.tracked === 1 && st.playing === 1 && st.detachedPlaying === 0, `第 ${k + 1} 次重播后 stats 不增长`, st);
  }
  metrics.replayPlayersCreated = createdCount;
});

for (const [label, when] of [['draw', 1.2], ['charge', 3.0], ['reveal', 4.6], ['bridge', 'bridge']]) {
  scenario(`skip-${label}`, async s => {
    await freshPage();
    await injectMain();
    await injectChunk();
    await waitLive();
    await rt(`R.playIntro('${VELVET}')`);
    const started = await waitFor(async () => (await ev('__e2e.beat()')) !== 'none', 4000, 30);
    check(s, !!started, '开场应开始');
    if (when === 'bridge') await waitFor(async () => (await ev('__e2e.beat()')) === 'bridge', 12000, 30);
    else await sleep(when * 1000);
    const before = await ev('__e2e.stats()');
    if (label === 'reveal') check(s, before.playing >= 1, 'reveal 时开场视频应在播', before);
    await ev('window.IntroEngine.skip(), true');
    // skip hands the clip's decoder back immediately — well before the skip animation / curtain finishes
    const quick = await waitFor(async () => (alivePlayers() === 1 && (await ev('__e2e.stats()')).tracked === 1 ? true : null), 400, 20);
    const stillIntro = await ev('__e2e.introPlaying()');
    check(s, !!quick, `在 ${label} 跳过后 400ms 内开场播放器即 destroyed`, { alive: alivePlayers(), before });
    if (before.tracked === 2) check(s, stillIntro, `在 ${label} 跳过：释放发生在开场收尾之前`);
    if (label !== 'draw') check(s, before.tracked === 2, `在 ${label} 跳过前开场视频应已创建`, before);
    await waitIntroDone(5000);
    await sleep(800);
    const st = await ev('__e2e.stats()');
    check(s, alivePlayers() === 1, `在 ${label} 跳过后开场播放器应 destroyed（只剩背景）`, { alive: alivePlayers(), created: createdCount, before });
    check(s, st.tracked === 1 && st.detachedPlaying === 0, `在 ${label} 跳过后 stats 正常`, st);
    check(s, (await ev('__e2e.bg()')).video.live, `在 ${label} 跳过后背景视频恢复 is-live`);
  });
}

// interrupt the intro while its clip is really playing (after the reveal) through the three real exit routes
async function startIntroUntilClipPlays(s, beatWanted) {
  await rt(`R.playIntro('${VELVET}')`);
  const ok = await waitFor(async () => {
    const [beat, st] = await Promise.all([ev('__e2e.beat()'), ev('__e2e.stats()')]);
    return beatWanted.includes(beat) && st && st.playing >= 1 && alivePlayers() === 2 ? { beat, st } : null;
  }, 12000, 40);
  check(s, !!ok, `开场视频应在 ${beatWanted.join('/')} 段在播（背景暂停 + 开场视频 = 2 个播放器）`, { alive: alivePlayers() });
  return ok;
}

scenario('abort-native-after-reveal', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  await waitLive();
  await startIntroUntilClipPlays(s, ['reveal', 'title']);
  await rt(`R.updateSettings({ activeSkinId: 'native' })`); // disable → stopIntro → engine.skip()
  const gone = await waitFor(async () => (alivePlayers() === 0 && (await ev('__e2e.stats()')).tracked === 0 ? true : null), 400, 20);
  check(s, !!gone, '切原版后 400ms 内开场与背景播放器全部 destroyed', { alive: alivePlayers(), stats: await ev('__e2e.stats()') });
  await sleep(1500);
  check(s, alivePlayers() === 0 && (await ev('__e2e.stats()')).tracked === 0, '切原版后稳定为 0 播放器', { alive: alivePlayers() });
});

scenario('abort-replay-in-title', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  await waitLive();
  await startIntroUntilClipPlays(s, ['title']);
  await rt(`R.playIntro('${VELVET}')`); // engine.play → current.abort(): the real ctrl.abort path
  const gone = await waitFor(async () => (alivePlayers() === 1 && (await ev('__e2e.stats()')).tracked === 1 ? true : null), 400, 20);
  check(s, !!gone, '标题段重播后 400ms 内旧开场播放器 destroyed（只剩暂停的背景）', { alive: alivePlayers(), stats: await ev('__e2e.stats()') });
  await waitIntroDone();
  await waitLive(3000);
  await sleep(800);
  const st = await ev('__e2e.stats()');
  check(s, alivePlayers() === 1 && st.tracked <= 1 && st.detachedPlaying === 0, '重播结束后 tracked ≤ 1、存活播放器 1', { alive: alivePlayers(), st });
});

scenario('abort-emergency-after-reveal', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  await waitLive();
  await startIntroUntilClipPlays(s, ['reveal', 'title']);
  await rt(`R.emergencyDisable()`);
  const gone = await waitFor(async () => (alivePlayers() === 0 && (await ev('__e2e.stats()')).tracked === 0 ? true : null), 400, 20);
  check(s, !!gone, '⌘⇧0 一键回退后 400ms 内全部播放器 destroyed', { alive: alivePlayers(), stats: await ev('__e2e.stats()') });
  await sleep(1500);
  check(s, alivePlayers() === 0, '⌘⇧0 后稳定为 0 播放器', { alive: alivePlayers() });
});

scenario('blur-threshold', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  check(s, !!(await waitLive()), '初始起播');
  await rt(`R.setSkinOverride('${VELVET}', 'wpBlur', 6)`);
  await sleep(500);
  const m6 = await ev('__e2e.motion()');
  check(s, alivePlayers() === 0 && !(await ev('__e2e.bg()')).video.src, 'wpBlur≥6 时释放播放器', { alive: alivePlayers() });
  check(s, m6.blocked === 'blur', 'wpBlur≥6 时 blocked=blur', m6);
  const b6 = await ev('__e2e.bg()');
  check(s, b6.img.velvet && b6.img.nw > 0, 'wpBlur≥6 时显示海报', b6);
  await rt(`R.setSkinOverride('${VELVET}', 'wpBlur', 2)`);
  check(s, !!(await waitLive()), 'wpBlur 调回 2 后恢复播放');
  check(s, alivePlayers() === 1, 'wpBlur 调回后只有 1 个播放器', { alive: alivePlayers() });
});

scenario('chunk-late-3s', async s => {
  await freshPage({ introOnBoot: true });
  await injectMain();
  check(s, !!(await waitIntroStart()), '启动后应播放开场');
  await sleep(3000);
  check(s, createdCount === 0, '分片未到时不应创建播放器', { created: createdCount });
  await injectChunk();
  await waitIntroDone();
  const live = await waitLive(4000);
  check(s, !!live, '分片晚到后、开场结束时背景视频应起播', await ev('__e2e.bg()'));
  await sleep(600);
  check(s, alivePlayers() === 1, '分片晚到：开场结束后只剩背景播放器', { alive: alivePlayers(), created: createdCount });
  check(s, pageErrors.length === 0, '无页面异常', pageErrors);
  // without an intro: poster first, video once the chunk arrives
  await freshPage();
  await injectMain();
  await sleep(1500);
  const b0 = await ev('__e2e.bg()');
  check(s, b0.img.velvet && b0.img.nw > 0 && !b0.video.src, '分片前只显示海报', b0);
  await injectChunk();
  check(s, !!(await waitLive(4000)), '分片到达后（qw-skin-media-ready）背景视频起播');
});

scenario('no-chunk', async s => {
  await freshPage({ introOnBoot: true });
  await injectMain();
  check(s, !!(await waitIntroStart()), '启动后应播放开场');
  await waitIntroDone();
  await sleep(1200);
  const bg = await ev('__e2e.bg()');
  check(s, bg.img.velvet && bg.img.nw > 0 && !bg.img.empty, '无分片时壁纸海报可见', bg);
  check(s, !bg.video.src && createdCount === 0, '无分片时不创建任何播放器', { bg, created: createdCount });
  check(s, pageErrors.length === 0, '无分片时无页面异常', pageErrors);
});

scenario('bad-video', async s => {
  await freshPage();
  await injectMain();
  await ev(`(() => {
    const M = globalThis.__QWEN_SKIN_MEDIA__; const junk = new Uint8Array(4096); for (let i = 0; i < junk.length; i++) junk[i] = (i * 2654435761) & 255;
    const u = URL.createObjectURL(new Blob([junk], { type: 'video/mp4' }));
    M.urls = Object.assign(Object.create(null), { ${JSON.stringify(WP_VIDEO)}: u, ${JSON.stringify(INTRO_VIDEO)}: u });
    M.ready = true; dispatchEvent(new Event('qw-skin-media-ready')); return true; })()`);
  await sleep(2000);
  const bg = await ev('__e2e.bg()');
  const ms = await ev('__e2e.motion()');
  check(s, !bg.video.src && !bg.video.live && bg.img.velvet && bg.img.nw > 0, '坏视频回退海报', bg);
  check(s, ms.fallbackReason === 'error', 'fallbackReason=error', ms);
  await rt(`R.playIntro('${VELVET}')`);
  await sleep(300);
  await waitIntroDone();
  await sleep(1000);
  check(s, alivePlayers() === 0, '坏视频：开场跑完后无残留播放器', { alive: alivePlayers(), created: createdCount });
  check(s, (await ev('__e2e.stats()')).tracked === 0, '坏视频：stats.tracked=0');
  check(s, pageErrors.length === 0, '坏视频不产生页面异常', pageErrors);
});

scenario('disable-reapply', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  check(s, !!(await waitLive()), '初始背景视频起播');
  await rt(`R.updateSettings({ enabled: false })`);
  await sleep(800);
  check(s, alivePlayers() === 0 && (await ev('__e2e.stats()')).tracked === 0, '关闭皮肤后播放器 destroyed', { alive: alivePlayers() });
  await rt(`R.updateSettings({ enabled: true })`);
  check(s, !!(await waitLive()), '重新开启后背景视频恢复', await ev('__e2e.bg()'));
  const bg = await ev('__e2e.bg()');
  check(s, bg.img.velvet && bg.img.nw > 0 && !bg.img.empty, '重新开启后海报恢复', bg);
  await rt(`R.emergencyDisable()`);
  await sleep(800);
  check(s, alivePlayers() === 0, '⌘⇧0 一键回退后播放器 destroyed', { alive: alivePlayers() });
  await rt(`R.updateSettings({ enabled: true })`);
  check(s, !!(await waitLive()), '回退后再开启恢复');
  await rt(`R.teardownFromPage({ purgeData: false, showNotice: false })`);
  await sleep(800);
  check(s, alivePlayers() === 0 && (await ev('!globalThis.__QWEN_SKIN_MEDIA__')), 'teardownFromPage 释放播放器并删除媒体全局', { alive: alivePlayers() });
});

scenario('motion-toggle', async s => {
  await freshPage({ settings: { motionWallpaperEnabled: false } });
  await injectMain();
  await injectChunk();
  await sleep(1500);
  check(s, createdCount === 0 && !(await ev('__e2e.bg()')).video.src, 'motionWallpaperEnabled=false 不创建播放器', { created: createdCount });
  await rt(`R.playIntro('${VELVET}')`);
  await sleep(300);
  await waitIntroDone();
  check(s, createdCount === 0, '关闭动态壁纸时开场也只用海报', { created: createdCount });
  await rt(`R.updateSettings({ motionWallpaperEnabled: true })`);
  check(s, !!(await waitLive()), '开启后背景视频起播');
  await rt(`R.updateSettings({ motionWallpaperEnabled: false })`);
  await sleep(600);
  check(s, alivePlayers() === 0, '再次关闭后播放器 destroyed（释放而非仅暂停）', { alive: alivePlayers() });
});

scenario('reduced-motion', async s => {
  await freshPage({ introOnBoot: true, reduced: true });
  await injectMain();
  await injectChunk();
  check(s, !!(await waitIntroStart()), '启动后应播放开场（reduced 版）');
  await waitIntroDone(6000);
  await sleep(800);
  check(s, createdCount === 0, 'reduced-motion 下不创建任何播放器', { created: createdCount });
  const bg = await ev('__e2e.bg()');
  check(s, bg.img.velvet && bg.img.nw > 0, 'reduced-motion 显示海报', bg);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  check(s, !!(await waitLive()), '取消 reduced-motion 后（matchMedia change）背景视频起播');
});

scenario('visibility', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  await waitLive();
  await ev(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); true`);
  await sleep(500);
  const hidden = await ev('__e2e.bg()');
  check(s, hidden.video.paused && hidden.video.src, '页面隐藏时暂停（保留解码器）', hidden);
  await ev(`delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); true`);
  check(s, !!(await waitLive()), '页面恢复可见后继续播放');
  // focus loss must NOT pause (OBS captures unfocused windows)
  await ev(`window.dispatchEvent(new Event('blur')); true`);
  await sleep(500);
  check(s, !(await ev('__e2e.bg()')).video.paused, '窗口失焦不暂停');
});

scenario('settings-thumbs', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  await rt('R.openSettings()');
  await sleep(2000);
  const cards = await ev(`(() => { const hosts = [...document.querySelectorAll('*')].filter(e => e.shadowRoot && e.shadowRoot.querySelector('.qw-skin-card'));
    if (!hosts.length) return null;
    return [...hosts[0].shadowRoot.querySelectorAll('.qw-skin-card')].map(c => { const im = c.querySelector('img'); return im ? { nw: im.naturalWidth, src: (im.getAttribute('src') || '').slice(0, 16) } : { nw: -1 }; }); })()`);
  check(s, Array.isArray(cards) && cards.length >= 7, '设置面板应列出全部皮肤卡', cards);
  check(s, Array.isArray(cards) && cards.filter(c => c.nw !== -1).every(c => c.nw > 0), '所有皮肤卡缩略图 naturalWidth>0', cards);
  const toggle = await ev(`(() => { const hosts = [...document.querySelectorAll('*')].filter(e => e.shadowRoot && e.shadowRoot.querySelector('input[data-control="motionWallpaperEnabled"]'));
    const i = hosts.length && hosts[0].shadowRoot.querySelector('input[data-control="motionWallpaperEnabled"]'); return i ? i.checked : null; })()`);
  check(s, toggle === true, '设置面板有「动态壁纸」开关且默认开启', toggle);
  await rt('R.closeSettings()');
});

scenario('export-zip', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  const out = await ev(`(async () => { const { blob } = await globalThis.__QWEN_SKIN_RUNTIME__.exportSkinPackZip('${VELVET}');
    const u = new Uint8Array(await blob.arrayBuffer()); const names = [];
    for (let i = 0; i + 46 < u.length; i++) if (u[i] === 0x50 && u[i + 1] === 0x4b && u[i + 2] === 1 && u[i + 3] === 2) { const n = u[i + 28] | (u[i + 29] << 8); names.push(new TextDecoder().decode(u.slice(i + 46, i + 46 + n))); }
    return names.sort(); })()`);
  check(s, Array.isArray(out) && out.includes('assets/wallpaper.jpg') && out.includes('assets/intro-image.jpg') && !out.some(n => /mp4$/i.test(n)), '导出 zip 只含图片（含两张海报）', out);
});

scenario('skin-switch', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  await waitLive();
  for (let k = 0; k < 4; k++) {
    await rt(`R.updateSettings({ activeSkinId: 'sakura-twilight' })`);
    await sleep(500);
    check(s, alivePlayers() === 0 && (await ev('__e2e.stats()')).tracked === 0, `切到樱花后释放视频 (#${k + 1})`, { alive: alivePlayers() });
    await rt(`R.updateSettings({ activeSkinId: '${VELVET}' })`);
    await waitLive();
    check(s, alivePlayers() <= 1 && (await ev('__e2e.stats()')).tracked <= 1, `切回帘影流光后视频 ≤1 (#${k + 1})`, { alive: alivePlayers() });
  }
});

scenario('poster-first-paint', async s => {
  await freshPage();
  const t0 = Date.now();
  await send('Runtime.evaluate', { expression: bundle, returnByValue: false });
  const tEval = Date.now();
  await ev(HELPERS);
  const ok = await waitFor(async () => { const b = await ev('__e2e.bg()'); return b.img && b.img.velvet && b.img.nw > 0 && !b.img.empty && !b.img.swapping ? b : null; }, 2000, 5);
  const ms = Date.now() - tEval;
  metrics.mainEvalMs = tEval - t0;
  metrics.posterVisibleAfterEvalMs = ms;
  check(s, !!ok && ms <= 100, `不播开场时壁纸海报应在主包 eval 后 100ms 内可见（实测 ${ms} ms）`);
});

scenario('handoff-pixels', async s => {
  await freshPage();
  await injectMain();
  await injectChunk();
  const r = await ev(`(async () => {
    const M = globalThis.__QWEN_SKIN_MEDIA__; const poster = globalThis.__QWEN_SKIN_DATA_URIS__[${JSON.stringify(WP_POSTER)}];
    const im = new Image(); im.src = poster; await im.decode();
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; M.track(v); v.src = M.urls[${JSON.stringify(WP_VIDEO)}];
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('video error')); });
    v.currentTime = 0; await new Promise(res => { v.onseeked = res; setTimeout(res, 800); });
    const W = v.videoWidth, H = v.videoHeight;
    const grab = src => { const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, W, H); return g.getImageData(0, 0, W, H).data; };
    const a = grab(im), b = grab(v); let sum = 0, max = 0;
    for (let i = 0; i < a.length; i += 4) for (let k = 0; k < 3; k++) { const d = Math.abs(a[i + k] - b[i + k]); sum += d; if (d > max) max = d; }
    M.release(v);
    return { W, H, mean: +(sum / (W * H * 3)).toFixed(3), max };
  })()`);
  metrics.handoffPixelDiff = r;
  check(s, r.W === 2560 && r.H === 1440, '按全分辨率比较', r);
  check(s, r.mean < 3, `海报与视频第 0 帧平均差应 < 3/255（实测 ${r.mean}）`, r);
});

scenario('watchdog', async s => {
  await freshPage();
  await injectMain();
  // simulate a machine that drops 40% of frames
  await ev(`(() => { const t0 = performance.now(); HTMLVideoElement.prototype.getVideoPlaybackQuality = function () { const n = Math.round((performance.now() - t0) / 1000 * 24); return { totalVideoFrames: n, droppedVideoFrames: Math.round(n * 0.4), corruptedVideoFrames: 0, creationTime: performance.now() }; }; return true; })()`);
  await injectChunk();
  check(s, !!(await waitLive()), '初始起播');
  const fell = await waitFor(async () => { const m = await ev('__e2e.motion()'); return m.fallbackReason === 'dropped-frames' ? m : null; }, 24000, 500);
  check(s, !!fell, '连续两个窗口掉帧 >15% 后回退海报（fallbackReason=dropped-frames）');
  await sleep(300);
  check(s, alivePlayers() === 0 && !(await ev('__e2e.bg()')).video.src, '看门狗回退后释放解码器', { alive: alivePlayers() });
  await rt(`R.setSkinOverride('${VELVET}', 'wpBlur', 1)`); // a real re-apply of the skin
  await sleep(500);
  check(s, alivePlayers() === 0, '看门狗回退在本会话内保持', { alive: alivePlayers() });
});

/* ---------------- run ---------------- */
console.log(`主注入包 ${(bundle.length / 1024).toFixed(1)} KB · 媒体分片 ${(chunk.length / 1024).toFixed(1)} KB · Chrome ${CHROME}`);
let failed = 0;
for (const sc of scenarios) {
  if (ONLY.size && !ONLY.has(sc.name)) continue;
  const rec = { name: sc.name, fails: [] };
  const t0 = Date.now();
  try {
    await sc.fn(rec);
  } catch (err) {
    rec.fails.push(`异常: ${err.message}`);
  }
  rec.ms = Date.now() - t0;
  results.push(rec);
  if (rec.fails.length) failed += 1;
  console.log(`${rec.fails.length ? '✗' : '✓'} ${sc.name} (${(rec.ms / 1000).toFixed(1)}s)`);
  for (const f of rec.fails) console.log(`    ${f}`);
}
console.log(`\n指标: ${JSON.stringify(metrics)}`);
console.log(`e2e-motion: ${results.length - failed}/${results.length} 通过`);

try { sock.close(); } catch (_) {}
chrome.kill();
server.close();
await sleep(400);
if (!args.includes('--keep')) fs.rmSync(prof, { recursive: true, force: true });
process.exit(failed ? 1 : 0);

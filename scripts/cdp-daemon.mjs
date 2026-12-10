#!/usr/bin/env node
/**
 * qwen-skin-plugin · Zero-Invasive Cross-Platform CDP Desktop Skin Daemon
 * -----------------------------------------------------------------------
 * Injects Qwen Skin Studio directly into the real Qianwen Desktop App
 * (macOS / Windows / Linux) over standard Chromium DevTools Protocol (CDP),
 * without touching a single file inside Qianwen.app / Qianwen.exe.
 *
 * Modes:
 *   node scripts/cdp-daemon.mjs --launch   Launch (or cleanly restart) Qianwen with CDP & stay resident
 *   node scripts/cdp-daemon.mjs --attach   Attach to an already running CDP-enabled Qianwen & stay resident
 *   node scripts/cdp-daemon.mjs --once     Inject once into running CDP Qianwen, verify live DOM, and exit
 *   node scripts/cdp-daemon.mjs --status   Check live CDP & DOM injection status without launching anything
 *   node scripts/cdp-daemon.mjs --watch    Resident watcher (LaunchAgent / HKCU Run / XDG autostart): whenever the user
 *                                          opens Qianwen, attach to its CDP listener. Windows shortcuts supply the
 *                                          port at startup; macOS and Linux may relaunch a freshly opened app.
 *   node scripts/cdp-daemon.mjs --autostart=on|off   Register / remove the watcher autostart entry
 *
 * Options:
 *   --port=19222          CDP port (default: QW_SKIN_CDP_PORT || 19222)
 *   --asset-port=19223    Local asset server port (default: QW_SKIN_ASSET_PORT || 19223)
 *   --ext-dir=<path>      Path to built extension/ directory
 *   --no-restart          With --launch, do not quit an already running non-CDP Qianwen
 *   --json                Machine-readable JSON output (for --status / --once)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync as execFileSyncRaw, spawn } from 'node:child_process';

// Windows: every console tool we shell out to (tasklist / taskkill / reg / powershell) must run with CREATE_NO_WINDOW.
// The watcher and resident daemon are console-less (detached / wscript), so without windowsHide Windows pops a fresh,
// empty console window for every single call — the watcher polls every 0.7s.
const execFileSync = (file, args, options = {}) => execFileSyncRaw(file, args, { windowsHide: true, ...options });
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HOME_DIR = os.homedir();
const SKIN_HOME = path.join(HOME_DIR, '.qianwen-skins');
const PID_FILE = path.join(SKIN_HOME, 'cdp-daemon.pid');
const STATE_FILE = path.join(SKIN_HOME, 'daemon-state.json');
// Persistent user intent (survives Qianwen restarts & reboots): { autostart, enabled }
const USER_STATE_FILE = path.join(SKIN_HOME, 'state.json');
const WATCH_PID_FILE = path.join(SKIN_HOME, 'watcher.pid');
const WATCH_LOG_FILE = path.join(SKIN_HOME, 'watcher.log');
const LAUNCH_AGENT_LABEL = 'com.qianwen-skins.watcher';
const LAUNCH_AGENT_PLIST = path.join(HOME_DIR, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
const WIN_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const WIN_RUN_VALUE = 'QianwenSkinWatcher';
const WIN_WATCH_VBS = path.join(SKIN_HOME, 'watcher.vbs');
const LINUX_AUTOSTART = path.join(process.env.XDG_CONFIG_HOME || path.join(HOME_DIR, '.config'), 'autostart', 'qianwen-skin-watcher.desktop');

const RUNTIME_SCRIPTS = [
  'src/storage.js',
  'src/mediaRegistry.js',
  'src/tokenEngine.js',
  'src/skinPack.js',
  'src/customSkinStore.js',
  'src/engines/introEngine.js',
  'src/engines/ambientEngine.js',
  'src/backdropLayer.js',
  'src/updateClient.js',
  'src/settingsPanel.js',
  'src/settingsHook.js',
  'src/content.js'
];

const MIME_MAP = {
  '.json': 'application/json; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml'
};

/* ---------------- CLI Args ---------------- */

function parseArgs(argv) {
  const opts = {
    mode: 'attach',
    cdpPort: Number(process.env.QW_SKIN_CDP_PORT || 19222),
    assetPort: Number(process.env.QW_SKIN_ASSET_PORT || 19223),
    extDir: '',
    binPath: process.env.QW_SKIN_QIANWEN_BIN || '',
    noRestart: false,
    daemonize: false,
    purgeData: false,
    json: false,
    fromWatch: false,
    expectPid: 0,
    autostart: ''
  };
  for (const arg of argv) {
    if (arg === '--launch') opts.mode = 'launch';
    else if (arg === '--attach') opts.mode = 'attach';
    else if (arg === '--once') opts.mode = 'once';
    else if (arg === '--status') opts.mode = 'status';
    else if (arg === '--teardown' || arg === '--uninstall') opts.mode = 'teardown';
    else if (arg === '--no-restart') opts.noRestart = true;
    else if (arg === '--daemonize') opts.daemonize = true;
    else if (arg === '--purge-data') opts.purgeData = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--watch') opts.mode = 'watch';
    else if (arg === '--from-watch') opts.fromWatch = true;
    else if (arg.startsWith('--expect-pid=')) opts.expectPid = Number(arg.slice(13)) || 0;
    else if (arg.startsWith('--autostart=')) { opts.mode = 'autostart'; opts.autostart = arg.slice(12) === 'off' ? 'off' : 'on'; }
    else if (arg.startsWith('--port=')) opts.cdpPort = Number(arg.slice(7)) || opts.cdpPort;
    else if (arg.startsWith('--asset-port=')) opts.assetPort = Number(arg.slice(13)) || opts.assetPort;
    else if (arg.startsWith('--ext-dir=')) opts.extDir = arg.slice(10);
    else if (arg.startsWith('--bin=')) opts.binPath = arg.slice(6);
  }
  if (!opts.extDir) {
    const installedExt = path.join(SKIN_HOME, 'extension');
    const repoExt = path.resolve(__dirname, '..', 'extension');
    opts.extDir = fs.existsSync(path.join(installedExt, 'manifest.json')) ? installedExt : repoExt;
  }
  return opts;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/* ---------------- HTTP JSON Helper ---------------- */

function httpGetJson(urlStr, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const req = http.get(urlStr, { timeout: timeoutMs }, res => {
      if (res.statusCode && res.statusCode >= 400) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('HTTP timeout'));
    });
    req.on('error', reject);
  });
}

/* ---------------- Zero-Dep RFC 6455 WebSocket Client ---------------- */

function openRawWebSocket(wsUrl, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl);
    const host = parsed.hostname || '127.0.0.1';
    const port = Number(parsed.port) || 80;
    const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`;
    const key = crypto.randomBytes(16).toString('base64');

    const socket = net.createConnection({ host, port });
    let settled = false;
    let upgraded = false;
    let recvBuf = Buffer.alloc(0);
    let fragOpcode = 0;
    let fragChunks = [];

    const handlers = {
      message: [],
      close: [],
      error: []
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error('WebSocket connect timeout'));
      }
    }, timeoutMs);

    function encodeFrame(opcode, payloadBuf) {
      const len = payloadBuf.length;
      const mask = crypto.randomBytes(4);
      let header;
      if (len < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | len;
      } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(len), 2);
      }
      const masked = Buffer.alloc(len);
      for (let i = 0; i < len; i++) {
        masked[i] = payloadBuf[i] ^ mask[i & 3];
      }
      return Buffer.concat([header, mask, masked]);
    }

    const client = {
      send(text) {
        if (socket.destroyed) return;
        socket.write(encodeFrame(0x1, Buffer.from(String(text), 'utf8')));
      },
      on(ev, fn) {
        if (handlers[ev]) handlers[ev].push(fn);
      },
      close() {
        try {
          if (!socket.destroyed) {
            socket.write(encodeFrame(0x8, Buffer.alloc(0)));
            socket.end();
          }
        } catch (_) {
          socket.destroy();
        }
      }
    };

    function drainFrames() {
      while (recvBuf.length >= 2) {
        const b0 = recvBuf[0];
        const b1 = recvBuf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (recvBuf.length < 4) return;
          payloadLen = recvBuf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (recvBuf.length < 10) return;
          payloadLen = Number(recvBuf.readBigUInt64BE(2));
          offset = 10;
        }

        const maskLen = masked ? 4 : 0;
        if (recvBuf.length < offset + maskLen + payloadLen) return;

        let payload = recvBuf.subarray(offset + maskLen, offset + maskLen + payloadLen);
        if (masked) {
          const maskKey = recvBuf.subarray(offset, offset + 4);
          const unmasked = Buffer.alloc(payloadLen);
          for (let i = 0; i < payloadLen; i++) {
            unmasked[i] = payload[i] ^ maskKey[i & 3];
          }
          payload = unmasked;
        }
        recvBuf = recvBuf.subarray(offset + maskLen + payloadLen);

        if (opcode === 0x8) {
          client.close();
          return;
        }
        if (opcode === 0x9) {
          if (!socket.destroyed) socket.write(encodeFrame(0xA, payload));
          continue;
        }
        if (opcode === 0xA) continue;

        if (opcode === 0x0) {
          fragChunks.push(Buffer.from(payload));
          if (fin && fragOpcode === 0x1) {
            const text = Buffer.concat(fragChunks).toString('utf8');
            fragChunks = [];
            fragOpcode = 0;
            for (const fn of handlers.message) fn(text);
          }
        } else if (!fin) {
          fragOpcode = opcode;
          fragChunks = [Buffer.from(payload)];
        } else if (opcode === 0x1) {
          const text = Buffer.from(payload).toString('utf8');
          for (const fn of handlers.message) fn(text);
        }
      }
    }

    socket.on('connect', () => {
      const req = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: ${host}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        '',
        ''
      ].join('\r\n');
      socket.write(req);
    });

    socket.on('data', chunk => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      if (!upgraded) {
        const headerEnd = recvBuf.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const head = recvBuf.subarray(0, headerEnd).toString('utf8');
        recvBuf = recvBuf.subarray(headerEnd + 4);
        if (!/^HTTP\/1\.1 101\b/i.test(head)) {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            socket.destroy();
            reject(new Error(`WebSocket upgrade failed: ${head.split('\r\n')[0]}`));
          }
          return;
        }
        upgraded = true;
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve(client);
        }
      }
      drainFrames();
    });

    socket.on('error', err => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      } else {
        for (const fn of handlers.error) fn(err);
      }
    });

    socket.on('close', () => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(new Error('WebSocket closed before upgrade'));
      }
      for (const fn of handlers.close) fn();
    });
  });
}

async function openCdpClient(wsUrl) {
  let rawWs;
  if (typeof globalThis.WebSocket === 'function') {
    rawWs = await new Promise((resolve, reject) => {
      const ws = new globalThis.WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try { ws.close(); } catch (_) {}
        reject(new Error('Native WebSocket connect timeout'));
      }, 4000);
      const handlers = { message: [], close: [], error: [] };
      ws.onopen = () => {
        clearTimeout(timer);
        resolve({
          send: text => ws.send(text),
          on: (ev, fn) => { if (handlers[ev]) handlers[ev].push(fn); },
          close: () => { try { ws.close(); } catch (_) {} }
        });
      };
      ws.onmessage = ev => {
        const data = typeof ev.data === 'string' ? ev.data : String(ev.data);
        for (const fn of handlers.message) fn(data);
      };
      ws.onclose = () => { for (const fn of handlers.close) fn(); };
      ws.onerror = err => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error('WebSocket error'));
      };
    });
  } else {
    rawWs = await openRawWebSocket(wsUrl);
  }

  let seq = 1;
  const pending = new Map();
  const eventHandlers = [];
  const closeHandlers = [];
  let closed = false;

  rawWs.on('message', text => {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (_) {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      if (msg.error) {
        reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        resolve(msg.result || {});
      }
    } else if (!msg.id && msg.method) {
      for (const fn of eventHandlers) {
        try {
          fn(msg.method, msg.params || {});
        } catch (_) {}
      }
    }
  });

  rawWs.on('close', () => {
    closed = true;
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error('CDP socket closed'));
    }
    pending.clear();
    for (const fn of closeHandlers) {
      try { fn(); } catch (_) {}
    }
  });

  return {
    send(method, params = {}, timeoutMs = 10000) {
      if (closed) return Promise.reject(new Error('CDP socket closed'));
      return new Promise((resolve, reject) => {
        const id = seq++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP ${method} timed out`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        rawWs.send(JSON.stringify({ id, method, params }));
      });
    },
    onEvent(fn) {
      if (typeof fn === 'function') eventHandlers.push(fn);
    },
    onClose(fn) {
      if (typeof fn === 'function') closeHandlers.push(fn);
    },
    isClosed: () => closed,
    close: () => {
      closed = true;
      rawWs.close();
    }
  };
}

/* ---------------- Asset Server + Runtime Bundle Builder ---------------- */

function startAssetServer(extDir, preferredPort) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'no-store');

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      let rawPath = '/';
      try {
        rawPath = decodeURIComponent((req.url || '/').split('?')[0]);
      } catch (_) {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      const rel = rawPath.replace(/^\/+/, '');
      const fullPath = path.resolve(extDir, rel);
      const resolvedRoot = path.resolve(extDir);

      if (!fullPath.startsWith(resolvedRoot + path.sep) || !fs.existsSync(fullPath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(fullPath).pipe(res);
    });

    server.on('error', err => {
      if (err && err.code === 'EADDRINUSE' && preferredPort !== 0) {
        server.listen(0, '127.0.0.1');
        return;
      }
      reject(err);
    });

    server.on('listening', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });

    server.listen(preferredPort, '127.0.0.1');
  });
}

function toDataUri(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_MAP[ext] || 'application/octet-stream';
  const buf = fs.readFileSync(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

export function buildInjectionBundle(extDir, assetBaseUrl = '') {
  const indexPath = path.join(extDir, 'skins', 'index.json');
  let catalog = null;
  if (fs.existsSync(indexPath)) {
    catalog = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  }

  // Inline ALL bundled skins' assets as deduplicated data URIs so switching between
  // all 6 skins + playing any Canvas 2D Sobel intro NEVER hits CORS/PNA/Mixed-Content
  // issues on strict https://www.qianwen.com pages, while keeping identical cutouts stored once!
  const assetPool = [];
  const hashToPoolIdx = new Map();
  const keyToPoolIdx = {};

  function registerInlinedAsset(relClean, absPath) {
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return false;
    const buf = fs.readFileSync(absPath);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    let idx = hashToPoolIdx.get(hash);
    if (idx === undefined) {
      const ext = path.extname(absPath).toLowerCase();
      const mime = MIME_MAP[ext] || 'application/octet-stream';
      idx = assetPool.length;
      assetPool.push(`data:${mime};base64,${buf.toString('base64')}`);
      hashToPoolIdx.set(hash, idx);
    }
    keyToPoolIdx[relClean] = idx;
    return true;
  }

  if (catalog && Array.isArray(catalog.skins)) {
    for (const skin of catalog.skins) {
      if (!skin || !skin.assets) continue;
      for (const key of ['wallpaper', 'introImage', 'mascotFullbody', 'mascotChibi', 'introPortrait']) {
        const rel = skin.assets[key];
        if (!rel || typeof rel !== 'string') continue;
        const clean = rel.replace(/^\.?\//, '');
        if (clean in keyToPoolIdx) continue;
        // For introPortrait: if mascotFullbody / mascotChibi is already present, reuse transparent cutout
        // when introPortrait is a large opaque fallback (> 700KB) so Sobel contour stays crisp & bundle stays lean.
        const abs = path.join(extDir, clean);
        if (key === 'introPortrait' && fs.existsSync(abs) && fs.statSync(abs).size > 700 * 1024) {
          const fallbackRel =
            (skin.intro && skin.intro.style === 'milktea' ? skin.assets.mascotChibi : skin.assets.mascotFullbody) ||
            skin.assets.mascotFullbody ||
            skin.assets.mascotChibi;
          if (fallbackRel) {
            const fbClean = fallbackRel.replace(/^\.?\//, '');
            if (fbClean in keyToPoolIdx) {
              keyToPoolIdx[clean] = keyToPoolIdx[fbClean];
              continue;
            }
          }
        }
        registerInlinedAsset(clean, abs);
      }
    }
  }

  const parts = [
    ';(function __QWEN_SKIN_CDP_BOOT__() {',
    '  "use strict";',
    '  if (globalThis.__QWEN_SKIN_RUNTIME__ || globalThis.__QWEN_SKIN_CDP_PENDING__) return;',
    '  function __qwCheckSurface__() {',
    '    try {',
    '      const proto = String(location.protocol || "").toLowerCase();',
    '      const host = String(location.hostname || "").toLowerCase();',
    '      const pathname = String(location.pathname || "");',
    '      const search = String(location.search || "");',
    '      if (search.includes("qw-skin=off")) return { ok: false, wait: false, isSettingsWin: false };',
    '      if (/^\\/desktop-pages\\/(launcher|sidebar)/i.test(pathname)) return { ok: false, wait: false, isSettingsWin: false };',
    '      const isSettingsWin = proto === "chrome:" && host === "qianwen-settings";',
    '      const isQianwenDomain = /(^|\\.)(qianwen\\.com|qianwenai\\.com|tongyi\\.aliyun\\.com|tongyi\\.com|qwen\\.ai)$/i.test(host);',
    '      const isQianwenRoot = !!(typeof document !== "undefined" && document.documentElement && document.documentElement.classList.contains("qwen-root"));',
    '      if (isQianwenDomain || isQianwenRoot || isSettingsWin) return { ok: true, wait: false, isSettingsWin };',
    '      const isNewtab = proto === "chrome:" && host === "newtab";',
    '      return { ok: false, wait: isNewtab, isSettingsWin: false };',
    '    } catch (_) {',
    '      return { ok: false, wait: false, isSettingsWin: false };',
    '    }',
    '  }',
    '  function __qwRunInject__(isSettingsWin) {',
    '    if (globalThis.__QWEN_SKIN_RUNTIME__) return;',
    '    globalThis.__QWEN_SKIN_CDP_PENDING__ = false;',
    '    if (isSettingsWin) globalThis.__QWEN_SKIN_SURFACE__ = "settings";',
    `    globalThis.__QWEN_SKIN_CDP_MODE__ = true;`,
    `    globalThis.__QWEN_SKIN_ASSET_BASE__ = ${JSON.stringify(assetBaseUrl)};`,
    `    globalThis.__QWEN_SKIN_CATALOG__ = ${JSON.stringify(catalog)};`,
    `    globalThis.__QWEN_SKIN_BUILD_INFO__ = ${JSON.stringify(readLocalBuildInfo(extDir))};`,
    `    const __QW_POOL__ = ${JSON.stringify(assetPool)};`,
    `    const __QW_IDX__ = ${JSON.stringify(keyToPoolIdx)};`,
    '    const __QW_URIS__ = Object.create(null);',
    '    for (const k in __QW_IDX__) { __QW_URIS__[k] = __QW_POOL__[__QW_IDX__[k]]; }',
    '    globalThis.__QWEN_SKIN_DATA_URIS__ = __QW_URIS__;'
  ];

  for (const relScript of RUNTIME_SCRIPTS) {
    const absScript = path.join(extDir, relScript);
    if (!fs.existsSync(absScript)) {
      throw new Error(`Missing runtime script: ${absScript}`);
    }
    parts.push(`\n/* --- ${relScript} --- */\n${fs.readFileSync(absScript, 'utf8')}`);
  }

  parts.push(
    '  }',
    '  const __initCheck__ = __qwCheckSurface__();',
    '  if (__initCheck__.ok) {',
    '    __qwRunInject__(__initCheck__.isSettingsWin);',
    '  } else if (__initCheck__.wait && typeof document !== "undefined") {',
    '    // chrome://newtab/ on reload runs before HTML parses; wait briefly for qwen-root hydration',
    '    globalThis.__QWEN_SKIN_CDP_PENDING__ = true;',
    '    let __done__ = false;',
    '    let __obs__ = null;',
    '    let __obsAttachedRoot__ = false;',
    '    let __timer__ = 0;',
    '    const __tryNow__ = () => {',
    '      if (__done__) return;',
    '      if (__obs__ && !__obsAttachedRoot__ && document.documentElement) {',
    '        __obsAttachedRoot__ = true;',
    '        try { __obs__.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] }); } catch (_) {}',
    '      }',
    '      const c = __qwCheckSurface__();',
    '      if (c.ok) {',
    '        __done__ = true;',
    '        if (__obs__) { try { __obs__.disconnect(); } catch (_) {} }',
    '        if (__timer__) clearTimeout(__timer__);',
    '        __qwRunInject__(c.isSettingsWin);',
    '      }',
    '    };',
    '    document.addEventListener("DOMContentLoaded", __tryNow__, { once: true });',
    '    if (typeof MutationObserver === "function") {',
    '      __obs__ = new MutationObserver(__tryNow__);',
    '      if (document.documentElement) {',
    '        __obsAttachedRoot__ = true;',
    '        try { __obs__.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] }); } catch (_) {}',
    '      } else {',
    '        try { __obs__.observe(document, { childList: true }); } catch (_) {}',
    '      }',
    '    }',
    '    __timer__ = setTimeout(() => {',
    '      __tryNow__();',
    '      if (!__done__) {',
    '        __done__ = true;',
    '        globalThis.__QWEN_SKIN_CDP_PENDING__ = false;',
    '        if (__obs__) { try { __obs__.disconnect(); } catch (_) {} }',
    '      }',
    '    }, 4500);',
    '  }',
    '})();'
  );
  return parts.join('\n');
}

/**
 * Motion media chunk (assets.wallpaperVideo / introVideo of built-in skins). Kept OUT of the main bundle: it is a
 * pure-data script evaluated right after the bundle on the same short-lived connection. It turns each clip into a
 * Blob + blob: URL inside the page (the base64 source can then be garbage-collected — no closure keeps it alive),
 * publishes them on `__QWEN_SKIN_MEDIA__.urls[path]` and fires `qw-skin-media-ready`. Posters stay in the main
 * bundle, so a page that never receives this chunk simply shows still wallpapers. Returns '' when no skin ships video.
 */
export const MEDIA_SLOTS = ['wallpaperVideo', 'introVideo'];

export function buildMediaChunk(extDir) {
  const indexPath = path.join(extDir, 'skins', 'index.json');
  if (!fs.existsSync(indexPath)) return '';
  const catalog = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  const pool = [];
  const hashToIdx = new Map();
  const keyToIdx = {};
  const chunkHash = crypto.createHash('sha256');
  for (const skin of (catalog && Array.isArray(catalog.skins) ? catalog.skins : [])) {
    if (!skin || !skin.assets) continue;
    for (const slot of MEDIA_SLOTS) {
      const rel = skin.assets[slot];
      if (!rel || typeof rel !== 'string') continue;
      const clean = rel.replace(/^\.?\//, '');
      if (clean in keyToIdx) continue;
      const abs = path.join(extDir, clean);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const buf = fs.readFileSync(abs);
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      let idx = hashToIdx.get(hash);
      if (idx === undefined) {
        idx = pool.length;
        pool.push(buf.toString('base64'));
        hashToIdx.set(hash, idx);
      }
      keyToIdx[clean] = idx;
      chunkHash.update(`${clean}:${hash};`);
    }
  }
  if (!pool.length) return '';
  const chunkId = chunkHash.digest('hex').slice(0, 16);
  return [
    ';(function __QWEN_SKIN_MEDIA_CHUNK__() {',
    '  "use strict";',
    '  try {',
    '    var search = String(location.search || ""), pathname = String(location.pathname || "");',
    '    if (search.indexOf("qw-skin=off") >= 0 || /^\\/desktop-pages\\/(launcher|sidebar)/i.test(pathname)) return;',
    '  } catch (_) {}',
    '  var M = globalThis.__QWEN_SKIN_MEDIA__;',
    '  if (!M || typeof M !== "object") { M = {}; globalThis.__QWEN_SKIN_MEDIA__ = M; }',
    `  var ID = ${JSON.stringify(chunkId)};`,
    '  if (M.ready && M.chunkId === ID) return;',
    '  var prev = M.urls || {};',
    '  for (var pk in prev) { try { URL.revokeObjectURL(prev[pk]); } catch (_) {} }',
    `  var P = ${JSON.stringify(pool)};`,
    `  var K = ${JSON.stringify(keyToIdx)};`,
    '  var made = [];',
    '  for (var i = 0; i < P.length; i++) {',
    '    var bin = atob(P[i]); var u = new Uint8Array(bin.length);',
    '    for (var j = 0; j < bin.length; j++) u[j] = bin.charCodeAt(j);',
    '    made.push(URL.createObjectURL(new Blob([u], { type: "video/mp4" })));',
    '    P[i] = null; bin = null; u = null;',
    '  }',
    '  var urls = Object.create(null);',
    '  for (var k in K) urls[k] = made[K[k]];',
    '  M.urls = urls; M.chunkId = ID; M.ready = true;',
    '  try { globalThis.dispatchEvent(new Event("qw-skin-media-ready")); } catch (_) {}',
    '})();'
  ].join('\n');
}

/** Main Qianwen pages get the media chunk; the standalone settings window only needs posters for thumbnails. */
export function shouldInjectMediaChunk(target) {
  return !!target && !isSettingsTarget(target);
}

/* ---------------- Qianwen App Detection & Launch ---------------- */

// Registry value -> qianwen.exe: values can be a quoted exe with an icon index ("...\qianwen.exe",0), the uninstaller
// ("...\Uninstall Qianwen.exe") or the install directory. Only a file literally named qianwen.exe is accepted.
export function pickQianwenExeFromRegValue(raw, exists = fs.existsSync) {
  let v = String(raw || '').trim();
  const quoted = /^"([^"]+)"/.exec(v);
  if (quoted) v = quoted[1];
  v = v.replace(/,\s*-?\d+\s*$/, '').trim();
  const exeAt = /^(.*?\.exe)(\s|$)/i.exec(v);
  if (exeAt) v = exeAt[1];
  if (!/^[A-Za-z]:\\/.test(v)) return '';
  // an exe or an icon/other file -> its folder; anything else is the install directory itself
  const dir = /\.[A-Za-z0-9]{2,4}$/.test(v) ? path.win32.dirname(v) : v.replace(/[\\/]+$/, '');
  const tries = [];
  if (/^qianwen\.exe$/i.test(path.win32.basename(v))) tries.push(v);
  tries.push(path.win32.join(dir, 'qianwen.exe'), path.win32.join(dir, 'Application', 'qianwen.exe'));
  return tries.find(t => exists(t)) || '';
}

const WIN_REG_QUERY_PS = [
  // UTF-8 output: reg.exe prints in the OEM/ANSI code page and garbles Chinese user names (C:\Users\张三\...)
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  "$roots = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
  'Get-ItemProperty $roots -ErrorAction SilentlyContinue | Where-Object { "$($_.DisplayName)|$($_.DisplayIcon)|$($_.InstallLocation)|$($_.UninstallString)" -match "qianwen|tongyi" } | ForEach-Object { $_.DisplayIcon; $_.InstallLocation; $_.UninstallString }',
  "foreach ($k in 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\qianwen.exe','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\qianwen.exe') { (Get-ItemProperty $k -ErrorAction SilentlyContinue).'(default)' }"
].join('; ');

function findWindowsQianwenFromRegistry() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_REG_QUERY_PS], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10000
    });
    for (const line of out.split(/\r?\n/)) {
      const hit = pickQianwenExeFromRegValue(line);
      if (hit) return hit;
    }
  } catch (_) {}
  return '';
}

function findQianwenBinary(customBin = '') {
  if (customBin && fs.existsSync(customBin)) {
    return customBin;
  }
  const plat = process.platform;
  if (plat === 'darwin') {
    const candidates = [
      '/Applications/Qianwen.app/Contents/MacOS/Qianwen',
      path.join(HOME_DIR, 'Applications', 'Qianwen.app', 'Contents', 'MacOS', 'Qianwen')
    ];
    return candidates.find(p => fs.existsSync(p)) || '';
  }
  if (plat === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.join(HOME_DIR, 'AppData', 'Local');
    const progFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const progFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const candidates = [
      ...['QianwenApp', 'Qianwen'].flatMap(dir => [
        path.join(progFiles, dir, 'qianwen.exe'),
        path.join(progFiles, dir, 'Application', 'qianwen.exe'),
        path.join(localApp, dir, 'qianwen.exe'),
        path.join(localApp, dir, 'Application', 'qianwen.exe'),
        path.join(localApp, 'Programs', dir, 'qianwen.exe'),
        path.join(progFilesX86, dir, 'qianwen.exe'),
        path.join(progFilesX86, dir, 'Application', 'qianwen.exe')
      ])
    ];
    return candidates.find(p => fs.existsSync(p)) || findWindowsQianwenFromRegistry();
  }
  const linuxCandidates = [
    '/opt/Qianwen/qianwen',
    '/opt/qianwen/qianwen',
    '/usr/bin/qianwen',
    '/usr/local/bin/qianwen',
    path.join(HOME_DIR, '.local', 'bin', 'qianwen')
  ];
  return linuxCandidates.find(p => fs.existsSync(p)) || '';
}

function isQianwenProcessRunning() {
  try {
    if (process.platform === 'darwin') {
      execFileSync('pgrep', ['-x', 'Qianwen'], { stdio: 'ignore' });
      return true;
    }
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Qianwen.exe', '/NH'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
      return /Qianwen\.exe/i.test(out);
    }
    // Linux: match exact executable names only (never `pgrep -f qianwen`, which matches cdp-daemon.mjs itself!)
    for (const procName of ['qianwen', 'Qianwen']) {
      try {
        execFileSync('pgrep', ['-x', procName], { stdio: 'ignore' });
        return true;
      } catch (_) {}
    }
    return false;
  } catch (_) {
    return false;
  }
}

async function quitQianwenGracefully(preferSignal = false, pid = 0) {
  // Windows + known pid (watcher relaunch): close exactly that Qianwen process tree, never every Qianwen.exe by name
  const byPid = process.platform === 'win32' && pid > 0;
  const stillRunning = byPid
    ? () => { try { process.kill(pid, 0); return true; } catch (_) { return false; } }
    : isQianwenProcessRunning;
  try {
    if (process.platform === 'darwin' && preferSignal) {
      // SIGTERM = Chromium's graceful shutdown path (session & cookies flushed); a background agent
      // using AppleScript would trigger a TCC "control Qianwen" prompt instead
      execFileSync('pkill', ['-TERM', '-x', 'Qianwen'], { stdio: 'ignore' });
    } else if (process.platform === 'darwin') {
      execFileSync('osascript', ['-e', 'tell application "Qianwen" to quit'], { stdio: 'ignore', timeout: 3000 });
    } else if (process.platform === 'win32') {
      execFileSync('taskkill', byPid ? ['/T', '/PID', String(pid)] : ['/IM', 'Qianwen.exe'], { stdio: 'ignore', timeout: 4000 });
    } else {
      try { execFileSync('pkill', ['-TERM', '-x', 'qianwen'], { stdio: 'ignore' }); } catch (_) {}
      try { execFileSync('pkill', ['-TERM', '-x', 'Qianwen'], { stdio: 'ignore' }); } catch (_) {}
    }
  } catch (_) {
    // Ignore initial attempt error; we will poll and try safe fallback below
  }
  for (let i = 0; i < 14; i++) {
    await sleep(250);
    if (!stillRunning()) return true;
  }
  // Fallback when TCC blocks AppleScript on macOS or tray-minimize blocks graceful close on Windows
  try {
    if (process.platform === 'darwin') {
      execFileSync('pkill', ['-TERM', '-x', 'Qianwen'], { stdio: 'ignore' });
    } else if (process.platform === 'win32') {
      execFileSync('taskkill', byPid ? ['/T', '/F', '/PID', String(pid)] : ['/T', '/F', '/IM', 'Qianwen.exe'], { stdio: 'ignore', timeout: 4000 });
    }
  } catch (_) {}
  for (let i = 0; i < 14; i++) {
    await sleep(250);
    if (!stillRunning()) return true;
  }
  return !stillRunning();
}

function spawnQianwenWithCdp(binPath, cdpPort) {
  const bundle = process.platform === 'darwin' ? (/^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(binPath) || [])[1] : '';
  if (bundle) {
    // Launch through LaunchServices (= same as clicking the Dock icon) so Qianwen is its own "responsible process":
    // a direct child of node/Terminal would have Qianwen's self-updater writes attributed to us and blocked by
    // macOS App Management ("已阻止 node 修改 Mac 上的 App").
    try {
      execFileSync('open', ['-a', bundle, '--args', `--remote-debugging-port=${cdpPort}`], { stdio: 'ignore', timeout: 8000 });
      return 0;
    } catch (_) {}
  }
  const child = spawn(binPath, [`--remote-debugging-port=${cdpPort}`], {
    detached: true,
    stdio: 'ignore'
  });
  child.unref();
  return child.pid;
}

/* ---------------- Target Matching & Verification ---------------- */

function isSettingsTarget(target) {
  if (!target) return false;
  const url = String(target.url || '');
  return /^chrome:\/\/qianwen-settings(\/|$|\?|#)/i.test(url);
}

/**
 * Critical signing-safety invariant:
 * Qianwen's native `chrome.quarkWirelessSecurityGuardPrivate.sign()` rejects requests
 * with `can not use with devtools` whenever ANY page-level CDP WebSocket is attached to
 * a main Qianwen WebContents (`DevToolsAgentHost::IsAttached`).
 * Therefore, we NEVER hold a persistent page-level CDP session on main Qianwen pages!
 * Only standalone `chrome://qianwen-settings/` windows (which never sign chat APIs) may
 * retain a resident session for live theme synchronization.
 */
export function shouldKeepPageSessionOpen(target, mode = 'attach') {
  return mode !== 'once' && isSettingsTarget(target);
}

function getUrlOrigin(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch (_) {
    return '';
  }
}

export function shouldReprobeOnTargetChange(prevInfo, nextInfo) {
  if (!prevInfo || !nextInfo) return false;
  const prevUrl = String(prevInfo.url || '');
  const nextUrl = String(nextInfo.url || '');
  const prevTitle = String(prevInfo.title || '').trim();
  const nextTitle = String(nextInfo.title || '').trim();

  // Identical url + title (e.g. attached flag toggled or /json/list re-poll): never re-probe!
  if (prevUrl === nextUrl && prevTitle === nextTitle) {
    return false;
  }

  // Origin change (e.g. chrome://newtab <-> https://www.qianwen.com, or external -> Qianwen)
  const prevOrigin = getUrlOrigin(prevUrl);
  const nextOrigin = getUrlOrigin(nextUrl);
  if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin) {
    return true;
  }

  // URL explicitly returning to chrome://newtab from a different URL
  if (prevUrl !== nextUrl && /^chrome:\/\/newtab\/?$/i.test(nextUrl)) {
    return true;
  }

  // Genuine full-document reload / navigation transient titles (only when title actually changed)
  if (
    prevTitle !== nextTitle &&
    (
      !nextTitle ||
      /^(chrome:\/\/newtab\/?|新标签页|new tab|千问|about:blank|loading)$/i.test(nextTitle) ||
      /^https?:\/\//i.test(nextTitle) ||
      /^([a-z0-9-]+\.)*(qianwen\.com|qianwenai\.com|tongyi\.aliyun\.com|tongyi\.com|qwen\.ai)(\/|$)/i.test(nextTitle)
    )
  ) {
    return true;
  }

  return false;
}

function isCandidateTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '');
  if (url === 'chrome://newtab/' || url === 'chrome://newtab') return true;
  if (isSettingsTarget(target)) return true;
  if (/^https:\/\/([^/]*\.)?(qianwen\.com|qianwenai\.com|tongyi\.aliyun\.com|tongyi\.com|qwen\.ai)(\/|$)/i.test(url)) {
    if (/\/desktop-pages\/(launcher|sidebar)/i.test(url)) return false;
    return true;
  }
  return false;
}

const VERIFY_DOM_EXPR = `(() => {
  const html = document.documentElement;
  const rt = globalThis.__QWEN_SKIN_RUNTIME__;
  const st = rt && typeof rt.getSettings === 'function' ? rt.getSettings() : null;
  return {
    href: String(location.href || ''),
    title: String(document.title || ''),
    readyState: String(document.readyState || ''),
    surface: html ? (html.getAttribute('data-qw-surface') || (location.hostname === 'qianwen-settings' ? 'settings' : 'main')) : 'main',
    isQwenRoot: !!(html && html.classList.contains('qwen-root')),
    injected: !!rt,
    pending: !!globalThis.__QWEN_SKIN_CDP_PENDING__,
    cdpMode: !!globalThis.__QWEN_SKIN_CDP_MODE__,
    skinEnabled: st ? st.enabled !== false : true,
    skinId: (html && html.getAttribute('data-qw-skin')) || (st ? st.activeSkinId : null),
    ground: html ? html.getAttribute('data-qw-ground') : null,
    hasRuntimeStyle: !!document.getElementById('qw-skin-runtime-style'),
    hasBackdrop: !!document.getElementById('qw-skin-backdrop-host'),
    hasEntryButton: !!document.getElementById('qw-skin-entry-host'),
    hasIntroHost: !!document.getElementById('qw-skin-intro-host'),
    media: (() => {
      try {
        const M = globalThis.__QWEN_SKIN_MEDIA__;
        const s = M && typeof M.stats === 'function' ? M.stats() : null;
        const bd = globalThis.__QWEN_SKIN_BACKDROP__;
        const ms = bd && typeof bd.getMotionState === 'function' ? bd.getMotionState() : null;
        return {
          registry: !!s,
          ready: !!(M && M.ready),
          tracked: s ? s.tracked : 0,
          playing: s ? s.playing : 0,
          detachedPlaying: s ? s.detachedPlaying : 0,
          fallbackReason: (ms && ms.fallbackReason) || ''
        };
      } catch (_) {
        return null;
      }
    })()
  };
})()`;

// Re-enable a skin the user switched off last time, when they explicitly run the launcher again
const FORCE_ENABLE_PRELUDE =
  'try{var __k="qw-skin-settings-v1",__s=JSON.parse(localStorage.getItem(__k)||"null");' +
  'if(__s&&__s.enabled===false){__s.enabled=true;localStorage.setItem(__k,JSON.stringify(__s));}}catch(_){}\n';

// The user's skin on/off switch lives in the qianwen.com localStorage. Read it from Qianwen's hidden same-origin
// desktop launcher page (never from the main chat WebContents, whose native signing refuses to work while any
// DevTools session is attached), and persist it so the autostart watcher stays idle after the user switched it off.
// The same channel carries the settings panel's uninstall / online-update requests and the update status replies.
// Returns { uninstall, updateRequest, reachable }.
async function syncUserSwitchFromSideTarget(targets, outgoingUpdateStatus = null) {
  const out = { uninstall: false, updateRequest: null, reachable: false };
  const side = (targets || []).find(t => /^https:\/\/[^/]*qianwen\.com\/desktop-pages\//i.test(String(t.url || '')) && t.webSocketDebuggerUrl);
  if (!side) return out;
  let cli = null;
  try {
    cli = await openCdpClient(side.webSocketDebuggerUrl);
    const statusWrite = outgoingUpdateStatus
      ? `localStorage.setItem(${JSON.stringify(UPDATE_STATUS_KEY)}, ${JSON.stringify(JSON.stringify(outgoingUpdateStatus))});`
      : '';
    const res = await cli.send('Runtime.evaluate', {
      expression: `(() => { ${statusWrite} return JSON.stringify([localStorage.getItem("qw-skin-settings-v1"), localStorage.getItem("qw-skin-uninstall-request-v1"), localStorage.getItem(${JSON.stringify(UPDATE_REQUEST_KEY)})]); })()`,
      returnByValue: true
    }, 2000);
    out.reachable = true;
    const [raw, uninstallAt, updateReq] = JSON.parse((res && res.result && res.result.value) || '[]');
    if (uninstallAt) {
      // 设置中心「彻底卸载」: consume the request first (a later re-install must not uninstall itself), then wipe
      await cli.send('Runtime.evaluate', { expression: 'localStorage.removeItem("qw-skin-uninstall-request-v1")' }, 2000).catch(() => {});
      if (Date.now() - Number(uninstallAt) < 10 * 60 * 1000) out.uninstall = true;
    }
    if (updateReq) {
      await cli.send('Runtime.evaluate', { expression: `localStorage.removeItem(${JSON.stringify(UPDATE_REQUEST_KEY)})` }, 2000).catch(() => {});
      try {
        const req = JSON.parse(updateReq);
        if (req && req.id && (req.action === 'check' || req.action === 'apply') && Date.now() - Number(req.at || 0) < 10 * 60 * 1000) {
          out.updateRequest = { id: String(req.id).slice(0, 64), action: req.action };
        }
      } catch (_) {}
    }
    if (typeof raw === 'string' && raw) {
      const st = JSON.parse(raw);
      if (st && typeof st.enabled === 'boolean') writeUserState({ enabled: st.enabled });
    }
  } catch (_) {
  } finally {
    if (cli) { try { cli.close(); } catch (_) {} }
  }
  return out;
}

function isPageReadyForStatus(p) {
  if (!p || !p.injected || !p.hasEntryButton) return false;
  if (!p.skinEnabled || p.skinId === 'native') return true;
  return !!p.hasBackdrop;
}

function isEligibleProbedTarget(target, dom) {
  if (!dom) return false;
  const href = String(dom.href || target.url || '');
  if (href.includes('qw-skin=off')) return false;
  if (isSettingsTarget(target)) return true;
  if (dom.isQwenRoot) return true;
  return /^https:\/\/([^/]*\.)?(qianwen\.com|qianwenai\.com|tongyi\.aliyun\.com|tongyi\.com|qwen\.ai)(\/|$)/i.test(href) &&
    !/\/desktop-pages\/(launcher|sidebar)/i.test(href);
}

async function probeTarget(target) {
  const client = await openCdpClient(target.webSocketDebuggerUrl);
  try {
    const res = await client.send('Runtime.evaluate', {
      expression: VERIFY_DOM_EXPR,
      returnByValue: true
    }, 4000);
    return res?.result?.value || null;
  } finally {
    client.close();
  }
}

async function pushMediaChunk(client, target, mediaChunk) {
  if (!mediaChunk || !shouldInjectMediaChunk(target)) return false;
  try {
    const res = await client.send('Runtime.evaluate', { expression: mediaChunk, returnByValue: false }, 10000);
    return !(res && res.exceptionDetails);
  } catch (_) {
    // posters keep the page fully skinned; the clip simply does not move
    return false;
  }
}

async function injectWithClient(client, target, bundleSource, keepSessionOpen = false, mediaChunk = '') {
  // Enforce signing-safety invariant: never hold a persistent page WS on non-settings tabs
  const allowKeepOpen = !!keepSessionOpen && isSettingsTarget(target);
  if (allowKeepOpen) {
    await client.send('Page.enable', {}, 4000);
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: bundleSource }, 10000);
  }
  const evalRes = await client.send('Runtime.evaluate', {
    expression: bundleSource,
    returnByValue: false
  }, 10000);
  if (evalRes && evalRes.exceptionDetails) {
    throw new Error(evalRes.exceptionDetails.text || 'Injection runtime exception');
  }
  // same short-lived socket, immediately (not after the verify sleep): the posters are already up, the clips follow
  await pushMediaChunk(client, target, mediaChunk);
  await sleep(220);
  let verify = await client.send('Runtime.evaluate', {
    expression: VERIFY_DOM_EXPR,
    returnByValue: true
  }, 4000);
  let status = verify?.result?.value || null;
  if (!status || !status.injected) {
    await sleep(260);
    verify = await client.send('Runtime.evaluate', {
      expression: VERIFY_DOM_EXPR,
      returnByValue: true
    }, 4000);
    status = verify?.result?.value || null;
  }
  if (!allowKeepOpen) {
    client.close();
    return { status, client: null };
  }
  return { status, client };
}

async function injectIntoTarget(target, bundleSource, keepSessionOpen = false, mediaChunk = '') {
  const client = await openCdpClient(target.webSocketDebuggerUrl);
  try {
    return await injectWithClient(client, target, bundleSource, keepSessionOpen, mediaChunk);
  } catch (err) {
    client.close();
    throw err;
  }
}

function writeDaemonState(state) {
  if (pluginFilesGone()) return;
  try {
    fs.mkdirSync(SKIN_HOME, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2));
  } catch (_) {}
}

function readUserState() {
  try {
    const raw = JSON.parse(fs.readFileSync(USER_STATE_FILE, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (_) {
    return {};
  }
}

function writeUserState(patch) {
  try {
    if (pluginFilesGone()) return;
    const prev = readUserState();
    if (Object.keys(patch).every(k => prev[k] === patch[k])) return;
    fs.mkdirSync(SKIN_HOME, { recursive: true });
    fs.writeFileSync(USER_STATE_FILE, JSON.stringify({ ...prev, ...patch, updatedAt: new Date().toISOString() }, null, 2));
  } catch (_) {}
}

function isPidOwnedByDaemon(pid, cdpPort = 0) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell',
        ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name='node.exe' AND ProcessId=${pid}").CommandLine`],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2500 }
      );
      const port = /--port=(\d+)/.exec(out);
      return /cdp-daemon\.mjs/i.test(out) && !/--watch\b/.test(out) && (!cdpPort || !port || Number(port[1]) === cdpPort);
    }
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000
    });
    return /cdp-daemon\.mjs/i.test(out);
  } catch (_) {
    return false;
  }
}

function claimPidFile() {
  fs.mkdirSync(SKIN_HOME, { recursive: true });
  if (fs.existsSync(PID_FILE)) {
    const oldPid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    if (oldPid && oldPid !== process.pid && isPidOwnedByDaemon(oldPid)) {
      try {
        process.kill(oldPid, 'SIGTERM');
      } catch (_) {}
    }
  }
  fs.writeFileSync(PID_FILE, String(process.pid));
}

function releasePidFile() {
  try {
    if (fs.existsSync(PID_FILE)) {
      const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
      if (pid === process.pid) fs.unlinkSync(PID_FILE);
    }
  } catch (_) {}
}

/* ---------------- Online Update (settings panel → daemon) ---------------- */
//
// The settings panel cannot touch files, so "检查更新 / 立即更新" travels the same hidden same-origin channel as
// 「彻底卸载」: the panel writes qw-skin-update-request-v1 into the qianwen.com localStorage, the resident daemon reads
// it through the desktop-pages side target, does the work in Node (GitHub check → git pull, or zip download when git
// is missing / fails → re-run scripts/install.mjs), and writes every phase back as qw-skin-update-status-v1. Any
// failure is surfaced in the panel together with a ready-to-copy prompt for an AI agent to finish the update.

export const UPDATE_REPO_SLUG = 'NanmiCoder/qwen-skin-plugin';
const UPDATE_BRANCH = 'main';
const UPDATE_REPO_URL = `https://github.com/${UPDATE_REPO_SLUG}`;
const UPDATE_REQUEST_KEY = 'qw-skin-update-request-v1';
const UPDATE_STATUS_KEY = 'qw-skin-update-status-v1';
const INSTALL_INFO_FILE = path.join(SKIN_HOME, 'install-info.json');
const UPDATE_CHECK_FILE = path.join(SKIN_HOME, 'update-check.json');
const REPO_DIR = path.join(SKIN_HOME, 'repo');
const UPDATE_AUTO_CHECK_MS = 12 * 60 * 60 * 1000;

export function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split(/[.+-]/).map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split(/[.+-]/).map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// local: { version, commit }  remote: { version, sha }
export function decideUpdate(local, remote) {
  if (!remote) return { available: false, reason: 'unknown' };
  if (remote.version && local.version && compareVersions(remote.version, local.version) > 0) {
    return { available: true, reason: 'version' };
  }
  if (remote.sha && local.commit && !remote.sha.startsWith(local.commit) && !local.commit.startsWith(remote.sha)) {
    // A newer version number always wins; the same number with a different commit is a patch on main
    if (!remote.version || !local.version || compareVersions(remote.version, local.version) >= 0) {
      return { available: true, reason: 'commit' };
    }
  }
  return { available: false, reason: 'latest' };
}

function readJsonFile(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : null;
  } catch (_) {
    return null;
  }
}

function gitAvailable() {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', timeout: 4000 });
    return true;
  } catch (_) {
    return false;
  }
}

function readRepoHead(dir) {
  if (!fs.existsSync(path.join(dir, '.git'))) return '';
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).trim();
  } catch (_) {
    return '';
  }
}

export function readLocalBuildInfo(extDir) {
  const manifest = readJsonFile(path.join(extDir, 'manifest.json')) || {};
  const info = readJsonFile(INSTALL_INFO_FILE) || {};
  const commit = String(info.commit || '') || readRepoHead(REPO_DIR);
  return {
    version: String(manifest.version || ''),
    commit,
    source: info.source || (fs.existsSync(path.join(REPO_DIR, '.git')) ? 'git' : fs.existsSync(REPO_DIR) ? 'zip' : 'local'),
    installedAt: info.installedAt || ''
  };
}

// Online update runs inside a daemon started by launchd / HKCU Run, which has no proxy env vars, and Node's fetch
// ignores proxies anyway. Most users reach GitHub through a system proxy (Clash etc.), so resolve it once and hand
// it to curl / git child processes explicitly.
let cachedProxyEnv = null;
export function parseScutilProxy(out) {
  const v = k => { const m = new RegExp(`^\\s*${k}\\s*:\\s*(\\S+)`, 'm').exec(out || ''); return m ? m[1] : ''; };
  if (v('HTTPSEnable') === '1' && v('HTTPSProxy')) return `http://${v('HTTPSProxy')}:${v('HTTPSPort') || 80}`;
  if (v('HTTPEnable') === '1' && v('HTTPProxy')) return `http://${v('HTTPProxy')}:${v('HTTPPort') || 80}`;
  if (v('SOCKSEnable') === '1' && v('SOCKSProxy')) return `socks5h://${v('SOCKSProxy')}:${v('SOCKSPort') || 1080}`;
  return '';
}
export function parseWinProxyServer(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (!s.includes('=')) return /^[a-z]+:\/\//i.test(s) ? s : `http://${s}`;
  const parts = Object.fromEntries(s.split(';').map(x => x.split('=').map(y => y.trim())).filter(x => x.length === 2));
  const hp = parts.https || parts.http;
  if (hp) return /^[a-z]+:\/\//i.test(hp) ? hp : `http://${hp}`;
  if (parts.socks) return `socks5h://${parts.socks}`;
  return '';
}
function resolveProxyEnv() {
  if (cachedProxyEnv) return cachedProxyEnv;
  const e = process.env;
  let proxy = e.https_proxy || e.HTTPS_PROXY || e.http_proxy || e.HTTP_PROXY || e.all_proxy || e.ALL_PROXY || '';
  if (!proxy) {
    try {
      if (process.platform === 'darwin') {
        proxy = parseScutilProxy(execFileSync('scutil', ['--proxy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }));
      } else if (process.platform === 'win32') {
        const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
        const en = execFileSync('reg', ['query', key, '/v', 'ProxyEnable'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
        if (/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(en)) {
          const srv = execFileSync('reg', ['query', key, '/v', 'ProxyServer'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
          const m = /ProxyServer\s+REG_SZ\s+(.+)$/im.exec(srv);
          proxy = parseWinProxyServer(m && m[1]);
        }
      }
    } catch (_) {}
  }
  cachedProxyEnv = proxy
    ? { http_proxy: proxy, https_proxy: proxy, HTTP_PROXY: proxy, HTTPS_PROXY: proxy, no_proxy: '127.0.0.1,localhost', NO_PROXY: '127.0.0.1,localhost' }
    : {};
  return cachedProxyEnv;
}

let curlOk = null;
function curlAvailable() {
  if (curlOk === null) {
    try {
      execFileSync('curl', ['--version'], { stdio: 'ignore', timeout: 4000 });
      curlOk = true;
    } catch (_) {
      curlOk = false;
    }
  }
  return curlOk;
}

async function nodeFetch(url, ms, headers, toFile = '', onBytes = null) {
  if (typeof fetch !== 'function') throw new Error('当前 Node.js 版本过低（缺少 fetch），请升级到 Node.js 18+');
  const ctrl = new AbortController();
  // The timer covers the whole body, not just the headers
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!toFile) return await res.text();
    const out = fs.createWriteStream(toFile);
    let got = 0;
    try {
      for await (const chunk of res.body) {
        got += chunk.length;
        if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
        if (onBytes) onBytes(got);
      }
    } finally {
      await new Promise(r => out.end(r));
    }
    return '';
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error(`请求超时（${Math.round(ms / 1000)}s）`);
    throw err;
  } finally {
    clearTimeout(t);
  }
}

// GET a URL as text, or stream it into toFile (onBytes(n) reports progress). curl first: it honours the proxy env.
async function httpGet(url, { timeoutMs = 15000, headers = {}, toFile = '', onBytes = null } = {}) {
  const ua = { 'User-Agent': 'qwen-skin-plugin-updater', ...headers };
  if (curlAvailable()) {
    const args = ['-fsSL', '--connect-timeout', '15', '--max-time', String(Math.ceil(timeoutMs / 1000))];
    // Abort a stalled transfer (< 1 KB/s for 45 s) instead of waiting for the hard limit
    if (toFile) args.push('--speed-limit', '1024', '--speed-time', '45', '-o', toFile);
    for (const [k, v] of Object.entries(ua)) args.push('-H', `${k}: ${v}`);
    args.push(url);
    let ticker = null;
    if (toFile && onBytes) {
      ticker = setInterval(() => {
        try { onBytes(fs.statSync(toFile).size); } catch (_) {}
      }, 1000);
    }
    const r = await runCmd('curl', args, { timeout: timeoutMs + 5000, env: resolveProxyEnv() });
    if (ticker) clearInterval(ticker);
    if (r.code === 0) return r.stdout;
    const curlErr = tailText(r.stderr, 200) || `curl exit ${r.code}`;
    // curl exit 22 = HTTP error status: the network path works, so don't retry the same URL without the proxy
    if (r.code === 22) throw new Error(curlErr);
    try {
      return await nodeFetch(url, timeoutMs, ua, toFile, onBytes);
    } catch (err) {
      throw new Error(`${curlErr}；${err.message}`);
    }
  }
  return nodeFetch(url, timeoutMs, ua, toFile, onBytes);
}

function runCmd(cmd, args, { cwd, timeout = 120000, env } = {}) {
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let done = false;
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: env ? { ...process.env, ...env } : process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stdout, stderr: String(err && err.message || err) });
      return;
    }
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill('SIGKILL'); } catch (_) {}
      resolve({ code: -1, stdout, stderr: `${stderr}\n命令超时（${Math.round(timeout / 1000)}s）: ${cmd} ${args.join(' ')}`.trim() });
    }, timeout);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', err => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err && err.message || err) });
    });
    child.on('close', code => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function tailText(s, n = 400) {
  const t = String(s || '').trim();
  return t.length > n ? '…' + t.slice(-n) : t;
}

async function fetchRemoteInfo() {
  const errors = [];
  let sha = '';
  let date = '';
  let message = '';
  try {
    const j = JSON.parse(await httpGet(`https://api.github.com/repos/${UPDATE_REPO_SLUG}/commits/${UPDATE_BRANCH}`, { timeoutMs: 15000, headers: { Accept: 'application/vnd.github+json' } }));
    sha = String(j.sha || '');
    date = String((j.commit && j.commit.committer && j.commit.committer.date) || '');
    message = String((j.commit && j.commit.message) || '').split('\n')[0].slice(0, 160);
  } catch (err) {
    errors.push(`GitHub API: ${err.message}`);
  }
  if (!sha && gitAvailable()) {
    // git honours the user's own proxy settings, which Node's fetch does not
    const r = await runCmd('git', ['ls-remote', `${UPDATE_REPO_URL}.git`, `refs/heads/${UPDATE_BRANCH}`], { timeout: 25000, env: resolveProxyEnv() });
    const m = /^([0-9a-f]{40})\s/m.exec(r.stdout || '');
    if (m) sha = m[1];
    else errors.push(`git ls-remote: ${tailText(r.stderr, 200) || `exit ${r.code}`}`);
  }
  let version = '';
  try {
    version = String(JSON.parse(await httpGet(`https://raw.githubusercontent.com/${UPDATE_REPO_SLUG}/${sha || UPDATE_BRANCH}/extension/manifest.json`, { timeoutMs: 15000 })).version || '');
  } catch (err) {
    errors.push(`manifest: ${err.message}`);
  }
  if (!sha && !version) {
    throw new Error(`无法连接 GitHub 获取最新版本（${errors.join('；')}）`);
  }
  return { sha, version, date, message };
}

async function extractZip(zipFile, destDir) {
  const attempts = [];
  if (process.platform === 'win32') {
    attempts.push(['tar', ['-xf', zipFile, '-C', destDir]]);
    attempts.push(['powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`]]);
  } else {
    if (process.platform === 'darwin') attempts.push(['ditto', ['-x', '-k', zipFile, destDir]]);
    attempts.push(['unzip', ['-q', '-o', zipFile, '-d', destDir]]);
    attempts.push(['tar', ['-xf', zipFile, '-C', destDir]]);
  }
  attempts.push(['python3', ['-m', 'zipfile', '-e', zipFile, destDir]]);
  attempts.push(['python', ['-m', 'zipfile', '-e', zipFile, destDir]]);
  const errs = [];
  for (const [cmd, args] of attempts) {
    const r = await runCmd(cmd, args, { timeout: 180000 });
    if (r.code === 0) return;
    errs.push(`${cmd}: ${tailText(r.stderr, 120) || `exit ${r.code}`}`);
  }
  throw new Error(`解压更新包失败（${errs.join('；')}）`);
}

function findRepoRoot(dir, depth = 0) {
  if (fs.existsSync(path.join(dir, 'scripts', 'install.mjs')) && fs.existsSync(path.join(dir, 'extension', 'manifest.json'))) return dir;
  if (depth > 2) return '';
  for (const name of fs.readdirSync(dir)) {
    const sub = path.join(dir, name);
    try {
      if (fs.statSync(sub).isDirectory()) {
        const hit = findRepoRoot(sub, depth + 1);
        if (hit) return hit;
      }
    } catch (_) {}
  }
  return '';
}

async function updateRepoViaGit() {
  const r = await runCmd('git', ['-C', REPO_DIR, 'pull', '--ff-only', 'origin', UPDATE_BRANCH], { timeout: 240000, env: { ...resolveProxyEnv(), GIT_TERMINAL_PROMPT: '0' } });
  if (r.code !== 0) throw new Error(`git pull 失败：${tailText(r.stderr || r.stdout, 300) || `exit ${r.code}`}`);
  return readRepoHead(REPO_DIR);
}

async function updateRepoViaZip(remoteSha, onBytes) {
  const work = path.join(SKIN_HOME, `update-tmp-${Date.now()}`);
  const zipFile = path.join(work, 'repo.zip');
  const unpack = path.join(work, 'unpacked');
  fs.mkdirSync(unpack, { recursive: true });
  try {
    const ref = remoteSha || `refs/heads/${UPDATE_BRANCH}`;
    await httpGet(`https://codeload.github.com/${UPDATE_REPO_SLUG}/zip/${ref}`, { timeoutMs: 8 * 60 * 1000, toFile: zipFile, onBytes });
    await extractZip(zipFile, unpack);
    const root = findRepoRoot(unpack);
    if (!root) throw new Error('更新包结构异常：未找到 scripts/install.mjs');
    // Swap atomically-ish: old repo aside, new one in, then drop the old one
    const backup = path.join(SKIN_HOME, `repo.old-${Date.now()}`);
    if (fs.existsSync(REPO_DIR)) fs.renameSync(REPO_DIR, backup);
    try {
      fs.renameSync(root, REPO_DIR);
    } catch (err) {
      if (fs.existsSync(backup) && !fs.existsSync(REPO_DIR)) fs.renameSync(backup, REPO_DIR);
      throw err;
    }
    try { fs.rmSync(backup, { recursive: true, force: true }); } catch (_) {}
    return remoteSha || '';
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (_) {}
  }
}

async function runUpdateInstaller(commit, source, extDir, cdpPort) {
  const installer = path.join(REPO_DIR, 'scripts', 'install.mjs');
  if (!fs.existsSync(installer)) throw new Error(`更新后的仓库缺少安装器: ${installer}`);
  const args = [installer, '--json', '--no-clipboard'];
  if (cdpPort) args.push(`--port=${cdpPort}`);
  const defaultExt = path.join(SKIN_HOME, 'extension');
  if (extDir && path.resolve(extDir) !== path.resolve(defaultExt) && path.resolve(extDir).startsWith(path.resolve(SKIN_HOME) + path.sep)) {
    args.push('--target', extDir);
  }
  if (readUserState().autostart === false) args.push('--no-autostart');
  const r = await runCmd(process.execPath, args, {
    cwd: REPO_DIR,
    timeout: 180000,
    env: { QW_SKIN_INSTALL_COMMIT: commit || '', QW_SKIN_INSTALL_SOURCE: source }
  });
  let summary = null;
  try {
    const s = r.stdout || '';
    summary = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  } catch (_) {}
  if (r.code !== 0 || !summary || summary.ok !== true) {
    throw new Error(`重新安装失败：${tailText(r.stderr || r.stdout, 300) || `exit ${r.code}`}`);
  }
  return summary;
}

// Full check (+ optional apply). onPhase(statusPatch) is called for every visible step.
export async function performUpdate({ action, extDir, cdpPort, onPhase }) {
  const local = readLocalBuildInfo(extDir);
  const base = { local: { version: local.version, commit: local.commit, source: local.source } };
  onPhase({ ...base, phase: 'checking' });
  const remote = await fetchRemoteInfo();
  const decision = decideUpdate(local, remote);
  const checked = { ...base, remote, reason: decision.reason };
  try {
    fs.writeFileSync(UPDATE_CHECK_FILE, JSON.stringify({ checkedAt: Date.now(), local, remote, available: decision.available }, null, 2));
  } catch (_) {}
  if (action !== 'apply') {
    return { ...checked, phase: decision.available ? 'available' : 'uptodate' };
  }
  onPhase({ ...checked, phase: 'downloading' });
  let commit = '';
  let method = '';
  const gitErrors = [];
  if (fs.existsSync(path.join(REPO_DIR, '.git')) && gitAvailable()) {
    try {
      commit = await updateRepoViaGit();
      method = 'git';
    } catch (err) {
      gitErrors.push(err.message);
    }
  }
  if (!method) {
    try {
      let lastReport = 0;
      commit = await updateRepoViaZip(remote.sha, bytes => {
        if (Date.now() - lastReport < 1000) return;
        lastReport = Date.now();
        onPhase({ ...checked, phase: 'downloading', method: 'zip', downloadedBytes: bytes });
      });
      method = 'zip';
    } catch (err) {
      throw new Error([...gitErrors, `下载更新包失败：${err.message}`].join('；'));
    }
  }
  onPhase({ ...checked, phase: 'installing', method });
  const summary = await runUpdateInstaller(commit, method, extDir, cdpPort);
  // Stamp the result ourselves too: an older installer pulled from GitHub may not write install-info.json
  try {
    const manifest = readJsonFile(path.join(extDir, 'manifest.json')) || {};
    fs.writeFileSync(INSTALL_INFO_FILE, JSON.stringify({
      ...(readJsonFile(INSTALL_INFO_FILE) || {}),
      version: String(manifest.version || ''),
      commit: commit || readRepoHead(REPO_DIR),
      source: method,
      repoDir: REPO_DIR,
      installedAt: new Date().toISOString()
    }, null, 2));
  } catch (_) {}
  const after = readLocalBuildInfo(extDir);
  return {
    ...checked,
    phase: 'done',
    method,
    installed: { version: after.version, commit: after.commit || commit },
    autostart: !!(summary.autostart && summary.autostart.ok)
  };
}

export function shouldAutoCheck(now = Date.now()) {
  const last = readJsonFile(UPDATE_CHECK_FILE);
  return !last || !last.checkedAt || now - Number(last.checkedAt) >= UPDATE_AUTO_CHECK_MS;
}


/* ---------------- Modes ---------------- */

async function runStatus(opts) {
  const result = {
    ok: false,
    cdpPort: opts.cdpPort,
    cdpReachable: false,
    qianwenRunning: isQianwenProcessRunning(),
    pages: []
  };
  try {
    if (process.platform === 'win32' && !(await windowsCdpOwner(opts.cdpPort))) {
      throw new Error(`未检测到千问监听换肤端口 ${opts.cdpPort}`);
    }
    const targets = await httpGetJson(`http://127.0.0.1:${opts.cdpPort}/json/list`, 2000);
    result.cdpReachable = true;
    const candidates = targets.filter(isCandidateTarget);
    for (const t of candidates) {
      try {
        const dom = await probeTarget(t);
        result.pages.push({ targetId: t.id, targetUrl: t.url, ...dom });
      } catch (err) {
        result.pages.push({ targetId: t.id, targetUrl: t.url, error: err.message });
      }
    }
    result.ok = result.pages.some(isPageReadyForStatus);
  } catch (err) {
    result.error = err.message;
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    console.log(result.ok
      ? `✓ 千问皮肤已实装生效（CDP :${opts.cdpPort}，${result.pages.filter(p => p.injected).length} 个千问页面已注入）`
      : `✗ 未检测到生效的千问皮肤（cdpReachable=${result.cdpReachable}, qianwenRunning=${result.qianwenRunning}）`);
    for (const p of result.pages) {
      const m = p.media;
      const mediaTxt = m ? ` media=${m.ready ? 'ready' : 'none'} playing=${m.playing} detached=${m.detachedPlaying}${m.fallbackReason ? ` fallback=${m.fallbackReason}` : ''}` : '';
      console.log(`  - ${p.href || p.targetUrl} | injected=${p.injected} skin=${p.skinId} style=${p.hasRuntimeStyle} backdrop=${p.hasBackdrop} entry=${p.hasEntryButton}${mediaTxt}`);
    }
  }
  process.exit(result.ok ? 0 : 1);
}

async function runTeardown(opts) {
  const result = {
    ok: true,
    action: 'teardown',
    cdpPort: opts.cdpPort,
    purgeData: !!opts.purgeData,
    stoppedDaemon: false,
    cleanedPages: 0
  };

  // 0) Full uninstall: remove the autostart watcher FIRST, otherwise it would re-inject behind our back
  if (opts.purgeData) {
    result.autostart = unregisterAutostart();
    result.stoppedProcesses = stopOtherPluginProcesses();
    try { fs.rmSync(USER_STATE_FILE, { force: true }); } catch (_) {}
  }

  // 1) Immediately tear down injected runtime, Shadow DOM hosts & optional local data in live Qianwen pages
  try {
    const targets = await httpGetJson(`http://127.0.0.1:${opts.cdpPort}/json/list`, 2000);
    const candidates = Array.isArray(targets) ? targets.filter(isCandidateTarget) : [];
    const teardownExpr = `(async () => {
      const purge = ${opts.purgeData ? 'true' : 'false'};
      try {
        const rt = globalThis.__QWEN_SKIN_RUNTIME__;
        if (rt && typeof rt.teardownFromPage === 'function') {
          await rt.teardownFromPage({ purgeData: purge, showNotice: false });
        } else {
          if (globalThis.__QWEN_SKIN_TOKEN_ENGINE__ && globalThis.__QWEN_SKIN_TOKEN_ENGINE__.clear) {
            globalThis.__QWEN_SKIN_TOKEN_ENGINE__.clear();
          }
          if (globalThis.__QWEN_SKIN_BACKDROP__ && globalThis.__QWEN_SKIN_BACKDROP__.disable) {
            globalThis.__QWEN_SKIN_BACKDROP__.disable();
          }
          if (globalThis.__QWEN_SKIN_SETTINGS_HOOK__ && globalThis.__QWEN_SKIN_SETTINGS_HOOK__.destroy) {
            globalThis.__QWEN_SKIN_SETTINGS_HOOK__.destroy();
          }
        }
      } catch (_) {}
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
      if (purge) {
        try {
          for (const k of ['qw-skin-settings-v1', 'qw-skin-custom-meta-v1', 'qw-skin-intro-daily-v1', 'qw-skin-entry-top-v1', 'qwSkinEntryBottomPx']) {
            localStorage.removeItem(k);
          }
        } catch (_) {}
        try {
          if (typeof indexedDB !== 'undefined' && indexedDB && typeof indexedDB.deleteDatabase === 'function') {
            indexedDB.deleteDatabase('qwSkinPackDB');
          }
        } catch (_) {}
      }
      try {
        const M = globalThis.__QWEN_SKIN_MEDIA__;
        if (M && typeof M.revokeAll === 'function') M.revokeAll();
        else if (M && M.urls) for (const k of Object.keys(M.urls)) { try { URL.revokeObjectURL(M.urls[k]); } catch (_) {} }
      } catch (_) {}
      try { delete globalThis.__QWEN_SKIN_MEDIA__; } catch (_) { globalThis.__QWEN_SKIN_MEDIA__ = undefined; }
      try { delete globalThis.__QWEN_SKIN_RUNTIME__; } catch (_) { globalThis.__QWEN_SKIN_RUNTIME__ = undefined; }
      try { globalThis.__QWEN_SKIN_CDP_PENDING__ = false; } catch (_) {}
      return true;
    })()`;

    for (const t of candidates) {
      let client = null;
      try {
        client = await openCdpClient(t.webSocketDebuggerUrl);
        await client.send('Runtime.evaluate', {
          expression: teardownExpr,
          awaitPromise: true,
          returnByValue: true
        }, 4000);
        result.cleanedPages++;
      } catch (_) {
        // Ignore transient targets
      } finally {
        if (client) {
          try { client.close(); } catch (_) {}
        }
      }
    }
  } catch (_) {
    // CDP not reachable (Qianwen not running or not in CDP mode) — safe to proceed
  }

  // 2) Stop running background daemon cleanly (closes persistent CDP sessions so reloads stay 100% native)
  if (fs.existsSync(PID_FILE)) {
    try {
      const oldPid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
      if (oldPid && oldPid !== process.pid && isPidOwnedByDaemon(oldPid)) {
        try {
          process.kill(oldPid, 'SIGTERM');
          result.stoppedDaemon = true;
        } catch (_) {}
      }
      fs.rmSync(PID_FILE, { force: true });
    } catch (_) {}
  }
  try { fs.rmSync(STATE_FILE, { force: true }); } catch (_) {}

  if (opts.wipeHome) result.wiped = wipeSkinHome();

  if (opts.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else if (!opts.wipeHome) {
    console.log(
      `✓ 已实时卸除千问页面皮肤（清理 ${result.cleanedPages} 个活跃页面，后台守护${result.stoppedDaemon ? '已停止' : '未运行'}）`
    );
  }
  process.exit(0);
}

async function runResident(opts) {
  // A watcher from an older install can still have this child queued during an upgrade.
  if (process.platform === 'win32' && opts.fromWatch && opts.mode === 'launch') return;
  const { server, port: assetPort } = await startAssetServer(opts.extDir, opts.assetPort === opts.cdpPort ? 0 : opts.assetPort);
  const assetBaseUrl = `http://127.0.0.1:${assetPort}/`;
  const bundleSource = buildInjectionBundle(opts.extDir, assetBaseUrl);
  const mediaChunk = buildMediaChunk(opts.extDir);

  const cleanup = () => {
    releasePidFile();
    try { server.close(); } catch (_) {}
  };
  process.on('SIGINT', () => { cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });

  if (opts.mode !== 'once') {
    claimPidFile();
  }

  // A user-initiated launch (one-click launcher) always means "I want my skin": re-arm the persistent switch
  const forceEnableUntil = opts.mode === 'launch' && !opts.fromWatch ? Date.now() + 90 * 1000 : 0;
  if (forceEnableUntil) writeUserState({ enabled: true });

  // Launch mode: ensure Qianwen is running with --remote-debugging-port
  if (opts.mode === 'launch') {
    let cdpReady = false;
    try {
      await httpGetJson(`http://127.0.0.1:${opts.cdpPort}/json/version`, 1200);
      const existingTargets = await httpGetJson(`http://127.0.0.1:${opts.cdpPort}/json/list`, 1200);
      const hasQwenTarget = Array.isArray(existingTargets) && existingTargets.some(isCandidateTarget);
      if (process.platform === 'win32' ? await windowsCdpOwner(opts.cdpPort) : hasQwenTarget || isQianwenProcessRunning()) {
        cdpReady = true;
      } else {
        cleanup();
        console.error(
          `✗ 端口 127.0.0.1:${opts.cdpPort} 已被其他浏览器/调试进程占用，请释放该端口或通过 --port=19223 指定新端口`
        );
        process.exit(1);
      }
    } catch (_) {}

    // A shortcut may have started Qianwen with the right switch milliseconds before the launcher.
    // The listener comes up later. Let the resident loop wait for it without closing that process.
    if (!cdpReady && process.platform === 'win32') {
      cdpReady = findQianwenMainProcess(true)?.port === opts.cdpPort;
    }
    if (!cdpReady) {
      const qwBin = findQianwenBinary(opts.binPath);
      if (!qwBin) {
        cleanup();
        console.error('✗ 未找到千问桌面端可执行文件（Qianwen.app / Qianwen.exe），可通过环境变量 QW_SKIN_QIANWEN_BIN 指定路径');
        process.exit(1);
      }
      if (opts.fromWatch) {
        // Re-check right before touching Qianwen: same process, still freshly opened, still without CDP.
        // Anything else (a second-instance hand-off, an old session, Qianwen already gone) is left alone.
        const now = findQianwenMainProcess(true);
        if (!now || now.port || now.ageSec > FRESH_LAUNCH_SEC + 15 || (opts.expectPid && now.pid !== opts.expectPid)) {
          cleanup();
          console.error(`watch relaunch skipped: Qianwen ${now ? `${now.pid} age ${Math.round(now.ageSec)}s port ${now.port}` : 'gone'} (expected ${opts.expectPid || '-'})`);
          process.exit(0);
        }
      }
      if (isQianwenProcessRunning() && !opts.noRestart) {
        if (!opts.json) console.log('✦ 检测到千问未开启换肤通道，正在平滑重启千问桌面端...');
        const exited = await quitQianwenGracefully(opts.fromWatch, opts.fromWatch ? opts.expectPid : 0);
        if (!exited) {
          cleanup();
          console.error('✗ 无法自动退出当前运行中的千问（可能被系统弹窗拦截或最小化驻留托盘）。请先手动完全退出千问（macOS 按 ⌘Q / Windows 右键托盘退出），再重新运行一键启动器。');
          process.exit(1);
        }
        await sleep(500);
      }
      if (!opts.json) console.log(`✦ 正在以零侵入换肤模式启动千问（CDP :${opts.cdpPort}）...`);
      spawnQianwenWithCdp(qwBin, opts.cdpPort);
    }
  }

  const injectedTargets = new Map();
  // ONLY chrome://qianwen-settings/ targets are ever stored in attachedClients!
  // Main Qianwen tabs MUST NEVER keep an open page-level CDP WS (breaks quarkWirelessSecurityGuardPrivate.sign).
  const attachedClients = new Map();
  const skippedTargets = new Map(); // targetId -> last skipped url (prevents 8MB/900ms storm on non-Qwen newtab)
  const lastTargetInfo = new Map(); // targetId -> { url, title }
  let browserClient = null;
  let wakeTimer = null;
  let wakeResolver = null;
  let lastSettingsSyncAt = 0;
  let hadConnection = false;
  let consecutiveMisses = 0;
  let onceAttempts = 0;
  let nextSwitchSyncAt = 0;
  let updateJob = null;
  let pendingUpdateStatus = null;
  let lastUpdateStatus = null;
  let restartAfterUpdate = false;
  let nextAutoCheckAt = Date.now() + 45 * 1000;

  function pushUpdateStatus(status) {
    lastUpdateStatus = { ...status, at: Date.now() };
    pendingUpdateStatus = lastUpdateStatus;
    nextSwitchSyncAt = 0;
    wakeLoop(0);
  }

  function startUpdateJob(req) {
    if (updateJob) {
      // A second click while busy: just re-send where we are
      if (lastUpdateStatus) pushUpdateStatus({ ...lastUpdateStatus, id: req.id });
      return;
    }
    const meta = { id: req.id, action: req.action, auto: !!req.auto };
    updateJob = performUpdate({
      action: req.action,
      extDir: opts.extDir,
      cdpPort: opts.cdpPort,
      onPhase: patch => pushUpdateStatus({ ...meta, ...patch })
    }).then(result => {
      pushUpdateStatus({ ...meta, ...result });
      if (result.phase === 'done') restartAfterUpdate = true;
    }).catch(err => {
      const local = readLocalBuildInfo(opts.extDir);
      pushUpdateStatus({
        ...meta,
        phase: 'error',
        error: String((err && err.message) || err).slice(0, 900),
        local: { version: local.version, commit: local.commit, source: local.source },
        remote: lastUpdateStatus && lastUpdateStatus.remote ? lastUpdateStatus.remote : null
      });
    }).finally(() => {
      updateJob = null;
    });
  }

  function syncDaemonStateFile() {
    if (opts.mode === 'once') return;
    writeDaemonState({
      running: true,
      pid: process.pid,
      cdpPort: opts.cdpPort,
      assetPort,
      detachedMainPages: true,
      attachedSettingsClients: attachedClients.size,
      injectedPages: Array.from(injectedTargets.values())
    });
  }

  function wakeLoop(delayMs = 0) {
    if (wakeTimer) {
      clearTimeout(wakeTimer);
      wakeTimer = null;
    }
    if (delayMs > 0) {
      wakeTimer = setTimeout(() => {
        wakeTimer = null;
        if (wakeResolver) {
          const fn = wakeResolver;
          wakeResolver = null;
          fn();
        }
      }, delayMs);
      return;
    }
    if (wakeResolver) {
      const fn = wakeResolver;
      wakeResolver = null;
      fn();
    }
  }

  function waitWithWake(ms) {
    return new Promise(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        if (wakeResolver === done) wakeResolver = null;
        resolve();
      };
      const t = setTimeout(done, ms);
      wakeResolver = done;
    });
  }

  // Browser-level CDP monitor (ws://.../devtools/browser/<id> + Target.setDiscoverTargets):
  // Zero interference with page-level DevToolsAgentHost::IsAttached / native signing!
  async function ensureBrowserMonitor() {
    if (opts.mode === 'once') return;
    if (browserClient && !browserClient.isClosed()) return;
    let cli = null;
    try {
      const ver = await httpGetJson(`http://127.0.0.1:${opts.cdpPort}/json/version`, 1500);
      if (!ver || !ver.webSocketDebuggerUrl) return;
      cli = await openCdpClient(ver.webSocketDebuggerUrl);
      cli.onEvent((method, params) => {
        const info = params && params.targetInfo;
        if (method === 'Target.targetCreated' && info && info.type === 'page') {
          const id = info.targetId;
          if (!lastTargetInfo.has(id)) {
            lastTargetInfo.set(id, { url: info.url || '', title: info.title || '' });
          }
          if (!injectedTargets.has(id) && isCandidateTarget({ type: 'page', url: info.url, webSocketDebuggerUrl: 'ws://placeholder' })) {
            wakeLoop(140);
          }
        } else if (method === 'Target.targetInfoChanged' && info && info.type === 'page') {
          const id = info.targetId;
          const prev = lastTargetInfo.get(id);
          const next = { url: info.url || '', title: info.title || '' };
          lastTargetInfo.set(id, next);
          if (prev && prev.url === next.url && prev.title === next.title) {
            return;
          }
          if (injectedTargets.has(id) && !isSettingsTarget(next) && shouldReprobeOnTargetChange(prev, next)) {
            injectedTargets.delete(id);
            skippedTargets.delete(id);
            wakeLoop(240);
          } else if (!injectedTargets.has(id) && isCandidateTarget({ type: 'page', url: next.url, webSocketDebuggerUrl: 'ws://placeholder' })) {
            const skipRec = skippedTargets.get(id);
            if (!skipRec || skipRec.retryAt !== Infinity || skipRec.url !== next.url) {
              if (skipRec && skipRec.url !== next.url) skippedTargets.delete(id);
              wakeLoop(180);
            }
          }
        } else if (method === 'Target.targetDestroyed' && params && params.targetId) {
          const id = params.targetId;
          const hadState = injectedTargets.has(id) || attachedClients.has(id);
          lastTargetInfo.delete(id);
          injectedTargets.delete(id);
          skippedTargets.delete(id);
          const settingsCli = attachedClients.get(id);
          if (settingsCli) {
            try { settingsCli.close(); } catch (_) {}
            attachedClients.delete(id);
          }
          if (hadState) {
            syncDaemonStateFile();
          }
        }
      });
      cli.onClose(() => {
        if (browserClient === cli) browserClient = null;
      });
      await cli.send('Target.setDiscoverTargets', { discover: true }, 4000);
      browserClient = cli;
    } catch (_) {
      if (cli && cli !== browserClient) {
        try { cli.close(); } catch (_) {}
      }
      // Fall back cleanly to /json/list polling if browser WS is momentarily unavailable
    }
  }

  const READ_MAIN_STATE_EXPR = `(() => {
    const rt = globalThis.__QWEN_SKIN_RUNTIME__;
    if (!rt) return null;
    const s = rt.getSettings();
    const active = rt.getActiveSkin ? rt.getActiveSkin() : null;
    const safeActive = active && active.isCustom ? {
      schemaVersion: 1, id: active.id, name: active.name, baseGround: active.baseGround,
      isCustom: true, tokens: active.tokens, defaults: active.defaults
    } : null;
    return {
      focused: typeof document !== 'undefined' && (document.hasFocus() || document.visibilityState === 'visible'),
      settings: s,
      customActiveSkin: safeActive
    };
  })()`;

  // Ephemeral (<30ms) connect-read-close ONLY invoked on-demand when chrome://qianwen-settings/ is open!
  async function readMainSyncState(candidates) {
    let fallbackState = null;
    const mainCandidates = (candidates || []).filter(t => t && !isSettingsTarget(t) && injectedTargets.has(t.id));
    for (const target of mainCandidates) {
      let cli = null;
      try {
        cli = await openCdpClient(target.webSocketDebuggerUrl);
        const res = await cli.send('Runtime.evaluate', {
          expression: READ_MAIN_STATE_EXPR,
          returnByValue: true
        }, 2000);
        const val = res && res.result && res.result.value;
        if (val && val.settings) {
          if (val.focused) return { settings: val.settings, customActiveSkin: val.customActiveSkin };
          if (!fallbackState) fallbackState = { settings: val.settings, customActiveSkin: val.customActiveSkin };
        }
      } catch (_) {
        // Ignore transient read errors
      } finally {
        if (cli) {
          try { cli.close(); } catch (_) {}
        }
      }
    }
    return fallbackState;
  }

  async function syncSettingsToSettingsWindows(mainState) {
    if (!mainState || !mainState.settings) return;
    const serialized = JSON.stringify(mainState);
    const desiredSkin = mainState.settings.enabled === false ? 'native' : mainState.settings.activeSkinId;
    for (const [id, status] of injectedTargets.entries()) {
      if (!status || status.surface !== 'settings') continue;
      const cli = attachedClients.get(id);
      if (!cli || cli.isClosed()) continue;
      try {
        // Verify each settings window's actual applied state so reload never gets stuck on an older preamble
        await cli.send('Runtime.evaluate', {
          expression: `(() => {
            const rt = globalThis.__QWEN_SKIN_RUNTIME__;
            if (!rt || typeof rt.applyExternalSettings !== 'function') return;
            const __st = ${serialized};
            const cur = typeof rt.getSettings === 'function' ? rt.getSettings() : null;
            const curKey = cur ? JSON.stringify({ s: cur, active: (rt.getActiveSkin && rt.getActiveSkin()?.id) || null }) : '';
            const nextKey = JSON.stringify({ s: __st.settings, active: ${JSON.stringify(desiredSkin)} });
            if (globalThis.__QW_LAST_SETTINGS_SYNC__ !== ${JSON.stringify(serialized)} || curKey !== nextKey) {
              globalThis.__QW_LAST_SETTINGS_SYNC__ = ${JSON.stringify(serialized)};
              rt.applyExternalSettings(__st.settings, __st.customActiveSkin);
            }
          })()`,
          returnByValue: false
        }, 2500);
      } catch (_) {}
    }
  }

  const cleanupAll = () => {
    if (wakeTimer) {
      clearTimeout(wakeTimer);
      wakeTimer = null;
    }
    if (browserClient) {
      try { browserClient.close(); } catch (_) {}
      browserClient = null;
    }
    for (const c of attachedClients.values()) {
      try { c.close(); } catch (_) {}
    }
    attachedClients.clear();
    cleanup();
  };
  process.removeAllListeners('SIGINT');
  process.removeAllListeners('SIGTERM');
  process.on('SIGINT', () => { cleanupAll(); process.exit(0); });
  process.on('SIGTERM', () => { cleanupAll(); process.exit(0); });

  // Resident loop: browser-level Target.setDiscoverTargets + zero persistent page WS on main Qianwen tabs
  while (true) {
    if (pluginFilesGoneFor(6000)) {
      cleanupAll();
      process.exit(0);
    }
    let targets = null;
    try {
      if (process.platform === 'win32' && !(await windowsCdpOwner(opts.cdpPort))) {
        throw new Error('Qianwen CDP listener not ready');
      }
      targets = await httpGetJson(`http://127.0.0.1:${opts.cdpPort}/json/list`, 1800);
      hadConnection = true;
      consecutiveMisses = 0;
    } catch (_) {
      consecutiveMisses++;
      if (opts.mode === 'once' && consecutiveMisses >= 4) {
        cleanupAll();
        const out = { ok: false, error: `无法连接到千问 CDP 端口 127.0.0.1:${opts.cdpPort}` };
        if (opts.json) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
        else console.error(`✗ ${out.error}`);
        process.exit(1);
      }
      // If Qianwen exited cleanly after we were attached, exit daemon cleanly too
      if (hadConnection && consecutiveMisses >= 7) {
        writeDaemonState({ running: false, reason: 'qianwen_exited', cdpPort: opts.cdpPort });
        cleanupAll();
        process.exit(0);
      }
      // Initial startup wait cap (45s)
      if (!hadConnection && consecutiveMisses >= 38) {
        cleanupAll();
        console.error(`✗ 等待千问 CDP 端口 127.0.0.1:${opts.cdpPort} 超时`);
        process.exit(1);
      }
      await sleep(1200);
      continue;
    }

    await ensureBrowserMonitor();

    if (opts.mode !== 'once' && Date.now() >= nextSwitchSyncAt) {
      // Poll faster while an update is running or a reply is waiting, so the panel's progress feels live
      nextSwitchSyncAt = Date.now() + (updateJob || pendingUpdateStatus ? 1200 : 4000);
      const outgoing = pendingUpdateStatus;
      const side = await syncUserSwitchFromSideTarget(targets, outgoing);
      if (side.reachable && outgoing && pendingUpdateStatus === outgoing) pendingUpdateStatus = null;
      if (side.updateRequest) startUpdateJob(side.updateRequest);
      if (!updateJob && Date.now() >= nextAutoCheckAt) {
        nextAutoCheckAt = Date.now() + 60 * 60 * 1000;
        if (shouldAutoCheck()) startUpdateJob({ id: `auto-${Date.now()}`, action: 'check', auto: true });
      }
      if (side.uninstall) {
        // Leave our own CDP sessions first so the teardown below talks to clean pages, then remove everything
        cleanupAll();
        await runTeardown({ ...opts, purgeData: true, wipeHome: true, json: false });
      }
    }

    const candidates = targets.filter(isCandidateTarget);
    const activeIds = new Set(candidates.map(t => t.id));

    // Seed / sync lastTargetInfo snapshot and detect any target change if browser WS missed an event
    for (const target of candidates) {
      const prev = lastTargetInfo.get(target.id);
      const next = { url: target.url || '', title: target.title || '' };
      if (prev && injectedTargets.has(target.id) && !isSettingsTarget(target) && shouldReprobeOnTargetChange(prev, next)) {
        injectedTargets.delete(target.id);
        skippedTargets.delete(target.id);
      }
      lastTargetInfo.set(target.id, next);
    }

    let removedStaleTargets = false;
    for (const oldId of injectedTargets.keys()) {
      const cli = attachedClients.get(oldId);
      if (!activeIds.has(oldId) || (cli && cli.isClosed())) {
        injectedTargets.delete(oldId);
        removedStaleTargets = true;
        if (cli) {
          try { cli.close(); } catch (_) {}
          attachedClients.delete(oldId);
        }
      }
    }
    if (removedStaleTargets) {
      syncDaemonStateFile();
    }

    for (const oldId of skippedTargets.keys()) {
      if (!activeIds.has(oldId)) skippedTargets.delete(oldId);
    }
    for (const oldId of lastTargetInfo.keys()) {
      if (!activeIds.has(oldId)) lastTargetInfo.delete(oldId);
    }

    for (const target of candidates) {
      if (injectedTargets.has(target.id)) continue;
      const skipRec = skippedTargets.get(target.id);
      if (skipRec && skipRec.url === target.url && Date.now() < skipRec.retryAt) continue;
      let sharedCli = null;
      try {
        // Single short-lived socket for probe + inject (closes immediately on main pages!)
        sharedCli = await openCdpClient(target.webSocketDebuggerUrl);
        const preRes = await sharedCli.send('Runtime.evaluate', {
          expression: VERIFY_DOM_EXPR,
          returnByValue: true
        }, 4000);
        const preDom = preRes?.result?.value || null;

        if (!isEligibleProbedTarget(target, preDom)) {
          sharedCli.close();
          sharedCli = null;
          const href = String((preDom && preDom.href) || target.url || '');
          const isKillSwitch = href.includes('qw-skin=off');
          const prevMisses = skipRec && skipRec.url === target.url ? skipRec.misses : 0;
          const nextMisses = preDom && preDom.readyState === 'complete' ? prevMisses + 1 : prevMisses;
          skippedTargets.set(target.id, {
            url: target.url,
            misses: nextMisses,
            // A cold newtab can finish loading before Qianwen hydrates its root, without changing URL or title.
            retryAt: isKillSwitch ? Infinity : nextMisses >= 5 ? Date.now() + 10000 : 0
          });
          if (!isKillSwitch && preDom && preDom.readyState && preDom.readyState !== 'complete') {
            wakeLoop(280);
          }
          continue;
        }
        skippedTargets.delete(target.id);

        const keepOpen = shouldKeepPageSessionOpen(target, opts.mode);

        // If a main Qianwen page is ALREADY injected (e.g. daemon hot-restarted), record it & stay 100% detached!
        if (preDom && preDom.injected && !keepOpen) {
          // hot restart: a runtime that has the media registry but never got its clips gets them now (same socket)
          if (preDom.media && preDom.media.registry && !preDom.media.ready) {
            await pushMediaChunk(sharedCli, target, mediaChunk);
          }
          sharedCli.close();
          sharedCli = null;
          if (isSettingsTarget(target) || isPageReadyForStatus(preDom)) injectedTargets.set(target.id, preDom);
          if (!isSettingsTarget(target) && typeof preDom.skinEnabled === 'boolean') {
            writeUserState({ enabled: preDom.skinEnabled });
          }
          syncDaemonStateFile();
          continue;
        }

        // If a main page is still mid-reload (`loading` without qwen-root), wait briefly before sending 4 MB bundle
        if (!isSettingsTarget(target) && preDom && preDom.readyState === 'loading' && !preDom.isQwenRoot) {
          sharedCli.close();
          sharedCli = null;
          wakeLoop(260);
          continue;
        }

        let targetBundle = bundleSource;
        if (forceEnableUntil && Date.now() < forceEnableUntil && !isSettingsTarget(target)) {
          targetBundle = FORCE_ENABLE_PRELUDE + bundleSource;
        }
        if (isSettingsTarget(target)) {
          const mainState = await readMainSyncState(candidates);
          lastSettingsSyncAt = Date.now();
          const preamble = mainState
            ? `globalThis.__QWEN_SKIN_SURFACE__ = "settings"; globalThis.__QWEN_SKIN_INITIAL_SETTINGS__ = ${JSON.stringify(mainState.settings)}; globalThis.__QWEN_SKIN_EXTERNAL_ACTIVE__ = ${JSON.stringify(mainState.customActiveSkin || null)};\n`
            : `globalThis.__QWEN_SKIN_SURFACE__ = "settings";\n`;
          targetBundle = preamble + bundleSource;
        }
        const { status, client } = await injectWithClient(sharedCli, target, targetBundle, keepOpen, mediaChunk);
        sharedCli = null;
        if (status && status.injected) {
          if (isSettingsTarget(target) || isPageReadyForStatus(status)) injectedTargets.set(target.id, status);
          if (!isSettingsTarget(target) && typeof status.skinEnabled === 'boolean') {
            writeUserState({ enabled: status.skinEnabled });
          }
          if (client && keepOpen) {
            attachedClients.set(target.id, client);
            const targetId = target.id;
            client.onClose(() => {
              if (attachedClients.get(targetId) === client) {
                attachedClients.delete(targetId);
                injectedTargets.delete(targetId);
                syncDaemonStateFile();
              }
            });
          } else if (client) {
            client.close();
          }
          if (!opts.json) {
            console.log(
              `✓ 已实装注入千问页面: ${status.href} | surface=${status.surface || 'main'} | skin=${status.skinId} | style=${status.hasRuntimeStyle} | backdrop=${status.hasBackdrop} | entry=${status.hasEntryButton}`
            );
          }
          syncDaemonStateFile();
        } else {
          if (client) client.close();
          // Navigation can replace the document between evaluating the bundle and verifying it.
          wakeLoop(320);
        }
      } catch (err) {
        if (sharedCli) {
          try { sharedCli.close(); } catch (_) {}
        }
        // Page might still be navigating; retry on next poll tick
        if (!opts.json && opts.mode === 'once') {
          console.error(`! 注入暂未就绪 (${target.url}): ${err.message}`);
        }
      }
    }

    // Keep any open chrome://qianwen-settings/ window live-synced with main window skin state.
    // Strictly skipped when no settings window is open (0 CDP touches to main tabs in normal chat!).
    if (opts.mode !== 'once') {
      const hasSettingsWin = Array.from(injectedTargets.values()).some(p => p && p.surface === 'settings');
      if (hasSettingsWin && Date.now() - lastSettingsSyncAt >= 1500) {
        lastSettingsSyncAt = Date.now();
        const mainState = await readMainSyncState(candidates);
        if (mainState) {
          await syncSettingsToSettingsWindows(mainState);
        }
      }
    }

    if (opts.mode === 'once') {
      onceAttempts++;
      const pages = Array.from(injectedTargets.values());
      const ok = pages.some(isPageReadyForStatus);
      if (ok || onceAttempts >= 3) {
        const out = { ok, cdpPort: opts.cdpPort, assetPort, pages };
        if (opts.json) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
        cleanupAll();
        process.exit(ok ? 0 : 1);
      }
    }

    if (restartAfterUpdate && !pendingUpdateStatus) {
      // The 'done' reply reached the page: hand over to a fresh daemon running the new code + new skin bundle.
      // Pages keep their current runtime until reloaded (the panel offers 「立即生效」), then get the new bundle.
      restartAfterUpdate = false;
      const extArg = opts.extDir ? [`--ext-dir=${opts.extDir}`] : [];
      cleanupAll();
      spawnDaemonChild(['--attach', `--port=${opts.cdpPort}`, ...extArg]);
      process.exit(0);
    }

    await waitWithWake(1200);
  }
}

/* ---------------- Persistent Watcher (autostart) ---------------- */
//
// Chromium-based Qianwen only opens its DevTools port when started with --remote-debugging-port, and it is a
// single-instance app (a 2nd launch just focuses the 1st). So "skin on every normal launch" works like this:
//   macOS/Linux user opens Qianwen -> watcher sees a *fresh* main process without the
//   port (age <= FRESH_LAUNCH_SEC)  ->  graceful SIGTERM + relaunch with the port  ->  resident daemon injects.
// A Qianwen that has already been running for a while is never restarted (the user may be mid-conversation).
// Nothing inside Qianwen.app / Qianwen.exe is ever touched.

const FRESH_LAUNCH_SEC = 25;

// On Windows the shortcut supplies the port at cold start. Validate the actual listener before attaching,
// including after a fast app restart or a port collision with an ordinary Chromium browser.
let verifiedWinBrowser = { url: '', pid: 0 };
async function windowsCdpOwner(port) {
  try {
    const version = await httpGetJson(`http://127.0.0.1:${port}/json/version`, 1000);
    const url = version?.webSocketDebuggerUrl;
    if (!url) return 0;
    if (url === verifiedWinBrowser.url) return verifiedWinBrowser.pid;
    const rows = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', timeout: 4000 });
    for (const line of rows.split(/\r?\n/)) {
      const [proto, local, remote, , pid] = line.trim().split(/\s+/);
      if (proto !== 'TCP' || local !== `127.0.0.1:${port}` || remote !== '0.0.0.0:0' || !/^\d+$/.test(pid)) continue;
      const task = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 4000 });
      verifiedWinBrowser = { url, pid: /^"qianwen\.exe",/im.test(task) ? Number(pid) : 0 };
      return verifiedWinBrowser.pid;
    }
  } catch (_) {}
  return 0;
}

// The plugin files were deleted (uninstall by hand / by an agent / by our own wipe): every background process must
// go away quietly — and never recreate ~/.qianwen-skins (logs, pid files, state) behind the user's back.
function pluginFilesGone() {
  return !fs.existsSync(__filename);
}

// Exit decisions need the files to stay gone for a while: a re-install overwrites cdp-daemon.mjs and must not make a
// running watcher think the plugin was uninstalled (it would remove the brand-new login item).
let filesGoneSince = 0;
function pluginFilesGoneFor(ms) {
  if (!pluginFilesGone()) { filesGoneSince = 0; return false; }
  if (!filesGoneSince) filesGoneSince = Date.now();
  return Date.now() - filesGoneSince >= ms;
}

function watchLog(msg) {
  if (pluginFilesGone()) return;
  try {
    fs.mkdirSync(SKIN_HOME, { recursive: true });
    try {
      if (fs.statSync(WATCH_LOG_FILE).size > 512 * 1024) fs.renameSync(WATCH_LOG_FILE, WATCH_LOG_FILE + '.1');
    } catch (_) {}
    fs.appendFileSync(WATCH_LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`);
  } catch (_) {}
}

export function parseEtime(raw) {
  // [[dd-]hh:]mm:ss
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(raw || '').trim());
  if (!m) return Infinity;
  return (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+m[3]) * 60 + (+m[4]);
}

function parseCdpPortFromArgs(args) {
  const m = /--remote-debugging-port=(\d+)/.exec(String(args || ''));
  return m ? Number(m[1]) : 0;
}

let winPidCache = { key: '', main: null, at: 0 };

// CIM lines "pid|ageSec|exePath|commandLine" -> the browser process (no --type=). When several qualify — e.g. a
// short-lived second instance forwarding a shortcut click to an already-running Qianwen — the OLDEST one is the real
// main process. An unparsable age counts as old, so a parsing hiccup can never make us restart a running session.
export function pickWinMainProcess(out) {
  let main = null;
  for (const line of String(out || '').split(/\r?\n/)) {
    const [pid, age, exe, ...rest] = line.split('|');
    const cmd = rest.join('|');
    if (!/^\d+$/.test(String(pid || '').trim()) || /--type=/.test(cmd)) continue;
    const ageSec = /^\s*\d+\s*$/.test(String(age || '')) ? Number(age) : Number.POSITIVE_INFINITY;
    if (!main || ageSec > main.ageSec) main = { pid: Number(pid), ageSec, port: parseCdpPortFromArgs(cmd), exe: String(exe || '').trim() };
  }
  return main;
}

// -> { pid, ageSec, port, exe? } of Qianwen's main browser process, or null
function findQianwenMainProcess(fresh = false) {
  try {
    if (process.platform === 'darwin') {
      const out = execFileSync('ps', ['-axo', 'pid=,etime=,command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
      for (const line of out.split('\n')) {
        const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
        if (!m) continue;
        if (!/\/Qianwen\.app\/Contents\/MacOS\/Qianwen(\s|$)/.test(m[3])) continue;
        return { pid: +m[1], ageSec: parseEtime(m[2]), port: parseCdpPortFromArgs(m[3]) };
      }
      return null;
    }
    if (process.platform === 'win32') {
      const list = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Qianwen.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 });
      const pids = [...list.matchAll(/"Qianwen\.exe","(\d+)"/gi)].map(m => m[1]).sort();
      if (!pids.length) { winPidCache = { key: '', main: null, at: 0 }; return null; }
      const key = pids.join(',');
      if (!fresh && key === winPidCache.key && winPidCache.main) {
        const age = winPidCache.main.ageSec + (Date.now() - winPidCache.at) / 1000;
        return { ...winPidCache.main, ageSec: age };
      }
      const ps = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter "Name=\'Qianwen.exe\'" | ForEach-Object { "$($_.ProcessId)|$([int]((Get-Date)-$_.CreationDate).TotalSeconds)|$($_.ExecutablePath)|$($_.CommandLine)" }';
      const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 6000 });
      const main = pickWinMainProcess(out);
      winPidCache = { key, main, at: Date.now() };
      return main;
    }
    const out = execFileSync('ps', ['-eo', 'pid=,etimes=,args='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
    for (const line of out.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)(.*)$/.exec(line);
      if (!m) continue;
      if (!/^(qianwen|Qianwen)$/.test(path.basename(m[3])) || /--type=/.test(m[4])) continue;
      return { pid: +m[1], ageSec: +m[2], port: parseCdpPortFromArgs(m[4]) };
    }
    return null;
  } catch (_) {
    return null;
  }
}

function isResidentDaemonAlive(cdpPort) {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    if (!pid) return false;
    process.kill(pid, 0);
    return isPidOwnedByDaemon(pid, cdpPort);
  } catch (_) {
    return false;
  }
}

function isPidWatcher(pid) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2500, windowsHide: true });
      return /cdp-daemon\.mjs/i.test(out) && /--watch/.test(out);
    }
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 });
    return /cdp-daemon\.mjs/i.test(out) && /--watch/.test(out);
  } catch (_) {
    return false;
  }
}

function stopWatcherProcess() {
  try {
    const pid = Number(fs.readFileSync(WATCH_PID_FILE, 'utf8').trim());
    if (pid && pid !== process.pid && isPidWatcher(pid)) {
      try { process.kill(pid, 'SIGTERM'); } catch (_) {}
    }
  } catch (_) {}
  try { fs.rmSync(WATCH_PID_FILE, { force: true }); } catch (_) {}
}

function spawnDaemonChild(args) {
  if (pluginFilesGone()) return 0;
  fs.mkdirSync(SKIN_HOME, { recursive: true });
  const outFd = fs.openSync(path.join(SKIN_HOME, 'cdp-daemon.log'), 'a');
  const child = spawn(process.execPath, [__filename, ...args], { detached: true, windowsHide: true, stdio: ['ignore', outFd, outFd] });
  child.unref();
  try { fs.closeSync(outFd); } catch (_) {}
  return child.pid;
}

async function runWatch(opts) {
  // The user may remove the entire installation while the watcher is running.
  // Keep the shortcut cleanup available until our login item has been removed too.
  let winEntryScript = '';
  if (process.platform === 'win32') {
    try { winEntryScript = fs.readFileSync(path.join(__dirname, 'windows-launch-entries.ps1'), 'utf8'); } catch (_) {}
  }
  // Newest watcher wins (re-install / login item / LaunchAgent restart never leaves two of us running)
  stopWatcherProcess();
  fs.mkdirSync(SKIN_HOME, { recursive: true });
  fs.writeFileSync(WATCH_PID_FILE, String(process.pid));
  const release = () => {
    try {
      if (Number(fs.readFileSync(WATCH_PID_FILE, 'utf8').trim()) === process.pid) fs.rmSync(WATCH_PID_FILE, { force: true });
    } catch (_) {}
  };
  process.on('SIGINT', () => { release(); process.exit(0); });
  process.on('SIGTERM', () => { release(); process.exit(0); });
  watchLog(`watcher started (pid ${process.pid}, cdp :${opts.cdpPort})`);

  const handledPids = new Set();
  const relaunchLog = [];
  let cooldownUntil = 0;
  let daemonCheckAt = 0;
  let daemonAlive = false;
  const extArg = opts.extDir ? [`--ext-dir=${opts.extDir}`] : [];

  while (true) {
    await sleep(700);
    if (pluginFilesGoneFor(6000)) {
      // Deleted without the uninstaller: take our own login item with us, then leave without touching the disk
      removeAutostartEntries(winEntryScript);
      process.exit(0);
    }
    const st = readUserState();
    if (st.autostart === false) {
      watchLog('autostart switched off -> watcher exits');
      release();
      process.exit(0);
    }
    if (st.enabled === false) continue; // user switched the skin off: stay out of the way
    if (Date.now() < cooldownUntil) continue;

    // Windows is attach-only. A bare exe, deep link, or shared shortcut must never cause a background taskkill.
    const win = process.platform === 'win32';
    const main = win ? { pid: await windowsCdpOwner(opts.cdpPort), port: opts.cdpPort } : findQianwenMainProcess();
    if (!main?.pid) {
      daemonAlive = false;
      continue;
    }

    if (main.port) {
      // Qianwen already has its CDP channel (our relaunch or the one-click launcher): make sure a daemon serves it
      if (Date.now() >= daemonCheckAt) {
        daemonAlive = isResidentDaemonAlive(main.port);
        daemonCheckAt = Date.now() + (daemonAlive ? 5000 : 1500);
      }
      if (!daemonAlive) {
        const pid = spawnDaemonChild(['--attach', `--port=${main.port}`, ...extArg]);
        watchLog(`Qianwen ${main.pid} has CDP :${main.port} but no daemon -> attach daemon ${pid}`);
        daemonAlive = true;
        daemonCheckAt = Date.now() + 8000;
        cooldownUntil = Date.now() + 4000;
      }
      continue;
    }

    if (handledPids.has(main.pid)) continue;
    handledPids.add(main.pid);
    if (handledPids.size > 64) handledPids.delete(handledPids.values().next().value);
    if (main.ageSec > FRESH_LAUNCH_SEC) {
      watchLog(`Qianwen ${main.pid} has been running ${Math.round(main.ageSec)}s without CDP -> leave it alone (skin returns on next launch)`);
      continue;
    }
    const now = Date.now();
    while (relaunchLog.length && now - relaunchLog[0] > 5 * 60 * 1000) relaunchLog.shift();
    if (relaunchLog.length >= 3) {
      watchLog(`Qianwen ${main.pid}: 3 relaunches within 5 min -> back off`);
      continue;
    }
    relaunchLog.push(now);
    const binArg = main.exe && fs.existsSync(main.exe) ? [`--bin=${main.exe}`] : [];
    const pid = spawnDaemonChild(['--launch', '--from-watch', `--expect-pid=${main.pid}`, `--port=${opts.cdpPort}`, ...binArg, ...extArg]);
    watchLog(`Qianwen ${main.pid} opened normally (${Math.round(main.ageSec)}s ago) -> relaunch with CDP via daemon ${pid}`);
    cooldownUntil = Date.now() + 15000;
    daemonAlive = true;
    daemonCheckAt = Date.now() + 15000;
  }
}

function resolveStableNodePath() {
  // Prefer a node that survives nvm / volta version switches
  // Windows: skip per-shell / app-bundled node copies (fnm multishell, Qianwen's own agent runtime, temp dirs)
  const ephemeral = /fnm_multishells|[\\/]Temp[\\/]|qwen-agent|[\\/]Qianwen(App)?[\\/]/i;
  const cands = process.platform === 'win32'
    ? [
        ...(ephemeral.test(process.execPath) ? [] : [process.execPath]),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe')
      ]
    : ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node', process.execPath];
  return cands.find(p => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } }) || process.execPath;
}

function xmlEscape(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function updateWindowsLaunchEntries(mode, opts = {}) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(__dirname, 'windows-launch-entries.ps1'), '-Mode', mode];
  if (mode === 'Install') {
    const bin = findQianwenBinary(opts.binPath);
    if (!bin) return { shortcuts: [], warnings: ['安装千问后，请重新运行皮肤安装器以配置换肤快捷方式。'] };
    args.push('-QianwenExe', bin, '-Port', String(opts.cdpPort), '-DaemonPath', __filename);
  }
  const out = execFileSync('powershell', args, { encoding: 'utf8', timeout: 20000 });
  return JSON.parse(out.trim());
}

function registerAutostart(opts) {
  const nodeBin = resolveStableNodePath();
  const watchArgs = [__filename, '--watch', `--port=${opts.cdpPort}`];
  if (opts.extDir) watchArgs.push(`--ext-dir=${opts.extDir}`);
  writeUserState({ autostart: true });
  try {
    if (process.platform === 'darwin') {
      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${['/bin/sh', '-c', '[ -f "$1" ] || exit 0; exec "$0" "$@"', nodeBin, ...watchArgs].map(a => `    <string>${xmlEscape(a)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>AbandonProcessGroup</key><true/>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin</string></dict>
  <key>StandardOutPath</key><string>${xmlEscape(WATCH_LOG_FILE)}</string>
  <key>StandardErrorPath</key><string>${xmlEscape(WATCH_LOG_FILE)}</string>
</dict>
</plist>
`;
      fs.mkdirSync(path.dirname(LAUNCH_AGENT_PLIST), { recursive: true });
      fs.writeFileSync(LAUNCH_AGENT_PLIST, plist);
      const domain = `gui/${process.getuid()}`;
      try { execFileSync('launchctl', ['bootout', `${domain}/${LAUNCH_AGENT_LABEL}`], { stdio: 'ignore', timeout: 5000 }); } catch (_) {}
      // bootout finishes asynchronously: a bootstrap fired right after it can fail with "Input/output error" and leave
      // no watcher at all, so retry until launchd really knows the job
      const loaded = () => { try { execFileSync('launchctl', ['print', `${domain}/${LAUNCH_AGENT_LABEL}`], { stdio: 'ignore', timeout: 3000 }); return true; } catch (_) { return false; } };
      const nap = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      for (let i = 0; i < 25 && loaded(); i++) nap(200); // wait for the old job to be fully gone
      for (let i = 0; i < 25 && !loaded(); i++) {
        if (i) nap(400);
        try { execFileSync('launchctl', ['bootstrap', domain, LAUNCH_AGENT_PLIST], { stdio: 'ignore', timeout: 5000 }); } catch (_) {
          try { execFileSync('launchctl', ['load', '-w', LAUNCH_AGENT_PLIST], { stdio: 'ignore', timeout: 5000 }); } catch (_) {}
        }
      }
      if (!loaded()) return { ok: false, method: 'LaunchAgent', path: LAUNCH_AGENT_PLIST, error: 'launchctl bootstrap failed' };
      return { ok: true, method: 'LaunchAgent', path: LAUNCH_AGENT_PLIST };
    }
    if (process.platform === 'win32') {
      const q = a => `""${a}""`;
      // Never pop a Windows Script Host error at login: fall back to node on PATH, and do nothing if the plugin is gone
      const vbs = [
        `' qwen-skin-plugin: hidden autostart watcher (keeps the Qianwen skin after restarts)`,
        'On Error Resume Next',
        'Set fso = CreateObject("Scripting.FileSystemObject")',
        `nodeBin = "${nodeBin}"`,
        'If Not fso.FileExists(nodeBin) Then nodeBin = "node.exe"',
        `If fso.FileExists("${__filename}") Then CreateObject("WScript.Shell").Run """" & nodeBin & """ ${watchArgs.map(q).join(' ')}", 0, False`,
        ''
      ].join('\r\n');
      fs.mkdirSync(SKIN_HOME, { recursive: true });
      // UTF-16LE + BOM: wscript reads it as Unicode, so Chinese / spaced Windows user names keep working
      fs.writeFileSync(WIN_WATCH_VBS, '\ufeff' + vbs, 'utf16le');
      execFileSync('reg', ['add', WIN_RUN_KEY, '/v', WIN_RUN_VALUE, '/t', 'REG_SZ', '/d', `wscript.exe "${WIN_WATCH_VBS}"`, '/f'], { stdio: 'ignore', timeout: 5000 });
      const entries = updateWindowsLaunchEntries('Install', opts);
      spawnDetachedWatcher(nodeBin, watchArgs);
      return { ok: true, method: 'HKCU Run', path: WIN_WATCH_VBS, ...entries };
    }
    const shq = a => `"${String(a).replace(/(["\\$`])/g, '\\$1')}"`;
    const desktop = `[Desktop Entry]
Type=Application
Name=Qianwen Skin Watcher
Comment=Keeps the Qianwen skin after restarts (qwen-skin-plugin)
Exec=${[nodeBin, ...watchArgs].map(shq).join(' ')}
NoDisplay=true
X-GNOME-Autostart-enabled=true
`;
    fs.mkdirSync(path.dirname(LINUX_AUTOSTART), { recursive: true });
    fs.writeFileSync(LINUX_AUTOSTART, desktop);
    spawnDetachedWatcher(nodeBin, watchArgs);
    return { ok: true, method: 'XDG autostart', path: LINUX_AUTOSTART };
  } catch (err) {
    return { ok: false, method: process.platform, error: err && err.message ? err.message : String(err) };
  }
}

function spawnDetachedWatcher(nodeBin, watchArgs) {
  const child = spawn(nodeBin, watchArgs, { detached: true, windowsHide: true, stdio: 'ignore' });
  child.unref();
}

// Login item only (no state writes): used when the plugin files are already gone
function removeAutostartEntries(winEntryScript = '') {
  try {
    if (process.platform === 'darwin') {
      try { fs.rmSync(LAUNCH_AGENT_PLIST, { force: true }); } catch (_) {}
      // bootout last: it also stops this very process when we are the LaunchAgent's watcher
      try { execFileSync('launchctl', ['bootout', `gui/${process.getuid()}/${LAUNCH_AGENT_LABEL}`], { stdio: 'ignore', timeout: 5000 }); } catch (_) {}
    } else if (process.platform === 'win32') {
      try { execFileSync('reg', ['delete', WIN_RUN_KEY, '/v', WIN_RUN_VALUE, '/f'], { stdio: 'ignore', timeout: 5000 }); } catch (_) {}
      try { fs.rmSync(WIN_WATCH_VBS, { force: true }); } catch (_) {}
      if (winEntryScript) {
        execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `& {\n${winEntryScript}\n} -Mode Remove`],
          { stdio: 'ignore', timeout: 20000 });
      }
    } else {
      try { fs.rmSync(LINUX_AUTOSTART, { force: true }); } catch (_) {}
    }
  } catch (_) {}
}

// Every other process running THIS installed cdp-daemon.mjs (watchers, resident / attach / launch daemons) — not just
// the ones recorded in pid files, so a duplicate watcher from a concurrent install can never survive an uninstall.
function stopOtherPluginProcesses() {
  const me = path.resolve(__filename).toLowerCase();
  const pids = [];
  try {
    if (process.platform === 'win32') {
      const ps = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter "CommandLine like \'%cdp-daemon.mjs%\'" | ForEach-Object { "$($_.ProcessId)|$($_.CommandLine)" }';
      const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 });
      for (const line of out.split(/\r?\n/)) {
        const i = line.indexOf('|');
        if (i > 0 && line.slice(i + 1).toLowerCase().includes(me)) pids.push(Number(line.slice(0, i)));
      }
    } else {
      const out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
      for (const line of out.split('\n')) {
        const m = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (m && m[2].toLowerCase().includes(me)) pids.push(Number(m[1]));
      }
    }
  } catch (_) {}
  const stopped = [];
  for (const pid of pids) {
    if (!pid || pid === process.pid) continue;
    try { process.kill(pid, 'SIGTERM'); stopped.push(pid); } catch (_) {}
  }
  return stopped;
}

// Remove ~/.qianwen-skins entirely (settings-panel uninstall). Windows keeps our own log handle open until we exit,
// so whatever is still locked is removed by a hidden helper a moment after this process is gone.
function wipeSkinHome() {
  try { process.chdir(HOME_DIR); } catch (_) {}
  try { fs.rmSync(SKIN_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (_) {}
  if (!fs.existsSync(SKIN_HOME)) return { ok: true, path: SKIN_HOME };
  if (process.platform === 'win32') {
    try {
      const helper = spawn('cmd.exe', ['/d', '/c', `ping -n 4 127.0.0.1 >nul & rmdir /s /q "${SKIN_HOME}"`], {
        detached: true, windowsHide: true, stdio: 'ignore', cwd: HOME_DIR
      });
      helper.unref();
      return { ok: true, path: SKIN_HOME, deferred: true };
    } catch (_) {}
  }
  return { ok: false, path: SKIN_HOME };
}

function unregisterAutostart() {
  const removed = [];
  try {
    if (process.platform === 'darwin') {
      try { execFileSync('launchctl', ['bootout', `gui/${process.getuid()}/${LAUNCH_AGENT_LABEL}`], { stdio: 'ignore', timeout: 5000 }); } catch (_) {}
      if (fs.existsSync(LAUNCH_AGENT_PLIST)) { fs.rmSync(LAUNCH_AGENT_PLIST, { force: true }); removed.push(LAUNCH_AGENT_PLIST); }
    } else if (process.platform === 'win32') {
      try { execFileSync('reg', ['delete', WIN_RUN_KEY, '/v', WIN_RUN_VALUE, '/f'], { stdio: 'ignore', timeout: 5000 }); removed.push(`${WIN_RUN_KEY}\\${WIN_RUN_VALUE}`); } catch (_) {}
      if (fs.existsSync(WIN_WATCH_VBS)) { fs.rmSync(WIN_WATCH_VBS, { force: true }); removed.push(WIN_WATCH_VBS); }
      updateWindowsLaunchEntries('Remove');
    } else if (fs.existsSync(LINUX_AUTOSTART)) {
      fs.rmSync(LINUX_AUTOSTART, { force: true });
      removed.push(LINUX_AUTOSTART);
    }
    stopWatcherProcess();
    if (fs.existsSync(SKIN_HOME)) writeUserState({ autostart: false });
    return { ok: true, method: process.platform === 'darwin' ? 'LaunchAgent' : process.platform === 'win32' ? 'HKCU Run' : 'XDG autostart', removed };
  } catch (err) {
    return { ok: false, method: process.platform, error: err && err.message ? err.message : String(err), removed };
  }
}

/* ---------------- Main Entry ---------------- */

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch (_) {
    return path.resolve(p);
  }
}

function isSameScriptPath(a, b) {
  const ra = safeRealpath(a);
  const rb = safeRealpath(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function spawnDetachedSelf(rawArgv) {
  fs.mkdirSync(SKIN_HOME, { recursive: true });
  const logFile = path.join(SKIN_HOME, 'cdp-daemon.log');
  const outFd = fs.openSync(logFile, 'a');
  const childArgs = [__filename, ...rawArgv.filter(a => a !== '--daemonize')];
  const child = spawn(process.execPath, childArgs, {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', outFd, outFd]
  });
  child.unref();
  try { fs.closeSync(outFd); } catch (_) {}
  return child.pid;
}

const isDirectRun =
  process.argv[1] && isSameScriptPath(process.argv[1], __filename);

if (isDirectRun) {
  const rawArgv = process.argv.slice(2);
  const opts = parseArgs(rawArgv);
  if (opts.daemonize && opts.mode !== 'status' && opts.mode !== 'teardown') {
    const pid = spawnDetachedSelf(rawArgv);
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: true, daemonized: true, pid }) + '\n');
    }
    process.exit(0);
  }
  if (opts.mode === 'watch') {
    runWatch(opts).catch(err => {
      watchLog(`✗ watcher crashed: ${err && err.stack ? err.stack : err}`);
      process.exit(1);
    });
  } else if (opts.mode === 'autostart') {
    const result = opts.autostart === 'off' ? unregisterAutostart() : registerAutostart(opts);
    if (opts.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else console.log(result.ok ? `✓ 自动换肤已${opts.autostart === 'off' ? '关闭' : '开启'}（${result.method}）` : `✗ 自动换肤设置失败: ${result.error}`);
    process.exit(result.ok ? 0 : 1);
  } else if (opts.mode === 'status') {
    runStatus(opts);
  } else if (opts.mode === 'teardown') {
    runTeardown(opts).catch(err => {
      console.error('✗ 卸除皮肤失败:', err && err.message ? err.message : err);
      process.exit(1);
    });
  } else {
    runResident(opts).catch(err => {
      releasePidFile();
      console.error('✗ CDP 换肤守护进程异常:', err && err.message ? err.message : err);
      process.exit(1);
    });
  }
}

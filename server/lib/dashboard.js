'use strict';

/**
 * GTA6Coop 伺服器可視化面板 — 後端（唯讀）
 *
 * 在「同一個行程」內跑一個小 HTTP 服務，把伺服器記憶體裡的狀態 expose 出去：
 *   GET /              面板 HTML（server/public/index.html）
 *   GET /api/state     目前狀態 JSON（契約見 docs/DASHBOARD_API.md）
 *   GET /events        SSE，每 500 ms 推一次 state
 *   GET /healthz       探活
 *
 * 設計原則：
 *   - 只讀，不改伺服器任何行為；任何面板錯誤都不得影響 UDP 中繼。
 *   - 只用 node 內建模組（http/fs/path/crypto），沒有 npm 相依。
 *   - 預設綁 127.0.0.1；雲主機請用 SSH 通道，或自行綁 0.0.0.0 + token。
 *   - 可選 token（查詢字串 ?token= 或 X-Dashboard-Token 標頭）。
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const P = require('./protocol.js');

const PANEL_VERSION = '1.2.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MAX_EVENTS = 60;
const HISTORY_POINTS = 60; // 60 筆 × 1 秒 ≈ 最近 60 秒
const PUSH_EVERY_MS = 500;
const HISTORY_EVERY_MS = 1000;

function safeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

function round(v, digits) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/**
 * @param {object} opts
 * @param {object} opts.server   RelayServer 實例（只讀它的 peers / options / statsSnapshot）
 * @param {number} opts.port     面板 HTTP 埠
 * @param {string} [opts.bind]   綁定位址（預設 127.0.0.1）
 * @param {string|null} [opts.token]
 * @param {(msg:string)=>void} [opts.log]
 */
function createDashboard(opts) {
  const server = opts.server;
  const bind = opts.bind || '127.0.0.1';
  const port = opts.port;
  const token = opts.token || null;
  const log = typeof opts.log === 'function' ? opts.log : () => {};

  const httpServer = http.createServer();
  const sseClients = new Set();
  const events = [];
  let eventSeq = 0;
  const history = { t: [], players: [], ppsIn: [], ppsOut: [] };

  let timer = null;
  let historyTimer = null;
  let listening = false;
  let startedAtWall = 0;
  let lastPushWall = 0;
  let lastPushMono = 0;
  let lastStats = null;
  let emaPpsIn = 0;
  let emaPpsOut = 0;
  let lastHistoryAt = 0;
  const counters = { pushes: 0, clients: 0, errors: 0 };

  /* ---------------------------------------------------------------- 事件 */

  function pushEvent(kind, data) {
    try {
      const item = {
        seq: (eventSeq += 1),
        t: Date.now(),
        kind: String(kind || 'other'),
        playerId: data && data.playerId != null ? Number(data.playerId) : null,
        name: data && data.name != null ? String(data.name) : null,
        address: data && data.address != null ? String(data.address) : null,
        reason: data && data.reason != null ? String(data.reason) : null,
        text: eventText(kind, data),
      };
      events.push(item);
      if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
    } catch {
      counters.errors += 1;
    }
  }

  function eventText(kind, data) {
    const name = data && data.name ? data.name : '玩家';
    if (kind === 'join') return `${name} 加入了`;
    if (kind === 'leave') {
      const why = data && data.reason === 'timeout' ? '（超時）' : '';
      return `${name} 離開了${why}`;
    }
    if (kind === 'reject') {
      const map = { password: '密碼錯誤', name: '暱稱不合法', full: '伺服器已滿', version: '版本不符', banned: '被拒絕' };
      return `拒絕連線：${map[(data && data.reason) || ''] || '其他'}`;
    }
    return String(kind || '事件');
  }

  /* ---------------------------------------------------------------- 狀態 */

  function buildPlayers(nowMono) {
    const out = [];
    let peers;
    try {
      peers = Array.from(server.peers.values());
    } catch {
      return out;
    }
    for (const peer of peers) {
      try {
        const st = peer.state || {};
        const flags = Number.isFinite(st.flags) ? st.flags | 0 : 0;
        out.push({
          playerId: peer.playerId,
          name: peer.name || '',
          address: peer.key || `${peer.address}:${peer.port}`,
          x: round(Number(st.x), 3),
          y: round(Number(st.y), 3),
          z: round(Number(st.z), 3),
          heading: round(Number(st.heading), 2),
          speed: round(Number(st.speed), 2),
          flags,
          inVehicle: (flags & 1) !== 0,
          dead: (flags & 2) !== 0,
          onFoot: (flags & 4) !== 0,
          inAir: (flags & 8) !== 0,
          health: Number.isFinite(st.health) ? st.health | 0 : 0,
          lastSeq: peer.lastSeq >>> 0,
          modelKey: peer.modelKey != null ? peer.modelKey.toString(16) : '0',
          hasState: Boolean(peer.hasState),
          joinedAt: Math.round(Date.now() - (nowMono - (peer.joinedAt || nowMono))),
          onlineSec: Math.max(0, Math.round((nowMono - (peer.joinedAt || nowMono)) / 1000)),
          idleMs: Math.max(0, Math.round(nowMono - (peer.lastSeenAt || nowMono))),
          packets: peer.packets || 0,
        });
      } catch {
        counters.errors += 1;
      }
    }
    out.sort((a, b) => a.playerId - b.playerId);
    return out;
  }

  function rates(nowMono, stats) {
    let ppsIn = emaPpsIn;
    let ppsOut = emaPpsOut;
    let bytesPerSecIn = 0;
    let bytesPerSecOut = 0;
    if (lastStats && nowMono > lastPushMono) {
      const dt = (nowMono - lastPushMono) / 1000;
      if (dt > 0.05) {
        const dIn = stats.packetsIn - lastStats.packetsIn;
        const dOut = stats.packetsOut - lastStats.packetsOut;
        const dBin = stats.bytesIn - lastStats.bytesIn;
        const dBout = stats.bytesOut - lastStats.bytesOut;
        const instIn = Math.max(0, dIn / dt);
        const instOut = Math.max(0, dOut / dt);
        emaPpsIn = emaPpsIn === 0 ? instIn : emaPpsIn * 0.6 + instIn * 0.4;
        emaPpsOut = emaPpsOut === 0 ? instOut : emaPpsOut * 0.6 + instOut * 0.4;
        ppsIn = emaPpsIn;
        ppsOut = emaPpsOut;
        bytesPerSecIn = Math.max(0, dBin / dt);
        bytesPerSecOut = Math.max(0, dBout / dt);
      }
    }
    return {
      ppsIn: round(ppsIn, 1),
      ppsOut: round(ppsOut, 1),
      bytesPerSecIn: Math.round(bytesPerSecIn),
      bytesPerSecOut: Math.round(bytesPerSecOut),
    };
  }

  function buildState() {
    const nowMono = Number(process.hrtime.bigint()) / 1e6;
    let stats = {};
    try {
      stats = server.statsSnapshot();
    } catch {
      counters.errors += 1;
    }
    const r = rates(nowMono, stats);
    const opts0 = server.options || {};
    const startedAt = server.startedAt || 0;
    return {
      now: Date.now(),
      server: {
        version: P.VERSION,
        pluginVersion: PANEL_VERSION,
        listening: Boolean(server.listening),
        bind: opts0.bind || '',
        port: opts0.port || 0,
        dashboardPort: port,
        maxPlayers: opts0.maxPlayers || 0,
        hz: opts0.hz || 0,
        timeoutMs: opts0.timeoutMs || 0,
        password: Boolean(opts0.password),
        serverName: opts0.serverName || '',
        sessionId: server.serverSessionId >>> 0,
        startedAt: startedAtWall || Date.now(),
        uptimeMs: startedAt ? Math.max(0, Math.round(nowMono - startedAt)) : 0,
        tick: stats.ticks || 0,
      },
      players: buildPlayers(nowMono),
      stats: {
        packetsIn: stats.packetsIn || 0,
        bytesIn: stats.bytesIn || 0,
        packetsOut: stats.packetsOut || 0,
        bytesOut: stats.bytesOut || 0,
        rejected: stats.rejected || 0,
        rateLimited: stats.rateLimited || 0,
        malformed: stats.malformed || 0,
        staleStates: stats.staleStates || 0,
        invalidState: stats.invalidState || 0,
        chatMessages: stats.chatMessages || 0,
        snapshots: stats.snapshots || 0,
        ticks: stats.ticks || 0,
        errors: stats.errors || 0,
        ...r,
      },
      history: {
        t: history.t.slice(),
        players: history.players.slice(),
        ppsIn: history.ppsIn.slice(),
        ppsOut: history.ppsOut.slice(),
      },
      events: events.slice(),
    };
  }

  function setLastStats(nowMono) {
    try {
      const s = server.statsSnapshot();
      lastStats = { packetsIn: s.packetsIn, packetsOut: s.packetsOut, bytesIn: s.bytesIn, bytesOut: s.bytesOut };
      lastPushMono = nowMono;
    } catch {
      /* 忽略 */
    }
  }

  function recordHistory(state) {
    history.t.push(state.now);
    history.players.push(state.players.length);
    history.ppsIn.push(state.stats.ppsIn);
    history.ppsOut.push(state.stats.ppsOut);
    while (history.t.length > HISTORY_POINTS) {
      history.t.shift();
      history.players.shift();
      history.ppsIn.shift();
      history.ppsOut.shift();
    }
  }

  /* ------------------------------------------------------------- SSE 推送 */

  function broadcast(state) {
    if (sseClients.size === 0) return;
    const payload = `event: state\ndata: ${JSON.stringify(state)}\n\n`;
    for (const res of Array.from(sseClients)) {
      try {
        res.write(payload);
        counters.pushes += 1;
      } catch {
        sseClients.delete(res);
        counters.errors += 1;
      }
    }
  }

  function tick() {
    try {
      const nowMono = Number(process.hrtime.bigint()) / 1e6;
      const state = buildState();
      recordHistorySafe(state, nowMono);
      broadcast(state);
      setLastStats(nowMono);
    } catch {
      counters.errors += 1;
    }
  }

  function recordHistorySafe(state, nowMono) {
    if (nowMono - lastHistoryAt >= HISTORY_EVERY_MS) {
      lastHistoryAt = nowMono;
      recordHistory(state);
    }
  }

  /* ------------------------------------------------------------- HTTP */

  function authorized(req, url) {
    if (!token) return true;
    const q = url.searchParams.get('token');
    if (q != null && safeEqual(q, token)) return true;
    const h = req.headers['x-dashboard-token'];
    if (typeof h === 'string' && safeEqual(h, token)) return true;
    return false;
  }

  function sendJson(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
      'x-content-type-options': 'nosniff',
    });
    res.end(body);
  }

  function sendText(res, code, text) {
    res.writeHead(code, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(text);
  }

  function serveIndex(res) {
    const file = path.join(PUBLIC_DIR, 'index.html');
    fs.readFile(file, (err, data) => {
      if (err) {
        sendText(
          res,
          500,
          '面板前端檔案不存在：server/public/index.html\n' + String(err.message)
        );
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(data);
    });
  }

  function handle(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendText(res, 400, 'bad url');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(res, 405, 'method not allowed');
      return;
    }
    if (!authorized(req, url)) {
      sendJson(res, 401, { error: 'unauthorized', hint: '需要 ?token= 或 X-Dashboard-Token' });
      return;
    }

    const p = url.pathname;
    try {
      if (p === '/' || p === '/index.html') {
        serveIndex(res);
        return;
      }
      if (p === '/api/state') {
        sendJson(res, 200, buildState());
        return;
      }
      if (p === '/healthz') {
        sendText(res, 200, 'ok');
        return;
      }
      if (p === '/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write('retry: 3000\n\n');
        res.write(`event: hello\ndata: ${JSON.stringify({ pluginVersion: PANEL_VERSION })}\n\n`);
        // 立刻推一次目前狀態，避免前端等 500ms
        try {
          res.write(`event: state\ndata: ${JSON.stringify(buildState())}\n\n`);
        } catch {
          /* 忽略 */
        }
        sseClients.add(res);
        counters.clients = sseClients.size;
        req.on('close', () => {
          sseClients.delete(res);
          counters.clients = sseClients.size;
        });
        return;
      }
      if (p === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      sendText(res, 404, 'not found');
    } catch (err) {
      counters.errors += 1;
      try {
        sendText(res, 500, 'internal error');
      } catch {
        /* 已斷線 */
      }
      log(`[!] 面板請求處理失敗：${err && err.message ? err.message : String(err)}`);
    }
  }

  httpServer.on('request', handle);
  httpServer.on('clientError', (err, socket) => {
    counters.errors += 1;
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    } catch {
      /* 忽略 */
    }
  });

  function start() {
    return new Promise((resolve, reject) => {
      httpServer.once('error', (err) => reject(err));
      httpServer.listen(port, bind, () => {
        listening = true;
        startedAtWall = Date.now();
        lastHistoryAt = Number(process.hrtime.bigint()) / 1e6;
        timer = setInterval(tick, PUSH_EVERY_MS);
        if (timer.unref) timer.unref();
        log(`[i] 可視化面板：http://${bind}:${port}/${token ? '?token=***' : ''}`);
        resolve({ address: bind, port });
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      if (timer) clearInterval(timer);
      timer = null;
      for (const res of Array.from(sseClients)) {
        try {
          res.end();
        } catch {
          /* 忽略 */
        }
      }
      sseClients.clear();
      if (!listening) {
        resolve();
        return;
      }
      listening = false;
      try {
        httpServer.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  /** 給 /healthz 之外的除錯用：面板自己的計數 */
  function countersSnapshot() {
    return {
      ...counters,
      sseClients: sseClients.size,
      events: events.length,
      historyPoints: history.t.length,
      listening,
    };
  }

  return { start, stop, pushEvent, buildState, countersSnapshot };
}

module.exports = { createDashboard, PANEL_VERSION };

'use strict';

/**
 * GTA6Coop UDP 中繼伺服器（v1 / G6CP）
 *
 * 契約：GTA6Coop/docs/PROTOCOL.md（本實作不修改該檔）
 * 只用 Node 內建模組（dgram / crypto），無 npm 相依。
 *
 * 主要行為（對應契約 §3 伺服器狀態機）：
 *   - HELLO → WELCOME，playerId 1..65535 遞增發配，同一 ip:port 重送 HELLO 冪等；
 *   - 6 秒內沒有 STATE 也沒有 PING → 移除（下一次 SNAPSHOT 起不再出現）；
 *   - BYE → 立即移除；
 *   - 每來源 200 pkt/s 限流（超過丟棄、不踢）；
 *   - STATE 座標合理性檢查、heading 正規化、舊 seq 不覆蓋新位置；
 *   - CHAT 清洗後廣播；
 *   - SNAPSHOT 以 --hz 廣播，每包 count <= 17（超過則本輪輪替轉發）；
 *   - 暱稱清洗／截到 24 bytes 不切斷 UTF-8；
 *   - 結構化日誌：加入／離開／拒絕／每 10 秒統計；Ctrl+C 乾淨結束。
 */

const dgram = require('node:dgram');
const crypto = require('node:crypto');
const P = require('./lib/protocol.js');
// 可視化面板（唯讀 HTTP 服務，跑在同一個行程；預設關閉）
// 用 try/catch 包起來：面板檔案缺失不該讓中繼伺服器起不來。
let createDashboard = null;
try {
  ({ createDashboard } = require('./lib/dashboard.js'));
} catch (err) {
  createDashboard = null;
}

/* ========================= 選項 ========================= */

const DEFAULTS = Object.freeze({
  bind: '0.0.0.0',
  port: 24888,
  maxPlayers: 16,
  password: null,
  hz: 20,
  timeoutMs: 6000,
  quiet: false,
  log: null,
  statsEveryMs: 10000,
  packetLimitPerSec: 200,
  bucketIdleMs: 30000,
  bucketMax: 8192,
  // 伺服器顯示名稱（玩家在遊戲內列表看到的名字）
  serverName: 'GTA6Coop 伺服器',
  // 可視化面板（0 = 關閉；>0 = 在同一個行程內開一個唯讀 HTTP 服務）
  dashboardPort: 0,
  dashboardBind: '127.0.0.1',
  dashboardToken: null,
  // 對外事件回呼（面板用）：(kind, data) => void
  onEvent: null,
});

const LIMITS = Object.freeze({
  port: [0, 65535],
  maxPlayers: [1, 255],
  hz: [1, 120],
  timeoutMs: [50, 600000],
});

function toInt(value, label, min, max) {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new RangeError(`${label} 必須是 ${min}..${max} 的整數，收到 ${String(value)}`);
  }
  return num;
}

function validateOptions(input) {
  const merged = { ...DEFAULTS, ...(input || {}) };
  if (typeof merged.bind !== 'string' || merged.bind.trim() === '') {
    throw new TypeError('bind 必須是非空字串');
  }
  return {
    bind: merged.bind,
    port: toInt(merged.port, 'port', LIMITS.port[0], LIMITS.port[1]),
    maxPlayers: toInt(merged.maxPlayers, 'maxPlayers', LIMITS.maxPlayers[0], LIMITS.maxPlayers[1]),
    hz: toInt(merged.hz, 'hz', LIMITS.hz[0], LIMITS.hz[1]),
    timeoutMs: toInt(merged.timeoutMs, 'timeoutMs', LIMITS.timeoutMs[0], LIMITS.timeoutMs[1]),
    statsEveryMs: toInt(merged.statsEveryMs, 'statsEveryMs', 20, 3600000),
    packetLimitPerSec: toInt(merged.packetLimitPerSec, 'packetLimitPerSec', 1, 100000),
    bucketIdleMs: toInt(merged.bucketIdleMs, 'bucketIdleMs', 1000, 3600000),
    bucketMax: toInt(merged.bucketMax, 'bucketMax', 16, 1000000),
    password: merged.password == null || merged.password === '' ? null : String(merged.password),
    serverName: P.truncateUtf8(merged.serverName == null ? DEFAULTS.serverName : String(merged.serverName), P.MAX_SERVER_NAME_BYTES) || DEFAULTS.serverName,
    quiet: Boolean(merged.quiet),
    log: typeof merged.log === 'function' ? merged.log : null,
    dashboardPort: toInt(merged.dashboardPort, 'dashboardPort', 0, 65535),
    dashboardBind:
      typeof merged.dashboardBind === 'string' && merged.dashboardBind.trim() !== ''
        ? merged.dashboardBind.trim()
        : '127.0.0.1',
    dashboardToken:
      merged.dashboardToken == null || merged.dashboardToken === '' ? null : String(merged.dashboardToken),
    onEvent: typeof merged.onEvent === 'function' ? merged.onEvent : null,
  };
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function timestamp() {
  return new Date().toISOString().slice(11, 23); // HH:MM:SS.mmm（UTC）
}

/* ========================= CLI ========================= */

function usage() {
  return [
    `GTA6Coop UDP 中繼伺服器 v${P.VERSION}（G6CP）`,
    '',
    '用法：',
    '  node server/index.js [選項]',
    '',
    '選項：',
    '  --bind <位址>        綁定位址（預設 0.0.0.0；只在本機測試時用 127.0.0.1）',
    '  --port <編號>        UDP 連接埠（預設 24888）',
    '  --max-players <數>   最大玩家數 1..255（預設 16；v1 實測建議 <= 17）',
    '  --password <字串>    加入密碼（fnv1a32 比對；未設定或空字串 = 不檢查）',
    '  --hz <數>            快照頻率 Hz（預設 20，範圍 1..120）',
    '  --timeout-ms <毫秒>  無 STATE/PING 判定離線時間（預設 6000，測試用）',
    '  --name <名稱>        伺服器顯示名稱（玩家在遊戲內伺服器列表看到，最多 32 bytes）',
    '  --dashboard <埠>     開啟可視化面板（例：--dashboard 8080，預設關閉）',
    '  --dashboard-bind <位址>  面板綁定位址（預設 127.0.0.1；雲主機建議用 SSH 通道）',
    '  --dashboard-token <字串> 面板存取 token（綁 0.0.0.0 時務必設定）',
    '  --quiet              關閉日誌',
    '  --help, -h           顯示本說明',
    '',
    '範例：',
    '  node server/index.js',
    '  node server/index.js --port 24888 --max-players 8 --password 1234',
    '  node server/index.js --bind 127.0.0.1 --port 25000',
    '  node server/index.js --dashboard 8080          # 開面板 http://127.0.0.1:8080/',
    '',
    '注意：v1 沒有加密也沒有授權，密碼只是防手滑；公開使用請走 WireGuard/VPN。',
  ].join('\n');
}

/**
 * 解析 CLI 參數（支援 `--flag value` 與 `--flag=value`）。
 * @param {string[]} argv
 * @returns {{help:boolean, options:object}}
 */
function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const options = { ...DEFAULTS };
  let help = false;
  for (let i = 0; i < args.length; i += 1) {
    const raw = String(args[i]);
    let flag = raw;
    let inlineValue = null;
    const eq = raw.indexOf('=');
    if (raw.startsWith('--') && eq > 2) {
      flag = raw.slice(0, eq);
      inlineValue = raw.slice(eq + 1);
    }
    const takeValue = () => {
      if (inlineValue !== null) return inlineValue;
      i += 1;
      if (i >= args.length) throw new Error(`選項 ${flag} 缺少值`);
      return args[i];
    };
    switch (flag) {
      case '--help':
      case '-h':
        help = true;
        break;
      case '--quiet':
        options.quiet = true;
        break;
      case '--bind':
        options.bind = String(takeValue());
        break;
      case '--port':
        options.port = toInt(takeValue(), '--port', LIMITS.port[0], LIMITS.port[1]);
        break;
      case '--max-players':
        options.maxPlayers = toInt(takeValue(), '--max-players', LIMITS.maxPlayers[0], LIMITS.maxPlayers[1]);
        break;
      case '--hz':
        options.hz = toInt(takeValue(), '--hz', LIMITS.hz[0], LIMITS.hz[1]);
        break;
      case '--timeout-ms':
        options.timeoutMs = toInt(takeValue(), '--timeout-ms', LIMITS.timeoutMs[0], LIMITS.timeoutMs[1]);
        break;
      case '--password': {
        const value = String(takeValue());
        options.password = value.length > 0 ? value : null;
        break;
      }
      case '--name':
        options.serverName = String(takeValue());
        break;
      case '--dashboard':
      case '--dashboard-port':
        options.dashboardPort = toInt(takeValue(), '--dashboard', 0, 65535);
        break;
      case '--dashboard-bind':
        options.dashboardBind = String(takeValue());
        break;
      case '--dashboard-token':
        options.dashboardToken = String(takeValue());
        break;
      default:
        throw new Error(`未知選項：${raw}（用 --help 看用法）`);
    }
  }
  if (!help) {
    if (typeof options.bind !== 'string' || options.bind.trim() === '') throw new Error('--bind 不可為空');
    options.bind = options.bind.trim();
  }
  return { help, options };
}

/* ========================= 伺服器 ========================= */

class RelayServer {
  constructor(input) {
    this.options = validateOptions(input);
    this.socket = null;
    this.listening = false;
    this.serverSessionId = crypto.randomBytes(4).readUInt32LE(0);
    this.passwordHash = this.options.password === null ? null : P.fnv1a32(this.options.password);

    /** @type {Map<string, object>} key = `${ip}:${port}`（唯一身分：契約 §1） */
    this.peers = new Map();
    /** @type {Map<number, object>} playerId → peer */
    this.byPlayerId = new Map();
    /** @type {Map<string, {tokens:number,last:number}>} 每來源 token bucket */
    this.rateBuckets = new Map();

    this.nextPlayerId = 1;
    this.rotation = 0;
    this.timers = [];
    this.startedAt = 0;
    this.stats = this._emptyStats();
    this._errorLogCount = 0;
  }

  _emptyStats() {
    return {
      packetsIn: 0,
      bytesIn: 0,
      packetsOut: 0,
      bytesOut: 0,
      rejected: 0,
      rateLimited: 0,
      malformed: 0,
      invalidState: 0,
      staleStates: 0,
      unknownType: 0,
      orphanState: 0,
      orphanPing: 0,
      orphanChat: 0,
      chatMessages: 0,
      snapshots: 0,
      ticks: 0,
      errors: 0,
      sendErrors: 0,
    };
  }

  /* ---------- 生命週期 ---------- */

  /**
   * 綁定 UDP 埠並啟動計時器。
   * @returns {Promise<{address:string, port:number, family:string}>}
   */
  start() {
    if (this.socket) return Promise.reject(new Error('伺服器已經啟動'));
    return new Promise((resolve, reject) => {
      let settled = false;
      const opts = this.options;
      const bindRaw = String(opts.bind || '');
      // 預設 dual-stack：同一顆 socket 同時收 IPv4 與 IPv6；IPv6 不可用時自動退回 udp4。
      const wantV6 = bindRaw.includes(':') || bindRaw === '0.0.0.0' || bindRaw === '';
      let sock = null;

      const openSocket = (v6) => {
        try {
          return v6 ? dgram.createSocket({ type: 'udp6', ipv6Only: false }) : dgram.createSocket('udp4');
        } catch {
          return dgram.createSocket('udp4');
        }
      };
      const addressFor = (v6) => {
        if (!v6) return (!bindRaw || bindRaw.includes(':')) ? '0.0.0.0' : bindRaw;
        return (!bindRaw || bindRaw === '0.0.0.0') ? '::' : bindRaw;
      };

      const doBind = (v6) => {
        sock = openSocket(v6);
        this.socket = sock;
        this._dualStack = v6;
        sock.on('message', (msg, rinfo) => {
          try {
            this._handlePacket(msg, rinfo);
          } catch (err) {
            // 契約 §5 健壯性：任何封包處理例外都不能讓伺服器倒下。
            this._recordError(err);
          }
        });
        // 執行期錯誤：只記錄，不重啟
        sock.on('error', (err) => {
          if (settled) this._recordError(err);
        });
        // 綁定失敗：IPv6 不可用時退回 IPv4 再試一次
        sock.once('error', (err) => {
          if (settled) return;
          if (v6 && err && err.code !== 'EADDRINUSE') {
            try { sock.close(); } catch { /* ignore */ }
            this._log('[!]', `IPv6 綁定失敗（${err.code || err.message}），改用 IPv4`);
            doBind(false);
            return;
          }
          this._recordError(err);
          settled = true;
          this.socket = null;
          try { sock.close(); } catch { /* ignore */ }
          reject(err);
        });
        sock.bind({ port: opts.port, address: addressFor(v6) }, () => {
          if (settled) return;
          settled = true;
          this.listening = true;
          this.startedAt = this._nowMs();
          this._startTimers();
          const addr = sock.address();
          this._log(
            '[i]',
            `GTA6Coop 中繼伺服器 v${P.VERSION} 已啟動 udp ${addr.address}:${addr.port} ` +
              `family=${addr.family}${this._dualStack ? ' (dual-stack)' : ''} ` +
              `maxPlayers=${this.options.maxPlayers} hz=${this.options.hz} ` +
              `password=${this.options.password ? 'on' : 'off'} timeout=${this.options.timeoutMs}ms`
          );
          resolve({ address: addr.address, port: addr.port, family: addr.family });
        });
      };

      doBind(wantV6);
    });
  }
  stop() {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    const sock = this.socket;
    this.socket = null;
    this.listening = false;
    this.peers.clear();
    this.byPlayerId.clear();
    this.rateBuckets.clear();
    this._log('[i]', '伺服器停止');
    return new Promise((resolve) => {
      if (!sock) {
        resolve();
        return;
      }
      try {
        sock.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  address() {
    return this.socket && this.listening ? this.socket.address() : null;
  }

  /** 供測試/監控讀取的即時統計（唯讀快照）。 */
  statsSnapshot() {
    const now = this._nowMs();
    return {
      uptimeMs: this.startedAt ? now - this.startedAt : 0,
      listening: this.listening,
      players: this.peers.size,
      maxPlayers: this.options.maxPlayers,
      rateBuckets: this.rateBuckets.size,
      ...this.stats,
    };
  }

  _startTimers() {
    const snapshotEveryMs = Math.max(5, Math.round(1000 / this.options.hz));
    const sweepEveryMs = Math.max(50, Math.min(250, Math.floor(this.options.timeoutMs / 4)));
    this.timers.push(
      setInterval(() => {
        try {
          this._emitSnapshots();
        } catch (err) {
          this._recordError(err);
        }
      }, snapshotEveryMs)
    );
    this.timers.push(
      setInterval(() => {
        try {
          this._sweepTimeouts();
        } catch (err) {
          this._recordError(err);
        }
      }, sweepEveryMs)
    );
    this.timers.push(
      setInterval(() => {
        try {
          this._pruneRateBuckets(this._nowMs());
          this._logStats();
        } catch (err) {
          this._recordError(err);
        }
      }, this.options.statsEveryMs)
    );
  }


  /* ---------- 封包入口 ---------- */

  _handlePacket(msg, rinfo) {
    const now = this._nowMs();
    const key = `${rinfo.address}:${rinfo.port}`;
    this.stats.packetsIn += 1;
    this.stats.bytesIn += msg.length;

    // 面板用的每玩家封包計數（純統計，不影響任何判定）
    const sender = this.peers.get(key);
    if (sender) sender.packets = (sender.packets || 0) + 1;

    // 契約 §3：每來源 200 pkt/s 上限，超過直接丟棄（不踢）。
    if (!this._allowPacket(key, now)) {
      this.stats.rateLimited += 1;
      return;
    }
    // 契約 §0：超長丟棄、至少要有 8 bytes 標頭。
    if (msg.length < P.HEADER_SIZE || msg.length > P.MAX_PACKET_BYTES) {
      this.stats.malformed += 1;
      return;
    }
    const header = P.decodeHeader(msg);
    if (!header || header.magic !== P.MAGIC) {
      this.stats.malformed += 1;
      return;
    }
    // 契約 §1：version 不符 → 回 REJECT(2) 並丟棄。
    if (header.version !== P.VERSION) {
      this._reject(rinfo, P.REJECT_REASON.VERSION, `協議版本不符（server v${P.VERSION}）`);
      return;
    }
    switch (header.type) {
      case P.TYPE.HELLO:
        this._handleHello(msg, rinfo, key, now);
        break;
      case P.TYPE.STATE:
        this._handleState(msg, rinfo, key, now);
        break;
      case P.TYPE.BYE:
        this._handleBye(msg, rinfo, key);
        break;
      case P.TYPE.PING:
        this._handlePing(msg, rinfo, key, now);
        break;
      case P.TYPE.CHAT:
        this._handleChat(msg, rinfo, key);
        break;
      case P.TYPE.INFO_REQ:
        this._handleInfo(msg, rinfo);
        break;
      default:
        this.stats.unknownType += 1;
        break;
    }
  }

  /* ---------- HELLO / WELCOME ---------- */

  _handleHello(msg, rinfo, key, now) {
    const hello = P.decodeHello(msg);
    if (!hello) {
      this.stats.malformed += 1;
      return;
    }
    // 密碼（契約 §2.1）：伺服器未設密碼時不檢查 client 的 passwordHash。
    if (this.passwordHash !== null && hello.passwordHash !== this.passwordHash) {
      this._reject(rinfo, P.REJECT_REASON.PASSWORD, '密碼錯誤');
      return;
    }
    // 暱稱（契約 §0/§2.1/§5）：去控制字元與 <>&"'、截 24 bytes 不切斷 UTF-8。
    const nickname = P.sanitizeNickname(hello.name);
    if (!nickname) {
      this._reject(rinfo, P.REJECT_REASON.NAME, '暱稱不合法（清洗後為空）');
      return;
    }
    const existing = this.peers.get(key);
    if (existing) {
      // 契約 §3：同一 ip:port 重送 HELLO → 回同一個 playerId（冪等），不重建狀態。
      this._sendWelcome(existing);
      return;
    }
    if (this.peers.size >= this.options.maxPlayers) {
      this._reject(rinfo, P.REJECT_REASON.FULL, `伺服器已滿（${this.peers.size}/${this.options.maxPlayers}）`);
      return;
    }
    const playerId = this._allocatePlayerId();
    const peer = {
      key,
      address: rinfo.address,
      displayAddress: String(rinfo.address).replace(/^::ffff:/, ''),
      port: rinfo.port,
      playerId,
      name: nickname,
      nameBytes: Buffer.from(nickname, 'utf8'),
      modelKey: hello.modelKey,
      wantSync: hello.wantSync !== 0,
      joinedAt: now,
      lastSeenAt: now,
      lastSeq: 0,
      hasState: false,
      packets: 0,
      state: { x: 0, y: 0, z: 0, heading: 0, speed: 0, flags: 0, health: 0 },
    };
    this.peers.set(key, peer);
    this.byPlayerId.set(playerId, peer);
    this._sendWelcome(peer);
    this._log(
      '[+]',
      `加入 playerId=${playerId} name="${nickname}" addr=${key} players=${this.peers.size}/${this.options.maxPlayers}`
    );
    this._event('join', { playerId, name: nickname, address: key, reason: null });
  }

  _sendWelcome(peer) {
    const buf = P.encodeWelcome({
      playerId: peer.playerId,
      sessionId: this.serverSessionId,
      serverTimeMs: this._serverTimeMs(),
      maxPlayers: this.options.maxPlayers,
      playerCount: this.peers.size,
      snapshotHz: this.options.hz,
    });
    this._sendTo(peer.address, peer.port, buf);
  }

  _allocatePlayerId() {
    // 契約 §3：playerId 從 1 遞增，回繞時跳過使用中的 id。
    for (let attempt = 0; attempt < 65535; attempt += 1) {
      const id = this.nextPlayerId;
      this.nextPlayerId = id >= 65535 ? 1 : id + 1;
      if (!this.byPlayerId.has(id)) return id;
    }
    throw new Error('playerId 已耗盡（理論上不可能：maxPlayers <= 255）');
  }

  /* ---------- STATE / PING / BYE / CHAT ---------- */

  _handleState(msg, rinfo, key, now) {
    const decoded = P.decodeState(msg);
    if (!decoded) {
      this.stats.malformed += 1;
      return;
    }
    const peer = this.peers.get(key);
    if (!peer) {
      // 契約 §1：只信任 UDP 來源位址；未 HELLO 的來源不建立狀態。
      this.stats.orphanState += 1;
      return;
    }
    // 有收到 STATE（即使是舊 seq / 不合理座標）就算「活著」（契約 §3 超時規則）。
    peer.lastSeenAt = now;
    const state = P.normalizeStatePacket(decoded);
    if (!state) {
      // 契約 §5：座標不在 |x|,|y| <= 1e5、|z| <= 1e4 或非有限數 → 丟棄該包。
      this.stats.invalidState += 1;
      return;
    }
    // 契約 §3 註記「避免亂序舊包覆蓋新位置」：seq 不比 lastSeq 大就丟棄（不改 lastSeq、不改位置）。
    const seqDelta = (state.seq - peer.lastSeq) | 0; // 以 signed diff 兼容 u32 回繞
    if (seqDelta <= 0) {
      this.stats.staleStates += 1;
      return;
    }
    peer.lastSeq = state.seq;
    peer.state = {
      x: state.x,
      y: state.y,
      z: state.z,
      heading: state.heading,
      speed: state.speed,
      flags: state.flags,
      health: state.health,
    };
    peer.hasState = true;
  }

  _handlePing(msg, rinfo, key, now) {
    const ping = P.decodePing(msg);
    if (!ping) {
      this.stats.malformed += 1;
      return;
    }
    const peer = this.peers.get(key);
    if (!peer) {
      this.stats.orphanPing += 1;
      return;
    }
    peer.lastSeenAt = now;
    const buf = P.encodePong({
      token: ping.token,
      clientTimeMs: ping.clientTimeMs, // 原樣回傳（契約 §2.7）
      serverTimeMs: this._serverTimeMs(),
    });
    this._sendTo(peer.address, peer.port, buf);
  }

  _handleBye(msg, rinfo, key) {
    const bye = P.decodeBye(msg);
    if (!bye) {
      this.stats.malformed += 1;
      return;
    }
    // 契約 §1：不信任封包內的 playerId，只依來源位址移除。
    const peer = this.peers.get(key);
    if (!peer) return;
    this._removePeer(peer, 'bye');
  }

  /**
   * INFO_REQ → INFO_RES（伺服器查詢，不加入、不建立玩家狀態）
   * 讓遊戲內伺服器列表可以顯示「幾人 / 多久 / 要不要密碼 / 延遲」而不在對方留下幽靈玩家。
   */
  _handleInfo(msg, rinfo) {
    const req = P.decodeInfoReq(msg);
    if (!req) {
      this.stats.malformed += 1;
      return;
    }
    const buf = P.encodeInfoRes({
      nonce: req.nonce,
      serverTimeMs: Number(this._serverTimeMs() & 0xffffffffn),
      players: this.peers.size,
      maxPlayers: this.options.maxPlayers,
      hz: this.options.hz,
      passwordRequired: this.options.password !== null,
      name: this.options.serverName,
      uptimeSec: this.startedAt ? Math.round((this._nowMs() - this.startedAt) / 1000) : 0,
    });
    this._sendTo(rinfo.address, rinfo.port, buf);
  }
  _handleChat(msg, rinfo, key) {
    const chat = P.decodeChatC2S(msg);
    if (!chat) {
      this.stats.malformed += 1;
      return;
    }
    const peer = this.peers.get(key);
    if (!peer) {
      this.stats.orphanChat += 1;
      return;
    }
    // 契約 §2.8：清除控制字元（\n→空格）、去 <> & " '、截到 200 bytes、空訊息忽略。
    const text = P.sanitizeChatMessage(chat.msg);
    if (!text) return;
    const buf = P.encodeChatS2C({ playerId: peer.playerId, name: peer.name, msg: text });
    this.stats.chatMessages += 1;
    for (const other of this.peers.values()) {
      if (other === peer) continue; // 送出者不回收自己的訊息（客戶端自行顯示）
      this._sendTo(other.address, other.port, buf);
    }
  }

  /* ---------- SNAPSHOT / 超時 ---------- */

  _emitSnapshots() {
    const peers = Array.from(this.peers.values());
    if (peers.length === 0) return;
    this.stats.ticks += 1;
    const serverTick = this.stats.ticks >>> 0;
    const n = peers.length;
    const start = this.rotation % n;
    // 每輪把視窗起點輪替一格：n > 18 時（每包最多 17 筆）超過的玩家才會輪流被轉發。
    this.rotation = (start + 1) % n;
    for (const recipient of peers) {
      if (!recipient.wantSync) continue;
      const records = [];
      let size = P.SNAPSHOT_HEADER_BYTES;
      for (let i = 0; i < n; i += 1) {
        const peer = peers[(start + i) % n];
        if (peer === recipient) continue; // 契約 §2.5：不含自己
        const recordSize = P.peerRecordSize(peer.nameBytes.length);
        if (size + recordSize > P.MAX_PACKET_BYTES) break; // §0 單包 1200 bytes 硬上限
        records.push(this._peerRecord(peer));
        size += recordSize;
        if (records.length >= P.MAX_SNAPSHOT_PEERS) break; // 契約 §3：count 上限 17
      }
      const buf = P.encodeSnapshot({ serverTick, peers: records });
      this.stats.snapshots += 1;
      this._sendTo(recipient.address, recipient.port, buf);
    }
  }

  _peerRecord(peer) {
    return {
      playerId: peer.playerId,
      lastSeq: peer.lastSeq,
      x: peer.state.x,
      y: peer.state.y,
      z: peer.state.z,
      heading: peer.state.heading,
      speed: peer.state.speed,
      flags: peer.state.flags,
      health: peer.state.health,
      name: peer.name,
      modelKey: peer.modelKey,
      // v2：STATE 會帶載具 model key 與武器 hash
      vehicleModelKey: peer.state.vehicleModelKey == null ? 0n : peer.state.vehicleModelKey,
      weaponHash: peer.state.weaponHash == null ? 0 : peer.state.weaponHash,
    };
  }

  _sweepTimeouts() {
    const now = this._nowMs();
    for (const peer of Array.from(this.peers.values())) {
      if (now - peer.lastSeenAt > this.options.timeoutMs) {
        this._removePeer(peer, 'timeout');
      }
    }
  }

  _removePeer(peer, reason) {
    if (!this.peers.has(peer.key)) return;
    this.peers.delete(peer.key);
    this.byPlayerId.delete(peer.playerId);
    this.rateBuckets.delete(peer.key);
    this._log(
      '[-]',
      `離開 playerId=${peer.playerId} name="${peer.name}" addr=${peer.key} reason=${reason} ` +
        `players=${this.peers.size}/${this.options.maxPlayers}`
    );
    this._event('leave', {
      playerId: peer.playerId,
      name: peer.name,
      address: peer.key,
      reason: reason === 'timeout' ? 'timeout' : 'bye',
    });
  }

  /* ---------- 限流 / 傳送 ---------- */

  _allowPacket(key, now) {
    const limit = this.options.packetLimitPerSec;
    let bucket = this.rateBuckets.get(key);
    if (!bucket) {
      if (this.rateBuckets.size >= this.options.bucketMax) {
        this._pruneRateBuckets(now);
        if (this.rateBuckets.size >= this.options.bucketMax) {
          for (const existingKey of this.rateBuckets.keys()) {
            if (!this.peers.has(existingKey)) {
              this.rateBuckets.delete(existingKey);
              break;
            }
          }
        }
      }
      bucket = { tokens: limit, last: now };
      this.rateBuckets.set(key, bucket);
    }
    const elapsed = now - bucket.last;
    if (elapsed > 0) {
      bucket.tokens = Math.min(limit, bucket.tokens + (elapsed * limit) / 1000);
      bucket.last = now;
    }
    if (bucket.tokens < 1) {
      bucket.tokens = 0;
      return false;
    }
    bucket.tokens -= 1;
    return true;
  }

  /** 清掉長時間沒動的來源桶，避免記憶體被偽造來源位址撐爆（上限 bucketMax）。 */
  _pruneRateBuckets(now) {
    const idleMs = this.options.bucketIdleMs;
    for (const [key, bucket] of this.rateBuckets) {
      if (this.peers.has(key)) continue;
      if (now - bucket.last > idleMs) this.rateBuckets.delete(key);
    }
    if (this.rateBuckets.size > this.options.bucketMax) {
      const target = Math.floor(this.options.bucketMax / 2);
      for (const key of this.rateBuckets.keys()) {
        if (this.rateBuckets.size <= target) break;
        if (!this.peers.has(key)) this.rateBuckets.delete(key);
      }
    }
  }

  _sendTo(address, port, buf) {
    if (!this.socket) return;
    try {
      this.socket.send(buf, 0, buf.length, port, address, (err) => {
        if (err) this.stats.sendErrors += 1;
      });
      this.stats.packetsOut += 1;
      this.stats.bytesOut += buf.length;
    } catch (err) {
      this.stats.sendErrors += 1;
      this._recordError(err);
    }
  }

  _reject(rinfo, reason, message) {
    this.stats.rejected += 1;
    const buf = P.encodeReject({ reason, msg: message });
    this._sendTo(rinfo.address, rinfo.port, buf);
    const reasonName = P.REJECT_REASON_NAMES[reason] || '其他';
    this._log(
      '[!]',
      `拒絕 addr=${rinfo.address}:${rinfo.port} reason=${reason}(${reasonName}) ` +
        `players=${this.peers.size}/${this.options.maxPlayers}`
    );
    const reasonKey =
      {
        [P.REJECT_REASON.PASSWORD]: 'password',
        [P.REJECT_REASON.NAME]: 'name',
        [P.REJECT_REASON.FULL]: 'full',
        [P.REJECT_REASON.VERSION]: 'version',
      }[reason] || 'other';
    this._event('reject', {
      playerId: null,
      name: null,
      address: `${rinfo.address}:${rinfo.port}`,
      reason: reasonKey,
    });
  }

  /* ---------- 日誌 / 時間 ---------- */

  _nowMs() {
    return Number(process.hrtime.bigint()) / 1e6; // 單調時鐘（毫秒，浮點）
  }

  _serverTimeMs() {
    return process.hrtime.bigint() / 1000000n; // 契約 §2.2：伺服器單調毫秒（u64）
  }

  /** 對外事件（可視化面板用）。任何監聽者的錯誤都不得影響伺服器。 */
  _event(kind, data) {
    const fn = this.options.onEvent;
    if (typeof fn !== 'function') return;
    try {
      fn(kind, { ...data });
    } catch {
      /* 監聽者不得影響伺服器 */
    }
  }

  _log(kind, text) {
    if (this.options.quiet) return;
    const line = `${timestamp()} ${kind} ${text}`;
    if (this.options.log) {
      try {
        this.options.log(line);
      } catch {
        /* 日誌函式不得影響伺服器 */
      }
      return;
    }
    console.log(line);
  }

  _recordError(err) {
    this.stats.errors += 1;
    const count = this.stats.errors;
    // 防日誌洪水：前 5 次 + 每 100 次記一行。
    if (count <= 5 || count % 100 === 0) {
      const message = err && err.message ? err.message : String(err);
      this._log('[!]', `例外（累計 ${count} 次）：${message}`);
    }
  }

  _logStats() {
    if (this.options.quiet) return;
    const s = this.stats;
    const uptimeSec = this.startedAt ? ((this._nowMs() - this.startedAt) / 1000).toFixed(1) : '0.0';
    this._log(
      '[=]',
      `統計 uptime=${uptimeSec}s players=${this.peers.size}/${this.options.maxPlayers} ` +
        `in=${s.packetsIn}pkt/${formatBytes(s.bytesIn)} out=${s.packetsOut}pkt/${formatBytes(s.bytesOut)} ` +
        `reject=${s.rejected} rateLimited=${s.rateLimited} malformed=${s.malformed} ` +
        `stale=${s.staleStates} invalid=${s.invalidState} chat=${s.chatMessages} ` +
        `ticks=${s.ticks} snapshots=${s.snapshots} buckets=${this.rateBuckets.size} errors=${s.errors}`
    );
  }
}

function createRelayServer(options) {
  return new RelayServer(options);
}

/* ========================= 進入點 ========================= */

function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    console.error(`[!] ${err.message}`);
    console.error('');
    console.error(usage());
    process.exitCode = 2;
    return null;
  }
  if (parsed.help) {
    console.log(usage());
    return null;
  }
  const server = createRelayServer(parsed.options);

  // ---- 可視化面板（唯讀；跑在同一個行程，失敗絕不影響 UDP 中繼）----
  let dashboard = null;
  if (server.options.dashboardPort > 0) {
    if (!createDashboard) {
      console.error('[!] 找不到 server/lib/dashboard.js，可視化面板未啟動');
    } else {
      try {
        dashboard = createDashboard({
          server,
          port: server.options.dashboardPort,
          bind: server.options.dashboardBind,
          token: server.options.dashboardToken,
          log: (m) => console.log(m),
        });
        server.options.onEvent = (kind, data) => dashboard.pushEvent(kind, data);
      } catch (err) {
        console.error(`[!] 可視化面板建立失敗（中繼不受影響）：${err.message}`);
        dashboard = null;
      }
    }
  }

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[i] 收到 ${signal}，正在關閉伺服器…`);
    const stopPanel = dashboard ? dashboard.stop().catch(() => {}) : Promise.resolve();
    stopPanel
      .then(() => server.stop())
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // 最後一道保險：長時間執行不希望任何單一例外把整個伺服器帶走。
  process.on('uncaughtException', (err) => {
    console.error(`[!] 未捕捉例外（伺服器繼續執行）：${err && err.stack ? err.stack : String(err)}`);
  });
  process.on('unhandledRejection', (err) => {
    console.error(`[!] 未處理的 Promise rejection：${err && err.stack ? err.stack : String(err)}`);
  });
  server.start().catch((err) => {
    console.error(`[!] 伺服器啟動失敗：${err.message}`);
    process.exitCode = 1;
  });
  if (dashboard) {
    dashboard.start().catch((err) => {
      console.error(`[!] 可視化面板啟動失敗（中繼不受影響）：${err.message}`);
    });
  }
  return server;
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = {
  DEFAULTS,
  LIMITS,
  RelayServer,
  createRelayServer,
  parseArgs,
  usage,
  validateOptions,
  formatBytes,
  main,
};

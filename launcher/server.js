// ============================================================================
// GTA6Coop Launcher — 角色庫 + 伺服器設定 + 一鍵啟動
//
// 只用 Node.js 內建模組（http / fs / path / child_process），無 npm 相依。
// 資料放在 %LOCALAPPDATA%\GTA6Coop\launcher\（不污染 repo）：
//   profiles.json                      設定檔（角色清單）
//   saves\<profileId>\                 該角色的存檔備份（實測約 1.3 MB）
//   saves\<profileId>\meta.json        備份時間 / 大小 / 檔案數
//
// 啟動：node launcher/server.js [--port 8765]
// 或雙擊 launcher\啟動啟動器.bat（會開獨立視窗）
// ============================================================================
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const dgram = require('node:dgram');
const net = require('node:net');

let sea = null;
try { sea = require('node:sea'); } catch { sea = null; }
const IS_SEA = Boolean(sea && typeof sea.isSea === 'function' && sea.isSea());
const seaAssetCache = new Map();

function getSeaAssetText(name) {
  if (!IS_SEA) return null;
  if (seaAssetCache.has(name)) return seaAssetCache.get(name);
  try {
    const text = sea.getAsset(name, 'utf8');
    seaAssetCache.set(name, text);
    return text;
  } catch {
    return null;
  }
}

const LAUNCHER_VERSION = '1.2.0';
const PROTOCOL_VERSION = 2;
const DEFAULT_PORT = 24888;          // 與 server/index.js 的預設 --port、plugin ini 的 port 一致
const MAGIC = 0x50433647;            // 'G6CP'
const TYPE_INFO_REQ = 0x0a;
const TYPE_INFO_RES = 0x0b;

/* ------------------------------------------------------------------ 路徑 */

function findLarpRoot() {
  // 明確指定優先：GTA6COOP_LARP 讓自測（以及第二套安裝）碰不到使用者真正的 LARP。
  // 指定了卻無效時一律回 null —— 若退回候選清單，測試就會把設定寫進真安裝。
  const forced = String(process.env.GTA6COOP_LARP || '').trim();
  if (forced) {
    const base = path.resolve(forced);
    return fs.existsSync(path.join(base, 'bin', 'larp.exe')) ? base : null;
  }
  const home = os.homedir();
  const candidates = [
    path.join(home, 'Desktop', 'larp'),
    path.join(home, 'OneDrive', 'Desktop', 'larp'),
    path.join(home, 'Desktop', 'LARP'),
    'C:\\larp',
    'D:\\larp',
  ];
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'bin', 'larp.exe'))) return dir;
    } catch { /* ignore */ }
  }
  return null;
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

// 讀 mods\GTA6Coop.ini 的若干 key（外掛用的語法：key = value，; 或 # 註解）。
// 只取需要的，不做完整 parser —— 外掛本身也只看 key。
function readIniKeys(modsDir, keys) {
  const out = {};
  const ini = modsDir ? readText(path.join(modsDir, 'GTA6Coop.ini')) : null;
  if (!ini) return out;
  for (const line of ini.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t[0] === ';' || t[0] === '#' || t[0] === '[') continue;
    const eq = t.indexOf('=');
    if (eq < 1) continue;
    const k = t.slice(0, eq).trim().toLowerCase();
    if (!keys.includes(k)) continue;
    // 行內註解：value 後面的 ; 或 # 不算（外掛同語法）
    let v = t.slice(eq + 1);
    const cut = v.search(/[;#]/);
    if (cut >= 0) v = v.slice(0, cut);
    out[k] = v.trim();
  }
  return out;
}

// 伺服器清單檔：外掛看 ini 的 servers_file，啟動器必須用同一個，
// 否則會寫到一個外壓根本不會讀的檔案裡。
function resolveServersFile(modsDir) {
  if (!modsDir) return '';
  const fromIni = readIniKeys(modsDir, ['servers_file']).servers_file;
  if (fromIni) {
    // 相對路徑是相對 mods 目錄（見 plugin/src/serverlist.h）
    return path.isAbsolute(fromIni) ? fromIni : path.join(modsDir, fromIni);
  }
  return path.join(modsDir, 'GTA6Coop.servers');
}

function detectPaths() {
  const larp = findLarpRoot();
  const out = {
    larp: larp || '',
    game: '',
    saves: '',
    titleDir: '',
    mods: '',
    launchScript: '',
    gameDirFile: '',
    ok: false,
    problems: [],
  };
  if (!larp) {
    out.problems.push('找不到 LARP 安装（需要含 bin\\larp.exe 的文件夹）');
    return out;
  }
  out.mods = path.join(larp, 'mods');
  out.launchScript = path.join(larp, 'bin', 'launch.ps1');
  out.gameDirFile = path.join(larp, 'game-dir.txt');
  out.serversFile = resolveServersFile(out.mods);

  const gameDir = (readText(out.gameDirFile) || '').split(/\r?\n/)[0].trim();
  if (gameDir && fs.existsSync(path.join(gameDir, 'game_scarlett_master.exe'))) {
    out.game = gameDir;
  } else {
    out.problems.push('LARP 的 game-dir.txt 没指向有效的游戏文件夹（先跑一次“设置游戏目录”）');
  }

  // 存檔：data\<titleId>\saves\<num>\<guid>
  const dataRoot = path.join(larp, 'data');
  let titleDir = '';
  try {
    const titles = fs.readdirSync(dataRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const t of titles) {
      if (fs.existsSync(path.join(dataRoot, t.name, 'saves'))) { titleDir = path.join(dataRoot, t.name); break; }
    }
    if (!titleDir && titles.length > 0) titleDir = path.join(dataRoot, titles[0].name);
  } catch { /* ignore */ }
  out.titleDir = titleDir;

  if (titleDir) {
    const saveDir = findCurrentSave(titleDir);
    if (saveDir) out.saves = saveDir;
    else out.problems.push('这个 LARP 目录还没有存档（进游戏存一次档就会出现）');
  } else {
    out.problems.push('找不到 LARP 的 data 目录');
  }

  out.ok = Boolean(out.larp && out.game && out.saves);
  return out;
}

// 找出「目前使用中的存檔資料夾」：saves/<num>/<guid>
function findCurrentSave(titleDir) {
  const savesRoot = path.join(titleDir, 'saves');
  if (!fs.existsSync(savesRoot)) return null;
  let best = null;
  let bestTime = 0;
  try {
    for (const slot of fs.readdirSync(savesRoot, { withFileTypes: true })) {
      if (!slot.isDirectory()) continue;
      const slotDir = path.join(savesRoot, slot.name);
      for (const prof of fs.readdirSync(slotDir, { withFileTypes: true })) {
        if (!prof.isDirectory()) continue;
        const dir = path.join(slotDir, prof.name);
        const stat = countFiles(dir);
        if (stat.files === 0) continue;
        if (stat.mtimeMs > bestTime) { bestTime = stat.mtimeMs; best = dir; }
      }
    }
  } catch { /* ignore */ }
  return best;
}

function countFiles(dir) {
  let files = 0;
  let bytes = 0;
  let mtimeMs = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      try {
        const st = fs.statSync(p);
        files += 1;
        bytes += st.size;
        if (st.mtimeMs > mtimeMs) mtimeMs = st.mtimeMs;
      } catch { /* ignore */ }
    }
  };
  walk(dir);
  return { files, bytes, mtimeMs };
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

function removeDirContents(dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    fs.rmSync(path.join(dir, e.name), { recursive: true, force: true });
  }
}

/* --------------------------------------------------------------- 設定檔 */

const DATA_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'GTA6Coop', 'launcher');
const PROFILES_FILE = path.join(DATA_DIR, 'profiles.json');
const SAVES_DIR = path.join(DATA_DIR, 'saves');

function ensureDirs() {
  fs.mkdirSync(SAVES_DIR, { recursive: true });
}

function loadProfiles() {
  ensureDirs();
  const raw = readText(PROFILES_FILE);
  if (!raw) return { profiles: [], nextId: 1 };
  try {
    const data = JSON.parse(raw);
    if (!Array.isArray(data.profiles)) data.profiles = [];
    if (!Number.isInteger(data.nextId)) data.nextId = data.profiles.length + 1;
    return data;
  } catch {
    return { profiles: [], nextId: 1 };
  }
}

function saveProfiles(data) {
  ensureDirs();
  fs.writeFileSync(PROFILES_FILE, JSON.stringify(data, null, 2), 'utf8');
}

function sanitizeProfile(input, existing) {
  const p = existing ? { ...existing } : {};
  const str = (v, def, max) => (typeof v === 'string' ? v.slice(0, max) : def);
  p.name = str(input.name, p.name || '新角色', 32).trim() || '新角色';
  p.nickname = str(input.nickname, p.nickname || p.name, 24);
  const srv = input.server || {};
  // 走同一套位址解析：清單檔用 | 分隔，ini 用換行分隔，
  // 這兩個欄位都不能被使用者（或任何來源）塞進分隔符。
  const addr = parseAddress(
    srv.host != null ? `${srv.host}:${srv.port != null ? srv.port : ''}` : null,
    (p.server && p.server.port) || DEFAULT_PORT
  ) || { host: (p.server && p.server.host) || '127.0.0.1', port: (p.server && p.server.port) || DEFAULT_PORT };
  p.server = {
    host: addr.host,
    port: addr.port,
    password: safeListValue(str(srv.password, (p.server && p.server.password) || '')),
  };
  const sync = input.sync || {};
  p.sync = {
    anim: sync.anim !== false,
    vehicle: sync.vehicle !== false,
    weapon: sync.weapon !== false,
  };
  p.hz = Number.isInteger(input.hz) && input.hz >= 5 && input.hz <= 50 ? input.hz : (p.hz || 20);
  p.updatedAt = new Date().toISOString();
  return p;
}

/* ------------------------------------------------------------ 伺服器探測 */

// INFO_REQ：12 bytes。不建立會話、不佔人數、不在對方留下幽靈玩家。
function buildInfoReq() {
  const packet = Buffer.alloc(12);
  packet.writeUInt32LE(MAGIC, 0);
  packet.writeUInt8(PROTOCOL_VERSION, 4);
  packet.writeUInt8(TYPE_INFO_REQ, 5);
  packet.writeUInt32LE((Math.random() * 0xffffffff) >>> 0, 8);   // nonce：server 原樣回填
  return packet;
}

// INFO_RES：22 bytes 固定 + 名稱 + uptime。解析失敗回 null（寧可不明也不誤報）。
// 欄位偏移見 server/lib/protocol.js encodeInfoRes / docs/PROTOCOL.md §2.9。
function parseInfoRes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 26) return null;
  if (buf.readUInt32LE(0) !== MAGIC) return null;
  if (buf.readUInt8(4) !== PROTOCOL_VERSION) return null;      // 舊/新版伺服器：不認，顯示「未探測」
  if (buf.readUInt8(5) !== TYPE_INFO_RES) return null;
  const nameLen = buf.readUInt8(21);
  if (22 + nameLen + 4 > buf.length) return null;
  return {
    players: buf.readUInt8(16),
    maxPlayers: buf.readUInt8(17),
    hz: buf.readUInt16LE(18),
    passwordRequired: buf.readUInt8(20) !== 0,
    serverName: buf.toString('utf8', 22, 22 + nameLen),
    uptimeSec: buf.readUInt32LE(22 + nameLen),
  };
}

function probeServer(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const v6 = String(host || '').includes(':');
    const sock = dgram.createSocket(v6 ? { type: 'udp6', ipv6Only: true } : 'udp4');
    const started = Date.now();
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.close(); } catch { /* ignore */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ reachable: false, error: '没有回应' }), timeoutMs);
    timer.unref?.();

    sock.on('error', (err) => {
      const code = err && err.code ? err.code : '';
      let msg = 'socket 錯誤';
      if (code === 'ENETUNREACH') msg = '本機沒有可用的 IPv6 路由';
      else if (code === 'EHOSTUNREACH') msg = '位址不可達（對方不在線或防火牆阻擋）';
      else if (code === 'ENETDOWN') msg = '網路未連線';
      else if (code === 'EACCES') msg = '被系統封鎖（防火牆 / 權限）';
      else if (code) msg = code;
      finish({ reachable: false, error: msg, code });
    });
    sock.on('message', (buf) => {
      const info = parseInfoRes(buf);
      if (!info) return;                     // 不是我們的封包，繼續等
      finish({ reachable: true, pingMs: Math.max(0, Date.now() - started), ...info });
    });

    try {
      sock.send(buildInfoReq(), port, host, (err) => {
        if (err) finish({ reachable: false, error: err.code === 'ENETUNREACH' ? '本機沒有可用的 IPv6 路由' : err.message, code: err.code });
      });
    } catch (err) {
      finish({ reachable: false, error: err.message });
    }
  });
}

/* -------------------------------------------------------- 伺服器收藏清單 */

// 啟動器自己的「通訊錄」，存在 LOCALAPPDATA（不进 repo、不进公開發行）：
//   servers.json   { servers: [{ id, name, host, port, password, source, addedAt, lastPlayedAt }] }
// mods\GTA6Coop.servers 是「外掛要讀的檔」，兩個用途不同：
//   servers.json      啟動器介面顯示／搜尋的來源，可以有很多台
//   GTA6Coop.servers  同步給遊戲內 F7 列表的子集（外掛上限 64 台）
const BOOK_FILE = path.join(DATA_DIR, 'servers.json');
const BOOK_MAX = 200;            // 啟動器介面容納量
const PLUGIN_LIST_MAX = 64;      // 外掛 serverlist.h 的上限，多寫的被忽略

function loadBook() {
  const raw = readText(BOOK_FILE);
  if (!raw) return { servers: [] };
  try {
    const data = JSON.parse(raw);
    if (!Array.isArray(data.servers)) return { servers: [] };
    data.servers = data.servers.filter((s) => s && typeof s.host === 'string' && Number.isInteger(s.port)).slice(0, BOOK_MAX);
    return data;
  } catch {
    return { servers: [] };
  }
}

function saveBook(book) {
  ensureDirs();
  book.servers = (book.servers || []).slice(0, BOOK_MAX);
  fs.writeFileSync(BOOK_FILE, JSON.stringify(book, null, 2), 'utf8');
}

function serverKeyOf(s) {
  return `${String(s.host).toLowerCase()}:${s.port}`;
}

// 解析 `host:port` / `host`（用預設埠）。回 null = 不合法。
// 規則與外掛的 SplitHostPort 一致：找最後一個冒號，後面全是數字才算埠。
function parseAddress(input, defaultPort = DEFAULT_PORT) {
  let raw = String(input == null ? '' : input).trim();
  if (!raw) return null;
  raw = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');   // 容許有人貼成 udp://host:port
  raw = raw.replace(/[/\\].*$/, '');                   // 容許尾部帶路徑
  let host = raw;
  let port = defaultPort;
  if (raw.startsWith('[')) {
    // [IPv6]:port 或 [IPv6]
    const close = raw.indexOf(']');
    if (close < 0) return null;
    host = raw.slice(1, close).trim();
    const rest = raw.slice(close + 1).trim();
    if (rest) {
      if (!rest.startsWith(':')) return null;
      const tail = rest.slice(1).trim();
      if (!/^\d{1,5}$/.test(tail)) return null;
      port = parseInt(tail, 10);
    }
  } else {
    const colons = (raw.match(/:/g) || []).length;
    if (colons >= 2) {
      // 裸 IPv6（例如 2408:8226::1）→ 整串都是位址，用預設埠
      host = raw;
    } else {
      const colon = raw.lastIndexOf(':');
      if (colon > 0 && colon < raw.length - 1) {
        const tail = raw.slice(colon + 1).trim();        // 「host : 24888」也要能用
        if (/^\d{1,5}$/.test(tail)) {
          host = raw.slice(0, colon).trim();
          port = parseInt(tail, 10);
        }
      }
    }
  }
  host = host.trim();
  if (!host || host.length > 64) return null;
  // 純點號的主機名沒有意義，而且是相對路徑的樣子（'../../x' 去掉尾路徑就剩 '..'）
  if (/^\.+$/.test(host)) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  // 主機名/IPv4 白名單：字母數字 . - _ ，以及 IPv6 的冒號與方括號。
  // 管線、空白、控制字元一律擋掉 —— 清單檔用 | 分隔，一個 | 就能改寫整行。
  const isV6 = host.includes(':');
  if (!isV6 && !/^[A-Za-z0-9._\-]+$/.test(host)) return null;
  // IPv6 用 Node 內建驗證（含 zone id 如 fe80::1%eth0）
  if (isV6 && !net.isIPv6(host.split('%')[0])) return null;
  return { host, port };
}

// 顯示/寫檔用：IPv6 要加方括號，否則 host:port 會被切錯
function formatHostPort(host, port) {
  const h = String(host == null ? '' : host);
  const wrapped = h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
  return `${wrapped}:${port}`;
}
// 寫進清單檔的名字必須無害：LAN 掃到的名稱來自網路上的 UDP 回應，是不可信輸入。
// 去掉 | （分隔符）、換行（可以插入整行）、控制字元，再截到外掛的上限 32 bytes。
function safeListName(raw, fallback) {
  let s = String(raw == null ? '' : raw);
  s = s.replace(/\|/g, ' ').replace(/[\r\n\t]+/g, ' ');
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) continue;
    out += ch;
  }
  out = out.trim().slice(0, 64);
  // 位元組截斷不切斷多位元組字元（與 server/lib/protocol.js truncateUtf8 同規則）
  let bytes = 0, cut = '';
  for (const ch of out) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (bytes + size > 32) break;
    bytes += size;
    cut += ch;
  }
  return cut.trim() || String(fallback || '').trim() || '未命名伺服器';
}

// 密碼欄位同樣以 | 分隔，所以也要洗；但密碼裡的空白是合法的，只擋分隔符與控制字元。
function safeListValue(raw) {
  let out = '';
  for (const ch of String(raw == null ? '' : raw)) {
    const cp = ch.codePointAt(0);
    if (ch === '|' || cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) continue;
    out += ch;
  }
  return out.slice(0, 64);
}

function sanitizeServerEntry(input, existing) {
  const p = existing ? { ...existing } : {};
  const str = (v, def, max) => (typeof v === 'string' ? v.slice(0, max) : def);
  const addr = parseAddress(input.host != null || input.port != null ? formatHostPort(input.host, input.port) : input.address, p.port || DEFAULT_PORT);
  if (!addr) return null;
  p.host = addr.host;
  p.port = addr.port;
  p.name = safeListName(input.name, `${addr.host}:${addr.port}`);
  p.password = safeListValue(str(input.password, p.password || '', 64));
  p.source = str(input.source, p.source || 'manual', 12);
  // 其他路由（同一台伺服器的別個位址）。沒傳這個欄位時沿用既有的 ——
  // 只改名字不該把路由抹掉，否則換路由救急的能力就跟著沒了。
  if (input.routes !== undefined) {
    const list = Array.isArray(input.routes)
      ? input.routes
      : (typeof input.routes === 'string' ? input.routes.split(/[,;\s]+/) : []);
    const selfKey = serverKeyOf(addr);
    const routes = [];
    for (const raw of list.slice(0, 8)) {
      const a = (raw && typeof raw === 'object' && raw.host)
        ? parseAddress(formatHostPort(raw.host, raw.port || addr.port), addr.port)
        : parseAddress(raw, addr.port);
      if (!a) continue;
      const k = serverKeyOf(a);
      if (k === selfKey || routes.some((r) => serverKeyOf(r) === k)) continue;
      routes.push({ host: a.host, port: a.port });
      if (routes.length >= 4) break;
    }
    if (routes.length) p.routes = routes;
    else delete p.routes;
  }
  p.addedAt = p.addedAt || new Date().toISOString();
  p.updatedAt = new Date().toISOString();
  return p;
}

// 加入或更新（以 host:port 為身分）。回 { book, entry, created }
function upsertServer(input, existingBook) {
  const book = existingBook || loadBook();
  // 先用位址找到同一 host:port 的既有記錄，再拿去當底：
  // 只改名字（沒傳 password）時要沿用旧密碼，否則一編輯就把密碼抹成空字串。
  const probe = parseAddress(
    input && (input.host != null || input.port != null) ? `${input.host || ''}:${input.port || ''}` : input && input.address,
    DEFAULT_PORT
  );
  const existing = probe ? book.servers.find((s) => serverKeyOf(s) === serverKeyOf(probe)) : null;
  const entry = sanitizeServerEntry(input, existing || null);
  if (!entry) return { book, entry: null, created: false, error: '地址不合法（例：192.168.1.20:24888）' };
  const key = serverKeyOf(entry);
  const idx = book.servers.findIndex((s) => serverKeyOf(s) === key);
  if (idx >= 0) {
    const merged = { ...book.servers[idx], ...entry, id: book.servers[idx].id, addedAt: book.servers[idx].addedAt };
    // 展開無法表達「這個欄位被清掉了」：舊記錄的 routes 會被 spread 復活，
    // 所以傳了 routes 而乾淨的結果沒有時，要明確刪掉。
    if (input && input.routes !== undefined && entry.routes === undefined) delete merged.routes;
    book.servers[idx] = merged;
    saveBook(book);
    return { book, entry: merged, created: false };
  }
  entry.id = 's' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36).padStart(2, '0');
  book.servers.unshift(entry);
  saveBook(book);
  return { book, entry, created: true };
}

/* ------------------------------------------------ 啟動器的「下次要連這個」 */

// 記下選中的伺服器與選中的角色，重新開視窗不用再挑一次。
// 只存 host/port/name，**不存密碼**（密碼在 servers.json 的收藏裡，不重覆放一份）。
const SELECTED_FILE = path.join(DATA_DIR, 'selected.json');

function loadSelection() {
  const raw = readText(SELECTED_FILE);
  if (!raw) return { server: null, profileId: null };
  try {
    const s = JSON.parse(raw) || {};
    const server = s.host && Number.isInteger(s.port)
      ? { host: s.host, port: s.port, name: s.name || `${s.host}:${s.port}`, at: s.at || null }
      : null;
    return { server, profileId: typeof s.profileId === 'string' ? s.profileId : null };
  } catch {
    return { server: null, profileId: null };
  }
}

function readSelectionField(patch) {
  const cur = loadSelection();
  // undefined＝沒傳（保持原樣），null＝明確清掉。用 `in` 判会让 {profileId: undefined} 把角色清掉。
  return { server: patch.server || cur.server, profileId: patch.profileId !== undefined ? patch.profileId : cur.profileId };
}

function saveSelection(sel) {
  ensureDirs();
  const payload = {
    host: sel.server ? sel.server.host : null,
    port: sel.server ? sel.server.port : null,
    name: sel.server ? sel.server.name : null,
    profileId: sel.profileId || null,
    at: new Date().toISOString(),
  };
  if (!payload.host || !payload.port) return;      // 還沒選過伺服器，不必留檔
  try { fs.writeFileSync(SELECTED_FILE, JSON.stringify(payload, null, 2), 'utf8'); } catch { /* ignore */ }
}

function setSelected(srv, profileId) {
  if (!srv || !srv.host || !Number.isInteger(srv.port)) return;
  saveSelection(readSelectionField({ server: srv, profileId }));
}

// 把收藏清單同步進外掛真的會讀的檔案。
// 外掛格式：`名稱 | host:port | 密碼`（见 plugin/src/serverlist.h）
function writePluginServerList(serversFile, entries, preferredKey) {
  if (!serversFile) return { written: 0, path: '' };
  fs.mkdirSync(path.dirname(serversFile), { recursive: true });
  const seen = new Set();
  const ordered = [];
  // 正在玩的放第一行 —— 遊戲內 F7 打開就看到它選中
  const sorted = [...entries].sort((a, b) => {
    const ap = preferredKey && serverKeyOf(a) === preferredKey ? 0 : 1;
    const bp = preferredKey && serverKeyOf(b) === preferredKey ? 0 : 1;
    return ap - bp;
  });
  for (const s of sorted) {
    const k = serverKeyOf(s);
    if (seen.has(k)) continue;
    seen.add(k);
    ordered.push(s);
    if (ordered.length >= PLUGIN_LIST_MAX) break;
  }
  const lines = [
    '# 由 GTA6Coop 启动器生成 —— 手改会被下次同步盖掉。',
    '# 要长期保留请在启动器里添加（游戏内 F7 按 A 加的也会被插件自己追加）。',
    '',
    ...ordered.map((s) => `${safeListName(s.name, formatHostPort(s.host, s.port))} | ${formatHostPort(s.host, s.port)} | ${safeListValue(s.password)}`),
  ];
  fs.writeFileSync(serversFile, lines.join('\r\n') + '\r\n', 'utf8');
  return { written: ordered.length, path: serversFile };
}

/* ------------------------------------------------------ LAN 廣播探索 */

// 本機每個介面的「限定廣播位址」：interface_ip OR ~netmask。
// 255.255.255.255 只能到本 subnet，加上限定廣播才有機會跨 VLAN 路由器。
function broadcastTargets() {
  const targets = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      if (!iface.netmask) continue;
      const ip = iface.address.split('.').map(Number);
      const nm = iface.netmask.split('.').map(Number);
      if (ip.length !== 4 || nm.length !== 4 || ip.some(Number.isNaN) || nm.some(Number.isNaN)) continue;
      const bcast = ip.map((x, i) => (x | (~nm[i] & 0xff)) >>> 0).join('.');
      targets.add(bcast);
    }
  }
  return [...targets];
}

// 掃一批埠：對每個 (廣播位址, 埠) 送一次 INFO_REQ，收集所有回應。
// 重點：伺服器的回覆地址就是它能被連上的地址 —— 不需要對方知道自己的對外 IP，
// 所以 NAT 內的朋友只要在同一個 LAN 就會出現。
// 用既有 0x0A/0x0B 封包，不建立連線、不在對方留下幽靈玩家（見 docs/PROTOCOL.md §2.9）。
function scanLan({ ports, timeoutMs = 1600, targets, onFound } = {}) {
  const portList = (Array.isArray(ports) && ports.length ? ports : [DEFAULT_PORT])
    .filter((p) => Number.isInteger(p) && p > 0 && p <= 65535)
    .slice(0, 12);
  // 自測可以指定單一目標；正式使用走廣播（含 255.255.255.255 與每個介面的限定廣播）
  const targetList = (Array.isArray(targets) && targets.length ? targets : broadcastTargets())
    .filter((t) => /^[0-9.]+$/.test(String(t)))
    .slice(0, 32);
  return new Promise((resolve) => {
    const found = new Map();   // host:port -> result
    // 廣播只在 IPv4 做（targetList 已經只留 IPv4），所以一定是 udp4
    const sock = dgram.createSocket('udp4');
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      try { sock.close(); } catch { /* ignore */ }
      // 同一台在每個介面都回一次 → 先合併成「一台一列」，再由快到慢排
      resolve(groupRoutes([...found.values()]).sort((a, b) => a.pingMs - b.pingMs));
    };
    const started = Date.now();
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();

    sock.on('error', () => finish());
    sock.on('message', (buf, rinfo) => {
      const parsed = parseInfoRes(buf);
      if (!parsed) return;
      // server 從它自己綁定的 socket 回覆，所以來源埠 = 它的監聽埠、
      // 來源地址 = 它能被連上的地址。不需要對方知道自己的對外 IP。
      const host = rinfo.address;
      const port = rinfo.port;
      const key = `${host}:${port}`;
      if (found.has(key)) return;
      const result = { ...parsed, host, port, reachable: true, discovered: true, pingMs: Math.max(0, Date.now() - started) };
      found.set(key, result);
      if (typeof onFound === 'function') { try { onFound(result); } catch { /* ignore */ } }
    });

    try {
      sock.bind({ port: 0, address: '0.0.0.0' }, () => {
        try { sock.setBroadcast(true); } catch { /* ignore */ }
        const packet = buildInfoReq();
        for (const port of portList) {
          for (const t of targetList) {
            try { sock.send(packet, port, t); } catch { /* ignore */ }
          }
        }
      });
    } catch {
      finish();
    }
  });
}

/* ------------------------------------------------------- 寫入插件設定 */

// server 省略就用 profile 自己存的；啟動器「玩這台」會傳選中的那台。
// 清單檔一律用外掛真正會讀的路徑（ini 的 servers_file），不再寫死檔名。
function writePluginConfig(paths, profile, server) {
  const mods = paths.mods;
  fs.mkdirSync(mods, { recursive: true });
  const srv = server || profile.server;

  const iniPath = path.join(mods, 'GTA6Coop.ini');
  let ini = readText(iniPath);
  if (!ini) ini = readText(path.join(__dirname, '..', 'plugin', 'GTA6Coop.ini.example')) || getSeaAssetText('GTA6Coop.ini.example') || '';

  // 一律寫成 `key = value`：原本 capture 的 prefix 只有到冒號（'host ='），
  // 直接接上值會變成 'host =127.0.0.1'，看著像檔壞了。
  const setKey = (text, key, value) => {
    const re = new RegExp('^(\\s*)' + key + '\\s*=.*$', 'm');
    if (re.test(text)) return text.replace(re, (m, indent) => `${indent}${key} = ${value}`);
    return text.replace(/\s*$/, '') + `\n${key} = ${value}\n`;
  };
  ini = setKey(ini, 'host', srv.host);
  ini = setKey(ini, 'port', srv.port);
  ini = setKey(ini, 'password', srv.password || '');
  ini = setKey(ini, 'name', profile.nickname);
  ini = setKey(ini, 'hz', profile.hz);
  ini = setKey(ini, 'sync_anim', profile.sync.anim ? 1 : 0);
  ini = setKey(ini, 'sync_vehicle', profile.sync.vehicle ? 1 : 0);
  ini = setKey(ini, 'sync_weapon', profile.sync.weapon ? 1 : 0);
  fs.writeFileSync(iniPath, ini, 'utf8');

  // 把啟動器的收藏整批同步給遊戲內 F7 列表，正在玩的排第一。
  // 這樣「在啟動器搜到 → 進遊戲按 F7」看到的是同一份清單。
  // 玩過的一律先進收藏：不然清單只由 book 重建，這台會在下次啟動時凭空消失。
  const serversPath = resolveServersFile(mods);
  const { book } = upsertServer(
    { host: srv.host, port: srv.port, name: srv.name, password: srv.password, source: srv.source },
    loadBook()
  );
  const entries = [...book.servers];
  const list = writePluginServerList(serversPath, entries, serverKeyOf(srv));
  return { iniPath, serversPath, listed: list.written };
}

/* ------------------------------------------------------------ 遊戲啟動 */

let running = { game: false, pid: null, startedAt: null, mode: null, profileId: null, profileName: null, server: null };

function isGameRunning() {
  if (!running.pid) return false;
  try {
    process.kill(running.pid, 0);
    return true;
  } catch {
    running = { game: false, pid: null, startedAt: null, mode: null, profileId: null, profileName: null, server: null };
    return false;
  }
}

function launchError(message, code) {
  const err = new Error(message);
  err.code = code || 'LAUNCH_FAILED';
  return err;
}

// 啟動前的檢查一律先做，免得進了遊戲才發現沒联机：啟動器最大的價值就是
// 「按下玩就一定連得上，連不上會告訴你為什麼」。
function assertLaunchable(paths, opts = {}) {
  if (isGameRunning()) throw launchError('游戏已经在运行中', 'ALREADY_RUNNING');
  if (!paths.larp) throw launchError('找不到 LARP 安装（需要含 bin\\larp.exe 的文件夹）', 'NO_LARP');
  if (!paths.mods) throw launchError('LARP 目录下没有 mods 文件夹', 'NO_MODS');
  if (!fs.existsSync(paths.launchScript)) throw launchError('找不到 LARP 启动脚本：' + paths.launchScript, 'NO_SCRIPT');
  const plugin = path.join(paths.mods, 'GTA6Coop.asi');
  if (!fs.existsSync(plugin) && !opts.force) {
    throw launchError('mods 里没有 GTA6Coop.asi —— 现在启动能进游戏但不会联机。把外挂放进 ' + paths.mods + ' 再按一次，或选“照常启动”', 'NO_PLUGIN');
  }
  const vicehook = path.join(paths.mods, 'ViceHook.dll');
  if (!fs.existsSync(vicehook) && !opts.force) {
    throw launchError('mods 里没有 ViceHook.dll（外挂的载入器），外挂不会被载起。请先安装 ViceHook', 'NO_HOOK');
  }
}

function launchGame(paths, profile, mode, server, opts = {}) {
  assertLaunchable(paths, opts);
  const written = writePluginConfig(paths, profile, server);

  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', paths.launchScript];
  if (mode === 'S') args.push('-SeriesS');
  const shell = process.env.ComSpec || 'cmd.exe';
  const child = spawn('powershell.exe', args, {
    cwd: paths.larp,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  const srv = server || profile.server;
  running = {
    game: true,
    pid: child.pid,
    startedAt: new Date().toISOString(),
    mode: mode || 'X',
    profileId: profile.id,
    profileName: profile.name,
    server: { host: srv.host, port: srv.port, name: srv.name || `${srv.host}:${srv.port}` },
  };
  setSelected(srv, profile.id);   // 用哪個角色啟動的，就要記成哪個 —— 否則面板顯示錯角色
  return { ...running, written };
}

/* --------------------------------------------------------------- HTTP */

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1e6) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => {
      if (!body) { resolve({}); return; }
      try { resolve(JSON.parse(body)); } catch (err) { reject(new Error('JSON 解析失敗')); }
    });
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function buildState() {
  const paths = detectPaths();
  const data = loadProfiles();
  const saveStat = paths.saves ? countFiles(paths.saves) : { files: 0, bytes: 0, mtimeMs: 0 };
  const profiles = data.profiles.map((p) => {
    const backupDir = path.join(SAVES_DIR, p.id);
    const meta = readText(path.join(backupDir, 'meta.json'));
    let backup = null;
    if (meta) { try { backup = JSON.parse(meta); } catch { backup = null; } }
    return { ...p, hasBackup: Boolean(backup), backup };
  });
  const book = loadBook();
  const selection = loadSelection();
  // 選中的伺服器可能不在收藏裡（例如刚从 LAN 扫到还没存），用收藏補密碼
  if (selection.server) {
    const match = book.servers.find((s) => serverKeyOf(s) === serverKeyOf(selection.server));
    if (match) selection.server = { ...selection.server, password: match.password, name: match.name };
  }
  return {
    launcherVersion: LAUNCHER_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    defaultPort: DEFAULT_PORT,
    paths: {
      larp: paths.larp,
      game: paths.game,
      saves: paths.saves,
      mods: paths.mods,
      launchScript: paths.launchScript,
      serversFile: paths.serversFile,
      ok: paths.ok,
      problems: paths.problems,
    },
    running: { ...running, game: isGameRunning() },
    selection,
    book: book.servers,
    save: {
      found: Boolean(paths.saves),
      files: saveStat.files,
      bytes: saveStat.bytes,
      updatedAt: saveStat.mtimeMs ? new Date(saveStat.mtimeMs).toISOString() : null,
    },
    mods: {
      viceHook: fs.existsSync(path.join(paths.mods || '', 'ViceHook.dll')),
      plugin: fs.existsSync(path.join(paths.mods || '', 'GTA6Coop.asi')),
      pluginSize: (() => { try { return fs.statSync(path.join(paths.mods, 'GTA6Coop.asi')).size; } catch { return 0; } })(),
      trainer: fs.existsSync(path.join(paths.mods || '', 'worldsmith.dll')),
    },
    profiles,
  };
}

/* -------------------------------------------------- 已知伺服器的合集 */

// 外掛清單檔的格式：名稱 | host:port | 密碼（# / ; 開頭是註解）
function parsePluginServerList(file) {
  const raw = file ? readText(file) : null;
  if (!raw) return [];
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith(';')) continue;
    const parts = t.split('|').map((x) => x.trim());
    const addr = parts.length >= 2 ? parts[1] : parts[0];
    const parsed = parseAddress(addr, DEFAULT_PORT);
    if (!parsed) continue;
    out.push({ name: parts[0] || `${parsed.host}:${parsed.port}`, host: parsed.host, port: parsed.port, password: parts[2] || '', source: 'file' });
    if (out.length >= PLUGIN_LIST_MAX) break;
  }
  return out;
}

// 收藏優先（有密碼、有名字），其餘來源補進沒見過的位址。
function collectKnownServers(paths) {
  const book = loadBook().servers;
  const byKey = new Map();
  const add = (e) => {
    if (!e || !e.host || !Number.isInteger(e.port)) return;
    const key = serverKeyOf(e);
    if (byKey.has(key)) return;
    byKey.set(key, e);
  };
  for (const s of book) add(s);
  const sel = loadSelection().server;
  if (sel) add({ ...sel, source: 'selected' });
  for (const s of parsePluginServerList(paths.serversFile)) add(s);
  for (const prof of loadProfiles().profiles) {
    if (prof.server && prof.server.host) {
      add({ name: prof.server.name || `${prof.server.host}:${prof.server.port}`, host: prof.server.host, port: prof.server.port, password: prof.server.password || '', source: 'profile' });
    }
  }
  // 選中的排最前，其次按加入時間（收藏本身就是 unshift 新的在前）
  const all = [...byKey.values()];
  const selKey = sel ? serverKeyOf(sel) : null;
  return all.sort((a, b) => (selKey && serverKeyOf(a) === selKey ? 0 : 1) - (selKey && serverKeyOf(b) === selKey ? 0 : 1));
}

// 有限並發的探測池：一次全開會同時幾百個 UDP socket。
/* 一台伺服器可能有幾個「能連进去的位址」：區域網路 IP、Radmin/Tailscale 那張卡、
   loopback。廣播時它每個介面都回一次 —— 對玩家那是「一台」，不是三台。
   指紋 = 名稱 + 人數上限 + Hz + 要不要密碼，且開機時間相差 ≤3 秒（同一輪掃描的
   同一台必然幾乎相同）。任何一項不確定就寧可多列一列，也不把兩台朋友的伺服器
   併成一台。群組順序沿用輸入順序（所以「選中的排最前」不會被排序打散），
   代表位址 = 該群組最先出現的那個，其餘進 alternates。 */
function routeFingerprint(r) {
  if (!r.reachable || !r.serverName) return null;      // 無名字的伺服器不合併
  return `${r.serverName}|${r.maxPlayers}|${r.hz}|${r.passwordRequired ? 1 : 0}`;
}
function groupRoutes(rows, uptimeTolerance = 3) {
  const groups = [];
  for (const r of rows || []) {
    const fp = routeFingerprint(r);
    let bucket = null;
    if (fp) {
      bucket = groups.find((g) => g.fp === fp
        && Math.abs((g.primary.uptimeSec == null ? -1e9 : g.primary.uptimeSec)
                  - (r.uptimeSec == null ? -1e9 : r.uptimeSec)) <= uptimeTolerance);
    }
    if (bucket) bucket.extra.push(r);
    else groups.push({ fp, primary: r, extra: [] });
  }
  return groups.map((g) => {
    const alts = g.extra
      .slice()
      .sort((a, b) => (a.pingMs == null ? 1e9 : a.pingMs) - (b.pingMs == null ? 1e9 : b.pingMs))
      .map((a) => ({ host: a.host, port: a.port, pingMs: a.pingMs }));
    const out = { ...g.primary };
    if (alts.length) { out.alternates = alts; out.routes = alts.map((a) => `${a.host}:${a.port}`); }
    else if (g.primary.routes) out.routes = g.primary.routes;
    return out;
  });
}

async function probePool(entries, timeoutMs = 1200, concurrency = 8) {
  const results = new Array(entries.length);
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const i = cursor++;
      if (i >= entries.length) return;
      const e = entries[i];
      const probe = await probeServer(e.host, e.port, timeoutMs);
      results[i] = { ...e, ...probe, probed: true };
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, entries.length)) }, worker));
  return results.filter(Boolean);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function serveStatic(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  const method = req.method;

  if (method === 'GET' && (p === '/' || p === '/index.html')) {
    const embeddedHtml = getSeaAssetText('index.html');
    if (embeddedHtml !== null) {
      const buf = Buffer.from(embeddedHtml, 'utf8');
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': buf.length,
      });
      res.end(buf);
      return;
    }
    serveStatic(res, path.join(__dirname, 'public', 'index.html'));
    return;
  }
  if (method === 'GET' && p === '/healthz') { res.writeHead(200); res.end('ok'); return; }
  if (method === 'GET' && p === '/api/state') { json(res, 200, buildState()); return; }

  if (method === 'GET' && p === '/api/logs') {
    const larp = findLarpRoot();
    const lines = Math.min(400, Math.max(10, parseInt(url.searchParams.get('lines') || '80', 10) || 80));
    let text = '';
    if (larp) {
      const log = path.join(larp, 'logs', 'play.log');
      const raw = readText(log);
      if (raw) text = raw.split(/\r?\n/).slice(-lines).join('\n');
    }
    json(res, 200, { text });
    return;
  }

  // 列表 = 收藏 ∪ 外掛清單檔 ∪ 各角色存的伺服器 ∪ 選中的那台。
  // 一次 GET 就把「你知道的」和「你玩過的」全放進來，啟動器介面无需再拼第二個來源。
  if (method === 'GET' && p === '/api/servers') {
    const paths = detectPaths();
    const candidates = collectKnownServers(paths);
    const limit = Math.min(60, Math.max(1, parseInt(url.searchParams.get('limit') || '60', 10) || 60));
    const toProbe = candidates.slice(0, limit);
    const rest = candidates.slice(limit);
    const probed = groupRoutes(await probePool(toProbe, 1200));
    json(res, 200, {
      servers: [...probed, ...rest.map((e) => ({ ...e, reachable: false, probed: false, error: '未探测（列表太长）' }))],
      total: candidates.length,
      probed: toProbe.length,
    });
    return;
  }

  // LAN 掃描：廣播 INFO_REQ，誰回就是誰。不需要事先知道地址。
  if (method === 'POST' && p === '/api/discover') {
    const body = await readJson(req);
    const paths = detectPaths();
    const book = loadBook();
    // 掃預設埠 + 已經知道的埠（朋友可能改過 --port）
    const ports = new Set([DEFAULT_PORT]);
    for (const s of book.servers) ports.add(s.port);
    for (const s of collectKnownServers(paths)) ports.add(s.port);
    if (Array.isArray(body.ports)) for (const x of body.ports) { const v = parseInt(x, 10); if (v > 0 && v <= 65535) ports.add(v); }
    const timeoutMs = Math.min(4000, Math.max(400, parseInt(body.timeoutMs, 10) || 1600));
    const found = await scanLan({ ports: [...ports], timeoutMs });
    // 掃到的自動進收藏（不含密碼 —— 要密碼的會在連的時候問）。
    // routes 一起存：萬一最好的那條路由不通，還能換 VPN 卡那條。
    for (const f of found) {
      upsertServer({
        host: f.host, port: f.port,
        name: f.serverName || `${f.host}:${f.port}`,
        routes: f.routes, source: 'lan',
      }, book);
    }
    json(res, 200, {
      found: found.map((f) => ({ ...f, name: f.serverName || `${f.host}:${f.port}` })),
      ports: [...ports],
      targets: broadcastTargets(),
      count: found.length,
    });
    return;
  }

  // 收藏管理：加入 / 修改 / 刪除
  if (method === 'POST' && p === '/api/book') {
    const body = await readJson(req);
    const paths = detectPaths();
    if (body.remove) {
      const book = loadBook();
      const before = book.servers.length;
      book.servers = book.servers.filter((s) => serverKeyOf(s) !== `${String(body.host || '').toLowerCase()}:${parseInt(body.port, 10)}`);
      saveBook(book);
      writePluginServerList(paths.serversFile, book.servers, null);
      json(res, 200, { ok: true, removed: before - book.servers.length, count: book.servers.length });
      return;
    }
    const result = upsertServer(body, null);
    if (!result.entry) { json(res, 400, { error: result.error }); return; }
    writePluginServerList(paths.serversFile, result.book.servers, serverKeyOf(result.entry));
    json(res, 200, { ok: true, entry: result.entry, created: result.created, count: result.book.servers.length });
    return;
  }

  // 選中一台（還沒啟動，只是「下次按玩就用這個」）
  if (method === 'POST' && p === '/api/select') {
    const body = await readJson(req);
    const paths = detectPaths();
    const addr = parseAddress(body.address || formatHostPort(body.host, body.port), DEFAULT_PORT);
    if (!addr) { json(res, 400, { error: '地址不合法（例：192.168.1.20:24888）' }); return; }
    const result = upsertServer({ ...addr, name: body.name, password: body.password, source: body.source || 'manual' }, null);
    if (!result.entry) { json(res, 400, { error: result.error }); return; }
    setSelected(result.entry, body.profileId);
    writePluginServerList(paths.serversFile, result.book.servers, serverKeyOf(result.entry));
    json(res, 200, { ok: true, server: result.entry, selection: loadSelection() });
    return;
  }

  if (method === 'POST' && p === '/api/profiles') {
    const body = await readJson(req);
    const data = loadProfiles();
    if (body.id) {
      const idx = data.profiles.findIndex((x) => x.id === body.id);
      if (idx < 0) { json(res, 404, { error: '找不到这个角色' }); return; }
      data.profiles[idx] = sanitizeProfile(body, data.profiles[idx]);
      saveProfiles(data);
      json(res, 200, { profile: data.profiles[idx] });
      return;
    }
    const profile = sanitizeProfile(body, null);
    profile.id = 'p' + data.nextId++;
    profile.createdAt = new Date().toISOString();
    data.profiles.push(profile);
    saveProfiles(data);
    json(res, 200, { profile });
    return;
  }

  const mProfile = p.match(/^\/api\/profiles\/([^/]+)\/(backup|restore|apply|delete)$/);
  if (method === 'POST' && mProfile) {
    const id = decodeURIComponent(mProfile[1]);
    const action = mProfile[2];
    const data = loadProfiles();
    const idx = data.profiles.findIndex((x) => x.id === id);
    if (idx < 0) { json(res, 404, { error: '找不到这个角色' }); return; }
    const profile = data.profiles[idx];
    const paths = detectPaths();
    const backupDir = path.join(SAVES_DIR, id);

    try {
      if (action === 'delete') {
        data.profiles.splice(idx, 1);
        saveProfiles(data);
        fs.rmSync(backupDir, { recursive: true, force: true });
        json(res, 200, { ok: true });
        return;
      }
      if (action === 'apply') {
        const written = writePluginConfig(paths, profile);
        json(res, 200, { ok: true, written });
        return;
      }
      if (action === 'backup') {
        if (!paths.saves) throw new Error('找不到当前存档');
        if (isGameRunning()) throw new Error('请先完全退出游戏再备份');
        fs.rmSync(backupDir, { recursive: true, force: true });
        fs.mkdirSync(backupDir, { recursive: true });
        copyDir(paths.saves, path.join(backupDir, 'save'));
        const stat = countFiles(path.join(backupDir, 'save'));
        const meta = {
          at: new Date().toISOString(),
          files: stat.files,
          bytes: stat.bytes,
          source: paths.saves,
          profileName: profile.name,
        };
        fs.writeFileSync(path.join(backupDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
        json(res, 200, { ok: true, meta });
        return;
      }
      if (action === 'restore') {
        if (!paths.saves) throw new Error('找不到当前存档');
        if (isGameRunning()) throw new Error('请先完全退出游戏再还原');
        const src = path.join(backupDir, 'save');
        if (!fs.existsSync(src)) throw new Error('这个角色还没有备份');
        // 先自動快照目前存檔（出錯可回溯）
        const snapshot = path.join(backupDir, 'before-restore-' + Date.now());
        copyDir(paths.saves, snapshot);
        removeDirContents(paths.saves);
        copyDir(src, paths.saves);
        const stat = countFiles(paths.saves);
        json(res, 200, { ok: true, restored: stat, snapshot });
        return;
      }
    } catch (err) {
      json(res, 400, { error: err.message });
      return;
    }
  }

  if (method === 'POST' && p === '/api/launch') {
    const body = await readJson(req);
    const data = loadProfiles();
    const profile = data.profiles.find((x) => x.id === body.id);
    if (!profile) { json(res, 404, { error: '找不到这个角色' }); return; }
    const paths = detectPaths();
    try {
      const info = launchGame(paths, profile, body.mode === 'S' ? 'S' : 'X', null, { force: Boolean(body.force) });
      json(res, 200, { ok: true, running: info });
    } catch (err) {
      json(res, 400, { error: err.message, code: err.code || 'LAUNCH_FAILED' });
    }
    return;
  }

  // 啟動器的主按鈕：一台選中的伺服器 + 一個角色 → 寫設定、同步清單、啟動遊戲。
  // 伺服器不必是角色自己存的那台 —— 這就是「在啟動器裡選服再玩」。
  if (method === 'POST' && p === '/api/play') {
    const body = await readJson(req);
    const paths = detectPaths();
    const data = loadProfiles();
    const sel = loadSelection();

    // 1) 角色：明確指定 > 選中的 > 唯一的一個 > 建一個預設的
    let profile = null;
    const wantedId = body.profileId || sel.profileId;
    if (wantedId) profile = data.profiles.find((x) => x.id === wantedId) || null;
    // 建立角色延後到位址驗證之後（避免位址打錯也寫進 profiles.json）

    if (!profile && data.profiles.length === 1) profile = data.profiles[0];
    if (!profile && !body.createProfile) {
      json(res, 400, {
        error: data.profiles.length ? '先选一个角色再按玩' : '还没有角色 —— 建一个（名字与昵称）就能开始',
        code: 'NO_PROFILE',
        profiles: data.profiles.map((x) => ({ id: x.id, name: x.name, nickname: x.nickname })),
      });
      return;
    }

    // 2) 伺服器：明確指定 > 選中的 > 角色自己存的那台
    let server = null;
    const rawAddr = body.address || (body.host ? formatHostPort(body.host, body.port) : null);
    if (rawAddr) {
      const addr = parseAddress(rawAddr, DEFAULT_PORT);
      if (!addr) { json(res, 400, { error: '地址不合法（例：192.168.1.20:24888）', code: 'BAD_ADDRESS' }); return; }
      server = addr;
    } else if (sel.server) {
      server = sel.server;
    } else if (profile.server && profile.server.host) {
      server = profile.server;
    }
    if (!server) { json(res, 400, { error: '先选一台服务器，或在下面直接输地址', code: 'NO_SERVER' }); return; }

    // 位址已驗證，現在才建立角色（避免 400 也寫入 profiles.json）
    if (!profile && body.createProfile) {
      profile = sanitizeProfile(body.createProfile === true ? {} : body.createProfile, null);
      profile.id = 'p' + data.nextId++;
      profile.createdAt = new Date().toISOString();
      // 用它玩的是哪台就記哪台。不蓋這一筆的話，新建角色的 server 停在 sanitizeProfile 的
      // 預設 127.0.0.1:24888，而 collectKnownServers 会把角色的也併進列表 —— 大廳就多出一条
      // 「✕ 没有回应」的死列，玩家从来没见过那个地址。
      if (!body.createProfile || !body.createProfile.server) {
        profile.server = { host: server.host, port: server.port, password: '' };   // 密碼只存收藏一份
      }
      data.profiles.push(profile);
      saveProfiles(data);
    }
    if (!profile) { json(res, 400, { error: '先建立一个角色', code: 'NO_PROFILE' }); return; }

    // 密碼：請求 > 收藏裡這台的 > 角色存的（同位址才算）
    const bookEntry = loadBook().servers.find((s) => serverKeyOf(s) === serverKeyOf(server));
    server = {
      host: server.host,
      port: server.port,
      name: server.name || (bookEntry && bookEntry.name) || formatHostPort(server.host, server.port),
      password: body.password != null ? safeListValue(body.password)
        : (bookEntry && bookEntry.password) || (serverKeyOf(server) === serverKeyOf(profile.server) ? profile.server.password : '') || '',
    };

    // 3) 要密碼但沒有 → 先問，不要默默連上去被拒
    if (!body.force && !server.password) {
      const probe = await probeServer(server.host, server.port, 1200);
      if (probe.reachable && probe.passwordRequired) {
        json(res, 200, { ok: false, needPassword: true, server, info: probe, error: '这台服务器要密码', code: 'NEED_PASSWORD' });
        return;
      }
      if (!probe.reachable) {
        json(res, 200, {
          ok: false, unreachable: true, server, probe,
          error: `连不上 ${formatHostPort(server.host, server.port)} —— ${probe.error || '没有回应'}。还是要启动的话按“照常启动”，进游戏后再按 F7 重连。`,
          code: 'UNREACHABLE',
        });
        return;
      }
      server.name = probe.serverName || server.name;
      server.live = { players: probe.players, maxPlayers: probe.maxPlayers, hz: probe.hz, uptimeSec: probe.uptimeSec };
    }

    // 4) 記進收藏 + 選中，再啟動
    const up = upsertServer({ ...server, source: body.source || 'played' }, null);
    if (!up.entry) { json(res, 400, { error: up.error, code: 'BAD_ADDRESS' }); return; }
    setSelected(up.entry, profile.id);
    try {
      const info = launchGame(paths, profile, body.mode === 'S' ? 'S' : 'X', up.entry, { force: Boolean(body.force) });
      const pluginInstalled = fs.existsSync(path.join(paths.mods || '', 'GTA6Coop.asi'));
      json(res, 200, {
        ok: true, running: info,
        server: up.entry,
        profile: { id: profile.id, name: profile.name, nickname: profile.nickname },
        pluginInstalled,
        warning: pluginInstalled ? undefined : '联机外挂未安装（mods\\GTA6Coop.asi 不存在）——游戏会启动，但不会有 F7 / 同步功能',
      });
    } catch (err) {
      json(res, 400, { error: err.message, code: err.code || 'LAUNCH_FAILED', server, profileId: profile.id });
    }
    return;
  }

  if (method === 'POST' && p === '/api/select-profile') {
    const body = await readJson(req);
    const data = loadProfiles();
    if (body.profileId && !data.profiles.some((x) => x.id === body.profileId)) {
      json(res, 404, { error: '找不到这个角色' });
      return;
    }
    saveSelection(readSelectionField({ server: loadSelection().server, profileId: body.profileId || null }));
    json(res, 200, { ok: true, selection: loadSelection() });
    return;
  }

  if (method === 'POST' && p === '/api/stop') {
    if (!isGameRunning()) { json(res, 200, { ok: true, already: true }); return; }
    try { process.kill(running.pid); } catch { /* ignore */ }
    running = { game: false, pid: null, startedAt: null, mode: null };
    json(res, 200, { ok: true });
    return;
  }

  json(res, 404, { error: 'not found' });
}

/* ---------------------------------------------------------------- 啟動 */

function findAppBrowser() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

function createLogger(toFile) {
  const logFile = path.join(DATA_DIR, 'launcher.log');
  if (toFile) {
    try {
      ensureDirs();
      const st = fs.existsSync(logFile) ? fs.statSync(logFile) : null;
      if (st && st.size > 1024 * 1024) fs.truncateSync(logFile, 0);
    } catch { /* ignore */ }
  }
  return (msg) => {
    if (!IS_SEA) console.log(msg);
    if (toFile) {
      try { fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${msg}\r\n`, 'utf8'); } catch { /* ignore */ }
    }
  };
}

function cleanStaleWindowProfiles() {
  try {
    for (const e of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
      if (!e.isDirectory() || !e.name.startsWith('window-profile')) continue;
      try { fs.rmSync(path.join(DATA_DIR, e.name), { recursive: true, force: true }); } catch { /* in use by another instance */ }
    }
  } catch { /* ignore */ }
}

function showFatalDialog(message) {
  try {
    const safe = String(message || '').replace(/'/g, "''");
    const child = spawn('powershell.exe', [
      '-NoProfile', '-WindowStyle', 'Hidden', '-Command',
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('${safe}', 'GTA6Coop 启动器', 'OK', 'Error') | Out-Null`,
    ], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  } catch { /* ignore */ }
}

function main() {
  const args = process.argv.slice(2);
  let explicitPort = null;
  const portIdx = args.indexOf('--port');
  if (portIdx >= 0 && args[portIdx + 1]) {
    const parsed = parseInt(args[portIdx + 1], 10);
    if (parsed > 0 && parsed <= 65535) explicitPort = parsed;
  }
  const wantNoWindow = args.includes('--no-window') || args.includes('--headless');
  const wantWindow = !wantNoWindow && (IS_SEA || args.includes('--window'));

  ensureDirs();
  const log = createLogger(IS_SEA || wantWindow);
  const paths = detectPaths();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      try { json(res, 500, { error: err.message }); } catch { /* ignore */ }
    });
  });

  let windowProc = null;
  let profileDir = null;
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (windowProc && !windowProc.killed) {
      try { windowProc.kill(); } catch { /* ignore */ }
    }
    if (profileDir) {
      try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const onListening = () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : (explicitPort || 8765);
    const url = `http://127.0.0.1:${actualPort}/`;
    log(`[i] GTA6Coop Launcher ${LAUNCHER_VERSION} (${IS_SEA ? 'exe' : 'node'}) → ${url}`);
    log(`[i] 数据目录：${DATA_DIR}`);
    if (paths.larp) log(`[i] LARP：${paths.larp}`);
    if (paths.game) log(`[i] 游戏：${paths.game}`);
    if (paths.saves) log(`[i] 存档：${paths.saves}`);
    for (const problem of paths.problems) log(`[!] ${problem}`);

    if (!wantWindow) {
      log('[i] 按 Ctrl+C 退出');
      return;
    }

    const browser = findAppBrowser();
    if (!browser) {
      log('[!] 找不到 Edge/Chrome，使用系统默认浏览器开启');
      try {
        const cmd = spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
        cmd.unref();
      } catch (err) {
        log('[X] 开启浏览器失败：' + err.message);
      }
      return;
    }

    cleanStaleWindowProfiles();
    profileDir = path.join(DATA_DIR, `window-profile-${process.pid}`);
    try { fs.mkdirSync(profileDir, { recursive: true }); } catch { /* ignore */ }

    windowProc = spawn(browser, [
      `--app=${url}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1280,820',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
    ], { stdio: 'ignore', windowsHide: false });

    windowProc.on('error', (err) => {
      log('[X] 启动视窗失败：' + err.message);
      if (IS_SEA) showFatalDialog('启动器视窗开启失败：' + err.message);
      shutdown();
    });
    windowProc.on('exit', () => {
      log('[i] 视窗已关闭，停止启动器');
      windowProc = null;
      shutdown();
    });
  };

  let fallbackTried = false;
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE' && !explicitPort && !fallbackTried) {
      fallbackTried = true;
      log('[!] 端口 8765 已被占用，改用随机空闲端口');
      server.listen(0, '127.0.0.1', onListening);
      return;
    }
    const msg = `启动器无法监听本地端口：${err.message}`;
    log('[X] ' + msg);
    if (IS_SEA && wantWindow) showFatalDialog(msg);
    process.exit(1);
  });

  server.listen(explicitPort || 8765, '127.0.0.1', onListening);
}

if (require.main === module) main();

module.exports = {
  main,
  detectPaths, findCurrentSave, probeServer, sanitizeProfile, LAUNCHER_VERSION,
  // 伺服器搜尋／啟動流程（launcher/test/launcher-test.js 直接打這些）
  DEFAULT_PORT, parseAddress, safeListName, safeListValue, sanitizeServerEntry,
  buildInfoReq, parseInfoRes, broadcastTargets, resolveServersFile, readIniKeys,
  parsePluginServerList, writePluginServerList, collectKnownServers, probePool, scanLan, groupRoutes,
  // 本機商店與啟動前檢查。注意：DATA_DIR 在模組載入時就決定，
  // 測這些之前先把 LOCALAPPDATA 指到暫存目錄，就會碰不到使用者的真資料。
  assertLaunchable, upsertServer, loadBook, saveBook, loadSelection, setSelected,
  writePluginConfig,
  get DATA_DIR() { return DATA_DIR; },
};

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

const LAUNCHER_VERSION = '0.1.0';
const PROTOCOL_VERSION = 2;

/* ------------------------------------------------------------------ 路徑 */

function findLarpRoot() {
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
    out.problems.push('找不到 LARP 安裝（需要含 bin\\larp.exe 的資料夾）');
    return out;
  }
  out.mods = path.join(larp, 'mods');
  out.launchScript = path.join(larp, 'bin', 'launch.ps1');
  out.gameDirFile = path.join(larp, 'game-dir.txt');

  const gameDir = (readText(out.gameDirFile) || '').split(/\r?\n/)[0].trim();
  if (gameDir && fs.existsSync(path.join(gameDir, 'game_scarlett_master.exe'))) {
    out.game = gameDir;
  } else {
    out.problems.push('LARP 的 game-dir.txt 沒有指向有效的遊戲資料夾（先跑一次「設置遊戲目錄」）');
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
    else out.problems.push('這個 LARP 目錄還沒有存檔（進遊戲存一次檔就會出現）');
  } else {
    out.problems.push('找不到 LARP 的 data 目錄');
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
  p.server = {
    host: str(srv.host, (p.server && p.server.host) || '127.0.0.1', 64).trim(),
    port: Number.isInteger(srv.port) && srv.port > 0 && srv.port < 65536 ? srv.port : ((p.server && p.server.port) || 24888),
    password: str(srv.password, (p.server && p.server.password) || '', 64),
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

function probeServer(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const nonce = (Math.random() * 0xffffffff) >>> 0;
    const started = Date.now();
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      try { sock.close(); } catch { /* ignore */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ reachable: false, error: '沒有回應' }), timeoutMs);
    timer.unref?.();

    sock.on('error', () => { clearTimeout(timer); finish({ reachable: false, error: 'socket 錯誤' }); });
    sock.on('message', (buf) => {
      if (buf.length < 8 || buf.readUInt32LE(0) !== 0x50433647) return;
      if (buf[5] !== 0x0b || buf.length < 26) return;
      const nameLen = buf[21];
      if (22 + nameLen + 4 > buf.length) return;
      clearTimeout(timer);
      finish({
        reachable: true,
        pingMs: Date.now() - started,
        players: buf[16],
        maxPlayers: buf[17],
        hz: buf.readUInt16LE(18),
        passwordRequired: buf[20] !== 0,
        serverName: buf.toString('utf8', 22, 22 + nameLen),
        uptimeSec: buf.readUInt32LE(22 + nameLen),
      });
    });

    try {
      const packet = Buffer.alloc(12);
      packet.writeUInt32LE(0x50433647, 0);
      packet[4] = PROTOCOL_VERSION;
      packet[5] = 0x0a;
      packet.writeUInt32LE(nonce, 8);
      sock.send(packet, port, host);
    } catch (err) {
      clearTimeout(timer);
      finish({ reachable: false, error: err.message });
    }
  });
}

/* ------------------------------------------------------- 寫入插件設定 */

function writePluginConfig(paths, profile) {
  const mods = paths.mods;
  fs.mkdirSync(mods, { recursive: true });

  const iniPath = path.join(mods, 'GTA6Coop.ini');
  let ini = readText(iniPath);
  if (!ini) ini = readText(path.join(__dirname, '..', 'plugin', 'GTA6Coop.ini.example')) || '';

  const setKey = (text, key, value) => {
    const re = new RegExp('^(\\s*' + key + '\\s*=).*$', 'm');
    if (re.test(text)) return text.replace(re, (m, prefix) => `${prefix}${value}`);
    return text.replace(/\s*$/, '') + `\n${key} = ${value}\n`;
  };
  ini = setKey(ini, 'host', profile.server.host);
  ini = setKey(ini, 'port', profile.server.port);
  ini = setKey(ini, 'password', profile.server.password);
  ini = setKey(ini, 'name', profile.nickname);
  ini = setKey(ini, 'hz', profile.hz);
  ini = setKey(ini, 'sync_anim', profile.sync.anim ? 1 : 0);
  ini = setKey(ini, 'sync_vehicle', profile.sync.vehicle ? 1 : 0);
  ini = setKey(ini, 'sync_weapon', profile.sync.weapon ? 1 : 0);
  fs.writeFileSync(iniPath, ini, 'utf8');

  // 伺服器清單：把這個 profile 的伺服器放第一行（其餘保留）
  const serversPath = path.join(mods, 'GTA6Coop.servers');
  const firstLine = `${profile.name} | ${profile.server.host}:${profile.server.port} | ${profile.server.password}`;
  let rest = '';
  const existing = readText(serversPath);
  if (existing) {
    rest = existing
      .split(/\r?\n/)
      .filter((l) => l.trim() && !l.trim().startsWith('#') && !l.includes(`${profile.server.host}:${profile.server.port}`))
      .join('\n');
  }
  fs.writeFileSync(serversPath, firstLine + '\n' + (rest ? rest + '\n' : ''), 'utf8');
  return { iniPath, serversPath };
}

/* ------------------------------------------------------------ 遊戲啟動 */

let running = { game: false, pid: null, startedAt: null, mode: null };

function isGameRunning() {
  if (!running.pid) return false;
  try {
    process.kill(running.pid, 0);
    return true;
  } catch {
    running = { game: false, pid: null, startedAt: null, mode: null };
    return false;
  }
}

function launchGame(paths, profile, mode) {
  if (isGameRunning()) throw new Error('遊戲已經在執行中');
  if (!fs.existsSync(paths.launchScript)) throw new Error('找不到 LARP 啟動腳本：' + paths.launchScript);

  writePluginConfig(paths, profile);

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
  running = { game: true, pid: child.pid, startedAt: new Date().toISOString(), mode: mode || 'X' };
  return running;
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
  return {
    launcherVersion: LAUNCHER_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    paths: {
      larp: paths.larp,
      game: paths.game,
      saves: paths.saves,
      mods: paths.mods,
      launchScript: paths.launchScript,
      ok: paths.ok,
      problems: paths.problems,
    },
    running: { ...running, game: isGameRunning() },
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

  if (method === 'GET' && p === '/api/servers') {
    const larp = findLarpRoot();
    const serversPath = larp ? path.join(larp, 'mods', 'GTA6Coop.servers') : '';
    const raw = serversPath ? readText(serversPath) : '';
    const entries = [];
    if (raw) {
      for (const line of raw.split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#') || t.startsWith(';')) continue;
        const parts = t.split('|').map((x) => x.trim());
        const addr = parts.length >= 2 ? parts[1] : parts[0];
        const m = addr.match(/^(.+):(\d+)$/);
        if (!m) continue;
        entries.push({ name: (parts[0] || addr), host: m[1], port: parseInt(m[2], 10) });
        if (entries.length >= 32) break;
      }
    }
    const results = await Promise.all(entries.map(async (e) => ({ ...e, ...(await probeServer(e.host, e.port)) })));
    json(res, 200, { servers: results });
    return;
  }

  if (method === 'POST' && p === '/api/profiles') {
    const body = await readJson(req);
    const data = loadProfiles();
    if (body.id) {
      const idx = data.profiles.findIndex((x) => x.id === body.id);
      if (idx < 0) { json(res, 404, { error: '找不到這個角色' }); return; }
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
    if (idx < 0) { json(res, 404, { error: '找不到這個角色' }); return; }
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
        if (!paths.saves) throw new Error('找不到目前存檔');
        if (isGameRunning()) throw new Error('請先完全退出遊戲再備份');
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
        if (!paths.saves) throw new Error('找不到目前存檔');
        if (isGameRunning()) throw new Error('請先完全退出遊戲再還原');
        const src = path.join(backupDir, 'save');
        if (!fs.existsSync(src)) throw new Error('這個角色還沒有備份');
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
    if (!profile) { json(res, 404, { error: '找不到這個角色' }); return; }
    const paths = detectPaths();
    try {
      const info = launchGame(paths, profile, body.mode === 'S' ? 'S' : 'X');
      json(res, 200, { ok: true, running: info });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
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

function main() {
  const args = process.argv.slice(2);
  let port = 8765;
  const portIdx = args.indexOf('--port');
  if (portIdx >= 0 && args[portIdx + 1]) port = parseInt(args[portIdx + 1], 10) || 8765;

  ensureDirs();
  const paths = detectPaths();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      try { json(res, 500, { error: err.message }); } catch { /* ignore */ }
    });
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`[i] GTA6Coop Launcher ${LAUNCHER_VERSION} → http://127.0.0.1:${port}/`);
    console.log(`[i] 資料目錄：${DATA_DIR}`);
    if (paths.larp) console.log(`[i] LARP：${paths.larp}`);
    if (paths.game) console.log(`[i] 遊戲：${paths.game}`);
    if (paths.saves) console.log(`[i] 存檔：${paths.saves}`);
    for (const problem of paths.problems) console.log(`[!] ${problem}`);
    console.log('[i] 按 Ctrl+C 結束');
  });

  const shutdown = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) main();

module.exports = { detectPaths, findCurrentSave, probeServer, sanitizeProfile, LAUNCHER_VERSION };

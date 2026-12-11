'use strict';

/**
 * GTA6Coop 啟動器 — 自測（不啟動遊戲、不用 npm 相依）
 *
 * 用法（在 GTA6Coop 目錄下）：
 *   node launcher/test/launcher-test.js
 *
 * 1. 位址解析與注入防護（名稱來自網路 UDP 回應，是不可信輸入）
 * 2. 協定對齊：手寫 INFO_REQ/INFO_RES 必須與 server/lib/protocol.js 逐 bytes 一致
 * 3. 本機檔案：servers_file、清單往還、64 台上限、收藏商店、選中狀態
 * 4. 實戰：起真的中繼伺服器，probeServer / scanLan 掃得到；啟動前檢查擋得對
 *
 * 全程只綁 127.0.0.1 的臨時埠。
 */

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

// 在被測模組載入之前把商店指向暫存目錄：launcher/server.js 載入時就算好 DATA_DIR
// （讀 process.env.LOCALAPPDATA）。不改的話，upsertServer / setSelected 會寫到
// 使用者真正的 %LOCALAPPDATA%\GTA6Coop\launcher —— 那裡有他的角色與存檔備份。
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'g6coop-launchertest-'));
process.env.LOCALAPPDATA = SANDBOX;

const L = require('../server.js');
const P = require('../../server/lib/protocol.js');
const { createRelayServer } = require('../../server/index.js');

assert.ok(L.DATA_DIR.startsWith(SANDBOX), '測試商店必須在暫存目錄：' + L.DATA_DIR);

const HOST = '127.0.0.1';
const tests = [];
const failures = [];
let passed = 0;
let failed = 0;

function test(name, fn) { tests.push({ name, fn }); }

const activeServers = [];
async function startServer(overrides = {}) {
  const server = createRelayServer({ bind: HOST, port: 0, quiet: true, ...overrides });
  const addr = await server.start();
  activeServers.push(server);
  return { server, addr };
}
async function cleanup() {
  for (const s of activeServers.splice(0)) { try { await s.stop(); } catch { /* ignore */ } }
}

/* ============ 1. 位址解析與注入防護 ============ */

test('parseAddress：接受 host:port、只有 host、udp:// 前綴、尾部路徑、IPv6 括號', () => {
  assert.deepEqual(L.parseAddress('192.168.1.20:24888'), { host: '192.168.1.20', port: 24888 });
  assert.deepEqual(L.parseAddress('play.example.com:25000'), { host: 'play.example.com', port: 25000 });
  assert.deepEqual(L.parseAddress('127.0.0.1', 24888), { host: '127.0.0.1', port: 24888 });
  assert.deepEqual(L.parseAddress('udp://10.0.0.5:1234'), { host: '10.0.0.5', port: 1234 });
  assert.deepEqual(L.parseAddress('10.0.0.5:1234/extra'), { host: '10.0.0.5', port: 1234 });
  assert.deepEqual(L.parseAddress('  10.0.0.7 : 9999  '), { host: '10.0.0.7', port: 9999 });
  assert.deepEqual(L.parseAddress('[fe80::1]:24888'), { host: 'fe80::1', port: 24888 });
});

test('parseAddress：拒絕埠出界、空位址、非數字埠、超長主機名', () => {
  for (const bad of ['1.2.3.4:0', '1.2.3.4:65536', '1.2.3.4:99999', '', ':24888', '1.2.3.4:abc', 'a'.repeat(70) + ':24888']) {
    assert.equal(L.parseAddress(bad), null, '應該拒絕：' + JSON.stringify(bad));
  }
  assert.equal(L.parseAddress(null), null);
  assert.equal(L.parseAddress(undefined), null);
});

test('parseAddress：拒絕清單檔分隔符與換行注入', () => {
  for (const bad of ['1.2.3.4:24888 | evil:1', '1.2.3.4:24888\r\nEvil | 1.1.1.1:2 | pw',
    'host name:24888', '1.2.3.4:24888#c', '1.2.3.4:24888;c', '../../x:24888', 'a\tb:24888']) {
    assert.equal(L.parseAddress(bad), null, '應該拒絕：' + JSON.stringify(bad));
  }
});

test('safeListName：| 與換行被換成空格，控制字元消失', () => {
  assert.equal(L.safeListName('阿明的伺服器', 'fb'), '阿明的伺服器');
  assert.equal(L.safeListName('a | Evil | 5.6.7.8:1 | pw', 'fb'), 'a   Evil   5.6.7.8:1   pw');
  assert.equal(L.safeListName('one\r\ntwo | three', 'fb'), 'one two   three');
  const bell = String.fromCharCode(7);
  const esc = String.fromCharCode(27);
  assert.equal(L.safeListName('clean' + bell + esc + 'tail', 'fb'), 'cleantail');
  assert.equal(L.safeListName('   ', 'fb'), 'fb');
  assert.equal(L.safeListName(null, 'fallback'), 'fallback');
  assert.equal(L.safeListName('', ''), '未命名伺服器');
});

test('safeListName：32 bytes 上限，且不切斷多位元組字元', () => {
  const long = '伺服器名稱很長測試伺服器名稱很長測試伺服器名稱很長測試';
  const out = L.safeListName(long, 'fb');
  assert.ok(Buffer.byteLength(out, 'utf8') <= 32, 'bytes=' + Buffer.byteLength(out, 'utf8'));
  // 不切斷 UTF-8：能還原成合法字串（無取代字符）
  assert.ok(!out.includes(String.fromCharCode(0xfffd)), '不該出现半个字元');
  for (const ch of out) assert.ok(Buffer.byteLength(ch, 'utf8') > 0);
  const ascii = 'A'.repeat(80);
  assert.equal(L.safeListName(ascii, 'fb').length, 32);
});

test('safeListValue：密碼裡的 | 被擋，但空白保留', () => {
  assert.equal(L.safeListValue('hunter2'), 'hunter2');
  assert.equal(L.safeListValue('a | b'), 'a  b');
  assert.equal(L.safeListValue('my pass word'), 'my pass word');
  assert.equal(L.safeListValue('x' + String.fromCharCode(0) + 'y'), 'xy');
  assert.equal(L.safeListValue(null), '');
  assert.equal(L.safeListValue('A'.repeat(200)).length, 64);
});

/* ============ 2. 協定對齊（手寫 parser vs 伺服器編碼器） ============ */

test('INFO_REQ：與 protocol.js 編碼結果逐 bytes 相同', () => {
  const mine = L.buildInfoReq();
  assert.equal(mine.length, 12);
  const nonce = mine.readUInt32LE(8);
  const theirs = P.encodeInfoReq({ nonce });
  assert.equal(theirs.length, 12);
  assert.deepEqual([...mine], [...theirs], '啟動器送的包伺服器必須認得');
  // 伺服端的解碼器要能讀我們造的包
  assert.deepEqual(P.decodeInfoReq(mine), { nonce });
});

test('INFO_RES：protocol.js 編碼 → 啟動器解析，欄位逐一還原', () => {
  const buf = P.encodeInfoRes({
    nonce: 0x12345678, serverTimeMs: 98765, players: 4, maxPlayers: 8,
    hz: 20, passwordRequired: true, name: '阿明的伺服器', uptimeSec: 3600,
  });
  const got = L.parseInfoRes(buf);
  assert.ok(got, '應該解析成功');
  assert.deepEqual(got, {
    players: 4, maxPlayers: 8, hz: 20, passwordRequired: true,
    serverName: '阿明的伺服器', uptimeSec: 3600,
  });
});

test('INFO_RES：空名稱、名字頂到 32 bytes 上限都解析得了', () => {
  const empty = P.encodeInfoRes({ nonce: 1, players: 0, maxPlayers: 17, hz: 20, passwordRequired: false, name: '', uptimeSec: 0 });
  assert.equal(L.parseInfoRes(empty).serverName, '');
  const full = P.encodeInfoRes({ nonce: 2, players: 17, maxPlayers: 17, hz: 30, passwordRequired: false, name: 'B'.repeat(80), uptimeSec: 4294967295 });
  const got = L.parseInfoRes(full);
  assert.equal(got.serverName.length, 32);
  assert.equal(got.uptimeSec, 4294967295);
  assert.equal(got.passwordRequired, false);
});

test('INFO_RES：壞包一律回 null —— 寧可顯示「未探測」也不能誤報有人在線', () => {
  const good = P.encodeInfoRes({ nonce: 3, players: 2, maxPlayers: 5, hz: 20, name: 'ok', uptimeSec: 1 });
  assert.equal(L.parseInfoRes(null), null);
  assert.equal(L.parseInfoRes(undefined), null);
  assert.equal(L.parseInfoRes(Buffer.alloc(0)), null);
  assert.equal(L.parseInfoRes(good.subarray(0, 25)), null);        // 太短
  const badMagic = Buffer.from(good); badMagic.writeUInt32LE(0xdeadbeef, 0);
  assert.equal(L.parseInfoRes(badMagic), null);
  const badType = Buffer.from(good); badType.writeUInt8(0x01, 5);   // HELLO
  assert.equal(L.parseInfoRes(badType), null);
  const badNameLen = Buffer.from(good); badNameLen.writeUInt8(200, 21);
  assert.equal(L.parseInfoRes(badNameLen), null);                   // 名稱宣告超出封包
  // 協定 v1（舊伺服器）：不認，讓 UI 顯示未探測而不是把雜訊當成人數
  const v1 = Buffer.from(good); v1.writeUInt8(1, 4);
  assert.equal(L.parseInfoRes(v1), null);
});

/* ============ 3. 本機檔案：ini、清單、商店、選中 ============ */

function tmpMods() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'g6coop-mods-'));
}

test('readIniKeys / resolveServersFile：尊重 ini 的 servers_file（外掛讀的就是那個）', () => {
  const mods = tmpMods();
  assert.equal(L.resolveServersFile(mods), path.join(mods, 'GTA6Coop.servers'), '沒有 ini → 預設檔名');
  fs.writeFileSync(path.join(mods, 'GTA6Coop.ini'), [
    '[server]',
    'host = 127.0.0.1',
    '; 註解行',
    '# 也是註解',
    '[servers]',
    'servers_file = my_servers.txt   ; 行內註解要剪掉',
    '',
  ].join('\r\n'), 'utf8');
  assert.equal(L.resolveServersFile(mods), path.join(mods, 'my_servers.txt'));
  assert.deepEqual(L.readIniKeys(mods, ['host', 'servers_file']), { host: '127.0.0.1', servers_file: 'my_servers.txt' });
  // 絕對路徑就照原樣用
  const abs = path.join(os.tmpdir(), 'g6-abs-list.txt');
  fs.writeFileSync(path.join(mods, 'GTA6Coop.ini'), 'servers_file = ' + abs + '\r\n', 'utf8');
  assert.equal(L.resolveServersFile(mods), abs);
});

test('清單往還：寫進去再讀回來一樣，正在玩的排第一', () => {
  const file = path.join(tmpMods(), 'GTA6Coop.servers');
  const entries = [
    { name: '甲', host: '10.0.0.1', port: 24888, password: 'pa' },
    { name: '乙', host: '10.0.0.2', port: 24889, password: '' },
    { name: '丙', host: 'example.com', port: 25000, password: 'p w' },
  ];
  const r = L.writePluginServerList(file, entries, '10.0.0.2:24889');
  assert.equal(r.written, 3);
  const back = L.parsePluginServerList(file);
  assert.equal(back[0].host, '10.0.0.2', '首選必須在第一行');
  assert.deepEqual(back.map((x) => `${x.host}:${x.port}`), ['10.0.0.2:24889', '10.0.0.1:24888', 'example.com:25000']);
  assert.equal(back[0].password, '');
  assert.equal(back.find((x) => x.host === 'example.com').password, 'p w', '密碼裡的空白要留著');
});

test('清單：重複位址只留一台、名稱注入被洗掉、上限 64', () => {
  const file = path.join(tmpMods(), 'GTA6Coop.servers');
  const dup = [
    { name: 'A', host: '1.1.1.1', port: 1, password: '' },
    { name: 'B', host: '1.1.1.1', port: 1, password: '' },
  ];
  assert.equal(L.writePluginServerList(file, dup, null).written, 1);
  const hostile = [{ name: 'ok | Evil\r\nInj | 9.9.9.9:1 | pw', host: '2.2.2.2', port: 2, password: 'p|w' }];
  L.writePluginServerList(file, hostile, null);
  const text = fs.readFileSync(file, 'utf8');
  const dataLines = text.split(/\r\n/).filter((l) => l.trim() && !l.startsWith('#'));
  assert.equal(dataLines.length, 1, '不可信名稱不能多出整行：' + JSON.stringify(dataLines));
  const parsed = L.parsePluginServerList(file);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].host, '2.2.2.2', '注入的位址不能頂掉真的那台');
  assert.equal(parsed[0].password, 'pw', '密碼欄自己的 | 被洗掉，剩下 pw（不是多出一欄）');
  // 名稱裡剩下的 'Inj 9.9.9.9:1 pw' 是無害文字（分隔符與換行已被洗掉，上面兩項已證明
  // 它多不出行、也改不到 host）；重點是它絕不能再含分隔符或換行。
  assert.ok(!parsed[0].name.includes('|'), '名稱不能帶清單分隔符 |：' + parsed[0].name);
  assert.ok(!/[\r\n\t]/.test(parsed[0].name), '名稱不能帶換行：' + JSON.stringify(parsed[0].name));
  assert.ok(Buffer.byteLength(parsed[0].name, 'utf8') <= 32, '名稱不超過外掛上限：' + parsed[0].name);
  const many = Array.from({ length: 80 }, (_, i) => ({ name: 'S' + i, host: `10.9.${Math.floor(i / 254)}.${i % 254 || 1}`, port: 24888, password: '' }));
  assert.equal(L.writePluginServerList(file, many, null).written, 64, '外掛只讀 64 台');
});

test('收藏商店：以 host:port 為身分去重，更新時保留 id 與 addedAt', () => {
  const book = { servers: [] };
  const a = L.upsertServer({ host: '3.3.3.3', port: 24888, name: '第一版', password: 'p1' }, book);
  assert.ok(a.entry.id, '要有 id');
  assert.equal(a.created, true);
  assert.equal(a.book.servers.length, 1);

  const b = L.upsertServer({ host: '3.3.3.3', port: 24888, name: '改名了' }, a.book);
  assert.equal(b.created, false, '同一位址算是更新，不是新增');
  assert.equal(b.book.servers.length, 1);
  assert.equal(b.entry.id, a.entry.id, 'id 要穩定（UI 靠它選中）');
  assert.equal(b.entry.addedAt, a.entry.addedAt);
  assert.equal(b.entry.name, '改名了');
  assert.equal(b.entry.password, 'p1', '沒傳密碼就沿用旧的');

  const c = L.upsertServer({ host: '3.3.3.3', port: 24889 }, b.book);
  assert.equal(c.book.servers.length, 2, '埠不同就是另一台');

  const bad = L.upsertServer({ host: '3.3.3.3 | x', port: 24888 }, c.book);
  assert.equal(bad.entry, null);
  assert.ok(bad.error, '要給得出錯誤訊息');
  assert.equal(bad.book.servers.length, 2, '壞輸入不能改動商店');

  const noName = L.upsertServer({ host: '4.4.4.4', port: 24888 }, c.book);
  assert.equal(noName.entry.name, '4.4.4.4:24888', '沒名字就用位址當顯示名');
});

test('選中狀態：selected.json 裡不留密碼', () => {
  L.setSelected({ host: '5.5.5.5', port: 24888, name: '選中的', password: 'secret-pw' }, 'p9');
  const sel = L.loadSelection();
  assert.equal(sel.server.host, '5.5.5.5');
  assert.equal(sel.profileId, 'p9');
  const raw = fs.readFileSync(path.join(SANDBOX, 'GTA6Coop', 'launcher', 'selected.json'), 'utf8');
  assert.ok(!raw.includes('secret-pw'), '密碼不能出現在選中檔（只在收藏裡有一份）');
  assert.ok(!raw.includes('password'), '連欄位名都不該有');

  // 前端每次提交手打的地址都會打 /api/select 且不帶 profileId。
  // 那時 'profileId' in patch 為真但值是 undefined，舊寫法會把玩家選的角色抹掉。
  L.setSelected({ host: '6.6.6.6', port: 24888, name: '換一台' }, undefined);
  assert.equal(L.loadSelection().profileId, 'p9', '沒傳 profileId＝保持原樣');
  assert.equal(L.loadSelection().server.host, '6.6.6.6', '伺服器照換');
  L.setSelected({ host: '7.7.7.7', port: 24888, name: '清掉角色' }, null);
  assert.equal(L.loadSelection().profileId, null, '明確 null 才清得掉');
  L.setSelected({ host: '5.5.5.5', port: 24888, name: '選中的' }, 'p9');   // 還原：下一個測試看的是這台
});

test('collectKnownServers：收藏 ∪ 清單檔 ∪ 角色 的聯集，去重、選中的排最前', () => {
  const mods = tmpMods();
  const serversFile = path.join(mods, 'GTA6Coop.servers');
  L.writePluginServerList(serversFile, [
    { name: '檔裡的', host: '6.6.6.6', port: 24888, password: '' },
    { name: '收藏也有', host: '7.7.7.7', port: 24888, password: '' },
  ], null);
  let book = L.loadBook();
  book.servers = [{ id: 's1', name: '收藏的', host: '7.7.7.7', port: 24888, password: 'pw', source: 'manual', addedAt: 'x' }];
  L.saveBook(book);
  const paths = { mods, serversFile };
  const all = L.collectKnownServers(paths);
  const keys = all.map((x) => `${x.host}:${x.port}`);
  assert.equal(keys[0], '5.5.5.5:24888', '選中的那台排第一');
  assert.ok(keys.includes('6.6.6.6:24888'), '清單檔的要併進來');
  assert.ok(keys.includes('7.7.7.7:24888'));
  assert.equal(new Set(keys).size, keys.length, '不能重複');
  const seven = all.find((x) => x.host === '7.7.7.7');
  assert.equal(seven.password, 'pw', '同一台以收藏為準（那裡才有密碼）');
});

test('sanitizeProfile：位址欄位的注入被擋，退回安全值', () => {
  const p = L.sanitizeProfile({ name: '甲', nickname: '乙', server: { host: '1.2.3.4:24888 | evil:1', port: 24888, password: 'a|b' } }, null);
  assert.ok(!p.server.host.includes('|'), 'host 不能帶分隔符：' + p.server.host);
  assert.ok(!p.server.password.includes('|'));
  assert.equal(p.server.port, L.DEFAULT_PORT);
  const ok = L.sanitizeProfile({ name: '甲', nickname: '乙', server: { host: '10.1.2.3', port: 25000, password: 'good' } }, null);
  assert.deepEqual(ok.server, { host: '10.1.2.3', port: 25000, password: 'good' });
});

/* ============ 4. 實戰：真的伺服器 + 啟動前檢查 ============ */

test('probeServer 打真的中繼伺服器：人數/上限/Hz/名稱/是否需要密碼都對', async () => {
  const { addr } = await startServer({ serverName: '測試機 Alpha', password: 'sekret', maxPlayers: 5, hz: 20 });
  const r = await L.probeServer(HOST, addr.port, 1500);
  assert.equal(r.reachable, true, '連不上：' + JSON.stringify(r));
  assert.equal(r.serverName, '測試機 Alpha');
  assert.equal(r.maxPlayers, 5);
  assert.equal(r.players, 0);
  assert.equal(r.hz, 20);
  assert.equal(r.passwordRequired, true);
  assert.ok(typeof r.pingMs === 'number' && r.pingMs >= 0);
  assert.ok(r.uptimeSec >= 0);
});

test('probeServer：沒有伺服器的埠 → reachable false 而且講得出原因', async () => {
  const r = await L.probeServer(HOST, 1, 300);
  assert.equal(r.reachable, false);
  assert.ok(r.error && r.error.length > 0, '要有錯誤訊息給 UI');
});

test('scanLan 掃得到本機真的伺服器（同一條 discovery 路徑）', async () => {
  const { addr } = await startServer({ serverName: 'LAN 掃得到的', maxPlayers: 8, hz: 20 });
  const found = await L.scanLan({ ports: [addr.port], targets: [HOST], timeoutMs: 1500 });
  const hit = found.find((f) => f.port === addr.port);
  assert.ok(hit, '應該掃到：' + JSON.stringify(found.map((f) => f.host + ':' + f.port)));
  assert.equal(hit.host, HOST, 'host 用回應的來源地址，不是廣播地址');
  assert.equal(hit.serverName, 'LAN 掃得到的');
  assert.equal(hit.reachable, true);
  assert.equal(hit.discovered, true);
});

test('scanLan：沒人回就空手回來，不卡住、不丟例外', async () => {
  const found = await L.scanLan({ ports: [1], targets: [HOST], timeoutMs: 400 });
  assert.deepEqual(found, []);
  const targets = L.broadcastTargets();
  assert.ok(targets.includes('255.255.255.255'), '一定要包含全域廣播');
  assert.ok(targets.every((t) => /^[0-9.]+$/.test(t)), '只該有 IPv4：' + JSON.stringify(targets));
});

test('groupRoutes：同一台在每個介面回一次 → 合併成一台，其他位址留成路由', () => {
  const live = (host, ping, up) => ({
    host, port: 24889, reachable: true, pingMs: ping, uptimeSec: up,
    serverName: '阿明的伺服器', maxPlayers: 8, hz: 20, passwordRequired: false,
  });
  const rows = [live('192.168.31.201', 2, 100), live('26.128.144.15', 1, 100), live('127.0.0.1', 3, 101)];
  const out = L.groupRoutes(rows);
  assert.equal(out.length, 1, '三個回應是同一台：' + JSON.stringify(out.map((x) => x.host)));
  // 群組順序 = 輸入順序（選中的排最前不能被排序打散），代表位址是第一個
  assert.equal(out[0].host, '192.168.31.201');
  assert.deepEqual(out[0].alternates.map((a) => a.host), ['26.128.144.15', '127.0.0.1'], '其餘由快到慢');
  assert.deepEqual(out[0].routes, ['26.128.144.15:24889', '127.0.0.1:24889']);

  // 開機時間差太多 = 不同的一次啟動，寧可多列一列
  assert.equal(L.groupRoutes([live('a', 1, 10), live('b', 2, 900)]).length, 2, 'uptime 差 890 秒不能合併');
  // 沒名字的伺服器不能合併（兩個無名伺服器的指紋會撞）
  const anon = (host) => ({ ...live(host, 1, 5), serverName: '' });
  assert.equal(L.groupRoutes([anon('a'), anon('b')]).length, 2, '無名的不合併');
  // 連不上的不合併，也絕不當代表
  const dead = (host) => ({ host, port: 24889, reachable: false, error: '沒有回應' });
  const mixed = L.groupRoutes([dead('a'), live('b', 1, 5), live('c', 2, 5)]);
  assert.equal(mixed.length, 2);
  assert.equal(mixed[0].host, 'a');
  assert.deepEqual(mixed[1].alternates.map((x) => x.host), ['c']);
  assert.equal(L.groupRoutes(null).length, 0, '空清單要回空阵列');
});

test('收藏：路由存得下來，改名字不會把路由抹掉', () => {
  const r1 = L.upsertServer({
    host: '192.168.31.201', port: 24889, name: '阿明的伺服器',
    routes: ['26.128.144.15:24889', '127.0.0.1:24889', 'bad host:1', '192.168.31.201:24889'],
    source: 'lan',
  }, null);
  assert.deepEqual(r1.entry.routes, [{ host: '26.128.144.15', port: 24889 }, { host: '127.0.0.1', port: 24889 }],
    '壞的與自己那條要濾掉：' + JSON.stringify(r1.entry.routes));
  // 只改名字（沒傳 routes）→ 沿用旧路由
  const r2 = L.upsertServer({ host: '192.168.31.201', port: 24889, name: '改名' }, r1.book);
  assert.equal(r2.entry.name, '改名');
  assert.equal(r2.entry.routes.length, 2, '改名字不能把救急路由抹掉：' + JSON.stringify(r2.entry.routes));
  // 明確傳空陣列 = 清掉
  const r3 = L.upsertServer({ host: '192.168.31.201', port: 24889, routes: [] }, r2.book);
  assert.equal(r3.entry.routes, undefined);
  // 上限 4 條
  const many = L.upsertServer({
    host: '10.5.5.5', port: 24889,
    routes: ['1.1.1.1:1', '2.2.2.2:2', '3.3.3.3:3', '4.4.4.4:4', '5.5.5.5:5'],
  }, r3.book);
  assert.equal(many.entry.routes.length, 4, '路由最多留 4 條');
});

test('detectPaths：GTA6COOP_LARP 指定了就照指定的，無效也不退回候選清單', () => {
  const root = path.join(SANDBOX, 'fakelarp');
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'bin', 'larp.exe'), 'MZ stub', 'utf8');
  const before = process.env.GTA6COOP_LARP;
  try {
    process.env.GTA6COOP_LARP = root;
    assert.equal(L.detectPaths().larp, root, '要用的是指定的這套');
    process.env.GTA6COOP_LARP = path.join(SANDBOX, 'definitely-not-here');
    const p = L.detectPaths();
    // 這一項是防自己：指定錯了就老實說找不到，絕不能退回使用者桌面上的真安裝
    assert.equal(p.larp, '', '無效的指定不能退回候選清單');
    assert.ok(p.problems.some((x) => x.includes('LARP')), '要講得出原因：' + JSON.stringify(p.problems));
  } finally {
    if (before === undefined) delete process.env.GTA6COOP_LARP;
    else process.env.GTA6COOP_LARP = before;
  }
});

test('啟動前檢查：缺 LARP / 缺腳本 / 缺外掛 / 缺 ViceHook 各有獨立原因碼', () => {
  const cases = [
    [{ larp: '', mods: '', launchScript: '', serversFile: '' }, 'NO_LARP'],
    [{ larp: 'C:\\larp', mods: '', launchScript: '', serversFile: '' }, 'NO_MODS'],
    [{ larp: 'C:\\larp', mods: tmpMods(), launchScript: 'C:\\larp\\bin\\nope.ps1', serversFile: '' }, 'NO_SCRIPT'],
  ];
  for (const [paths, code] of cases) {
    let got = null;
    try { L.assertLaunchable(paths, {}); } catch (e) { got = e.code; }
    assert.equal(got, code, JSON.stringify(paths) + ' 應該是 ' + code);
  }
  const mods = tmpMods();
  const script = path.join(mods, 'launch.ps1');
  fs.writeFileSync(script, '# stub\r\n', 'utf8');
  const base = { larp: mods, mods, launchScript: script, serversFile: path.join(mods, 'GTA6Coop.servers') };
  let e1 = null;
  try { L.assertLaunchable(base, {}); } catch (e) { e1 = e; }
  assert.equal(e1 && e1.code, 'NO_PLUGIN');
  assert.ok(e1.message.includes(mods), '錯誤訊息要講把外掛放哪：' + e1.message);
  fs.writeFileSync(path.join(mods, 'GTA6Coop.asi'), 'MZ stub', 'utf8');
  let e2 = null;
  try { L.assertLaunchable(base, {}); } catch (e) { e2 = e; }
  assert.equal(e2 && e2.code, 'NO_HOOK');
  fs.writeFileSync(path.join(mods, 'ViceHook.dll'), 'MZ stub', 'utf8');
  L.assertLaunchable(base, {});                       // 兩個都有了 → 不丟例外

  // force 只跳過「外掛 / ViceHook」，跳過 LARP 或腳本等於啟動一個必敗的程序
  let e3 = null;
  try { L.assertLaunchable({ larp: '', mods: '', launchScript: '', serversFile: '' }, { force: true }); } catch (e) { e3 = e; }
  assert.equal(e3 && e3.code, 'NO_LARP', 'force 不能把「找不到 LARP」也吞掉');
  const bare = tmpMods();
  const bareScript = path.join(bare, 'launch.ps1');
  fs.writeFileSync(bareScript, '# stub\r\n', 'utf8');
  L.assertLaunchable({ larp: bare, mods: bare, launchScript: bareScript, serversFile: '' }, { force: true });
});

test('writePluginConfig：ini 與清單都寫對，選中的伺服器在清單第一行', () => {
  const mods = tmpMods();
  const paths = { larp: mods, mods, launchScript: '', serversFile: path.join(mods, 'GTA6Coop.servers') };
  const profile = L.sanitizeProfile({ name: '主線角色', nickname: '阿華', hz: 25, sync: { anim: true, vehicle: false, weapon: true } }, null);
  const written = L.writePluginConfig(paths, profile, { host: '8.8.8.8', port: 24999, password: 'pw8', name: '玩的這台' });
  const ini = fs.readFileSync(written.iniPath, 'utf8');
  const pick = (k) => (ini.match(new RegExp('^\\s*' + k + '\\s*=\\s*(.*)$', 'm')) || [])[1];
  assert.equal(pick('host').trim(), '8.8.8.8');
  // 寫回去要維持 `key = value` 的空格：寫成 'host =8.8.8.8' 外掛讀得到，但看起來像檔被弄壞了
  assert.match(ini, /^host = 8\.8\.8\.8$/m, 'ini 的空格要留成 key = value：' + JSON.stringify((ini.match(/^host.*$/m) || [])[0]));
  assert.match(ini, /^port = 24999$/m);
  assert.equal(pick('port').trim(), '24999');
  assert.equal(pick('password').trim(), 'pw8');
  assert.equal(pick('name').trim(), '阿華');
  assert.equal(pick('hz').trim(), '25');
  assert.equal(pick('sync_anim').trim(), '1');
  assert.equal(pick('sync_vehicle').trim(), '0');
  assert.equal(pick('sync_weapon').trim(), '1');
  const list = L.parsePluginServerList(written.serversPath);
  assert.equal(list[0].host, '8.8.8.8', '正在玩的要在第一行（遊戲內 F7 打開就選中它）');
  assert.equal(list[0].password, 'pw8');
  assert.ok(written.listed >= 1);
  // 第二次用不同伺服器啟動：兩台都要在清單裡，最新的在前
  L.writePluginConfig(paths, profile, { host: '9.9.9.9', port: 24888, password: '', name: '另一台' });
  const again = L.parsePluginServerList(written.serversPath);
  assert.equal(again[0].host, '9.9.9.9');
  assert.ok(again.some((x) => x.host === '8.8.8.8'), '玩過的不能被抹掉');
});

/* ========================= 跑 ========================= */

(async () => {
  const startedAt = Date.now();
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed += 1;
      console.log('  ok   ' + name);
    } catch (err) {
      failed += 1;
      failures.push({ name, err });
      console.log('  FAIL ' + name);
      console.log('       ' + String(err && err.message).split('\n').join('\n       '));
    }
  }
  await cleanup();
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch { /* ignore */ }

  console.log('\n' + '─'.repeat(78));
  if (failed === 0) {
    console.log(`全部通過：${passed}/${tests.length} 項，耗時 ${Date.now() - startedAt} ms。`);
  } else {
    console.log(`失敗：${failed} 項，通過 ${passed} 項，耗時 ${Date.now() - startedAt} ms。`);
    console.log('\n失敗詳情：');
    for (const f of failures) {
      const stack = f.err && f.err.stack ? f.err.stack : String(f.err);
      console.log('\n- ' + f.name);
      console.log(stack.split('\n').map((l) => '    ' + l).join('\n'));
    }
  }
  process.exitCode = failed === 0 ? 0 : 1;
})();
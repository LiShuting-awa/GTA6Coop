'use strict';

/**
 * GTA6Coop UDP 中繼伺服器 — 自測（不依賴遊戲、只用 Node 內建模組）
 *
 * 用法（在 GTA6Coop 目錄下）：
 *   node server/test/selftest.js
 *
 * 內容：
 *   1. 協定層：PROTOCOL.md §6 測試向量（fnv1a32 / HELLO 29 bytes / STATE 46 bytes）、
 *      各封包編解碼往返、長度安全檢查、暱稱/聊天清洗與 UTF-8 截斷、SNAPSHOT 上限。
 *   2. 伺服器層：在 Node 內啟動真正的 UDP 伺服器 + 多個模擬客戶端，
 *      驗證握手、狀態轉發、不含自己、離線超時、密碼/版本/滿線拒絕、聊天廣播、
 *      壞包容錯、限流、日誌、CLI 參數與 --help。
 *   3. CLI 層：spawn `node server/index.js --help` 確認可印用法且不綁埠。
 *
 * 全程只綁 127.0.0.1 的臨時埠（port 0），結束後關閉所有 socket 與伺服器。
 */

const dgram = require('node:dgram');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const P = require('../lib/protocol.js');
const { createRelayServer, parseArgs, DEFAULTS } = require('../index.js');

const HOST = '127.0.0.1';

/* ========================= 測試框架 ========================= */

const tests = [];
const failures = [];
let passed = 0;
let failed = 0;

function test(name, fn) {
  tests.push({ name, fn });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, { timeout = 2000, interval = 20, label = '條件' } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let value;
    try {
      value = fn();
    } catch {
      value = undefined;
    }
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`等待「${label}」逾時（${timeout}ms）`);
    await wait(interval);
  }
}

function hex(buf) {
  return buf.toString('hex').toUpperCase();
}

function hexBytes(buf) {
  return hex(buf).match(/../g).join(' ');
}

/* ========================= 伺服器 / 客戶端 輔助 ========================= */

const activeServers = [];
const activeClients = [];

async function startServer(overrides = {}) {
  const server = createRelayServer({ bind: HOST, port: 0, quiet: true, ...overrides });
  const addr = await server.start();
  activeServers.push(server);
  return { server, addr };
}

async function newClient(serverAddr, name) {
  const client = new TestClient(serverAddr.port, name);
  await client.bind();
  activeClients.push(client);
  return client;
}

async function cleanupTest() {
  for (const client of activeClients.splice(0)) client.close();
  for (const server of activeServers.splice(0)) {
    await server.stop();
  }
}

/** 簡易 UDP 模擬客戶端：收包、解碼、等待指定封包。 */
class TestClient {
  constructor(serverPort, name) {
    this.serverPort = serverPort;
    this.name = name || '';
    this.port = 0;
    this.packets = [];
    this.consumed = new Set();
    this.waiters = new Set();
    this.closed = false;
    this.socket = dgram.createSocket('udp4');
    this.socket.on('message', (msg) => this._push(Buffer.from(msg)));
    this.socket.on('error', () => {
      /* 測試客戶端忽略網路錯誤 */
    });
  }

  bind() {
    return new Promise((resolve, reject) => {
      const onBindError = (err) => reject(err);
      this.socket.once('error', onBindError);
      this.socket.bind(0, HOST, () => {
        this.socket.removeListener('error', onBindError);
        this.port = this.socket.address().port;
        resolve();
      });
    });
  }

  _push(buf) {
    this.packets.push({ buf, header: P.decodeHeader(buf), receivedAt: Date.now() });
    for (const wake of [...this.waiters]) wake();
  }

  mark() {
    return this.packets.length;
  }

  send(buf) {
    if (this.closed) return;
    try {
      this.socket.send(buf, 0, buf.length, this.serverPort, HOST);
    } catch {
      /* 忽略本地傳送錯誤（測試仍會由等待逾時暴露） */
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const wake of [...this.waiters]) wake();
    try {
      this.socket.close();
    } catch {
      /* 已關閉 */
    }
  }

  async waitFor(predicate, { timeout = 2000, label = '封包', from = 0 } = {}) {
    const deadline = Date.now() + timeout;
    for (;;) {
      for (let i = from; i < this.packets.length; i += 1) {
        if (this.consumed.has(i)) continue;
        const packet = this.packets[i];
        let matched = false;
        try {
          matched = predicate(packet);
        } catch {
          matched = false;
        }
        if (matched) {
          this.consumed.add(i);
          return packet;
        }
      }
      if (this.closed) throw new Error(`客戶端已關閉，等待「${label}」失敗`);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`等待「${label}」逾時（${timeout}ms，已收 ${this.packets.length} 包）`);
      }
      await new Promise((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          this.waiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, remaining);
        this.waiters.add(wake);
      });
    }
  }

  async waitWelcome(options = {}) {
    const packet = await this.waitFor((pk) => pk.header && pk.header.type === P.TYPE.WELCOME, {
      label: 'WELCOME',
      ...options,
    });
    const welcome = P.decodeWelcome(packet.buf);
    if (!welcome) throw new Error('WELCOME 解碼失敗');
    return welcome;
  }

  async waitReject(options = {}) {
    const packet = await this.waitFor((pk) => pk.header && pk.header.type === P.TYPE.REJECT, {
      label: 'REJECT',
      ...options,
    });
    const reject = P.decodeReject(packet.buf);
    if (!reject) throw new Error('REJECT 解碼失敗');
    return reject;
  }

  async waitPong(options = {}) {
    const packet = await this.waitFor((pk) => pk.header && pk.header.type === P.TYPE.PONG, {
      label: 'PONG',
      ...options,
    });
    const pong = P.decodePong(packet.buf);
    if (!pong) throw new Error('PONG 解碼失敗');
    return pong;
  }

  async waitSnapshot(predicate, options = {}) {
    const packet = await this.waitFor(
      (pk) => {
        if (!pk.header || pk.header.type !== P.TYPE.SNAPSHOT) return false;
        const snapshot = P.decodeSnapshot(pk.buf);
        if (!snapshot) return false;
        if (!predicate || predicate(snapshot)) {
          pk.snapshot = snapshot;
          return true;
        }
        return false;
      },
      { label: 'SNAPSHOT', ...options }
    );
    return packet.snapshot;
  }

  hello(overrides = {}) {
    this.send(
      P.encodeHello({
        nonce: crypto.randomBytes(4).readUInt32LE(0),
        passwordHash: 0,
        name: this.name,
        modelKey: 0n,
        wantSync: 1,
        ...overrides,
      })
    );
  }

  async join(overrides = {}) {
    const mark = this.mark();
    this.hello(overrides);
    return this.waitWelcome({ from: mark });
  }

  state(seq, overrides = {}) {
    this.send(
      P.encodeState({ seq, x: 0, y: 0, z: 0, heading: 0, speed: 0, flags: 0, health: 100, ...overrides })
    );
  }

  ping(token = 1, clientTimeMs = BigInt(Date.now())) {
    this.send(P.encodePing({ token, clientTimeMs }));
  }

  chat(text) {
    this.send(P.encodeChatC2S({ msg: text }));
  }

  bye() {
    this.send(P.encodeBye({ playerId: 0 }));
  }
}

/** 取出客戶端從 from 之後收到的所有 SNAPSHOT（含原始大小）。 */
function snapshotsSince(client, from) {
  return client.packets
    .slice(from)
    .filter((pk) => pk.header && pk.header.type === P.TYPE.SNAPSHOT)
    .map((pk) => ({ snapshot: P.decodeSnapshot(pk.buf), size: pk.buf.length }))
    .filter((entry) => entry.snapshot !== null);
}

function makePeer(playerId, name) {
  return {
    playerId,
    lastSeq: 5,
    x: 1.5,
    y: -2.25,
    z: 30,
    heading: 90,
    speed: 0,
    flags: 4,
    health: 200,
    name,
    modelKey: 0x6b13b6b43f959856n,
    vehicleModelKey: 0n,
    weaponHash: 0,
  };
}

/* ========================= 1. 協定層測試 ========================= */

test('協定常數與 §6 測試向量：fnv1a32("hello") = 0x4F9F2CAB', () => {
  assert.equal(P.MAGIC, 0x50433647);
  assert.equal(P.VERSION, 2);
  assert.equal(P.HEADER_SIZE, 8);
  assert.equal(P.MAX_PACKET_BYTES, 1200);
  assert.equal(P.MAX_NAME_BYTES, 24);
  assert.equal(P.MAX_CHAT_BYTES, 200);
  assert.equal(P.MAX_SNAPSHOT_PEERS, 17);
  assert.equal(P.REJECT_REASON.FULL, 1);
  assert.equal(P.REJECT_REASON.VERSION, 2);
  assert.equal(P.REJECT_REASON.PASSWORD, 3);
  assert.equal(P.REJECT_REASON.NAME, 4);
  assert.equal(P.fnv1a32('hello'), 0x4f9f2cab);
  assert.equal(P.fnv1a32(''), 0x811c9dc5);
  assert.equal(P.fnv1a32(Buffer.from('hello', 'utf8')), 0x4f9f2cab);
});

test('§6 測試向量：HELLO 逐位元 29 bytes', () => {
  const hello = P.encodeHello({
    nonce: 0x11223344,
    passwordHash: 0,
    name: 'abc',
    modelKey: 0x6b13b6b43f959856n,
    wantSync: 1,
  });
  assert.equal(hello.length, 29, `HELLO 應為 29 bytes，實際 ${hello.length}`);
  assert.equal(hex(hello), '47364350020100004433221100000000036162635698953FB4B6136B01');
  assert.deepEqual([...hello.subarray(0, 8)], [0x47, 0x36, 0x43, 0x50, 0x02, 0x01, 0x00, 0x00]);
  const decoded = P.decodeHello(hello);
  assert.ok(decoded);
  assert.equal(decoded.nonce, 0x11223344);
  assert.equal(decoded.passwordHash, 0);
  assert.equal(decoded.nameLen, 3);
  assert.equal(decoded.name.toString('utf8'), 'abc');
  assert.equal(decoded.modelKey, 0x6b13b6b43f959856n);
  assert.equal(decoded.wantSync, 1);
  // §7：尾端多出未知位元組要被忽略（次版本相容）
  const extended = Buffer.concat([hello, Buffer.from([0xde, 0xad])]);
  assert.equal(P.decodeHello(extended).modelKey, 0x6b13b6b43f959856n);
  // 截斷任何長度都必須解碼失敗
  for (let n = 0; n < hello.length; n += 1) {
    assert.equal(P.decodeHello(hello.subarray(0, n)), null, `HELLO 截斷到 ${n} bytes 應解碼失敗`);
  }
});

test('§6 測試向量：STATE 逐位元 46 bytes（v2）', () => {
  const state = P.encodeState({
    seq: 7,
    x: 1.5,
    y: -2.25,
    z: 30.0,
    heading: 90.0,
    speed: 0.0,
    flags: 0x04,
    health: 200,
  });
  assert.equal(state.length, 46, `STATE 應為 46 bytes，實際 ${state.length}`);
  assert.equal(hex(state), '4736435002040000070000000000C03F000010C00000F0410000B4420000000004C8' + '0000000000000000' + '00000000');
  const decoded = P.decodeState(state);
  assert.ok(decoded);
  assert.equal(decoded.seq, 7);
  assert.equal(decoded.x, 1.5);
  assert.equal(decoded.y, -2.25);
  assert.equal(decoded.z, 30.0);
  assert.equal(decoded.heading, 90.0);
  assert.equal(decoded.speed, 0.0);
  assert.equal(decoded.flags, 0x04);
  assert.equal(decoded.health, 200);
  for (let n = 0; n < state.length; n += 1) {
    assert.equal(P.decodeState(state.subarray(0, n)), null, `STATE 截斷到 ${n} bytes 應解碼失敗`);
  }
});

test('WELCOME / REJECT / BYE / PING / PONG / CHAT 編解碼往返', () => {
  const welcome = P.encodeWelcome({
    playerId: 7,
    sessionId: 0x01020304,
    serverTimeMs: 0x0102030405060708n,
    maxPlayers: 8,
    playerCount: 3,
    snapshotHz: 20,
  });
  assert.equal(welcome.length, 28);
  assert.deepEqual(P.decodeWelcome(welcome), {
    playerId: 7,
    sessionId: 0x01020304,
    serverTimeMs: 0x0102030405060708n,
    maxPlayers: 8,
    playerCount: 3,
    snapshotHz: 20,
  });

  const reject = P.encodeReject({ reason: P.REJECT_REASON.PASSWORD, msg: '密碼錯誤' });
  assert.equal(reject.length, 10 + Buffer.byteLength('密碼錯誤', 'utf8'));
  assert.equal(P.decodeReject(reject).reason, 3);
  assert.equal(P.decodeReject(reject).msg, '密碼錯誤');
  // msgLen 是 u8：超長訊息截到 255 bytes
  assert.equal(P.encodeReject({ reason: 6, msg: 'x'.repeat(300) }).length, 10 + 255);

  const bye = P.encodeBye({ playerId: 9 });
  assert.equal(bye.length, 12);
  assert.deepEqual(P.decodeBye(bye), { playerId: 9 });

  const ping = P.encodePing({ token: 0xdeadbeef, clientTimeMs: 1234567890123n });
  assert.equal(ping.length, 20);
  assert.deepEqual(P.decodePing(ping), { token: 0xdeadbeef, clientTimeMs: 1234567890123n });

  const pong = P.encodePong({ token: 42, clientTimeMs: 999n, serverTimeMs: 1234567890n });
  assert.equal(pong.length, 28);
  assert.deepEqual(P.decodePong(pong), { token: 42, clientTimeMs: 999n, serverTimeMs: 1234567890n });

  const chatC2S = P.encodeChatC2S({ msg: '你好' });
  assert.equal(chatC2S.length, 9 + 6);
  assert.equal(P.decodeChatC2S(chatC2S).msg.toString('utf8'), '你好');

  const chatS2C = P.encodeChatS2C({ playerId: 3, name: '小明', msg: 'hi' });
  assert.equal(chatS2C.length, 14 + 6 + 2);
  assert.deepEqual(P.decodeChatS2C(chatS2C), { playerId: 3, nameLen: 6, name: '小明', msgLen: 2, msg: 'hi' });

  // 每一種封包截斷都必須回 null（契約 §5：長度前綴先驗證）
  for (let n = 0; n < welcome.length; n += 1) assert.equal(P.decodeWelcome(welcome.subarray(0, n)), null);
  for (let n = 0; n < reject.length; n += 1) assert.equal(P.decodeReject(reject.subarray(0, n)), null);
  for (let n = 0; n < bye.length; n += 1) assert.equal(P.decodeBye(bye.subarray(0, n)), null);
  for (let n = 0; n < ping.length; n += 1) assert.equal(P.decodePing(ping.subarray(0, n)), null);
  for (let n = 0; n < pong.length; n += 1) assert.equal(P.decodePong(pong.subarray(0, n)), null);
  for (let n = 0; n < chatC2S.length; n += 1) assert.equal(P.decodeChatC2S(chatC2S.subarray(0, n)), null);
  for (let n = 0; n < chatS2C.length; n += 1) assert.equal(P.decodeChatS2C(chatS2C.subarray(0, n)), null);
});

test('SNAPSHOT：PEER 欄位表（51 + nameLen）、count <= 17、單包 <= 1200', () => {
  const peers = [makePeer(2, 'Bob'), makePeer(3, '小明')];
  const snapshot = P.encodeSnapshot({ serverTick: 42, peers });
  // 13 + (51+3) + (51+6) = v2（PEER 固定 51）
  assert.equal(snapshot.length, 13 + (P.PEER_FIXED_BYTES + 3) + (P.PEER_FIXED_BYTES + 6));
  const decoded = P.decodeSnapshot(snapshot);
  assert.equal(decoded.serverTick, 42);
  assert.equal(decoded.count, 2);
  assert.deepEqual(decoded.peers[0], { ...makePeer(2, 'Bob'), nameLen: 3 });
  assert.deepEqual(decoded.peers[1], { ...makePeer(3, '小明'), nameLen: 6 });
  // count = 0 合法（線上只有自己）
  const empty = P.encodeSnapshot({ serverTick: 1, peers: [] });
  assert.equal(empty.length, 13);
  assert.equal(P.decodeSnapshot(empty).count, 0);
  // 17 筆 * 12 bytes 名稱 = 13 + 17 * 63 = 1084 <= 1200（v2）
  const fit17 = Array.from({ length: 17 }, (_, i) => makePeer(i + 1, 'n'.repeat(12)));
  assert.equal(P.encodeSnapshot({ serverTick: 1, peers: fit17 }).length, 13 + 17 * (P.PEER_FIXED_BYTES + 12));
  // 17 筆 * 24 bytes 名稱 = 13 + 17*75 = 1288 > 1200 → 必須拋 RangeError（由伺服器動態減筆數）
  assert.throws(
    () => P.encodeSnapshot({ serverTick: 1, peers: Array.from({ length: 17 }, (_, i) => makePeer(i + 1, 'n'.repeat(24))) }),
    RangeError
  );
  // 18 筆 → 超過 count 上限 17
  assert.throws(
    () => P.encodeSnapshot({ serverTick: 1, peers: Array.from({ length: 18 }, (_, i) => makePeer(i + 1, 'n')) }),
    RangeError
  );
  // 截斷與 count 對不上都要回 null
  assert.equal(P.decodeSnapshot(snapshot.subarray(0, snapshot.length - 1)), null);
  const wrongCount = Buffer.from(snapshot);
  wrongCount.writeUInt8(9, 12);
  assert.equal(P.decodeSnapshot(wrongCount), null);
});

test('長度安全檢查：壞 magic / 壞 version / 越界前綴一律回 null', () => {
  const hello = P.encodeHello({ nonce: 1, passwordHash: 0, name: 'abc', modelKey: 0n, wantSync: 1 });
  const badNameLen = Buffer.from(hello);
  badNameLen.writeUInt8(200, 16); // nameLen 指到封包外
  assert.equal(P.decodeHello(badNameLen), null);

  const state = P.encodeState({ seq: 1, x: 0, y: 0, z: 0, heading: 0, speed: 0, flags: 0, health: 0 });
  const badMagic = Buffer.from(state);
  badMagic.writeUInt32LE(0xdeadbeef, 0);
  assert.equal(P.decodeState(badMagic), null);
  const badVersion = Buffer.from(state);
  badVersion.writeUInt8(1, 4); // v1 舊版
  assert.equal(P.decodeState(badVersion), null);
  const badType = Buffer.from(state);
  badType.writeUInt8(P.TYPE.HELLO, 5);
  assert.equal(P.decodeState(badType), null);

  assert.throws(
    () => P.encodeHello({ nonce: 1, passwordHash: 0, name: Buffer.alloc(300, 0x61), modelKey: 0n, wantSync: 1 }),
    RangeError
  );
});

test('暱稱/聊天清洗與 UTF-8 安全截斷（契約 §0/§2.8/§5）', () => {
  assert.equal(P.sanitizeNickname(Buffer.from('  Evi<>l&"\'技\u0001  ')), 'Evil技');
  assert.equal(P.sanitizeNickname(''), '');
  const longName = 'A'.repeat(20) + '😀😀'; // 28 bytes
  const truncated = P.sanitizeNickname(longName);
  assert.equal(Buffer.byteLength(truncated, 'utf8'), 24);
  assert.equal(truncated, 'A'.repeat(20) + '😀'); // 不切斷最後一個 4 bytes 字元
  assert.equal(truncated.includes('\uFFFD'), false);
  assert.equal(P.sanitizeNickname('B'.repeat(40)), 'B'.repeat(24));

  assert.equal(P.sanitizeChatMessage('hi\n<there>& "you" \u0001!'), 'hi there you !');
  assert.equal(P.sanitizeChatMessage('<>&"\' '), '');
  const longChat = P.sanitizeChatMessage('中'.repeat(80)); // 240 bytes
  assert.equal(Buffer.byteLength(longChat, 'utf8'), 198);
  assert.equal(longChat, '中'.repeat(66));

  assert.equal(P.truncateUtf8('😀😀😀', 10), '😀😀');
  assert.equal(P.normalizeHeading(-90), 270);
  assert.equal(P.normalizeHeading(450), 90);
  assert.equal(P.normalizeHeading(360), 0);
  assert.equal(P.normalizeStatePacket({ seq: 1, x: 1e6, y: 0, z: 0, heading: 0, speed: 0, flags: 0, health: 0 }), null);
  assert.equal(P.normalizeStatePacket({ seq: 1, x: 0, y: 0, z: 0, heading: Number.NaN, speed: 0, flags: 0, health: 0 }), null);
});

test('CLI 參數解析：--port/--max-players/--hz/--bind/--password/--timeout-ms/--help', () => {
  assert.equal(DEFAULTS.port, 24888);
  assert.equal(DEFAULTS.hz, 20);
  assert.ok(DEFAULTS.maxPlayers <= 17, 'v1 預設人數應 <= 17');
  assert.equal(DEFAULTS.timeoutMs, 6000);

  const defaults = parseArgs([]);
  assert.equal(defaults.help, false);
  assert.equal(defaults.options.port, 24888);
  assert.equal(defaults.options.bind, '0.0.0.0');
  assert.equal(defaults.options.password, null);

  const custom = parseArgs([
    '--bind',
    '127.0.0.1',
    '--port=30000',
    '--max-players',
    '4',
    '--hz',
    '30',
    '--password',
    'pw',
    '--timeout-ms',
    '900',
    '--quiet',
  ]);
  assert.equal(custom.options.bind, '127.0.0.1');
  assert.equal(custom.options.port, 30000);
  assert.equal(custom.options.maxPlayers, 4);
  assert.equal(custom.options.hz, 30);
  assert.equal(custom.options.password, 'pw');
  assert.equal(custom.options.timeoutMs, 900);
  assert.equal(custom.options.quiet, true);
  assert.equal(parseArgs(['--password', '']).options.password, null);
  assert.equal(parseArgs(['--help']).help, true);
  assert.throws(() => parseArgs(['--port', '70000']), RangeError);
  assert.throws(() => parseArgs(['--bogus']), Error);
});

test('CLI：node server/index.js --help 可印用法（不綁埠）', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, '..', 'index.js'), '--help'], {
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.match(output, /--port/);
  assert.match(output, /24888/);
  assert.match(output, /--max-players/);
  assert.match(output, /--bind/);
  assert.match(output, /--password/);
});

/* ========================= 2. 伺服器整合測試 ========================= */

test('3 個客戶端取得不同 playerId；WELCOME 欄位與快照頻率正確', async () => {
  const { server, addr } = await startServer({ maxPlayers: 8, hz: 20 });
  const a = await newClient(addr, 'A');
  const b = await newClient(addr, 'B');
  const c = await newClient(addr, 'C');
  const wa = await a.join();
  const wb = await b.join();
  const wc = await c.join();
  assert.ok(wa.playerId >= 1 && wa.playerId <= 65535);
  assert.equal(new Set([wa.playerId, wb.playerId, wc.playerId]).size, 3, 'playerId 必須互不相同');
  assert.equal(wa.playerCount, 1);
  assert.equal(wb.playerCount, 2);
  assert.equal(wc.playerCount, 3);
  assert.equal(wa.sessionId, wb.sessionId);
  assert.equal(wb.sessionId, wc.sessionId);
  assert.equal(wa.maxPlayers, 8);
  assert.equal(wa.snapshotHz, 20);
  assert.equal(server.statsSnapshot().players, 3);
  assert.equal(server.statsSnapshot().rejected, 0);
  const from = a.mark();
  await wait(400);
  const snapshots = snapshotsSince(a, from);
  assert.ok(snapshots.length >= 4, `400ms 應至少收到 4 個 SNAPSHOT（20Hz），實際 ${snapshots.length}`);
});

test('同一來源重送 HELLO 冪等：同一個 playerId、不重複建立玩家', async () => {
  const { server, addr } = await startServer({ hz: 20 });
  const a = await newClient(addr, 'A');
  const wa = await a.join();
  for (let i = 0; i < 2; i += 1) {
    const from = a.mark();
    a.hello({ nonce: 0x11111111 + i });
    const again = await a.waitWelcome({ from });
    assert.equal(again.playerId, wa.playerId, '重送 HELLO 必須回同一個 playerId');
  }
  assert.equal(server.statsSnapshot().players, 1);
  const b = await newClient(addr, 'B');
  await b.join();
  const from = b.mark();
  const snapshot = await b.waitSnapshot((s) => s.peers.some((p) => p.playerId === wa.playerId), { from });
  assert.equal(snapshot.peers.filter((p) => p.playerId === wa.playerId).length, 1, 'A 在快照中只能有一筆');
});

test('STATE 轉發：B/C 的 SNAPSHOT 看得到 A 的位置（誤差 < 1e-3）', async () => {
  const { addr } = await startServer({ hz: 20 });
  const a = await newClient(addr, 'A');
  const b = await newClient(addr, 'B');
  const c = await newClient(addr, 'C');
  const wa = await a.join({ modelKey: 0x6b13b6b43f959856n });
  await b.join();
  await c.join();
  const aState = { x: 12.5, y: -3.25, z: 44.0, heading: 90, speed: 6, flags: 0x05, health: 180 };
  for (const [client, label] of [
    [b, 'B'],
    [c, 'C'],
  ]) {
    const from = client.mark();
    a.state(1, aState);
    const snapshot = await client.waitSnapshot(
      (s) => s.peers.some((p) => p.playerId === wa.playerId && Math.abs(p.x - aState.x) < 1e-3),
      { from, label: `${label} 收到 A 的位置` }
    );
    const peer = snapshot.peers.find((p) => p.playerId === wa.playerId);
    assert.ok(Math.abs(peer.y - aState.y) < 1e-3);
    assert.ok(Math.abs(peer.z - aState.z) < 1e-3);
    assert.ok(Math.abs(peer.heading - aState.heading) < 1e-3);
    assert.ok(Math.abs(peer.speed - aState.speed) < 1e-3);
    assert.equal(peer.flags, 0x05);
    assert.equal(peer.health, 180);
    assert.equal(peer.lastSeq, 1);
    assert.equal(peer.name, 'A');
    assert.equal(peer.modelKey, 0x6b13b6b43f959856n);
    assert.equal(peer.vehicleModelKey, 0n);
  }
});

test('SNAPSHOT 不含自己；同時看得到其他玩家', async () => {
  const { addr } = await startServer({ hz: 20 });
  const a = await newClient(addr, 'A');
  const b = await newClient(addr, 'B');
  const wa = await a.join();
  const wb = await b.join();
  a.state(1, { x: 7, y: 8, z: 9, heading: 10 });
  b.state(1, { x: -7, y: -8, z: -9, heading: 20 });
  const snapshotA = await a.waitSnapshot((s) => s.peers.some((p) => p.playerId === wb.playerId), {
    label: 'A 的快照看得到 B',
  });
  assert.equal(snapshotA.peers.some((p) => p.playerId === wa.playerId), false);
  const from = a.mark();
  await wait(250);
  const list = snapshotsSince(a, from);
  assert.ok(list.length >= 3);
  for (const entry of list) {
    assert.equal(entry.snapshot.peers.some((p) => p.playerId === wa.playerId), false, 'SNAPSHOT 不得包含自己的 playerId');
  }
  const snapshotB = await b.waitSnapshot((s) => s.peers.some((p) => p.playerId === wa.playerId), {
    label: 'B 的快照看得到 A',
  });
  assert.equal(snapshotB.peers.some((p) => p.playerId === wb.playerId), false);
});

test('舊 STATE.seq 不覆蓋新位置（契約 §3「避免亂序舊包覆蓋新位置」）', async () => {
  const { server, addr } = await startServer({ hz: 20 });
  const a = await newClient(addr, 'A');
  const b = await newClient(addr, 'B');
  const wa = await a.join();
  await b.join();
  a.state(5, { x: 10, y: 10, z: 0 });
  await b.waitSnapshot((s) => s.peers.some((p) => p.playerId === wa.playerId && Math.abs(p.x - 10) < 1e-3), {
    label: 'B 先看到 x=10',
  });
  const from = b.mark();
  a.state(3, { x: -10, y: -10, z: 0 }); // 亂序舊包
  await wait(200);
  const list = snapshotsSince(b, from);
  assert.ok(list.length >= 2, '應收到多個 SNAPSHOT');
  for (const entry of list) {
    const peer = entry.snapshot.peers.find((p) => p.playerId === wa.playerId);
    assert.ok(peer);
    assert.ok(Math.abs(peer.x - 10) < 1e-3, `舊 seq 不應覆蓋位置，實際 x=${peer.x}`);
    assert.equal(peer.lastSeq, 5);
  }
  assert.ok(server.statsSnapshot().staleStates >= 1);
});

test('座標合理性與 heading 正規化（契約 §5）', async () => {
  const { server, addr } = await startServer({ hz: 20 });
  const a = await newClient(addr, 'A');
  const b = await newClient(addr, 'B');
  const wa = await a.join();
  await b.join();
  a.state(1, { x: 1, y: 2, z: 3, heading: 0 });
  await b.waitSnapshot((s) => s.peers.some((p) => p.playerId === wa.playerId && Math.abs(p.x - 1) < 1e-3), {
    label: 'B 看到初始位置',
  });
  // 超界座標：整包丟棄，不更新位置
  const from = b.mark();
  a.state(2, { x: 1e6, y: 2, z: 3 });
  await wait(150);
  const snapshot = await b.waitSnapshot((s) => s.peers.some((p) => p.playerId === wa.playerId), { from });
  assert.ok(Math.abs(snapshot.peers.find((p) => p.playerId === wa.playerId).x - 1) < 1e-3);
  assert.ok(server.statsSnapshot().invalidState >= 1);
  // NaN（encode 會阻擋，故手動改 buffer）
  const nanState = P.encodeState({ seq: 3, x: 1, y: 2, z: 3, heading: 0, speed: 0, flags: 0, health: 0 });
  nanState.writeFloatLE(Number.NaN, 12);
  a.send(nanState);
  await wait(100);
  assert.ok(server.statsSnapshot().invalidState >= 2);
  // heading 正規化：-90 → 270、450 → 90
  a.state(4, { x: 1, y: 2, z: 3, heading: -90 });
  await b.waitSnapshot((s) => s.peers.some((p) => p.playerId === wa.playerId && Math.abs(p.heading - 270) < 1e-3), {
    label: 'heading=-90 正規化為 270',
  });
  a.state(5, { x: 1, y: 2, z: 3, heading: 450 });
  await b.waitSnapshot((s) => s.peers.some((p) => p.playerId === wa.playerId && Math.abs(p.heading - 90) < 1e-3), {
    label: 'heading=450 正規化為 90',
  });
});

test('PING → PONG 回音 token/clientTimeMs；未加入的來源不回 PONG', async () => {
  const { server, addr } = await startServer({ hz: 20 });
  const a = await newClient(addr, 'A');
  await a.join();
  const from = a.mark();
  a.ping(0xcafebabe, 1234567890123n);
  const pong = await a.waitPong({ from });
  assert.equal(pong.token, 0xcafebabe);
  assert.equal(pong.clientTimeMs, 1234567890123n);
  assert.ok(pong.serverTimeMs > 0n);
  const outsider = await newClient(addr, 'outsider');
  const outsiderFrom = outsider.mark();
  outsider.ping(1);
  await wait(150);
  assert.equal(outsider.packets.slice(outsiderFrom).length, 0, '未 HELLO 的來源不應收到 PONG');
  assert.ok(server.statsSnapshot().orphanPing >= 1);
});

test('CHAT 廣播：正確 playerId/名稱/清洗內容；空訊息忽略；送出者不回收', async () => {
  const { server, addr } = await startServer({ hz: 20 });
  const a = await newClient(addr, 'A');
  const b = await newClient(addr, 'B');
  const c = await newClient(addr, 'C');
  await a.join();
  const wb = await b.join();
  await c.join();
  const fromA = a.mark();
  const fromC = c.mark();
  const fromB = b.mark();
  b.chat('hello all');
  for (const [client, from, label] of [
    [a, fromA, 'A'],
    [c, fromC, 'C'],
  ]) {
    const packet = await client.waitFor(
      (pk) => {
        if (!pk.header || pk.header.type !== P.TYPE.CHAT) return false;
        const chat = P.decodeChatS2C(pk.buf);
        return chat !== null && chat.msg === 'hello all';
      },
      { from, label: `${label} 收到聊天` }
    );
    const chat = P.decodeChatS2C(packet.buf);
    assert.equal(chat.playerId, wb.playerId);
    assert.equal(chat.name, 'B');
    assert.equal(chat.msg, 'hello all');
  }
  await wait(120);
  assert.equal(
    b.packets.slice(fromB).filter((pk) => pk.header && pk.header.type === P.TYPE.CHAT).length,
    0,
    '送出者不應收到自己的聊天回音'
  );
  // 控制字元與 < > & " ' 清洗
  const fromA2 = a.mark();
  b.chat('x\u0001<y>&"z\'');
  const packet = await a.waitFor(
    (pk) => {
      if (!pk.header || pk.header.type !== P.TYPE.CHAT) return false;
      const chat = P.decodeChatS2C(pk.buf);
      return chat !== null && chat.msg === 'xyz';
    },
    { from: fromA2, label: '清洗後聊天' }
  );
  assert.equal(P.decodeChatS2C(packet.buf).msg, 'xyz');
  // 截到 200 bytes
  const fromA3 = a.mark();
  b.chat('中'.repeat(80)); // 240 bytes
  const packet3 = await a.waitFor(
    (pk) => {
      if (!pk.header || pk.header.type !== P.TYPE.CHAT) return false;
      const chat = P.decodeChatS2C(pk.buf);
      return chat !== null && chat.msg === '中'.repeat(66);
    },
    { from: fromA3, label: '聊天截到 200 bytes' }
  );
  assert.equal(Buffer.byteLength(P.decodeChatS2C(packet3.buf).msg, 'utf8'), 198);
  // 清洗後空訊息忽略
  const before = server.statsSnapshot().chatMessages;
  b.chat('<>&"\'');
  await wait(100);
  assert.equal(server.statsSnapshot().chatMessages, before);
});

test('暱稱：空暱稱 → REJECT(4)；超長暱稱截到 24 bytes 不切斷 UTF-8', async () => {
  const { addr } = await startServer({ hz: 20 });
  const empty = await newClient(addr, '');
  const emptyFrom = empty.mark();
  empty.hello();
  const reject = await empty.waitReject({ from: emptyFrom });
  assert.equal(reject.reason, P.REJECT_REASON.NAME);
  const a = await newClient(addr, 'A');
  await a.join();
  const longName = 'A'.repeat(20) + '😀😀'; // 28 bytes
  const b = await newClient(addr, longName);
  const wb = await b.join();
  const snapshot = await a.waitSnapshot((s) => s.peers.some((p) => p.playerId === wb.playerId), {
    label: '看到長暱稱玩家',
  });
  const peer = snapshot.peers.find((p) => p.playerId === wb.playerId);
  assert.equal(Buffer.byteLength(peer.name, 'utf8'), 24);
  assert.equal(peer.name, 'A'.repeat(20) + '😀');
});

test('密碼錯誤 → REJECT(3)；正確密碼可加入', async () => {
  const { server, addr } = await startServer({ password: 's3cret' });
  const wrong = await newClient(addr, 'wrong');
  let from = wrong.mark();
  wrong.hello({ passwordHash: P.fnv1a32('nope') });
  assert.equal((await wrong.waitReject({ from })).reason, P.REJECT_REASON.PASSWORD);
  from = wrong.mark();
  wrong.hello({ passwordHash: 0 });
  assert.equal((await wrong.waitReject({ from })).reason, P.REJECT_REASON.PASSWORD);
  assert.equal(server.statsSnapshot().players, 0);
  const good = await newClient(addr, 'good');
  const welcome = await good.join({ passwordHash: P.fnv1a32('s3cret') });
  assert.ok(welcome.playerId >= 1);
  assert.equal(server.statsSnapshot().players, 1);
});

test('版本不符 → REJECT(2)；壞 magic 靜默丟棄', async () => {
  const { server, addr } = await startServer();
  const client = await newClient(addr, 'v2');
  const hello = P.encodeHello({ nonce: 1, passwordHash: 0, name: 'v2', modelKey: 0n, wantSync: 1 });
  hello.writeUInt8(1, 4); // version = 1（舊版）
  let from = client.mark();
  client.send(hello);
  assert.equal((await client.waitReject({ from })).reason, P.REJECT_REASON.VERSION);
  assert.equal(server.statsSnapshot().players, 0);
  const badMagic = P.encodeHello({ nonce: 2, passwordHash: 0, name: 'x', modelKey: 0n, wantSync: 1 });
  badMagic.writeUInt32LE(0xdeadbeef, 0);
  from = client.mark();
  client.send(badMagic);
  await wait(150);
  assert.equal(client.packets.slice(from).length, 0, '壞 magic 應靜默丟棄');
});

test('滿線 → REJECT(1)；有人 BYE 後可加入', async () => {
  const { server, addr } = await startServer({ maxPlayers: 2, hz: 20 });
  const a = await newClient(addr, 'A');
  const b = await newClient(addr, 'B');
  await a.join();
  await b.join();
  const c = await newClient(addr, 'C');
  const from = c.mark();
  c.hello();
  assert.equal((await c.waitReject({ from })).reason, P.REJECT_REASON.FULL);
  assert.equal(server.statsSnapshot().players, 2);
  b.bye();
  await waitUntil(() => server.statsSnapshot().players === 1, { label: 'B 已 BYE', timeout: 1500 });
  const from2 = c.mark();
  c.hello();
  const welcome = await c.waitWelcome({ from: from2 });
  assert.ok(welcome.playerId >= 1);
  assert.equal(welcome.playerCount, 2);
});

test('BYE 立即移除：從他人 SNAPSHOT 消失', async () => {
  const { server, addr } = await startServer({ hz: 20 });
  const a = await newClient(addr, 'A');
  const b = await newClient(addr, 'B');
  const wa = await a.join();
  const wb = await b.join();
  a.state(1, { x: 5, y: 5, z: 0 });
  b.state(1, { x: 1, y: 1, z: 0 });
  await a.waitSnapshot((s) => s.peers.some((p) => p.playerId === wb.playerId), { label: 'A 先看到 B' });
  b.bye();
  await waitUntil(() => server.statsSnapshot().players === 1, { label: 'B 已移除', timeout: 1000 });
  const from = a.mark();
  const snapshot = await a.waitSnapshot((s) => s.peers.every((p) => p.playerId !== wb.playerId), {
    from,
    label: 'A 的快照不再含 B',
  });
  assert.equal(snapshot.peers.some((p) => p.playerId === wb.playerId), false);
  assert.equal(wa.playerId !== wb.playerId, true);
});

test('離線超時：停止 STATE/PING 後 6 秒規則移除（測試縮短 timeout-ms）', async () => {
  const { server, addr } = await startServer({ timeoutMs: 700, hz: 20 });
  const a = await newClient(addr, 'A'); // A 持續送 STATE 保持存活
  const b = await newClient(addr, 'B'); // B 靜止
  await a.join();
  const wb = await b.join();
  await a.waitSnapshot((s) => s.peers.some((p) => p.playerId === wb.playerId), { label: 'A 先看到 B' });
  let seq = 0;
  const keepAlive = setInterval(() => {
    seq += 1;
    a.state(seq, { x: 2, y: 2, z: 0 });
  }, 100);
  try {
    await waitUntil(() => server.statsSnapshot().players === 1, { label: 'B 超時移除', timeout: 3000 });
    const from = a.mark();
    const snapshot = await a.waitSnapshot((s) => s.peers.every((p) => p.playerId !== wb.playerId), {
      from,
      timeout: 1500,
      label: 'A 的快照不再含 B',
    });
    assert.equal(snapshot.peers.some((p) => p.playerId === wb.playerId), false);
    assert.ok(server.statsSnapshot().players === 1);
  } finally {
    clearInterval(keepAlive);
  }
});

test('壞包／截斷／超長／壞 magic：伺服器不崩潰、既有玩家不受影響', async () => {
  const { server, addr } = await startServer({ hz: 20 });
  const a = await newClient(addr, 'A');
  await a.join();
  const spam = await newClient(addr, 'spam');
  const validState = P.encodeState({ seq: 1, x: 0, y: 0, z: 0, heading: 0, speed: 0, flags: 0, health: 0 });
  const withVersion = (version) => {
    const buf = Buffer.from(validState);
    buf.writeUInt8(version, 4);
    return buf;
  };
  const malformed = [
    Buffer.alloc(0), // 0 bytes
    Buffer.from('G6CP'), // 只有 4 bytes
    P.encodeHello({ nonce: 1, passwordHash: 0, name: 'abc', modelKey: 0n, wantSync: 1 }).subarray(0, 8), // 標頭 only
    (() => {
      const buf = P.encodeHello({ nonce: 1, passwordHash: 0, name: 'abc', modelKey: 0n, wantSync: 1 });
      buf.writeUInt8(200, 16); // nameLen 越界
      return buf;
    })(),
    validState.subarray(0, 20), // 截斷 STATE
    withVersion(9), // 版本不符（會被回 REJECT(2)，不算 malformed）
    (() => {
      const buf = Buffer.from(validState);
      buf.writeUInt8(0x42, 5); // 未知型別
      return buf;
    })(),
    (() => {
      const buf = Buffer.from(validState);
      buf.writeUInt32LE(0xdeadbeef, 0); // 壞 magic
      return buf;
    })(),
    Buffer.alloc(1500, 0x41), // 超過單包上限 1200
    (() => {
      const buf = P.encodeSnapshot({ serverTick: 1, peers: [] });
      buf.writeUInt8(255, 12); // count 對不上
      return buf;
    })(),
    (() => {
      const buf = P.encodeChatC2S({ msg: 'x' });
      buf.writeUInt8(255, 8); // msgLen 越界
      return buf;
    })(),
    P.encodePing({ token: 1, clientTimeMs: 0n }).subarray(0, 12), // 截斷 PING
    P.encodeBye({ playerId: 1 }).subarray(0, 8), // 截斷 BYE
  ];
  for (const packet of malformed) {
    spam.send(packet);
    await wait(6);
  }
  await wait(120);
  assert.ok(server.statsSnapshot().malformed >= 5, `malformed 應 >= 5，實際 ${server.statsSnapshot().malformed}`);
  const from = a.mark();
  await a.waitSnapshot(null, { from, label: 'A 仍收到 SNAPSHOT' });
  const b = await newClient(addr, 'B');
  await b.join();
  assert.ok(server.statsSnapshot().players >= 2, '伺服器應仍可接受新玩家');
});

test('每來源 200 pkt/s 限流：超過丟棄，之後仍可正常加入', async () => {
  const { server, addr } = await startServer({ hz: 20 });
  const a = await newClient(addr, 'A');
  await a.join();
  const flood = await newClient(addr, 'flood');
  const packet = Buffer.from(
    P.encodeState({ seq: 1, x: 0, y: 0, z: 0, heading: 0, speed: 0, flags: 0, health: 0 })
  );
  packet.writeUInt8(9, 4); // 版本 9：每個收到的包都會回 REJECT(2)，不影響玩家狀態
  for (let i = 0; i < 260; i += 1) flood.send(packet);
  await wait(250);
  assert.ok(server.statsSnapshot().rateLimited > 0, '應有封包因超過 200 pkt/s 被丟棄');
  await wait(1100); // 等 token 桶補滿
  const from = flood.mark();
  flood.hello({ nonce: 123 });
  const welcome = await flood.waitWelcome({ from });
  assert.ok(welcome.playerId >= 1);
  assert.equal(server.statsSnapshot().players, 2);
});

test('日誌：加入/離開/拒絕/每 10 秒統計（測試以 120ms 加速）', async () => {
  const lines = [];
  const { server, addr } = await startServer({
    maxPlayers: 2,
    hz: 20,
    quiet: false,
    statsEveryMs: 120,
    log: (line) => lines.push(line),
  });
  const a = await newClient(addr, 'A');
  await a.join();
  const b = await newClient(addr, 'B');
  await b.join();
  const c = await newClient(addr, 'C');
  const from = c.mark();
  c.hello();
  await c.waitReject({ from });
  a.bye();
  await wait(300);
  await server.stop();
  const text = lines.join('\n');
  assert.match(text, /\[\+\] 加入 playerId=1 name="A"/);
  assert.match(text, /\[-\] 離開 playerId=1 name="A" addr=\S+ reason=bye/);
  assert.match(text, /\[!\] 拒絕 addr=\S+ reason=1\(伺服器滿\)/);
  assert.match(text, /\[=\] 統計 .*players=/);
  assert.match(text, /\[i\] GTA6Coop 中繼伺服器 v2 已啟動/);
  for (const line of lines) {
    assert.match(line, /^\d{2}:\d{2}:\d{2}\.\d{3} \[[+\-=!i]\] /, `日誌格式不符：${line}`);
  }
});

test('SNAPSHOT 輪替：>18 人時每包 count <= 17、<= 1200 bytes，且輪流覆蓋所有人', async () => {
  const { server, addr } = await startServer({ maxPlayers: 20, hz: 20 });
  const clients = [];
  for (let i = 0; i < 19; i += 1) {
    // 24 bytes 名稱 → 17 筆會 1220 bytes > 1200，伺服器必須動態減筆數（契約 §0/§3）
    clients.push(await newClient(addr, `P${i}`.padEnd(24, '.')));
  }
  const welcomes = [];
  for (const client of clients) welcomes.push(await client.join());
  for (let i = 1; i < clients.length; i += 1) clients[i].state(1, { x: i, y: -i, z: 0 });
  const a = clients[0];
  const aId = welcomes[0].playerId;
  const from = a.mark();
  await wait(600);
  const snapshots = snapshotsSince(a, from);
  assert.ok(snapshots.length >= 8, `600ms 應收到多個 SNAPSHOT，實際 ${snapshots.length}`);
  const seen = new Set();
  for (const entry of snapshots) {
    assert.ok(entry.size <= P.MAX_PACKET_BYTES, `單包 ${entry.size} bytes 超過 1200`);
    assert.ok(entry.snapshot.count <= P.MAX_SNAPSHOT_PEERS, `count ${entry.snapshot.count} 超過 17`);
    assert.ok(entry.snapshot.count > 0, 'count 應 > 0（19 人在線）');
    assert.equal(entry.snapshot.peers.some((p) => p.playerId === aId), false, 'SNAPSHOT 不含自己');
    for (const peer of entry.snapshot.peers) seen.add(peer.playerId);
  }
  for (const welcome of welcomes.slice(1)) {
    assert.ok(seen.has(welcome.playerId), `輪替 600ms 內應看過 playerId=${welcome.playerId}`);
  }
  assert.ok(server.statsSnapshot().players === 19);
});

/* ========================= 3. 執行 ========================= */

const SAFETY_TIMEOUT = setTimeout(() => {
  console.error('\n[!] 測試程序仍有未關閉的 handle，強制結束。');
  process.exit(process.exitCode || 1);
}, 30000);
SAFETY_TIMEOUT.unref();

(async () => {
  const startedAt = Date.now();
  console.log(`GTA6Coop UDP 中繼伺服器自測（Node ${process.version} / ${process.platform} ${process.arch}）`);
  console.log(`協定 v${P.VERSION}（G6CP），共 ${tests.length} 項測試\n`);
  for (let i = 0; i < tests.length; i += 1) {
    const { name, fn } = tests[i];
    const started = Date.now();
    try {
      await fn();
      passed += 1;
      console.log(`  ✓ [${String(i + 1).padStart(2, ' ')}/${tests.length}] ${name}  (${Date.now() - started}ms)`);
    } catch (err) {
      failed += 1;
      failures.push({ name, err });
      console.log(`  ✗ [${String(i + 1).padStart(2, ' ')}/${tests.length}] ${name}  (${Date.now() - started}ms)`);
    } finally {
      try {
        await cleanupTest();
      } catch (err) {
        failed += 1;
        failures.push({ name: `${name}（清理失敗）`, err });
      }
    }
  }
  const elapsed = Date.now() - startedAt;
  console.log(`\n${'─'.repeat(78)}`);
  if (failed === 0) {
    console.log(`全部通過：${passed}/${tests.length} 項，耗時 ${elapsed} ms。`);
  } else {
    console.log(`失敗：${failed} 項，通過 ${passed} 項，耗時 ${elapsed} ms。`);
    console.log('\n失敗詳情：');
    for (const failure of failures) {
      console.log(`\n- ${failure.name}`);
      const stack = failure.err && failure.err.stack ? failure.err.stack : String(failure.err);
      console.log(
        stack
          .split('\n')
          .map((line) => `    ${line}`)
          .join('\n')
      );
    }
  }
  process.exitCode = failed === 0 ? 0 : 1;
})();

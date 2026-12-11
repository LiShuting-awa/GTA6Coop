// 位元級對齊驗證：用「和 C++ 客戶端完全相同的位移」去解真實伺服器送來的封包。
//
// 目的：C++ 客戶端只跟測試中繼連過，還沒跟 GTA6Coop/server 的真實伺服器連過。
// 這支腳本把 plugin/src/net.h + coop.cpp 的 Reader 位移抄過來，對真實伺服器驗證：
//   WELCOME  : 8 playerId, 12 sessionId, 16 serverTimeMs, 24 maxPlayers, 25 playerCount, 26 hz(u16)
//   SNAPSHOT : 8 serverTick, 12 count, 13 起每筆 PEER:
//              0 playerId(u32) 4 lastSeq(u32) 8 x 12 y 16 z 20 heading 24 speed (f32)
//              28 flags(u8) 29 health(u8) 30 nameLen(u8) 31 name  +0 modelKey(u64) +8 vehicleModelKey(u64)
//
// 用法：node verify-wire.js --port 24899
const dgram = require('dgram');

const args = process.argv.slice(2);
function arg(n, d) { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; }
const PORT = parseInt(arg('port', '24899'), 10);
const HOST = arg('host', '127.0.0.1');

const MAGIC = 0x50433647, VERSION = 2;
const T = { HELLO: 1, WELCOME: 2, REJECT: 3, STATE: 4, SNAPSHOT: 5, BYE: 6, PING: 7 };

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}${detail ? '  ' + detail : ''}`); }
  else { failures++; console.log(`  ✗ ${name}${detail ? '  ' + detail : ''}`); }
}

function fnv1a32(s) {
  let h = 0x811C9DC5 >>> 0;
  for (const b of Buffer.from(s, 'utf8')) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
function packet(type, parts) {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(MAGIC, 0); head[4] = VERSION; head[5] = type;
  return Buffer.concat([head, ...parts]);
}
function w8(v) { return Buffer.from([v & 0xff]); }
function w16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; }
function w32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; }
function w64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; }
function wf(v) { const b = Buffer.alloc(4); b.writeFloatLE(v); return b; }
function str8(s) { const b = Buffer.from(s, 'utf8'); return Buffer.concat([w8(b.length), b]); }

// ===== 和 C++ Reader 相同的解析 =====
function parseWelcome(buf) {
  if (buf.length < 8) throw new Error('WELCOME 太短');
  if (buf.readUInt32LE(0) !== MAGIC) throw new Error('magic 錯');
  if (buf[4] !== VERSION) throw new Error('version 錯');
  if (buf[5] !== T.WELCOME) throw new Error('type 錯');
  return {
    playerId: buf.readUInt32LE(8),
    sessionId: buf.readUInt32LE(12),
    serverTimeMs: buf.readBigUInt64LE(16),
    maxPlayers: buf.readUInt8(24),
    playerCount: buf.readUInt8(25),
    snapshotHz: buf.readUInt16LE(26),
  };
}

function parseSnapshot(buf) {
  if (buf.readUInt32LE(0) !== MAGIC) throw new Error('magic 錯');
  if (buf[5] !== T.SNAPSHOT) throw new Error('type 錯');
  const serverTick = buf.readUInt32LE(8);
  const count = buf.readUInt8(12);
  let off = 13;
  const peers = [];
  for (let i = 0; i < count; i++) {
    if (off + 31 > buf.length) throw new Error(`PEER ${i} 越界（off=${off}, len=${buf.length}）`);
    const p = {};
    p.playerId = buf.readUInt32LE(off + 0);
    p.lastSeq = buf.readUInt32LE(off + 4);
    p.x = buf.readFloatLE(off + 8);
    p.y = buf.readFloatLE(off + 12);
    p.z = buf.readFloatLE(off + 16);
    p.heading = buf.readFloatLE(off + 20);
    p.speed = buf.readFloatLE(off + 24);
    p.flags = buf.readUInt8(off + 28);
    p.health = buf.readUInt8(off + 29);
    const nameLen = buf.readUInt8(off + 30);
    off += 31;
    if (off + nameLen + 16 > buf.length) throw new Error(`PEER ${i} 名稱/模型越界`);
    p.name = buf.slice(off, off + nameLen).toString('utf8');
    off += nameLen;
    p.modelKey = buf.readBigUInt64LE(off); off += 8;
    p.vehicleModelKey = buf.readBigUInt64LE(off); off += 8;
    p.weaponHash = buf.readUInt32LE(off); off += 4;
    peers.push(p);
  }
  return { serverTick, count, peers, parsedBytes: off, totalBytes: buf.length };
}

// ===== 兩個客戶端 =====
function makeClient(name, playerId) {
  const v6 = HOST.includes(':');
    return { name, sock: dgram.createSocket(v6 ? { type: 'udp6', ipv6Only: true } : 'udp4'), id: 0, welcome: null, snapshots: [] };
}

const A = makeClient('阿明', 0);
const B = makeClient('小美', 0);

// A 要送出的狀態（用誇張但合法的座標，避免誤判）
const A_STATE = { seq: 7, x: -5361.25, y: 3481.5, z: 66.75, heading: 297.9, speed: 1.5, flags: 0x04, health: 93 };
const A_MODEL = 0x6B13B6B43F959856n;

function hello(c) {
  return packet(T.HELLO, [
    w32(0x11223344), w32(0), str8(c.name), w64(A_MODEL), w8(1),
  ]);
}

function bindAndHello(c) {
  return new Promise((resolve) => {
    c.sock.on('message', (buf) => {
      if (buf.length < 8 || buf.readUInt32LE(0) !== MAGIC) return;
      const type = buf[5];
      if (type === T.WELCOME) {
        const w = parseWelcome(buf);
        c.id = w.playerId; c.welcome = w;
        resolve();
      } else if (type === T.SNAPSHOT) {
        try { c.snapshots.push(parseSnapshot(buf)); }
        catch (e) { c.parseError = e.message; }
      }
    });
    c.sock.bind(0, HOST.includes(':') ? '::1' : '127.0.0.1', () => {
      const addr = c.sock.address();
      console.log(`  ${c.name} 綁定 ${addr.address}:${addr.port}`);
      c.sock.send(hello(c), PORT, HOST);
    });
  });
}

(async () => {
  console.log(`位元級對齊驗證 → 真實伺服器 ${HOST}:${PORT}\n`);

  await bindAndHello(A);
  console.log(`  A 收到 WELCOME: playerId=${A.id}`);

  // A 送狀態（連送 3 次，確保伺服器收到）
  const stateBuf = packet(T.STATE, [
    w32(A_STATE.seq), wf(A_STATE.x), wf(A_STATE.y), wf(A_STATE.z),
    wf(A_STATE.heading), wf(A_STATE.speed), w8(A_STATE.flags), w8(A_STATE.health),
    w64(0n), w32(0),
  ]);
  check('STATE 封包長度 = 46 bytes（契約 §6 v2）', stateBuf.length === 46, `實際 ${stateBuf.length}`);
  for (let i = 0; i < 3; i++) {
    A.sock.send(stateBuf, PORT, HOST);
    await new Promise((r) => setTimeout(r, 60));
  }

  await bindAndHello(B);
  console.log(`  B 收到 WELCOME: playerId=${B.id}`);

  // 等幾個快照
  await new Promise((r) => setTimeout(r, 900));

  console.log('\n[WELCOME 解析]');
  check('A/B 的 playerId 不同', A.id !== B.id && A.id > 0 && B.id > 0, `A=${A.id} B=${B.id}`);
  check('maxPlayers 是 u8 且在 1..255', B.welcome.maxPlayers >= 1 && B.welcome.maxPlayers <= 255, `=${B.welcome.maxPlayers}`);
  check('snapshotHz 是 u16 且合理 (1..120)', B.welcome.snapshotHz >= 1 && B.welcome.snapshotHz <= 120, `=${B.welcome.snapshotHz}`);
  check('serverTimeMs 是 u64（>0）', B.welcome.serverTimeMs > 0n, `=${B.welcome.serverTimeMs}`);

  console.log('\n[SNAPSHOT 解析（用 C++ 客戶端相同位移）]');
  check('B 沒解析錯誤', !B.parseError, B.parseError || '');
  check('B 收到快照', B.snapshots.length > 0, `共 ${B.snapshots.length} 包`);

  const last = B.snapshots[B.snapshots.length - 1];
  if (last) {
    console.log(`  最後一包：tick=${last.serverTick} count=${last.count} 解析用掉 ${last.parsedBytes}/${last.totalBytes} bytes`);
    check('解析後剛好吃完整包（PEER 記錄 = 51 + nameLen）',
      last.parsedBytes === last.totalBytes, `${last.parsedBytes} vs ${last.totalBytes}`);

    const me = last.peers.find((p) => p.playerId === B.id);
    check('B 的快照不含自己', !me);

    const a = last.peers.find((p) => p.playerId === A.id);
    check('B 看得到 A', !!a);
    if (a) {
      check('A 的座標 x/y/z 與送出值一致（<1e-3）',
        Math.abs(a.x - A_STATE.x) < 1e-3 && Math.abs(a.y - A_STATE.y) < 1e-3 && Math.abs(a.z - A_STATE.z) < 1e-3,
        `(${a.x}, ${a.y}, ${a.z})`);
      check('A 的 heading 一致（<1e-2）', Math.abs(a.heading - A_STATE.heading) < 1e-2, `${a.heading}`);
      check('A 的 flags/health 一致', a.flags === A_STATE.flags && a.health === A_STATE.health,
        `flags=0x${a.flags.toString(16)} hp=${a.health}`);
      check('A 的暱稱正確', a.name === '阿明', `"${a.name}"`);
      check('A 的 modelKey 是完整 64-bit', a.modelKey === A_MODEL, `0x${a.modelKey.toString(16)}`);
      check('A 的 lastSeq 正確', a.lastSeq === A_STATE.seq, `=${a.lastSeq}`);
      // A 送的是步行／徒手狀態，v2 的兩個新欄位應原樣回傳 0
      check('vehicleModelKey 為 0（步行）', a.vehicleModelKey === 0n);
      check('weaponHash 為 0（徒手）', a.weaponHash === 0);
    }
  }

  // 清理
  for (const c of [A, B]) {
    try { c.sock.send(packet(T.BYE, [w32(c.id)]), PORT, HOST); } catch (_) {}
    c.sock.close();
  }

  console.log(`\n${failures === 0 ? '全部通過 ✓' : `失敗 ${failures} 項 ✗`}`);
  setTimeout(() => process.exit(failures === 0 ? 0 : 1), 200);
})();

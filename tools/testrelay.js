// 臨時測試用中繼伺服器（僅供本次實機驗證；正式伺服器見 GTA6Coop/server）
// 用法：node testrelay.js [--port 24888] [--password x] [--hz 20]
const dgram = require('dgram');

const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
}
const PORT = parseInt(arg('port', '24888'), 10);
const PASSWORD = arg('password', '');
const HZ = parseInt(arg('hz', '20'), 10);
const TIMEOUT_MS = 6000;
// --fake：收到第一個真實玩家座標後，加入一個「模擬玩家」站在他旁邊，
//         用來驗證客戶端會不會真的 spawnPed 出遠端替身。
const FAKE = args.includes('--fake');

const MAGIC = 0x50433647;
const VERSION = 2;
const T = { HELLO: 1, WELCOME: 2, REJECT: 3, STATE: 4, SNAPSHOT: 5, BYE: 6, PING: 7, PONG: 8 };

function fnv1a32(s) {
  let h = 0x811C9DC5 >>> 0;
  for (const b of Buffer.from(s, 'utf8')) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

// ---- 編碼 ----
function w32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; }
function w64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; }
function wf(v) { const b = Buffer.alloc(4); b.writeFloatLE(v); return b; }
function w8(v) { return Buffer.from([v & 0xff]); }
function packet(type, parts) {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(MAGIC, 0); head[4] = VERSION; head[5] = type;
  return Buffer.concat([head, ...parts]);
}
function nameBuf(s) {
  const b = Buffer.from(String(s).slice(0, 24), 'utf8').slice(0, 24);
  return Buffer.concat([Buffer.from([b.length]), b]);
}

// ---- 狀態 ----
const peers = new Map();  // key "ip:port" -> peer
let nextId = 1;
let tick = 0;
const sessionId = (Math.random() * 0xFFFFFFFF) >>> 0;
const t0 = Date.now();

const sock = dgram.createSocket('udp4');

function send(addr, port, buf) { sock.send(buf, port, addr); }
function reject(addr, port, reason, msg) {
  send(addr, port, packet(T.REJECT, [w8(reason), nameBuf(msg)]));
}
function key(r) { return r.address + ':' + r.port; }

sock.on('message', (buf, r) => {
  if (buf.length < 8) return;
  if (buf.readUInt32LE(0) !== MAGIC) return;
  if (buf[4] !== VERSION) { reject(r.address, r.port, 2, '版本不符'); return; }
  const type = buf[5];
  const k = key(r);
  const now = Date.now();

  if (type === T.HELLO) {
    let off = 8;
    const nonce = buf.readUInt32LE(off); off += 4;
    const pwHash = buf.readUInt32LE(off); off += 4;
    const nameLen = buf[off++];
    const name = buf.slice(off, off + nameLen).toString('utf8'); off += nameLen;
    let modelKey = 0n;
    if (off + 8 <= buf.length) { modelKey = buf.readBigUInt64LE(off); off += 8; }

    if (PASSWORD && pwHash !== fnv1a32(PASSWORD)) { reject(r.address, r.port, 3, '密碼錯誤'); return; }

    let p = peers.get(k);
    if (p) {
      // 冪等重送：回同一個 playerId
      const hz = Buffer.alloc(2); hz.writeUInt16LE(HZ);
      send(r.address, r.port, packet(T.WELCOME, [
        w32(p.id), w32(sessionId), w64(now - t0), w8(32), w8(peers.size), hz,
      ]));
      return;
    }
    p = {
      id: nextId++, name, modelKey, nonce,
      addr: r.address, port: r.port,
      lastSeen: now, lastSeq: 0,
      x: 0, y: 0, z: 0, heading: 0, speed: 0, flags: 0, health: 0,
    };
    peers.set(k, p);
    console.log(`[+] join #${p.id} "${name}" model=0x${modelKey.toString(16)} from ${k} (${peers.size} online)`);
    const w = Buffer.alloc(2); w.writeUInt16LE(HZ);
    send(r.address, r.port, packet(T.WELCOME, [
      w32(p.id), w32(sessionId), w64(now - t0), w8(32), w8(peers.size), w,
    ]));
    return;
  }

  const p = peers.get(k);
  if (!p) return;
  p.lastSeen = now;

  if (type === T.STATE) {
    let off = 8;
    p.lastSeq = buf.readUInt32LE(off); off += 4;
    p.x = buf.readFloatLE(off); off += 4;
    p.y = buf.readFloatLE(off); off += 4;
    p.z = buf.readFloatLE(off); off += 4;
    p.heading = buf.readFloatLE(off); off += 4;
    p.speed = buf.readFloatLE(off); off += 4;
    p.flags = buf[off++]; p.health = buf[off++];
    if (!p.loggedPos) {
      p.loggedPos = true;
      console.log(`[state] #${p.id} "${p.name}" first STATE seq=${p.lastSeq} pos=(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) heading=${p.heading.toFixed(1)} speed=${p.speed.toFixed(2)} flags=0x${p.flags.toString(16)} hp=${p.health}`);
      ensureFake(p);
    }
  } else if (type === T.PING) {
    const token = buf.readUInt32LE(8);
    const clientTime = buf.readBigUInt64LE(12);
    send(r.address, r.port, packet(T.PONG, [w32(token), w64(clientTime), w64(now - t0)]));
  } else if (type === T.BYE) {
    console.log(`[-] bye #${p.id} "${p.name}"`);
    peers.delete(k);
  }
});

// ---- 模擬玩家（--fake）----------------------------------------------------
// 放在真實玩家「正前方 6 m」：協議的 heading 是度，forward = (-sin(h), cos(h))。
// 若客戶端的 heading 單位換算正確，這個替身就會出現在玩家面前。
const FAKE_REMOVE_AFTER = parseInt(arg('fake-remove-after', '25'), 10);
function ensureFake(real) {
  if (!FAKE) return;
  const key = 'fake:99';
  if (peers.has(key)) return;
  const model = real.modelKey && real.modelKey !== 0n ? real.modelKey : 0x6B13B6B43F959856n;
  const rad = real.heading * Math.PI / 180;
  const fx = -Math.sin(rad), fy = Math.cos(rad);
  const fake = {
    id: 99, name: '模擬玩家', modelKey: model, nonce: 0,
    addr: '127.0.0.1', port: 0, fake: true,
    lastSeen: Date.now(), lastSeq: 1, createdAt: Date.now(), removed: false,
    x: real.x + fx * 6.0, y: real.y + fy * 6.0, z: real.z,
    heading: real.heading + 180, speed: 0, flags: 4, health: 200,
  };
  peers.set(key, fake);
  console.log(`[fake] 加入模擬玩家 #99 在玩家正前方 6m：真實 pos=(${real.x.toFixed(2)}, ${real.y.toFixed(2)}) heading=${real.heading.toFixed(2)}° -> 替身 pos=(${fake.x.toFixed(2)}, ${fake.y.toFixed(2)}, ${fake.z.toFixed(2)}) model=0x${model.toString(16)}`);
}

// ---- 廣播快照 ----
setInterval(() => {
  tick++;
  const now = Date.now();
  for (const [k, p] of peers) {
    if (p.fake) {
      p.lastSeen = now;
      if (!p.removed && FAKE_REMOVE_AFTER > 0 && now - p.createdAt > FAKE_REMOVE_AFTER * 1000) {
        p.removed = true;
        peers.delete(k);
        console.log(`[fake] 模擬玩家 #99 已離線（模擬 peer leave，驗證客戶端清理）`);
      }
      continue;
    }
    if (now - p.lastSeen > TIMEOUT_MS) {
      console.log(`[-] timeout #${p.id} "${p.name}"`);
      peers.delete(k);
    }
  }
  const list = [...peers.values()];
  for (const target of list) {
    if (target.fake) continue;
    const others = list.filter((x) => x !== target).slice(0, 17);
    const parts = [w32(tick), w8(others.length)];
    for (const o of others) {
      parts.push(w32(o.id), w32(o.lastSeq),
        wf(o.x), wf(o.y), wf(o.z), wf(o.heading), wf(o.speed),
        w8(o.flags), w8(o.health), nameBuf(o.name), w64(o.modelKey), w64(0), w32(0));
    }
    send(target.addr, target.port, packet(T.SNAPSHOT, parts));
  }
}, Math.max(10, Math.floor(1000 / HZ)));

sock.on('listening', () => {
  const a = sock.address();
  console.log(`[relay] listening udp ${a.address}:${a.port}  hz=${HZ}  password=${PASSWORD ? 'yes' : 'no'}  timeout=${TIMEOUT_MS}ms`);
});
sock.bind(PORT);

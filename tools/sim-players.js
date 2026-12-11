// 模擬 3 個玩家持續送 STATE（給面板測試用）
// 用法：node sim-players.js --port 24888 --count 3 --seconds 60
const dgram = require('dgram');

const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
const PORT = parseInt(arg('port', '24888'), 10);
const COUNT = parseInt(arg('count', '3'), 10);
const SECONDS = parseInt(arg('seconds', '60'), 10);
const HOST = arg('host', '127.0.0.1');

const MAGIC = 0x50433647, VERSION = 2, T = { HELLO: 1, WELCOME: 2, STATE: 4, BYE: 6 };
const w8 = (v) => Buffer.from([v & 0xff]);
const w16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const w32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const w64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const wf = (v) => { const b = Buffer.alloc(4); b.writeFloatLE(v); return b; };
const pkt = (type, parts) => {
  const h = Buffer.alloc(8); h.writeUInt32LE(MAGIC, 0); h[4] = VERSION; h[5] = type;
  return Buffer.concat([h, ...parts]);
};
const str8 = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([w8(b.length), b]); };

const NAMES = ['小明', '阿華', 'Duke', 'Lena', '阿明', 'Tester'];
const MODEL = 0x6B13B6B43F959856n;
// 以玩家出生點為中心散開
const CENTER = { x: -5361.31, y: 3481.35, z: 66.81 };

const clients = [];
for (let i = 0; i < COUNT; i++) {
  const sock = dgram.createSocket(HOST.includes(':') ? { type: 'udp6', ipv6Only: true } : 'udp4');
  const c = {
    i, sock, id: 0, seq: 0,
    name: NAMES[i % NAMES.length],
    angle: (i / COUNT) * Math.PI * 2,
    radius: 8 + i * 6,
    x: CENTER.x, y: CENTER.y, z: CENTER.z,
    heading: 0, speed: 0,
  };
  sock.on('message', (buf) => {
    if (buf.length < 8 || buf.readUInt32LE(0) !== MAGIC) return;
    if (buf[5] === T.WELCOME) { c.id = buf.readUInt32LE(8); console.log(`[+] ${c.name} 加入 playerId=${c.id}`); }
  });
  sock.bind(0, HOST.includes(':') ? '::1' : HOST, () => {
    const hello = pkt(T.HELLO, [w32(0x1000 + i), w32(0), str8(c.name), w64(MODEL), w8(1)]);
    sock.send(hello, PORT, HOST);
  });
  clients.push(c);
}

let t = 0;
const timer = setInterval(() => {
  t += 0.05;
  for (const c of clients) {
    if (!c.id) {
      const hello = pkt(T.HELLO, [w32(0x1000 + c.i), w32(0), str8(c.name), w64(MODEL), w8(1)]);
      c.sock.send(hello, PORT, HOST);
      continue;
    }
    c.angle += 0.01;
    c.x = CENTER.x + Math.cos(c.angle) * c.radius;
    c.y = CENTER.y + Math.sin(c.angle) * c.radius;
    c.z = CENTER.z + Math.sin(t * 3 + c.i) * 0.5;
    c.heading = ((c.angle * 180) / Math.PI + 90) % 360;
    c.speed = 1.4 + (c.i % 3) * 0.8;
    const flags = 4 | (c.i === 1 ? 1 : 0); // 阿華在車上
    const state = pkt(T.STATE, [
      w32(++c.seq), wf(c.x), wf(c.y), wf(c.z), wf(c.heading), wf(c.speed),
      w8(flags), w8(70 + c.i * 20),
    ]);
    c.sock.send(state, PORT, HOST);
  }
}, 50);

setTimeout(() => {
  clearInterval(timer);
  for (const c of clients) {
    try { c.sock.send(pkt(T.BYE, [w32(c.id)]), PORT, HOST); } catch (_) {}
    try { c.sock.close(); } catch (_) {}
  }
  console.log(`[sim] ${SECONDS}s 結束，已送 BYE`);
  process.exit(0);
}, SECONDS * 1000);

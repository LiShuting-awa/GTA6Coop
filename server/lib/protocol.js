'use strict';

/**
 * GTA6Coop 通訊協定 v1（G6CP）— 位元組層編解碼
 *
 * 唯一契約：GTA6Coop/docs/PROTOCOL.md（本實作不修改該檔）
 *   - 全部 little-endian、packed（無 padding）、字串 u8 長度前綴、浮點 IEEE-754 f32
 *   - 每個解碼函式在讀取任何長度前綴之前都驗證「位移 + 長度 <= 封包長度」，
 *     不合法一律回傳 null（契約 §5：丟棄整包），**永不拋例外**。
 *   - 編碼函式只接受伺服器端已驗證過的值；超範圍/超長屬程式錯誤，拋 RangeError。
 *   - §7 版本演進：封包尾端多出來未知的位元組會被忽略（只讀契約定義的欄位）。
 */

/* ========================= 常數（契約 §1、§2、§5） ========================= */

const MAGIC = 0x50433647; // "G6CP" 的 little-endian u32 讀法
const VERSION = 2;

const HEADER_SIZE = 8;
const MAX_PACKET_BYTES = 1200; // §0：單包上限，避免 IP 分片
const MAX_NAME_BYTES = 24; // §0 / §2.1：暱稱伺服器端截到 24 bytes
const MAX_CHAT_BYTES = 200; // §2.8：聊天訊息截到 200 bytes
const MAX_SNAPSHOT_PEERS = 17; // §3：v1 約定 count 上限 17
const MAX_ABS_XY = 100000; // §5：|x|,|y| 上限
const MAX_ABS_Z = 10000; // §5：|z| 上限

const STATE_PACKET_BYTES = 46; // v2 §2.4：34 + vehicleModelKey(8) + weaponHash(4)
const WELCOME_PACKET_BYTES = 28; // §2.2（8 + 20）
const REJECT_HEADER_BYTES = 10; // §2.3（8 + reason + msgLen）
const BYE_PACKET_BYTES = 12; // §2.6（8 + u32）
const PING_PACKET_BYTES = 20; // §2.7（8 + token + clientTimeMs）
const PONG_PACKET_BYTES = 28; // §2.7（8 + token + clientTimeMs + serverTimeMs）
const SNAPSHOT_HEADER_BYTES = 13; // §2.5（8 + serverTick + count）
const PEER_FIXED_BYTES = 51; // v2 PEER：playerId(4)+lastSeq(4)+5*f32(20)+flags(1)+health(1)+nameLen(1)+modelKey(8)+vehicleModelKey(8)+weaponHash(4)

const TYPE = Object.freeze({
  HELLO: 0x01,
  WELCOME: 0x02,
  REJECT: 0x03,
  STATE: 0x04,
  SNAPSHOT: 0x05,
  BYE: 0x06,
  PING: 0x07,
  PONG: 0x08,
  CHAT: 0x09,
  INFO_REQ: 0x0a, // 伺服器查詢（不加入也能問人數/延遲）
  INFO_RES: 0x0b,
});

const TYPE_NAMES = Object.freeze({
  0x01: 'HELLO',
  0x02: 'WELCOME',
  0x03: 'REJECT',
  0x04: 'STATE',
  0x05: 'SNAPSHOT',
  0x06: 'BYE',
  0x07: 'PING',
  0x08: 'PONG',
  0x09: 'CHAT',
  0x0a: 'INFO_REQ',
  0x0b: 'INFO_RES',
});

const REJECT_REASON = Object.freeze({
  FULL: 1,
  VERSION: 2,
  PASSWORD: 3,
  NAME: 4,
  KICKED: 5,
  OTHER: 6,
});

const REJECT_REASON_NAMES = Object.freeze({
  1: '伺服器滿',
  2: '版本不符',
  3: '密碼錯誤',
  4: '暱稱不合法',
  5: '被踢/黑名單',
  6: '其他',
});

// §2.4 STATE.flags
const STATE_FLAG = Object.freeze({
  IN_VEHICLE: 1 << 0, // bit0
  DEAD: 1 << 1, // bit1
  ON_FOOT: 1 << 2, // bit2
  IN_AIR: 1 << 3, // bit3
});

/* ========================= 編碼參數驗證（只用在 encode*） ========================= */

function assertU8(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) {
    throw new RangeError(`${label} 必須是 u8（0..255），收到 ${String(value)}`);
  }
  return value;
}

function assertU16(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError(`${label} 必須是 u16（0..65535），收到 ${String(value)}`);
  }
  return value;
}

function assertU32(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`${label} 必須是 u32，收到 ${String(value)}`);
  }
  return value >>> 0;
}

function assertPlayerId(value, label = 'playerId') {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new RangeError(`${label} 必須在 1..65535（契約 §2.2），收到 ${String(value)}`);
  }
  return value;
}

function assertU64(value, label) {
  let big;
  if (typeof value === 'bigint') {
    big = value;
  } else if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0) {
      throw new RangeError(`${label} 必須是 u64（整數），收到 ${String(value)}`);
    }
    big = BigInt(value);
  } else if (typeof value === 'string') {
    big = BigInt(value);
  } else {
    throw new RangeError(`${label} 必須是 u64（bigint/number/string），收到 ${typeof value}`);
  }
  if (big < 0n || big > 0xffffffffffffffffn) {
    throw new RangeError(`${label} 超出 u64 範圍：${String(value)}`);
  }
  return big;
}

function assertF32(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} 必須是有限的 f32，收到 ${String(value)}`);
  }
  if (Math.abs(value) > 3.4028234663852886e38) {
    throw new RangeError(`${label} 超出 f32 範圍：${String(value)}`);
  }
  return value;
}

/* ========================= 內部小工具 ========================= */

function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  if (input == null) return Buffer.alloc(0);
  throw new TypeError('只接受 string / Buffer / Uint8Array');
}

function toText(raw) {
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (raw instanceof Uint8Array) return Buffer.from(raw).toString('utf8');
  if (raw == null) return '';
  return String(raw);
}

function writeHeader(buf, type) {
  buf.writeUInt32LE(MAGIC, 0);
  buf.writeUInt8(VERSION, 4);
  buf.writeUInt8(assertU8(type, 'type'), 5);
  buf.writeUInt16LE(0, 6);
  return buf;
}

/** 讀取並驗證 8 bytes 標頭；長度不足回 null（不檢查 magic/version，交由呼叫端判斷）。 */
function decodeHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < HEADER_SIZE) return null;
  return {
    magic: buf.readUInt32LE(0),
    version: buf.readUInt8(4),
    type: buf.readUInt8(5),
    reserved: buf.readUInt16LE(6),
  };
}

/** 內部：解碼前的共同檢查（Buffer 長度、magic、version、型別）。 */
function validHeader(buf, type) {
  const header = decodeHeader(buf);
  if (!header) return null;
  if (header.magic !== MAGIC || header.version !== VERSION) return null;
  if (type != null && header.type !== type) return null;
  return header;
}

/* ========================= FNV-1a 32（契約 §2.1） ========================= */

/**
 * fnv1a32：h = 0x811C9DC5; for each byte b: h ^= b; h *= 0x01000193;（32-bit 截斷）
 * @param {string|Buffer|Uint8Array} input
 * @returns {number} u32
 */
function fnv1a32(input) {
  const buf = toBuffer(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < buf.length; i += 1) {
    hash ^= buf[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/* ========================= 文字清洗（契約 §0、§2.8、§5） ========================= */

/**
 * 去除控制字元（C0/C1、U+2028/U+2029）與 UI 注入字元 `< > & " '`。
 * 契約 §5：暱稱與聊天一律視為不可信文字。§2.8：聊天保留 `\n`（轉成空格）。
 */
function sanitizeText(raw, { newlineToSpace = false } = {}) {
  const text = toText(raw);
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === 0x0a) {
      if (newlineToSpace) out += ' ';
      continue;
    }
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029) continue;
    if (ch === '<' || ch === '>' || ch === '&' || ch === '"' || ch === "'") continue;
    out += ch;
  }
  return out;
}

/**
 * 截斷到 maxBytes（UTF-8 位元組數），不切斷多位元組字元（契約 §0）。
 */
function truncateUtf8(raw, maxBytes) {
  const text = toText(raw);
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let out = '';
  let used = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out;
}

/**
 * 暱稱清洗：去控制字元與 `< > & " '`、trim、截到 24 bytes（不切斷 UTF-8）。
 * @returns {string} 清洗後暱稱；可能為空字串（呼叫端應回 REJECT(4)）
 */
function sanitizeNickname(raw) {
  const cleaned = sanitizeText(raw, { newlineToSpace: false }).trim();
  return truncateUtf8(cleaned, MAX_NAME_BYTES).trim();
}

/**
 * 聊天訊息清洗：`\n`→空格、去其他控制字元與 `< > & " '`、trim、截到 200 bytes。
 * @returns {string} 清洗後訊息；可能為空字串（呼叫端應忽略）
 */
function sanitizeChatMessage(raw) {
  const cleaned = sanitizeText(raw, { newlineToSpace: true }).trim();
  return truncateUtf8(cleaned, MAX_CHAT_BYTES);
}

/* ========================= 座標 / 狀態合理性（契約 §5） ========================= */

/** 正規化 heading 到 [0,360)；非有限數回 null。 */
function normalizeHeading(degrees) {
  if (typeof degrees !== 'number' || !Number.isFinite(degrees)) return null;
  return ((degrees % 360) + 360) % 360;
}

/**
 * STATE 合理性檢查：
 *   |x|,|y| <= 100000、|z| <= 10000、heading 正規化到 [0,360)、所有浮點必須有限。
 *   flags/health 為 u8 原值（由 decodeState 保證）。
 * @returns {null|{seq:number,x:number,y:number,z:number,heading:number,speed:number,flags:number,health:number}}
 */
function normalizeStatePacket(state) {
  if (!state || typeof state !== 'object') return null;
  const { seq, x, y, z, heading, speed, flags, health, vehicleModelKey, weaponHash } = state;
  if (!Number.isInteger(seq) || seq < 0 || seq > 0xffffffff) return null;
  for (const value of [x, y, z, speed]) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  }
  if (Math.abs(x) > MAX_ABS_XY || Math.abs(y) > MAX_ABS_XY || Math.abs(z) > MAX_ABS_Z) return null;
  const normalizedHeading = normalizeHeading(heading);
  if (normalizedHeading === null) return null;
  return {
    seq: seq >>> 0,
    x,
    y,
    z,
    heading: normalizedHeading,
    speed,
    flags: flags & 0xff,
    health: health & 0xff,
    // v2：載具 model key（u64）與武器 hash（u32）；缺欄位視為 0
    vehicleModelKey:
      typeof vehicleModelKey === 'bigint' && vehicleModelKey >= 0n
        ? vehicleModelKey
        : typeof vehicleModelKey === 'number' && Number.isFinite(vehicleModelKey) && vehicleModelKey >= 0
          ? BigInt(Math.trunc(vehicleModelKey))
          : 0n,
    weaponHash: Number.isInteger(weaponHash) && weaponHash >= 0 ? weaponHash >>> 0 : 0,
  };
}

/** PEER 記錄大小（contract §2.5 欄位表：47 + nameLen）。 */
function peerRecordSize(nameByteLength) {
  const nameBytes = Math.max(0, Math.min(MAX_NAME_BYTES, Math.trunc(Number(nameByteLength) || 0)));
  return PEER_FIXED_BYTES + nameBytes;
}

/* ========================= HELLO（契約 §2.1） ========================= */

/**
 * @param {{nonce:number,passwordHash:number,name:string|Buffer,modelKey?:number|bigint|string,wantSync?:number}} options
 * @returns {Buffer} 26 + nameLen bytes
 */
function encodeHello(options) {
  const opts = options || {};
  const nameBuf = toBuffer(opts.name == null ? '' : opts.name);
  if (nameBuf.length > 255) throw new RangeError(`HELLO name 長度 ${nameBuf.length} 超過 u8 上限 255`);
  const buf = Buffer.alloc(26 + nameBuf.length);
  writeHeader(buf, TYPE.HELLO);
  buf.writeUInt32LE(assertU32(opts.nonce, 'HELLO.nonce'), 8);
  buf.writeUInt32LE(assertU32(opts.passwordHash == null ? 0 : opts.passwordHash, 'HELLO.passwordHash'), 12);
  buf.writeUInt8(nameBuf.length, 16);
  nameBuf.copy(buf, 17);
  const modelKeyOffset = 17 + nameBuf.length;
  buf.writeBigUInt64LE(assertU64(opts.modelKey == null ? 0 : opts.modelKey, 'HELLO.modelKey'), modelKeyOffset);
  buf.writeUInt8(assertU8(opts.wantSync == null ? 1 : opts.wantSync, 'HELLO.wantSync'), modelKeyOffset + 8);
  return buf;
}

/**
 * @returns {null|{version:number,nonce:number,passwordHash:number,nameLen:number,name:Buffer,modelKey:bigint,wantSync:number}}
 */
function decodeHello(buf) {
  const header = validHeader(buf, TYPE.HELLO);
  if (!header) return null;
  if (buf.length < 17) return null;
  const nonce = buf.readUInt32LE(8);
  const passwordHash = buf.readUInt32LE(12);
  const nameLen = buf.readUInt8(16);
  const nameOffset = 17;
  const modelKeyOffset = nameOffset + nameLen;
  const total = modelKeyOffset + 8 + 1; // modelKey + wantSync
  if (buf.length < total) return null;
  return {
    version: header.version,
    nonce,
    passwordHash,
    nameLen,
    name: buf.subarray(nameOffset, modelKeyOffset),
    modelKey: buf.readBigUInt64LE(modelKeyOffset),
    wantSync: buf.readUInt8(modelKeyOffset + 8),
  };
}

/* ========================= WELCOME（契約 §2.2） ========================= */

/**
 * @param {{playerId:number,sessionId:number,serverTimeMs:number|bigint,maxPlayers:number,playerCount:number,snapshotHz:number}} options
 * @returns {Buffer} 28 bytes
 */
function encodeWelcome(options) {
  const opts = options || {};
  const buf = Buffer.alloc(WELCOME_PACKET_BYTES);
  writeHeader(buf, TYPE.WELCOME);
  buf.writeUInt32LE(assertPlayerId(opts.playerId), 8);
  buf.writeUInt32LE(assertU32(opts.sessionId, 'WELCOME.sessionId'), 12);
  buf.writeBigUInt64LE(assertU64(opts.serverTimeMs, 'WELCOME.serverTimeMs'), 16);
  buf.writeUInt8(assertU8(opts.maxPlayers, 'WELCOME.maxPlayers'), 24);
  buf.writeUInt8(assertU8(opts.playerCount, 'WELCOME.playerCount'), 25);
  buf.writeUInt16LE(assertU16(opts.snapshotHz, 'WELCOME.snapshotHz'), 26);
  return buf;
}

function decodeWelcome(buf) {
  if (!validHeader(buf, TYPE.WELCOME)) return null;
  if (buf.length < WELCOME_PACKET_BYTES) return null;
  return {
    playerId: buf.readUInt32LE(8),
    sessionId: buf.readUInt32LE(12),
    serverTimeMs: buf.readBigUInt64LE(16),
    maxPlayers: buf.readUInt8(24),
    playerCount: buf.readUInt8(25),
    snapshotHz: buf.readUInt16LE(26),
  };
}

/* ========================= REJECT（契約 §2.3） ========================= */

/**
 * @param {{reason:number,msg?:string|Buffer}} options
 * @returns {Buffer} 10 + msgLen bytes
 */
function encodeReject(options) {
  const opts = options || {};
  const reason = assertU8(opts.reason, 'REJECT.reason');
  if (reason < 1 || reason > 6) throw new RangeError(`REJECT.reason 必須是 1..6，收到 ${reason}`);
  let msgBuf = toBuffer(opts.msg == null ? '' : opts.msg);
  if (msgBuf.length > 255) msgBuf = Buffer.from(truncateUtf8(msgBuf.toString('utf8'), 255), 'utf8');
  const buf = Buffer.alloc(REJECT_HEADER_BYTES + msgBuf.length);
  writeHeader(buf, TYPE.REJECT);
  buf.writeUInt8(reason, 8);
  buf.writeUInt8(msgBuf.length, 9);
  msgBuf.copy(buf, 10);
  return buf;
}

function decodeReject(buf) {
  if (!validHeader(buf, TYPE.REJECT)) return null;
  if (buf.length < REJECT_HEADER_BYTES) return null;
  const reason = buf.readUInt8(8);
  const msgLen = buf.readUInt8(9);
  if (REJECT_HEADER_BYTES + msgLen > buf.length) return null;
  return { reason, msgLen, msg: buf.toString('utf8', 10, 10 + msgLen) };
}

/* ========================= STATE（契約 §2.4，固定 34 bytes） ========================= */

/**
 * @param {{seq:number,x:number,y:number,z:number,heading:number,speed:number,flags:number,health:number}} options
 * @returns {Buffer} 34 bytes
 */
function encodeState(options) {
  const opts = options || {};
  const buf = Buffer.alloc(STATE_PACKET_BYTES);
  writeHeader(buf, TYPE.STATE);
  buf.writeUInt32LE(assertU32(opts.seq, 'STATE.seq'), 8);
  buf.writeFloatLE(assertF32(opts.x, 'STATE.x'), 12);
  buf.writeFloatLE(assertF32(opts.y, 'STATE.y'), 16);
  buf.writeFloatLE(assertF32(opts.z, 'STATE.z'), 20);
  buf.writeFloatLE(assertF32(opts.heading, 'STATE.heading'), 24);
  buf.writeFloatLE(assertF32(opts.speed, 'STATE.speed'), 28);
  buf.writeUInt8(assertU8(opts.flags == null ? 0 : opts.flags, 'STATE.flags'), 32);
  buf.writeUInt8(assertU8(opts.health == null ? 0 : opts.health, 'STATE.health'), 33);
  // v2：載具 model key（步行時 0）與手上武器 hash（徒手 0）
  buf.writeBigUInt64LE(
    assertU64(opts.vehicleModelKey == null ? 0 : opts.vehicleModelKey, 'STATE.vehicleModelKey'),
    34
  );
  buf.writeUInt32LE(assertU32(opts.weaponHash == null ? 0 : opts.weaponHash, 'STATE.weaponHash'), 42);
  return buf;
}

function decodeState(buf) {
  if (!validHeader(buf, TYPE.STATE)) return null;
  if (buf.length < STATE_PACKET_BYTES) return null;
  return {
    seq: buf.readUInt32LE(8),
    x: buf.readFloatLE(12),
    y: buf.readFloatLE(16),
    z: buf.readFloatLE(20),
    heading: buf.readFloatLE(24),
    speed: buf.readFloatLE(28),
    flags: buf.readUInt8(32),
    health: buf.readUInt8(33),
    vehicleModelKey: buf.readBigUInt64LE(34),
    weaponHash: buf.readUInt32LE(42),
  };
}

/* ========================= SNAPSHOT（契約 §2.5） ========================= */

/**
 * 建立 SNAPSHOT。
 * 契約 §2.5 明文限定 count <= 17 且單包 <= 1200 bytes；超過時拋 RangeError，
 * 由伺服器端自行挑選本輪要轉發的 PEER（輪替）後再呼叫本函式。
 *
 * @param {{serverTick:number,peers:Array<{playerId:number,lastSeq:number,x:number,y:number,z:number,heading:number,speed:number,flags:number,health:number,name:string|Buffer,modelKey?:number|bigint|string,vehicleModelKey?:number|bigint|string}>}} options
 * @returns {Buffer} 13 + Σ(47 + nameLen) bytes
 */
function encodeSnapshot(options) {
  const opts = options || {};
  const peers = Array.isArray(opts.peers) ? opts.peers : [];
  if (peers.length > MAX_SNAPSHOT_PEERS) {
    throw new RangeError(`SNAPSHOT.peers 最多 ${MAX_SNAPSHOT_PEERS} 筆（契約 §3），收到 ${peers.length}`);
  }
  const records = peers.map((peer, index) => {
    const name = truncateUtf8(toText(peer.name == null ? '' : peer.name), MAX_NAME_BYTES);
    const nameBuf = Buffer.from(name, 'utf8');
    return {
      playerId: assertPlayerId(peer.playerId, `SNAPSHOT.peers[${index}].playerId`),
      lastSeq: assertU32(peer.lastSeq == null ? 0 : peer.lastSeq, `SNAPSHOT.peers[${index}].lastSeq`),
      x: assertF32(peer.x == null ? 0 : peer.x, `SNAPSHOT.peers[${index}].x`),
      y: assertF32(peer.y == null ? 0 : peer.y, `SNAPSHOT.peers[${index}].y`),
      z: assertF32(peer.z == null ? 0 : peer.z, `SNAPSHOT.peers[${index}].z`),
      heading: assertF32(peer.heading == null ? 0 : peer.heading, `SNAPSHOT.peers[${index}].heading`),
      speed: assertF32(peer.speed == null ? 0 : peer.speed, `SNAPSHOT.peers[${index}].speed`),
      flags: assertU8(peer.flags == null ? 0 : peer.flags, `SNAPSHOT.peers[${index}].flags`),
      health: assertU8(peer.health == null ? 0 : peer.health, `SNAPSHOT.peers[${index}].health`),
      nameBuf,
      modelKey: assertU64(peer.modelKey == null ? 0 : peer.modelKey, `SNAPSHOT.peers[${index}].modelKey`),
      vehicleModelKey: assertU64(peer.vehicleModelKey == null ? 0 : peer.vehicleModelKey, `SNAPSHOT.peers[${index}].vehicleModelKey`),
      weaponHash: assertU32(peer.weaponHash == null ? 0 : peer.weaponHash, `SNAPSHOT.peers[${index}].weaponHash`),
    };
  });
  let size = SNAPSHOT_HEADER_BYTES;
  for (const record of records) size += PEER_FIXED_BYTES + record.nameBuf.length;
  if (size > MAX_PACKET_BYTES) {
    throw new RangeError(`SNAPSHOT 共 ${size} bytes，超過單包上限 ${MAX_PACKET_BYTES}（${peers.length} 筆）`);
  }
  const buf = Buffer.alloc(size);
  writeHeader(buf, TYPE.SNAPSHOT);
  buf.writeUInt32LE(assertU32(opts.serverTick, 'SNAPSHOT.serverTick'), 8);
  buf.writeUInt8(records.length, 12);
  let offset = SNAPSHOT_HEADER_BYTES;
  for (const record of records) {
    buf.writeUInt32LE(record.playerId, offset);
    buf.writeUInt32LE(record.lastSeq, offset + 4);
    buf.writeFloatLE(record.x, offset + 8);
    buf.writeFloatLE(record.y, offset + 12);
    buf.writeFloatLE(record.z, offset + 16);
    buf.writeFloatLE(record.heading, offset + 20);
    buf.writeFloatLE(record.speed, offset + 24);
    buf.writeUInt8(record.flags, offset + 28);
    buf.writeUInt8(record.health, offset + 29);
    buf.writeUInt8(record.nameBuf.length, offset + 30);
    record.nameBuf.copy(buf, offset + 31);
    const afterName = offset + 31 + record.nameBuf.length;
    buf.writeBigUInt64LE(record.modelKey, afterName);
    buf.writeBigUInt64LE(record.vehicleModelKey, afterName + 8);
  buf.writeUInt32LE(record.weaponHash, afterName + 16);
    offset = afterName + 20;
  }
  return buf;
}

function decodeSnapshot(buf) {
  if (!validHeader(buf, TYPE.SNAPSHOT)) return null;
  if (buf.length < SNAPSHOT_HEADER_BYTES) return null;
  const serverTick = buf.readUInt32LE(8);
  const count = buf.readUInt8(12);
  const peers = [];
  let offset = SNAPSHOT_HEADER_BYTES;
  for (let i = 0; i < count; i += 1) {
    if (offset + 31 > buf.length) return null;
    const playerId = buf.readUInt32LE(offset);
    const lastSeq = buf.readUInt32LE(offset + 4);
    const x = buf.readFloatLE(offset + 8);
    const y = buf.readFloatLE(offset + 12);
    const z = buf.readFloatLE(offset + 16);
    const heading = buf.readFloatLE(offset + 20);
    const speed = buf.readFloatLE(offset + 24);
    const flags = buf.readUInt8(offset + 28);
    const health = buf.readUInt8(offset + 29);
    const nameLen = buf.readUInt8(offset + 30);
    const nameOffset = offset + 31;
    const afterName = nameOffset + nameLen;
    if (afterName + 20 > buf.length) return null;
    peers.push({
      playerId,
      lastSeq,
      x,
      y,
      z,
      heading,
      speed,
      flags,
      health,
      nameLen,
      name: buf.toString('utf8', nameOffset, afterName),
      modelKey: buf.readBigUInt64LE(afterName),
      vehicleModelKey: buf.readBigUInt64LE(afterName + 8),
    weaponHash: buf.readUInt32LE(afterName + 16),
    });
    offset = afterName + 20;
  }
  return { serverTick, count, peers };
}

/* ========================= BYE（契約 §2.6） ========================= */

/** @returns {Buffer} 12 bytes */
function encodeBye(options) {
  const opts = options || {};
  const buf = Buffer.alloc(BYE_PACKET_BYTES);
  writeHeader(buf, TYPE.BYE);
  buf.writeUInt32LE(assertU32(opts.playerId == null ? 0 : opts.playerId, 'BYE.playerId'), 8);
  return buf;
}

function decodeBye(buf) {
  if (!validHeader(buf, TYPE.BYE)) return null;
  if (buf.length < BYE_PACKET_BYTES) return null;
  return { playerId: buf.readUInt32LE(8) };
}

/* ========================= PING / PONG（契約 §2.7） ========================= */

/** @returns {Buffer} 20 bytes */
function encodePing(options) {
  const opts = options || {};
  const buf = Buffer.alloc(PING_PACKET_BYTES);
  writeHeader(buf, TYPE.PING);
  buf.writeUInt32LE(assertU32(opts.token, 'PING.token'), 8);
  buf.writeBigUInt64LE(assertU64(opts.clientTimeMs, 'PING.clientTimeMs'), 12);
  return buf;
}

function decodePing(buf) {
  if (!validHeader(buf, TYPE.PING)) return null;
  if (buf.length < PING_PACKET_BYTES) return null;
  return { token: buf.readUInt32LE(8), clientTimeMs: buf.readBigUInt64LE(12) };
}

/** @returns {Buffer} 28 bytes */
function encodePong(options) {
  const opts = options || {};
  const buf = Buffer.alloc(PONG_PACKET_BYTES);
  writeHeader(buf, TYPE.PONG);
  buf.writeUInt32LE(assertU32(opts.token, 'PONG.token'), 8);
  buf.writeBigUInt64LE(assertU64(opts.clientTimeMs, 'PONG.clientTimeMs'), 12);
  buf.writeBigUInt64LE(assertU64(opts.serverTimeMs, 'PONG.serverTimeMs'), 20);
  return buf;
}

function decodePong(buf) {
  if (!validHeader(buf, TYPE.PONG)) return null;
  if (buf.length < PONG_PACKET_BYTES) return null;
  return {
    token: buf.readUInt32LE(8),
    clientTimeMs: buf.readBigUInt64LE(12),
    serverTimeMs: buf.readBigUInt64LE(20),
  };
}

/* ========================= CHAT（契約 §2.8） ========================= */

/** C→S：9 + msgLen bytes */
function encodeChatC2S(options) {
  const opts = options || {};
  const msgBuf = toBuffer(opts.msg == null ? '' : opts.msg);
  if (msgBuf.length > 255) throw new RangeError(`CHAT.msg 長度 ${msgBuf.length} 超過 u8 上限 255`);
  const buf = Buffer.alloc(9 + msgBuf.length);
  writeHeader(buf, TYPE.CHAT);
  buf.writeUInt8(msgBuf.length, 8);
  msgBuf.copy(buf, 9);
  return buf;
}

function decodeChatC2S(buf) {
  if (!validHeader(buf, TYPE.CHAT)) return null;
  if (buf.length < 9) return null;
  const msgLen = buf.readUInt8(8);
  if (9 + msgLen > buf.length) return null;
  return { msgLen, msg: buf.subarray(9, 9 + msgLen) };
}

/** S→C：14 + nameLen + msgLen bytes */
function encodeChatS2C(options) {
  const opts = options || {};
  const nameBuf = Buffer.from(truncateUtf8(toText(opts.name == null ? '' : opts.name), MAX_NAME_BYTES), 'utf8');
  const msgBuf = Buffer.from(truncateUtf8(toText(opts.msg == null ? '' : opts.msg), MAX_CHAT_BYTES), 'utf8');
  const buf = Buffer.alloc(14 + nameBuf.length + msgBuf.length);
  writeHeader(buf, TYPE.CHAT);
  buf.writeUInt32LE(assertPlayerId(opts.playerId), 8);
  buf.writeUInt8(nameBuf.length, 12);
  nameBuf.copy(buf, 13);
  const msgLenOffset = 13 + nameBuf.length;
  buf.writeUInt8(msgBuf.length, msgLenOffset);
  msgBuf.copy(buf, msgLenOffset + 1);
  return buf;
}

function decodeChatS2C(buf) {
  if (!validHeader(buf, TYPE.CHAT)) return null;
  if (buf.length < 14) return null;
  const playerId = buf.readUInt32LE(8);
  const nameLen = buf.readUInt8(12);
  const nameOffset = 13;
  const msgLenOffset = nameOffset + nameLen;
  if (msgLenOffset + 1 > buf.length) return null;
  const msgLen = buf.readUInt8(msgLenOffset);
  if (msgLenOffset + 1 + msgLen > buf.length) return null;
  return {
    playerId,
    nameLen,
    name: buf.toString('utf8', nameOffset, msgLenOffset),
    msgLen,
    msg: buf.toString('utf8', msgLenOffset + 1, msgLenOffset + 1 + msgLen),
  };
}

/* ========================= 匯出 ========================= */

/* ============ INFO（伺服器查詢：不加入也能問人數／延遲） ============ */

const INFO_REQ_BYTES = 12; // 8 header + u32 nonce
const INFO_RES_FIXED_BYTES = 22; // 8 + nonce4 + serverTime4 + players1 + max1 + hz2 + pw1 + nameLen1
const MAX_SERVER_NAME_BYTES = 32;

/** C→S：12 bytes */
function encodeInfoReq(options) {
  const opts = options || {};
  const buf = Buffer.alloc(INFO_REQ_BYTES);
  writeHeader(buf, TYPE.INFO_REQ);
  buf.writeUInt32LE(assertU32(opts.nonce, 'INFO_REQ.nonce'), 8);
  return buf;
}

function decodeInfoReq(buf) {
  if (!validHeader(buf, TYPE.INFO_REQ)) return null;
  if (buf.length < INFO_REQ_BYTES) return null;
  return { nonce: buf.readUInt32LE(8) };
}

/** S→C：22 + nameLen + 4 bytes */
function encodeInfoRes(options) {
  const opts = options || {};
  const nameStr = truncateUtf8(opts.name == null ? '' : String(opts.name), MAX_SERVER_NAME_BYTES);
  const nameBuf = Buffer.from(nameStr, 'utf8');
  const buf = Buffer.alloc(INFO_RES_FIXED_BYTES + nameBuf.length + 4);
  writeHeader(buf, TYPE.INFO_RES);
  buf.writeUInt32LE(assertU32(opts.nonce, 'INFO_RES.nonce'), 8);
  buf.writeUInt32LE(assertU32(opts.serverTimeMs == null ? 0 : opts.serverTimeMs, 'INFO_RES.serverTimeMs'), 12);
  buf.writeUInt8((Number(opts.players) || 0) & 0xff, 16);
  buf.writeUInt8((Number(opts.maxPlayers) || 0) & 0xff, 17);
  buf.writeUInt16LE((Number(opts.hz) || 0) & 0xffff, 18);
  buf.writeUInt8(opts.passwordRequired ? 1 : 0, 20);
  buf.writeUInt8(nameBuf.length, 21);
  nameBuf.copy(buf, 22);
  buf.writeUInt32LE((Math.max(0, Number(opts.uptimeSec) || 0) >>> 0), 22 + nameBuf.length);
  return buf;
}

function decodeInfoRes(buf) {
  if (!validHeader(buf, TYPE.INFO_RES)) return null;
  if (buf.length < INFO_RES_FIXED_BYTES) return null;
  const nameLen = buf.readUInt8(21);
  const nameStart = 22;
  if (nameStart + nameLen + 4 > buf.length) return null;
  return {
    nonce: buf.readUInt32LE(8),
    serverTimeMs: buf.readUInt32LE(12),
    players: buf.readUInt8(16),
    maxPlayers: buf.readUInt8(17),
    hz: buf.readUInt16LE(18),
    passwordRequired: buf.readUInt8(20) !== 0,
    name: buf.toString('utf8', nameStart, nameStart + nameLen),
    uptimeSec: buf.readUInt32LE(nameStart + nameLen),
  };
}

module.exports = {
  // 常數
  MAGIC,
  VERSION,
  HEADER_SIZE,
  MAX_PACKET_BYTES,
  MAX_NAME_BYTES,
  MAX_CHAT_BYTES,
  MAX_SNAPSHOT_PEERS,
  MAX_ABS_XY,
  MAX_ABS_Z,
  STATE_PACKET_BYTES,
  WELCOME_PACKET_BYTES,
  REJECT_HEADER_BYTES,
  BYE_PACKET_BYTES,
  PING_PACKET_BYTES,
  PONG_PACKET_BYTES,
  INFO_REQ_BYTES,
  INFO_RES_FIXED_BYTES,
  MAX_SERVER_NAME_BYTES,
  SNAPSHOT_HEADER_BYTES,
  PEER_FIXED_BYTES,
  TYPE,
  TYPE_NAMES,
  REJECT_REASON,
  REJECT_REASON_NAMES,
  STATE_FLAG,

  // 工具
  fnv1a32,
  sanitizeText,
  truncateUtf8,
  sanitizeNickname,
  sanitizeChatMessage,
  normalizeHeading,
  normalizeStatePacket,
  peerRecordSize,
  decodeHeader,

  // 封包
  encodeHello,
  decodeHello,
  encodeWelcome,
  decodeWelcome,
  encodeReject,
  decodeReject,
  encodeState,
  decodeState,
  encodeSnapshot,
  decodeSnapshot,
  encodeBye,
  decodeBye,
  encodePing,
  decodePing,
  encodePong,
  decodePong,
  encodeChatC2S,
  decodeChatC2S,
  encodeChatS2C,
  decodeChatS2C,
  encodeInfoReq,
  decodeInfoReq,
  encodeInfoRes,
  decodeInfoRes,
};

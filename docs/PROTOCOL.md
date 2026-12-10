# GTA6Coop 通訊協定 v2（G6CP）

本文件是**客戶端插件（C++ `.asi`）與伺服器（Node.js）之間唯一的契約**。
兩邊實作必須逐位元一致。改動本檔 = 同時改兩邊 + 升 `VERSION`。

- 傳輸：**UDP**，單一埠（預設 `24888`）。
- 位元組序：全部 **little-endian**。
- 對齊：**不做 padding**（結構都是 packed），欄位依序堆放。
- 單包上限：**1200 bytes**（避免 IP 分片）。超長一律丟棄。
- 字串：UTF-8，長度前綴為 `u8`（最大 255，暱稱伺服器端截到 24 bytes 且不切斷多位元組字元）。
- 浮點：IEEE-754 `f32`。座標單位與遊戲一致（公尺）。

---

## 1. 封包標頭（8 bytes，所有封包共用）

| 位移 | 型別 | 欄位 | 說明 |
|---|---|---|---|
| 0 | `u32` | `magic` | 固定 `0x50433647`，即 ASCII `"G6CP"` 的 LE 讀法 |
| 4 | `u8` | `version` | 協定版本，目前 **`2`**（v2 起 STATE/PEER 增加載具與武器欄位）。不符 → 回 `REJECT(2)` 並丟棄 |
| 5 | `u8` | `type` | 見下表 |
| 6 | `u16` | `reserved` | 必須為 `0`，接收端忽略 |

封包型別：

| 值 | 名稱 | 方向 | 用途 |
|---|---|---|---|
| 0x01 | `HELLO` | C→S | 要求加入 |
| 0x02 | `WELCOME` | S→C | 加入成功，發配 `playerId` |
| 0x03 | `REJECT` | S→C | 加入失敗 + 原因 |
| 0x04 | `STATE` | C→S | 本地玩家狀態（位置/朝向/速度/旗標） |
| 0x05 | `SNAPSHOT` | S→C | 伺服器轉發的所有其他玩家狀態 |
| 0x06 | `BYE` | C→S | 主動離線 |
| 0x07 | `PING` | C→S | 延遲量測 |
| 0x08 | `PONG` | S→C | PING 回覆 |
| 0x09 | `CHAT` | 雙向 | C→S 送訊息；S→C 帶玩家名廣播 |
| 0x0A | `INFO_REQ` | C→S | 查詢伺服器資訊（**不加入**、不建立玩家狀態） |
| 0x0B | `INFO_RES` | S→C | 查詢回覆（人數／延遲／是否需要密碼／伺服器名稱） |

> 伺服器**只信任 UDP 來源位址**（`ip:port`）作為身分，不信任封包內的 `playerId`。

---

## 2. 封包定義

以下 `off` 皆為**相對封包開頭**的位移（含 8 bytes 標頭）。

### 2.1 `HELLO` (0x01) — C→S，客戶端每 400 ms 重送直到收到 `WELCOME`

| off | 型別 | 欄位 | 說明 |
|---|---|---|---|
| 8 | `u32` | `nonce` | 隨機數，同一連線重送時必須相同 |
| 12 | `u32` | `passwordHash` | `fnv1a32(password)`；伺服器未設密碼時填 `0` |
| 16 | `u8` | `nameLen` | 暱稱位元組數（1..24） |
| 17 | `char[nameLen]` | `name` | UTF-8 暱稱 |
| +0 | `u64` | `modelKey` | 本地玩家模型的 **64-bit model key**；`0` = 讓伺服器/對方自動決定 |
| +8 | `u8` | `wantSync` | `1` = 想接收 `SNAPSHOT`（目前一律 1） |

總長 = 16 + 1 + nameLen + 8 + 1。

`fnv1a32`：`h = 0x811C9DC5; for each byte b: h ^= b; h *= 0x01000193;`（32-bit 截斷）

### 2.2 `WELCOME` (0x02) — S→C

| off | 型別 | 欄位 | 說明 |
|---|---|---|---|
| 8 | `u32` | `playerId` | 1..65535，連線期間唯一 |
| 12 | `u32` | `sessionId` | 伺服器啟動時產生的隨機值 |
| 16 | `u64` | `serverTimeMs` | 伺服器單調毫秒 |
| 24 | `u8` | `maxPlayers` | |
| 25 | `u8` | `playerCount` | 含自己 |
| 26 | `u16` | `snapshotHz` | 伺服器快照頻率（預設 20） |

### 2.3 `REJECT` (0x03) — S→C

| off | 型別 | 欄位 |
|---|---|---|
| 8 | `u8` | `reason` |
| 9 | `u8` | `msgLen` |
| 10 | `char[msgLen]` | `msg`（UTF-8，給人看） |

`reason`：`1` 伺服器滿、`2` 版本不符、`3` 密碼錯誤、`4` 暱稱不合法、`5` 被踢/黑名單、`6` 其他。

### 2.4 `STATE` (0x04) — C→S，固定 46 bytes（v2）

| off | 型別 | 欄位 | 說明 |
|---|---|---|---|
| 8 | `u32` | `seq` | 連線內遞增序號（從 1 起） |
| 12 | `f32` | `x` | |
| 16 | `f32` | `y` | |
| 20 | `f32` | `z` | |
| 24 | `f32` | `heading` | 0..360 度 |
| 28 | `f32` | `speed` | 公尺/秒（`GET_ENTITY_SPEED`） |
| 32 | `u8` | `flags` | bit0 `inVehicle`、bit1 `dead`、bit2 `onFoot`、bit3 `inAir` |
| 33 | `u8` | `health` | 0..255，由 `GET_ENTITY_HEALTH` 正規化 |
| 34 | `u64` | `vehicleModelKey` | **v2**：正在駕駛／乘坐的載具 64-bit model key；步行為 `0` |
| 42 | `u32` | `weaponHash` | **v2**：目前手上的武器 hash；徒手為 `0`（純視覺同步） |

> 不在 `STATE` 裡送 model key（在 `HELLO` 送一次即可）。

### 2.5 `SNAPSHOT` (0x05) — S→C

| off | 型別 | 欄位 |
|---|---|---|
| 8 | `u32` | `serverTick` |
| 12 | `u8` | `count` |
| 13 | — | `count` 筆 `PEER` 記錄連續堆放，每筆 **51 + nameLen** bytes（v1 為 47 + nameLen） |

`PEER` 記錄：

| off(相對本筆) | 型別 | 欄位 | 說明 |
|---|---|---|---|
| 0 | `u32` | `playerId` | |
| 4 | `u32` | `lastSeq` | 該玩家最後收到的 `STATE.seq` |
| 8 | `f32` | `x` | |
| 12 | `f32` | `y` | |
| 16 | `f32` | `z` | |
| 20 | `f32` | `heading` | 0..360 度 |
| 24 | `f32` | `speed` | 公尺/秒 |
| 28 | `u8` | `flags` | 同 `STATE` 的 flags |
| 29 | `u8` | `health` | 0..255 |
| 30 | `u8` | `nameLen` | |
| 31 | `char[nameLen]` | `name` | UTF-8 暱稱 |
| +0 | `u64` | `modelKey` | 該玩家的 64-bit model key（可能為 0） |
| +8 | `u64` | `vehicleModelKey` | 在車上時的載具 model key，否則 `0` |
| +16 | `u32` | `weaponHash` | **v2**：手上武器 hash，徒手 `0` |

- `count = 0` 合法（線上只有自己）。
- 客戶端以「本快照有沒有這個 `playerId`」判定加入/離開，不做另外的廣播。
- **不含自己**。客戶端也不得把 `SNAPSHOT` 裡自己的 `playerId` 畫出來。

### 2.6 `BYE` (0x06) — C→S

| off | 型別 | 欄位 |
|---|---|---|
| 8 | `u32` | `playerId` |

### 2.7 `PING` (0x07) / `PONG` (0x08)

`PING`（C→S）：

| off | 型別 | 欄位 |
|---|---|---|
| 8 | `u32` | `token`（客戶端自選，回音用） |
| 12 | `u64` | `clientTimeMs` |

`PONG`（S→C）：

| off | 型別 | 欄位 |
|---|---|---|
| 8 | `u32` | `token` |
| 12 | `u64` | `clientTimeMs`（原樣回傳） |
| 20 | `u64` | `serverTimeMs` |

客戶端 `rtt = now - clientTimeMs`。PING 每 2 秒一次；連續 3 次無 `PONG` **不**踢人（UDP 會丟包），交給 `STATE` 超時判定。

### 2.8 `CHAT` (0x09)

C→S：

| off | 型別 | 欄位 |
|---|---|---|
| 8 | `u8` | `msgLen`（1..200） |
| 9 | `char[msgLen]` | `msg`（UTF-8） |

S→C：

| off | 型別 | 欄位 |
|---|---|---|
| 8 | `u32` | `playerId` |
| 12 | `u8` | `nameLen` |
| 13 | `char[nameLen]` | `name` |
| +0 | `u8` | `msgLen` |
| +1 | `char[msgLen]` | `msg` |

伺服器轉發前：去除控制字元（保留 `\n`→空格）、截到 200 bytes、忽略空訊息。

### 2.9 `INFO_REQ` (0x0A) / `INFO_RES` (0x0B) — 伺服器查詢

給**遊戲內伺服器列表**用：讓客戶端在「不加入」的情況下問到人數、延遲、要不要密碼。
這不會在伺服器上建立玩家、不算進 SNAPSHOT、也不會出現在面板的玩家列表（只計入封包統計）。

`INFO_REQ`（C→S，固定 12 bytes）：

| off | 型別 | 欄位 |
|---|---|---|
| 8 | `u32` | `nonce`（客戶端自選，回音用於配對與算 RTT） |

`INFO_RES`（S→C）：

| off | 型別 | 欄位 | 說明 |
|---|---|---|---|
| 8 | `u32` | `nonce` | 原樣回傳 |
| 12 | `u32` | `serverTimeMs` | 伺服器單調毫秒（低 32 位） |
| 16 | `u8` | `players` | 目前人數 |
| 17 | `u8` | `maxPlayers` | 上限 |
| 18 | `u16` | `hz` | 快照頻率 |
| 20 | `u8` | `passwordRequired` | 1 = 加入需要密碼 |
| 21 | `u8` | `nameLen` | 伺服器名稱位元組數（≤ 32） |
| 22 | `char[nameLen]` | `name` | 伺服器顯示名稱（UTF-8） |
| +0 | `u32` | `uptimeSec` | 已運行秒數 |

總長 = 22 + nameLen + 4。

**相容性**：這是**追加式**定義，`version` 不變。舊伺服器收到 `INFO_REQ` 會當成未知型別丟棄
（客戶端 1.2 秒逾時後顯示「未探測」，仍可照常連線）；舊客戶端不會發 `INFO_REQ`。
伺服器同樣受每來源封包速率限制（200 pkt/s）。

---
## 3. 連線狀態機

### 客戶端

```
IDLE ──(啟動，載入 config)──> HELLOING
HELLOING ──(每 400ms 送 HELLO)──> HELLOING
HELLOING ──(收到 WELCOME)──> CONNECTED   (記錄 playerId，seq=1)
HELLOING ──(收到 REJECT)──> REJECTED     (顯示原因，8 秒後重試)
HELLOING ──(12 秒無回應)──> 顯示 "server unreachable"，改每 4 秒重試
CONNECTED ──(每 1/syncHz 送 STATE；每 2s 送 PING)──> CONNECTED
CONNECTED ──(4 秒沒收到任何 SNAPSHOT)──> STALE (UI 標紅，仍持續送 STATE)
STALE ──(收到 SNAPSHOT)──> CONNECTED
CONNECTED/STALE ──(8 秒完全沒收到 SNAPSHOT)──> HELLOING (清空所有 peer，重新握手)
CONNECTED/STALE ──(按重連鍵 / BYE)──> HELLOING
```

- 客戶端**永遠不做**「被踢」判定，只顯示狀態；被伺服器移除時靠上面那條 8 秒逾時自己重連。
- `WELCOME.sessionId` 目前只寫入日誌供除錯，客戶端不用它判定「換了一台伺服器」。

### 伺服器

```
每個來源位址獨立：
  UNKNOWN ──HELLO(合法)──> ACTIVE(playerId)
  UNKNOWN ──HELLO(滿/密碼錯/版本不符)──> 回 REJECT（不建立狀態）
  ACTIVE ──(6 秒沒有 STATE 且沒有 PING)──> 移除，下一次 SNAPSHOT 起不再出現
  ACTIVE ──BYE──> 立即移除
  ACTIVE ──(同一 ip:port 重送 HELLO)──> 回同一個 playerId（冪等）
```

- `playerId` 從 1 遞增配置，超過 65535 回繞時跳過使用中的 id。
- 每來源封包速率上限 **200 pkt/s**，超過直接丟棄（不踢）。
- `STATE.seq` 不比 `lastSeq` 大 → **整包丟棄**，位置與 `lastSeq` 都不更新（避免亂序舊包覆蓋新位置）。
- 快照頻率預設 20 Hz。單包上限 1200 bytes，所以 `count` 最多 **17**（`MAX_SNAPSHOT_PEERS`）；
  17 人也塞不進一包時（暱稱很長），伺服器依序填記錄、放不下就中斷本包，並在下一包從沒發到的人繼續
  （輪替轉發），保證每個人都會被轉發到。

> 尺寸算一下：`13 + 17 × (51 + nameLen)`。`nameLen = 12` 時是 1084 bytes，安全；
> `nameLen = 24`（暱稱上限）時是 1288 bytes，超標，這時就靠上面的輪替。

---

## 4. 時間與同步模型

- **不做**伺服器權威模擬、不做回滾、不做物理同步。
- 位置純粹是「發布—訂閱」：每個客戶端每 `1/syncHz` 秒廣播自己的位置，其他客戶端**插值**顯示。
- 插值（客戶端）：保存 `target`（最新快照位置）與 `display`（目前用於設定實體的位置）。
  ```
  k = 1 - exp(-dt / tau)，tau = interp_ms/1000（預設 0.12s）
  display += (target - display) * k
  ```
  朝向用角度最短差值插值。速度 > 25 m/s 或距離 > 60 m 時**直接吸附**（避免穿牆式的鬼影追趕）。
- 座標是**絕對世界座標**，不做區域分片（v1）。

---

## 5. 安全與健壯性

- 所有長度前綴在讀取前都必須驗證 `off + len <= packetLen`，否則丟棄整包。
- 伺服器不信任 `STATE` 的座標：`x`/`y`/`z`/`speed` 必須是有限數且 `|x|,|y| <= 100000`、`|z| <= 10000`，
  否則**丟棄整包**。`heading` 不比對範圍，而是**正規化**到 `[0,360)`（`-90` → `270`、`450` → `90`）後照常轉發；
  只有非有限數才丟包。
- 密碼：`fnv1a32` 是**防手滑、不是防禦**。公開伺服器請用 WireGuard/VPN 或只在朋友間開放；README 要寫清楚。
- 不做加密。要加密請走 VPN 通道。
- 暱稱/聊天一律當作不可信文字：去除 `< > & " '` 與控制字元（防 UI 注入）。
- 伺服器不寫入任何玩家資料到磁碟，重啟即清空。

---

## 6. 測試向量

`fnv1a32("hello")` = `0x4F9F2CAB`
`fnv1a32("")` = `0x811C9DC5`

以下兩組向量由 `server/lib/protocol.js` 的編碼器產生，可直接和 `selftest.js` 對拍。

`HELLO`，name = `"abc"`，nonce=`0x11223344`，passwordHash=`0`，modelKey=`0x6B13B6B43F959856`，wantSync=`1`：

```
47 36 43 50 02 01 00 00   (標頭: "G6CP", ver 2, type 1)
44 33 22 11               (nonce)
00 00 00 00               (passwordHash)
03                        (nameLen)
61 62 63                  ("abc")
56 98 95 3F B4 B6 13 6B   (modelKey LE)
01                        (wantSync)
```
長度 = 8 + 4 + 4 + 1 + 3 + 8 + 1 = **29 bytes**。

`STATE`（seq=7, x=1.5, y=-2.25, z=30.0, heading=90.0, speed=0.0, flags=0x04, health=200,
vehicleModelKey=`0`, weaponHash=`0` — 即步行、徒手）：

```
47 36 43 50 02 04 00 00   (標頭: "G6CP", ver 2, type 4)
07 00 00 00               (seq)
00 00 C0 3F               (1.5)
00 00 10 C0               (-2.25)
00 00 F0 41               (30.0)
00 00 B4 42               (90.0)
00 00 00 00               (0.0)
04                        (flags)
C8                        (health)
00 00 00 00 00 00 00 00   (vehicleModelKey = 0)
00 00 00 00               (weaponHash = 0)
```
長度 = **46 bytes**（v1 是 34，尾端少了那兩個 v2 欄位）。

---

## 7. 版本演進規則

> **v2（2026-12）**：`STATE` 34 → 46 bytes（新增 `vehicleModelKey`、`weaponHash`）；
> `PEER` 47 → 51 bytes（新增 `weaponHash`）。`version` 由 `1` 升為 `2`，兩端必須同時更新。

- 只加欄位到封包尾端 = 次版本（`version` 不變），舊端忽略尾端多餘位元組。
- 改動既有欄位順序/語意 = 升 `version`，伺服器對舊版回 `REJECT(2)`。
- 目前不支援協商，也沒有 capabilities 位圖：版本不同就是連不上。

# GTA6Coop UDP 中繼伺服器（G6CP v2）

這是 `GTA6Coop` 的專用中繼伺服器：接收玩家客戶端送來的 `HELLO` / `STATE` / `PING` / `CHAT` / `BYE`，
發配 `playerId`，並把其他玩家的狀態以 `SNAPSHOT` 廣播出去。位置純粹是「發布—訂閱」，
伺服器**不做**權威模擬、物理同步、回滾或持久化。

- 只用 Node 內建模組（`dgram` / `crypto` / `fs` 等）。`package.json` 只有腳本與中繼資料，
  **沒有任何 dependencies，不需要 `npm install`**。
- 唯一契約：`GTA6Coop/docs/PROTOCOL.md`（契約檔不屬於本伺服器，請勿修改）。
- 逐位元實作：little-endian、packed、f32、u8 長度前綴、單包 <= 1200 bytes。

需求：Node.js **18 以上**（本專案以 v24.21 驗證）。

---

## 1. 目錄結構

```
server/
├─ index.js          伺服器主體（UDP 收發、狀態機、限流、快照、日誌、CLI）
├─ lib/
│  ├─ protocol.js    G6CP v2 位元組層編解碼、常數、fnv1a32、文字清洗
│  └─ dashboard.js   唯讀 HTTP + SSE 面板（見 §9）
├─ public/
│  └─ index.html     面板前端，單一檔案、無 CDN
├─ test/
│  └─ selftest.js    自測 27 項：協定測試向量 + 多客戶端整合測試（不依賴遊戲）
├─ package.json      腳本與中繼資料（無 dependencies）
└─ README.md         本文件
```

---

## 2. 快速開始

在 `GTA6Coop` 目錄下：

```powershell
# 預設：0.0.0.0:24888、最多 16 人、20 Hz 快照、無密碼
node server/index.js

# 只給本機測試
node server/index.js --bind 127.0.0.1 --port 25000

# 朋友場：限制 8 人、設密碼
node server/index.js --port 24888 --max-players 8 --password "你的密碼"
```

按 `Ctrl+C` 會關閉 socket、清掉所有玩家後結束（exit code 0）。

### CLI 參數

| 參數 | 預設 | 說明 |
|---|---|---|
| `--bind <位址>` | `0.0.0.0` | 綁定位址。只在本機測試時用 `127.0.0.1` |
| `--port <編號>` | `24888` | UDP 連接埠（0..65535） |
| `--max-players <數>` | `16` | 最大玩家數 1..255；**v1 實測建議 <= 17 人** |
| `--password <字串>` | 無 | 加入密碼，用 `fnv1a32(password)` 比對；空字串 = 不設密碼 |
| `--hz <數>` | `20` | `SNAPSHOT` 廣播頻率（1..120 Hz） |
| `--timeout-ms <毫秒>` | `6000` | 無 `STATE`/`PING` 判定離線的時間（**測試用**；契約固定 6 秒） |
| `--quiet` | 關閉 | 不輸出任何日誌 |
| `--help`, `-h` | — | 顯示用法 |

`--flag=value` 與 `--flag value` 兩種寫法都支援。

---

## 3. 防火牆與連接埠

- Windows 第一次執行時若跳出「Windows Defender 防火牆」提示，請允許**私人網路**。
  也可以先手動加規則（系統管理員 PowerShell）：

  ```powershell
  New-NetFirewallRule -DisplayName "GTA6Coop UDP 24888" -Direction Inbound `
    -Protocol UDP -LocalPort 24888 -Action Allow -Profile Private
  ```

- 跨網際網路連線需要路由器把 **UDP 24888** 轉發到伺服器主機；請只開放給朋友，
  或更好的做法是開一個 WireGuard/Tailscale 之類的 VPN 通道再走內網 IP。
- 只用本機測試時請加 `--bind 127.0.0.1`，避免對外開 port。

---

## 4. 自測（不需遊戲、不需網路對外）

```powershell
node server/test/selftest.js
```

- 在 Node 內啟動真正的 UDP 伺服器（只綁 `127.0.0.1` 的臨時埠）＋多個模擬客戶端。
- 涵蓋：PROTOCOL.md §6 測試向量（`fnv1a32("hello")=0x4F9F2CAB`、`HELLO` 29 bytes、`STATE` 46 bytes）、
  編解碼往返、長度安全檢查、UTF-8 截斷、3 人握手、狀態轉發、不含自己、離線超時、密碼/版本/滿線拒絕、
  `BYE`、聊天廣播、壞包容錯、每來源限流、日誌格式、>18 人的快照輪替、`--help`。
- 全綠時 exit code 0，失敗時 exit code 1 並印出堆疊。
- 全程只綁本機位址，測試結束會關閉所有 socket 與伺服器。

---

## 5. 日誌

時間戳為 UTC `HH:MM:SS.mmm`，等級符號固定五種：`[+]` 加入、`[-]` 離開、`[!]` 拒絕/例外、
`[=]` 每 10 秒統計、`[i]` 啟動/停止。範例：

```text
17:49:21.123 [i] GTA6Coop 中繼伺服器 v2 已啟動 udp 0.0.0.0:24888 maxPlayers=16 hz=20 password=off timeout=6000ms
17:49:25.456 [+] 加入 playerId=1 name="小明" addr=192.168.1.10:51234 players=1/16
17:49:31.789 [!] 拒絕 addr=192.168.1.22:50111 reason=1(伺服器滿) players=16/16
17:49:40.001 [-] 離開 playerId=1 name="小明" addr=192.168.1.10:51234 reason=timeout players=0/16
17:49:41.002 [=] 統計 uptime=20.0s players=0/16 in=123pkt/4.5KB out=246pkt/18.1KB reject=1 rateLimited=0 malformed=0 stale=0 invalid=0 chat=0 ticks=400 snapshots=0 buckets=1 errors=0
```

例外日誌會節流（前 5 次 + 每 100 次一行），避免壞包洪水把磁碟/主控台塞爆。

---

## 6. 實作要點

- **身分**：只信任 UDP 來源 `ip:port`，封包內的 `playerId` 一律不採信。
- **HELLO/WELCOME**：`playerId` 由 1 遞增發配（回繞跳過使用中 id）；同一來源重送 `HELLO` 冪等
  （回同一個 `playerId`、不重建狀態）。密碼/版本/滿線/暱稱不合法分別回 `REJECT(3/2/1/4)`。
- **離線判定**：6 秒內沒有 `STATE` 也沒有 `PING` → 移除；`BYE` → 立即移除。
  移除後下一次 `SNAPSHOT` 起不再出現（客戶端以「快照有沒有這個 playerId」判斷加入/離開）。
- **STATE**：`seq` 不比 `lastSeq` 大就丟棄（避免亂序舊包覆蓋新位置）；座標 `|x|,|y| <= 1e5`、
  `|z| <= 1e4`、非有限數 → 丟該包；`heading` 正規化到 `[0,360)`。
- **限流**：每來源 token bucket 200 pkt/s（容量 200），超過直接丟棄（不踢）。
  來源桶會定期清理，且總數有上限，避免偽造來源位址撐爆記憶體。
- **SNAPSHOT**：`--hz` 廣播、每包不含自己、每包 `count <= 17` 且 <= 1200 bytes；
  人數太多時以輪替視窗轉發（超過 18 人時每一輪只會漏掉少數玩家，下一輪補上）。
- **CHAT**：清洗控制字元（`\n`→空格）與 `< > & " '`、截到 200 bytes、空訊息忽略，廣播給其他玩家。
- **暱稱**：去控制字元與 `< > & " '`、截到 24 bytes 且不切斷 UTF-8（例：20 個 ASCII + 1 個 emoji = 24 bytes）。
- **健壯性**：封包處理全程 `try/catch`；所有長度前綴先驗證再讀；
  UDP `error`/例外只記錄不崩潰；`Ctrl+C` 乾淨關閉。

---

## 7. 已知限制與安全警語

> **本伺服器沒有加密、沒有授權、沒有伺服器權威驗證。** 密碼只是 `fnv1a32`（防手滑、不是防禦）。
> **公開使用請走 WireGuard / VPN 或只開給朋友**，不要直接把 UDP 24888 暴露在網際網路上。

- **建議 <= 17 人**：`SNAPSHOT` 每包 `count <= 17` 且 `<= 1200 bytes`。超過時伺服器以輪替方式
  轉發，單一快照不會包含所有其他玩家，客戶端可能出現「某玩家偶爾消失又出現」的視覺抖動。
- **UDP 會丟包**：`SNAPSHOT`/`PONG` 掉了就掉了，客戶端插值會補；`STATE` 舊包會被丟棄。
- **無加密**：封包可被竊聽/竄改/偽造來源位址；請走 VPN。
- **不做持久化**：不寫玩家資料到磁碟，重啟即清空。
- **不做伺服器權威模擬**：位置/旗標由客戶端提供，惡意客戶端可以亂送（僅有基本合理性檢查）。
- **載具與武器只是轉發**：v2 的 `STATE` 帶 `vehicleModelKey`(u64) 與 `weaponHash`(u32)，伺服器原樣轉發，
  不了解其語意（步行送 `0`、徒手送 `0`），也不驗證 hash 是否合法。
- **超過 255 人**：`WELCOME.maxPlayers/playerCount` 是 `u8`，`--max-players` 上限 255。

---

## 8. 與 PROTOCOL.md 的解讀歧義（實作取捨）

契約檔本身不可修改；以下是實作時發現的歧義／矛盾與目前取捨，供客戶端團隊對齊：

1. **PEER 記錄大小**：§2.5 文字寫「每筆 42 + nameLen bytes」，但同節欄位表逐欄相加為
   `playerId(4)+lastSeq(4)+x/y/z/heading/speed(20)+flags(1)+health(1)+nameLen(1)+name+modelKey(8)+vehicleModelKey(8)`
   = **47 + nameLen**。§3 的「13 + 17 × (47+12) = 1016 <= 1200」也支持 47。
   實作以**欄位表**為準（否則無法容納兩把 u64 model key），「42」應為筆誤。
2. **STATE 舊 seq**：§3 寫「不比 `lastSeq` 大就覆蓋但不更新 `lastSeq`（避免亂序舊包覆蓋新位置）」，
   「覆蓋」與括號目的互相矛盾。實作取**括號所述目的**：`seq <= lastSeq` 就丟棄（不更新位置、不更新 `lastSeq`），
   以 `(seq - lastSeq) | 0` 兼容 u32 回繞。
3. **heading**：§5 寫「heading 正規化到 [0,360)，否則丟棄該包」。實作對 heading 做
   `((h % 360) + 360) % 360` 後轉發（-90→270、450→90）；只有座標超界或任何數值非有限（NaN/Inf）才丟整包。
4. **vehicleModelKey**：`STATE` 沒有載具 model key 欄位，HELLO 的 `modelKey` 是玩家模型；
   載具 key 無從得知，`SNAPSHOT.vehicleModelKey` 一律 `0`。
5. **暱稱長度**：§2.1 寫 `nameLen` 1..24，§0 又寫「u8 最大 255，暱稱伺服器端截到 24 bytes」。
   實作接受 1..255 的 `nameLen`，清洗後截到 24 bytes（不切斷 UTF-8）；清洗後為空 → `REJECT(4)`。
6. **版本不符的 REJECT**：§1 只說「回 `REJECT(2)`」，未定義該包標頭 `version` 填什麼。
   實作一律用伺服器版本 `v1` 編碼；任何 magic 正確但 `version != 1` 的封包都回 `REJECT(2)`（超過限流則不回）。
7. **17 筆與 1200 bytes 衝突**：17 筆 × (47+24) + 13 = 1220 > 1200。實作以 1200 為硬上限，
   動態減少該輪筆數（仍 <= 17），再用輪替讓所有人最終都被轉發（selftest 以 19 人驗證）。
8. **CHAT 廣播對象**：契約未明。實作只送給**其他**玩家（送出者客戶端自行顯示自己的訊息）。
9. **未 HELLO 來源的 PING**：狀態機只定義 ACTIVE 行為，實作不回 `PONG`（避免成為反射放大工具）。
10. **重送 HELLO 帶不同暱稱/modelKey**：冪等語意下回同一個 `playerId`，保留第一次的暱稱與 model key。
11. **尚未送 STATE 的玩家**：HELLO 成功即列入 `SNAPSHOT`（位置 0、`lastSeq=0`）。
12. **`--timeout-ms`**：契約固定 6 秒；此參數僅為測試方便，正式營運請用預設 6000。

---

## 9. 可視化面板（選用）

```bash
node index.js --port 24888 --dashboard 8080
# → http://127.0.0.1:8080/
```

- 同一個行程內的**唯讀** HTTP 服務（`lib/dashboard.js` + `public/index.html`），
  只用 Node 內建模組，沒有 npm 相依。
- 端點：`GET /`、`/api/state`、`/events`（SSE）、`/healthz`；JSON 契約見 `../docs/DASHBOARD_API.md`。
- 參數：`--dashboard <埠>`、`--dashboard-bind <位址>`（預設 127.0.0.1）、`--dashboard-token <字串>`。
- 面板的任何錯誤都不影響 UDP 中繼；`lib/dashboard.js` 缺失時伺服器照常啟動（只印警告）。
- 伺服器多了唯讀事件回呼 `options.onEvent(kind, data)`（`join` / `leave` / `reject`），供面板或其他監控使用。
- 詳細使用與雲主機接法：`../docs/DASHBOARD.md`、`../deploy/README.md` §9。

> 面板不會改變任何協定行為：`selftest.js` 的 27 項在加入面板後仍全綠。

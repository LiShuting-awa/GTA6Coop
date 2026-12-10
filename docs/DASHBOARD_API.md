# 伺服器可視化面板 — API 契約

面版的資料來源是伺服器同一個行程內的 HTTP 服務，**只讀**、不改任何遊戲/網路行為。

- 預設綁定：`127.0.0.1:8080`（雲主機請用 SSH 通道或自行改綁定 + token）
- 傳輸：HTTP（純 JSON）+ **SSE**（Server-Sent Events）即時推送
- 認證：可選 `--dashboard-token <字串>`；有設時所有請求都要帶 `?token=xxx` 或 `X-Dashboard-Token` 標頭

---

## 端點

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/` | 面板 HTML |
| GET | `/api/state` | 目前狀態（JSON，見下） |
| GET | `/events` | SSE 串流：每 500 ms 推一次 `event: state`，內容與 `/api/state` 相同 |
| GET | `/healthz` | `ok`（200），給啟動器/監控探活用 |

---

## `/api/state` 回應格式

所有欄位都一定存在；`players` 可能是空陣列。

```jsonc
{
  "now": 1765332000123,              // 伺服器毫秒時間

  "server": {
    "version": 2,                    // 協定版本（G6CP）
    "pluginVersion": "1.1.0",        // 面板版本
    "listening": true,               // UDP 是否在聽
    "bind": "0.0.0.0",
    "port": 24888,                   // UDP 遊戲埠
    "dashboardPort": 8080,
    "maxPlayers": 8,
    "hz": 20,                        // 快照頻率
    "timeoutMs": 6000,
    "password": true,                // 有沒有設密碼
    "serverName": "阿明的伺服器",     // --name / SERVER_NAME，沒設時是 ""
    "sessionId": 3684267739,         // 伺服器 session（重啟會變）
    "startedAt": 1765331900000,      // 啟動時間（ms）
    "uptimeMs": 100123,
    "tick": 1234                     // 已送出的快照輪次
  },

  "players": [
    {
      "playerId": 1,
      "name": "玩家",                 // 已清洗過的暱稱
      "address": "127.0.0.1:56785",   // ip:port（唯一身分）
      "x": -5361.31,                  // 世界座標（公尺）
      "y": 3481.35,
      "z": 66.81,
      "heading": 297.9,               // 度（0..360）
      "speed": 1.5,                   // 公尺/秒
      "flags": 4,                     // bit0 在車上, bit1 死亡, bit2 步行, bit3 空中
      "inVehicle": false,             // flags 解析後的方便欄位
      "dead": false,
      "onFoot": true,
      "inAir": false,
      "health": 93,
      "lastSeq": 123,
      "modelKey": "6b13b6b43f959856", // 16 進位字串（可能為 "0"）
      "hasState": true,               // 有沒有送過 STATE（新加入可能 false）
      "joinedAt": 1765331940000,
      "onlineSec": 60,                // 在線秒數
      "idleMs": 40,                   // 距上次收到封包幾毫秒
      "packets": 1234                 // 該玩家送來的封包數（若無則 0）
    }
  ],

  "stats": {
    "packetsIn": 1234,
    "bytesIn": 45678,
    "packetsOut": 5678,
    "bytesOut": 123456,
    "rejected": 0,
    "rateLimited": 0,
    "malformed": 0,
    "staleStates": 0,
    "invalidState": 0,
    "chatMessages": 0,
    "snapshots": 1234,
    "ticks": 617,
    "errors": 0,
    // 以下為伺服器算好的即時速率（最近取樣窗口）
    "ppsIn": 40.2,
    "ppsOut": 60.1,
    "bytesPerSecIn": 1366,
    "bytesPerSecOut": 2043
  },

  "history": {
    // 三個陣列長度相同、時間對齊；約 1 秒一筆，最多 60 筆（最舊 → 最新）
    "t":       [1765331940123, 1765331941123],
    "players": [1, 2],
    "ppsIn":   [39.8, 40.2],
    "ppsOut":  [59.0, 60.1]
  },

  "events": [
    {
      "seq": 12,
      "t": 1765331940000,
      "kind": "join",               // join | leave | reject
      "playerId": 1,                // reject 可能為 null
      "name": "玩家",
      "address": "1.2.3.4:5678",
      "reason": null,               // leave: bye|timeout；reject: password|name|full|version
      "text": "加入"                // 給人看的一行
    }
  ]
}
```

### 事件 `kind` 與 `reason` 對照

| kind | reason | 意義 |
|---|---|---|
| `join` | `null` | 新玩家加入（HELLO 成功） |
| `leave` | `bye` | 玩家主動離線（BYE） |
| `leave` | `timeout` | 6 秒沒封包被移除 |
| `reject` | `password` | 密碼錯誤 |
| `reject` | `name` | 暱稱不合法 |
| `reject` | `full` | 伺服器滿 |
| `reject` | `version` | 協定版本不符 |

---

## 前端行為要求

1. **只用瀏覽器原生能力**：不得引用 CDN、外部字型或任何 npm 套件（雲主機可能沒外網）。
2. 首選 `EventSource('/events')`；失敗時退回每 1 秒輪詢 `/api/state`，並在標題列顯示連線狀態。
3. 斷線自動重連（指數退避，最多 10 秒）。
4. `?token=xxx` 若有，所有請求都要帶上（SSE 用 query string 附在 URL）。
5. 所有欄位都要當成「可能缺」來處理，缺資料時顯示 `—`，**不得拋出例外**。
6. 數字格式：座標 1 位小數、速度 1 位、位元組用 KB/MB、時間用 `hh:mm:ss`。
7. 玩家為 0 時要有好看的「等待玩家加入」空狀態。

# GTA6Coop 伺服器可視化面板 — 使用說明

除了在終端機看日誌，伺服器也可以開一個**像遊戲 HUD 那樣的獨立視窗**：
誰在線上、在哪、跑多快、封包流量、誰剛加入/離開，一眼看完。

![面板實際畫面](screenshot-panel.jpg)

> 上圖是實機截圖（5 個模擬玩家、其中一位在車上）。左上角狀態列、7 張統計卡片、
> 玩家列表、右側事件記錄、左下小地圖（含軌跡與比例尺）、右下 60 秒歷史曲線。

---

## 1. 最快的方式（Windows，雙擊就好）

```
<專案根>\tools\啟動伺服器視窗.bat
```

它會：
1. 在背景啟動中繼伺服器（UDP 24888）+ 可視化面板（`127.0.0.1:8080`）
2. 用 Edge / Chrome 的 **app 模式**開一個獨立視窗（**沒有網址列、沒有分頁**，就像遊戲的 F8 外置面板）
3. **你關掉視窗 = 伺服器關閉**

想帶密碼：

```powershell
pwsh -ExecutionPolicy Bypass -File .\tools\server-window.ps1 -Password 你的密碼 -MaxPlayers 8
```

其他常用參數：

| 參數 | 說明 |
|---|---|
| `-Port 24888` | UDP 遊戲埠 |
| `-DashboardPort 8080` | 面板 HTTP 埠（只綁 127.0.0.1） |
| `-Password abc` | 加入密碼 |
| `-MaxPlayers 8` | 人數上限 |
| `-Width 1440 -Height 900` | 視窗大小 |
| `-NoWindow` | 只啟動伺服器（背景），不開視窗 |
| `-StopServer` | 停止本機伺服器 |
| `-Browser edge\|chrome\|default` | 指定用哪個瀏覽器開視窗 |

> 找不到 Edge/Chrome 時會退回「用預設瀏覽器開分頁」，此時關分頁不會停掉伺服器，
> 要用 `-StopServer` 收尾。

---

## 2. 面板上有什麼

| 區塊 | 內容 |
|---|---|
| 頂部狀態列 | UDP 位址、連線狀態、執行時間、最後更新時間 |
| 統計卡片 | 線上/上限人數、快照 Hz、封包速率（in/out）、流量（KB/s）、累計封包、錯誤數 |
| 玩家列表 | `playerId`、暱稱、位址、座標、速度、血量、狀態（步行/車上/死亡/空中）、在線時間、最後封包距今、每玩家封包數 |
| 小地圖 | 玩家在世界座標中的相對位置、朝向箭頭、最近 30 個位置軌跡、自動縮放與比例尺 |
| 歷史曲線 | 最近 60 秒的線上人數與封包速率 |
| 事件記錄 | 加入（綠）/ 離開（黃，含超時）/ 拒絕（紅，含原因） |

資料是**即時推送**（SSE，每 0.5 秒一次）；連線斷了會自動退回輪詢並重試。

---

## 3. 只看雲主機的面板（推薦做法：SSH 通道）
雲主機沒有桌面，所以「視窗」要在你自己的電腦開，資料從雲主機來。

### 步驟 1：在雲主機開啟面板（只綁本機，不對外）

編輯 `/etc/gta6coop/gta6coop.env`：

```ini
DASHBOARD_PORT=8080
DASHBOARD_BIND=127.0.0.1
```

```bash
sudo systemctl restart gta6coop
sudo journalctl -u gta6coop -n 5      # 應該看到「可視化面板：http://127.0.0.1:8080/」
```

### 步驟 2：在你電腦建立 SSH 通道

```powershell
ssh -N -L 8080:127.0.0.1:8080 root@你的伺服器IP
```

（這個視窗保持開著；`-N` 表示不執行遠端命令，只轉發。）

### 步驟 3：開視窗連本機通道

```powershell
cd "<專案根>"
pwsh -ExecutionPolicy Bypass -File .\tools\server-window.ps1 -RemoteServer 127.0.0.1 -DashboardPort 8080
```

這樣面板只會出現在你電腦上，雲主機沒有多開任何對外埠，也不需要 token。

### 替代做法：面板對外 + token（比較不建議）

```ini
DASHBOARD_PORT=8080
DASHBOARD_BIND=0.0.0.0
DASHBOARD_TOKEN=一串很長的隨機英數字
```

- 雲廠商安全組放行 **TCP 8080**
- 開視窗時帶 `-Token`：`.\tools\server-window.ps1 -RemoteServer 你的IP -DashboardPort 8080 -Token 那串token`
- 面板是**純 HTTP、沒有加密**，token 會以明文傳輸；只建議在信任網路或短期使用。

---

## 4. 只想要面板、不要視窗

面板本質就是一個網頁，任何瀏覽器都可以開：

```
http://127.0.0.1:8080/                  # 本機
http://127.0.0.1:8080/?token=xxx        # 有設 token
```

伺服器啟動參數：

```powershell
node server\index.js --port 24888 --dashboard 8080
node server\index.js --dashboard 8080 --dashboard-bind 0.0.0.0 --dashboard-token 長token
```

---

## 4.5 沒有玩家時也想看面板長怎樣

開一個「模擬玩家」來源（不需要遊戲、不需要朋友）：

```powershell
# 終端機 A：伺服器 + 面板
node server\index.js --port 24888 --dashboard 8080

# 終端機 B：5 個假玩家繞圈走，其中一個在車上
node tools\sim-players.js --port 24888 --count 5 --seconds 300
```

面板上會立刻出現 5 個會移動的玩家、小地圖軌跡、封包速率與事件記錄——
非常適合驗證面板本身或截圖。

> `tools\sim-players.js` 只是把符合 G6CP 協定的 HELLO/STATE 封包送進伺服器，
> 不會碰遊戲，也不會被遊戲連上。

---

## 5. 技術細節

- 面板跟中繼伺服器**在同一個行程**，**只讀**記憶體裡的狀態，不參與任何遊戲封包處理。
- 面板的任何錯誤（檔案缺失、埠被佔用、瀏覽器斷線）都**不會**影響 UDP 中繼。
- 端點：`GET /`（HTML）、`GET /api/state`（JSON）、`GET /events`（SSE）、`GET /healthz`（探活）。
- 完整 JSON 契約見 [../docs/DASHBOARD_API.md](../docs/DASHBOARD_API.md)。
- 只用 Node 內建模組，前端單一 HTML、無 CDN/外部依賴（雲主機沒外網也能用）。
- 環境需求：Node.js 18+。

---

## 6. 疑難排解

| 症狀 | 處理 |
|---|---|
| 視窗開了但一片空白 | 面板還沒回來：看 `%LOCALAPPDATA%\GTA6Coop\server.log`；確認 8080 沒被別的程式佔用 |
| 「面板沒有回應」 | 上面那份日誌會有原因（常見：`EADDRINUSE` 埠被佔） |
| 視窗關不掉 / 殘留 node | `pwsh -File .\tools\server-window.ps1 -StopServer` |
| 瀏覽器開的是分頁而不是獨立視窗 | 系統沒 Edge/Chrome → 裝其中一個，或用 `-Browser chrome` 指定 |
| 面板顯示「重新連線中」 | SSE 被斷（VPN/代理/瀏覽器休眠），會自動重試；不影響遊戲連線 |
| 玩家位置都在原地不動 | 插件沒送 STATE；看遊戲端 `GTA6Coop.log` |
| 想改埠 | `-DashboardPort 8090`（本機）或改 env 檔（雲主機） |

# GTA6Coop

GTA VI 的非官方私人聯機外掛。在 PC 上透過 [LARP](https://github.com/larpcity/larp) 相容層執行
Xbox Series 版《GTA VI》，讓連同一台伺服器的玩家互相看到彼此的角色。

遊戲內按 **F7**，選一台伺服器，連線。要記的只有兩件事：外掛裝好、知道伺服器位址。
（用[啟動器](launcher/README.md)的話連地址也不用記：它在同一網段搜一下就有列表。）

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey.svg)](#系統需求)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](#伺服器與面板)
[![Version](https://img.shields.io/badge/version-1.2.0-informational.svg)](CHANGELOG.md)

[English](README.en.md) · [伺服器部署](deploy/README.md) · [通訊協定](docs/PROTOCOL.md) · [變更記錄](CHANGELOG.md)

---

## 三個部分

| 部分 | 負責的事 |
|---|---|
| 遊戲內插件（C++ `.asi`） | 顯示伺服器列表、連線、同步座標與朝向、生成遠端玩家替身 |
| UDP 中繼伺服器（Node.js） | 在玩家之間轉送即時狀態，不做權威模擬 |
| 網頁面板 | 顯示線上玩家、移動軌跡、封包流量、60 秒歷史曲線、加入／離開事件 |

---

## 能做與不能做

| 做 | 不做 |
|---|---|
| 遊戲內伺服器瀏覽器（F7），可連任何人的伺服器 | 連往 Rockstar 官方線上服務 |
| 位置與朝向即時同步，預設 20 Hz | 任務、劇情、存檔同步 |
| 走路／跑步動畫同步（v1.1，遠端角色不再滑行） | 權威模擬——伺服器不跑遊戲物理 |
| 遠端玩家開車（v1.1，生成對應載具並把人放上車） | 反作弊——只有伺服器端的合理性檢查 |
| 手持武器的視覺同步（v1.1，不含傷害） | 流量加密 |
| 一條指令架起的 UDP 中繼伺服器（Node.js，無 npm 相依） | 公開伺服器清單服務 |
| 唯讀網頁面板：誰在線、在哪、延遲、事件 | |

> 本專案**不含任何 Rockstar 遊戲檔案、素材或密鑰**，你必須自備合法持有的遊戲副本。
> 與 Rockstar Games / Take-Two Interactive 無任何關聯，也未獲其授權或背書。

---

## 系統需求

- Windows 10/11 x64
- 已能用 **LARP**（或其它 VIctory 系相容層）正常進入遊戲世界
- 遊戲版本 **Xbox Series v1.0.2.1**，其它版本不行
  （`game_scarlett_master.exe` 的 PE timestamp 須為 `0x6AF783D4`，不符時插件拒絕載入）
- 伺服器端：Node.js 18+，本機或雲主機皆可

---

## 開始玩

### A. 用啟動器（最省事）

1. 解壓主辦人給你的 `GTA6Coop-Client-*.zip`
2. 雙擊 **`launcher\啟動啟動器.bat`** → 按**搜索局域网**（或直接把朋友給的地址打進去）→
   點列表裡那一台 → 按**玩**。第一次按玩會替你建好角色，之後就固定用它

### B. 手動安裝，加入別人的伺服器

1. 取得主辦人給你的 `GTA6Coop-Client-*.zip`，伺服器位址已寫在裡面
2. 解壓 → 雙擊 **`安裝到LARP.bat`**
3. 雙擊 **`檢查伺服器.bat`** 確認連得上（不用開遊戲就能測）
4. 用 LARP 進遊戲 → 按 **F7** → 選伺服器 → `Enter`

### C. 自己開伺服器給朋友連

```powershell
cd <專案根>\server
node index.js --port 24888 --max-players 8 --password 你的密碼 --name "你的伺服器名"
```

朋友端把 `mods\GTA6Coop.ini` 的 `host` / `port` / `password` 改成你的 IP，或把你的伺服器加進
`mods\GTA6Coop.servers`。要放到雲主機上（Ubuntu 一鍵安裝、systemd、防火牆安全組、SSH 通道看面板）
→ 見 **[deploy/README.md](deploy/README.md)**。

### D. 自己編譯插件

```powershell
pwsh -ExecutionPolicy Bypass -File .\plugin\build\build.ps1 -Toolchain "C:\tools\mingw64"
pwsh -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Server 你的IP -PlayerName "你的暱稱"
```

需要可攜式 **MinGW-w64**（x86_64、posix-seh、UCRT），不需要 Visual Studio。
產物 `dist\GTA6Coop.asi` 是 x64 DLL，只依賴 KERNEL32、WS2_32 與系統 UCRT。

### E. 發佈到 GitHub

```powershell
cd <專案根>
pwsh -ExecutionPolicy Bypass -File .\publish.ps1 -GitHubUser 你的帳號
```

它先做安全檢查（有沒有誤把遊戲檔、大檔、個人路徑加進版控），全部通過才動手：
把文件裡的 `OWNER` 換成你的帳號 → 保持在 `master` 分支 → 設定 remote →
若 `gh` CLI 已登入，自動建立 repo 並推送。常用選項：`-DryRun`（只檢查）、`-SkipPush`（只準備）、
`-Visibility public`、`-RepoName 其他名字`。

---

## 遊戲內

### 伺服器列表（F7）

![遊戲內伺服器列表](docs/screenshot-browser.jpg)

每一列顯示**人數、延遲、是否需要密碼**。這些是用 `INFO_REQ` 查詢封包問來的：查詢不會加入對方伺服器，
也不會在對方留下幽靈玩家。

- `↑↓` 或 `W S` 選擇、`Enter`／`F` 連線、`R` 重新探測、`A` 手動輸入位址、`H` 說明、`Esc` 關閉
- `PgUp`／`PgDn` 翻頁，`Home`／`End` 跳頭尾
- 已連線的伺服器前面有綠點；選取時顯示伺服器自報名稱與運行時間
- 手動輸入過的位址寫回清單檔，下次還在
- 記住上次連的伺服器，重開遊戲自動連回去

### 狀態面板（F5）

![HUD](docs/screenshot-hud.jpg)

顯示伺服器名稱與位址、線上人數、延遲，以及每位玩家的距離與狀態。

### 按鍵

| 按鍵 | 功能 | 可改（`GTA6Coop.ini`） |
|---|---|---|
| **F7** | 伺服器列表 | `menu_key = F7` |
| **F5** | 狀態面板（HUD） | `hud_key = F5` |
| **F6** | 重連目前伺服器 | 固定 |
| **F3** | 其他玩家名牌 | 固定 |
| F4 | ViceHook 自帶選單（非本插件） | — |
| F9 | LARP 的幀率面板（本插件刻意避開） | — |

> 選單開著時只擋手把導航，鍵盤仍會傳給遊戲，所以用 `W`/`S` 瀏覽時角色可能會走動。
> 這是已知取捨，原因見 [docs/SERVER_BROWSER.md](docs/SERVER_BROWSER.md)。

### 伺服器清單檔

`mods\GTA6Coop.servers`，一行一台，格式是 `名稱 | host:port | 密碼`：

```text
# 註解用 # 或 ;
本機伺服器   | 127.0.0.1:24888 |
阿明的伺服器 | 1.2.3.4:24888 |
阿華的伺服器 | play.example.com:24888 | 他的密碼
```

名稱與密碼都可以留空。改完存檔，在遊戲內按 **F7** 再按 **R** 就生效，不必重開遊戲。

---

## 啟動器（伺服器大廳 + 角色庫）

給不想碰 ini 的人。雙擊 **`launcher\啟動啟動器.bat`**，一個視窗管這些：

- **伺服器大廳**：按**搜索局域网**問一次，同一網段裡誰回話就列誰 —— 架服的人不用報地址，
  玩的人不用知道自己 IP。也可以直接打地址；按名稱或地址篩選、按 ↑↓ 走、Enter 啟動
- **一台只佔一列**：同一台中繼在每張網卡（VPN + 局域网）各回一次時會合併，其餘地址留成
  **路由膠囊** —— 最快那條不通，點一下就換過去，不用重掃
- **按玩之前先探一次**：要密碼就問你、連不上就問你要不要照常啟動（進遊戲再按 F7 重連）、
  外掛沒裝好也給你明確的下一步，不是一條死掉的提示
- **角色**：各自的暱稱、伺服器、同步選項，以及該角色的**存檔備份／還原**（一份約 1.3 MB）
- **一鍵啟動**：套用設定後用 LARP 以 Xbox Series X／S 模式開遊戲
- **遊戲日誌**：直接看 `play.log` 尾段

探測用的查詢（`INFO_REQ`）不會加入伺服器、也不留幽靈玩家。還原存檔前會自動快照目前的存檔，
誤按也救得回來。功能與 API 見 [launcher/README.md](launcher/README.md)。

---

## 伺服器與面板

```bash
node server/index.js --port 24888 --name "阿明的伺服器" --dashboard 8080
```

中繼伺服器只用 Node.js 內建模組，**不需要 `npm install`**。加上 `--dashboard <port>` 就開一個唯讀網頁
面板（預設只綁 `127.0.0.1`）：

![伺服器面板](docs/screenshot-panel.jpg)

小地圖含軌跡與比例尺、60 秒歷史曲線、封包速率、事件記錄。另有 `tools\啟動伺服器視窗.bat`，
用 Edge/Chrome 的 app 模式開成獨立視窗，關窗即關伺服器。

---

## 架構

```
玩家 A                       中繼伺服器                      玩家 B
┌─────────────┐   UDP 24888  ┌──────────────┐   UDP 24888  ┌─────────────┐
│ 遊戲 + 插件  │ ───────────► │ server/index │ ◄─────────── │ 遊戲 + 插件  │
│ GTA6Coop.asi│              │  (Node.js)   │              │ GTA6Coop.asi│
└─────────────┘              └──────┬───────┘              └─────────────┘
                                    │ HTTP/SSE（唯讀）
                                    ▼
                            可視化面板 / 瀏覽器
```

- **客戶端**：C++ `.asi`，由 [ViceHook](https://github.com/0x000null/vicehook) 載入。
  用遊戲 native 讀取本地玩家狀態，`spawnPed()` 生成其他玩家的替身，每幀寫入座標與朝向。
- **伺服器**：UDP 中繼，只做轉發與合理性檢查，不做權威模擬。
- **協定**：G6CP v2，規格與測試向量見 [docs/PROTOCOL.md](docs/PROTOCOL.md)。

---

## 專案結構

```
GTA6Coop/
├─ plugin/           客戶端 .asi 插件（C++）
│  ├─ src/           coop.cpp / menu.h / serverlist.h / net.h / config.h / natives_ext.h / vh_api.h
│  └─ build/         build.ps1（MinGW 一行編譯）
├─ server/           UDP 中繼 + 可視化面板 + 自測（Node.js）
│  ├─ index.js       CLI / 連線狀態機 / SNAPSHOT
│  ├─ lib/           protocol.js（編解碼）、dashboard.js（HTTP+SSE）
│  └─ test/          selftest.js（27 項）
├─ launcher/         伺服器大廳 + 角色庫（Node + 網頁 UI）
├─ deploy/           雲端部署：systemd / Docker / 朋友一鍵包來源
├─ scripts/          install.ps1（部署）、pack-client.ps1（產生朋友包）
├─ tools/            server-window.ps1、check-server.ps1、sim-players.js、verify-wire.js
├─ docs/             協定、native 對照表、面板、伺服器列表、截圖
├─ vendor/vicehook/  ViceHook 0.3.2（MIT，含 SDK 標頭）
├─ LICENSE           MIT
└─ NOTICE.md         第三方元件與授權
```

---

## 測試

```bash
# 伺服器自測：協定測試向量、轉發、超時、限流、壞包、輪替轉發
cd server && npm test          # 或 node test/selftest.js

# 客戶端解碼 vs 真實伺服器，位元級對齊（要先開一台測試伺服器）
node server/index.js --port 24899 --quiet &
node tools/verify-wire.js --port 24899

# 沒有玩家也想看面板：模擬 5 個人繞行
node server/index.js --port 24888 --dashboard 8080
node tools/sim-players.js --port 24888 --count 5 --seconds 300
```

---

## 實測狀態與限制

> **v1.1 是破壞性的協定升級（G6CP v1 → v2）**：`STATE` 34 → 46 bytes、`PEER` 47 → 51 bytes。
> 客戶端與伺服器必須同時更新，舊版會被 `REJECT(2)` 擋掉。

在 RTX 4060 Ti、LARP v1.2.6-rc.1、遊戲 v1.0.2.1 上實測過的：

- 插件載入、script 註冊、與伺服器握手
- 讀取真實座標／血量／64-bit model key，HUD 顯示
- 遠端替身生成（位置誤差 0.94 m，朝向換算吻合）
- 玩家離線清理、斷線狀態機
- F7 選單開關與探測（人數／延遲／失效伺服器顯示「沒有回應」）、方向鍵選擇
- 伺服器自測 27/27、協定位元對齊 18/18、面板即時更新

還沒實測的，以及已知限制：

- v1.1 新增的動畫／載具／武器**還沒進遊戲看過效果**
- 載具碰撞與損壞不連動；武器只顯示、不造成傷害
- 伺服器不做權威模擬：惡意客戶端可以亂報位置，但不會影響你的存檔
- UDP 明文，`--password` 只是防手滑，不算安全機制 → 對外請走 WireGuard／Tailscale
- 建議 ≤ 17 人；無持久化、無黑名單／踢人
- 從遊戲內清單按 `Enter` 切換伺服器這一步，在測試機上因為合成輸入的限制無法自動驗證，請手動按一次確認

---

## 授權與致謝

- 本專案：**MIT**，見 [LICENSE](LICENSE)
- **[ViceHook](https://github.com/0x000null/vicehook)** — MIT，© 2026 Ethan Aldrich：script hook 與
  `.asi` 載入器，本專案的地基，隨附在 `vendor/`
- **[LarpCity / VIctory](https://github.com/larpcity/larp)** — GPL-3.0：把 Xbox 版遊戲跑在 Windows 上的
  相容層。**未隨附**，只是執行期相依
- **ScriptHook VI / NativeDB** — CC BY 4.0：`natives.h` 的 native 對照資料來源
- 第三方授權全文見 [NOTICE.md](NOTICE.md)

## 免責聲明

本專案僅供個人技術研究與朋友間的私人連線使用，**不提供任何連往 Rockstar 官方線上服務的能力**。
專案不包含、不下載、不分發任何遊戲檔案或密鑰。使用者需自備合法持有的遊戲副本，並自行承擔使用風險。
GTA、Grand Theft Auto、Rockstar Games 為 Take-Two Interactive 之商標。

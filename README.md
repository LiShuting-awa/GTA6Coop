# GTA6Coop

**GTA VI 的非官方私人聯機插件** — 在 PC 上透過 [LARP](https://github.com/larpcity/larp) 相容層執行 Xbox Series 版《GTA VI》時，
讓你和朋友在同一個世界裡互相看到對方。

遊戲內 **F7** 打開伺服器列表、選一台、連線。就這麼簡單。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey.svg)](#系統需求)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](#伺服器端)
[![Version](https://img.shields.io/badge/version-1.1.0-informational.svg)](CHANGELOG.md)

[English](README.en.md) · [伺服器部署](deploy/README.md) · [通訊協定](docs/PROTOCOL.md) · [變更記錄](CHANGELOG.md)

---

## 專案總覽

GTA6Coop 是以三個互相搭配的模組構成的私人聯機專案：

| 模組 | 功能 |
|---|---|
| **遊戲內插件** | 顯示伺服器、連線、同步座標與朝向，並生成遠端玩家替身 |
| **UDP 中繼伺服器** | 在玩家端之間轉送即時狀態，並提供唯讀網頁監控面板 |
| **可視化面板** | 顯示線上玩家、移動軌跡、網路流量、60 秒歷史曲線與加入／離開事件 |

專案著重於輕量、可自行架設的私人房間；伺服器負責中繼，不負責遊戲物理或權威模擬。

---

## 這是什麼，不是什麼

| 提供 | 不提供 |
|---|---|
| 遊戲內伺服器瀏覽器（F7），可連任何人的伺服器 | ❌ 官方 GTA Online 的連線能力 |
| 玩家位置／朝向即時同步（20 Hz） | ❌ 任務、劇情、存檔同步 |
| **走路／跑步動畫同步**（v1.1：任務導航，不再滑行） | ❌ 權威模擬（伺服器不跑遊戲物理） |
| **遠端玩家開車**（v1.1：生成對應載具並把人放上車） | ❌ 真反作弊（只能做伺服器端合理性防護） |
| **武器顯示同步**（v1.1：純視覺，不做傷害同步） | ❌ 加密（規劃中） |
| 一鍵架設 UDP 中繼伺服器（Node.js，無 npm 相依） | ❌ 公開伺服器清單服務（規劃中） |
| 唯讀可視化網頁面板（誰在線、在哪、延遲、事件） | |

> 本專案**不含任何 Rockstar 遊戲檔案、素材或密鑰**。你必須自備合法持有的遊戲副本。
> 本專案與 Rockstar Games / Take-Two Interactive 無任何關聯。

---

## 功能亮點

### 遊戲內伺服器列表（F7）

![遊戲內伺服器列表](docs/screenshot-browser.jpg)

- 每台伺服器顯示 **人數 / 延遲 / 是否需要密碼**；用 `INFO_REQ` 查詢，**不會加入**對方、不留幽靈玩家
- `↑↓` 或 `W/S` 選擇、`Enter`／`F` 連線、`R` 重新探測、`A` 手動輸入位址、`H` 說明、`Esc` 關閉
- 已連線的伺服器前面有綠點；選取時顯示伺服器自報名稱與運行時間
- 手動輸入過的伺服器會自動寫回清單檔，下次還在
- 自動記住上次連的伺服器（重開遊戲自動連回去）

### 遊戲內狀態面板（F5）

![HUD](docs/screenshot-hud.jpg)

顯示伺服器名稱、位址、線上人數、延遲、每位玩家的距離與狀態。

### 伺服器可視化面板（瀏覽器）

![伺服器面板](docs/screenshot-panel.jpg)

```bash
node server/index.js --port 24888 --name "阿明的伺服器" --dashboard 8080
```

小地圖（含軌跡與比例尺）、60 秒歷史曲線、封包速率、事件記錄。
另有 `tools/啟動伺服器視窗.bat` 可用 Edge/Chrome 的 app 模式開一個**獨立視窗**（關窗即關伺服器）。

### 角色庫啟動器（給不想碰 ini 的朋友）

雙擊 **`launcher\啟動啟動器.bat`**，用一個視窗管理：

- **角色庫**：每個角色有自己的暱稱、伺服器、同步選項，以及**存檔備份／還原**（一份約 1.3 MB）
- **一鍵啟動**：套用設定後直接用 LARP 以 Xbox Series X／S 模式開遊戲
- **伺服器狀態**：人數、延遲、是否需要密碼（探測不會加入伺服器）
- **遊戲日誌**：直接看 `play.log` 尾段

還原存檔前會**自動快照**目前存檔，誤按也能救回。細節見 [launcher/README.md](launcher/README.md)。

---

## 系統需求

- Windows 10/11 x64
- 已能用 **LARP**（或其它 VIctory 系相容層）正常進入遊戲世界
- 遊戲版本必須是 **Xbox Series v1.0.2.1**
  （`game_scarlett_master.exe` 的 PE timestamp = `0x6AF783D4`；版本不符插件會拒絕運作）
- 伺服器端：Node.js 18+（本機或雲主機皆可）

---

## 快速開始

### A0. 用啟動器（最簡單）

1. 解壓朋友的 `GTA6Coop-Client-*.zip`
2. 雙擊 **`launcher\啟動啟動器.bat`** → 新增角色（填暱稱、伺服器）→ 按「啟動（X）」

---

### A. 我只是想玩（加入朋友的伺服器）

1. 取得朋友給你的 `GTA6Coop-Client-*.zip`（他的伺服器位址已寫在裡面）
2. 解壓 → 雙擊 **`安裝到LARP.bat`**
3. （建議）雙擊 **`檢查伺服器.bat`** 確認連得上
4. 用 LARP 的啟動 cmd 進遊戲 → 按 **F7** → 選伺服器 → `Enter`

### B. 我要自己開伺服器（給朋友連）

```powershell
cd <專案根>\server
node index.js --port 24888 --max-players 8 --password 你的密碼 --name "你的伺服器名"
```

朋友端把 `mods\GTA6Coop.ini` 的 `host/port/password` 改成你的 IP，或把伺服器加進 `mods\GTA6Coop.servers`。

**雲主機部署**（Ubuntu 一鍵、systemd、防火牆、SSH 通道看面板）→ 見 **[deploy/README.md](deploy/README.md)**。

### C. 我要自己編譯插件

```powershell
pwsh -ExecutionPolicy Bypass -File .\plugin\build\build.ps1 -Toolchain "C:\tools\mingw64"
pwsh -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Server 你的IP -PlayerName "你的暱稱"
```

需要可攜式 **MinGW-w64**（x86_64、posix-seh、UCRT）。不需要 Visual Studio。
產物：`dist\GTA6Coop.asi`（x64 DLL，只依賴 KERNEL32 / WS2_32 / 系統 UCRT）。

### D. 我要發佈到 GitHub

把這個專案推上你自己的 GitHub（含安全檢查）：

```powershell
cd <專案根>
pwsh -ExecutionPolicy Bypass -File .\publish.ps1 -GitHubUser 你的帳號
```

它會先檢查「有沒有誤把遊戲檔／大檔／個人路徑加進版控」，全部通過才動手：
把文件裡的 `OWNER` 換成你的帳號 → 保持在 `master` 分支 → 設定 remote →
（有 `gh` CLI 且已登入時）自動建立 repo 並推送。

常用選項：`-DryRun`（只檢查）、`-SkipPush`（只準備）、`-Visibility public`、`-RepoName 其他名字`。

---

## 遊戲內操作

| 按鍵 | 功能 | 可改（`GTA6Coop.ini`） |
|---|---|---|
| **F7** | 伺服器列表 | `menu_key = F7` |
| **F5** | 狀態面板（HUD） | `hud_key = F5` |
| **F6** | 重連目前伺服器 | 固定 |
| **F3** | 其他玩家名牌 | 固定 |
| F4 | ViceHook 自帶選單（非本插件） | — |
| F9 | LARP 的幀率面板（本插件刻意避開） | — |

選單內：`↑↓`/`W S` 選擇、`PgUp`/`PgDn` 翻頁、`Home`/`End` 跳頭尾、`Enter`/`F` 連線、`R` 重探、`A` 輸入位址、`H` 說明、`Esc` 關閉。

> 選單開著時會擋住手把導航輸入；鍵盤仍會傳給遊戲（所以用 W/S 瀏覽時角色可能走動）。這是已知取捨，詳見 [docs/SERVER_BROWSER.md](docs/SERVER_BROWSER.md)。

---

## 伺服器清單檔

`mods\GTA6Coop.servers`，一行一台：

```text
# 名稱 | host:port | 密碼
本機伺服器   | 127.0.0.1:24888 |
阿明的伺服器 | 1.2.3.4:24888 |
阿華的伺服器 | play.example.com:24888 | 他的密碼
```

改完在遊戲內按 **F7** 再按 **R** 即可，不必重開遊戲。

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

- **客戶端**：C++ `.asi`，由 [ViceHook](https://github.com/0x000null/vicehook) 載入；
  用遊戲 native 讀取本地玩家狀態、`spawnPed()` 生成其他玩家的替身並每幀設定座標／朝向。
- **伺服器**：純 Node.js 內建模組的 UDP 中繼；**不做權威模擬**，只轉發位置並做基本合理性檢查。
- **協定**：G6CP v1 — [docs/PROTOCOL.md](docs/PROTOCOL.md)（含測試向量）。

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
├─ launcher/         角色庫啟動器（Node + 網頁 UI）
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
# 伺服器自測（27 項：協定測試向量、轉發、超時、限流、壞包、輪替轉發…）
cd server && npm test          # 或 node test/selftest.js

# 客戶端解碼 vs 真實伺服器的位元級對齊（16 項）
node tools/verify-wire.js --port 24899

# 沒有玩家也想看面板：
node server/index.js --port 24888 --dashboard 8080
node tools/sim-players.js --port 24888 --count 5 --seconds 300
```

---

## 已驗證 / 已知限制\n\n> **v1.1 協議升級**：`STATE` 34→46 bytes、`PEER` 47→51 bytes，`version` 1→2。\n> 客戶端與伺服器**必須同時更新**；舊版會被 `REJECT(2)`。

**實機驗證過**（RTX 4060 Ti、LARP v1.2.6-rc.1、遊戲 v1.0.2.1）：

- 插件載入、script 註冊、與伺服器握手
- 讀取真實座標／血量／64-bit model key；HUD 顯示
- 遠端替身生成（位置誤差 0.94 m、朝向換算吻合）
- 玩家離線清理、斷線狀態機
- F7 選單開關、探測（人數／延遲／失效伺服器顯示「沒有回應」）、方向鍵選擇
- 伺服器 27/27 自測、協定位元對齊 16/16、面板即時更新

**限制**：

- 動畫/載具/武器為 v1.1 新增：載具碰撞與損壞不連動、武器只顯示不造成傷害
- 伺服器不做權威模擬（惡意客戶端可亂報位置，但不影響你的存檔）
- UDP 明文，`--password` 只是防手滑 → 對外請走 WireGuard／Tailscale
- v1 建議 ≤ 17 人；無持久化、無黑名單／踢人
- 從遊戲內清單按 `Enter` 切換伺服器的流程，在測試機因合成輸入限制未能自動驗證（請手動按一次確認）

---

## 授權與致謝

- 本專案：**MIT**（見 [LICENSE](LICENSE)）
- **[ViceHook](https://github.com/0x000null/vicehook)** — MIT，© 2026 Ethan Aldrich：script hook 與 `.asi` 載入器，本專案的地基（隨附於 `vendor/`）
- **[LarpCity / VIctory](https://github.com/larpcity/larp)** — GPL-3.0：把 Xbox 版遊戲跑在 Windows 上的相容層（**未隨附**，僅相依）
- **ScriptHook VI / NativeDB** — CC BY 4.0：`natives.h` 的 native 對照資料來源
- 第三方授權全文見 [NOTICE.md](NOTICE.md)

## 免責聲明

本專案僅供個人技術研究與朋友間的私人連線使用，**不提供任何連往 Rockstar 官方線上服務的能力**。
專案不包含、不下載、不分發任何遊戲檔案或密鑰。使用者需自備合法持有的遊戲副本，
並自行承擔使用風險。GTA、Grand Theft Auto、Rockstar Games 為 Take-Two Interactive 之商標。

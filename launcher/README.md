# GTA6Coop 啟動器（伺服器大廳 + 角色庫）

把「找伺服器 → 選一台 → 一鍵啟動」和「角色存檔管理」包在一個視窗裡，給不想碰 ini 的朋友用。
（介面上的文字是簡體，這份文件沿用專案其餘文件的繁體。）

```
雙擊  dist\GTA6CoopLauncher.exe    # 原生單檔桌面軟體（約 1 MB，免裝 Node.js、獨立視窗不開瀏覽器）
```

或從原始碼建置／執行：

```powershell
pwsh -ExecutionPolicy Bypass -File launcher\build-exe.ps1   # 編譯原生 WPF + WebView2 的 dist\GTA6CoopLauncher.exe
雙擊 launcher\啟動啟動器.bat                                   # 用系統 Node 開啟獨立視窗
node launcher\server.js                                       # 只開服務，自己用瀏覽器開 http://127.0.0.1:8765/
pwsh -File launcher\window.ps1                                # 開成獨立視窗（Edge/Chrome app 模式），關窗即關
pwsh -File launcher\window.ps1 -Stop
```

---

## 它做什麼

### 伺服器大廳（想找哪台就搜哪台）

三步：搜 → 點 → 按「玩」。不需要知道自己的 IP，也不需要對方報地址。

- **搜索局域网**：往 `255.255.255.255` 和每張網卡的定向廣播各問一次 `INFO_REQ`。
  誰回話就用**那個回應的來源地址**當可連地址 —— 架服的人不用查自己是幾號機。
  查詢不建會話，列表上不會多出幽靈玩家。
- **端口欄**：預設只問 24888。朋友把 `--port` 改成別的時，把端口寫進去（`24889` 或
  `24889, 24900-24902`，最多 12 個），掃的時候一起問。
- **一台伺服器只佔一列**：同一台中繼在每張網卡（Radmin VPN + 局域网）各回一次時，
  名稱／人數上限／Hz／是否需要密碼／開機時間都對得上的那些回覆會合成一列，
  其餘地址留成**路由膠囊**。哪條不通就點膠囊換過去，不用重掃。
- **篩選**搜名字也搜地址（含每一條路由），所以別人給你一串數字也搜得到。
- **直接輸地址**：不認識的伺服器照打，打完就進收藏並被探一次。只打了半截
  （例如 `192`）就 tab 走，不會被存成一台叫 `192:24888` 的鬼。
- **按「玩」之前會先探一次**，每種結果都有下一步，不是一條死掉的提示：
  要密碼 → 聚焦密碼欄；連不上 → 問你要不要照常啟動（進遊戲再按 F7 重連）；
  缺外掛／缺 ViceHook → 問你要不要硬啟動；遊戲已在執行 → 重新整理狀態。

鍵盤：`/` 聚焦搜尋、`↑` `↓` 走列表、`Enter` 選中並啟動、`Esc` 清空篩選。

### 角色庫（像 Minecraft 的角色管理）

每個「角色」是一個設定檔，記住：

- 角色名稱（清單上顯示）與 **遊戲內暱稱**
- 伺服器：host / port / 密碼
- 同步選項：走路動畫、載具、武器顯示；同步頻率（5–50 Hz）
- **該角色的存檔備份**（實測一份約 1.3 MB / 18 個檔案）

按鈕：

| 按鈕 | 作用 |
|---|---|
| 啟動（X）／啟動（S） | 套用設定 → 用 LARP 以 Xbox Series X／S 模式啟動遊戲 |
| 只套用設定 | 只把設定寫進 `mods\GTA6Coop.ini` 與 `GTA6Coop.servers`，不啟動 |
| 備份目前存檔 | 把目前使用中的存檔複製到這個角色的備份（遊戲必須完全關閉） |
| 還原此角色存檔 | 用這個角色的備份覆蓋目前存檔；**會先自動快照**目前的存檔（`before-restore-<時間>`），出錯可回溯 |
| 編輯／刪除 | 修改設定／刪除角色（含備份） |

> 存檔位置（本機實測）：`%USERPROFILE%\Desktop\larp\data\7952987A\saves\0009000000000001\<GUID>\`
> 啟動器會自動偵測最新的那個資料夾，不需要手動填。

### 和外掛的清單同步

大廳的來源是三個地方的聯集：**收藏** ∪ `mods\GTA6Coop.servers` ∪ 各角色存的那台，
以 `host:port` 身分去重，選中的排第一。每次「選一台」或「按玩」都會把結果寫回外掛真的會讀的
`GTA6Coop.servers`（格式 `名稱 | host:port | 密碼`，上限 64 台），所以：

- 進遊戲按 F7 打開，第一眼就是剛才在大廳選的那台（正在玩的排第一行並被勾選）
- 在遊戲內 F7 按 A 加的伺服器，啟動器下次同步會保留（外掛自己會追加）
- 掃到的名稱来自不可信的 UDP 回應，寫進清單前一定洗過：去掉 `|`、換行、控制字元，
  再截到外掛的上限 32 bytes（且不會切斷一個多位元組字元）

### 遊戲日誌

直接看 `Desktop\larp\logs\play.log` 尾段，啟動失敗時不用另外開資料夾找。

---

## 資料放哪

全部在 `%LOCALAPPDATA%\GTA6Coop\launcher\`：

```
profiles.json            角色設定
servers.json             收藏（伺服器 + 密碼 + 其他路由）
selected.json            選中的那台與角色（不含密碼）
saves\<角色id>\          該角色的存檔備份
saves\<角色id>\meta.json 備份時間 / 大小 / 檔案數
launcher.log             啟動器日誌
```

**不會**寫進 repo，也不會動到遊戲資料夾裡的存檔以外的地方。

環境變數：

| 變數 | 作用 |
|---|---|
| `GTA6COOP_LARP` | 把 LARP 根目錄釘死在這裡（第二套安裝、自測用）。指定了但無效時一律當「找不到」，**不會**退回候選清單 —— 退回就會把設定寫進你真正的安裝 |
| `LOCALAPPDATA` | 資料目錄的根（測試時指向暫存，就碰不到真資料） |

換埠用命令列參數，不是環境變數：`node launcher\server.js --port 8766`。

---

## 安全設計

- 存檔還原前一定先建快照（`before-restore-<timestamp>`），誤按也能救回
- 備份／還原前會檢查遊戲是否在執行，執行中就拒絕
- 只綁 `127.0.0.1`，外部連不到
- **密碼只有一份**，在 `servers.json`（收藏）裡：`selected.json` 連欄位名都不留，
  大廳的列不把密碼寫進 DOM 屬性（要用時按 `host:port` 查收藏），角色存檔裡那台同地址才算
- 地址一律過 `parseAddress` 白名單：`|`、空白、控制字元、純點號主機名（`../../x` 那種）全擋，
  因為清單檔用 `|` 分隔 —— 一個 `|` 就能改寫整行
- 探測與掃描都是 session-free 的 `INFO_REQ`：不進 peers、不發 playerId，所以列表上不會多出幽靈玩家。
  一次掃描對每個 (廣播地址, 埠) 各發一包就收工（埠上限 12、廣播地址上限 32），
  離中繼伺服器「每來源 200 pkt/s 超過丟棄」那條限很遠

## 已知限制

- 啟動功能用 `bin\launch.ps1` 呼叫 LARP；尚未在真實遊戲流程驗證（會先套用設定再啟動）
- 只管理「目前使用中的那個存檔資料夾」；多個存檔槽位（不同 guid）要各自建一個角色
- 沒有雲端同步（要的話可以接 WebDAV／S3）

## API（想自己接也用得上）

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/healthz` | 存活探針（純文字 `ok`） |
| GET | `/api/state` | 路徑偵測、角色清單、存檔資訊、執行狀態、收藏、選中的那台 |
| GET | `/api/servers?limit=60` | 收藏 ∪ 清單檔 ∪ 角色的聯集，探過並按路由合併（上限 60 台，其餘標「未探测」） |
| GET | `/api/logs?lines=120` | 遊戲日誌尾段 |
| POST | `/api/discover` `{ports?, timeoutMs?}` | 局域網廣播問一次，回 `found[] / ports / targets`；掃到的自動進收藏（含路由） |
| POST | `/api/book` `{host, port, name?, password?, routes?, remove?}` | 收藏的增改／刪除，同時重寫外掛清單 |
| POST | `/api/select` `{address 或 host+port, password?, profileId?}` | 選一台（不啟動），並寫回外掛清單 |
| POST | `/api/play` `{address, password?, profileId?, createProfile?, mode?, force?}` | 探一次再啟動：`needPassword` / `unreachable` / `code` 各有下一步 |
| POST | `/api/select-profile` `{profileId}` | 只換角色，不動伺服器 |
| POST | `/api/profiles` | 建立／更新角色（帶 `id` = 更新） |
| POST | `/api/profiles/:id/apply` | 只寫入插件設定 |
| POST | `/api/profiles/:id/backup` | 備份目前存檔 |
| POST | `/api/profiles/:id/restore` | 還原存檔（自動快照） |
| POST | `/api/profiles/:id/delete` | 刪除角色與備份 |
| POST | `/api/launch` `{id, mode:"X"\|"S"}` | 啟動遊戲 |
| POST | `/api/stop` | 停止啟動器所啟動的遊戲 |
